// SPDX-License-Identifier: AGPL-3.0-only
// A free hand can push a material point but cannot pull it. Positions in m,
// reaction forces in N. The contact sampler owns neither pins nor grip state.
import {Vector3 as V} from 'three';
import {clamp} from '../model/math.mjs';
import {sides} from './stride.mjs';

const vec=p=>new V(...p);
const gravity=9.81;
const stiffness=19000;
const staticFriction=.86, slidingFriction=.61;
const halfPalm=.068;
const seatTime=.048;
const seatTravel=.012;
// A stance is already loaded. Allow 40 ms of continuous divergence,
// shorter than seating a fresh hand. Ignore a rapid hand reposition.
const driftTime=.040;
const palmLoad=.84;

// Torso and limb surfaces share a single map. Barycentric weights are fixed
// on entry: rolling from finger to finger cannot tow an elbow along a bone.
export function endpoints(site){
  const side=sides.find(s=>site.startsWith(s));
  if(!side)return site==='head'||site==='neck'?['chest','head']:
    site==='shoulders'?['leftShoulder','rightShoulder']:['hips','chest'];
  const bones=site.endsWith('UpperArm')?['Shoulder','Elbow']:site.endsWith('Thigh')?['Hip','Knee']:
    /Calf$|Foot$/.test(site)?['Knee','Ankle']:['Elbow','Hand'];
  return bones.map(k=>side+k);
}

// Prefer a continuous patch that actually lies above the hand. In a crease
// the two flanks have opposing normals. The deepest link by itself often
// points sideways, so use the supporting plane of the broad hand there.
function patch(palm,surfaces){
  if(!palm||surfaces.some(c=>c.impact))return;
  const point=vec(palm.point),back=vec(palm.back);
  const hits=surfaces.filter(c=>!c.swept&&c.depth>=.001&&vec(c.point).distanceToSquared(point)<.19**2);
  if(!hits.length)return;
  hits.sort((a,b)=>b.depth-a.depth||a.link-b.link);
  const peak=hits[0].depth;
  const solid=hits.filter(c=>c.depth>=peak*.25&&c.face!=='tip');
  const lower=solid.filter(c=>c.normal[1]<-.46);
  const opposing=solid.length>=4&&solid.some(a=>solid.some(b=>vec(a.normal).dot(vec(b.normal))<-.54));
  const scoop=Math.abs(back.y)>.49&&opposing&&solid.some(c=>c.normal[1]<.08);
  const candidates=lower.length&&!scoop?lower:solid;
  const center=candidates.find(c=>c.link<4)??candidates[0];
  if(!center)return;
  const n=new V();
  if(scoop)n.copy(back).multiplyScalar(back.y>0?1:-1);
  else {
    for(const c of candidates)n.addScaledVector(vec(c.normal),-c.depth);
    if(n.length()<.15*peak)return;
    n.normalize();
  }
  // A fingertip cannot multiply the force budget by reporting more joints.
  const breadth=clamp(solid.length/4)*(solid.some(c=>c.link<4)?1:.5);
  return {point,back,n,site:center.site,contact:vec(center.point),peak,breadth,hits,solid,opposing,
    direct:scoop||lower.length>=2&&n.y>.48};
}

// The shell is measured along the support normal. Allow the same
// 12 mm tolerance used on entry and require the whole pressure
// patch to have crossed the material point before invalidating it.
function beyondShell(nodes,n,solid,edge=0){
  let top=.012+edge;
  for(const [node,w] of nodes)top+=w*(node.p.dot(n)+node.r);
  return solid.every(c=>vec(c.point).dot(n)>top);
}

