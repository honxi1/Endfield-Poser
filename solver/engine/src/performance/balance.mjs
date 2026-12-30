// Observe solver outcomes only. A pin, a hop, a flying body and a recovery
// all have different support rules, even when the cursor never moves.
export const balance = [
  ['pin-pause','站稳时长按锁定，绿圈出现后静止一秒','她侧眼看了一下，眉梢轻抬','doubt','glance','curious'],
  ['compressed-stance','锁定腰部往下压，双脚着地深蹲','她低眼，眉头随下蹲收紧','effort','duck','focus'],
  ['overhead-stretch','锁定手掌缓缓抬过头顶，等她站稳','她抬眼看向上方，眉头略紧','curious','chin','effort'],
  ['single-balance','锁定腿部抬起一只脚，停在单脚站立的位置','她垂眼，支撑腿维持平衡','focus','hesitate','effort'],
  ['hop-catch','抬着一条腿横移，等支撑脚跳起再落地','她睁大眼，接住身体后眉头放松','wow','brace','relief'],
  ['boot-reunited','单脚站稳后把脚放回地面，保持锁定','她低眼看向脚边，双脚站稳后放松','focus','checkHand','relief'],
  ['launch-shock','锁定后快速上提，直到双脚离地','她突然睁大眼，眉头紧起来','startle','flinch','effort'],
  ['inverted-view','提起腿部，直到头部悬在腰下方','她睁大眼，嘴角下压','wow','peek','worry'],
  ['pendulum-turn','悬空时向一侧移动一段，再明显折返','她的视线随折返换向，双眉皱起','worry','doubleTake','doubt'],
  ['hanging-request','双脚悬空后，让抓点静止两秒','她眉梢下垂，嘴角收紧','plead','listen','worry'],
  ['free-hand-reach','悬空时观察空着的手伸出去找支点','她伸手时眉头收紧，露出用力的表情','focus','checkHand','effort'],
  ['false-touchdown','缓缓下降，鞋底快碰地时再次上提','她睁大眼，随即皱眉','startle','doubleTake','annoy'],
  ['guided-landing','从悬空慢慢放低，保持锁定直到双脚站稳','她的眼睛微眯，紧绷的眉头放松','focus','sigh','relief'],
  ['anchored-rise','放回被提起的脚，保持锁定等她借力起身','她重新撑起身体时，眼神变得专注','doubt','brace','focus'],
  ['interrupted-rise','继续锁定脚，在起身途中又把脚拉开','她一怔，随即蹙起眉头','startle','recoil','annoy'],
  ['air-brace','悬空松手后，观察她是否伸手撑地','她在落地前伸手，眼神收紧','worry','brace','effort'],
  ['high-drop','双脚明显离地，抓点不横移时松手','她睁大眼，视线随即转向下方','wow','glance','worry'],
  ['sideways-release','悬空时快速横移，趁身体还在侧摆时松手','她的视线移向一侧，眉头收紧','startle','turnAway','focus'],
  ['feet-catch','从低处松手，等她双脚着地站稳','她先凝神，站稳后舒展眉眼','effort','brace','relief'],
  ['seated-recovery','松手落地后，观察她先坐起再起身的过程','她坐起时眉头略皱，随起身逐渐用力','worry','sigh','effort'],
  ['prone-recovery','松手落地后，观察她从俯卧撑起的过程','她撑起身体时低眼，神情专注','effort','checkHand','focus'],
  ['paired-catch','普通拖动时突然失衡，双手来得及撑地','她睁大眼，双手向前撑住','wow','brace','focus'],
  ['one-palm-catch','普通拖动时突然失衡，只有一只手来得及撑地','她睁大眼，单手撑地时眉头收紧','startle','checkHand','effort'],
  ['missed-catch','普通拖动时失衡，双手都没来得及撑地','她紧皱双眉，落地时嘴角下压','worry','shiver','sad'],
  ['repeat-spill','普通拖动摔倒后，十秒内再次摔倒','她皱起眉头，再次绷紧表情','annoy','brace','effort']
];

const physical = new Set(['locked','suspended','landing','rise']);
const distance = (a,b) => Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
const horizontal = (a,b) => Math.hypot(a[0]-b[0],a[2]-b[2]);

// The SDK can carry one continuous pin through several changes of solver.
// Keep history until release and recovery are over, not just until takeoff.
class Pin {
  constructor(target) {
    this.origin = this.target = target;
    this.seen = new Set();
    this.still = this.single = this.overhead = this.grounded = this.hanging = 0;
    this.recentLaunch = this.recentSweep = -Infinity;
  }

