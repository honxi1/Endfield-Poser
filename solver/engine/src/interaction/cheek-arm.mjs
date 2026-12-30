import {add,chain,clamp,dot,length,mix,mul,rotate,sub} from '../model/math.mjs';

const unit=v=>mul(v,1/length(v));
const amount=x=>Number.isFinite(x)?clamp(x):0;
const point=p=>p?.length===3 && p.every(Number.isFinite);

// Match the normalized head basis used by the encoder (yaw, pitch, roll).
function faceVector([x,y,z],pose){
  const r=-.45*(pose.roll??0),p=pose.headPitch??0;
  const h=x*Math.sin(r)+y*Math.cos(r);
  return rotate([x*Math.cos(r)-y*Math.sin(r),
    h*Math.cos(p)-z*Math.sin(p),h*Math.sin(p)+z*Math.cos(p)],pose.headYaw??pose.yaw);
}

// Hosts without a skinned face can opt into this joint-space correction.
// Work from this frame's animated pose so the return follows the underlying
// idle motion and never writes the reach back to the simulation.
export function cheekArmPose(pose,arm){
  const t=amount(arm?.reach),side=arm?.side;
  if(!t || (side!==1 && side!==-1) || pose.rigid || pose.held || pose.ragdoll ||
     pose.seated || pose.brace || pose.support || pose.invitation || pose.offer?.weight>0)return pose;
  const prefix=side>0?'left':'right',hand=prefix+'Hand',elbow=prefix+'Elbow';
  const start=pose[prefix+'Shoulder'],joint=pose[elbow],wrist=pose[hand];
  if(pose[prefix+'Brace'] || pose[prefix+'Support'] ||
     ![pose.head,start,joint,wrist].every(point))return pose;
  const a=length(sub(joint,start)),b=length(sub(wrist,joint));
  if(Math.min(a,b)<.025)return pose;

  // Orbit along the face, with the heel of the palm clear of the jaw.
  const phase=2*Math.PI*amount(arm.stroke),rub=amount(arm.rub);
  const across=.008*rub*Math.sin(phase);
  const site=[side*(.068+.8*across),.014+.009*rub*Math.cos(phase),.098-.6*across];
  // When the face turns toward this shoulder, tip the fingers back so
  // the wrist stays forward of the shoulder and the elbow can still fold.
  const turn=clamp(side*Math.sin((pose.headYaw??pose.yaw)-pose.yaw));
  const fingers=unit(rotate([-.26*side,1,-.32-1.2*turn],pose.yaw));
  const normal=faceVector([.6*side,0,.8],pose);
  const back=unit(sub(normal,mul(fingers,dot(fingers,normal))));
  const pad=sub(mul(fingers,clamp(.54*b,.105,.155)),mul(back,.023));
  const goal=sub(add(pose.head,faceVector(site,pose)),pad);

  // Fold in from outside the rib cage. Carry the original elbow plane into
  // the final one and re-solve both links on every intermediate frame.
  const [end]=chain(start,goal,rotate([.40*side,-1,.06],pose.yaw),a,b);
  const bow=rotate([.06*side,-.04,.17],pose.yaw);
  const path=add(mix(wrist,goal,t),mul(bow,4*t*(1-t)));
  const [bend,tip]=chain(start,path,sub(mix(joint,end,t),start),a,b);
  const cheekArm={hand,reach:t,fingers:mul(fingers,side),back};
  return {...pose,[elbow]:bend,[hand]:tip,cheekArm};
}