class Pad {
  constructor(side,s){
    this.side=side;
    this.start=this.end=this.low=s.point;
    this.age=0;
    this.active=false;
    this.slip=0;
  }
  sample(s,dt,pair,catching){
    const delta=s.point.clone().sub(this.end);
    if(delta.length()>.008+2.8*dt||this.active&&this.back.dot(s.back)<.54)return false;
    this.back=s.back;
    this.start=this.end;
    this.end=s.point;
    this.age+=dt;
    if(!this.active){
      if(s.point.y<this.low.y)this.low=s.point;
      if(s.direct||pair)this.ready=s;
      if(!this.ready||s.breadth<.45||s.peak<.005)return false;
      if(!s.direct&&!pair&&(!this.ready.direct||this.ready.point.distanceTo(s.point)>.025))return false;
      // With the body already resting on another hand the load can settle
      // onto this one. Do not require a second upward stroke in midair.
      const resting=catching&&s.direct&&s.breadth>=.75;
      if(this.age<seatTime||(!resting&&s.point.y-this.low.y<.014))return true;
      this.active=true;
      this.n=this.ready.n;
      this.site=this.ready.site;
      this.origin=s.point;
      this.contact=s.contact;
      // Retain the initially touched *segments*, not whichever link becomes
      // deepest after the body moves out of the palm's way.
      this.neighbors=new Set(s.hits.flatMap(c=>endpoints(c.site)));
      this.pinch=!this.ready.direct;
      this.ready=null;
    }
    const near=this.contact.clone().add(this.end).sub(this.origin);
    if(!s.hits.some(c=>vec(c.point).distanceToSquared(near)<.115**2&&
        endpoints(c.site).some(k=>this.neighbors.has(k))))return false;
    // The hand can roll under a limb without losing the same material
    // patch. A new contact on its far side cannot keep the old normal.
    // Opposed normals in a fold describe several surfaces, not a single
    // plane. Don't steer the hand towards whichever flank is deepest.
    if(s.solid.every(c=>vec(c.normal).dot(this.n)>.32))return false;
    // The sole can roll onto the shin. A side brush alone cannot
    // inherit its lift. Opposed contacts can cradle a moving leg,
    // until the material passes through them faster than a wobble.
    if(this.below&&!this.pinch&&!s.hits.some(c=>c.site===this.site)&&
        s.solid.every(c=>vec(c.normal).dot(this.n)>=-.32)){
      if(!s.opposing)return false;
      let speed=0,height=0;
      for(const [node,w] of this.nodes){
        speed+=node.v.dot(this.n)*w;
        height+=node.p.dot(this.n)*w;
      }
      if(delta.dot(this.n)>(speed+.32)*dt&&
          s.solid.every(c=>vec(c.point).dot(this.n)>height-.012))return false;
    }
    // A high support can rotate through the thigh while the hand
    // continues reporting the original, upward-facing surface.
    if(this.leg&&!this.below&&!this.pinch){
      // Project the finite palm onto the support normal. A rolling
      // thigh can still rest on the edge of a level hand.
      const edge=halfPalm*Math.sqrt(Math.max(0,1-this.n.dot(this.back)**2));
      if(beyondShell(this.nodes,this.n,s.solid,edge))return false;
    }
    const plane=s.solid.length>=3&&s.solid.every(c=>c.site===this.site&&vec(c.normal).dot(s.n)<-.85);
    if(plane){
      // On a single, resolved surface the normal can rotate continuously
      // from a pair of side contacts to a platform (and back). Side
      // pressure must disappear as the hands roll under the load.
      if(this.n.dot(s.n)<.5||s.n.y<-.05||(s.n.y<.20&&!pair))return false;
      this.n.lerp(s.n,-Math.expm1(-dt*32)).normalize();
      this.pinch=pair&&!s.direct;
    }else if(!s.opposing&&s.direct&&!this.pinch&&this.n.dot(s.n)>.55){
      this.n.lerp(s.n,-Math.expm1(-dt*12)).normalize();
    }
    this.depth=s.peak;
    const before=this.capacity;
    this.capacity=clamp(s.peak/.024)*s.breadth;
    // A returning palm can close the remaining gap during its ordinary
    // seating interval. This only delays release. Never add predicted load.
    this.returning=before==null||!dt?0:Math.max(0,(this.capacity-before)/dt);
    this.pressure=pair?Math.min(.032,s.peak*.84)*clamp(1-s.n.y/.56):0;
    return !this.pinch||pair;
  }
  bind(doll){
    const [a,b]=endpoints(this.site).map(name=>doll[name]);
    const axis=b.p.clone().sub(a.p);
    const local=this.contact.clone().sub(a.p);
    // At a terminal joint a returning palm cannot reuse the old
    // material point by projecting back onto the adjacent segment.
    const tip=this.seat?.nodes.length===2&&this.seat.nodes[1][1]===1;
    const t=tip?1:clamp(local.dot(axis)/Math.max(1e-8,axis.lengthSq()));
    // A new upward support must still be on the near side of a limb.
    // Even a recently valid seat can be beyond the opposite shell
    // after the body drops. Reject this sample, not the tracked hand.
    if(!this.pinch&&this.n.y>.42&&b.x===undefined&&
       local.addScaledVector(axis,-t).dot(this.n)>(tip?b.r:a.r*(1-t)+b.r*t+.012)){
      this.active=false;
      this.separated=true;
      return;
    }
    this.nodes=[[a,1-t],[b,t]];
    this.transfer=(a.x!==undefined?1-t:0)+(b.x!==undefined?t:0);
    if(a.x!==undefined&&b.x!==undefined){
      // Represent an off-centre torso contact on the rigid cluster. Matching
      // its first moment lets one hand tilt the body and a pair cancel torque.
      const r=this.contact.clone().sub(doll.hips.p);
      const x=clamp(r.dot(doll.right),-.19,.19),y=clamp(r.dot(doll.up),0,.667)-doll.cy;
      const mass=doll.torso.reduce((sum,node)=>sum+node.mass,0);
      this.nodes=doll.torso.map(node=>[node,node.mass*(1/mass+x*node.x/doll.iy+y*node.y/doll.ix)]);
    }
    const seat=this.seat;
    if(seat){
      this.nodes=seat.nodes;
      this.transfer=seat.transfer;
    }
    this.rest=this.origin.clone().negate();
    for(const [node,w] of this.nodes)this.rest.addScaledVector(node.p,w);
    // Recover compression only at the same material patch. Rebinding at
    // zero displacement on every hand change loses a spring length per
    // cycle. Never restore tangential strain, old velocity or a pulling force.
    if(seat){
      const dx=seat.rest.clone().sub(this.rest);
      const overlap=dx.dot(this.n);
      if(overlap>0&&overlap<.09)this.rest.addScaledVector(this.n,overlap);
    }
    this.seat=null;
    const effective=1/this.nodes.reduce((sum,[node,w])=>sum+w*w/node.mass,0);
    this.damping=1.65*Math.sqrt(stiffness*effective);
    // A shoulder or hip is part of a rigid cluster. Damping it as an
    // isolated particle makes a returning pair of hands bounce. Project
    // the normal impulse through translation and all three rotation axes.
    this.normalDamping=this.damping;
    if(this.nodes.length===2&&a.x!==undefined&&b.x===undefined){
      const r=doll.right.clone().multiplyScalar(a.x).addScaledVector(doll.up,a.y);
      const torque=r.cross(this.n);
      const inverse=1/doll.torso.reduce((sum,node)=>sum+node.mass,0)+
        torque.dot(doll.right)**2/doll.ix+torque.dot(doll.up)**2/doll.iy+
        torque.dot(doll.front)**2/(doll.ix+doll.iy);
      const w=this.transfer;
      this.normalDamping=1.65*Math.sqrt(stiffness/(w*w*inverse+(1-w)**2/b.mass));
    }
    this.cursor=this.start;
    if(!this.pinch&&this.n.y>.42){
      this.below=doll.limbs.find(l=>l.leg&&b===l.end);
      this.leg=this.below??doll.limbs.find(l=>l.leg&&b===l.mid);
      // A returning hand can reuse the original material weights. Use
      // that same station for the moment arm and the bracing motor.
      if(this.below)this.shin=this.nodes[1][1];
      this.limb=doll.limbs.find(l=>this.neighbors.has(l.mid.name)&&
        this.contact.distanceTo(l.base.p)<l.a*.57);
      if(this.limb)this.span=this.contact.distanceTo(this.limb.base.p);
    }
  }
  // Unilateral Kelvin-Voigt contact and an elastic tangential displacement.
  // Slide at the kinetic limit and discard the excess elastic displacement.
  // Reversing a slide must not unwind an invisible spring.
  drive(doll,dt,fraction,weight,singleCenter){
    if(!this.nodes)this.bind(doll);
    if(this.separated)return 0;
    const {nodes,n,damping,rest}=this;
    const p=this.start.clone().lerp(this.end,fraction);
    const dv=p.clone().sub(this.cursor).multiplyScalar(1/dt).clampLength(0,2.8);
    this.cursor=p;
    const dx=p.clone().add(rest);
    for(const [node,w] of nodes){
      dx.addScaledVector(node.p,-w);
      dv.addScaledVector(node.v,-w);
    }
    const gap=dx.dot(n),speed=dv.dot(n);
    const compression=this.pressure+gap;
    let limit=weight*(this.pinch?1.2:palmLoad)*this.capacity;
    let overlap=.098;
    // On a single supporting shin, rolling can carry the material
    // point off the palm while the contact normal still points up.
    // Measure lateral excursion from the current material point.
    if(singleCenter&&!this.pinch&&this.below){
      const lateral=this.contact.clone().sub(this.origin).sub(rest).add(dx);
      if(lateral.projectOnPlane(n).lengthSq()>halfPalm*halfPalm){
        this.separated=true;
        return 0;
      }
    }
    // Once airborne the hip can roll over one loaded palm. Limit
    // penetration there, keeping the normal shell as a foot lands.
    if(singleCenter&&!this.pinch&&this.leg&&this.transfer>.5&&
       !doll.limbs.some(l=>l.leg&&l.end.p.y<=l.end.r+halfPalm))overlap=halfPalm;
    if(singleCenter&&!this.pinch&&(this.nodes.length>2||this.tipping)){
      // One open palm under a rigid cluster cannot follow it through a
      // roll. At the height of the mass centre the pressure patch plus
      // its friction cone give an estimate of the available lateral reach.
      const arm=singleCenter.clone().sub(p).sub(rest).add(dx);
      const height=arm.dot(n);
      // A tipping load without a counterforce cannot spend the full
      // friction cone again as a static righting moment.
      const reach=halfPalm+(this.tipping?0:Math.abs(height)*staticFriction);
      limit*=clamp(reach/Math.max(.001,arm.addScaledVector(n,-height).length()));
      // Once even the saturated spring would be through the measured
      // shell, let the load fall instead of levering it round the hand.
      overlap=Math.min(overlap,this.depth+limit/stiffness);
    }
    // Keep small tracking tremors on the original local damping curve.
    // Bring the cluster reaction in for appreciable relative motion.
    const damper=damping+(this.normalDamping-damping)*clamp(Math.abs(speed)/.16);
    const normal=compression>0?Math.min(limit,Math.max(0,stiffness*compression+damper*speed)):0;
    const drift=dx.addScaledVector(n,-gap),v=dv.addScaledVector(n,-speed);
    const force=drift.clone().multiplyScalar(stiffness*.74).addScaledVector(v,damping*.72);
    const sliding=force.length()>normal*staticFriction;
    if(sliding){
      force.clampLength(0,normal*slidingFriction);
      const lose=drift.clone().addScaledVector(force,-1/(stiffness*.74));
      rest.sub(lose);
      this.slip+=lose.length();
    }
    const friction=force.length();
    force.addScaledVector(n,normal);
    this.force=force;
    this.report={site:this.site,normal,friction,vertical:force.y,sliding,slip:this.slip};
    this.moment=halfPalm*(this.below?1:this.transfer)*normal*(sliding?.25:1);
    // The collision shell may still overlap a broad hand while its
    // material point is temporarily unloaded. Preserve the point only,
    // never a normal force or stored tangential strain across that gap.
    const gapOpen=compression<-.012||(this.unloaded>0&&compression<=0);
    this.unloaded=gapOpen?(this.unloaded??0)+dt:0;
    // A tipping platform consumes some of the measured overlap across
    // the width of a loaded shin. Never retain a force over the gap.
    const room=this.room&&this.below?
      this.room*clamp(1-halfPalm*Math.sqrt(Math.max(0,1-doll.up.y**2))/this.depth):this.room;
    this.separated=this.unloaded>.30||compression<-.012-room||compression>overlap||this.slip>.16;
    return force.y;
  }
}

