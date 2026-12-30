// A visual effort layered over the measured, already solved skeleton.
// Rotate free links about the moving torso axes. Never move the torso, a
// constraint, a supporting limb or the hand already trying to find the grip.
const sides=['left','right'];
const sub=(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]];
const add=(a,b)=>[a[0]+b[0],a[1]+b[1],a[2]+b[2]];
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const cross=([x,y,z],[a,b,c])=>[y*c-z*b,z*a-x*c,x*b-y*a];
const clamp=(x,lo=0,hi=1)=>Math.max(lo,Math.min(hi,x));
const ease=x=>(x=clamp(x),x*x*(3-2*x));
const pulse=(t,a,b,c,d)=>ease((t-a)/(b-a))*ease((d-t)/(d-c));
const length=a=>Math.hypot(...a);
function unit(v){
  const r=length(v);
  return r>.00001?v.map(x=>x/r):null;
}

function rotate(v,axis,angle){
  const c=Math.cos(angle),s=Math.sin(angle),along=dot(v,axis)*(1-c);
  const n=cross(axis,v);
  return v.map((x,i)=>x*c+n[i]*s+axis[i]*along);
}

// Start from the SDK's actual bend, not a rest angle or standard limb size.
const bend=(u,v)=>Math.atan2(length(cross(u,v)),dot(u,v));

function resistArm(p,side,axes,t,amount,across){
  const base=p[side+'Shoulder'],mid=p[side+'Elbow'],end=p[side+'Hand'];
  if(!base||!mid||!end)return;
  const u=sub(mid,base),v=sub(end,mid);
  const {left,up}=axes;
  const room=ease((Math.min(mid[1],end[1])-.15)/.24);
  // The elbow comes up first. The hand then sweeps towards the restraint,
  // lets go and makes a shorter second attempt after a pause.
  const reach=pulse(t,0,.32,.46,1.03)+.62*pulse(t,.97,1.24,1.32,1.85);
  const pull=pulse(t,.09,.41,.54,1.08)+.56*pulse(t,1.02,1.31,1.39,1.9);
  if(!room||(!reach&&!pull)||length(u)<.001)return;
  const scale=room*amount*ease((.44-dot(u,up)/length(u))/.72);
  const raise=-scale*.47*reach, sweep=across*scale*.32*pull;
  const swing=x=>rotate(rotate(x,left,raise),up,sweep);
  // Limit the additional elbow flexion to 132 degrees in the resulting pose.
  const flex=Math.min(.57*scale*pull,Math.max(0,2.30-bend(u,v)));
  const elbow=p[side+'Elbow']=add(base,swing(u));
  p[side+'Hand']=add(elbow,swing(rotate(v,left,-flex)));
}

function resistLeg(p,side,axes,t,amount){
  const hip=p[side+'Hip'],knee=p[side+'Knee'],ankle=p[side+'Ankle'],toe=p[side+'Toe'];
  if(!hip||!knee||!ankle)return;
  const u=sub(knee,hip),v=sub(ankle,knee);
  const normal=unit(cross(u,v));
  const {left,up}=axes;
  // Leave a straight leg or an ambiguous knee alone until the SDK has
  // restored a usable bend plane.
  if(!normal)return;
  const raise=pulse(t,.045,.31,.36,.76)+.54*pulse(t,.92,1.13,1.21,1.56);
  const thrust=pulse(t,.32,.53,.58,.82)+.5*pulse(t,1.13,1.34,1.39,1.64);
  if(!raise&&!thrust)return;
  const tilt=dot(u,up)/length(u);
  // Tuck, then straighten before the knee drops. Keep some flexion so the
  // foot does not flip through a fully extended knee.
  const lift=.31*raise*ease((.48-tilt)/.37);
  const angle=bend(u,v);
  amount*=ease((angle-.045)/.22)*ease((dot(normal,left)-.24)/.24);
  const flex=clamp(.42*raise-.36*thrust,Math.min(0,.16-angle),Math.max(0,2.21-angle));
  // Even in an inverted body the total motion is bounded by the arc
  // lengths. Reserve enough world clearance for both shoe and toe.
  const foot=toe?sub(toe,ankle):null;
  const swing=(length(u)+length(v))*lift+length(v)*Math.abs(flex);
  const room=Math.min(knee[1]-.08,ankle[1]-.12, (toe?.[1]??Infinity)-.06);
  const gain=Math.min(amount,Math.max(0,room)/(swing+.001));
  if(!gain)return;
  const a=-lift*gain,b=flex*gain;
  const mid=p[side+'Knee']=add(hip,rotate(u,left,a));
  // During flexion favour a hinge square to the pelvis. Raw plane normals
  // can vary quickly at lift-off. Extension follows the actual solved bend.
  const hinge=b>0 ? unit(add(normal,left)) : normal;
  const end=p[side+'Ankle']=add(mid,rotate(rotate(v,hinge,b),left,a));
  if(foot)p[side+'Toe']=add(end,foot);
}

