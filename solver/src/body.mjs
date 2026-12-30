import {add, sub, mul, mix, flat, length, lerp, ease, clamp, delta, limit, rotate, approach, chain, turnTowards} from './math.mjs';
import {Initiative} from './initiative.mjs';
import {canOffer, HandOffer} from './hand-offer.mjs';
import {beckon} from './beckon.mjs';
import {Guidance} from './guidance.mjs';
import {Attention} from './attention.mjs';
import {CameraPartner} from './camera-partner.mjs';
import {RigidLift} from './rigid-lift.mjs';
import {naturalSwing} from './natural-swing.mjs';
import {Stride, sides, sign} from './stride.mjs';
import {relaxArm} from './supine.mjs';
import {fallExpression} from './fall-expression.mjs';
import {planCatch, recover, catchHand, clearKnee, palmHeight} from './recovery.mjs';
import {standardRig} from './rig.mjs';

const DT = 1/120;
const zero = () => [0,0,0];
const grips = ['leftHand','rightHand','chest','leftShoulder','rightShoulder','hips'];
const contacts = ['leftHand','rightHand','leftShoulder','rightShoulder'];
export const liftPoints = Object.freeze([...contacts,'leftElbow','rightElbow','hips',
  'leftKnee','rightKnee','leftAnkle','rightAnkle']);
const segment = (from, to, t) => ease((t-from)/(to-from));
const validTarget = p => Array.isArray(p) && p.length === 3 && p.every(v => Number.isFinite(v) && Math.abs(v) < 1e4);
// Blend into the reach limit over the last 25 mm without exceeding either bound.
const ceiling = (y, limit) => Math.min(y,limit)-Math.max(.025-Math.abs(y-limit),0)**2/.1;

