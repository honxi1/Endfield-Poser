import {Vector3} from 'three';
import {add, clamp, ease, limit, sub} from '../model/math.mjs';
import {interactionPoints, liftPoints, validTarget} from '../model/interaction-points.mjs';
import {SuspendedBody} from './suspended-body.mjs';
import {RigidLift, liftSpeed} from './rigid-lift.mjs';
import {LiftRise} from './lift-rise.mjs';
import {SuspensionExertion} from './suspension-exertion.mjs';

const minFloor = .06;
const maxRope = 10;
const maxPullSpeed = 6;

// Approximate anatomical chain lengths between interaction parts so a mouse drag
// on a free part cannot pull past the taut reach of rigid pins like a slingshot.
const chainEdges = [
  ['hips', 'chest', .39],
  ['chest', 'head', .28],
  ['chest', 'leftShoulder', .16], ['leftShoulder', 'leftElbow', .255], ['leftElbow', 'leftHand', .245],
  ['chest', 'rightShoulder', .16], ['rightShoulder', 'rightElbow', .255], ['rightElbow', 'rightHand', .245],
  ['hips', 'leftKnee', .50], ['leftKnee', 'leftAnkle', .415],
  ['hips', 'rightKnee', .50], ['rightKnee', 'rightAnkle', .415],
];
const reachCache = new Map();
function maxReach(a, b) {
  if (a === b) return 0;
  const key = a < b ? a + '|' + b : b + '|' + a;
  if (reachCache.has(key)) return reachCache.get(key);
  const dist = new Map([[a, 0]]);
  for (let i = 0; i < 8; i++) {
    for (const [u, v, w] of chainEdges) {
      if (dist.has(u) && (!dist.has(v) || dist.get(u) + w < dist.get(v))) dist.set(v, dist.get(u) + w);
      if (dist.has(v) && (!dist.has(u) || dist.get(v) + w < dist.get(u))) dist.set(u, dist.get(v) + w);
    }
  }
  const r = (dist.get(b) ?? 1.2) * 0.96;
  reachCache.set(key, r);
  return r;
}

function clampToRigidAnchors(part, target, anchors) {
  const out = new Vector3(target[0], Math.max(target[1], minFloor), target[2]);
  for (let pass = 0; pass < 3; pass++) {
    for (const a of anchors.values()) {
      if (a.part === part) continue;
      const limitDist = maxReach(a.part, part) + (a.rope || 0);
      const ax = a.current[0], ay = a.current[1], az = a.current[2];
      const dx = out.x - ax, dy = out.y - ay, dz = out.z - az;
      const d = Math.hypot(dx, dy, dz);
      if (d > limitDist && d > 1e-6) {
        const s = limitDist / d;
        out.set(ax + dx * s, Math.max(minFloor, ay + dy * s), az + dz * s);
      }
    }
  }
  return out;
}

export class AnchorSuspension {
  constructor(body, existingLift = null) {
    this.anchors = new Map();
    this.lift = existingLift;
    this.doll = existingLift?.doll ?? null;
    this.released = false;
    this.airborne = existingLift ? (existingLift.airborne && !existingLift.balance?.flying) : false;
    this.drop = 0;
    this.drag = null;
    this.rise = null;
    this.exertion = new SuspensionExertion();
    this._body = body;
  }

  get count() {
    return this.anchors.size;
  }

  get state() {
    if(this.support&&!this.count&&!this.drag)return this.released?'landing':this.airborne?'suspended':'settle';
    if ((this.armSupport||this.lift?.plant?.from.rigid?.supported) && this.released && this.lift?.plant) return 'landing';
    if (this.lift) return this.lift.rise ? 'rise' : !this.count ? (this.lift.airborne ? 'landing' : 'locked') :
      (this.lift.airborne && !this.lift.balance?.flying) ? 'suspended' : 'locked';
    return this.rise ? 'rise' : this.released ? 'landing' : this.airborne ? 'suspended' : 'locked';
  }

  carry(body,support) {
    this.support=support;
    // Keep the same display calibration and foot handoff when a trigger
    // takes over from a palm. This flag confers no contact force.
    this.fromSupport=true;
    this.doll=new SuspendedBody(body,'hips');
    this.doll.palmState=support;
  }

  // A released body can settle back onto real contacts during a handoff,
  // but a fall from an unrelated grab cannot acquire a resting palm.
  get receiving(){
    return (this.fromSupport||this.doll?.palmState?.weight)&&this.airborne&&(!this.released||this.drop<.12);
  }

  get acceptsContact(){
    return !this.rise&&!!(this.count||this.drag||this.doll&&this.receiving);
  }