export function resistMotion(pose,frame,effort){
  if(!effort || !(effort.weight>0) || !(effort.age>0) || !effort.part ||
      frame.recovery||pose.support||pose.brace||pose.seated||pose.offer||pose.invitation||
      pose.leftSupport||pose.rightSupport||pose.leftBrace||pose.rightBrace||
      pose.reflex==='brace'||(pose.reflex==='land'&&!effort.carrying)||pose.reflex==='settle')return pose;
  const {part,age,airborne,releasing}=effort;
  const falling=releasing && airborne && effort.carrying && !frame.grip &&
    frame.state==='landing' && pose.rigid?.airborne && pose.rigid.part===part;
  if(releasing && !falling){
    // Releasing a stationary pin also passes through 'landing'. Let the
    // empty hand finish lowering only if both feet stayed planted.
    const unpin=frame.state==='landing' && pose.rigid?.part===part && !pose.rigid.airborne &&
      Math.max(pose.leftAnkle?.[1],pose.rightAnkle?.[1])<.135 && pose.hips?.[1]>.74;
    if(airborne||frame.grip||pose.held||pose.ragdoll||(!unpin &&
        (pose.rigid||!['idle','settle','walk'].includes(frame.state))))return pose;
  }else if(!falling && (frame.grip?.part!==part || (pose.held && pose.held!==part) ||
      (pose.rigid && pose.rigid.part!==part) ||
      !['hold','walk','locked','suspended'].includes(frame.state)))return pose;
  if(!pose.hips||!pose.neck||!pose.leftShoulder||!pose.rightShoulder)return pose;
  const up=unit(sub(pose.neck,pose.hips));
  const across=sub(pose.leftShoulder,pose.rightShoulder);
  const left=up&&unit(cross(up,cross(across,up)));
  if(!left||(releasing&&!falling&&up[1]<.75))return pose;
  const axes={up,left},pinArm=/(Hand|Elbow|Shoulder)$/.test(part);
  const pinLeg=/(Knee|Ankle)$/.test(part);
  const suspended=falling || airborne&&frame.state==='suspended'&&pose.rigid?.airborne;
  if(!suspended && (frame.state==='suspended'||pose.ragdoll))return pose;
  const lowest=Math.min(pose.leftAnkle?.[1]??0,pose.rightAnkle?.[1]??0);
  // Ease off *before* the SDK switches to its landing reflex. An inverted
  // torso can be very low even with both shoes far above the ground.
  // A bent knee can have ample clearance even with the pelvis below a
  // straight-legged hanging pose. Use the shoe margin plus the per-leg
  // swept arc bound above. Protect a low/inverted trunk separately.
  const room=suspended ? ease((lowest-.126)/.19)*ease((2.4+(frame.velocity?.[1]??0))/1.6)*
    ease((pose.hips[1]-.81)/.35)*ease(((pose.head?.[1]??0)-.32)/.46) : 0;
  const side=effort.side<0?-1:1;
  const power=clamp(effort.weight)*(.58+.42*clamp(effort.strain??0));
  const p={...pose};
  // Stagger the limbs and leave a pause between efforts. The tempo eases
  // off after the first pull, independently of the frame rate.
  const clock=age*.82+.33*(1-Math.exp(-age));
  for(const s of sides){
    const pinned=part.startsWith(s);
    const near=(s==='left'?1:-1)===side;
    const reaching=pose.reflex==='reach' && (!pose.freeHand||pose.freeHand===s+'Hand');
    const shield=pose.reflex==='guard'||reaching||(pose.grasp?.side===s+'Hand'&&pose.grasp.weight>.05);
    if(!shield&&!(pinned&&pinArm)&&!(pinArm&&suspended)){
      const t=(clock-(near ? .24 : 0))%2.40;
      const strength=power*(near ? .72 : 1)*(suspended ? .65*room : 1)*ease((up[1]-.28)/.6);
      if(strength>0)resistArm(p,s,axes,t,strength,side);
    }
    if(room>0&&!(pinned&&pinLeg)){
      const t=(clock-(near ? .32 : .055))%2.15;
      resistLeg(p,s,axes,t,power*room*(near ? .76 : 1));
    }
  }
  return p;
}
