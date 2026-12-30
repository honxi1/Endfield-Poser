import {DT,HZ} from '../model/time.mjs';
import {interactionPoints,liftPoints,validTarget} from '../model/interaction-points.mjs';
import {validRequest,validBalanceTarget} from '../scene/request.mjs';
import {copy,recordingInit,recordingStep} from './trace.mjs';

const text=x=>typeof x==='string' && x.trim().length>0;
const joints=[...interactionPoints,'spine','neck','leftHip','rightHip','leftToe','rightToe'];
const sides=['left','right'];
const angles=['yaw','headYaw','headPitch','lean','roll','pelvisPitch'];
const standardGrips=['leftHand','rightHand','chest','leftShoulder','rightShoulder','hips'];

function request(input,op,performance=false){
  if(!input || !validRequest({v:1,op,...input},op==='step',performance) ||
      (input.op!==undefined && input.op!==op))
    throw new TypeError('Invalid scene '+op+' request');
  return op==='init' ? {v:1,op,...recordingInit(input)} : {
    v:1,op,commands:[],...recordingStep(input),capture:input.capture??false
  };
}

// The character's pose has hand weights, not impulses or foot sensors.
// Check both toe and ankle height to allow the foot to roll.
function support(pose,rest){
  const out={airborne:pose.rigid?.airborne??null};
  for(const side of sides){
    const near=joint=>pose[side+joint][1]<=rest[side+joint][1]+.02;
    out[side]={handSupport:pose[side+'Support']??null,handBrace:pose[side+'Brace']??null,
      footNearFloorEstimate:!out.airborne && (near('Ankle') || near('Toe'))};
  }
  return out;
}

// These are the simulated loads carried by the player's hands. Keep
// them separate from the character's hand animation and floor estimate.
function palmSupport(report){
  if(report==null)return null;
  const {weight,load}=report,hands={};
  if((weight!==undefined&&!(Number.isFinite(weight)&&weight>0))||
      !Number.isFinite(load)||!report.hands)throw new TypeError('Invalid palm support');
  for(const side of sides){
    const hand=report.hands[side];
    if(!hand)continue;
    const {site,normal,friction,vertical,sliding,slip,base,joint}=hand;
    if(!text(site)||![normal,friction,vertical,slip].every(Number.isFinite)||
        normal<0||friction<0||slip<0||typeof sliding!=='boolean'||
        (base!==undefined&&!text(base))||(joint!==undefined&&!text(joint)))
      throw new TypeError('Invalid hand load');
    hands[side]={site,normal,friction,vertical,sliding,slip,base,joint};
  }
  if(!validBalanceTarget(report.balance))throw new TypeError('Invalid applied balance target');
  return {weight,load,hands,...(report.balance?{balance:[...report.balance]}:{})};
}

function observe(reply,rest){
  const f=reply?.frame;
  if(reply?.error || reply?.v!==1 || !Number.isFinite(reply.clock) || !Number.isFinite(f?.time) ||
      f.time>reply.clock+1e-9 || reply.clock-f.time>DT+1e-9 ||
      !text(f.state) || !validTarget(f.velocity) || !validTarget(f.position) ||
      !joints.every(key=>validTarget(f.pose?.[key])))
    throw new TypeError('Invalid scene observation');
  const p=f.pose,pose={};
  for(const key of joints)pose[key]=p[key];
  for(const key of angles)pose[key]=p[key]??null;
  if(p.rigid?.wrists){
    const w=p.rigid.wrists;
    if(!sides.every(s=>Number.isFinite(w[s]) && w[s]>=0 && w[s]<=1))
      throw new TypeError('Invalid wrist weights');
    pose.wrists={left:w.left,right:w.right};
  }
  const anchors=(f.anchors??[]).map(({part,target,rope})=>{
    if(!interactionPoints.includes(part) || !validTarget(target) || !Number.isFinite(rope) || rope<0)
      throw new TypeError('Invalid anchor observation');
    return {part,target,rope};
  });
  const g=f.grip;
  if(g && (!interactionPoints.includes(g.part) || !validTarget(g.target)))
    throw new TypeError('Invalid grip observation');
  const grip=g?{part:g.part,target:g.target,rigid:g.rigid,mode:g.guidance?.mode??null}:null;
  return copy({clock:reply.clock,poseTime:f.time,state:f.state,position:f.position,velocity:f.velocity,
    pose,grip,anchors,support:support(p,rest??p),palmSupport:palmSupport(f.support),
    lift:reply.lift,recovery:!!f.recovery,
    canOffer:reply.canOffer,turning:reply.turning??false,steps:f.steps,falls:reply.falls});
}

