import {add, clamp, delta, dot, ease, flat, length, limit, mix, mul, rotate, sub} from '../model/math.mjs';
import {minSpan, standardRig} from '../model/rig.mjs';

const g=9.81;
const ramp=(a,b,t)=>ease((t-a)/(b-a));

// One knee or ankle is held. Turn the pelvis as it crosses the supporting leg.
// Only the free foot can supply a push, and only while it has contact.
export class SingleSupport {
  constructor(yaw) {
    this.facing=yaw;
    this.pressure=this.cooldown=this.dip=0;
    this.flying=false;
  }

  // A boot passing the hip can put a two-link IK chain through its inner
  // singularity. Make room sideways, preserving height. At the chosen bend,
  // both hip sockets must still fit inside their respective reach circles.
  fold(axis,lift,pin,dt) {
    const {rig,side,stance,yaw}=lift;
    const limb=rig[side], base=standardRig[side];
    const span=minSpan(limb.thigh,limb.shin,base.thigh,base.shin,.258);
    if (Math.abs(axis[1])>span+.04) {
      this.heading=undefined;
      return axis;
    }
    const inner=Math.sqrt(Math.max(0,span**2-axis[1]**2));
    let r=Math.max(length(flat(axis)),inner);
    let heading=yaw+Math.atan2(axis[0],axis[2]);
    if (this.heading!==undefined && r>1e-4) {
      const speed=(12+20*ramp(.26,.08,r))*dt;
      heading=this.heading+clamp(delta(this.heading,heading),-speed,speed);
      r=clamp(r,Math.max(inner,this.radius-4.6*dt),Math.max(inner,this.radius+4.6*dt));
      r=Math.min(r,Math.sqrt(Math.max(0,(limb.leg-.008)**2-axis[1]**2)));
      const c=sub(add(pin,lift.socket(stance,true)),this.foot ?? lift.support);
      const d=length(flat(c));
      if (r*d>1e-7) {
        const room=(rig[stance].leg-.004)**2-(c[1]-axis[1])**2;
        const mid=Math.atan2(c[0],c[2]);
        const chord=d*Math.cos(heading-mid);
        const slack=Math.sqrt(Math.max(0,room-d*d+chord*chord));
        r=clamp(r,inner,Math.max(inner,chord+slack));
        if (r>1e-7) {
          const arc=Math.acos(clamp((r*r+d*d-room)/(2*r*d),-1,1));
          heading=mid+clamp(delta(mid,heading),-arc,arc);
        }
      }
    }
    this.heading=heading;
    this.radius=r;
    return rotate([0,axis[1],r],heading-yaw);
  }

  // The held knee is one fixed thigh length from the hip. At a given
  // pelvis height its horizontal reach is a circle, not a disc. Bend the
  // supporting leg to keep the shoe in reach before giving up contact.
  kneeAxis(lift,pin,preferred,maxUp,dt) {
    const {rig,side,stance,yaw}=lift;
    const thigh=rig[side].thigh, leg=rig[stance].leg-.003;
    const line=rotate(sub(add(pin,lift.socket(stance,true)),this.foot ?? lift.support),-yaw);
    const desired=this.root ? rotate(sub(pin,this.root),-yaw) : preferred;
    let y=clamp(desired[1],-thigh*.9999,maxUp);
    const bearing=Math.atan2(lift.axis[0],lift.axis[2]);
    const aim=Math.atan2(desired[0],Math.max(.03,desired[2]));
    const a=bearing+clamp(delta(bearing,aim),-6*dt,6*dt);
    const dir=rotate([0,0,1],a);
    // |line - thighAxis| <= leg. In the chosen bend plane this becomes
    // a dot-product bound on the elevation of the thigh.
    const forward=dot(line,dir);
    const need=(dot(line,line)+thigh*thigh-leg*leg)/2;
    if (!this.root && forward*Math.sqrt(thigh**2-y*y)+y*line[1]<need) {
      const centre=Math.atan2(line[1],forward);
      const span=Math.acos(clamp(need/(thigh*Math.hypot(forward,line[1])),-1,1));
      const limit=Math.min(maxUp,pin[1]-.61,preferred[1]+.18);
      const bend=thigh*Math.sin(clamp(centre-span,-Math.PI/2,Math.PI/2));
      y+=clamp(bend-y,0,Math.max(0,Math.min(limit-y,2.4*dt+lift.axis[1]-y)));
    }
    const axis=mul(dir,Math.sqrt(Math.max(0,thigh**2-y*y)));
    axis[1]=y;
    return axis;
  }

