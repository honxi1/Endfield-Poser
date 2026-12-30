import {HZ} from '../model/time.mjs';
import {Vector3} from 'three';
import {clamp, ease, flat, lerp, sub} from '../model/math.mjs';
import {placeToe} from './ankle-limits.mjs';
import {sides,sign} from './stride.mjs';
import {SuspensionReflex,jointLimits} from './suspended-motors.mjs';
import {SuspendedAttention} from './suspended-attention.mjs';
import {LiftSupport} from './lift-support.mjs';
import {AnchorBalance} from './anchor-balance.mjs';
import {ContactSupport} from './contact-support.mjs';
import {minSpan,standardRig} from '../model/rig.mjs';
import {resolveJointLimits} from '../model/joint-limits.mjs';

const vec = a=>new Vector3().fromArray(a);
const mean = (nodes,field,out)=>{
  let mass=0;
  out.set(0,0,0);
  for (const n of nodes) {
    out.addScaledVector(n[field],n.mass);
    mass+=n.mass;
  }
  return out.multiplyScalar(1/mass);
};

// Position-based dynamics in metres. Project a distance error in inverse
// mass proportion. One zero inverse mass is the single external constraint.
function distance(a,b,lo,hi=lo) {
  const x=b.p.x-a.p.x, y=b.p.y-a.p.y, z=b.p.z-a.p.z;
  const d=Math.sqrt(x*x+y*y+z*z);
  const denom=a.w+b.w;
  if ((d>=lo && d<=hi) || d<1e-9 || denom<1e-12) return;
  const corr=(1-(d<lo ? lo : hi)/d)/denom;
  const f=corr*a.w, g=corr*b.w;
  a.p.x+=x*f; a.p.y+=y*f; a.p.z+=z*f;
  b.p.x-=x*g; b.p.y-=y*g; b.p.z-=z*g;
}

const ramp=(a,b,t)=>ease((t-a)/(b-a));
const unit=(v,fallback)=>v.lengthSq()<1e-10 ? v.copy(fallback) : v.normalize();
const weighted=(dir,t,origin)=>origin.clone().addScaledVector(dir,t);

// Parallel transport the last bend normal along the moving reach. At
// near-full extension a millimetre of solver noise can spin it by a half
// turn. Limit swivel about the ray, never flexion or wrist translation.
function carryElbow(prev,limb,ray,wanted,dt) {
  const {base,mid,end}=limb;
  const origin=vec(prev[base.name]);
  const axis=vec(prev[end.name]).sub(origin).normalize();
  const prior=vec(prev[mid.name]).sub(origin).projectOnPlane(axis);
  const cos=axis.dot(ray);
  if (prior.lengthSq()<1e-9 || cos<-.99) return;
  prior.addScaledVector(axis.add(ray),-prior.dot(ray)/(1+cos)).normalize();
  const turn=Math.atan2(ray.dot(prior.clone().cross(wanted)),prior.dot(wanted));
  const limit=dt*9;
  if (Math.abs(turn)<=limit) return false;
  wanted.copy(prior).applyAxisAngle(ray,clamp(turn,-limit,limit));
  return true;
}

// Each side keeps its own reach when the pinned IK chain becomes dynamic.
// Joint limits are angular, but torso and ground clearances remain in metres.
function limb(rig,side,leg,base,mid,end) {
  const ref=standardRig[side], lengths=rig[side];
  const a=leg ? lengths.thigh : lengths.upper, b=leg ? lengths.shin : lengths.fore;
  const a0=leg ? ref.thigh : ref.upper, b0=leg ? ref.shin : ref.fore;
  return {side,leg,base,mid,end,a,b,proximalScale:a/a0,reachScale:(a+b)/(a0+b0),
    folded:minSpan(a,b,a0,b0,leg ? .258 : .15)};
}

// Distance between the closest points of two finite limbs. Split the
// separating impulse among their four endpoints, respecting a fixed grip.
function separate(a,b,c,d,radius,cap=.0006,lo=0,hi=1) {
  const u=b.p.clone().sub(a.p), v=d.p.clone().sub(c.p), gap=a.p.clone().sub(c.p);
  const aa=u.lengthSq(), bb=v.lengthSq(), ab=u.dot(v);
  if (aa<1e-10) return;
  const x=u.dot(gap), y=v.dot(gap), det=aa*bb-ab*ab;
  let s=det>1e-10 ? clamp((ab*y-bb*x)/det,lo,hi) : lo;
  // A single particle such as the head is a sphere rather than a link.
  const t=bb<1e-10 ? 0 : clamp((ab*s+y)/bb);
  s=clamp((ab*t-x)/aa,lo,hi);
  gap.addScaledVector(u,s).addScaledVector(v,-t);
  const distance=gap.length();
  if (distance>=radius || distance<1e-8) return;
  const mass=a.w*(1-s)**2+b.w*s*s+c.w*(1-t)**2+d.w*t*t;
  if (mass<1e-10) return;
  gap.multiplyScalar(Math.min(cap,(radius-distance)*.42)/(distance*mass));
  a.p.addScaledVector(gap,a.w*(1-s));
  b.p.addScaledVector(gap,b.w*s);
  c.p.addScaledVector(gap,-c.w*(1-t));
  d.p.addScaledVector(gap,-d.w*t);
}

