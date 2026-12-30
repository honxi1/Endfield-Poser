import {zero, add, sub, mul, length, clamp, approach} from '../model/math.mjs';
import {Initiative} from '../behavior/initiative.mjs';
import {canOffer, HandOffer} from '../behavior/hand-offer.mjs';
import {Guidance} from '../behavior/guidance.mjs';
import {Attention} from '../behavior/attention.mjs';
import {CameraPartner} from '../behavior/camera-partner.mjs';
import {AnkleGrab} from '../motion/ankle-grab.mjs';
import {JointGrab} from '../motion/joint-grab.mjs';
import {RigidLift} from '../motion/rigid-lift.mjs';
import {ContactSupport} from '../motion/contact-support.mjs';
import {AnchorSuspension} from '../motion/anchor-suspension.mjs';
import {applyLifeLayer, canPetHead, lifeExertionSnapshot, noticeLifeLayer, pinnedParts} from './life-layer.mjs';
import {Stride} from '../motion/stride.mjs';
import {recover} from '../motion/recovery.mjs';
import {standardRig} from '../model/rig.mjs';
import {resolveJointLimits} from '../model/joint-limits.mjs';
import {interactionPoints, liftPoints, validTarget} from '../model/interaction-points.mjs';
import {DT, MAX_STEP} from '../model/time.mjs';
import {gripOffset, reactToPull, balance, samplePull, loadGrip} from './balance.mjs';
import {solvePose} from './pose.mjs';

const grips = ['leftHand','rightHand','chest','leftShoulder','rightShoulder','hips'];

// Adopt only the two displayed directions. Absolute model offsets never
// become a drag, and neither the torso nor the opposite arm is teleported.
function adoptArm(body,side,{shoulder,elbow,hand}) {
  const rig=body.rig[side], upper=sub(elbow,shoulder), fore=sub(hand,elbow);
  const joint=add(body.pose[side+'Shoulder'],mul(upper,rig.upper/length(upper)));
  const wrist=add(joint,mul(fore,rig.fore/length(fore)));
  const points={[side+'Elbow']:joint,[side+'Hand']:wrist};
  body.pose={...body.pose,...points};
  // A zero-duration event may be displayed before the next physics step.
  if (body.previousPose) body.previousPose={...body.previousPose,...points};
  return wrist;
}

// A force-driven horizontal mass, a footstep planner and a constrained skeleton.
// All inputs are world points; rendering, game logic and networking live outside the solver.
export class Body {
  constructor({scene = null, workspace = null, extendedContacts = false, cameraPartner = false, rig = standardRig, jointLimits = 'engine'} = {}) {
    const limits = resolveJointLimits(jointLimits);
    if (!limits) throw new TypeError('invalid jointLimits');
    this.jointLimits = limits;
    this.rig = rig;
    this.scene = scene;
    this.workspace = workspace;
    this.joints = extendedContacts ? new JointGrab() : null;
    this.ankles = extendedContacts ? new AnkleGrab() : null;
    this.stimulus = null;
    this.time = this.remainder = this.yaw = this.look = this.nod = this.tilt = this.lean = 0;
    this.stride = new Stride();
    this.gait = 'A';
    this.position = zero();
    this.velocity = zero();
    this.grip = this.recovery = this.gesture = this.lift = this.anchors = null;
    this.offer = this.offerTail = this.wristRelease = null;
    this.closure = 1;
    this.compression = this.compressionSpeed = 0;
    this.startle = this.guard = this.strain = this.company = 0;
    this.attention = new Attention();
    if (cameraPartner) this.attention.partner = new CameraPartner();
    this.initiative = new Initiative();
    this.attentionWeight = 0;
    this.leftShrug = this.rightShrug = this.nodGesture = this.shoulderTwist = 0;
    this.petUntil = -Infinity;
    this.petWeight = this.petSide = this.petAim = 0;
    this.walking = this.reach = 0;
    this.tension = 0;
    this.steps = this.falls = 0;
    this.solve();
  }

  // World-space position of the person interacting, independent of rendering.
  setObserver(point,looking = null,view = null) {
    this.attention.observer = validTarget(point) ? [...point] : null;
    if (this.attention.partner) this.attention.partner.view = validTarget(view) ? [...view] : null;
    this.attention.facingScreen = this.attention.observer && typeof looking === 'boolean' ? looking : null;
  }

  notice(part) {
    const valid = interactionPoints.includes(part) ? part : null;
    this.attention.notice(valid);
    noticeLifeLayer(this, valid);
  }

  canOfferHand() {
    return canOffer(this);
  }

