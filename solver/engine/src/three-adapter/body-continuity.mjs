import {Vector3,Quaternion,MathUtils} from 'three';

const sides=['left','right'];
const bones=['spine','chest','upperChest','neck','head',
  ...sides.flatMap(side=>['Shoulder','UpperArm','LowerArm','Hand'].map(k=>side+k))];
const position=node=>node.getWorldPosition(new Vector3());
const world=node=>node.getWorldQuaternion(new Quaternion());
const distance=(a,b)=>Math.hypot(...a.map((x,i)=>x-b[i]));
const ease=t=>MathUtils.smoothstep(t,0,1);

function aim(node,child,dir){
  const axis=position(child).sub(position(node)).normalize();
  const swing=new Quaternion().setFromUnitVectors(axis,dir.normalize());
  node.quaternion.copy(world(node.parent).invert().multiply(swing).multiply(world(node)));
}

// Close the short difference between the physical and rendered shoulder
// sockets. Only rotate the two links. Never translate the model or its feet.
function reach(tr,goal,palm,reference,dt){
  const arm=tr.arm;
  const {upper,lower,hand}=arm;
  const start=position(upper),elbow=position(lower),end=position(hand);
  const a=start.distanceTo(elbow),b=elbow.distanceTo(end),axis=goal.clone().sub(start);
  if(axis.lengthSq()<1e-10 || a<.001 || b<.001)return;
  const d=MathUtils.clamp(axis.length(),Math.abs(a-b)+1e-5,a+b);
  axis.normalize();
  // Projecting a nearly straight elbow anew on every tick can flip the
  // bend plane by half a turn. Transport it along the changing wrist ray.
  const pole=reference.projectOnPlane(axis);
  const bend=tr.bend.projectOnPlane(axis);
  if(bend.lengthSq()<1e-9)bend.copy(pole);
  if(bend.lengthSq()<1e-9)bend.set(arm.side==='left'?1:-1,-1,-1).projectOnPlane(axis);
  if(pole.lengthSq()>1e-8){
    const turn=Math.atan2(axis.dot(bend.clone().cross(pole)),bend.dot(pole));
    bend.applyAxisAngle(axis,MathUtils.clamp(turn,-12*dt,12*dt));
  }
  bend.normalize();
  const span=(a*a-b*b+d*d)/(2*d);
  const fore=axis.clone().multiplyScalar(d);
  const mid=axis.multiplyScalar(span).addScaledVector(bend,Math.sqrt(Math.max(0,a*a-span*span)));
  aim(upper,lower,mid.clone());
  aim(lower,hand,fore.sub(mid));
  hand.quaternion.copy(world(hand.parent).invert().multiply(palm));
}

// The model adapter is the only layer that knows what was actually drawn:
// physical pose + performance + retargeting + optional animation tracks.
// Keep two displayed rotations per joint, never live nodes in a scene packet.
export class BodyContinuity {
  constructor(avatar){
    this.avatar=avatar;
    this.joints=bones.map(key=>({key,node:avatar.normalized(key),last:new Quaternion(),
      prior:new Quaternion(),base:new Quaternion()})).filter(j=>j.node);
    this.arms={};
    for(const side of sides){
      const [upper,lower,hand]=['UpperArm','LowerArm','Hand'].map(k=>avatar.normalized(side+k));
      if(upper&&lower&&hand)this.arms[side+'Hand']={side,upper,lower,hand};
    }
    this.reset();
  }
  restore(){
    for(const [node,rotation] of this.cuffEdits){
      node.quaternion.copy(rotation);
      node.updateMatrix();
    }
    this.cuffEdits.clear();
    for(const j of this.joints)if(j.edited){
      j.node.quaternion.copy(j.base);
      j.edited=false;
    }
  }
  cuffEdits=new Map();
  reset(){
    this.restore();
    this.hoverArm=null;
    this.lastTime=this.interval=null;
    this.transition=null;
    this.accent=this.pendingHand=null;
    this.ready=false;
  }
  get active(){return !!this.transition;}

