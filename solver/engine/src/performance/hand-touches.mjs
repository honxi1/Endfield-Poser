// SPDX-License-Identifier: AGPL-3.0-only
// A spatial contact is independent of the pointer that owns the wrist.
// Only additive head, gaze and facial channels are written here. Never feed
// an edited joint or a contact position back into the pull or the arm IK.
const clamp=(x,lo=0,hi=1)=>Math.max(lo,Math.min(hi,x));
const follow=(a,b,k,dt)=>a+(b-a)*-Math.expm1(-k*dt);
const channels=['left','right'];
const wrist=part=>part==='leftHand'||part==='rightHand';
// Keep the offset that was actually visible. Otherwise a clipped nod can
// reappear after release when the host camera returns from the pitch limit.
const offset=(base,change,limit)=>clamp(change,Math.min(0,-limit-base),Math.max(0,limit-base));
// Two hands on the same side share the stronger response. Opposites cancel.
const combine=(a,b)=>Math.max(0,a,b)+Math.min(0,a,b);

function supported(frame,pose){
  if(frame.recovery||pose.seated||pose.brace||pose.support||
    pose.leftSupport||pose.rightSupport||pose.leftBrace||pose.rightBrace)return false;
  if((frame.grip&&!wrist(frame.grip.part))||(pose.rigid&&!wrist(pose.rigid.part))||
    (frame.anchors&&(!Array.isArray(frame.anchors)||frame.anchors.some(a=>!wrist(a?.part)))))return false;
  // A grounded wrist pin keeps the ragdoll flag after the second wrist is
  // released. Its face is free, while the physical pose must stay intact.
  if(pose.rigid?.airborne)return false;
  if(pose.ragdoll)return frame.state==='locked'&&!!pose.rigid&&frame.anchors?.length===1;
  return ['idle','hold','walk','settle','locked'].includes(frame.state);
}

function update(c,t,now,dt,pose,relay){
  c.moving=false;
  let pet=0,arm=0,tilt=0,nod=0,cheek=0,lean=0,down=0,lift=0,blink=0;
  if(t){
    const {yaw}=pose;
    const {since,normal:n,velocity:v,zone}=t;
    if(c.since!==since||c.zone!==zone||c.part!==t.part){
      c.since=since;c.zone=zone;c.part=t.part;c.lastStroke=-Infinity;
    }
    const age=Math.max(0,(now-since)*.001);
    // Closing the distance is a dab. Travel tangent to the surface is a
    // stroke, even when it is entirely along the viewer's depth axis.
    const inward=v[0]*n[0]+v[1]*n[1]+v[2]*n[2];
    const speed=Math.hypot(v[0]-n[0]*inward,v[1]-n[1]*inward,v[2]-n[2]*inward);
    c.moving=speed>.035&&speed<2.5;
    if(c.moving)c.lastStroke=now;
    const stroking=now-c.lastStroke<170;
    const depth=clamp(t.depth/.035);
    if(zone==='hair'){
      const side=n[0]*Math.cos(yaw)-n[2]*Math.sin(yaw);
      pet=stroking?1:.22+.1*depth+.39*clamp((age-.18)/.32);
      tilt=.19*side*pet;
      nod=(.095+.055*depth)*pet;
    }else if(zone==='forehead'){
      pet=stroking ? .73 : .35+.14*depth;
      nod=.09*pet;
    }else if(zone==='palm'){
      arm=(t.part==='leftHand'?1:-1)*(stroking ? .76 : .56);
      nod=.07*Math.abs(arm);
    }else if(zone==='cheek'||zone==='chin'||zone==='chest'||zone==='collar'||zone==='belly'){
      // One brief blink on arrival. Let the eyes return to the observer
      // even when a palm stays in place or reverses stroke direction.
      const glance=1-.62*clamp((age-.38)/.84);
      blink=.86*clamp((.23-age)/.14);
      if(zone==='cheek'){
        // Hosts without a face picker can project the contact onto the
        // head's lateral axis. The midline needs no arbitrary handedness.
        let side=t.side;
        if(side===undefined){
          const angle=pose.headYaw??yaw;
          const x=(t.point[0]-pose.head[0])*Math.cos(angle)-(t.point[2]-pose.head[2])*Math.sin(angle);
          side=clamp(x/.036,-1,1);
        }
        cheek=(stroking?1:.58+.17*depth)*(.65+.35*glance);
        lean=side*cheek;
        nod=.048*cheek;
      }else if(zone==='chin'){
        // A palm under the jaw lifts the gaze, never the whole head or
        // the body. A later touch must not inherit a held orientation.
        lift=(.65+.35*depth)*(.74+.26*glance);
      }else{
        // A glance down and a chin tuck, without moving the torso or
        // interfering with a push or a wrist held by the other hand.
        const level=zone==='collar' ? .60 : zone==='belly' ? 1 : .82;
        down=(stroking?1:.64+.22*depth)*glance*level;
        nod=.16*down;
      }
    }else if(t.part==='hips'){
      // No left/right bias from a central handle. A hand on the flank
      // can attract the gaze without twisting the neck during a slide.
      arm=.32*clamp(n[0]*Math.cos(yaw)-n[2]*Math.sin(yaw),-1,1);
      nod=.028*(.55+.45*depth);
    }else{
      arm=(t.part.startsWith('left')?1:-1)*(stroking ? .72 : .4)*(.65+.35*depth);
      tilt=-.10*arm;
      nod=.035*Math.abs(arm);
    }
    // Only the displayed response can continue. The incoming contact must
    // have its own measured stroke, and its own depth limits the nod.
    if(relay&&c.moving){
      c.pet=Math.max(c.pet,Math.min(pet,relay.pet));
      if(c.nod>=0)c.nod=Math.max(c.nod,Math.min(nod,relay.nod));
    }
  }else c.since=null;
  // Retain the signed contribution of a released hand only for its fade.
  // Starting another touch must not revive the previous hand's tilt.
  c.pet=follow(c.pet,pet,pet>c.pet?13:7,dt);
  c.arm=follow(c.arm,arm,10,dt);
  c.tilt=offset(pose.roll??0,follow(c.tilt,tilt+.13*lean,11,dt),.35);
  c.nod=offset(pose.headPitch??0,follow(c.nod,nod-.18*lift,11,dt),.51);
  c.cheek=follow(c.cheek,cheek,12,dt);
  const x=pose.gaze?.x??0,y=pose.gaze?.y??0;
  c.lookX=offset(x,follow(c.lookX,.24*lean,12,dt),1);
  c.lookY=offset(y,follow(c.lookY,(.78-y)*down+(-.24-y)*lift,12,dt),1);
  c.down=follow(c.down,down,12,dt);
  c.lift=follow(c.lift,lift,10,dt);
  c.blink=follow(c.blink,blink,24,dt);
}