  update({frame,dt,t}) {
    const {state,pose:p,grip,steps,velocity} = frame;
    const target = p.rigid.target;
    const seconds = Math.max(.001,Math.min(.1,dt));
    const speed = distance(target,this.target)/seconds;
    const vy = (target[1]-this.target[1])/seconds;
    if (vy>1.85) this.recentLaunch=t;
    if (horizontal(target,this.target)/seconds>1.25) this.recentSweep=t;
    this.target=target;

    const low=Math.min(p.leftAnkle[1],p.rightAnkle[1]);
    const high=Math.max(p.leftAnkle[1],p.rightAnkle[1]);
    const upright=p.hips[1]>.74 && p.head[1]>p.hips[1]+.45;
    const bearing=!p.rigid.airborne && !(p.ragdoll>.05);
    const supported=high<.116 && upright && bearing;
    this.grounded=supported ? this.grounded+seconds : 0;

    // One-shot edges. A sustained pose cannot keep retriggering a face.
    let result=null;
    const signal=(id,yes)=>{
      if (!result && yes && !this.seen.has(id)) {
        this.seen.add(id);
        result=id;
      }
    };
    if (state==='rise') {
      if (grip) {
        this.anchor=target;
        signal('anchored-rise',true);
      } else if (!p.reflex && !this.anchor && !this.rising) {
        // The first rise sample can still be the last ragdoll sample.
        // Wait for the SDK's actual choice of a seated or prone recovery.
        this.rising=true;
        signal('seated-recovery',p.seated);
        signal('prone-recovery',!p.seated && p.hips[1]<.48 && p.head[1]<.6);
      }
      return result;
    }
    if (state==='landing') {
      if (!this.released) {
        this.released=true;
        this.dropped=this.inAir;
        const sideways=t-this.recentSweep<.16 && Math.hypot(velocity[0],velocity[2])>.65;
        this.lowRelease=this.dropped && !sideways && low<=.45;
        signal('sideways-release',this.dropped && sideways);
        signal('high-drop',this.dropped && !sideways && low>.45 && p.head[1]>.65);
      }
      signal('air-brace',this.dropped && p.reflex==='brace');
      // A late return to standing after a high drop or a hand brace is
      // recovery, not a fresh low landing on the feet.
      signal('feet-catch',this.lowRelease && !this.seen.has('air-brace') && this.grounded>.14);
      return result;
    }

    const flying=state==='suspended';
    const takeoff=flying && !this.inAir;
    this.inAir=flying;
    if (this.anchor) {
      // A successful anchored rise ends upright under the *same* pin.
      signal('interrupted-rise',!upright && distance(target,this.anchor)>.035);
      if (upright || result) this.anchor=null;
      if (result) return result;
    }
    if (flying) {
      this.flew=true;
      if (takeoff) {
        this.airStart=this.extreme=target;
        this.lowering=null;
        this.hanging=0;
        signal('launch-shock',t-this.recentLaunch<.17 || velocity[1]>1.85);
      }
      this.hanging=speed<.06 ? this.hanging+seconds : 0;
      signal('inverted-view',p.head[1]<p.hips[1]-.16);
      signal('free-hand-reach',p.reflex==='reach' && p.freeHand && p.freeHand!==p.held);
      signal('hanging-request',this.hanging>=2 && low>.16);
      // A lateral return must oppose the outward motion. Moving farther
      // along one straight line does not constitute a swing.
      const span=horizontal(this.extreme,this.airStart);
      const back=(this.extreme[0]-target[0])*(this.extreme[0]-this.airStart[0])+
                 (this.extreme[2]-target[2])*(this.extreme[2]-this.airStart[2]);
      signal('pendulum-turn',span>.35 && back>.22*span);
      if (horizontal(target,this.airStart)>span) this.extreme=target;
      if (vy<-.22 && low<.23 && upright) this.lowering=target;
      signal('false-touchdown',this.lowering && target[1]-this.lowering[1]>.13 && vy>.24);
      return result;
    }

    const leg=/Knee$|Ankle$/.test(grip?.part);
    const raised=leg && bearing && upright && high>.24 && low<.108;
    // A knee lift can momentarily lose support before the other foot
    // catches. Resume observing that foot without waiting for a release.
    if (this.flew && raised) this.flew=false;
    if (this.flew) {
      signal('guided-landing',this.grounded>.23 && !this.seen.has('anchored-rise'));
      if (this.grounded>.23) this.flew=false;
      return result;
    }
    this.single=raised && speed<.15 ? this.single+seconds : 0;
    this.overhead=grip?.part?.endsWith('Hand') && supported && target[1]>p.head[1]+.11 ?
      this.overhead+seconds : 0;
    this.still=distance(this.origin,target)<.035 ? this.still+seconds : 0;
    // A single-support hop briefly has two feet off the ground but remains
    // locked. Require a completed step, not just a transient loss of contact.
    if (leg && p.rigid.airborne) {
      this.hopSteps=steps;
      this.hopUntil=t+.25;
    }
    signal('hop-catch',leg && bearing && upright && low<.11 &&
      t<=this.hopUntil && steps>this.hopSteps);
    signal('single-balance',this.single>.36);
    signal('boot-reunited',this.seen.has('single-balance') && this.grounded>.19);
    signal('overhead-stretch',this.overhead>.32);
    signal('compressed-stance',grip?.part==='hips' && bearing && high<.12 &&
      p.hips[1]<.58 && p.head[1]>p.hips[1]+.32 && target[1]<this.origin[1]-.30);
    signal('pin-pause',this.still>=1 && this.seen.size===0 && supported);
    return result;
  }
}

export class Balance {
  constructor() {
    this.lastFall=-Infinity;
  }
  update(s) {
    const {frame,t}=s;
    if (frame.recovery) {
      this.pin=null;
      if (this.falling) return null;
      this.falling=true;
      const repeat=t-this.lastFall<10;
      this.lastFall=t;
      if (repeat) return 'repeat-spill';
      const kind=frame.recovery.plan?.kind;
      return kind==='pair' ? 'paired-catch' : kind==='single' ? 'one-palm-catch' :
        kind==='none' ? 'missed-catch' : null;
    }
    this.falling=false;
    if (!physical.has(frame.state) || !frame.pose?.rigid) {
      this.pin=null;
      return null;
    }
    this.pin??=new Pin(frame.pose.rigid.target);
    return this.pin.update(s);
  }
}