  offerHand(preferred) {
    if (!this.canOfferHand()) return false;
    // The previous grip's hand key can outlive its reach envelope. Do not
    // let that stale key block a second invitation on the same shoulder.
    this.hand = null;
    this.reach = 0;
    this.wristRelease = null;
    this.offer = new HandOffer(this,preferred);
    return true;
  }

  cancelOffer() {
    if (!this.offer || this.offer.outcome) return false;
    this.offer.finish(this.time,'cancelled');
    return true;
  }

  // Only a real grip can accept the offer. Keep the pose envelope briefly
  // for the wrist, expression and shoulder, not for input or attention.
  interruptOffer(part) {
    const offer = this.offer;
    if (!offer) return false;
    const same = part === offer.part;
    offer.finish(this.time,same ? 'accepted' : 'cancelled');
    this.offerTail = offer;
    this.offer = null;
    return same && (offer.outcome==='accepted' || offer.weight>.02);
  }

  touch(part, options) {
    if (this.lift || this.recovery || this.grip || !interactionPoints.includes(part)) return false;
    if (this.anchors) return this.anchors.touch(part);
    this.interruptOffer();
    this.gesture = null;
    this.attention.contact(this,part,options);
    return true;
  }

  // A pet is a contact, with no pin, impulse, or change in support.
  petHead(side) {
    if (!Number.isFinite(side) || !canPetHead(this)) return false;
    this.petUntil=this.time+.18;
    this.petAim=clamp(side,-1,1);
    return true;
  }

  pinnedParts() {
    return pinnedParts(this);
  }

  isFree(part) {
    return !pinnedParts(this).has(part);
  }

  get palmSupport(){
    const pad=this.lift?.doll?.palmState;
    return this.anchors?.support??(pad?.live.length?pad:undefined);
  }

  sampleSupport(palms,surfaces,dt) {
    if(this.anchors){
      this.support=null;
      return this.anchors.sampleSupport(palms,surfaces,dt);
    }
    if(this.lift?.doll&&this.grip?.rigid&&!this.lift.rise){
      this.support=null;
      return this.lift.doll.samplePalms(palms,surfaces,dt);
    }
    if(!palms||this.grip||this.lift||this.recovery){
      this.support=null;
      return;
    }
    const s=this.support??=new ContactSupport();
    return s.prepare(palms,surfaces,dt)?s:undefined;
  }

  carry(support) {
    if(this.grip||this.lift||this.recovery||this.anchors)return;
    this.initiative.finish(this);
    this.interruptOffer();
    this.offerTail=this.gesture=this.wristRelease=this.hand=null;
    this.tension=this.reach=0;
    this.anchors=new AnchorSuspension(this);
    this.anchors.carry(this,support);
    this.support=null;
  }

  pin(part, target = this.pose[part], opts = {}) {
    const rope = opts?.rope ?? 0;
    if (!interactionPoints.includes(part) || !validTarget(target) ||
        !Number.isFinite(rope) || rope < 0 || rope > 10) return false;
    this.recovery = null;
    this.initiative.finish(this);
    this.interruptOffer();
    this.offerTail = this.wristRelease = this.gesture = this.hand = this.stimulus = null;
    this.reach = this.tension = 0;
    this.ankles?.reset();
    this.joints?.reset();
    this.attention.cancel();
    this.grip = null;
    const existingLift = this.lift ?? null;
    if (this.lift) this.lift = null;
    this.anchors = this.anchors ?? new AnchorSuspension(this, existingLift);
    if (!this.anchors.pin(this, part, target, opts)) {
      if (!this.anchors.count && this.anchors.released) this.anchors = null;
      return false;
    }
    return true;
  }

  unpin(part) {
    return !!this.anchors?.unpin(part);
  }

  unpinAll() {
    return !!this.anchors?.unpinAll();
  }

  get pinned() {
    return this.anchors ? this.anchors.snapshot() : [];
  }

  get exertion() {
    return lifeExertionSnapshot(this);
  }

  waveBack() {
    if (!this.canOfferHand() || this.petWeight>.05) return false;
    this.gesture={part:'rightHand',start:this.time};
    this.attention.partner?.interact(this.time);
    return true;
  }