  sampleSupport(palms,surfaces,dt){
    if(!this.doll||this.rise||this.lift||(!this.support&&!this.acceptsContact))return;
    const held=!!(this.drag||this.count);
    const live=this.doll.samplePalms(palms,surfaces,dt,this.receiving);
    // Keep the empty report during a free landing. A grip only needs the
    // report when the other hand is actually supporting the body.
    if(live||held)this.support=live;
    return live;
  }

  adoptLiftDoll(body) {
    if (!this.lift) return;
    // Keep the speed of a lift already in motion. Two pins submitted in
    // one tick must start at the same speed in either command order.
    const pin = this.anchors.get(this.lift.part);
    if (pin) {
      pin.current = [...this.lift.target];
      pin.fromLift = this.lift.age > 0;
      if (this.lift.offset) pin.offset = [...this.lift.offset];
    }
    this.doll = this.lift.doll ?? new SuspendedBody(body, this.lift.part);
    this.lift = null;
  }

  pin(body, part, target = body.pose[part], {rope = 0} = {}) {
    if (!interactionPoints.includes(part) || !validTarget(target) ||
        !Number.isFinite(rope) || rope < 0 || rope > maxRope) return false;
    const offset = this.drag?.part === part && !rope ? this.drag.offset : undefined;
    this.releaseGrab();
    const nextTarget = [target[0], Math.max(target[1], minFloor), target[2]];
    // A released lift ignores move() and would later retire the new pin.
    // A grabbed lift with no anchors can also belong to the opposite limb.
    // Keep a live airborne body, otherwise start at the current blended pose.
    if (this.lift && !this.anchors.size && (this.lift.released || this.lift.part!==part)) {
      this.doll = this.lift.rise ? null : this.lift.doll ?? null;
      this.lift = null;
    }
    this.armSupport = null;
    const singleLiftEligible = (this.anchors.size === 0 || (this.anchors.size === 1 && this.anchors.has(part))) &&
      rope === 0 && !this.drag && liftPoints.includes(part);
    if (singleLiftEligible) {
      if (this.lift && this.lift.part === part && !this.lift.released) {
        this.lift.move(nextTarget);
      } else if (!this.lift && !this.doll && !this.rise && body.pose.hips[1] > .72) {
        this.lift = new RigidLift(body, part, nextTarget);
      } else if (!this.lift) {
        if (this.rise) {
          this.rise = null;
          this.doll = new SuspendedBody(body, part);
        } else if (!this.doll) {
          this.doll = new SuspendedBody(body, part);
        }
      }
    } else {
      this.adoptLiftDoll(body);
      if (this.rise) {
        this.rise = null;
        this.doll = new SuspendedBody(body, part);
      } else if (!this.doll) {
        this.doll = new SuspendedBody(body, part);
      }
    }
    const prev = this.anchors.get(part);
    // Even a tiny pointer update can arrive halfway through a long
    // sweep. Only the physics step advances the point of contact.
    if (prev) {
      prev.target = nextTarget;
      prev.rope = rope;
      if (rope) prev.offset = undefined;
    } else {
      const start = this.lift ? this.lift.target : (this.doll?.[part]?.p.toArray() ?? body.pose[part]);
      this.anchors.set(part, {
        part, target: nextTarget, rope, offset,
        current: [start[0], Math.max(start[1], minFloor), start[2]],
      });
    }
    this.released = false;
    this.drop = 0;
    return true;
  }

  unpin(part) {
    if (!this.anchors.delete(part)) return false;
    return this.afterUnpin();
  }

  unpinAll() {
    if (!this.count) return false;
    this.anchors.clear();
    return this.afterUnpin();
  }

  afterUnpin() {
    this.doll?.dampRelease();
    // Two incompatible goals may have left the surviving joint short of
    // its requested point. Start the single-constraint solve at the visible
    // joint, then take up the remaining distance at a bounded speed.
    if(this.count===1&&this.doll){
      const a=this.anchors.values().next().value;
      const p=this._body.pose[a.part];
      if(!a.rope&&!a.part.endsWith('Hand')&&p&&Math.hypot(...sub(a.target,p))>.012){
        a.current=[...p];a.catchUp=true;
      }
    }
    // A separate pointer may still be pulling. Reporting a landing now
    // would make the host drop capture before it can send the release.
    if (!this.count && !this.drag) {
      this.released = true;
      this.drop = 0;
      if (this.lift) this.lift.release();
    }
    return true;
  }

  grab(part, target) {
    if (this.rise || !interactionPoints.includes(part) || !validTarget(target)) return false;
    this.adoptLiftDoll(this._body);
    this.drag = {part, target: [target[0], Math.max(target[1], minFloor), target[2]]};
    this.released = false;
    this.drop = 0;
    return true;
  }