export class HandTouches {
  hands=null;
  cheek=0;
  active=false;
  apply(out,s){
    const {interaction,frame,now,dt}=s;
    const touches=interaction.touches,prior=this.relay;
    this.relay=null;
    this.cheek=0;
    this.active=false;
    if(!touches?.length&&!this.hands)return 0;
    const p=out.pose;
    if(s.guarded||interaction.fear||s.action||s.events.some(e=>e.type==='suspend')||!supported(frame,p)){
      this.hands=null;
      return 0;
    }
    this.hands??=channels.map(()=>({pet:0,arm:0,nod:0,tilt:0,cheek:0,lookX:0,lookY:0,down:0,lift:0,blink:0}));
    let relay;
    const free=dt>0&&!frame.grip&&!frame.anchors?.length&&!p.rigid&&
      !s.commands.some(([op])=>['grab','lift','release','pin','unpin','unpinAll','suspend'].includes(op));
    if(free&&touches?.length===1){
      const {hand,source,zone,since,velocity}=touches[0];
      const i=hand==='left'?0:1,own=this.hands[i],other=this.hands[1-i];
      if((zone==='hair'||zone==='forehead')&&zone===other.zone&&
          (own.since==null||own.zone===zone)&&now>other.lastStroke&&now-other.lastStroke<170){
        // The first sample from a new finger has zero velocity. Permit
        // exactly one more sample of the same contact to confirm motion.
        if(other.moving&&own.since!==since&&velocity.every(v=>v===0))this.relay={hand,source,zone,since};
        if(other.moving||prior?.hand===hand&&prior.source===source&&prior.zone===zone&&prior.since===since)
          relay={pet:other.pet,nod:other.nod};
      }
    }
    let touching=false;
    for(const [i,hand] of channels.entries()){
      const t=touches?.find(t=>t.hand===hand);
      const held=t?.zone==='palm'&&(frame.grip?.part===t.part||p.rigid?.part===t.part||
        frame.anchors&&frame.anchors.some(a=>a.part===t.part));
      if(t&&!held)touching=true;
      const c=this.hands[i];
      update(c,held?null:t,now,dt,p,relay);
      if(!free)c.moving=false;
    }
    const [a,b]=this.hands;
    const pet=Math.max(a.pet,b.pet),arm=Math.max(Math.abs(a.arm),Math.abs(b.arm));
    const cheek=Math.max(a.cheek,b.cheek),down=Math.max(a.down,b.down),lift=Math.max(a.lift,b.lift);
    const strength=Math.max(pet,arm,cheek,down,lift,Math.abs(a.tilt),Math.abs(b.tilt),
      Math.abs(a.nod),Math.abs(b.nod),Math.abs(a.lookY),Math.abs(b.lookY));
    if(!touching&&strength<.001){
      this.hands=null;
      return 0;
    }
    this.cheek=cheek;
    this.active=Math.max(cheek,down,lift,a.zone==='palm'?Math.abs(a.arm):0,b.zone==='palm'?Math.abs(b.arm):0)>.02;
    // Simultaneous strokes can meet on the same head. Do not double the
    // pitch, blink or smile, and preserve the solver's current head bearing.
    const gaze={...p.gaze};
    gaze.blink=Math.max(gaze.blink??0,.77*pet,.32*cheek,a.blink,b.blink);
    gaze.x=clamp((gaze.x??0)+.19*(a.arm+b.arm)+combine(a.lookX,b.lookX),-1,1);
    if(a.lookY||b.lookY)gaze.y=(gaze.y??0)+combine(a.lookY,b.lookY);
    out.pose=p.ragdoll?{...p,gaze}:{...p,gaze,
      headPitch:(p.headPitch??0)+combine(a.nod,b.nod),
      roll:(p.roll??0)+combine(a.tilt,b.tilt)};
    const w=out.weights={...out.weights,MTH_Up:Math.max(out.weights.MTH_Up??0,.36*pet,.13*arm,.34*cheek),
      BRW_Joy:Math.max(out.weights.BRW_Joy??0,.25*pet,.12*arm,.21*cheek)};
    if(cheek>.001)w.EYE_Joy=Math.max(w.EYE_Joy??0,.3*cheek);
    if(down>.001||lift>.001)w.BRW_Surprised=Math.max(w.BRW_Surprised??0,.54*down,.23*lift);
    return pet;
  }
}
