import {add, approach, chain, clamp, delta, dot, ease, flat, length, lerp, limit, mix, mul, rotate, sub, turnTowards} from '../model/math.mjs';
import {sides, sign, Stride} from './stride.mjs';
import {SuspendedBody} from './suspended-body.mjs';
import {LiftRise,clearReturningArms} from './lift-rise.mjs';
import {placeToe} from './ankle-limits.mjs';
import {standardRig} from '../model/rig.mjs';
import {SingleSupport} from './single-support.mjs';

const zero = () => [0,0,0];
const ramp = (a,b,t) => ease((t-a)/(b-a));
const floor = .082;
const bootLift = 1.16;
export const liftSpeed = 5.4;
const raisedShoulder = .42*Math.cos(.33)*Math.cos(.11)+.19*Math.sin(.33);
const valid = p => Array.isArray(p) && p.length===3 && p.every(x=>Number.isFinite(x) && Math.abs(x)<1e4);

// Give a linked segment the requested vertical component without stretching
// it. Retain a bend direction when a cursor is directly over the joint.
function segment(v,r,y,forward) {
  const h = flat(v), d = length(h);
  const vertical = clamp(y,-r,r);
  const radial = Math.sqrt(Math.max(0,r*r-vertical*vertical));
  const out = mul(d>1e-6 ? mul(h,1/d) : forward,radial);
  out[1]=vertical;
  return out;
}

// The pin is a hard constraint. Move the pelvis by any reach error rather
// than stretching the held bone or leaving an invisible spring at the hand.
function project(v,r,exact=false) {
  const d=length(v);
  if (!exact && d<=r) return v;
  return d>1e-6 ? mul(v,r/d) : [0,-r,0];
}

// All valid elbows (or knees) for fixed endpoints lie on one circle.
// Carry the previous bend onto that circle before steering toward the IK pole.
function swivel(shoulder,hand,elbow,prior,dt) {
  const axis=project(sub(hand,shoulder),1,true);
  const center=add(shoulder,mul(axis,dot(sub(elbow,shoulder),axis)));
  const desired=sub(elbow,center);
  const carried=sub(prior,mul(axis,dot(prior,axis)));
  if (length(carried)<1e-6) return elbow;
  const u=project(carried,1,true);
  const v=[axis[1]*u[2]-axis[2]*u[1],axis[2]*u[0]-axis[0]*u[2],axis[0]*u[1]-axis[1]*u[0]];
  const angle=clamp(Math.atan2(dot(desired,v),dot(desired,u)),-10*dt,10*dt);
  return add(center,mul(add(mul(u,Math.cos(angle)),mul(v,Math.sin(angle))),length(desired)));
}

// The ordinary walking planner assumes its stance foot is always on the
// floor. A pin temporarily replaces that planner, not the avatar's bind rig.
export class RigidLift {
  constructor(body,part,target=body.pose[part]) {
    this.rig=body.rig ?? standardRig;
    this.shortLeg=Math.min(this.rig.left.leg,this.rig.right.leg);
    this.standing=Math.min(.929,floor+this.shortLeg-.004);
    this.part=part;
    this.side=sides.find(s=>part.startsWith(s));
    this.kind=this.side ? part.slice(this.side.length) : 'hips';
    // A hand can lock while already stretched overhead. Changing ownership
    // should not drag the pelvis under that wrist or slide a planted shoe.
    this.carry=body.grip?.handoff && body.grip.part===part ? body.grip.carry : 0;
    if (this.carry) this.socketAtGrab=sub(body.pose[this.side+'Shoulder'],body.pose.hips);
    this.s=this.side ? sign(this.side) : 0;
    this.leg=this.kind==='Ankle' || this.kind==='Knee';
    if (this.leg) {
      this.stance=this.s>0 ? 'right' : 'left';
      const [x,,z]=body.pose[this.stance+'Ankle'];
      this.support=[x,floor,z];
      this.balance=new SingleSupport(body.yaw);
    }
    this.yaw=body.yaw;
    this.start=this.target=[...body.pose[part]];
    if (this.kind==='Knee' || this.kind==='Elbow') {
      const parent=body.pose[this.side+(this.leg ? 'Hip' : 'Shoulder')];
      this.axis=rotate(sub(this.start,parent),-this.yaw);
    }
    this.hips=this.origin=[...body.pose.hips];
    this.speed=zero();
    this.trail=this.target;
    this.trailSpeed=this.inertia=zero();
    this.alignment=zero();
    this.age=this.drop=this.impact=this.load=0;
    this.airborne=this.released=false;
    this.pitch=body.pose.lean;
    this.roll=body.pose.roll;
    if (!this.move(target)) this.move(this.start);
    this.previousGoal=this.goal;
  }

  // A host sample marks the end of the interval. Giving that endpoint to
  // every substep turns a smooth low-rate gesture into a series of impacts.
  beginInterval() {
    const start=this.previousGoal, end=this.goal;
    this.previousGoal=end;
    if (this.released || start===end) return null;
    return u=>u>=1 ? end : mix(start,end,u);
  }

  move(point) {
    if (this.released || !valid(point)) return false;
    const min=this.doll ? {Hand:.09,Elbow:.074,Shoulder:.14,hips:.14,Knee:.09,Ankle:floor} :
      {Hand:.09,Elbow:.23,Shoulder:.78,hips:.34,Knee:.18,Ankle:floor};
    this.goal=[point[0],Math.max(point[1],min[this.kind]),point[2]];
    return true;
  }