  moveGrab(point) {
    if (!this.drag || !validTarget(point)) return false;
    const clamped = [point[0], Math.max(point[1], minFloor), point[2]];
    this.drag.target = clamped;
    const existing = this.anchors.get(this.drag.part);
    if (existing) existing.target = [...clamped];
    return true;
  }

  // A second wrist can opt into the first wrist's measured display frame.
  // Raw pins stay in solver space. Do not silently translate either goal.
  calibrateGrab(part, offset) {
    const first = this.anchors.values().next().value;
    if (this.count !== 1 || !first.offset || first.rope || first.part === part ||
        this.drag?.part !== part || !part.endsWith('Hand') || !first.part.endsWith('Hand') ||
        first.offset.some((v,i)=>Math.abs(v-offset[i])>1e-6)) return false;
    this.drag.offset = first.offset;
    return true;
  }

  releaseGrab() {
    if (!this.drag) return;
    this.drag = null;
    this.doll?.dampRelease();
    if (this.anchors.size === 0) {
      this.released = true;
      this.drop = 0;
    }
  }

  touch(part) {
    if (this.rise || !interactionPoints.includes(part)) return false;
    this.exertion.onTouch(part);
    return true;
  }

  notice(part) {
    if (this.rise) return;
    this.exertion.onNotice(part);
  }

  snapshot(current = false) {
    const out = [];
    for (const a of this.anchors.values()) {
      out.push({part: a.part, target: [...(current ? a.current : a.target)], rope: a.rope});
    }
    return out;
  }

  exertionSnapshot() {
    return this.rise ? null : this.exertion.snapshot();
  }

  advance(body, dt) {
    const before=body.pose.grasp;
    const active=this.solve(body,dt);
    // Keep the legacy primary grasp for older hosts. A second wrist has
    // its own loading and release, including during the landing handoff.
    const heldByInput=part=>this.anchors.has(part) || this.drag?.part===part;
    const both=heldByInput('leftHand') && heldByInput('rightHand');
    if (both && !this.wrists) {
      this.wrists={left:before?.side==='leftHand' ? before.weight : 0,
        right:before?.side==='rightHand' ? before.weight : 0};
    }
    if (this.wrists && body.pose.rigid) {
      const weights={};
      let settled=true;
      for (const side of ['left','right']) {
        const held=heldByInput(side+'Hand');
        const phase=clamp(this.wrists[side]+dt*(held ? 1/.12 : -1/.20));
        weights[side]=ease(phase);
        this.wrists[side]=phase;
        if (phase!==Number(held)) settled=false;
      }
      body.pose.rigid.wrists=weights;
      if (!both && settled) this.wrists=null;
    }
    return active;
  }

  // Preserve shoulder width and the same minimum knee separation enforced
  // by the suspended body. Otherwise a crossed pair forces a torso flip
  // or hides a penetration until one of the two joints is released.
  // Requested targets remain available unchanged in frame.anchors.
  alignPair(body,dt){
    if(this.count!==2||this.drag)return;
    const leg=this.anchors.has('leftKnee'),joint=leg?'Knee':'Shoulder';
    const l=this.anchors.get('left'+joint),r=this.anchors.get('right'+joint);
    if(!l||!r||l.rope||r.rope)return;
    const axis=new Vector3(...body.pose[l.part]).sub(new Vector3(...body.pose[r.part]));
    const width=leg ? .152 : Math.abs(this.doll.leftShoulder.x-this.doll.rightShoulder.x);
    if(!(width>.08&&axis.lengthSq()>.001))return;
    axis.normalize();
    const delta=new Vector3(...l.target).sub(new Vector3(...r.target));
    if(leg&&delta.length()>=width&&delta.dot(axis)>width*.12)return;
    if(delta.dot(axis)>width*.12){
      const angle=axis.angleTo(delta);
      axis.lerp(delta.normalize(),Math.min(1,dt*3.6/Math.max(1e-6,angle))).normalize();
    }
    const center=new Vector3(...l.current).lerp(new Vector3(...r.current),.5);
    const desired=new Vector3(...l.target).lerp(new Vector3(...r.target),.5);
    center.add(desired.sub(center).clampLength(0,2.3*dt));
    l.current=center.clone().addScaledVector(axis,width*.5).toArray();
    r.current=center.addScaledVector(axis,-width*.5).toArray();
    return true;
  }

