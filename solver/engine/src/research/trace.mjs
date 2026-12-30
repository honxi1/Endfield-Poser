import {createScene} from '../scene/index.mjs';
import {validArmSample,validAnchor,validCommand,validContacts,validBalanceTarget} from '../scene/request.mjs';
import {resolveJointLimits} from '../model/joint-limits.mjs';
import {createPerformance} from '../performance/index.mjs';
import {applyAvoidance} from '../interaction/partner-input.mjs';
import {HZ} from '../model/time.mjs';
import {interactionPoints} from '../model/interaction-points.mjs';

const schema='awaken-research/v1';
const sceneKeys=['dt','commands','observer','view','restYaw','partner','performance','push','gait','surfaces','palms','balanceTarget'];
const actingKeys=['now','events','interaction','contact','view','action','commands','avoidance'];
const limb=['upper','fore','thigh','shin'];
const hit=['part','zone','side','since','x','y','x0','y0','moved','locked','grabbed',
  'stroke','caressTime','scale','right','up','origin','surface'];
const contact=['events','blocked','interrupt','comfort','hoverSide','rubThreshold'];
const nested={
  rig:['left','right','shoulderWidth','shoulderHeight'],left:limb,right:limb,
  partner:['enabled','busy','take','pauseIdle','walkRoom','evade'],
  avoidance:['phase','side','evade','fear','disgust'],
  performance:contact,contact,interaction:['hover','tap','tapSide','cursor','previewed','motion',
    'press','surface','retireArms','fear','touchStyle','touches'],
  press:hit,tap:hit,stroke:['time','side','depth'],cursor:['x','y'],surface:['zone'],motion:['now'],
  view:['points','eyeCenter','bearing','scale','right','up'],points:interactionPoints,
};
const object=x=>x && typeof x==='object' && !Array.isArray(x);
const text=x=>typeof x==='string' && x.trim().length>0;

// The pointer controller has already resolved approach and available room.
// Only keep the small, renderer-independent expression sample for this tick.
function validAvoidance(a){
  return object(a) && ['','dodge','run','corner','settle','disgust'].includes(a.phase) &&
    [-1,0,1].includes(a.side) && Number.isFinite(a.evade) && Math.abs(a.evade)<=1.65 &&
    [a.fear,a.disgust].every(x=>Number.isFinite(x) && x>=0 && x<=1);
}

// The recording and the replay both run on the same detached, JSON-safe input.
// Never silently serialize a broken joint or a missing interval as null.
export function copy(value){
  return JSON.parse(JSON.stringify(value,function(_,v){
    if(Array.isArray(this)&&(v===undefined||typeof v==='function'||typeof v==='symbol'))
      throw new TypeError('Missing array element in recording');
    if(typeof v==='number' && !Number.isFinite(v))throw new TypeError('Non-finite number in recording');
    return v;
  }));
}

// Input contacts can reference a camera or a mesh. Keep the validated
// measurements only. Left/right here name hands, not rig segments.
function handInputs(value,palm){
  const hands={};
  for(const side of ['left','right']){
    if(!Object.hasOwn(value,side))continue;
    const sample=value[side];
    hands[side]=palm ? {point:[...sample.point],back:[...sample.back]} :
      sample.map(({site,link,point,normal,depth,velocity,face,swept,impact})=>({
        site,link,point:[...point],normal:[...normal],depth,
        velocity:velocity&&[...velocity],face,swept,impact
      }));
  }
  return hands;
}

function fields(source,keys){
  if(!object(source))throw new TypeError('Expected a request object');
  const result={};
  for(const key of keys){
    if(!Object.hasOwn(source,key))continue;
    const v=source[key];
    if((key==='palms'||key==='surfaces')&&v!==undefined){
      result[key]=handInputs(v,key==='palms');
    }else if(key==='jointLimits'){
      if(!resolveJointLimits(copy({value:v}).value))throw new TypeError('Invalid joint limits');
      result[key]=v;
    }else if(key==='events'&&Array.isArray(v)){
      result.events=v.map(e=>fields(e,['type','x','y','zone','side','previewed','delta']));
    }else if(key==='touches'&&Array.isArray(v)){
      result.touches=v.map(t=>fields(t,['hand','source','part','zone','side','since','point','normal','velocity','depth']));
    }else if(key==='commands'&&Array.isArray(v)){
      // Keep the arm vectors only. A host's mesh, camera or picking metadata
      // must not enter a take through a nested command argument.
      result.commands=v.map(c=>{
        if(!Array.isArray(c))throw new TypeError('Expected a command array');
        if(c[0]==='touch' && c.length===3 && validCommand(c))
          return [c[0],c[1],{projected:c[2].projected}];
        if(c[0]==='pin' && c.length===4 && validAnchor(c))
          return [c[0],c[1],[...c[2]],fields(c[3],['rope'])];
        if(c[0]==='grab' && c.length===3 && typeof c[1]==='string' && validArmSample(c[2]))
          return [c[0],c[1],fields(c[2],['shoulder','elbow','hand'])];
        if(c.flat().some(x=>typeof x==='object'&&x!==null))
          throw new TypeError('Unexpected object in commands');
        return c;
      });
    }else if(object(v)){
      if(!nested[key])throw new TypeError('Unexpected object in '+key);
      result[key]=fields(v,nested[key]);
    }else{
      if(Array.isArray(v)&&v.flat(2).some(x=>typeof x==='object'&&x!==null))
        throw new TypeError('Unexpected object in '+key);
      result[key]=v;
    }
  }
  return copy(result);
}