  release() {
    if (this.released) return;
    this.released=true;
    this.speed=limit(this.speed,2.6);
    this.speed[1]=Math.min(this.speed[1],1.55);
    if (this.kind==='Knee' && this.balance?.flying) {
      // The grip was an external constraint. Continue from the actual
      // pelvis and horizontal velocity, retaining the original free fall.
      const a=this.balance.arc;
      a.travel=mul(flat(this.speed),a.duration);
      a.hips=[this.hips[0]-this.speed[0]*a.t,a.hips[1],this.hips[2]-this.speed[2]*a.t];
    }
  }

  // Allow a few millimetres of knee flexion at contact. Use the leg
  // actually carrying the body and the arm on the pinned side.
  supportCeiling(side) {
    const supportedHip=floor+(this.rig[side].leg-.008);
    if (this.kind==='Hand') return supportedHip+raisedShoulder+(this.rig[this.side].arm-.004);
    if (this.leg) return (this.kind==='Knee' ? 1.03 : bootLift)+supportedHip-this.standing+.105;
    return Infinity;
  }

  // Offset of the pin's parent joint from the pelvis, in world space.
  socket(side,leg=false) {
    const s=sign(side);
    const roll=leg ? 0 : this.roll;
    const offset=rotate([s*Math.cos(roll),-s*Math.sin(roll),0],this.yaw);
    const axis=this.plant?.blend<1 ?
      project(mix(mul(this.plant.crossbar,s),offset,this.plant.blend),1,true) : offset;
    if (leg) return mul(axis,.096);
    const shrug=side===this.side && this.kind!=='Hand' ? this.shrug ?? 0 : 0;
    const socket=add(mul(this.up,.42+shrug),mul(axis,.19));
    // Measured shoulder spacing survives the handoff from suspension.
    // Blend back to the walking sockets at the same rate as the trunk.
    if (this.released && this.plant?.blend<1 && this.rig.shoulderWidth) {
      const {from,blend}=this.plant;
      return mix(sub(from[side+'Shoulder'],from.hips),socket,blend);
    }
    return this.carry && side===this.side ? mix(socket,this.socketAtGrab,this.carry) : socket;
  }

  // Give support back to the same grip. The original feet, shoulder angle
  // and spring velocities belong to the other end of the airborne arc.
  plantFoot(body,side) {
    const p=body.pose;
    if (this.stance) {
      const [x,,z]=p[this.stance+'Ankle'];
      this.support=[x,floor,z];
      this.balance=new SingleSupport(p.yaw);
    }
    this.plant={age:0,blend:0,side,from:p,steps:body.steps,assisted:this.doll.support.assisted,
      crossbar:project(sub(p.leftHip,p.hips),1,true),
      up:project(sub(p.neck,p.hips),1,true)};
    p.rigid.airborne=false;
    this.doll=null;
    this.airborne=false;
    this.lifted=null;
    this.yaw=p.yaw;
    this.pitch=p.lean;
    this.roll=p.roll;
    this.hips=p.hips;
    this.origin=[p.hips[0],this.standing,p.hips[2]];
    if (this.leg) {
      // The elevated limb is already folded in the incoming pose. Rebase
      // the neutral stance at the pin instead of adding a second fold.
      this.origin=sub(flat(this.target),rotate([this.s*.112,-this.standing,0],p.yaw));
    }
    this.start=[this.target[0],this.start[1],this.target[2]];
    this.trail=this.target;
    this.trailSpeed=this.inertia=zero();
    this.alignment=zero();
    this.shrug=0;
    this.speed=limit(body.velocity,2.8);
    this.impact=clamp(-this.speed[1]/4);
    this.landed=this.released ? this.drop : 0;
    if (this.axis) this.axis=rotate(sub(p[this.part],p[this.side+(this.leg?'Hip':'Shoulder')]),-p.yaw);
    body.look=p.neckYaw ?? 0;
    body.nod=p.headPitch-.62*p.lean;
    const g=this.gait=new Stride();
    g.count=body.steps;
    g.stanceYaw=g.previousYaw=p.yaw;
    for (const s of sides) {
      const v=p[s+'Ankle'];
      const at=add(this.origin,rotate([sign(s)*.112,0,0],p.yaw));
      const foot=s===side || v[1]<floor+.008 ? v : at;
      g.feet[s]={position:[foot[0],floor,foot[2]],pitch:0,yaw:p.yaw+sign(s)*.09};
    }
    // The first transfer should free the other shoe, leaving this one down.
    g.last=side;
  }