function angularVelocity(doll,spin){
  const {right,up,front,ix,iy}=doll;
  return right.clone().multiplyScalar(spin.dot(right)/ix)
    .addScaledVector(front,spin.dot(front)/(ix+iy)).addScaledVector(up,spin.dot(up)/iy);
}

// A fixed knee disables the ordinary pair of endpoint motors. A palm
// on either side of this joint can still couple the trunk to the free
// shin. The moment arm is the distance from the knee to the load.
// Transfer equal and opposite angular impulses, using only the residual
// demand. Never drive past zero relative speed or move the fixed node.
function brakePivot(doll,dt,pad,spin,demand,torque){
  const {mid,end}=pad.leg;
  const r=end.p.clone().sub(mid.p),r2=r.lengthSq();
  if(r2<1e-8)return;
  const axis=demand.sub(torque).projectOnPlane(r.clone().normalize());
  const requested=axis.length();
  if(requested<1e-9)return;
  axis.divideScalar(requested);
  const trunk=angularVelocity(doll,spin.addScaledVector(torque,dt));
  const shin=r.clone().cross(end.v.clone().sub(mid.v)).multiplyScalar(1/r2);
  const closing=shin.sub(trunk).dot(axis);
  if(closing<=0)return;
  const inverse=axis.dot(angularVelocity(doll,axis))+end.w/r2;
  // Leave a margin for the tangential load already on a moving palm.
  const friction=pad.report.sliding?slidingFriction:.75*staticFriction;
  const arm=pad.below?pad.shin*Math.sqrt(r2):pad.transfer*pad.leg.a;
  const cap=friction*pad.report.normal*arm;
  const transfer=axis.multiplyScalar(Math.min(requested,cap,closing/(dt*inverse)));
  end.v.addScaledVector(r.cross(transfer),dt*end.w/r2);
  torque.add(transfer);
}

