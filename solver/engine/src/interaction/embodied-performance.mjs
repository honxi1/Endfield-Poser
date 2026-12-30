// SPDX-License-Identifier: AGPL-3.0-only
import {createBodyObserver} from './body-observer.mjs';
import {utterance} from './utterance.mjs';
import {weightShift} from './weight-shift.mjs';
import {expression,armHandoff} from './embodied-expression.mjs';

const validText=(s,n)=>typeof s==='string'&&s.length<=2*n&&
  !/[\x00-\x1f\x7f\uD800-\uDFFF]/u.test(s)&&[...s].length<=n;
const goals=['closer','space','stay'];
const styles=['composed','open'];

// One space per separator keeps player offsets valid across a split prefix.
function subtitleText(s){
  if(typeof s!=='string'||s.length>480)return;
  const text=s.replace(/[\t\n\r\u0085\u2028\u2029]/g,' ');
  if(validText(text,240)&&!/[\x80-\x9f]/u.test(text))return text;
}

// Free-form wishes may be resolved by a *local*, synchronous vocabulary.
// Only the three bounded goals below enter the controller. Never interpret
// model text as a command, a transform, a reference to a bone or a script.
function interpret(raw,resolve){
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||
      !Object.keys(raw).every(k=>['target','goal','expression'].includes(k))||
      !['partner','self'].includes(raw.target)||!validText(raw.goal,128)||!raw.goal.trim()||
      (raw.expression!==undefined&&(!validText(raw.expression,128)||!raw.expression.trim())))return;
  let {target,goal,expression='composed'}=raw;
  if(resolve){
    try{
      const plan=resolve(Object.freeze({target,goal,expression}));
      goal=plan?.goal??goal;
      expression=plan?.expression??expression;
    }catch{return;}
  }
  if(!styles.includes(expression))expression='composed';
  if(!goals.includes(goal))goal='other';
  const available=goal!=='other'&&(target==='partner'||goal==='stay');
  return {target,goal,expression,result:available?'waiting':'unavailable'};
}