  pull(dt,goal) {
    // A single large input sample can span the viewport. Sweep the pin to
    // that sample over several solver substeps, keeping it exact throughout.
    this.target=add(this.target,limit(sub(goal,this.target),liftSpeed*dt));
    const shift=sub(this.target,this.start);
    if (this.carry) {
      // Use the same slack as a held hand. A return to the starting point
      // after a pull must not restore the old shoulder pose.
      const slack=.15*this.rig[this.side].arm/standardRig[this.side].arm;
      this.carry=Math.min(this.carry,1-ramp(0,slack,length(shift)));
    }
    const lifted=Math.max(0,shift[1]);
    const walking=ramp(.035,.36,length(flat(this.speed)))*(1-ramp(.015,.11,Math.abs(shift[1])));
    let give=.022;
    if (this.gait && !this.leg && this.kind!=='hips' && !(this.plant?.blend<1)) {
      // A fixed wrist still leaves room to flex the elbow and both knees.
      // Estimate the clearance needed at the end of the stance, including
      // travel during the weight transfer to the next shoe.
      for (const side of sides) {
        const shoe=this.gait.feet[side].position;
        const hip=add(add(this.hips,this.socket(side,true)),mul(flat(this.speed),.075));
        const r=length(flat(sub(hip,shoe)));
        const rest=shoe[1]+Math.sqrt(Math.max(0,(this.rig[side].leg-.004)**2-r*r));
        give=Math.max(give,this.standing-rest);
      }
    }
    this.shrug=approach(this.shrug ?? 0,Math.min(.077,give)*walking,16,dt);
    this.load=ramp(.025,this.leg ? .75 : .5,lifted);
    // Damped inertial lag follows the moving pin. The same pendular signal
    // loads the free hand and feet, with opposite signs on acceleration.
    const force=sub(mul(sub(this.target,this.trail),34),mul(this.trailSpeed,5.4));
    this.trailSpeed=add(this.trailSpeed,mul(force,dt));
    this.trail=add(this.trail,mul(this.trailSpeed,dt));
    const lag=limit(sub(this.trail,this.target),.58);
    if (!this.leg && this.gait && !(this.plant?.blend<1) && Math.abs(shift[1])<.15) {
      const speed=length(flat(this.trailSpeed));
      const turn=delta(this.yaw,Math.atan2(this.trailSpeed[0],this.trailSpeed[2]));
      // Take a short backwards step when pulled straight back. For sustained
      // side travel turn into the path, rotating the sockets around the pin.
      const weight=ramp(.17,.47,speed)*(1-ramp(2.18,2.9,Math.abs(turn)));
      this.yaw+=clamp(turn*4,-2.3,2.3)*weight*dt;
    }
    const [x,,z]=rotate(lag,-this.yaw);
    const crouch=ramp(.04,.58,-shift[1]);
    const lean=(this.leg ? -.53 : .09)*this.load+.43*crouch+.52*z;
    const roll=(this.leg ? - .19 : -.33)*this.s*this.load+.53*x;
    this.pitch=approach(this.pitch,lean+.021+.01*Math.sin(this.age*2.46),11,dt);
    this.roll=approach(this.roll,roll,10,dt);
    this.inertia=lag;
  }