// Rolling resistance of a finite patch. Angular impulses sum to zero linear
// impulse. Bound the centre-of-pressure excursion by the hand's half-width.
// A distal limb bends freely, only its proximal share acts on the trunk.
function resistRoll(doll,dt,up,limit,lever,offset,pivot){
  if(limit<=0)return;
  const spin=new V(),r=new V(),cross=new V();
  for(const n of doll.torso){
    r.copy(doll.right).multiplyScalar(n.x).addScaledVector(doll.up,n.y);
    spin.addScaledVector(cross.crossVectors(r,n.v),n.mass);
  }
  const demand=new V().crossVectors(doll.up,up).multiplyScalar(215+lever)
    .addScaledVector((pivot?spin.clone():spin).projectOnPlane(doll.up),-15-lever*.045);
  if(offset)demand.add(offset.projectOnPlane(doll.up));
  const torque=(pivot?demand.clone():demand).clampLength(0,limit);
  if(pivot)brakePivot(doll,dt,pivot,spin,demand,torque);
  const angular=doll.right.clone().multiplyScalar(torque.dot(doll.right)/doll.ix)
    .addScaledVector(doll.front,torque.dot(doll.front)/(doll.ix+doll.iy));
  if(pivot)angular.addScaledVector(doll.up,torque.dot(doll.up)/doll.iy);
  for(const n of doll.torso){
    r.copy(doll.right).multiplyScalar(n.x).addScaledVector(doll.up,n.y);
    n.v.addScaledVector(cross.crossVectors(angular,r),dt);
  }
}

// Ground reaction is available only through a planted leg. A resting foot
// shares the residual load, never the mass already carried by the hands.
function stand(doll,dt,height,load,weight){
  const legs=doll.limbs.filter(l=>l.leg&&l.end.p.y<=l.end.r+.012);
  if(!legs.length||doll.up.y<.65)return;
  const {hips,chest,torso}=doll;
  const mass=torso.reduce((a,b)=>a+b.mass,0);
  const push=Math.max(0,Math.min(1.65,1-load+(height-hips.p.y)*12-hips.v.y*1.7));
  for(const n of torso)n.v.y+=dt*weight*push/mass;
  for(const k of ['x','z']){
    const error=chest.p[k]-hips.p[k];
    const correction=dt*(error*128+(chest.v[k]-hips.v[k])*13);
    chest.v[k]-=correction;
    hips.v[k]+=correction;
    for(const l of legs)l.end.v[k]*=Math.exp(-32*dt);
  }
}