// The hand continues past the wrist. A point at s>1 is a linear
// combination of elbow and wrist, so its reaction can swivel a pinned
// forearm while a free hand can slide around the contact.
function clearArms(body) {
  // Distribute the initial correction over the same entry blend as the
  // visible skeleton. Full depth on an already overlapping first pose can
  // otherwise convert the correction into a large vertical impulse.
  const blend=ramp(0,.14,body.age);
  for (const {leg,base,mid,end,b} of body.limbs) if (!leg) {
    const tip=1+blend*clamp(.62*b,.095,.16)/b;
    separate(mid,end,body.hips,body.chest,lerp(.15,.20,blend),.003,0,tip);
    separate(mid,end,body.chest,body.head,lerp(.15,.21,blend),.003,0,tip);
    separate(mid,end,body.leftHip,body.leftKnee,.14,.002,0,tip);
    separate(mid,end,body.rightHip,body.rightKnee,.14,.002,0,tip);
    separate(base,mid,body.hips,body.chest,Math.min(.148,body.leftShoulder.x*.94),.001);
    // The shoulder socket itself belongs to the chest. Apply the full
    // humerus clearance farther down the arm, where a crossing can go
    // unnoticed even when both the elbow and wrist clear the body.
    separate(base,mid,body.hips,body.chest,.148,.001,.5);
    separate(base,mid,body.chest,body.head,.136,.001,.4);
    separate(base,mid,body.head,body.head,.185,.001);
  }
}

// Torso particles form a rigid cluster. The two legs and arms keep their
// own momenta. Gravity acts on every particle, including the head, so a foot
// constraint generates torque without prescribing a flip or an angle.
export class SuspendedBody {
  constructor(body,part) {
    this.part=part;
    this.limits=body.jointLimits ?? resolveJointLimits('engine');
    this.entryWeight=body.pose.ragdoll ?? 0;
    this.nodes=[];
    this.torso=[];
    this.limbs=[];
    this.onFloor=this.still=this.age=this.impact=0;
    this.planted=0;
    this.impactAt=-1;
    this.com=new Vector3();
    this.meanV=new Vector3();
    this.right=vec(sub(body.pose.leftShoulder,body.pose.rightShoulder)).normalize();
    this.up=vec(sub(body.pose.neck,body.pose.hips)).normalize();
    this.front=new Vector3().crossVectors(this.right,this.up).normalize();
    const node=(name,mass,r,x,y)=>{
      const p=vec(body.pose[name]);
      const before=body.previousPose?.[name] ?? body.pose[name];
      const v=p.clone().sub(vec(before)).multiplyScalar(HZ).clampLength(0,5.4);
      const n={p,v,prior:p.clone(),mass,r,w:name===part ? 0 : 1/mass,x,y,name};
      this.nodes.push(n);
      if (x!==undefined) {
        n.bindY=y;
        this.torso.push(n);
      }
      if (name===part) this.pin=n;
      this[name]=n;
      return n;
    };
    node('hips',7,.118,0,0);
    node('chest',8,.114,0,.39);
    node('head',4.2,.148,0,.667);
    const rig=body.rig ?? standardRig;
    for (const side of sides) {
      const s=sign(side);
      const hip=node(side+'Hip',3,.101,s*.096,0);
      const shoulder=node(side+'Shoulder',2.5,.079,s*.19,.42);
      const knee=node(side+'Knee',3.9,.072);
      const ankle=node(side+'Ankle',2.1,.082);
      const elbow=node(side+'Elbow',1.45,.057);
      const hand=node(side+'Hand',.78,.077);
      this.limbs.push(limb(rig,side,true,hip,knee,ankle),limb(rig,side,false,shoulder,elbow,hand));
    }
    this.socketRig=rig.shoulderWidth && rig.shoulderHeight ? rig : null;
    this.socketAge=0;
    this.measureTorso();
    this.dx=new Vector3();
    this.dy=new Vector3();
    this.axis=new Vector3();
    this.temp=new Vector3();
    this.reflex=new SuspensionReflex(this);
    this.support=new LiftSupport(this);
    this.balance=new AnchorBalance(this);
    this.attention=new SuspendedAttention(body);
    for (const l of this.limbs) {
      l.span=l.base.p.distanceTo(l.end.p);
      l.clearance=l.end.p.distanceTo(this.hips.p);
      if (l.leg) {
        l.farHip=l.side==='left' ? this.rightHip : this.leftHip;
        l.farClearance=l.mid.p.distanceTo(l.farHip.p);
        const axis=this.up.clone().addScaledVector(this.front,-.81).normalize();
        l.fold=Math.max(0,axis.dot(l.mid.p)-axis.dot(l.base.p)+.049*l.proximalScale);
      }
    }
  }

  // Local principal axes of the symmetric cluster. Recompute the centre
  // and both moments when the two shoulder sockets change together.
  measureTorso() {
    const mass=this.torso.reduce((s,n)=>s+n.mass,0);
    this.cy=this.torso.reduce((s,n)=>s+n.bindY*n.mass,0)/mass;
    this.ix=this.iy=0;
    for (const n of this.torso) {
      n.y=n.bindY-this.cy;
      this.ix+=n.y*n.y*n.mass;
      this.iy+=n.x*n.x*n.mass;
    }
  }

  // A single pin can be registered by a translation in the host. A pair
  // has to agree on shoulder spacing before solving reach. Ease into the
  // measured span and keep it through release for this doll's lifetime.
  fitSockets(dt) {
    this.socketAge+=dt;
    const t=ramp(0,.21,this.socketAge);
    const {shoulderWidth,shoulderHeight}=this.socketRig;
    this.leftShoulder.x=lerp(.19,shoulderWidth*.5,t);
    this.rightShoulder.x=-this.leftShoulder.x;
    this.leftShoulder.bindY=this.rightShoulder.bindY=lerp(.42,shoulderHeight,t);
    this.measureTorso();
    if (t===1) this.socketRig=null;
  }