  // The last displayed hand is the one the visitor aimed for. Reduce only
  // idle sway at that wrist, without sending a grip or moving the cursor.
  preview(s,acted){
    const {interaction:i,frame,scene}=s;
    if(frame.state!=='idle' || frame.grip || frame.recovery || frame.pose.offer ||
       i.active || s.action || scene.turning || this.active || acted.accent?.weight>.001 ||
       acted.status.wary || acted.status.guarded || acted.status.protest!=null ||
       s.events.some(e=>['down','cancel','suspend'].includes(e.type))){
      this.hoverArm=null;
      return;
    }
    const arm=this.arms[i.hover];
    if(arm && (i.surface?.zone==='palm'||i.surface?.zone==='fingers')){
      if(this.hoverArm?.arm!==arm){
        this.hoverArm={arm,wrist:position(arm.hand),palm:world(arm.hand),
          bend:position(arm.lower).sub(position(arm.upper))};
      }
      this.hoverArm.weight=1;
    }else if(this.hoverArm && (this.hoverArm.weight-=s.dt/.2)<=0)this.hoverArm=null;
  }

  steady(dt){
    const tr=this.hoverArm,{arm}=tr;
    const live=position(arm.hand),d=live.distanceTo(tr.wrist);
    // Do not resist deliberate movement. Allow a little breathing.
    const w=.9*ease(tr.weight)*(1-MathUtils.smoothstep(d,.055,.10));
    if(!w){this.hoverArm=null;return;}
    for(const j of this.joints)if(j.node===arm.upper||j.node===arm.lower||j.node===arm.hand){
      j.base.copy(j.node.quaternion);
      j.edited=true;
    }
    reach(tr,live.lerp(tr.wrist,w),world(arm.hand).slerp(tr.palm,w),
      position(arm.lower).sub(position(arm.upper)),dt);
    this.avatar.syncBones();
  }

  handoff(part){
    const arm=this.arms[part];
    if(!this.ready || !arm)return null;
    const shoulder=position(arm.upper),elbow=position(arm.lower),hand=position(arm.hand);
    const a=shoulder.distanceTo(elbow),b=elbow.distanceTo(hand);
    if(!(a+b>=.25 && a+b<=.9 && Math.min(a,b)>=(a+b)*.2))return null;
    return {shoulder:shoulder.toArray(),elbow:elbow.toArray(),hand:hand.toArray()};
  }

  start(s){
    const {grip}=s.frame;
    const arm=grip?.handoff && this.arms[grip.part];
    const anchor=arm && s.commands.find(c=>c[0]==='grab' && c[1]===grip.part)?.[2];
    const exiting=this.transition;
    const tr=this.transition={start:s.t,weight:1};
    if(anchor){
      tr.arm=arm;
      tr.part=grip.part;
      tr.wrist=new Vector3(...anchor.hand);
      tr.bend=new Vector3(...anchor.elbow).sub(new Vector3(...anchor.shoulder));
      tr.origin=new Vector3(...(s.interaction.press?.origin??grip.target));
      tr.palm=arm.palm.clone();
      tr.cuff=s.interaction.press?.cuff;
      tr.travel=0;
      tr.keep=1;
    }else if(exiting?.arm && exiting.keep>0){
      tr.cuff=exiting.cuff;
      tr.cuffWeight=exiting.keep;
    }
    for(const j of this.joints){
      // A bounded piece of outgoing angular velocity survives the change
      // of task. Do not integrate a stale sample or move the pressed wrist.
      j.velocity=this.interval>0 ? j.prior.clone().invert().multiply(j.last) : null;
      j.reference=j.last.clone();
      j.carry=!!arm && (j.key.startsWith(arm.side)||['spine','chest','upperChest'].includes(j.key));
    }
    tr.interval=this.interval;
  }