  constrain(dt) {
    if (this.kind==='hips') return this.target;
    const socket=this.socket(this.side,this.leg);
    const pin=sub(this.target,socket);
    if (this.kind==='Shoulder') return pin;
    const limb=this.rig[this.side];
    const armReach=limb.arm-lerp(.004,.0001,this.carry);
    const motion=sub(this.target,this.start);
    const root=add(add(this.origin,flat(motion)),mul(flat(this.inertia),.42));
    if (this.leg) {
      // Raise the knee ahead of the pelvis, shift weight back and unload
      // the opposite foot only when the carried leg has folded sufficiently.
      root[1]+=-.105*this.load+Math.max(0,this.target[1]-(this.kind==='Knee' ? 1.03 : bootLift));
      if (this.balance?.landing) {
        const {from,age}=this.balance.landing;
        root[1]=lerp(from[1],root[1],ramp(0,.16,age));
      }
      if (this.balance) root[1]+=this.balance.dip;
    } else {
      root[1]-=.02*this.load+(this.kind==='Hand' ? this.shrug : 0);
    }
    if (this.plant) {
      // Let the knees absorb the downward travel before straightening.
      const c=this.plant;
      root[1]=lerp(c.from.hips[1],root[1],c.blend)-.09*this.impact*Math.sin(Math.PI*c.blend);
    }
    const reach=rotate(sub(pin,root),-this.yaw);
    if (this.leg) {
      reach[2]+=this.load*(this.kind==='Knee' ? .29 : .525);
      reach[2]=Math.max(reach[2],.22*this.load);
      reach[0]+=this.s*.105*this.load;
      if (this.plant?.blend<1) {
        const entry=rotate(sub(pin,this.plant.from.hips),-this.yaw);
        for (const k of [0,2]) reach[k]=lerp(entry[k],reach[k],this.plant.blend);
      }
    } else {
      // Move around the ribs even when lifting straight through shoulder
      // height. A near-zero span would flip the bend plane.
      const extend=(this.plant?.blend ?? 1)*(1-this.carry);
      reach[0]=lerp(reach[0],this.s*Math.max(.085,this.s*reach[0]),extend);
      reach[2]+=.14*ramp(.02,.38,motion[1])*extend;
      if (this.kind==='Hand') {
        // Bring the shoulder under an overhead grip. Keeping the same
        // forward elbow clearance at full extension lifts the stance foot
        // again on every weight transfer, even with a stationary wrist.
        const vertical=pin[1]-(floor+(this.shortLeg-.008));
        const room=.42*(1-ramp(.22,armReach,vertical));
        // A rapid upward impulse can outpace that shift. Do not inject
        // lateral momentum into a body already being pulled off its feet.
        const timeToShift=1-ramp(.55,1.25,Math.abs(this.trailSpeed[1]));
        const correction=mul(sub(limit(flat(reach),room),flat(reach)),extend*timeToShift);
        this.alignment=add(this.alignment,limit(sub(correction,this.alignment),1.9*dt));
        for (const k of [0,2]) reach[k]+=this.alignment[k];
      }
    }
    const bound={Elbow:limb.upper,Hand:armReach,Knee:limb.thigh,Ankle:limb.leg-.008}[this.kind];
    let axis;
    if (this.kind==='Knee' || this.kind==='Elbow') {
      // A knee pin travels on the thigh's sphere. Preserve the support
      // height as the leg folds: normalizing a short hip-to-pin vector
      // here would make the far foot lift, then land, on a single pull.
      const ref=standardRig[this.side];
      const maxUp=this.leg ? .205*(bound/ref.thigh) : this.plant ? bound-.001 : .228*(bound/ref.upper);
      const dy=clamp(reach[1],-bound*.991,maxUp);
      if (this.leg) reach[2]=Math.max(.095,reach[2]);
      const desired=segment(reach,bound,dy,[this.s,0,0]);
      axis=turnTowards(this.axis,desired,7*dt);
      if (this.kind==='Knee' && !(this.plant?.blend<1))
        axis=this.balance.kneeAxis(this,pin,axis,maxUp,dt);
      this.axis=axis;
    } else {
      if (this.stance && (this.load>0 || this.balance.root)) {
        // A lifted boot does not tow the pelvis the same distance. Keep
        // the opposite hip over its shoe while the bent leg has slack.
        const socket=this.socket(this.stance,true);
        const balance=sub(this.support,socket);
        const stance=rotate(sub(pin,balance),-this.yaw);
        const lean=flat(sub(stance,reach));
        lean[0]=this.s*Math.max(-.19,this.s*lean[0]);
        // When the pin lifts the whole body, do not pull the pelvis back
        // over a planted foot as its horizontal reach collapses to zero.
        const dy=(this.target[1]>bootLift ? Math.min(.896,root[1]) : root[1])-floor;
        const room=Math.min(.38,Math.sqrt(Math.max(0,(this.rig[this.stance].leg-.007)**2-dy**2)));
        const anchored=sub(stance,limit(lean,room));
        const share=(this.plant?.blend ?? 1)*ramp(.0,.20,motion[1]);
        for (const k of [0,2]) reach[k]=lerp(reach[k],anchored[k],share);
        const flight=this.balance.root;
        if (flight) {
          const moving=rotate(sub(pin,flight),-this.yaw);
          // A taut boot can steer the pelvis. Keep the ballistic height
          // while the knee can still unfold to meet the external pin.
          const room=Math.sqrt(Math.max(0,bound**2-moving[1]**2));
          const side=limit(flat(moving),room);
          for (const k of [0,2]) reach[k]=side[k];
          reach[1]=moving[1];
        } else if (this.balance.landing) {
          const {age,from}=this.balance.landing;
          const previous=rotate(sub(pin,from),-this.yaw);
          for (const k of [0,2]) reach[k]=lerp(previous[k],reach[k],ramp(0,.16,age));
        }
      }
      axis=project(reach,bound);
      // A fully folded limb has a non-zero minimum reach when its two
      // segments differ. Move the torso, not the pinned wrist or boot.
      const minReach=Math.abs(this.leg ? limb.thigh-limb.shin : limb.upper-limb.fore)+.0001;
      if (length(axis)<minReach) axis=project(axis,minReach,true);
      if (this.stance && !(this.plant?.blend<1)) axis=this.balance.fold(axis,this,pin,dt);
    }
    // At the crouch limit, stop the vertical component of the pin.
    // Forcing the remaining travel out of the last degree of elbow
    // extension would kick the pelvis sideways at the tangent point.
    if (pin[1]-axis[1]<.34) {
      pin[1]=.34+axis[1];
      this.target[1]=pin[1]+socket[1];
    }
    return sub(pin,rotate(axis,this.yaw));
  }

  fall(dt) {
    this.drop+=dt;
    this.load=approach(this.load,0,6,dt);
    this.inertia=mul(this.inertia,Math.exp(-5*dt));
    const v=this.speed;
    // Free flight until the soles meet the ground, then absorb the vertical
    // impulse through knee flexion. Keep the horizontal release momentum.
    if (this.hips[1]>this.standing && !this.landed) v[1]-=9.81*dt;
    else {
      if (!this.landed) {
        this.landed=this.drop;
        this.impact=clamp(-v[1]/4);
      }
      v[1]+=((this.standing-this.hips[1])*141-(v[1]>0 ? 23 : 16)*v[1])*dt;
    }
    const drag=Math.exp(-(this.landed ? 14 : 1.45)*dt);
    v[0]*=drag;
    v[2]*=drag;
    this.hips=add(this.hips,mul(v,dt));
    if (this.returnStep) {
      // Return the weight over the shoe that stayed on the floor. Let
      // the leg straighten only as the horizontal reach becomes available.
      const {from,to,foot,side}=this.returnStep;
      const settle=ramp(0,.46,this.drop);
      for (const k of [0,2]) this.hips[k]=lerp(from[k],to[k],settle);
      const socket=this.socket(side,true);
      const hip=add(this.hips,socket);
      const span=length(flat(sub(hip,foot)));
      const top=foot[1]+Math.sqrt(Math.max(0,(this.rig[side].leg-.002)**2-span**2))-socket[1];
      this.hips[1]=Math.min(this.hips[1],top);
    }
    if (this.hips[1]<.34) {
      this.hips[1]=.34;
      v[1]=Math.max(0,v[1]);
    }
    const absorb=Math.max(0,this.standing-this.hips[1]);
    this.pitch=approach(this.pitch,.022+.95*absorb,9,dt);
    this.roll=approach(this.roll,0,8,dt);
  }