// Test whether the two measured pads still have room to share the load.
// Even moving the centre of pressure to the far edge of the other palm,
// a pad must carry at least (offset - radius) / span of a vertical load.
// This is an estimate used only for unloading.
function losingBalance(pads,center){
  if(pads.length===1){
    // Hanging below a single high support has a restoring gravity moment.
    // Keep its original catch window while the other hand comes back.
    const [pad]=pads;
    return pad.alone>seatTime&&(pad.cursor??pad.end).y<center.y;
  }
  return pads.some((p,i)=>{
    const other=pads[1-i];
    const a=other.cursor??other.end,b=p.cursor??p.end;
    const reach=Math.hypot(a.x-center.x,a.z-center.z)-halfPalm;
    const span=Math.hypot(a.x-b.x,a.z-b.z);
    const capacity=Math.min(1,p.capacity+p.returning*seatTime);
    const up=p.n.y+staticFriction*Math.sqrt(Math.max(0,1-p.n.y*p.n.y));
    return capacity*palmLoad*up<Math.max(1-palmLoad,reach/Math.max(.001,span));
  });
}

// The endpoints of a loaded stance are material points on the two legs.
// They need not coincide with the hands after a slide. A brief excursion
// is reversible, particularly while the player is still moving the base.
function driftingOut(doll,center,a,b,interval){
  const step=2*seatTravel*interval/seatTime;
  if(a.end.distanceTo(a.start)>step||b.end.distanceTo(b.start)>step)return false;
  const material=(p,key)=>{
    const point=new V();
    for(const [node,w] of p.nodes)point.addScaledVector(node[key],w);
    return point;
  };
  const origin=material(a,'p'),span=material(b,'p').sub(origin).setY(0);
  const outside=center.clone().sub(origin).setY(0);
  const t=clamp(outside.dot(span)/Math.max(1e-8,span.lengthSq()));
  outside.addScaledVector(span,-t);
  if(outside.lengthSq()<=halfPalm*halfPalm)return false;
  // The closest point on the loaded segment can catch the body even
  // while it travels away in world space. Its velocity along the outward
  // normal is the same weighted average, including at either endpoint.
  let motion=0,mass=0;
  for(const n of doll.nodes){
    motion+=n.mass*n.v.dot(outside);
    mass+=n.mass;
  }
  if(motion<=0)return false;
  const edge=material(a,'v').lerp(material(b,'v'),t);
  if(motion>mass*edge.dot(outside))return true;
  // A translating base may catch the hips while the trunk is still
  // rotating out. Require outward momentum above and sustained separation
  // between chest and hips along the same normal (50 mm/s dead band).
  const roll=doll.chest.v.clone().sub(doll.hips.v);
  return roll.dot(outside)>.05*outside.length();
}

// Rolling the palms in opposite directions is not the same as carrying
// them together along the stance. Once either material patch slips, the
// hands cannot keep steering the legs as a common platform.
function lateralCarry(a,b){
  const traction=clamp(2-Math.max(a.slip,b.slip)/seatTravel);
  if(!traction)return 0;
  const travel=a.end.clone().sub(a.origin).add(b.end).sub(b.origin).multiplyScalar(.5);
  const span=a.end.clone().sub(b.end).setY(0).normalize();
  return traction*clamp(Math.abs(travel.dot(span))/seatTravel-1);
}