// A force-driven horizontal mass, a footstep planner and a constrained skeleton.
// All inputs are world points; rendering, game logic and networking live outside the solver.
export class Body {
  constructor({scene = null, workspace = null, joints = null, ankles = null, cameraPartner = false, rig = standardRig} = {}) {
    this.rig = rig;
    this.scene = scene;
    this.workspace = workspace;
    this.joints = joints;
    this.ankles = ankles;
    this.stimulus = null;
    this.time = this.remainder = this.yaw = this.look = this.nod = this.tilt = this.lean = 0;
    this.stride = new Stride();
    this.position = zero();
    this.velocity = zero();
    this.grip = this.recovery = this.gesture = this.lift = null;
    this.offer = this.offerTail = this.offeredRelease = null;
    this.closure = 1;
    this.compression = this.compressionSpeed = 0;
    this.startle = this.guard = this.strain = this.company = 0;
    this.attention = new Attention();
    if (cameraPartner) this.attention.partner = new CameraPartner();
    this.initiative = new Initiative();
    this.attentionWeight = 0;
    this.leftShrug = this.rightShrug = this.nodGesture = this.shoulderTwist = 0;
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
    this.attention.notice(contacts.includes(part) ? part : null);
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
    this.offeredRelease = null;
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

  touch(part) {
    if (this.lift || this.recovery || this.grip || !contacts.includes(part)) return false;
    this.interruptOffer();
    this.gesture = null;
    this.attention.contact(this,part);
    return true;
  }

  grab(part, point = this.pose[part]) {
    const ankle = !!this.ankles && (part==='leftAnkle' || part==='rightAnkle');
    if (this.lift || this.recovery || !validTarget(point) ||
        !(grips.includes(part) || ankle || this.joints?.accepts(part))) return false;
    const presented = this.interruptOffer(part);
    this.gesture = null;
    this.initiative.finish(this);
    const seen = this.attention.contact(this,part);
    const wrist = part.endsWith('Hand');
    const shoulder = part === 'leftShoulder' ? 1 : part === 'rightShoulder' ? -1 : 0;
    const side = part.startsWith('left') ? 'left' : 'right';
    const armScale = wrist ? this.rig[side].arm/standardRig[side].arm : 1;
    this.grip = {part, seen, wrist, shoulder, ankle, armScale, yaw:this.yaw,
      input:[...point], bias:zero(), target: [...point], start: [...point], center: this.position,
      since: this.time, maxTravel: 0, shock: 0, dirty:false};
    this.grip.guidance = new Guidance(this.grip);
    // The presented hand is already at the pointer. Blending from a hanging
    // arm here would drop it on the first tick, then lift it a second time.
    this.offeredRelease = null;
    this.closure = presented ? 0 : 1;
    if (presented) {
      // A late catch during withdrawal can still pin the moving wrist.
      // Only an outstanding invitation can be accepted.
      this.grip.presented = true;
      if (this.offerTail.outcome==='accepted') this.grip.offered = true;
      this.hand = part;
      this.target = this.grip.target;
    }
    this.reach = presented ? 1 : 0;
    return true;
  }

  // Freeze the difference between the visible joint and the simulation
  // exactly once. Re-sampling that offset while dragging causes drift.
  beginLift(part,offset = zero()) {
    if (this.lift || this.recovery || !liftPoints.includes(part) || !validTarget(offset) ||
        (this.grip && this.grip.part!==part)) return false;
    this.initiative.finish(this);
    this.interruptOffer();
    this.offerTail = this.offeredRelease = this.gesture = this.hand = this.stimulus = null;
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
    if (this.lift) return false;
    return this.initiative.follow(this,yes === true);
  }

  move(point) {
    const g = this.grip;
    if (!g || !validTarget(point)) return false;
    if (g.rigid) return this.lift.move(point);
    this.initiative.oppose(this,point);
    const travel = length(sub(point, g.input));
    if (travel > 1e-6) g.dirty = true;
    g.shock = Math.min(2.5, g.shock + travel);
    g.input = [...point];
    g.target = add(point,g.bias);
    g.maxTravel = Math.max(g.maxTravel, length(sub(point,g.start)));
    return true;
  }

  release(tap = true) {
    const g = this.grip;
    if (!g) return;
    if (g.rigid) {
      this.lift.release();
      this.grip = null;
      this.attention.partner?.interact(this.time);
      return;
    }
    // A fast flick may start and end between animation frames. A normal
    // release still delivers that last impulse. Cancelling or blurring never does.
    g.released = true;
    if (tap && !g.ankle && g.dirty && this.react(this.pull())) return;
    this.initiative.finish(this);
    this.attention.release(this.time);
    if (g.presented) this.offeredRelease = this.time;
    if (tap && !g.offered && (g.wrist || g.part === 'chest') && g.seen && g.maxTravel < .055 && this.time - g.since < .32) {
      this.gesture = {part: g.part, start: this.time};
    }
    this.grip = null;
    this.tension = 0;
  }

  pull() {
    const g = this.grip;
    // A shoulder moves around the trunk as it turns. Follow its original
    // lever arm without feeding breathing or a crouch back into the feet.
    const anchor = g.shoulder ? rotate(g.guidance.anchor,this.yaw-g.yaw) : g.guidance.anchor;
    const offset = sub(sub(g.target,this.position),anchor);
    offset[1] = g.target[1]-g.start[1];
    return offset;
  }

  react(offset) {
    const g = this.grip;
    g.dirty = false;
    const excess = length(flat(offset)) + .85*Math.max(0,-offset[1]);
    // In a moving stance a one-tick yank past arm's reach can topple
    // the body even from a crossed wrist. Use the current torso and
    // the latest hand sample, never the grip's pre-turn world bearing.
    const reach = flat(sub(g.target,this.position));
    const overreach = (g.wrist || g.part === 'chest') && g.guidance.jumped(g.target) &&
      length(this.velocity) > .25 && length(reach) > 1.01;
    if ((excess > 1.06 || overreach) && g.shock > .72) {
      this.stumble(overreach ? reach : offset);
      return true;
    }
    // A shorter impulse can be caught with a balancing step. Oppose it with
    // the free arm and absorb the landing in the knees, then settle.
    const impulse = segment(.4,.86,excess)*segment(.37,.66,g.shock);
    if (impulse > this.startle) {
      const kick = limit(mul(flat(offset),1.9),1);
      this.velocity = limit(add(this.velocity,mul(kick,.86*(impulse-this.startle))),1.35);
      this.startle = impulse;
    }
    return false;
  }

  get state() {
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

  advance(seconds, onStep, beforeStep) {
    if (!Number.isFinite(seconds) || seconds < 0) return this.pose;
    // Discard stale wall time on resume; never integrate one giant impulse.
    this.remainder += Math.min(.15, seconds);
    while (this.remainder >= DT - 1e-10) {
      this.remainder -= DT;
      beforeStep?.(this);
      this.time += DT;
      if (this.lift) {
        const active = this.lift.advance(this,DT);
        if (this.pose.rigid) this.pose.rigid.offset = [...this.lift.offset];
        if (!active) {
          this.lift = null;
          this.attention.partner?.interact(this.time);
        }
        onStep?.(this);
        continue;
      }
      if (this.offer && !this.offer.advance(this,DT)) this.offer = null;
      if (this.offerTail && !this.offerTail.advance(this,DT)) this.offerTail = null;
      if (this.gesture && this.time - this.gesture.start > 1.35) this.gesture = null;
      this.stimulus = this.grip?.stimulus ?? this.scene?.(this.time,this.pose) ?? null;
      if (!this.recovery) this.balance();
      if (this.recovery) recover(this,DT);
      this.solve();
      onStep?.(this);
    }
    return this.pose;
  }

  balance() {
    const g = this.grip;
    let load;
    let force = zero(), direction = this.yaw, crouch = 0, shoulderRoll = 0;
    if (g?.ankle) {
      this.hand = null;
      this.tension = 0;
    } else if (g) {
      const offset = this.pull();
      if (g.dirty && this.react(offset)) return;
      if (!this.initiative.assisted) g.guidance.advance(this,offset,DT);
      const horizontal = flat(offset), distance = length(horizontal);
      load = this.joints?.load(this,offset);
      const slack = load?.slack ?? (g.wrist ? .15*g.armScale : .04);
      crouch = load?.crouch ?? clamp((-offset[1]-.018) * (g.wrist ? .5 : .83), -.014, .32);
      // A compliant grip. Small pulls are absorbed by the arm before the feet follow.
      force = limit(mul(horizontal, 26 * Math.max(0, 1-slack/Math.max(.001,distance))), 10.4);
      this.tension = clamp((distance - slack*.4) * 1.45 + Math.abs(offset[1])*.45);
      g.shock *= Math.exp(-DT*6);
      if (distance > .095) {
        const desired = Math.atan2(horizontal[0], horizontal[2]);
        direction += delta(this.yaw, desired) * ease((distance-.16)/.48);
      }
      if (g.shoulder) shoulderRoll = -g.shoulder*clamp(.9*offset[1],-.18,.18);
      if (load?.roll) shoulderRoll = load.roll;
      ({force,direction} = g.guidance.drive(horizontal,force,this.yaw,direction));
      this.reach = g.wrist ? approach(this.reach, 1, 22, DT) : 0;
      this.hand = g.wrist ? g.part : null;
    } else if (this.offeredRelease != null) {
      this.reach = 1-segment(0,.52,this.time-this.offeredRelease);
      if (!this.reach) this.offeredRelease = null;
    } else {
      this.reach = approach(this.reach, 0, 10, DT);
    }
    this.strain = g ? g.guidance.strain : approach(this.strain,0,11,DT);
    this.company = g ? g.guidance.cooperation : approach(this.company,0,9,DT);
    const attention = this.attention.advance(this,DT);
    load?.aim?.(attention);
    this.joints?.settle(load,DT);
    const {head,pitch,turn,offer} = attention;
    ({force,direction} = this.initiative.drive(this,force,direction));
    direction += turn;
    this.attentionWeight = approach(this.attentionWeight,offer,8,DT);
    this.startle *= Math.exp(-DT*4.6);
    this.guard = approach(this.guard,this.startle,19,DT);
    crouch += .102*this.guard + .034*this.strain*(1-this.guard);
    // Both feet stay planted when pressed down. Allow a small rebound on release.
    this.compressionSpeed += ((crouch - this.compression)*184 - this.compressionSpeed*19)*DT;
    this.compression += this.compressionSpeed*DT;
    // Unit mass with viscous damping. Momentum continues briefly after release.
    const damping = g ? 8.3 : 9.5;
    this.velocity = add(this.velocity, mul(sub(force, mul(this.velocity,damping)),DT));
    // Plan gait from achievable travel, including any host workspace limit.
    if (this.workspace) this.velocity = this.workspace.velocity(this.position,this.velocity,DT);
    const speed = length(this.velocity);
    this.yaw += clamp(delta(this.yaw, direction)*5, -2.85, 2.85)*DT;
    const previous = this.position;
    if (!this.ankles?.advance(this,DT)) {
      this.position = this.stride.advance(add(this.position, mul(this.velocity, DT)), this.velocity, this.yaw, DT);
    }
    this.initiative.yieldGrip(this,previous);
    if (g) {
      const {strength,direction:lead} = this.initiative;
      this.target = strength ? add(g.target,mul(add(mul(lead,.11),[0,.14,0]),strength)) : g.target;
    }
    this.steps = this.stride.count;
    const active = this.initiative;
    const weightShift = active.phase === 'tug' ? mul(active.direction,.10*active.strength) : zero();
    const local = rotate(add(weightShift,add(mul(force,.013),mul(this.velocity,.075))),-this.yaw);
    const effort = 1-.64*this.company+.20*this.strain;
    this.tilt = approach(this.tilt, local[0]*effort+shoulderRoll, 9, DT);
    this.lean = approach(this.lean, local[2]*effort + .022*speed + this.compression*.93, 9, DT);
    this.look += clamp((head-this.look)*10,-4.6,4.6)*DT;
    this.nod = approach(this.nod, pitch, 8, DT);
  }

  stumble(offset) {
    this.cancelOffer();
    this.offer = this.offerTail = this.offeredRelease = null;
    this.recovery = planCatch(this,offset);
    this.ankles?.reset();
    this.joints?.reset();
    this.initiative.finish(this);
    this.attention.cancel();
    this.company = this.strain = 0;
    this.grip = this.gesture = this.stride.step = null;
    this.startle = 0;
    this.velocity = zero();
    this.tension = 0;
    this.falls++;
  }

  solve() {
    const {yaw, stride, time, recovery, gesture} = this;
    const world = v => rotate(v,yaw);
    const cycle = recovery?.phase ?? 0;
    const drop = (recovery?.seated ? .838 : .49) * (recovery?.bend ?? 0);
    const catchWeight = recovery?.brace ?? 0;
    const palmWeight = segment(.19,.555,cycle)-segment(recovery?.seated ? 1.39 : 1.57,1.98,cycle);
    // Clear the knuckles before turning the wrist back towards the forearm.
    const floor = lerp(.081,palmHeight,palmWeight) + .028*Math.sin(Math.PI*palmWeight);
    const recline = recovery?.supine?.back ?? 0;
    const breath = Math.sin(time*2.46)*(1-.75*recline);
    const pulse = gesture ? time-gesture.start : 0;
    const gestureAmount = segment(0,.36,pulse) - segment(.94,1.35,pulse);
    // A tap may interrupt a nod or switch shoulders mid-flinch. The old
    // response releases continuously even if a fall has just taken over.
    const {shrug:drive,side:touched} = this.attention;
    // Rotate both shoulders as a pair. Twisting the whole stance here
    // would make a straight drag steer continually toward the free side.
    const heldShoulder = this.grip?.shoulder;
    const offer = this.offer ?? this.offerTail;
    const present = offer?.weight ?? 0;
    const twist = heldShoulder ? -heldShoulder*clamp(rotate(this.pull(),-yaw)[2]*.85,-.22,.22)
      : offer ? -.085*offer.sign*present : 0;
    this.shoulderTwist = approach(this.shoulderTwist,twist,12,DT);
    for (const side of sides) {
      const key = side+'Shrug';
      const goal = touched === sign(side) ? drive : 0;
      this[key] = approach(this[key],goal,goal > this[key] ? 35 : 15,DT);
    }
    const shrug = Math.max(this.leftShrug,this.rightShrug);
    const impulse = gesture?.part === 'chest' ? gestureAmount*Math.sin(pulse*8) : 0;
    this.nodGesture += clamp(impulse-this.nodGesture,-10*DT,10*DT);
    const nod = this.nodGesture;
    const lean = this.lean - .092*shrug + .02 + .009*breath - nod*.075 + .044*present;
    const roll = this.tilt - .087*(this.leftShrug-this.rightShrug) + .014*Math.sin(time*1.7) - stride.shift*.59;
    const sway = stride.shift + .009*Math.sin(time*1.7)*(1-recline);
    const hips = add(this.position,world([sway, .929+.004*breath+.012*stride.lift-drop-this.compression,-.5*this.compression]));
    if (this.workspace && !recovery) this.workspace.fitHips(hips);
    // Compress the pelvis rather than stretching a planted leg on a long stride.
    for (const side of sides) {
      const hip = add(hips,world([.096*sign(side),0,0]));
      const ankle = stride.feet[side].position;
      const d = length(flat(sub(hip,ankle)));
      const reach = this.rig[side].leg-.004;
      hips[1] = ceiling(hips[1],ankle[1]+Math.sqrt(Math.max(0,reach**2-d*d)));
    }
    if (this.pose && cycle < .15) hips[1] = Math.min(hips[1], this.pose.hips[1] + .64*DT);
    const up = world([Math.sin(roll)*Math.cos(lean),Math.cos(roll)*Math.cos(lean),Math.sin(lean)]);
    const along = h => add(hips,mul(up,h));
    const headPitch = this.nod + .22*shrug + lean*.75 + nod*.29 + .018*Math.sin(time*2.1);
    const headYaw = yaw + this.look + .038*Math.sin(time*1.55);
    const neck = along(.52);
    const head = add(neck, rotate([0,.147*Math.cos(headPitch),.147*Math.sin(headPitch)],headYaw));
    // A brief touch may end before the fingers close. On release or a fall
    // relax from the last actual curl, even when it was still zero.
    if (this.grip?.presented) this.closure = segment(0,.24,time-this.grip.since);
    // A tucked leg needs the pelvis to roll back with it until the thigh
    // has cleared the chest. Keep the existing full recline on the floor.
    const seatTilt = recovery?.seated ? .49*(segment(.22,.65,cycle)-segment(1.50,2.05,cycle)) : 0;
    const p = {hips, spine:along(.16), chest:along(.39), neck, head, yaw, headYaw, headPitch,
      invitation:this.initiative.snapshot(this),
      grasp:{side:this.hand,weight:this.reach*this.closure},
      stimulus:this.stimulus, guidance:this.grip?.guidance.mode ?? 'none',
      lean, roll, gaze:this.attention.snapshot(), held:this.grip?.part ?? null, brace:palmWeight,
      seated:!!recovery?.seated, pelvisPitch:-lerp(seatTilt,1.50,recovery?.supine?.pelvis ?? 0),
      recline,
      support:segment(.23,.56,cycle)-segment(recovery?.seated ? 1.33 : 1.53,1.97,cycle)};
    if (offer) p.offer = offer.snapshot();
    if (recovery) {
      const face = p.expression = fallExpression(recovery.supine?.age ?? cycle,recovery.seated,recovery.first,recovery.intensity,cycle);
      p.gaze.x = face.x;
      p.gaze.y = face.y;
      p.gaze.blink = face.blink;
      p.gaze.wide = face.surprise;
    }
    // Keep a short withdrawal arc on the free arm after the intention
    // itself has ended. A balance recovery always takes priority.
    if (p.invitation || recovery) {
      this.shown = p.invitation;
      this.shownAt = time;
    }
    let gestureTarget = p.invitation;
    if (!gestureTarget && this.shown && time-this.shownAt < .32) {
      gestureTarget = {...this.shown,show:this.shown.show*(1-segment(0,.32,time-this.shownAt))};
    }
    const pace = length(this.velocity);
    this.walking = approach(this.walking,recovery || gesture ? 0 : segment(.08,.56,pace),10,DT);
    for (const side of sides) {
      const s = sign(side), foot = stride.feet[side];
      const limb = this.rig[side];
      const catches = recovery?.plan.palms[side];
      p[side+'Brace'] = catches ? p.brace : 0;
      p[side+'Support'] = catches ? p.support : 0;
      const palmFloor = catches ? floor : .081;
      const hip = p[side+'Hip'] = add(hips,world([.096*s,0,0]));
      // Once seated, the shins are almost parallel to the standing knee pole.
      // Bend toward the ceiling through that transition to keep both knees up.
      const kneeUp = recovery?.seated ? catchWeight : 0;
      const turnout = recovery?.first === s ? recovery.kneeOut : recovery?.trailingOut ?? 0;
      const poleLeg = world([(.105+turnout)*s+(this.joints?.pole[side] ?? 0),kneeUp,1]);
      const [knee, ankle] = chain(hip,foot.position,poleLeg,limb.thigh,limb.shin);
      const joint = recovery ? clearKnee(hip,knee,ankle,side,yaw) : knee;
      if (recovery) p[side+'KneePole'] = joint===knee ? poleLeg : sub(joint,hip);
      p[side+'Knee'] = joint;
      p[side+'Ankle'] = ankle;
      p[side+'Toe'] = add(ankle, rotate([0,-.045*Math.cos(foot.pitch)-.15*Math.sin(foot.pitch),
        .15*Math.cos(foot.pitch)-.045*Math.sin(foot.pitch)],foot.yaw));
      const swing = naturalSwing(stride,pace,side,this.walking);
      const socket = [.19*s*Math.cos(roll),-.19*s*Math.sin(roll)+.032*this[side+'Shrug'],0];
      const shoulder = p[side+'Shoulder'] = add(along(.42),
        world(rotate(add(socket,swing.shoulder),this.shoulderTwist)));
      const idle = .012*Math.sin(time*2.08 + s*.46);
      let wrist = add(shoulder,world(add(swing.offset,[s*idle,0,idle])));
      wrist = add(wrist,world(mul([s*.022,.047,.065],Math.max(0,s*this.attentionWeight))));
      wrist = add(wrist,world(mul([s*.30,.32,.097],this.guard)));
      if (!recovery && this.hand !== side+'Hand') {
        wrist = add(wrist,world(mul([s*.127,.13,-.145],this.strain*(1-this.guard))));
        wrist = beckon(shoulder,wrist,side,yaw,gestureTarget);
        if (offer?.side === side && offer.phase !== 'accepted')
          wrist = offer.wrist(shoulder,wrist,yaw,time);
      }
      // Swing, invitation and wave are authored in the reference arm's
      // space. The pointer, contact points and ground stay in world metres.
      const armScale = limb.arm/standardRig[side].arm;
      if (armScale!==1) wrist = add(shoulder,mul(sub(wrist,shoulder),armScale));
      if (this.hand === side+'Hand' && this.reach > .001) {
        wrist = mix(wrist,this.target,this.reach);
        // Guide a cross-body pull around the chest, not through the ribcage.
        const local = rotate(sub(wrist,hips), -yaw);
        const center = rotate(sub(along(clamp(local[1],0,.65)),hips),-yaw);
        const margin = .205 + .059*segment(.38,.53,local[1]);
        const sideGap = s*(local[0]-center[0]);
        const inset = ease((margin+.098-sideGap)/.12);
        const clearance = segment(-.29,-.13,local[1])*(1-segment(.79,.93,local[1]));
        // Crossing the midline requires extra room for the elbow, even with
        // the arm at full extension. Let a distant pull turn the body instead.
        const cross = ease((.15-sideGap)/.29);
        const front = center[2]+margin*Math.sqrt(1-clamp(sideGap/margin)**2)+.215*cross;
        local[0] = lerp(local[0],center[0]+s*Math.max(-.135,sideGap),clearance);
        local[2] = lerp(local[2],Math.max(local[2],front),clearance*inset);
        wrist = add(hips,world(local));
      }
      if (gesture?.part === side+'Hand') {
        wrist = mix(wrist, add(shoulder,world(mul([s*(.204+.115*Math.sin(16*pulse)),.284,.212],armScale))),gestureAmount);
      }
      if (recovery) {
        wrist = catchHand(recovery,side,cycle,shoulder,wrist);
        p[side+'PalmYaw'] = recovery.heading + s*(recovery.seated ? 1.94 : .30);
        wrist[1] = Math.max(palmFloor,wrist[1]);
      }
      // Open the elbow with the fingers. Pinning an offered wrist instantly
      // must not also swing its elbow out in one tick.
      const open = Math.max(segment(-.49,-.23,wrist[1]-shoulder[1]),catchWeight,
        this.hand === side+'Hand' ? this.reach*this.closure : 0,gesture?.part === side+'Hand' ? gestureAmount : 0);
      const pole = world(mix([s*.43,-.89,-1],[s*1.23,-.89,-.74],open));
      let [elbow, hand] = chain(shoulder,wrist,pole,limb.upper,limb.fore);
      if (this.grip?.arm && this.grip.part===side+'Elbow') {
        [elbow,hand] = this.joints.arm(this.grip,side,shoulder,yaw);
      }
      if (recovery?.supine) [elbow, hand] = relaxArm(recovery,s,shoulder,elbow,hand);
      if (this.pose) {
        const prev = this.pose;
        const upper = sub(prev[side+'Elbow'],prev[side+'Shoulder']);
        const lower = sub(prev[side+'Hand'],prev[side+'Elbow']);
        // A released hand needs time to untwist before it rejoins the arm swing.
        const returning = !this.grip && !gesture && !recovery && this.reach > .01 && this.hand === side+'Hand';
        const forearm = turnTowards(lower, sub(hand,elbow), (returning ? 9 : 14)*DT);
        elbow = add(shoulder,turnTowards(upper, sub(elbow,shoulder), 11*DT));
        hand = add(elbow,forearm);
        if (hand[1] < palmFloor && recovery) {
          const y = palmFloor-elbow[1];
          const horizontal = flat(forearm);
          const span = Math.sqrt(Math.max(0,limb.fore**2-y*y));
          hand = add(elbow,mul(horizontal,span/Math.max(length(horizontal),1e-8)));
          hand[1] = palmFloor;
        }
      }
      p[side+'Elbow'] = elbow;
      p[side+'Hand'] = hand;
    }
    this.previousPose = this.pose;
    this.pose = p;
  }
}