  settle(s){
    const tr=this.transition,grip=s.frame.grip;
    const age=s.t-tr.start;
    const weight=1-ease(age/.54);
    let keep=0,goal,pole;
    if(tr.arm){
      const live=position(tr.arm.hand);
      pole=position(tr.arm.lower).sub(position(tr.arm.upper));
      if(grip.rigid){
        goal=live;
        tr.lock??=new Vector3(...grip.target);
        tr.travel=Math.max(tr.travel,tr.lock.distanceTo(new Vector3(...grip.target)));
      }else{
        const delta=new Vector3(...grip.target).sub(tr.origin);
        tr.travel=Math.max(tr.travel,delta.length());
        goal=tr.wrist.clone().add(delta);
      }
      // A stationary lock keeps the same wrist and sleeve orientation.
      // Give a sustained pull back to the live shoulder and gait.
      keep=tr.keep=Math.max(tr.keep-s.dt*4,1-MathUtils.smoothstep(tr.travel,.14,.36));
      if(!grip.rigid)goal.lerp(live,1-keep);
    }
    if(!weight && !keep){this.transition=null;return;}
    const u=tr.weight>0 ? weight/tr.weight : 0;
    for(const j of this.joints){
      const q=j.node.quaternion;
      j.base.copy(q);
      j.edited=true;
      if(j.carry){
        q.slerp(j.reference,keep);
      }else if(weight){
        // Incremental blending keeps the short arc stable even when the
        // moving destination crosses 180 degrees from the original clip.
        q.slerp(j.last,u);
        if(age>0 && age<.10 && j.velocity){
          const angle=j.velocity.angleTo(new Quaternion());
          const scale=(1-age/.10)**2*s.dt*Math.min(1/tr.interval,6/Math.max(angle,1e-8));
          q.multiply(new Quaternion().slerp(j.velocity,scale)).normalize();
        }
      }
    }
    if(keep){
      const {hand}=tr.arm;
      reach(tr,goal,world(hand).slerp(tr.palm,keep),pole,s.dt);
    }
    // Layer the contact over this tick's spring result. Restore that result
    // before advancing the simulation, including for matrixAutoUpdate=false.
    const cuffWeight=tr.arm ? keep : (tr.cuffWeight??0)*(1-ease(age/.20));
    if(cuffWeight && tr.cuff)for(const {node,rotation} of tr.cuff){
      this.cuffEdits.set(node,node.quaternion.clone());
      node.quaternion.slerp(rotation,cuffWeight);
      node.updateMatrix();
    }
    tr.weight=weight;
    this.avatar.syncBones();
  }

  apply(s,acted){
    const {frame,events,t}=s;
    const {pose,grip}=frame;
    const elapsed=t-this.lastTime;
    if(this.lastTime!=null && !(elapsed>=0&&elapsed<=.15))this.reset();
    if(events.some(e=>e.type==='suspend'||e.type==='cancel') ||
       frame.recovery || pose.ragdoll || pose.brace || pose.support || pose.seated ||
       (grip && !grip.handoff && !(grip.rigid && this.transition?.part===grip.part))){
      this.reset();
      return;
    }
    const down=events.some(e=>e.type==='down');
    const released=this.transition?.arm && !grip;
    // A light fingertip contact can leave the same motion in progress.
    // Retire the arms only if that motion actually gives them up.
    const next=acted.accent?.weight>.001 ? acted.accent.name : null;
    const kept=next && next===this.accent && !grip;
    const dropped=this.pendingHand && !kept;
    const press=s.interaction?.press;
    this.pendingHand=kept && press?.zone==='fingers' && !press.moved ? press.part : null;
    this.accent=next;
    if(released || (this.ready && ((down && !kept) || grip?.handoff || dropped)))this.start(s);
    if(this.transition)this.settle(s);
    else if(this.hoverArm)this.steady(s.dt);
    this.ready=frame.state==='idle' && !grip && !pose.offer &&
      (this.active || this.hoverArm!=null || acted.accent?.weight>.001 ||
        sides.some(side=>distance(acted.pose[side+'Hand'],pose[side+'Hand'])>.04));
    if(!this.ready && !this.active){
      this.lastTime=this.interval=null;
      return;
    }
    for(const j of this.joints){
      j.prior.copy(j.last);
      j.last.copy(j.node.quaternion);
    }
    for(const arm of Object.values(this.arms))arm.palm=world(arm.hand);
    this.interval=this.lastTime==null ? null : elapsed;
    this.lastTime=t;
  }
}