  walk(body,dt) {
    if (this.leg) return;
    if (this.plant && !this.plant.transferred) {
      // Keep the first shoe down until the other one can take weight.
      // Start the next transfer at the actual contacts, not stale IK goals.
      if (this.plant.age<.16 || sides.some(s=>body.pose[s+'Ankle'][1]>floor+.006)) return;
      for (const s of sides) {
        const [x,,z]=body.pose[s+'Ankle'];
        this.gait.feet[s].position=[x,floor,z];
      }
      this.plant.transferred=true;
    }
    const speed=length(flat(this.speed));
    const drag=length(flat(sub(this.target,this.start)));
    if (!this.gait && !this.released && drag>.007 && speed>.045 &&
        this.hips[1]>.66 && this.hips[1]<this.standing+.018 && Math.abs(this.speed[1])<.34) {
      const g=this.gait=new Stride();
      g.count=body.steps;
      g.previousYaw=g.stanceYaw=this.yaw;
      for (const side of sides) g.feet[side]={...body.stride.feet[side]};
    }
    const gait=this.gait;
    if (!gait) return;
    // Keep the normal walk cycle when the legs have room for it. Only a
    // short support radius or fast motion should force a quicker transfer.
    const v=limit(flat(this.speed),1.65);
    const lateral=Math.abs(rotate(v,-this.yaw)[0]);
    const strideRadius=Math.sqrt(Math.max(.01,(this.shortLeg-.001)**2-(this.hips[1]-floor)**2));
    const tempo=clamp((speed+(this.kind==='hips' ? 1 : .32)*lateral)*.41/(strideRadius*1.08),1,2.5);
    // The pin has already begun moving. Start transferring weight before
    // the voluntary walking planner's normal delay for hand jitter.
    if (!gait.step && speed>.14 && !gait.last)
      gait.plan(body.position,mul(v,1/tempo),this.yaw,Math.max(.38,speed/tempo),0,2);
    if (!gait.step && speed<.05 && !gait.balanced(body.position,this.yaw))
      gait.plan(body.position,v,this.yaw,speed,0,0,true);
    gait.advance(body.position,mul(v,1/tempo),this.yaw,dt*tempo);
    body.stride.step=gait.step;
    body.steps=body.stride.count=gait.count;
  }

