import {Vector3} from 'three';
import {clamp, ease, flat, lerp, sub} from './math.mjs';
import {placeToe} from './ankle-limits.mjs';
import {sides,sign} from './stride.mjs';
import {SuspensionReflex,jointLimits} from './suspended-motors.mjs';
import {SuspendedAttention} from './suspended-attention.mjs';
import {LiftSupport} from './lift-support.mjs';
import {minSpan,standardRig} from './rig.mjs';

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
  if ((d>=lo && d<=hi) || d<1e-9) return;
  const corr=(1-(d<lo ? lo : hi)/d)/(a.w+b.w);
  const f=corr*a.w, g=corr*b.w;
  a.p.x+=x*f; a.p.y+=y*f; a.p.z+=z*f;
  b.p.x-=x*g; b.p.y-=y*g; b.p.z-=z*g;
}

const ramp=(a,b,t)=>ease((t-a)/(b-a));
const unit=(v,fallback)=>v.lengthSq()<1e-10 ? v.copy(fallback) : v.normalize();
const weighted=(dir,t,origin)=>origin.clone().addScaledVector(dir,t);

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
function separate(a,b,c,d,radius) {
  const u=b.p.clone().sub(a.p), v=d.p.clone().sub(c.p), gap=a.p.clone().sub(c.p);
  const aa=u.lengthSq(), bb=v.lengthSq(), ab=u.dot(v);
  if (aa<1e-10 || bb<1e-10) return;
  const x=u.dot(gap), y=v.dot(gap), det=aa*bb-ab*ab;
  let s=det>1e-10 ? clamp((ab*y-bb*x)/det) : 0;
  const t=clamp((ab*s+y)/bb);
  s=clamp((ab*t-x)/aa);
  gap.addScaledVector(u,s).addScaledVector(v,-t);
  const distance=gap.length();
  if (distance>=radius || distance<1e-8) return;
  const mass=a.w*(1-s)**2+b.w*s*s+c.w*(1-t)**2+d.w*t*t;
  gap.multiplyScalar(Math.min(.0006,(radius-distance)*.42)/(distance*mass));
  a.p.addScaledVector(gap,a.w*(1-s));
  b.p.addScaledVector(gap,b.w*s);
  c.p.addScaledVector(gap,-c.w*(1-t));
  d.p.addScaledVector(gap,-d.w*t);
}

// Torso particles form a rigid cluster. The two legs and arms keep their
// own momenta. Gravity acts on every particle, including the head, so a foot
// constraint generates torque without prescribing a flip or an angle.
export class SuspendedBody {
  constructor(body,part) {
    this.part=part;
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
      const v=p.clone().sub(vec(before)).multiplyScalar(120).clampLength(0,5.4);
      const n={p,v,prior:p.clone(),mass,r,w:name===part ? 0 : 1/mass,x,y,name};
      this.nodes.push(n);
      if (x!==undefined) this.torso.push(n);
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
    // Local principal axes of the symmetric cluster. A small rotation about
    // either axis is a mass-weighted least-squares fit to displaced points.
    const mass=this.torso.reduce((s,n)=>s+n.mass,0);
    this.cy=this.torso.reduce((s,n)=>s+n.y*n.mass,0)/mass;
    this.ix=this.iy=0;
    for (const n of this.torso) {
      n.y-=this.cy;
      this.ix+=n.y*n.y*n.mass;
      this.iy+=n.x*n.x*n.mass;
    }
    this.dx=new Vector3();
    this.dy=new Vector3();
    this.axis=new Vector3();
    this.temp=new Vector3();
    this.reflex=new SuspensionReflex(this);
    this.support=new LiftSupport(this);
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
    distance(base,mid,a);
    distance(mid,end,b);
  }

  step(dt,goal) {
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
    this.support.prepare(this,!!goal,dt);
    this.reflex.step(this,dt,!!goal);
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
        jointLimits(this,l);
        this.constrain(l);
      }
      distance(this.leftKnee,this.rightKnee,.152,Infinity);
      distance(this.leftAnkle,this.rightAnkle,.138,Infinity);
      distance(this.leftHand,this.rightHand,.12,Infinity);
      separate(this.leftElbow,this.leftHand,this.rightElbow,this.rightHand,.104);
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
    this.age+=dt;
  }

  // Project only the tiny remaining iterative error back onto the two bone
  // lengths. A constrained knee or elbow is never moved to correct its parent.
  pose(body,lift,dt) {
    const {part,target,released}=lift;
    const {right,up,front,pin,age}=this;
    const raw=this.hips.p.clone();
    const shift=new Vector3();
    const selected=this.limbs.find(l=>l.mid===pin || l.end===pin);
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
    const surprise=ramp(0,.13,age)-ramp(.27,.76,age);
    const weight=released ? 1-ramp(0,.16,lift.drop) : 1;
    const p={hips:root.toArray(),spine:along(.16),chest:along(.39),neck:along(.52),head:along(.667),
      yaw,lean,roll,pelvisPitch:lean,headYaw:yaw,headPitch:lean,
      held:released ? null : part,guidance:'none',brace:0,support:0,seated:false,recline:0,
      invitation:null,stimulus:null,grasp:{side:part.endsWith('Hand')?part:null,weight},
      expression:{surprise,oh:.5*surprise,pain:shock*.6},
      gaze:{phase:released?'settle':'contact',x:0,y:0,wide:surprise,touch:0,part:released?null:part,
        blink:Math.max(shock,ramp(0,.045,blink)-ramp(.065,.16,blink))},
      rigid:{part,target,weight,airborne:!this.onFloor},ragdoll:lerp(this.entryWeight,1,ramp(0,.14,age))};
    for (const l of this.limbs) {
      const {base,mid,end,a,b,side,leg}=l;
      const start=base.p.clone().add(shift);
      const first=mid.p.clone().add(shift);
      const last=end.p.clone().add(shift);
      if (!released && mid===pin) first.copy(pin.p);
      if (!released && end===pin) {
        last.copy(pin.p);
        const axis=last.clone().sub(start), span=axis.length();
        axis.normalize();
        const along=(a*a-b*b+span*span)/(2*span);
        const pole=first.clone().sub(start).projectOnPlane(axis);
        if (pole.lengthSq()<1e-10) pole.copy(Math.abs(front.dot(axis))<.8 ? front : right).projectOnPlane(axis);
        first.copy(start).addScaledVector(axis,along).addScaledVector(pole.normalize(),Math.sqrt(Math.max(0,a*a-along*along)));
      } else {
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
        if (released || mid!==pin) project(start,first,a,mid.r);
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
        const wanted=foot.clone().multiplyScalar(.15).addScaledVector(shin,.045);
        placeToe(p,side,body.pose,wanted.toArray(),14*dt);
        body.stride.feet[side]={position:p[end.name],pitch:0,yaw:Math.atan2(foot.x,foot.z)};
      }
    }
    p.reflex=this.reflex.state;
    p.freeHand=this.reflex.freeHand;
    this.attention.update(body,p,dt);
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
    for (let i=1;i<=2;i++)
      this.step(dt/2,goal && before.clone().lerp(goal,i/2));
    this.pose(body,lift,dt);
    return lift.released && this.still>.2;
  }
}