// Eligibility for the first command, based only on the previous observation.
// Never use the result of the requested action as a feature of that choice.
function mask(before,trial){
  const {anchors,grip,recovery,lift,state}=before;
  const unpin=anchors.map(a=>a.part);
  const canStart=!grip && !recovery && !lift && state!=='rise' && state!=='landing';
  const available=trial || unpin.length ? interactionPoints : standardGrips;
  return {
    freeParts:interactionPoints.filter(part=>part!==grip?.part && !unpin.includes(part)),
    grab:canStart?[...available]:[],touch:canStart,move:!!grip,release:!!grip,
    lift:grip && !lift && !unpin.length && !recovery && liftPoints.includes(grip.part)?grip.part:null,
    unpin,unpinAll:unpin.length>0,offer:before.canOffer
  };
}

// No simulation, buffering of the episode or implicit review decision. Pass
// the original init response, then the actual request/response pairs in order.
export function createTransitionStream({episode,engine,init,initial,video}){
  if(!text(episode) || !text(engine) || (video!=null && !text(video)))
    throw new TypeError('Invalid episode metadata');
  const config=request(init,'init');
  const first=observe(initial);
  if(first.clock!==0 || first.poseTime!==0)throw new TypeError('Expected an initial scene observation');
  let prior=first,time=0,remainder=0,index=0,lastVideo=-1;
  return {
    step(raw,reply,{videoFrame,mark}={}){
      if(mark!=null && !text(mark))throw new TypeError('Invalid marker');
      if(videoFrame!=null && (!video || !Number.isSafeInteger(videoFrame) || videoFrame<0 || videoFrame<lastVideo))
        throw new TypeError('Invalid video frame');
      const input=request(raw,'step',config.performance);
      const after=observe(reply,first.pose);
      const end=time+input.dt;
      // Check local intervals, avoiding cumulative error between clocks at
      // different rates. The engine consumes a tick at DT minus 1e-10.
      const physicsSteps=Math.floor((remainder+input.dt+1e-10)*HZ);
      if(after.clock<prior.clock || after.poseTime+1e-9<prior.poseTime ||
          Math.abs((after.clock-prior.clock)-physicsSteps*DT)>1e-8 ||
          (reply.samples!=null && reply.samples.length!==physicsSteps))
        throw new TypeError('Scene clock or sample count does not match input');
      const elapsed=after.poseTime-prior.poseTime;
      const jointVelocity=elapsed>1e-9 ? Object.fromEntries(joints.map(key=>[key,
        after.pose[key].map((x,i)=>(x-prior.pose[key][i])/elapsed)])) : null;
      const row={schema:'awaken-transition/v1',source:'simulation',humanLabel:false,review:'pending',
        episode,engine,init:copy(config),index,time:end,dt:input.dt,physicsSteps,input,
        before:copy(prior),after,jointVelocity,actionMask:mask(prior,config.trial),
        video:videoFrame==null?null:{id:video,frame:videoFrame},mark:mark??null};
      prior=copy(after);
      remainder+=input.dt-physicsSteps*DT;
      time=end;
      index++;
      if(videoFrame!=null)lastVideo=videoFrame;
      return row;
    }
  };
}
