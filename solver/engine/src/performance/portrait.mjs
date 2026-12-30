const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const mix=(x,y,t)=>x+(y-x)*t;
const quiet=p=>['release','soothe','exhale','wary'].includes(p.phase);
const touching=p=>p?.phase==='contact' || p?.phase==='pull';
const turning=p=>!!(p?.yaw || p?.pitch || p?.roll);
const handoffTime=.215;

function replacesContact(s,fx,previous){
  const press=s.interaction?.press;
  if(s.events?.some(e=>e.type==='down') && (!press || press.since!==previous.since))return true;
  // Standalone contacts need not have pointer events. A fresh contact can
  // start at rest during the blink, but the same blink ending is not a restart.
  return touching(fx) && (!touching(previous) || fx.side!==previous.side ||
    (previous.phase==='pull' && fx.phase==='contact') ||
    (previous.turning && !turning(fx) && (fx.blink>0 || s.dt===0)));
}

// Rotate the complete upper chain about the spine, preserving distances
// between all its joints. Legs, root and the simulated body stay untouched.
export function incline(p,bank,recoil){
  if(!bank && !recoil)return;
  const c=Math.cos(p.yaw),s=Math.sin(p.yaw);
  const a=Math.cos(bank),b=Math.sin(bank),u=Math.cos(recoil),v=Math.sin(recoil);
  const [hx,hy,hz]=p.spine;
  for(const key of ['chest','neck','head','leftShoulder','leftElbow','leftHand',
      'rightShoulder','rightElbow','rightHand']){
    const [px,py,pz]=p[key];
    const x=c*(px-hx)-s*(pz-hz),y=py-hy,z=s*(px-hx)+c*(pz-hz);
    const dx=x*a-y*b,h=y*a+x*b,dz=z*u-h*v;
    p[key]=[hx+c*dx+s*dz,hy+h*u+z*v,hz-s*dx+c*dz];
  }
}

export function portraitBlocked(s,owner,pose) {
  const {frame}=s, temper=owner?.temper;
  return !!(s.guarded || temper?.guarded || temper?.effort || temper?.protest ||
    owner?.contact?.action || frame.grip || frame.recovery || frame.state!=='idle' ||
    pose.rigid || pose.held || pose.brace || pose.support || pose.ragdoll || pose.seated ||
    pose.leftSupport || pose.rightSupport || pose.leftBrace || pose.rightBrace ||
    // Only a smile added to the display pose can be ignored at zero weight.
    pose.invitation || frame.pose?.offer || (pose.offer && pose.offer.weight!==0) ||
    s.events?.some(e=>e.type==='cancel' || e.type==='suspend') || s.action);
}

// Blend the current contact response into the display pose. The host controls
// skin deformation, hand reach and any mesh-specific contact anchors.
export class PortraitMotion {
  playing=false;
  blocked=false;
  bank=0;
  recoil=0;

  layer(out,s,owner){
    const {dt}=s;
    const base=out.pose;
    this.blocked=portraitBlocked(s,owner,base);
    const fx=this.blocked ? null : s.scene?.performance ?? null;
    // Eyes lead, the shoulder follows. Reverse the lean as the hand comes
    // to rest against the cheek. A second input continues from this posture.
    if(this.blocked){
      this.bank=this.recoil=0;
      this.handoff=null;
    }else if(this.applied && replacesContact(s,fx,this.applied)){
      // Only carry the angles actually applied, never the old contact,
      // reach, or world orientation. Match the cheek release interval.
      this.handoff={...this.applied,age:0};
    }else if(!fx && this.applied?.phase)this.handoff=null;
    this.applied=null;
    if(this.handoff && (this.handoff.age+=dt)>=handoffTime)this.handoff=null;
    const load=fx ? Math.hypot(...fx.delta)/.020 : 0;
    const shoulder=fx ? fx.side*(load*.070-fx.reach*.045+.036*fx.blink) : 0;
    const recoil=fx ? load*.058-fx.reach*.064 : 0;
    const follow=(value,target)=>{
      const next=mix(value,target,-Math.expm1(-dt*(load>.1?10:7)));
      return Math.abs(next)<.0005?0:next;
    };
    this.bank=follow(this.bank,shoulder);
    this.recoil=follow(this.recoil,recoil);
    // A side-less grooming nod may settle without claiming a cheek gesture.
    this.playing=!!(fx && !quiet(fx)) || !!this.bank || !!this.recoil || !!this.handoff?.side;
    if(!fx && !this.playing && !this.handoff)return null;
    const p=out.pose={...base,gaze:{...base.gaze}};
    incline(p,this.bank,this.recoil);
    if(fx || this.handoff){
      const t=this.handoff?this.handoff.age/handoffTime:1;
      const angle=k=>this.handoff?mix(this.handoff[k],fx?.[k]??0,t*t*(3-2*t)):fx[k];
      const relative=Math.atan2(Math.sin(p.headYaw-p.yaw),Math.cos(p.headYaw-p.yaw));
      const room=(x,d,limit)=>clamp(d,Math.min(0,-limit-x),Math.max(0,limit-x));
      const yaw=room(relative,angle('yaw'),.91);
      const pitch=room(p.headPitch,angle('pitch'),.51);
      const roll=room(p.roll??0,angle('roll'),.35);
      p.headYaw+=yaw;
      p.headPitch+=pitch;
      p.roll=(p.roll??0)+roll;
      if(yaw || pitch || roll)
        this.applied={yaw,pitch,roll,phase:fx?.phase,side:fx?.side,
          turning:turning(fx),since:s.interaction?.press?.since};
    }
    if(!fx)return null;
    const gaze=p.gaze;
    gaze.x=mix(gaze.x,fx.look[0],fx.focus);
    gaze.y=mix(gaze.y,fx.look[1],fx.focus);
    gaze.blink=Math.max(gaze.blink,fx.blink);
    gaze.wide=(gaze.wide??0)*(1-fx.squint);
    const w=out.weights={...out.weights};
    for(const [key,amount] of Object.entries({BRW_Sorrow:fx.brow,MTH_Down:fx.pout,
        BRW_Joy:.52*fx.soft,MTH_Up:fx.soft})){
      if(amount>0)w[key]=Math.max(w[key]??0,amount);
    }
    return fx;
  }
}