// A handle belongs to exactly one scene lifetime. Tickets are local object
// identities. Worker IDs are host concerns and never part of this snapshot.
export function createEmbodiedPerformance(initial,{resolveIntent,tune}={}){
  const observe=createBodyObserver(initial);
  let body=observe.step({dt:0},initial),clock=initial.clock;
  let ticket=null,pending=false,issued=0,closed=false,focused=true;
  let attempt=null,speech=null,prior=initial;
  let stopRequest=null,confirmedStop=null;
  let shift=null,planned=null;
  let express=null,display=null;
  const arms=armHandoff();
  function feedback(){
    if(closed)return null;
    const {event:e,now:n}=body;
    const event=e&&{kind:e.kind,affected:e.affected??null,source:e.source??'unknown',
      pending:!!e.pending,recovered:!!e.recovered};
    const now={airborne:n.airborne,nearFloor:n.nearFloor,settled:n.settled,count:n.count,
      side:n.side,grip:!!n.grip,pins:!!n.pins};
    const line=speech?.snapshot()??null;
    if(line&&confirmedStop){
      const {kind,affected,source,episode,incident}=confirmedStop;
      line.stopContext={kind,affected:affected??null,source:source??'unknown',
        sameEvent:e?.episode===episode&&e.incident===incident};
    }
    return {v:1,event,now,attempt:attempt&&{...attempt},speech:line};
  }
  function interruptShift(status){
    // A partial approach can also be the final measured outcome. A later
    // event must only interrupt a controller that is still running.
    if(shift&&!shift.finished&&['waiting','progress'].includes(attempt.result))attempt.result=status;
    shift=planned=null;
  }
  function invalidate(){
    interruptShift('stopped');
    express=null;
    // A question may arrive between rendering and the next simulation tick.
    display=display?.drawn?{face:null,arms:display.drawn,drawn:display.drawn}:null;
    speech?.cancel();
    stopRequest=null;
    ticket=null;pending=false;
  }
  function cancel(turn){
    if(!ticket||turn!==ticket)return false;
    invalidate();
    return true;
  }
  function begin(){
    if(closed||!focused)return null;
    invalidate();
    ticket=Object.freeze({});
    pending=true;issued=clock;
    return ticket;
  }
  function accept(turn,delivery){
    if(!ticket||ticket!==turn||!pending||!delivery)return false;
    const text=subtitleText(delivery.text);
    if(text===undefined)return false;
    const intent=delivery.intent===undefined?null:interpret(delivery.intent,resolveIntent);
    if(delivery.intent!==undefined&&(!intent||delivery.action!==undefined))return false;
    pending=false;
    attempt=intent;
    if(attempt){
      shift=weightShift(attempt,clock,tune);
      express=expression(attempt.expression);
    }
    speech=text?utterance(text):null;
    confirmedStop=null;
    return true;
  }
  function playback(turn,receipt){
    if(!ticket||turn!==ticket||pending||!speech?.playback(receipt))return false;
    // The player can finish the line before processing a stop. Only its
    // acknowledged interruption can link a sentence to a body event.
    if(stopRequest){
      if(speech.snapshot().status==='interrupted')confirmedStop=stopRequest;
      stopRequest=null;
    }
    return true;
  }
  // A host may also use step alone, in read-only mode. The returned
  // packet is the only input to its usual scene solve.
  function prepare(input,host={}){
    if(!shift||!focused||closed||pending)return input;
    const decision=shift.propose(input,prior,body,host);
    const request=decision?.value?{...input,balanceTarget:decision.value}:input;
    planned={request,decision};
    return request;
  }
  function step(input,reply,host={}){
    if(closed||reply===prior)throw new Error('Use each scene result exactly once on a live actor');
    const next=observe.step(input,reply,host);
    const restricted=host.focused===false||input.commands?.some(c=>c[0]==='suspend');
    // A queued reply describes a particular support episode. Once delivered,
    // a smooth lowering must not stop it. Only an actual loss does that.
    const changed=next.now.grip!==body.now.grip||next.now.pins!==body.now.pins||
      reply.frame.anchors?.some(a=>!prior.frame.anchors?.some(b=>b.part===a.part))||
      next.event?.source!==body.event?.source||next.event?.affected!==body.event?.affected||
      next.event?.pending&&!!next.now.count!==!!body.now.count||
      next.event?.episode!==body.event?.episode||next.edge!==null||reply.falls!==prior.falls;
    const dt=reply.clock-clock;
    if(planned?.request!==input)shift?.observe(reply.clock);
    if(next.event?.episode!==body.event?.episode){
      arms.clear();
      // A completed expression belongs to the earlier support episode.
      if(express&&(!shift||shift.finished||attempt.result==='unavailable')&&
          !speech?.playing&&speech?.snapshot().status!=='waiting')express=null;
    }
    prior=reply;clock=reply.clock;body=next;focused=!restricted;
    const control=planned?.request===input?shift?.resolve(planned.decision,input,reply,next):null;
    planned=null;
    let stop=null;
    if(restricted||pending&&(changed||clock-issued>5)){
      if(!pending&&speech?.requestStop())stop=ticket;
      invalidate();
    }else if(next.edge==='disturbed'){
      interruptShift('interrupted');
      // Ask once. A stop request is not a playback receipt. Keep the
      // last confirmed prefix until the player acknowledges the boundary.
      if(!pending&&speech?.requestStop()){
        stop=ticket;
        // Retain the side and tracking state at the request, even if the
        // other hand leaves or another support episode starts meanwhile.
        if(speech.playing)stopRequest=next.event;
      }
    }
    if(restricted)arms.clear();
    display=arms.step(clock,express?.(dt,body,!!speech?.playing),body,input,reply.frame,host.tracking);
    return {feedback:feedback(),stop,edge:body.edge,motion:{...body.motion},control,
      face:display?.face?{...display.face}:null,arms:display?{...display.arms}:null};
  }
  function present(acted){
    return display?arms.present(clock,acted,display,!!speech?.playing):acted;
  }
  function close(){
    invalidate();
    arms.clear();
    display=null;
    closed=true;
    attempt=speech=prior=body=null;
  }
  return {begin,accept,playback,cancel,prepare,step,present,feedback,close};
}