  step(lift,pose,dt) {
    const {s,target,support,yaw,stance,rig,trailSpeed}=lift;
    const shoe=pose[stance+'Ankle'];
    const knee=lift.kind==='Knee';
    const span=flat(sub(target,support)), distance=length(span);
    const height=target[1]-(knee ? lift.start[1] : support[1]);
    const scale=rig[stance].leg/.87;
    this.dip=0;
    this.root=this.foot=null;
    this.cooldown=Math.max(0,this.cooldown-dt);
    if (this.flying) return this.fly(lift,dt);
    // Orient into a cross-body pull, keeping the sign through the ±π seam.
    const across=s*rotate(span,-this.facing)[0];
    const turn=ramp(.035,-.20,across)*ramp(.16,.34,distance)*ramp(.05,.25,height);
    const angle=Math.atan2(span[0],span[2])-s*Math.asin(clamp(.14/Math.max(.14,distance)));
    const aim=this.facing-s*turn*clamp(s*delta(angle,this.facing),0,2.6);
    lift.yaw+=clamp(8*delta(yaw,aim),-2.8,2.8)*dt;

    if (this.landing) {
      const {age,speed}=this.landing, t=age/.16;
      if (t<1) {
        this.dip=-speed*age*(1-t)**2;
        this.landing.age+=dt;
      } else this.landing=null;
    }
    // A raised knee normally sits in front of its hip. Plan from the
    // change of stance, not the knee-to-shoe separation at rest.
    const drop=Math.max(0,lift.standing-target[1]);
    const forward=knee ? Math.sqrt(Math.max(.01,rig[lift.side].thigh**2-drop**2)) : 0;
    const shift=knee ? sub(span,rotate([s*.212,0,forward],lift.yaw)) : span;
    const travelNeeded=length(shift);
    let speed=trailSpeed;
    if (knee) {
      const measured=mul(sub(target,pose[lift.part]),1/dt);
      this.speed=mix(this.speed ?? [0,0,0],measured,1-Math.exp(-18*dt));
      speed=this.speed;
    }
    const outward=dot(speed,shift)/Math.max(travelNeeded,.01);
    // A low grip leaves little horizontal reach in the held leg. Move
    // sooner and farther if it is about to run out during a sustained pull.
    const urgency=ramp(.4,.98,outward)*ramp(.56,.29,height);
    const strain=(travelNeeded+clamp(outward*.105,-.12,.12))/scale;
    const free=knee ? pose[lift.side+'Ankle'][1]>support[1]+.035 && height>.06 &&
      target[1]<lift.supportCeiling(stance)-.055 : height>.24 && height<1.08;
    const loaded=shoe[1]<=support[1]+1e-5 && free &&
      Math.abs(speed[1])<1.45 && length(speed)<2.25 && !this.cooldown;
    const threshold=knee ? .335 : .70;
    if (!loaded || strain<threshold-.10 || (!this.pressure && strain<threshold)) {
      this.pressure=Math.max(0,this.pressure-2*dt);
    } else this.pressure+=dt;
    if (!this.pressure) return;

    // Flex first. A brief reversal cancels the impulse while still planted.
    const push=clamp(this.pressure/(knee ? .075 : .125));
    this.dip=-.032*Math.sin(Math.PI*push);
    if (push<1 || !loaded || strain<threshold-.10) return;
    const move=knee ? limit(add(shift,limit(mul(flat(speed),.14),.16)),(.29+.1*urgency)*scale) :
      limit(mul(span,Math.max(0,1-(.43-.12*urgency)*scale/distance)),(.31+.09*urgency)*scale);
    const duration=Math.round((.128+.19*length(move))/dt)*dt;
    this.pressure=0;
    this.flying=true;
    // The pelvis already leads the contact. Let the shoe overtake it, so
    // the landing can brake the body without folding the raised knee shut.
    const leadHip=sub(add(lift.hips,lift.socket(stance,true)),support);
    const travel=limit(flat(sub(move,mul(leadHip,.62))),length(move));
    this.arc={from:support,hips:lift.hips,move,travel,duration,urgency,t:0};
    this.fly(lift,dt);
  }

  // No ground servo in flight. A single launch impulse determines the
  // trajectory. Flex the knee for clearance and extend it before touchdown.
  fly(lift,dt) {
    const a=this.arc;
    a.t=Math.min(a.duration,a.t+dt);
    const t=a.t/a.duration;
    const y=.5*g*a.t*(a.duration-a.t);
    this.root=add(a.hips,mul(a.travel,t));
    this.root[1]+=y;
    lift.support=add(a.from,mul(a.move,ease(t)));
    this.foot=[...lift.support];
    this.foot[1]+=y+.027*Math.sin(Math.PI*t)**2;
    if (a.duration-a.t<1e-8) {
      this.flying=false;
      this.cooldown=lift.kind==='Knee' ? .11 : .24-.09*a.urgency;
      this.landing={age:dt,speed:g*a.duration/2,from:this.root};
      this.arc=null;
    }
  }

  // The held knee can redirect the pelvis after launch. Redirect the
  // swinging shoe within reach without changing its height or airtime.
  steer(lift,dt) {
    const hip=add(lift.hips,lift.socket(lift.stance,true));
    const span=sub(hip,this.foot);
    const reach=lift.rig[lift.stance].leg-.014;
    const room=Math.sqrt(Math.max(0,reach**2-span[1]**2));
    const delta=limit(sub(flat(span),limit(flat(span),room)),.18);
    const previous=this.adjustment ?? [0,0,0];
    const shift=add(previous,limit(sub(delta,previous),2.45*dt));
    this.foot=add(this.foot,shift);
    if (this.flying) this.adjustment=shift;
    else {
      lift.support=add(lift.support,shift);
      this.landing.from=lift.hips;
      this.adjustment=null;
    }
  }

  // Roll off and approach the floor with the free leg only, after steering.
  // h - h(1-h/w)^3 has zero endpoint speed at contact, stays positive
  // throughout flight and rejoins the original arc with no velocity jump.
  // Its maximum extension is 3.96 mm. Leave room for the knee to flex.
  swingFoot(hip,leg,floor) {
    const [x,y,z]=this.foot, h=y-floor, range=.0375;
    if (h<=0 || h>=range) return this.foot;
    const slack=leg-length(sub(hip,this.foot));
    const extension=h*(1-h/range)**3*ramp(.0001,.008,slack);
    return [x,y-extension,z];
  }
}