// Both the replayable recorder and the streaming research view must exclude
// renderer references and host-private metadata from the same request fields.
export const recordingInit=input=>fields(input,['trial','rig','performance','jointLimits','hoverReach','idleSeed','stationaryIdle']);
export function recordingStep(input){
  if(!object(input)||!validContacts(input))throw new TypeError('Invalid scene contact request');
  if(!validBalanceTarget(input.balanceTarget))throw new TypeError('Invalid balance target');
  return fields(input,sceneKeys);
}

function player({init,performance,seed}){
  const scene=createScene();
  if(scene({v:1,op:'init',...init}).error)throw new TypeError('Invalid initial scene');
  // One reproducible stream per actor, including the optional dust-off reaction.
  const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  const perform=performance && createPerformance({random});
  return (input,presentation)=>{
    const reply=scene({v:1,op:'step',...input,capture:true});
    if(reply.error)throw new TypeError('Invalid scene step');
    const {samples,...display}=reply;
    if(!perform)return {samples,display};
    const {frame,attention,offer,turning,lift}=display;
    const {avoidance,...performanceInput}=presentation;
    if(avoidance!=null && !validAvoidance(avoidance))throw new TypeError('Invalid avoidance sample');
    const acting=perform({v:1,op:'step',dt:input.dt,frame,scene:{attention,offer,turning,lift},
      commands:input.commands,...performanceInput});
    if(acting.error)throw new TypeError('Invalid performance step');
    return {samples,display,acting:applyAvoidance(acting,avoidance)};
  };
}

function header({scenario,engine,init={trial:true},seed=1,performance=false}){
  if(!text(scenario)||!text(engine)||!Number.isInteger(seed)||seed<0||seed>0xffffffff||
     typeof performance!=='boolean')throw new TypeError('Invalid recording metadata');
  return {schema,scenario,engine,hz:HZ,seed,performance,
    init:recordingInit(init)};
}

// One take starts from one fresh actor. A step is a host packet, even at dt=0.
export function createRecorder(options){
  const meta=header(options), advance=player(meta), ticks=[];
  let failed=false;
  return {
    step(request,{mark,presentation}={}){
      if(failed)throw new Error('Discard failed recording and start again');
      if(request?.v!==undefined&&request.v!==1||request?.op!==undefined&&request.op!=='step')
        throw new TypeError('Expected a scene v1 step');
      if(mark!==undefined&&!text(mark))throw new TypeError('Invalid marker');
      if(!meta.performance&&presentation!==undefined)throw new TypeError('Performance is disabled');
      const input=recordingStep(request);
      const actingInput=meta.performance ? fields(presentation??{},actingKeys) : undefined;
      try{
        const output=advance(input,actingInput);
        ticks.push({input,mark,presentation:actingInput,...copy(output)});
        return output;
      }catch(error){
        // A rejected presentation input may follow a successful physics step.
        failed=true;
        throw error;
      }
    },
    snapshot(){
      if(failed)throw new Error('Cannot save a failed recording');
      return copy({...meta,count:ticks.length,ticks});
    },
  };
}

function difference(a,b,path){
  if(a===b)return;
  if(a && b && typeof a==='object' && typeof b==='object' && Array.isArray(a)===Array.isArray(b)){
    for(const key of new Set([...Object.keys(a),...Object.keys(b)])){
      const at=difference(a[key],b[key],path+'.'+key);
      if(at)return at;
    }
    return;
  }
  return path;
}

// Compare actual new outputs, including attention and performance. A recorded
// pose is never fed back to the solver to manufacture agreement.
// Optional independent replies come from the unfiltered scene with
// capture:true. Record and replay can agree on the same missing input.
export function replay(take,{reference}={}){
  const {ticks,count,...meta}=take;
  if(!Array.isArray(ticks)||!count||count!==ticks.length||difference(meta,header(meta),'header'))
    throw new TypeError('Unknown or incomplete recording');
  if(reference!==undefined&&(!Array.isArray(reference)||reference.length!==count))
    throw new TypeError('Expected one scene reference per packet');
  const advance=player(meta);
  for(const [index,tick] of ticks.entries()){
    const {input,mark,presentation,...expected}=tick;
    if(difference(input,recordingStep(input),'input')||
       (mark!==undefined&&!text(mark))||
       (meta.performance ? difference(presentation,fields(presentation,actingKeys),'presentation')
                         : presentation!==undefined))throw new TypeError('Invalid packet '+index);
    const actual=copy(advance(copy(input),meta.performance?copy(presentation):undefined));
    const path=difference(expected,actual,'output');
    if(path)return {ok:false,index,path};
    if(reference){
      const reply=reference[index];
      if(reply?.v!==1||!reply.frame||!Array.isArray(reply.samples))
        throw new TypeError('Invalid scene reference at packet '+index);
      const mismatch=difference(copy(reply),{...actual.display,samples:actual.samples},'reference');
      if(mismatch)return {ok:false,index,path:mismatch};
    }
  }
  return {ok:true,count};
}