  legPose(p,side,body,dt) {
    const limb=this.rig[side];
    const s=sign(side), hip=p[side+'Hip']=add(p.hips,this.socket(side,true));
    const selected=!this.released && this.side===side;
    const height=Math.max(0,hip[1]-this.standing);
    // Use the last centimetres of leg extension while the shoe can still
    // reach the ground. Do not drop support just because the hips rose.
    const free=ramp(.02,.21,height);
    const swing=.072*Math.sin(4.3*this.age+.86*s)*free;
    let ankle=add(hip,rotate([s*(.016+.066*free),-(limb.leg-.023)+.058*free,-.09*free+swing],this.yaw));
    ankle=add(ankle,mul(flat(this.inertia),.38*free));
    ankle[1]=Math.max(floor,ankle[1]-.02*(1-free));
    if (!this.released && free<1) {
      // Static friction: a vertical pull at one wrist must not tow both
      // shoes across the floor while the arm still has range to unfold.
      const planted=rotate(flat(sub(body.stride.feet[side].position,hip)),-this.yaw);
      planted[0]=s*Math.max(-.007,s*planted[0]);
      // In a deep squat a trailing shoe puts the knee through the floor.
      // Slide it under the shin once the knee reaches its clearance limit.
      planted[2]=Math.max(planted[2],-.22*(hip[1]-floor));
      const r=Math.sqrt(Math.max(0,(limb.leg-.005)**2-(ankle[1]-hip[1])**2));
      const contact=add(hip,rotate(limit(planted,r),this.yaw));
      contact[1]=ankle[1];
      ankle=mix(contact,ankle,free);
    }
    const returning=this.returnStep?.side===side;
    const planned=returning ? {position:this.returnStep.foot} :
      (this.hips[1]>.67 || this.plant) && this.gait?.feet[side];
    if (planned) {
      const ground=[...planned.position];
      ground[1]=Math.max(ground[1],ankle[1]);
      const radius=Math.sqrt(Math.max(0,(limb.leg-.001)**2-(ground[1]-hip[1])**2));
      const horizontal=limit(flat(sub(ground,hip)),radius);
      ankle=mix([hip[0]+horizontal[0],ground[1],hip[2]+horizontal[2]],ankle,free);
      // Rolling off the first foot: let its heel lift instead of forcing a
      // straight leg to slide across the floor as the other leg takes over.
      if (this.plant?.transferred && this.plant.side===side && this.gait.step?.side===side &&
          this.gait.count===this.plant.steps) {
        ankle=add(hip,limit(sub(ground,hip),limb.leg-.008));
      }
    }
    if (this.plant && this.plant.side!==side && this.plant.age<.18)
      ankle=mix(this.plant.from[side+'Ankle'],ankle,ramp(0,.18,this.plant.age));
    if (side===this.stance && this.balance?.foot) {
      ankle=this.balance.swingFoot(hip,limb.leg,floor);
    } else if (!this.released && side===this.stance) {
      // Keep the contact in world space. Once the leg runs out of reach
      // let the heel rise instead of sweeping it underneath the pelvis.
      const engage=ramp(.00,this.kind==='Knee' ? .045 : .20,this.target[1]-this.start[1]);
      if (!engage) this.support=[ankle[0],floor,ankle[2]];
      const shoe=[this.support[0],floor,this.support[2]];
      const contact=add(hip,limit(sub(shoe,hip),limb.leg-.002));
      ankle=mix(ankle,contact,engage);
    }
    if (selected && this.kind==='Ankle') ankle=this.target;
    else if (!this.released) {
      // Near full extension the circle of reachable ground positions
      // shrinks very quickly. Let the free heel rise instead of snapping
      // it horizontally to the last point on that circle.
      const prior=body.pose[side+'Ankle'];
      const travel=limit(flat(sub(ankle,prior)),(5.4+9*ramp(.82,.42,hip[1]))*dt);
      ankle[0]=prior[0]+travel[0];
      ankle[2]=prior[2]+travel[2];
    }
    const axis=rotate(sub(ankle,hip),-this.yaw);
    // Turn a raised knee out around the ribs before the ankle passes the
    // hip. Otherwise the first airborne step starts inside the chest.
    const open=selected && this.kind==='Ankle' ? ramp(-.23,.28,axis[1]) : 0;
    const pole=rotate([s*(.095+.38*open),axis[2],-axis[1]],this.yaw);
    let [knee,foot]=chain(hip,ankle,pole,limb.thigh,limb.shin);
    if ((this.plant || (selected && this.stance)) && !(selected && this.kind==='Knee')) {
      const prior=sub(body.pose[side+'Knee'],body.pose[side+'Hip']);
      knee=swivel(hip,foot,knee,prior,dt);
    }
    if (selected && this.kind==='Knee') {
      knee=this.target;
      const preferred=rotate([0,-limb.shin,-.25*this.load-.103],this.yaw);
      const prior=sub(body.pose[side+'Ankle'],body.pose[side+'Knee']);
      const lower=turnTowards(prior,project(preferred,limb.shin,true),6*dt);
      foot=add(knee,segment(lower,limb.shin,Math.max(lower[1],floor-knee[1]),rotate([0,0,-1],this.yaw)));
    }
    if (this.released && !planned && !(side===this.stance && this.balance?.foot)) {
      // Unfold an elevated thigh around the hip. Interpolating the ankle
      // along a straight line would collapse the knee on the way down.
      const prev=body.pose;
      const thigh=turnTowards(sub(prev[side+'Knee'],prev[side+'Hip']),sub(knee,hip),7*dt);
      const shin=turnTowards(sub(prev[side+'Ankle'],prev[side+'Knee']),sub(foot,knee),8*dt);
      knee=add(hip,thigh);
      foot=add(knee,shin);
      const planted=this.landed && prev[side+'Ankle'][1]<=floor+.001;
      if (foot[1]<floor || planted) {
        foot=add(knee,segment(shin,limb.shin,floor-knee[1],rotate([0,0,-1],this.yaw)));
        if (foot[1]>floor+.001) {
          foot[1]=floor;
          [knee,foot]=chain(hip,foot,thigh,limb.thigh,limb.shin);
        }
      }
    }
    p[side+'Knee']=knee;
    p[side+'Ankle']=foot;
    const pitch=planned?.pitch ?? .31*ramp(floor,.27,foot[1]);
    const yaw=planned?.yaw ?? this.yaw+s*.09;
    const toe=rotate([0,-.045*Math.cos(pitch)-.15*Math.sin(pitch),
      .15*Math.cos(pitch)-.045*Math.sin(pitch)],yaw);
    placeToe(p,side,body.pose,toe,14*dt);
    body.stride.feet[side]={position:foot,pitch,yaw};
  }

  armPose(p,side,body,dt) {
    const limb=this.rig[side];
    const s=sign(side), shoulder=p[side+'Shoulder']=add(p.hips,this.socket(side));
    const selected=!this.released && this.side===side;
    const free=this.load;
    const spread=.10*free+.18*Math.max(0,this.standing-p.hips[1]);
    const swing=.065*free*Math.sin(this.age*3.3+s);
    const armSwing=s*.17*(this.gait?.swing ?? 0);
    const offset=[s*(.108+spread),-.487+.073*free+Math.abs(armSwing)*.29,.085+swing+armSwing];
    let wrist=add(add(shoulder,rotate(mul(offset,limb.arm/standardRig[side].arm),this.yaw)),mul(this.inertia,.26));
    if (selected && this.kind==='Hand') wrist=this.target;
    const open=ramp(-.49,-.23,wrist[1]-shoulder[1]);
    const pole=rotate([s*(.43+.8*open),-.89,-1+.26*open],this.yaw);
    let [elbow,hand]=chain(shoulder,wrist,pole,limb.upper,limb.fore);
    if(body.contactField&&side!==this.side)
      [elbow,hand]=body.contactField.arm(side,shoulder,elbow,hand);
    if (selected && this.kind==='Elbow') {
      elbow=this.target;
      hand=add(elbow,project(rotate([s*.055,-.17-.055*free,.18],this.yaw),limb.fore,true));
    }
    if (selected && this.kind==='Hand') {
      const prior=sub(body.pose[side+'Elbow'],body.pose[side+'Shoulder']);
      elbow=swivel(shoulder,hand,elbow,prior,dt*(1-this.carry));
    } else {
      const prev=body.pose;
      const forearm=turnTowards(sub(prev[side+'Hand'],prev[side+'Elbow']),sub(hand,elbow),10*dt);
      if (!(selected && this.kind==='Elbow')) {
        const arm=turnTowards(sub(prev[side+'Elbow'],prev[side+'Shoulder']),sub(elbow,shoulder),9*dt);
        elbow=add(shoulder,arm);
      }
      hand=add(elbow,forearm);
      if (hand[1]<.09) hand=add(elbow,segment(forearm,limb.fore,.09-elbow[1],rotate([0,0,1],this.yaw)));
    }
    p[side+'Elbow']=elbow;
    p[side+'Hand']=hand;
  }