  fitTorso() {
    const {torso,com,dx,dy,axis,temp,right,up,front}=this;
    mean(torso,'p',com);
    dx.set(0,0,0);
    dy.set(0,0,0);
    for (const n of torso) {
      dx.addScaledVector(n.p,n.mass*n.x);
      dy.addScaledVector(n.p,n.mass*n.y);
    }
    axis.crossVectors(right,dx).add(temp.crossVectors(up,dy));
    const rx=axis.dot(right)/this.ix, ry=axis.dot(up)/this.iy, rz=axis.dot(front)/(this.ix+this.iy);
    axis.copy(right).multiplyScalar(rx).addScaledVector(up,ry).addScaledVector(front,rz);
    right.add(temp.crossVectors(axis,right)).normalize();
    up.add(temp.crossVectors(axis,up));
    front.crossVectors(right,up).normalize();
    up.crossVectors(front,right);
    for (const n of torso) n.p.copy(com).addScaledVector(right,n.x).addScaledVector(up,n.y);
  }

  // A fixed pivot and gravity exert no torque about the vertical through
  // the grip. Project away yaw injected by internal corrections, retaining
  // incoming angular momentum with the same drag as the free limbs.
  wristMomentum() {
    const {pin}=this;
    if (this.onFloor || this.reflex.arm?.end!==pin || pin.w || this.pinnedNodes?.size>1) return;
    let momentum=0;
    for (const {p,v,mass} of this.nodes)
      momentum+=mass*((p.z-pin.p.z)*v.x-(p.x-pin.p.x)*v.z);
    return momentum;
  }

  restoreWristMomentum(before,dt) {
    if (before===undefined || this.pin.v.lengthSq()>1e-8) return;
    const after=this.wristMomentum();
    if (after===undefined) return;
    const {x,z}=this.pin.p;
    let inertia=0;
    for (const {p,mass} of this.nodes) inertia+=mass*((p.x-x)**2+(p.z-z)**2);
    if (inertia<1e-8) return;
    const omega=(before*Math.exp(-1.22*dt)-after)/inertia;
    for (const {p,v} of this.nodes) {
      v.x+=omega*(p.z-z);
      v.z-=omega*(p.x-x);
    }
  }

  dampTorsoSpin(dt,held) {
    if (!held || dt<=0) return;
    const {torso,com,dx,dy,axis,temp,right,up}=this;
    mean(torso,'v',com);
    dx.set(0,0,0);
    for (const n of torso) {
      dy.copy(right).multiplyScalar(n.x).addScaledVector(up,n.y);
      temp.copy(n.v).sub(com);
      dx.addScaledVector(axis.crossVectors(dy,temp),n.mass);
    }
    const omegaUp=dx.dot(up)/this.iy;
    const nextUp=clamp(omegaUp*Math.exp(-18*dt),-1.8,1.8);
    temp.copy(up).multiplyScalar(omegaUp-nextUp);
    for (const n of torso) {
      dy.copy(right).multiplyScalar(n.x).addScaledVector(up,n.y);
      n.v.sub(axis.crossVectors(temp,dy));
    }
  }

  dampMultiAnchorSpin(dt,anchors) {
    if (anchors.length<2 || dt<=0) return;
    const {torso,nodes,com,dx,dy,axis,temp,right,up,front}=this;
    // Full 3-axis torso spin damping for multi-anchor suspension.
    mean(torso,'v',com);
    dx.set(0,0,0);
    for (const n of torso) {
      dy.copy(right).multiplyScalar(n.x).addScaledVector(up,n.y);
      temp.copy(n.v).sub(com);
      dx.addScaledVector(axis.crossVectors(dy,temp),n.mass);
    }
    // Keep strong axial twist damping (prevents helicopter spinning),
    // while preserving natural pendulum swing & centripetal momentum on tilt/hinge axes.
    const twistDamp=Math.exp(-7.5*dt);
    const legPair=anchors.length===2 && anchors.every(a=>a.part.endsWith('Ankle') || a.part.endsWith('Knee'));
    const flipping=legPair && this.up.y>-0.15;
    const hVec=anchors.length===2 ? anchors[1].node.p.clone().sub(anchors[0].node.p) : null;
    const verticalHinge=!!(hVec && hVec.lengthSq()>1e-4 && Math.abs(hVec.y)/hVec.length()>0.45);
    const omegaUp=dx.dot(up)/this.iy;
    const omegaRight=dx.dot(right)/this.ix;
    const omegaFront=dx.dot(front)/(this.ix+this.iy);
    const swingRate=Math.hypot(omegaRight,omegaFront);
    const tiltDamp=flipping ? Math.exp(-1.0*dt) : Math.exp(-((verticalHinge || swingRate>2.4) ? 7.5 : 1.5)*dt);
    const dUp=omegaUp-clamp(omegaUp*twistDamp,-1.8,1.8);
    const dRight=omegaRight*(1-tiltDamp);
    const dFront=omegaFront*(1-tiltDamp);
    temp.copy(up).multiplyScalar(dUp).addScaledVector(right,dRight).addScaledVector(front,dFront);
    for (const n of torso) {
      dy.copy(right).multiplyScalar(n.x).addScaledVector(up,n.y);
      n.v.sub(axis.crossVectors(temp,dy));
    }
    // Gentle hinge-axis damping for 2-anchor suspension: allows real pendulum
    // swing & centripetal inertia at normal speeds, brakes runaway somersaults.
    if (anchors.length===2) {
      const p0=anchors[0].node.p;
      const hinge=anchors[1].node.p.clone().sub(p0);
      if (hinge.lengthSq()>1e-4) {
        hinge.normalize();
        let Lh=0, Ih=0;
        for (const n of nodes) {
          if (n.w<=0 || this.pinnedNodes?.has(n)) continue;
          dy.subVectors(n.p,p0);
          dy.addScaledVector(hinge,-dy.dot(hinge));
          Lh+=n.mass*axis.crossVectors(dy,n.v).dot(hinge);
          Ih+=n.mass*dy.lengthSq();
        }
        if (Ih>1e-4) {
          const omegaH=Lh/Ih;
          const verticalHinge=Math.abs(hinge.y)>0.45;
          const hingeRate=flipping ? 1.0 : (verticalHinge || Math.abs(omegaH)>2.6) ? 8.5 : 1.35;
          const hingeDamp=Math.exp(-hingeRate*dt);
          const dOmegaH=omegaH-clamp(omegaH*hingeDamp,-3.0,3.0);
          temp.copy(hinge).multiplyScalar(dOmegaH);
          for (const n of nodes) {
            if (n.w<=0 || this.pinnedNodes?.has(n)) continue;
            dy.subVectors(n.p,p0);
            dy.addScaledVector(hinge,-dy.dot(hinge));
            n.v.sub(axis.crossVectors(temp,dy));
          }
          // Unstable upright balance on 2 ankles (e.g. z=0): gentle gravity-break nudge so she flips cleanly head-down.
          if (flipping && Math.abs(omegaH)<0.2) {
            this.chest.v.addScaledVector(front,0.55*dt);
          }
        }
      }
    }
  }