  solve(body, dt) {
    if (this.lift) {
      const first = this.anchors.values().next().value;
      if (first) this.lift.move(first.target);
      const active = this.lift.advance(body, dt);
      if(this.lift.plant?.from.rigid?.supported&&body.pose.rigid)body.pose.rigid.supported=true;
      if (body.lift) {
        this.lift = body.lift;
        body.lift = null;
      }
      if (active && body.pose.rigid && this.anchors.size > 0) {
        body.pose.rigid.anchors = this.snapshot();
        if (this.lift.offset) body.pose.rigid.offset = [...this.lift.offset];
      }
      this.airborne = this.lift.airborne && !this.lift.balance?.flying;
      if (this.airborne && this.lift.doll && this.anchors.size > 0 && !this.lift.released) {
        this.adoptLiftDoll(body);
      }
      return active;
    }
    if (this.rise) return this.rise.advance(body, dt);
    const list = [];
    const paired=this.alignPair(body,dt);
    for (const a of this.anchors.values()) {
      const node = this.doll[a.part];
      if (!node) continue;
      const dragged = this.drag?.part === a.part;
      const goal = dragged ? this.drag.target : a.target;
      const speed = a.catchUp ? 1.55 : a.part.endsWith('Hand') && this.anchors.size>1 ? 5 : dragged ? 8 :
        a.fromLift ? liftSpeed : maxPullSpeed;
      if(!paired)a.current = add(a.current, limit(sub(goal, a.current), speed * dt));
      if(a.catchUp&&Math.hypot(...sub(goal,a.current))<.001)a.catchUp=false;
      const t = a.current;
      list.push({part: a.part, node, target: new Vector3(t[0], t[1], t[2]), rope: dragged ? 0 : a.rope});
    }
    if (this.drag && !this.anchors.has(this.drag.part)) {
      const node = this.doll[this.drag.part];
      if (node) {
        const clamped = this.anchors.size > 0
          ? clampToRigidAnchors(this.drag.part, this.drag.target, this.anchors)
          : new Vector3(this.drag.target[0], Math.max(this.drag.target[1], minFloor), this.drag.target[2]);
        if(this.drag.part.endsWith('Hand'))clamped.sub(node.p).clampLength(0,3*dt).add(node.p);
        list.push({part: this.drag.part, node, target: clamped, rope: 0, soft: this.anchors.size > 0});
      }
    }
    const pad=this.support;
    const releasedNow=list.length===0&&!pad?.live.length;
    if(pad){
      this.released=releasedNow;
      if(!releasedNow)this.drop=0;
    }
    if (!releasedNow) this.armSupport = null;
    if (releasedNow && this.doll.balance.active) this.armSupport = this.doll.pin.name;
    if (releasedNow) this.drop += dt;
    const activeSuspended = list.length>0 && !this.doll.onFloor && !this.doll.standing;
    this.exertion.step(dt, activeSuspended, list);
    for (let i = 0; i < 2; i++) {
      const f=pad?.fraction(body.remainder+(1-i)*dt/2);
      this.doll.stepAnchors(dt / 2, list, this.exertion,pad,f);
    }
    const first = this.anchors.values().next().value;
    // The host retains the requested anchors. For IK, use the point the
    // constraint has actually reached this tick, including while sliding.
    const anchors = this.snapshot(true);
    const proxy = {
      part: first?.part ?? this.drag?.part ?? 'hips',
      target: anchors[0]?.target ?? this.drag?.target ?? [...body.pose.hips],
      released: releasedNow,
      drop: this.drop,
      multiAnchor: true,
      anchors,
      exertion: this.exertion,
    };
    this.doll.pose(body, proxy, dt);
    if(pad&&!list.length)body.pose.held=null;
    if(this.fromSupport)body.pose.rigid.supported=true;
    // The calibration lives on the grips that own it. A plain second pin
    // uses absolute coordinates, even if its neighbour came from a lift.
    const offset = (first ?? this.drag)?.offset;
    if (offset && body.pose.rigid && anchors.every(a=>this.anchors.get(a.part).offset===offset)) {
      body.pose.rigid.offset = [...offset];
    }
    this.airborne = !this.doll.onFloor && !this.doll.standing;
    // Use the same contact, capture distance and impact budget as a
    // released single grip. Enter the ordinary stance from the actual
    // landing pose only after a free shoe has taken the load.
    const planted=this.fromSupport&&releasedNow&&this.doll.up.y>.72&&this.doll.hips.p.y>.58&&
      this.doll.limbs.find(l=>l.leg&&l.end.p.y<=l.end.r+.006);
    const foot=planted?.side||(releasedNow && this.armSupport && this.doll.support.catch(this.doll, false));
    if (foot) {
      this.support=null;
      this.lift = new RigidLift(body, planted?'hips':this.armSupport);
      this.lift.doll = this.doll;
      this.lift.drop = this.drop;
      this.lift.release();
      this.lift.plantFoot(body, foot);
      this.doll = null;
      this.airborne = false;
    } else if (releasedNow && this.doll.still > .2) {
      this.support=null;
      this.rise = new LiftRise(body);
    }
    return true;
  }
}
