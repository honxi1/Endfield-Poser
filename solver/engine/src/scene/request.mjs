import {validTarget as xyz, interactionPoints, liftPoints} from '../model/interaction-points.mjs';
import {sub,length} from '../model/math.mjs';
import {MAX_STEP} from '../model/time.mjs';
import {resolveJointLimits} from '../model/joint-limits.mjs';
import {validPerformance} from '../performance/director.mjs';
import {validSurfaces,validPalms} from '../actor/contact-field.mjs';

const object=x=>x!==null && typeof x==='object' && !Array.isArray(x);
const flag=x=>typeof x==='boolean';

const point=p=>interactionPoints.includes(p);
const wrist=p=>p==='leftHand' || p==='rightHand';
const demoNames=['walk','pull','turn','fall','guide'];

// One displayed arm in world metres. Reject incomplete or degenerate
// segments before any command in this packet changes the live body.
export function validArmSample(arm) {
  if (!object(arm) || Object.keys(arm).length!==3 ||
      !xyz(arm.shoulder) || !xyz(arm.elbow) || !xyz(arm.hand)) return false;
  const upper=length(sub(arm.elbow,arm.shoulder)), fore=length(sub(arm.hand,arm.elbow));
  const span=upper+fore;
  // Same bounds as measuredRig with a small tolerance for world transforms.
  return span>=.25-1e-6 && span<=.9+1e-6 && Math.min(upper,fore)>=span*.2-1e-6;
}

export function validAnchor(c) {
  if (!Array.isArray(c)) return false;
  const [op,a,b,options]=c;
  if (op==='unpinAll') return c.length===1;
  if (op==='unpin') return c.length===2 && point(a);
  return op==='pin' && point(a) && xyz(b) && (c.length===3 ||
    (c.length===4 && object(options) && Object.keys(options).every(k=>k==='rope') &&
      (options.rope===undefined || (Number.isFinite(options.rope) && options.rope>=0 && options.rope<=10))));
}

export function validCommand(c) {
  if (!Array.isArray(c)) return false;
  const [op,a,b]=c;
  switch (op) {
    case 'notice': return c.length===2 && (a===null || point(a));
    case 'touch': return c.length===2 ? point(a) : c.length===3 && a==='head' &&
      object(b) && Object.keys(b).length===1 && Object.hasOwn(b,'projected') && flag(b.projected);
    case 'grab': return c.length===2 ? point(a) : c.length===3 && wrist(a) && validArmSample(b);
    case 'move': return c.length===2 && xyz(a);
    case 'lift': return c.length===3 && liftPoints.includes(a) && xyz(b) && Math.hypot(...b)<2;
    case 'pin': case 'unpin': case 'unpinAll': return validAnchor(c);
    case 'offer': return c.length===2 && (a===null || wrist(a));
    case 'release': case 'interact': return c.length===2 && flag(a);
    case 'cancelOffer': case 'suspend': return c.length===1;
    case 'gesture': return c.length===2 && (a==='nod'||a==='wave');
    case 'demo': return c.length===3 && demoNames.includes(a) && Number.isSafeInteger(b) && b>=0;
    default: return false;
  }
}

export function validContacts(input){
  return (input.surfaces===undefined||validSurfaces(input.surfaces))&&
    (input.palms===undefined||validPalms(input.palms,input.surfaces));
}

// A local controller can bias the equilibrium torso axis in world X/Z.
// A unit vertical plus this slope is less than three degrees from vertical.
export function validBalanceTarget(v){
  return v===undefined||Array.isArray(v)&&v.length===2&&Number.isFinite(v[0])&&
    Number.isFinite(v[1])&&Math.hypot(v[0],v[1])<=.05;
}

// Validate the complete input before allowing observer, commands or clocks
// to change. Iterate by index because Array.every skips missing elements.
export function validRequest(input, initialized, enabled=false) {
  if (!object(input) || input.v!==1) return false;
  if (input.op==='init') {
    if(input.surfaces!==undefined||input.palms!==undefined||input.balanceTarget!==undefined)return false;
    const {trial=false,rig,performance=false,jointLimits}=input;
    return flag(trial) && flag(performance) && (rig==null || object(rig)) &&
      (input.hoverReach===undefined || flag(input.hoverReach)) &&
      (input.stationaryIdle===undefined || (trial && flag(input.stationaryIdle))) &&
      (input.idleSeed===undefined || (trial && Number.isInteger(input.idleSeed) &&
        input.idleSeed>=0 && input.idleSeed<=0xffffffff)) &&
      (jointLimits===undefined || resolveJointLimits(jointLimits)!==null);
  }
  const {commands=[],dt,view,observer,capture=false,partner}=input;
  if(!validContacts(input)||!validBalanceTarget(input.balanceTarget))return false;
  // One frame of horizontal hand pressure, in world metres / second².
  // Reject malformed inputs before any of the other commands can run.
  if(input.push!==undefined&&(!xyz(input.push)||input.push[1]!==0||
    Math.hypot(...input.push)>9.5))return false;
  const room=partner?.walkRoom;
  if(partner?.evade!==undefined && (!Number.isFinite(partner.evade)||Math.abs(partner.evade)>1.65))return false;
  if(room!==undefined && (!Array.isArray(room)||room.length!==2||
    !Number.isFinite(room[0])||!Number.isFinite(room[1])||room[0]<0||room[1]<0))return false;
  if(input.gait!==undefined && !['A','B','C'].includes(input.gait))return false;
  if(input.restYaw!=null && !Number.isFinite(input.restYaw))return false;
  if(input.performance!==undefined && (!enabled || !validPerformance(input.performance)))return false;
  if (!initialized || input.op!=='step' || !Number.isFinite(dt) || dt<0 || dt>MAX_STEP ||
      !flag(capture) || (observer!=null && !xyz(observer)) || (view!=null && !xyz(view)) ||
      (partner!=null && !(object(partner) && flag(partner.enabled) && flag(partner.busy) && flag(partner.take) &&
        (partner.pauseIdle===undefined||flag(partner.pauseIdle)))) ||
      !Array.isArray(commands) || commands.length>128) return false;
  for (let i=0; i<commands.length; i++) if (!validCommand(commands[i])) return false;
  return true;
}