  constrain({base,mid,end,a,b,leg,span,clearance,fold,folded,proximalScale,farHip,farClearance}) {
    // Keep knees and elbows outside the torso. Limit flexion at the short
    // end of the chain, leaving a small bend near full extension.
    distance(base,end,lerp(Math.min(folded,span),folded,this.engaged),a+b-.0008);
    distance(mid,this.hips,leg ? .33*proximalScale : .206,Infinity);
    const width=leg ? .21 : .18;
    distance(end,this.hips,lerp(Math.min(clearance,width),width,this.engaged),Infinity);
    distance(mid,this.chest,leg ? .25 : .20,Infinity);
    distance(end,this.chest,.19,Infinity);
    distance(mid,this.head,.224,Infinity);
    distance(end,this.head,.232,Infinity);
    if (leg) {
      // A cross-body pull can bring a knee near the opposite hip before
      // lift-off. A full clearance correction in one substep spins the trunk.
      const gap=.392*proximalScale;
      distance(mid,farHip,lerp(Math.min(farClearance,gap),gap,this.engaged),Infinity);
      if (this.limits?.enabled !== false) {
        // Avoid hyperextension behind the trunk. The limit rotates with the
        // pelvis. Split the reaction between hip and knee, including when pinned.
        const axis=this.temp.copy(this.up).addScaledVector(this.front,-.81).normalize();
        // A raised knee can already be tucked at lift-off. Gradually close
        // the limit around the incoming fold rather than launching the shin.
        const violation=axis.dot(mid.p)-axis.dot(base.p)+.049*proximalScale-fold*(1-this.engaged);
        if (violation>0) {
          const scale=Math.min(.00045,violation*.19*this.engaged)/(base.w+mid.w);
          base.p.addScaledVector(axis,scale*base.w);
          mid.p.addScaledVector(axis,-scale*mid.w);
        }
      }
    }
    distance(base,mid,a);
    distance(mid,end,b);
  }

  // Keep material contacts on the body they were measured on, including
  // when a wrist lift becomes a drag, an anchor or a free landing.
  samplePalms(palms,surfaces,dt,receiving=false){
    if(!palms&&!this.palmState)return;
    const s=this.palmState??=new ContactSupport();
    return s.prepare(palms,surfaces,dt,receiving)?s:undefined;
  }