  advance(body,dt,goal=this.goal) {
    if (this.rise) {
      if (!this.rise.anchor) return this.rise.advance(body,dt);
      if (!this.released && !this.rise.follows(goal)) {
        // A renewed pull takes over at the current pose and velocity.
        this.rise=null;
        this.doll=new SuspendedBody(body,this.part);
      } else {
        if (!this.released && body.grip) body.grip.target=this.target=goal;
        if (this.rise.advance(body,dt,this.released ? null : this.target)) return true;
        if (this.released) return false;
        // Start another lift relative to the new stance, under the same
        // pointer. Keep the visual socket offset from the original press.
        const next=body.lift=new RigidLift(body,this.part,this.target);
        next.offset=this.offset;
        next.goal=next.previousGoal=this.goal;
        return next.advance(body,dt,goal);
      }
    }
    // Removing the high support before the weight transfer is complete
    // invalidates the two-point balance test. Re-evaluate the free body.
    if (this.released && this.plant?.assisted && !this.plant.transferred) {
      this.plant=null;
      this.doll=new SuspendedBody(body,this.part);
    }
    if (this.doll) {
      if (!this.released) {
        this.target=add(this.target,limit(sub(goal,this.target),liftSpeed*dt));
        if (body.grip) body.grip.target=this.target;
      }
      const rest=this.doll.advance(body,this,dt);
      const side=this.doll.support.catch(this.doll,!this.released);
      // A brief collision does not mean the grounded rig can carry the
      // pin. Test the attainable support height before changing solvers.
      if (side && (this.released || this.target[1]<=this.supportCeiling(side))) this.plantFoot(body,side);
      else if (this.doll.planted>.2) this.rise=new LiftRise(body,this.side);
      else if (rest) this.rise=new LiftRise(body);
      return true;
    }
    if (this.plant) {
      this.plant.age+=dt;
      this.plant.blend=this.plant.assisted ? ramp(.09,.55,this.plant.age) : ramp(0,.28,this.plant.age);
    }
    this.age+=dt;
    const prior=this.hips;
    const absorbing=!!this.balance?.landing;
    if (!this.released) this.pull(dt,goal);
    if (this.balance && (!this.released || this.balance.flying) && !(this.plant?.blend<1)) {
      this.balance.step(this,body.pose,dt);
    } else if (this.released) this.balance=null;
    const jumping=!!this.balance?.root;
    if (this.leg && this.released && !this.drop && !jumping) {
      this.gait=null;
      const side=this.side==='left' ? 'right' : 'left';
      const foot=body.pose[side+'Ankle'];
      if (foot[1]<=floor+.0005 && this.hips[1]>.65 && (absorbing || length(flat(this.speed))<.65)) {
        const to=sub(foot,rotate([sign(side)*.112,0,0],this.yaw));
        this.returnStep={side,foot,from:prior,to};
      }
    }
    if (this.released && !jumping) this.fall(dt);
    const lean=this.pitch, roll=this.roll;
    this.up=rotate([Math.sin(roll)*Math.cos(lean),Math.cos(roll)*Math.cos(lean),Math.sin(lean)],this.yaw);
    if (this.plant?.blend<1) this.up=project(mix(this.plant.up,this.up,this.plant.blend),1,true);
    if (!this.released || jumping) {
      this.hips=this.released ? this.balance.root : this.constrain(dt);
      if (jumping && this.kind==='Knee') this.balance.steer(this,dt);
      const v=mul(sub(this.hips,prior),1/dt);
      this.speed=jumping ? v : mix(this.speed,v,1-Math.exp(-14*dt));
      if (body.grip) body.grip.target=this.target;
    }
    body.position=flat(this.hips);
    body.yaw=this.yaw;
    body.velocity=this.returnStep ? mul(sub(this.hips,prior),1/dt) : [...this.speed];
    body.stride.step=null;
    this.walk(body,dt);
    const along=h=>add(this.hips,mul(this.up,h));
    const weight=this.released ? 1-ramp(0,this.plant?.from.held===null ? .16 : .39,this.drop) : 1;
    if (this.released && this.carry) this.carry=Math.min(this.carry,weight);
    const sight=rotate(sub(this.target,body.pose.head),-this.yaw);
    const yawAim=clamp(Math.atan2(sight[0],Math.max(.19,sight[2])),-.8,.8)*weight;
    const pitchAim=clamp(Math.atan2(-sight[1],Math.max(.25,Math.hypot(sight[0],sight[2]))),-.57,.62)*weight;
    body.look=approach(body.look,yawAim*.74,7,dt);
    body.nod=approach(body.nod,pitchAim*.69,8,dt);
    const headYaw=this.yaw+body.look+(body.contactField?.yaw??0);
    const headPitch=body.nod+.62*lean+(body.contactField?.pitch??0);
    const neck=along(.52);
    const face=rotate([0,.147*Math.cos(headPitch),.147*Math.sin(headPitch)],headYaw);
    const head=add(neck,this.plant ? turnTowards(sub(body.pose.head,body.pose.neck),face,6*dt) : face);
    const p={hips:this.hips,spine:along(.16),chest:along(.39),neck,head,headYaw,headPitch,yaw:this.yaw,
      lean,roll,pelvisPitch:lean*.38,grasp:{side:this.kind==='Hand' ? this.part : null,weight},
      held:this.released ? null : this.part,guidance:this.released ? 'none' : 'hold',brace:0,support:0,
      seated:false,recline:0,invitation:null,stimulus:null};
    // Either returning hand can sweep across the opposite thigh.
    for (const side of sides) this.legPose(p,side,body,dt);
    for (const side of sides) this.armPose(p,side,body,dt);
    if (this.released)
      clearReturningArms(p,body.pose,this.rig,9*dt,10*dt,.09,body.anchors?.armSupport);
    this.airborne=sides.every(side=>{
      const pitch=body.stride.feet[side].pitch;
      const sole=Math.max(floor,.076*Math.cos(pitch)+.178*Math.sin(pitch));
      return p[side+'Ankle'][1]>sole+(this.stance ? 1e-5 : .014);
    });
    const missed=jumping && !this.balance.flying && p[this.stance+'Ankle'][1]>floor+1e-5;
    if (jumping && !this.balance.flying && !missed) body.steps++;
    if (this.plant) {
      const {blend,from}=this.plant;
      p.ragdoll=from.ragdoll*(1-blend);
      p.neckYaw=from.neckYaw*(1-blend);
    }
    const hopping=this.balance?.flying && length(sub(this.hips,this.balance.root))<(this.kind==='Knee' ? .32 : .085);
    if (this.airborne && !hopping && !this.lifted) this.lifted=this.age;
    const t=this.lifted ? this.age-this.lifted : -1;
    const surprise=.57*(ramp(0,.11,t)-ramp(.24,.66,t));
    const hit=this.landed ? this.drop-this.landed : -1;
    const blink=body.time-body.attention.nextBlink;
    if (blink>.18) body.attention.nextBlink=body.time+3.45;
    p.gaze={phase:this.released?'settle':'contact',x:clamp((yawAim-body.look)/.45,-1,1),
      y:clamp((pitchAim-body.nod)/.3,-1,1),wide:surprise,touch:0,part:p.held,
      blink:Math.max(ramp(0,.05,blink)-ramp(.062,.16,blink),
        this.impact*(ramp(0,.045,hit)-ramp(.085,.18,hit)))};
    p.expression={surprise,oh:.4*surprise,pain:.32*this.impact*(ramp(0,.06,hit)-ramp(.14,.47,hit))};
    if (this.plant && this.plant.blend<1) {
      const {from,blend}=this.plant;
      for (const k of ['x','y','wide','blink']) p.gaze[k]=from.gaze[k]+(p.gaze[k]-from.gaze[k])*blend;
      for (const k of ['surprise','pain','oh']) p.expression[k]=from.expression[k]+(p.expression[k]-from.expression[k])*blend;
    }
    p.rigid={part:this.part,target:this.target,weight,airborne:this.airborne};
    body.previousPose=body.pose;
    body.pose=p;
    // Let the pelvis rotate about the loaded hip once the thigh reaches
    // its flexion stop. Waiting for daylight under both heels here lets
    // the boot lever the whole torso upwards past the joint limit.
    // A slowing pin can still stop within the standing reach. Predict
    // only the next tenth of a second of travel before giving up support.
    const folded=this.kind==='Ankle' && this.target[1]>bootLift &&
      this.target[1]+.1*(this.target[1]-body.previousPose[this.part][1])/dt>this.supportCeiling(this.stance) &&
      dot(sub(p[this.side+'Knee'],p[this.side+'Hip']),this.up)>.223*(this.rig[this.side].thigh/standardRig[this.side].thigh);
    if (missed || (!this.released && ((this.airborne && !hopping) || folded))) {
      body.stride.step=null;
      this.plant=null;
      this.balance=null;
      this.doll=new SuspendedBody(body,this.part);
    }
    if (!this.landed || hit<.85) return true;
    // Keep the final planted stance (and any unfinished transfer) on release.
    // Replacing a staggered stance with symmetric feet teleports both shoes.
    const stride=this.gait ?? new Stride();
    if (!this.gait) {
      stride.count=body.steps;
      stride.stanceYaw=stride.previousYaw=this.yaw;
      for (const side of sides) {
        stride.feet[side].position=add(body.position,rotate(stride.feet[side].position,this.yaw));
        stride.feet[side].yaw+=this.yaw;
      }
    }
    body.stride=stride;
    body.velocity=zero();
    body.compression=body.compressionSpeed=body.lean=body.tilt=body.reach=body.tension=0;
    body.hand=null;
    body.attention.cancel();
    body.solve();
    return false;
  }
}
