import {beats} from './acting.mjs';

const clamp=x=>Math.min(1,Math.max(0,x));
const ease=x=>(x=clamp(x),x*x*(3-2*x));
const envelope=(age,inTime,outTime,length)=>ease(age/inTime)*ease((length-age)/outTime);
// Reference seconds, not animation assets. Hosts with different clip lengths
// can sample their own tracks at progress * duration.
const lengths={shrug:61/30,stretch:4,look:2.4,inspect:3.4,startle:2/3,hip:2.2,swing:77/60};
const blocked=p=>p.rigid || p.ragdoll || p.seated || p.brace || p.support ||
  p.leftBrace || p.rightBrace || p.leftSupport || p.rightSupport || p.invitation ||
  (p.offer && p.offer.weight!==0);

// The solved free wrist already trails the opposite foot. Match the two
// extremes of this particular take, without an independent walking clock.
function walking(f){
  const g=f.grip, p=f.pose;
  if(!g?.wrist || g.rigid || g.guidance?.mode!=='together' || p.held!==g.part ||
      !['leftHand','rightHand'].includes(g.part))return null;
  const side=g.part==='leftHand'?-1:1;
  const key=side===1?'left':'right';
  const hand=p[key+'Hand'], shoulder=p[key+'Shoulder'];
  const x=Math.sin(p.yaw), z=Math.cos(p.yaw);
  const speed=f.velocity[0]*x+f.velocity[2]*z;
  const weight=.38*ease((speed-.65)/.45);
  if(!weight)return null;
  const reach=(hand[0]-shoulder[0])*x+(hand[2]-shoulder[2])*z;
  const phase=Math.acos(Math.min(1,Math.max(-1,side*(reach-.05)/.19)))/Math.PI;
  return {name:'swing',time:(21+37*phase)/60,weight,side};
}

// A physical owner must also drop any fading accent. Keep this gate the
// same for a live clip and for a transition between two free gestures.
export function available(s,pose){
  const f=s.frame,p=f.pose;
  return !f.recovery && !blocked(p) && !blocked(pose) && !s.guarded &&
    !s.events?.some(e=>e.type==='cancel'||e.type==='suspend');
}
export function free(s,pose){
  const f=s.frame,p=f.pose;
  return f.state==='idle' && !f.grip && !p.held && !p.offer && !pose.held && !(p.grasp?.weight>.001);
}

export function accent(s,performance,pose){
  const layer=choose(s,performance,pose);
  if(!layer)return null;
  const duration=lengths[layer.name];
  const progress=clamp(layer.time/duration);
  return {...layer,time:Math.max(0,Math.min(layer.time,duration)),progress};
}

function choose(s,performance,pose){
  const {frame:f,t,interaction:i}=s;
  if(!available(s,pose) || f.pose.gaze?.phase==='checkHand' ||
      s.scene?.attention?.partner?.activity==='check_hand')return null;
  if(f.state==='walk')return walking(f);
  if(!free(s,pose))return null;
  const c=performance.contact.action;
  if(c){
    if(c.id!=='touch-startle' || (i.active && (!c.press || c.press!==i.press || i.press.moved)))return null;
    const time=t-c.start;
    return {name:'startle',time,side:c.side,weight:.46*envelope(time,.145,.31,lengths.startle)};
  }
  if((i.active && !performance.actor.waiting) || pose.expression)return null;
  const q=performance.temper?.protest;
  if(q){
    if(q.interrupted)return null;
    const time=q.age-.77;
    const strength=ease((q.intensity-.4)/.42);
    return {name:'hip',time,side:-q.side,
      weight:.72*strength*q.weight*envelope(time,.54,.75,2.86)};
  }
  const a=performance.actor.current;
  if(!a?.arms || a.sdkHand)return null;
  const time=t-a.start, side=a.side;
  switch(a.row[0]){
    case 'stretch':
      return {name:'stretch',time,side:1,weight:envelope(time,.37,.55,lengths.stretch)};
    case 'near-miss':
      return {name:'inspect',time,side,weight:envelope(time,.34,.44,lengths.inspect)};
    case 'set-down':
      return {name:'look',time,side,weight:.74*envelope(time,.31,.45,lengths.look)};
    case 'offer-expired': {
      if(a.released==null || s.scene?.offer)return null;
      const elapsed=t-a.released;
      return {name:'shrug',time:elapsed,side:1,
        weight:.86*envelope(elapsed,.38,.49,Math.min(lengths.shrug,beats.shrug[0]-time+elapsed))};
    }
  }
  return null;
}