  step(dt,goal,pad,fraction) {
    const {nodes,pin,meanV}=this;
    // A swept knee is only one rigid link from the pelvis. A hard cursor
    // reversal can otherwise accelerate every link to the speed of the
    // pointer in one substep. Budget the work transmitted by a fast grip
    // (60 W/kg allows lifting at the full 5.4 m/s), never the free fall.
    const fastKnee=goal && this.reflex.leg?.mid===pin && goal.distanceTo(pin.p)>2.25*dt;
    let budget=0;
    if (fastKnee) for (const n of nodes) if (n.w)
      budget+=n.mass*(.5*n.v.lengthSq()+9.81*n.p.y+60*dt);
    this.engaged=ramp(0,.24,this.age);
    mean(nodes,'v',meanV);
    const momentum=goal ? this.wristMomentum() : undefined;
    this.support.prepare(this,!!goal,dt);
    this.reflex.step(this,dt,!!goal,null,pad);
    this.dampTorsoSpin(dt,!!goal);
    pad?.drive(this,dt,fraction,!!goal);
    // Internal damping preserves the centre-of-mass velocity in free fall.
    const loss=1-Math.exp(-(this.onFloor ? 5.6 : 1.22)*dt);
    for (const n of nodes) {
      n.prior.copy(n.p);
      n.contact=false;
      n.v.lerp(meanV,loss);
      n.v.y-=9.81*dt;
      n.p.addScaledVector(n.v,dt);
    }
    if (goal) pin.p.copy(goal);
    let hit=0,collision=false;
    for (let iter=0;iter<20;iter++) {
      for (const l of this.limbs) {
        if (this.limits?.enabled !== false) jointLimits(this,l);
        this.constrain(l);
      }
      distance(this.leftKnee,this.rightKnee,.152,Infinity);
      distance(this.leftAnkle,this.rightAnkle,.138,Infinity);
      distance(this.leftHand,this.rightHand,.12,Infinity);
      separate(this.leftElbow,this.leftHand,this.rightElbow,this.rightHand,.104);
      clearArms(this);
      separate(this.leftKnee,this.leftAnkle,this.rightKnee,this.rightAnkle,.128);
      separate(this.leftHip,this.leftKnee,this.rightKnee,this.rightAnkle,.136);
      separate(this.rightHip,this.rightKnee,this.leftKnee,this.leftAnkle,.136);
      for (const n of nodes) {
        if (n.p.y>=n.r || !n.w) continue;
        n.contact=collision=true;
        hit=Math.max(hit,-n.v.y);
        n.p.y=n.r;
      }
      this.fitTorso();
      if (goal) pin.p.copy(goal);
    }
    // The constraint point is kinematic even when it belongs to the rigid
    // cluster. Remove any final fitting residual by translating the cluster.
    this.fitTorso();
    if (goal && pin.x!==undefined) {
      const residual=this.temp.subVectors(goal,pin.p);
      for (const n of this.torso) n.p.add(residual);
    }
    if (hit>1 && this.age-this.impactAt>.19) {
      this.impactAt=this.age;
      this.impact=clamp(hit/4);
    }
    let contact=false,energy=0,mass=0;
    // Once the unsupported trunk is resting on the floor, several points
    // share a broad contact patch. Resist sustained tangential drift from
    // incompatible projections (e.g. a long forearm folded under the ribs).
    const resting=!goal && this.hips.p.y<this.hips.r+.02 && this.chest.p.y<this.chest.r+.05;
    const slow=Math.exp(-(22+(resting ? 60*ramp(.45,.85,this.onFloor) : 0))*dt);
    for (const n of nodes) {
      n.v.subVectors(n.p,n.prior).multiplyScalar(1/dt);
      // A fast pin or impact can excite the joint solver. Do not clip the
      // speed of a freely falling mass (including a long drop from height).
      if (goal || collision) n.v.clampLength(0,12);
      if (n.contact && n.p.y<=n.r+.0005) {
        contact=true;
        n.v.x*=slow; n.v.z*=slow;
        n.v.y=Math.max(0,n.v.y);
      }
      energy+=n.mass*n.v.lengthSq();
      if (fastKnee && n.w) budget-=9.81*n.mass*n.p.y;
      mass+=n.mass;
    }
    if (fastKnee) {
      const moving=energy-pin.mass*pin.v.lengthSq();
      if (moving>1e-8 && moving>2*budget) {
        const scale=Math.sqrt(2*Math.max(0,budget)/moving);
        for (const n of nodes) if (n.w) n.v.multiplyScalar(scale);
        energy-=moving*(1-scale*scale);
      }
    }
    this.onFloor=contact ? this.onFloor+dt : 0;
    const quiet=contact && energy/mass<.065;
    this.still=!goal && quiet ? this.still+dt : 0;
    // A held ankle can become the first foothold. A held knee cannot:
    // wait for the other shoe to bear weight and for the knee to settle
    // near its standing height before trying to get up under the grip.
    const leg=this.reflex.leg;
    const foot=leg?.end===pin && pin.p.y<=pin.r+1e-5;
    const knee=leg?.mid===pin && Math.abs(pin.p.y-(leg.end.r+leg.b-.012))<.03 &&
      this.support.legs.some(l=>l!==leg && l.end.contact && l.end.p.y<=l.end.r+.0005);
    const settled=goal && quiet && pin.v.lengthSq()<.08**2 && this.hips.p.y<.48;
    this.planted=settled && (foot || knee) ? this.planted+dt : 0;
    this.dampTorsoSpin(dt,!!goal);
    this.restoreWristMomentum(momentum,dt);
    this.age+=dt;
  }