  grab(part, point = this.pose[part], arm) {
    if (this.anchors) {
      if ((!this.anchors.count&&!this.anchors.support) || !this.anchors.grab(part, point)) return false;
      this.grip = {part, rigid:true, target:[...point], guidance:{mode:'none'}};
      return true;
    }
    const ankle = !!this.ankles && (part==='leftAnkle' || part==='rightAnkle');
    if (this.lift || this.recovery || !validTarget(point) ||
        !(grips.includes(part) || ankle || this.joints?.accepts(part))) return false;
    const presented = this.interruptOffer(part);
    const side = part.startsWith('left') ? 'left' : 'right';
    const handoff = !presented && !!arm;
    if (handoff) point=adoptArm(this,side,arm);
    this.gesture = null;
    this.initiative.finish(this);
    const seen = this.attention.contact(this,part);
    const wrist = part.endsWith('Hand');
    const shoulder = part === 'leftShoulder' ? 1 : part === 'rightShoulder' ? -1 : 0;
    const armScale = wrist ? this.rig[side].arm/standardRig[side].arm : 1;
    this.grip = {part, seen, wrist, shoulder, ankle, armScale, yaw:this.yaw,
      input:[...point], bias:zero(), target: [...point], start: [...point], center: this.position,
      since: this.time, maxTravel: 0, shock: 0, dirty:false, cadence:0, sampleTime:null};
    this.grip.goal = this.grip.previousGoal = this.grip.input;
    this.grip.guidance = new Guidance(this.grip);
    // The presented hand is already at the pointer. Blending from a hanging
    // arm here would drop it on the first tick, then lift it a second time.
    this.wristRelease = null;
    this.closure = presented || handoff ? 0 : 1;
    if (presented) {
      // A late catch during withdrawal can still pin the moving wrist.
      // Only an outstanding invitation can be accepted.
      this.grip.presented = true;
      if (this.offerTail.outcome==='accepted') this.grip.offered = true;
    }
    if (handoff) {
      this.grip.handoff = true;
      this.grip.carry = 1;
    }
    if (presented || handoff) {
      this.hand = part;
      this.target = this.grip.target;
    }
    this.reach = presented || handoff ? 1 : 0;
    return true;
  }

  // Freeze the difference between the visible joint and the simulation
  // exactly once. Re-sampling that offset while dragging causes drift.
  beginLift(part,offset = zero()) {
    if (this.anchors && this.grip?.part===part && validTarget(offset))
      return this.anchors.calibrateGrab(part,offset);
    if (this.lift || this.anchors || this.recovery || !liftPoints.includes(part) || !validTarget(offset) ||
        (this.grip && this.grip.part!==part)) return false;
    this.initiative.finish(this);
    this.interruptOffer();
    this.offerTail = this.wristRelease = this.gesture = this.hand = this.stimulus = null;
    this.reach = this.tension = 0;
    this.ankles?.reset();
    this.joints?.reset();
    this.attention.cancel();
    this.attention.partner?.interact(this.time);
    this.lift = new RigidLift(this,part);
    this.lift.offset = [...offset];
    this.grip = {part,rigid:true,target:this.lift.target,guidance:{mode:'none'}};
    return true;
  }

  follow(yes) {
    if (this.lift || this.anchors) return false;
    return this.initiative.follow(this,yes === true);
  }

  move(point) {
    const g = this.grip;
    if (!g || !validTarget(point)) return false;
    if (this.anchors) {
      if (!g.rigid || !this.anchors.moveGrab(point)) return false;
      g.target = [...point];
      return true;
    }
    if (g.rigid) return this.lift.move(point);
    this.initiative.oppose(this,point);
    if (point[0]===g.goal[0] && point[1]===g.goal[1] && point[2]===g.goal[2]) return true;
    g.goal = [...point];
    // An out-and-back gesture batched into a single tap still counts as a drag.
    g.maxTravel = Math.max(g.maxTravel,length(sub(point,g.start)));
    g.target = add(point,g.bias);
    return true;
  }

  release(applyImpulse = true, pressSeconds, allowTap = true) {
    const g = this.grip;
    if (!g) return;
    if (this.anchors) {
      this.anchors.releaseGrab();
      this.grip = null;
      return;
    }
    if (g.rigid) {
      const pad=this.palmSupport;
      this.lift.release();
      if(pad){
        // Keep the free hand and the moving skeleton. No second calibration
        // or new target is created when a lifted wrist is released.
        this.anchors=new AnchorSuspension(this,this.lift);
        this.anchors.adoptLiftDoll(this);
        this.anchors.support=pad;
        this.lift=null;
      }
      this.grip = null;
      this.attention.partner?.interact(this.time);
      return;
    }
    // A fast flick may start and end between animation frames. A normal
    // release still delivers that last impulse. Cancelling or blurring never does.
    g.released = true;
    if (applyImpulse) loadGrip(g,g.goal);
    if (applyImpulse && !g.ankle && g.dirty && reactToPull(this,gripOffset(this))) return;
    this.initiative.finish(this);
    this.attention.release(this.time);
    // Both pinned starts need to ease out from full extension after release.
    if (g.presented || g.handoff) this.wristRelease = {time:this.time,carry:g.carry ?? 0};
    // The camera must confirm a spread before releasing. Exclude that
    // confirmation window from the length of an intentional quick tap.
    const held = pressSeconds ?? (this.time - g.since);
    if (applyImpulse && allowTap && !g.offered && (g.wrist || g.part === 'chest') && g.seen && g.maxTravel < .055 && held>=0 && held<.32) {
      this.gesture = {part: g.part, start: this.time};
    }
    this.grip = null;
    this.tension = 0;
  }

