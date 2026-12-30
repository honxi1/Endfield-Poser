// Poser maps VRM 1 names onto calibrated humanoid roles 24..53. Append
// descendants only: indices and local rotations of the 21 body bones stay fixed.
const sides=['left','right'];
const digits=['Thumb','Index','Middle','Ring','Little'];
const links=['Proximal','Intermediate','Distal'];
const thumbLinks=['Metacarpal','Proximal','Distal'];
export function withFingers(skeleton){
  const bones=[...skeleton.bones],parents=[...skeleton.parents];
  for(const side of sides){
    const hand=bones.indexOf(side+'Hand');
    if(hand<0)throw new RangeError('Missing hand in Engine skeleton');
    for(const digit of digits){
      let parent=hand;
      for(const link of digit==='Thumb'?thumbLinks:links){
        parents.push(parent);
        parent=bones.push(side+digit+link)-1;
      }
    }
  }
  return {...skeleton,id:'vrm-humanoid-'+bones.length,bones,parents};
}

const clamp=(x,limit=1)=>Math.max(0,Math.min(limit,x??0));
const mix=(a,b,t)=>a+(b-a)*t;
const rest=[.13,.23,.12],grasp=[.77,.96,.49],cheek=[.075,.14,.07];
const thumbRest=[.115,.08,.065],thumbGrip=[.67,.28,.30],thumbCheek=[.13,.14,.08];

// Poser's normalized T-pose has downward palms and thumbs angled towards
// the front. Oppose at the base, then flex about the thumb's own cross axis.
// The wire-to-source conversion negates quaternion X and Y, preserving Z.
const slope=Math.atan2(.025,.030);
function thumbRotation(sign,flex,oppose){
  const x=Math.sin(slope)*Math.sin(flex/2),z=-sign*Math.cos(slope)*Math.sin(flex/2);
  const w=Math.cos(flex/2),s=sign*Math.sin(oppose/2),c=Math.cos(oppose/2);
  return [c*x+s*z,s*w,c*z-s*x,c*w];
}

// Per actor. Smooth target angles rather than accumulating rotations, so a
// held pose converges and neither a glance nor a release can latch a fist.
export class EndfieldHands {
  angles=[];
  append(rot,pose,factors,arm,dt,pinky){
    let index=0;
    const follow=(angle,rate)=>{
      const i=index++,prior=this.angles[i]??angle;
      return this.angles[i]=mix(prior,angle,-Math.expm1(-rate*dt));
    };
    for(const side of sides){
      const sign=side==='left'?1:-1,hand=side+'Hand';
      const support=Math.max(clamp(pose[side+'Brace']??pose.brace),clamp(pose[side+'Support']??pose.support));
      const grip=pose.grasp?.side===hand?clamp(pose.grasp.weight):0;
      const offered=pose.offer?.side===side?clamp(pose.offer.weight)*(1-grip):0;
      const reach=pose.cheekArm?.hand===hand?clamp(pose.cheekArm.reach):0;
      const rub=clamp(arm?.rub),phase=2*Math.PI*clamp(arm?.stroke);
      // On floor contact unfurl quickly. Reduce trailing curl on the index
      // finger so that the finger pads, not the nails, meet the cheek.
      const openness=(1-support)*(1-.45*offered);
      const speed=support>0?54:24;
      for(const [d,digit] of digits.entries()){
        // A caress can add 37% to the relaxed pose. Cap that extra squeeze
        // once the wrist is held, lest the index pass through the thumb.
        const factor=clamp(factors?.[side+digit]??1,Math.max(1.08,1.5-grip));
        if(!d){
          // Flex before crossing towards the palm, keeping the thumb below
          // the index fingertip even through intermediate grasp weights.
          const yaw=follow(mix(.1+.70*grip,.06,reach)*openness*factor,speed);
          for(let j=0;j<3;j++){
            const curl=mix(thumbRest[j],thumbGrip[j],Math.sqrt(grip))*factor;
            const flex=follow(clamp(mix(curl,thumbCheek[j],reach)*openness,.7),speed);
            rot.push(thumbRotation(sign,flex,j===0?yaw:0));
          }
          continue;
        }
        const outer=d-1;
        for(let j=0;j<3;j++){
          const curl=mix(rest[j]+.035*outer,grasp[j]+.03*outer,grip)*factor;
          const contact=cheek[j]+.027*outer+.026*rub*Math.cos(phase-.32*outer);
          const hook=pinky?.hand===hand && digit==='Little'?clamp(pinky.weight):0;
          const target=clamp(mix(mix(curl,contact,reach),grasp[j],hook)*openness,j===1?1.34:1.12);
          const flex=follow(target,speed-1.8*outer-j);
          rot.push([0,0,-sign*Math.sin(flex/2),Math.cos(flex/2)]);
        }
      }
    }
  }
}