  stepAnchors(dt,anchors,exertion=null,support=null,fraction=1) {
    const {nodes,meanV}=this;
    const held=anchors.length>0;
    this.pinnedNodes=held ? new Set(anchors.map(a=>a.node)) : null;
    if (held) {
      this.pin=anchors[0].node;
      this.reflex.arm=this.limbs.find(l=>!l.leg && [l.base,l.mid,l.end].some(n=>this.pinnedNodes.has(n))) ?? null;
      this.reflex.leg=this.limbs.find(l=>l.leg && [l.mid,l.end].some(n=>this.pinnedNodes.has(n))) ?? null;
    } else {
      this.reflex.arm=null;
      this.reflex.leg=null;
    }
    const rigidAnchors=anchors.filter(a=>!a.soft);
    for (const n of nodes) n.w=1/n.mass;
    for (const a of anchors) {
      if (a.soft) {
        a.node.w=.22/a.node.mass;
      } else if (a.rope===0) {
        a.node.w=(rigidAnchors.length>1 ? .00004 : 0)/a.node.mass;
      } else if (a.node.p.distanceTo(a.target)>=a.rope) {
        a.node.w=(rigidAnchors.length>1 ? .0002 : .002)/a.node.mass;
      }
    }
    if (rigidAnchors.length===1 && rigidAnchors[0].rope===0) rigidAnchors[0].node.w=0;
    this.engaged=ramp(0,.24,this.age);
    mean(nodes,'v',meanV);
    const momentum=held ? this.wristMomentum() : undefined;
    this.support.prepare(this,held,dt);
    this.reflex.step(this,dt,held,exertion,support);
    exertion?.applyForces(this,anchors,dt);
    if (anchors.length>=2) this.dampMultiAnchorSpin(dt,anchors);
    else this.dampTorsoSpin(dt,held||!!support);
    support?.drive(this,dt,fraction);
    const rigidCount=anchors.filter(a=>!a.soft && a.rope===0).length;
    // Keep linear air drag light so 9.81 m/s^2 gravity feels crisp and heavy;
    // rotational stability is handled separately by dampMultiAnchorSpin / dampTorsoSpin.
    const airDamp=rigidCount>=3 ? 1.55 : rigidCount>=2 ? 1.10 : 0.65;
    const loss=1-Math.exp(-(this.onFloor ? 5.6 : airDamp)*dt);
    const freeLegs=this.limbs.filter(l=>l.leg && !this.pinnedNodes?.has(l.mid) && !this.pinnedNodes?.has(l.end));
    this.balance.prepare(this,anchors);
    const wrists=this.balance.active && this.pinnedNodes.has(this.leftHand) && this.pinnedNodes.has(this.rightHand);
    if (wrists && this.socketRig) this.fitSockets(dt);
    // On release, integrate from the elbow the player saw. Rebase before
    // predicting positions so a change of pole cannot inject velocity.
    for (const l of this.limbs) if (l.carried) {
      if (!wrists && !this.pinnedNodes?.has(l.mid)) l.mid.p.copy(l.carried);
      l.carried=null;
    }
    const groundedFeet=this.balance.active ? this.balance.feet.filter(f=>f.loaded).map(f=>f.leg) :
      freeLegs.filter(l=>l.end.p.y<=l.end.r+.085);
    const standY=freeLegs.length ? Math.min(...freeLegs.map(l=>l.end.r+l.a+l.b))-.03 : 0;
    const canStand=held && groundedFeet.length>0 && this.up.y>.20 && this.hips.p.y>=.24 &&
      this.hips.p.y<=standY+.08 && anchors.every(a=>a.rope===0);
    this.standing=canStand;
    if (!canStand) this.balance.swing=null;
    if (canStand) {
      let fx=0, fz=0;
      for (const l of groundedFeet) { fx+=l.end.p.x; fz+=l.end.p.z; }
      fx/=groundedFeet.length; fz/=groundedFeet.length;
      const supportRatio=groundedFeet.length>=2 ? 1 : 0.72;
      const height=this.balance.active ? clamp(this.balance.ceiling,standY*.62,standY-.022) : standY;
      const hipErr=clamp(height-this.hips.p.y,this.balance.active ? -.24 : -.12,.45);
      const upAccel=clamp((9.81+hipErr*(this.balance.active ? 96 : 48)-this.hips.v.y*11)*supportRatio,0,28);
      for (const n of this.torso) n.v.y+=upAccel*dt;
      // Push knees slightly forward when rising from a crouch so legs extend cleanly
      if (hipErr>.08) {
        for (const l of groundedFeet) {
          l.base.v.y+=upAccel*.35*dt;
          l.end.v.y-=4.0*dt;
        }
      }
      const bx=clamp((fx-this.hips.p.x)*18-this.hips.v.x*6,-12,12);
      const bz=clamp((fz-this.hips.p.z)*18-this.hips.v.z*6,-12,12);
      this.hips.v.x+=bx*dt; this.hips.v.z+=bz*dt;
      this.chest.v.x+=bx*.55*dt; this.chest.v.z+=bz*.55*dt;
      const chx=clamp((this.hips.p.x-this.chest.p.x)*32-(this.chest.v.x-this.hips.v.x)*8,-16,16);
      const chz=clamp((this.hips.p.z-this.chest.p.z)*32-(this.chest.v.z-this.hips.v.z)*8,-16,16);
      this.chest.v.x+=chx*dt; this.chest.v.z+=chz*dt;
      const hdx=clamp((this.chest.p.x-this.head.p.x)*26-(this.head.v.x-this.chest.v.x)*7,-14,14);
      const hdz=clamp((this.chest.p.z-this.head.p.z)*26-(this.head.v.z-this.chest.v.z)*7,-14,14);
      this.head.v.x+=hdx*dt; this.head.v.z+=hdz*dt;
      const footDamp=Math.exp(-24*dt);
      for (const l of groundedFeet) {
        l.end.v.x*=footDamp;
        l.end.v.z*=footDamp;
      }
      if (this.balance.active) this.balance.drive(this,dt,height);
    }
    for (const n of nodes) {
      n.prior.copy(n.p);
      n.contact=false;
      n.v.lerp(meanV,loss);
      n.v.y-=9.81*dt;
      n.p.addScaledVector(n.v,dt);
    }
    const projectAnchors=stiffness=>{
      for (const {node,target,rope,soft} of anchors) {
        if (!soft) continue;
        node.p.lerp(target,0.16*stiffness);
      }
      for (const {node,target,rope,soft} of anchors) {
        if (soft) continue;
        if (rope===0) {
          node.p.lerp(target,stiffness);
        } else {
          const d=node.p.distanceTo(target);
          if (d>rope && d>1e-9) {
            node.p.lerp(target,((d-rope)/d)*stiffness);
          }
        }
      }
    };
    projectAnchors(1);
    let hit=0,collision=false;
    for (let iter=0;iter<20;iter++) {
      for (const l of this.limbs) {
        if (this.limits?.enabled !== false) jointLimits(this,l);
        this.constrain(l);
      }
      distance(this.leftKnee,this.rightKnee,.152,Infinity);
      distance(this.leftAnkle,this.rightAnkle,.138,Infinity);
      distance(this.leftHand,this.rightHand,.12,Infinity);
      separate(this.leftElbow,this.leftHand,this.rightElbow,this.rightHand,.104);
      clearArms(this);
      separate(this.leftKnee,this.leftAnkle,this.rightKnee,this.rightAnkle,.128);
      separate(this.leftHip,this.leftKnee,this.rightKnee,this.rightAnkle,.136);
      separate(this.rightHip,this.rightKnee,this.leftKnee,this.leftAnkle,.136);
      for (const n of nodes) {
        if (n.p.y>=n.r || (held && this.pinnedNodes.has(n) && n.w<1/n.mass)) continue;
        n.contact=collision=true;
        hit=Math.max(hit,-n.v.y);
        n.p.y=n.r;
      }
      if (this.balance.active && canStand) this.balance.friction();
      this.fitTorso();
      projectAnchors(1);
    }
    for (let k=0;k<2;k++) {
      for (const l of this.limbs) this.constrain(l);
      projectAnchors(1);
    }
    this.fitTorso();
    for (const n of nodes) if (n.p.y<n.r) n.p.y=n.r;
    for (const n of nodes) {
      if (held && this.pinnedNodes?.has(n)) {
        const a=anchors.find(x=>x.node===n && x.rope===0);
        if (a && anchors.length===1 && n.x!==undefined) {
          const residual=this.temp.subVectors(a.target,n.p);
          for (const t of this.torso) t.p.add(residual);
        } else if (a && anchors.length===1) {
          n.p.copy(a.target);
        }
      }
    }
    if (hit>1 && this.age-this.impactAt>.19) {
      this.impactAt=this.age;
      this.impact=clamp(hit/4);
      if (!held) {
        const shock=clamp((hit-0.8)/3.2);
        exertion?.onImpact(shock);
        // Absorb free-fall landing momentum through knee flexion & hip compression (zero elastic bounce)
        if (shock>.08 && this.up.y>.35) {
          this.hips.v.y=Math.min(0,this.hips.v.y)*.22;
          for (const l of freeLegs) {
            l.mid.v.addScaledVector(this.front,2.1*shock);
          }
        }
      }
    }
    let contact=false,energy=0,mass=0;
    const resting=!held && this.hips.p.y<this.hips.r+.02 && this.chest.p.y<this.chest.r+.05;
    const slow=Math.exp(-(22+(resting ? 60*ramp(.45,.85,this.onFloor) : 0))*dt);
    const settle=resting ? Math.exp(-10*dt) : 1;
    for (const n of nodes) {
      n.v.subVectors(n.p,n.prior).multiplyScalar(1/dt);
      if (held) n.v.clampLength(0,anchors.length>=2 ? 3.4 : 4.5);
      else if (collision) n.v.clampLength(0,12);
      if (resting && n.x===undefined) n.v.multiplyScalar(settle);
      if (n.contact && n.p.y<=n.r+.0005) {
        contact=true;
        n.v.x*=slow; n.v.z*=slow;
        n.v.y=Math.max(0,n.v.y);
      }
      energy+=n.mass*n.v.lengthSq();
      mass+=n.mass;
    }
    const planted=this.balance.contact();
    if (this.balance.active && !planted) this.standing=false;
    this.onFloor=contact || planted ? this.onFloor+dt : 0;
    const quiet=contact && energy/mass<.065;
    this.still=!held && quiet ? this.still+dt : 0;
    this.planted=0;
    if (anchors.length>=2) this.dampMultiAnchorSpin(dt,anchors);
    else this.dampTorsoSpin(dt,held);
    this.restoreWristMomentum(momentum,dt);
    this.age+=dt;
  }