  get state() {
    if (this.anchors) return this.anchors.state;
    if (this.lift) return this.lift.rise ? 'rise' : !this.grip ? 'landing' :
      this.lift.airborne && !this.lift.balance?.flying ? 'suspended' : 'locked';
    if (this.recovery) {
      const elapsed = this.time - this.recovery.start;
      if (this.recovery.supine && elapsed >= .97) return elapsed < 1.82 ? 'lying' : 'rise';
      return elapsed < .64 ? 'stumble' : elapsed < 1.18 ? 'brace' : 'rise';
    }
    if (this.gesture) return this.gesture.part === 'chest' ? 'nod' : 'wave';
    if (this.offer) return 'offer';
    if (this.stride.step || length(this.velocity) > .09) return this.grip ? 'walk' : 'settle';
    return this.grip ? 'hold' : 'idle';
  }

  advance(seconds, onStep, beforeStep, push) {
    if (!Number.isFinite(seconds) || seconds < 0) return this.pose;
    // Discard stale wall time on resume; never integrate one giant impulse.
    const interval = Math.min(MAX_STEP, seconds);
    const samplePin = this.lift?.beginInterval();
    const grip = this.grip;
    const end = grip?.goal;
    const pull = samplePull(grip,this.time+this.remainder+interval,interval);
    this.remainder += interval;
    while (this.remainder >= DT - 1e-10) {
      this.remainder -= DT;
      beforeStep?.(this);
      const g = this.grip;
      if (g && !g.rigid) {
        // Scripted motions can supply a new point directly on each substep.
        // Never replay a stale endpoint after a release or change of owner.
        if (pull && g===grip && g.goal===end) pull(this.remainder);
        else loadGrip(g,g.goal);
      }
      this.time += DT;
      this.leisure?.advance(this,DT);
      if (!canPetHead(this)) this.petUntil=-Infinity;
      const pet=this.time<this.petUntil;
      this.petWeight=approach(this.petWeight,pet?1:0,pet?10:6,DT);
      this.petSide=approach(this.petSide,pet?this.petAim:0,9,DT);
      if (this.anchors || this.lift || this.recovery) this.stride.walk=null;
      if (this.anchors) {
        if (!this.anchors.advance(this,DT)) {
          this.anchors = null;
          this.grip = null;
          this.attention.partner?.interact(this.time);
        } else {
          applyLifeLayer(this,DT);
        }
        onStep?.(this);
        continue;
      }
      if (this.lift) {
        // Include the previous fractional tick when locating this substep
        // within the host's input interval. Zero time never advances a pin.
        const goal = samplePin?.(clamp(1-this.remainder/interval));
        const active = this.lift.advance(this,DT,goal);
        if (this.pose.rigid) this.pose.rigid.offset = [...this.lift.offset];
        if (!active) {
          this.lift = null;
          this.attention.partner?.interact(this.time);
        } else {
          applyLifeLayer(this,DT);
        }
        onStep?.(this);
        continue;
      }
      if (this.offer && !this.offer.advance(this,DT)) this.offer = null;
      if (this.offerTail && !this.offerTail.advance(this,DT)) this.offerTail = null;
      if (this.gesture && this.time - this.gesture.start > 1.35) this.gesture = null;
      this.stimulus = this.grip?.stimulus ?? this.scene?.(this.time,this.pose) ?? null;
      if (!this.recovery) balance(this,push);
      if (this.recovery) recover(this,DT);
      this.solve();
      onStep?.(this);
    }
    // The host reads its exact requested target, including on fractional
    // ticks. The next physics tick still integrates from the last sample.
    if (this.grip && !this.grip.rigid) {
      const g = this.grip;
      g.previousGoal = g.goal;
      if (g.input!==g.goal) g.target = add(g.goal,g.bias);
    }
    return this.pose;
  }

  solve() {
    solvePose(this);
  }
}