export class ContactSupport {
  pads={};
  spent=new Set();
  live=[];
  seats={};
  plantedTime=0;
  outsideTime=0;
  time=0;
  prepare(palms,surfaces,dt,receiving=false){
    this.balanceTarget=this.appliedBalance=undefined;
    this.time+=dt;
    const [a,b]=sides.map(side=>patch(palms?.[side],surfaces?.[side]));
    const across=a&&b?b.point.clone().sub(a.point):null;
    const pair=across&&across.length()>.075&&a.n.dot(b.n)<-.65&&
      a.n.dot(across)>.04&&b.n.dot(across)<-.04&&Math.abs(a.n.y)<.56&&Math.abs(b.n.y)<.56;
    // Read the previous solve before either pad mutates. Never admit a
    // returning hand without a new broad contact.
    const bearing=this.live.filter(p=>!p.separated&&p.report?.vertical>5&&(p.side==='left'?a:b));
    this.live=[];
    for(const [i,side] of sides.entries()){
      const s=i?b:a;
      if(!receiving||this.seats[side]?.until<this.time)delete this.seats[side];
      if(!palms?.[side])this.spent.delete(side);
      if(this.spent.has(side))continue;
      const pad=this.pads[side]??(s&&new Pad(side,s));
      if(!s||pad.separated||!pad.sample(s,dt,pair,receiving||bearing.some(p=>p!==pad))){
        if(pad?.active&&s)this.spent.add(side);
        if(!s&&receiving&&pad?.nodes&&!pad.separated&&!pad.pinch){
          const {site,end,n,nodes,rest,transfer}=pad;
          const contact=pad.contact.clone().add(end).sub(pad.origin);
          this.seats[side]={site,end,contact,n,nodes,rest,transfer,below:!!pad.below,until:this.time+.45};
        }
        delete this.pads[side];
        continue;
      }
      // A real measured overlap on the original segment bounds the gap.
      // Do not extend this to sweeps, fingertips, or a disappearing source.
      pad.room=0;
      if(receiving&&s.direct&&s.breadth>=.75&&!pad.pinch&&bearing.some(p=>p!==pad)){
        // Taper the allowance toward the joints. At an ankle the
        // measured patch still spans part of the shin, even when the
        // nominal closest point lies exactly on the joint.
        const width=pad.below?halfPalm/pad.below.b:0;
        const t=pad.shin==null?null:(Math.max(0,pad.shin-width)+Math.min(1,pad.shin+width))*.5;
        const soft=t==null?1:4*t*(1-t);
        for(const c of s.solid)if(c.site===pad.site)pad.room=Math.min(.04,Math.max(pad.room,soft*c.depth));
      }
      this.pads[side]=pad;
      if(pad.active){
        if(!pad.nodes){
          let seat=this.seats[side];
          // An interior shin contact can land on a different part
          // of the same bone. Use the fresh patch and no old moment
          // arm there. Terminal contacts still need the tip check.
          if(seat?.below&&seat.nodes[1][1]<1&&beyondShell(seat.nodes,pad.n,s.solid))seat=null;
          if(seat&&!pad.pinch&&seat.n.dot(pad.n)>.85&&seat.end.distanceTo(pad.origin)<.065&&
             s.hits.some(c=>c.site===seat.site&&vec(c.point).distanceTo(seat.contact)<.09)){
            pad.seat=seat;
            pad.site=seat.site;
            pad.contact=seat.contact.clone().add(pad.origin).sub(seat.end);
          }
          delete this.seats[side];
        }
        this.live.push(pad);
      }
    }
    this.interval=dt;
    if(this.live.length!==2||this.live.some(p=>!p.below||p.pinch||p.n.y<=.42)){
      this.plantedTime=0;
      this.footShift=null;
      this.outsideTime=0;
    }
    return this.live.length>0;
  }
  fraction(remaining){
    return this.interval?clamp(1-remaining/this.interval):1;
  }
  drive(doll,dt,f,held=!!doll.pinnedNodes){
    this.weight??=gravity*doll.nodes.reduce((sum,n)=>sum+n.mass,0);
    this.height??=Math.min(doll.hips.p.y,...doll.limbs.filter(l=>l.leg).map(l=>l.a+l.b+l.end.r));
    this.up??=doll.up.clone();
    let center,offset,pivot;
    const legsOnly=this.live.every(p=>p.leg);
    // Count the preceding substep, before either pad changes state.
    // A short unloading or handoff is not sustained single support.
    const carrying=this.live.filter(p=>!p.separated&&!p.unloaded);
    // Preserve light taps and load transfers. Only a substantial departure
    // from the received upright axis can trigger early unloading.
    const tilted=!held&&!doll.onFloor&&this.live.length&&doll.up.dot(this.up)<.98&&
      this.live.every(p=>!p.pinch&&p.n.y>.42);
    if(!held&&this.live.length&&(legsOnly||carrying.length===1||tilted)){
      center=new V();
      for(const node of doll.nodes)center.addScaledVector(node.p,node.mass);
      center.multiplyScalar(gravity/this.weight);
    }
    const [a,b]=this.live;
    const stance=center&&!doll.onFloor&&b&&a.leg!==b.leg&&this.live.every(p=>
      p.below&&!p.separated&&!p.pinch&&p.n.y>.42);
    this.outsideTime=stance&&tilted&&driftingOut(doll,center,a,b,this.interval)?this.outsideTime+dt:0;
    const tipping=tilted&&(this.outsideTime>=driftTime||losingBalance(this.live,center));
    const carry=stance?lateralCarry(a,b):0;
    this.balanceFeet(doll,center,carrying.length,dt);
    let up=0,limit=0,lever=0;
    for(const pad of this.live)if(!pad.separated){
      pad.tipping=!held&&!doll.onFloor&&(tipping||pad.tipping&&this.live.length===1);
      const alone=!held&&carrying.length===1&&carrying[0]===pad;
      pad.alone=alone?(pad.alone??0)+dt:0;
      // A rigid cluster can rock between two nearby palms. Wait for
      // the other patch to leave before reducing its support envelope.
      const single=pad.tipping||pad.alone>.10&&(pad.leg||this.live.length===1);
      const vertical=pad.drive(doll,dt,f,this.weight,single?center:null);
      if(pad.separated)continue;
      up+=vertical;
      limit+=pad.moment;
      if(pad.below)lever+=pad.report.normal*(pad.below.a+pad.shin*pad.below.b);
      if(pad.leg&&doll.pinnedNodes?.size===1&&!pad.leg.mid.w&&pad.leg.end.w&&
          doll.pinnedNodes.has(pad.leg.mid)&&pad.report.normal>0)pivot=pad;
      if(legsOnly&&center&&vertical>0){
        // Counter the moment of off-centre vertical loads early, sharing
        // the existing palm torque limit with angular damping. A short
        // lever at a yielding thigh only transmits part of the moment.
        const arm=center.clone();
        for(const [node,w] of pad.nodes)arm.addScaledVector(node.p,-w);
        const load=vertical*(pad.below?1:.5);
        offset??=new V();
        offset.x-=arm.z*load;
        offset.z+=arm.x*load;
        // A shin transfers part of the tangential moment to the knee.
        // An ankle already has its own motor. Both corrections stay
        // inside the same finite rolling limit in resistRoll().
        if(carry&&pad.shin<1){
          const shear=pad.force.clone().addScaledVector(pad.n,-pad.report.normal);
          const height=arm.y*carry*(1-pad.shin);
          offset.x+=height*shear.z;
          offset.z-=height*shear.x;
        }
      }
    }
    // Both dampers must see the same incoming velocities, including on
    // shared torso nodes. A locked node transfers its reaction to the grip.
    for(const pad of this.live)if(!pad.separated){
      for(const [node,w] of pad.nodes)if(node.w&&!doll.pinnedNodes?.has(node))
        node.v.addScaledVector(pad.force,dt*w/node.mass);
    }
    // A voluntary inclination can only borrow the existing pressure
    // moment. Recheck the two load paths after solving friction on every
    // substep. The prior upright axis remains the passive target.
    const hint=this.balanceTarget;
    let axis=this.up;
    this.appliedBalance=undefined;
    // onFloor belongs to the previous substep. Reserve the same clearance
    // as stand() for an approaching foot before lending out its moment.
    if(hint&&(hint[0]||hint[1])&&limit>0&&!held&&!doll.onFloor&&doll.up.y>.94&&
        doll.nodes.every(n=>n.p.y+Math.min(0,n.v.y)*dt>n.r+.012)&&
        up>.72*this.weight&&this.live.length===2&&this.live.every(p=>
          !p.separated&&!p.unloaded&&p.report.vertical>.12*this.weight&&!p.report.sliding&&
          p.cursor.y>Math.max(doll.leftKnee.p.y,doll.rightKnee.p.y)+.025)){
      axis=this.up.clone().add(new V(hint[0],0,hint[1])).normalize();
      this.appliedBalance=hint;
    }
    resistRoll(doll,dt,axis,limit,lever,offset,pivot);
    this.load=up/this.weight;
    if(!held&&this.live.some(p=>!p.separated))stand(doll,dt,this.height,this.load,this.weight);
  }
  // A foot can brace over the ankle only if the measured patch actually
  // reaches it. First establish quiet, two-sided load. A hand returning
  // during a fall must not be treated as an already planted platform.
  balanceFeet(doll,center,count,dt){
    this.footShift=null;
    const [a,b]=this.live;
    if(!center||doll.onFloor||!b||a.leg===b.leg||!this.live.every(p=>
        p.below&&!p.separated&&!p.pinch&&p.n.y>.42&&(1-p.shin)*p.below.b<=halfPalm)){
      this.plantedTime=0;
      return;
    }
    // A moving pair of hands is not a stationary base. Fade the ankle
    // response as both pads leave the original footprint, then require
    // fresh two-sided pressure to establish a new one.
    const midpoint=a.cursor.clone().add(b.cursor).multiplyScalar(.5).setY(0);
    if(!this.plantedTime)this.footOrigin=midpoint;
    const drift=this.footOrigin.distanceTo(midpoint);
    if(drift>2*seatTravel){
      this.plantedTime=0;
      return;
    }
    const base=new V();
    for(const p of this.live)for(const [node,w] of p.nodes)base.addScaledVector(node.p,.5*w);
    const reach=Math.hypot(doll.up.x,doll.up.z)*(center.y-base.y);
    if(this.plantedTime<seatTime){
      const still=reach<=halfPalm&&this.live.every(p=>
        p.report?.vertical>.12*this.weight&&!p.report.sliding);
      this.plantedTime=still?this.plantedTime+dt:0;
    }
    if(count===2&&this.plantedTime>=seatTime&&reach>halfPalm){
      // Extrapolate the mass centre relative to the pair of palms over
      // the inverted pendulum time scale. This is a bounded direction for
      // the leg motors, never a target position or a contact impulse.
      const span=a.cursor.clone().sub(b.cursor).setY(0);
      if(span.lengthSq()<halfPalm*halfPalm)return;
      span.normalize();
      const velocity=new V(),travel=new V();
      for(const node of doll.nodes)velocity.addScaledVector(node.v,node.mass);
      velocity.multiplyScalar(gravity/this.weight);
      if(this.interval>0)for(const p of this.live)
        travel.addScaledVector(p.end.clone().sub(p.start),.5/this.interval);
      velocity.sub(travel).setY(0);
      // Along the line joining the two palms, let the normal reactions
      // share the load. Only correct transverse drift. Taper the motor
      // before brace() hands the leg back to the fall response.
      const shift=center.clone().sub(base).setY(0)
        .addScaledVector(velocity,Math.sqrt((center.y-base.y)/gravity))
        .multiplyScalar(1-halfPalm/reach);
      this.footShift=shift.addScaledVector(span,-span.dot(shift))
        .clampLength(0,halfPalm).multiplyScalar(clamp((doll.up.y-.7)/.25))
        .multiplyScalar(Math.min(1,2-drift/seatTravel));
    }
  }
  // Space for a broad pad between a freely rotating segment and its parent.
  // Ask the existing joint motor to yield. The distal joint remains free.
  clearance(doll,l,upper){
    // When two palms support the same segment, meet both clearance
    // requirements without running its motor twice or favouring one side.
    // With the opposite leg bearing weight, opening a thigh at the
    // crease can roll the pelvis off the low support. Limit lateral
    // knee travel to half the hip spacing for a long lever. Across
    // two thighs use the full spacing while balanced. Narrow it as
    // one side takes more than its share of the weight.
    const across=l.leg&&this.live.find(p=>p.leg&&p.leg!==l&&!p.separated);
    const near=across&&this.live.find(p=>p.leg===l&&!p.separated);
    const imbalance=near&&this.weight?Math.abs((near.report?.vertical??0)-(across.report?.vertical??0))/this.weight:0;
    const span=across?.below?1:2-clamp(imbalance/.25);
    const limit=across?Math.min(.54,span*Math.abs(l.base.x)/l.a):l.leg?.54:.935;
    let size=0,opening=0;
    for(const p of this.live)if(!p.separated&&p.limb===l){
      const strength=clamp(p.capacity*1.6)*clamp((p.report?.normal??0)/50);
      size=Math.max(size,strength);
      opening=Math.max(opening,strength*clamp((l.mid.r+.057)/Math.max(.06,p.span),0,limit));
    }
    if(!size)return 0;
    const outward=doll.right.clone().multiplyScalar(Math.sign(l.base.x));
    const gap=opening/size;
    if(upper.dot(outward)<gap){
      const target=outward.multiplyScalar(gap).addScaledVector(doll.up,-Math.sqrt(1-gap*gap));
      upper.lerp(target,size).normalize();
    }
    return size;
  }
  // With a platform under both legs keep the loaded section below the hip.
  // A single pushed shin is free to flex while the opposite foot is planted.
  brace(doll,l,upper,lower,held){
    if(!l.leg||doll.up.y<.7)return 0;
    const pad=this.live.find(p=>p.below===l&&!p.separated);
    if(!pad)return 0;
    // A high support on the far thigh or a held knee can carry the
    // other side just as a second shin can. With no such contact keep
    // the free knee compliant, even if both hands touch the same leg.
    const opposite=this.live.find(p=>!p.separated&&p.leg&&p.leg!==l);
    const lifted=opposite||
      doll.limbs.some(other=>other.leg&&other!==l&&
        (doll.pinnedNodes?.has(other.mid)||doll.pinnedNodes?.has(other.end)));
    if(!lifted)return 0;
    const a=l.a,b=pad.shin*l.b;
    let bend=.12;
    if(opposite?.below&&b>.06&&opposite.shin*opposite.below.b>.06){
      // Compare hip heights at full extension. Yield at the high knee
      // instead of changing both muscle gains. For small angles the loss
      // of reach is b*(a+b)/(2*a) times the change in squared shin tilt.
      const level=p=>p.cursor.y+p.rest.y+p.below.a+p.shin*p.below.b;
      const rise=clamp(level(pad)-level(opposite)-.012,0,.085);
      // A thinning patch cannot prescribe the full height of the low
      // side. Use the same contact strength ramp as clearance().
      const share=held||!rise?1:clamp(1.6*Math.min(pad.capacity,opposite.capacity));
      const shorten=rise*(1-.4*pad.shin)*share;
      bend=Math.sqrt(.12*.12+2*shorten*a/(b*(a+b)));
    }
    upper.copy(doll.front).multiplyScalar(bend*b/a).setY(-1).normalize();
    lower.copy(doll.front).multiplyScalar(-bend).setY(-1).normalize();
    // The reflex consumes the last substep's measurement. A grip taking
    // over this tick already owns the joint, even before drive() runs.
    if(this.footShift&&!held&&!doll.onFloor&&opposite?.below){
      const slope=this.footShift.clone().multiplyScalar(1/(a+b));
      upper.add(slope).normalize();
      lower.add(slope).normalize();
    }
    return 1;
  }
  snapshot(){
    const hands={};
    for(const p of this.live)if(p.report&&!p.separated&&!p.unloaded)hands[p.side]={...p.report,
      ...(p.limb?{base:p.limb.base.name,joint:p.limb.mid.name}:{})};
    const up=Object.values(hands).reduce((sum,h)=>sum+h.vertical,0);
    return {weight:this.weight,load:this.weight?up/this.weight:0,hands,
      ...(this.appliedBalance?{balance:[...this.appliedBalance]}:{})};
  }
}