  // Strip elastic PBD stretch velocity when an anchor or drag is released so
  // the body settles/falls under gravity instead of rebounding like a slingshot.
  dampRelease() {
    for (const n of this.nodes) {
      n.v.multiplyScalar(0.18);
      if (n.v.y > 0.15) n.v.y = 0.15;
    }
  }

  // Project only the tiny remaining iterative error back onto the two bone
  // lengths. A constrained knee or elbow is never moved to correct its parent.
  pose(body,lift,dt) {
    const {part,target,released,multiAnchor,anchors}=lift;
    const {right,up,front,pin,age}=this;
    const raw=this.hips.p.clone();
    const shift=new Vector3();
    const selected=!multiAnchor && this.limbs.find(l=>l.mid===pin || l.end===pin);
    if (!released && selected) {
      const {base,mid,a,b}=selected;
      const d=pin.p.clone().sub(base.p);
      // Unequal links also have an inner reach boundary when folded.
      const span=d.length(), fit=mid===pin ? a : clamp(span,Math.abs(a-b)+.0001,a+b-.0001);
      if (span!==fit) shift.copy(d).addScaledVector(unit(d,up),-fit);
    }
    const root=raw.add(shift);
    const along=y=>weighted(up,y,root).toArray();
    const yaw=Math.atan2(-right.z,right.x);
    const roll=Math.atan2(up.dot(new Vector3(Math.cos(yaw),0,-Math.sin(yaw))),up.y);
    const lean=Math.atan2(up.dot(new Vector3(Math.sin(yaw),0,Math.cos(yaw))),up.y);
    const hit=age-this.impactAt;
    const shock=this.impact*(ramp(0,.045,hit)-ramp(.11,.46,hit));
    const blink=body.time-body.attention.nextBlink;
    if (blink>.18) body.attention.nextBlink=body.time+3.45;
    const surprise=multiAnchor ? 0 : ramp(0,.13,age)-ramp(.27,.76,age);
    const weight=released ? 1-ramp(0,.16,lift.drop) : 1;
    const p={hips:root.toArray(),spine:along(.16),chest:along(.39),neck:along(.52),head:along(.667),
      yaw,lean,roll,pelvisPitch:lean,headYaw:yaw,headPitch:lean,
      held:released ? null : part,guidance:'none',brace:0,support:0,seated:false,recline:0,
      invitation:null,stimulus:null,grasp:{side:part?.endsWith('Hand')?part:null,weight},
      expression:{surprise,oh:.5*surprise,pain:shock*.6},
      gaze:{phase:released?'settle':'contact',x:0,y:0,wide:surprise,touch:0,part:released?null:part,
        blink:Math.max(shock,ramp(0,.045,blink)-ramp(.065,.16,blink))},
      rigid:{part,target,weight,airborne:!this.onFloor,...(anchors?{anchors}:{})},ragdoll:lerp(this.entryWeight,1,ramp(0,.14,age))};
    const hardPinTargets=new Map();
    if (!released && multiAnchor && anchors?.length) {
      for (const a of anchors) {
        if (a.rope===0 && this[a.part]) hardPinTargets.set(this[a.part],new Vector3(...a.target));
      }
    }
    for (const l of this.limbs) {
      const {base,mid,end,a,b,side,leg}=l;
      const start=base.p.clone().add(shift);
      const first=mid.p.clone().add(shift);
      const last=end.p.clone().add(shift);
      const project=(origin,point,r,floor)=>{
        const dir=point.sub(origin).setLength(r);
        if (origin.y+dir.y<floor) {
          const y=clamp(floor-origin.y,-r,r);
          dir.y=0;
          unit(dir,front);
          dir.setLength(Math.sqrt(Math.max(0,r*r-y*y)));
          dir.y=y;
        }
        point.add(origin);
      };
      const endPin=!released ? (multiAnchor ? hardPinTargets.get(end) : (end===pin ? pin.p : null)) : null;
      const midPin=!released ? (multiAnchor ? hardPinTargets.get(mid) : (mid===pin ? pin.p : null)) : null;
      const axis=endPin && !midPin ? endPin.clone().sub(start) : null;
      const span=axis ? axis.length() : 0;
      if (endPin && !midPin && span>=Math.abs(a-b)+.0001 && span<=a+b-.0001) {
        last.copy(endPin);
        axis.normalize();
        const along=(a*a-b*b+span*span)/(2*span);
        const pole=first.clone().sub(start).projectOnPlane(axis);
        if (pole.lengthSq()<1e-10) pole.copy(Math.abs(front.dot(axis))<.8 ? front : right).projectOnPlane(axis);
        const carried=!leg && this.balance.active && hardPinTargets.has(this.leftHand) &&
          hardPinTargets.has(this.rightHand) && carryElbow(body.pose,l,axis,pole,dt);
        first.copy(start).addScaledVector(axis,along).addScaledVector(pole.normalize(),Math.sqrt(Math.max(0,a*a-along*along)));
        if (carried) l.carried=first.clone();
      } else if (midPin && midPin.distanceTo(start)<=a+.001) {
        const dir=midPin.clone().sub(start);
        if (dir.length()>1e-9) first.copy(start).addScaledVector(dir.normalize(),Math.min(dir.length(),a));
        project(first,last,b,end.r);
      } else {
        project(start,first,a,mid.r);
        project(first,last,b,end.r);
      }
      p[base.name]=start.toArray();
      p[mid.name]=first.toArray();
      p[end.name]=last.toArray();
      if (leg) {
        const shin=unit(last.clone().sub(first),up);
        const foot=unit(front.clone().projectOnPlane(shin),right);
        // A hard two-foot landing folds both shins over the toes. Turn
        // out before contact. A side landing already has room to roll.
        const brace=ramp(2.4,4.6,-this.meanV.y)*ramp(.65,.24,last.y)*
          ramp(-.50,-.85,shin.y)*ramp(.26,.64,up.y)*ramp(.20,.05,Math.abs(right.y));
        if (brace) foot.applyAxisAngle(shin,-sign(side)*.74*brace);
        const sq=lift.exertion?.squeeze ?? 0;
        if (sq>.04 && !brace) foot.applyAxisAngle(shin,sign(side)*.36*sq);
        const gr=lift.exertion?.groundReach ?? 0;
        const wanted=foot.clone().multiplyScalar(lerp(.15,.07,gr)).addScaledVector(shin,lerp(.045,.14,gr));
        placeToe(p,side,body.pose,wanted.toArray(),14*dt);
        body.stride.feet[side]={position:p[end.name],pitch:0,yaw:Math.atan2(foot.x,foot.z)};
      }
    }
    p.reflex=this.reflex.state;
    p.freeHand=this.reflex.freeHand;
    this.attention.update(body,p,dt);
    lift.exertion?.applyPose(p,this,dt);
    body.previousPose=body.pose;
    body.pose=p;
    body.position=flat(p.hips);
    body.velocity=mean(this.nodes,'v',this.meanV).toArray();
    body.yaw=yaw;
    lift.airborne=!this.onFloor;
  }

  advance(body,lift,dt) {
    let goal;
    if (lift.released) {
      this.pin.w=1/this.pin.mass;
      lift.drop+=dt;
    } else {
      goal=vec(lift.target);
      this.pin.w=0;
    }
    const before=this.pin.p.clone();
    const pad=this.palmState?.live.length?this.palmState:null;
    for (let i=1;i<=2;i++){
      const f=pad?.fraction(body.remainder+(2-i)*dt/2);
      this.step(dt/2,goal && before.clone().lerp(goal,i/2),pad,f);
    }
    this.pose(body,lift,dt);
    return lift.released && this.still>.2;
  }
}
