import {arm} from './acting.mjs';

export const protestDuration=3.8;

const unit=x=>Math.max(0,Math.min(1,x));
const ease=x=>(x=unit(x),x*x*(3-2*x));
const pulse=(t,a,b,c,d)=>ease((t-a)/(b-a))*(1-ease((t-c)/(d-c)));
const mix=(a,b,w)=>a+(b-a)*w;
const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a));
const limit=(x,max)=>Math.max(-max,Math.min(max,x));
const upper=['chest','neck','head','leftShoulder','rightShoulder',
  'leftElbow','rightElbow','leftHand','rightHand'];

// Pivot the ribcage and both arms together about the standing spine.
// The pelvis and both support chains remain exactly as solved.
function torso(p,lean,tilt,yaw){
  const [cx,cy,cz]=p.spine;
  const c=Math.cos(p.yaw),s=Math.sin(p.yaw),cr=Math.cos(tilt),sr=Math.sin(tilt);
  const cl=Math.cos(lean),sl=Math.sin(lean),cw=Math.cos(p.yaw+yaw),sw=Math.sin(p.yaw+yaw);
  for(const part of upper){
    const [x,y,z]=p[part];
    const lateral=(x-cx)*c-(z-cz)*s, forward=(x-cx)*s+(z-cz)*c;
    const width=lateral*cr+(y-cy)*sr, height=(y-cy)*cr-lateral*sr;
    const depth=forward*cl+height*sl;
    p[part]=[cx+cw*width+sw*depth,cy+height*cl-forward*sl,cz+cw*depth-sw*width];
  }
}

// This clock starts only after the solver has returned to standing.
// 'weight' is the caller's interruption envelope. 'bearing' is world yaw.
export function protestMotion(pose,weights,protest){
  if(!protest || pose.held || pose.rigid || pose.ragdoll || pose.seated ||
     pose.support || pose.brace || pose.leftSupport || pose.rightSupport ||
     pose.leftBrace || pose.rightBrace || pose.offer || pose.invitation)return pose;
  const t=protest.age, w=unit(protest.weight??1);
  if(!(t>0 && t<protestDuration && w>0))return pose;
  const side=protest.side<0?-1:1, force=unit(protest.intensity??1);
  const wary=unit(Number(protest.wary??0)), sharp=ease((force-.23)/.64);
  const p={...pose,gaze:{...pose.gaze}};
  const breath=pulse(t,0,.16,.22,.53);
  const eyes=pulse(t,.17,.32,1.7,2.03);
  const look=pulse(t,.28,.61,1.68,2.22);
  const check=pulse(t,2.61,2.83,3.02,3.5);
  const away=pulse(t,1.72,2.21,2.74,3.58);
  const stress=pulse(t,.68,.96,1.03,1.24);
  const emphasis=pulse(t,1.18,1.38,1.41,1.62)*sharp;
  const accent=stress+.56*emphasis;
  const poseWeight=w*pulse(t,0,.24,3.06,protestDuration);

  // Eyes find the visitor before the chin comes up. As the arm falls
  // away she turns aside, then steals one last glance back.
  const angle=wrap((protest.bearing??pose.yaw)-pose.yaw);
  const target=limit(angle,.86)*(1-ease((Math.abs(angle)-2.35)/.79));
  const turn=side*(.29+.30*sharp)*away;
  const chin=breath*.21+.07*stress-.092*emphasis-.102*away;
  const aim=target*(.9*look+.33*check)-turn;
  const heading=wrap(pose.headYaw-pose.yaw);
  p.headYaw=pose.headYaw+poseWeight*(limit(aim,.91)-heading);
  p.headPitch=mix(pose.headPitch,chin-.037*wary,poseWeight);
  p.roll=mix(pose.roll??0,side*(.14*breath-.095*look+.22*away),poseWeight);
  const focus=unit(eyes+check);
  const error=limit((target-wrap(p.headYaw-p.yaw))/.45,.86);
  p.gaze.x=mix(pose.gaze.x,mix(-side*.34*away,error,focus),poseWeight);
  p.gaze.y=mix(pose.gaze.y,.31*breath-.2*eyes-.18*accent+.09*away,poseWeight);
  const blink=pulse(t,0,.075,.1,.23)+pulse(t,1.74,1.81,1.84,1.99);
  p.gaze.blink=Math.max(p.gaze.blink,.91*blink*w);

  // A mild stumble earns a questioning open hand. A rough fall gets a
  // distinct forward beat, a shorter second one and an elbow out at the hip.
  const raise=w*pulse(t,.34,.89,1.49,2.17)*(.63+.37*sharp);
  const snap=accent*sharp;
  arm(p,side,raise,[.37-.2*snap,.52+.62*snap],[-.10-.18*snap,2.78-.47*snap]);
  const hip=w*pulse(t,.77,1.49,2.88,3.63)*sharp;
  arm(p,-side,hip,[.72,-.35],[-.72,.98]);
  torso(p,w*(.07*breath+.115*snap-.065*away-.055*wary*look),
    w*side*(.044*breath-.071*sharp*away),w*(target*.22*look-.45*turn-side*.11*snap));

  // Keep the objection readable across the speechless pause between beats.
  // Leave the SDK's blink and speech morphs to the normal face compositor.
  const frown=pulse(t,.23,.56,2.58,3.74);
  const stern=unit(.27+.58*force+.13*accent+.12*wary);
  const mouth=stress+.62*emphasis;
  for(const key of ['BRW_Joy','BRW_Fun','EYE_Joy','MTH_Up','MTH_Fun','MTH_Joy'])
    if(weights[key])weights[key]*=1-poseWeight;
  const add=(key,value)=>{weights[key]=Math.max(weights[key]??0,unit(value)*w);};
  add('BRW_Sorrow',.48*breath+.40*frown*(1-sharp));
  add('BRW_Angry',stern*frown);
  add('EYE_Angry',stern*frown*(.54+.27*look));
  add('MTH_Angry',(.29+.59*force)*mouth);
  add('MTH_Down',.25*breath+(.34+.36*force)*frown*(1-.83*mouth));
  return p;
}
