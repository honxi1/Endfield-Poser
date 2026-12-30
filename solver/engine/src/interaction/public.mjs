import {Interaction} from './index.mjs';
import {boundedEvents,presentationInput} from './presentation.mjs';
import {Portrait} from './portrait.mjs';
import {createPartnerInput,applyAvoidance} from './partner-input.mjs';
import {createPerformance} from '../performance/index.mjs';

export * from './index.mjs';
export * from './partner-input.mjs';
export {createBodyObserver} from './body-observer.mjs';
export {createEmbodiedPerformance} from './embodied-performance.mjs';
export {cheekArmPose} from './cheek-arm.mjs';
export {Portrait};
export {catalog} from '../performance/performance.mjs';

// Replay the same resolved contacts with a fresh performance instance per actor.
export function createResponse({seed=173}={}) {
  const play=createPerformance();
  if (!play({v:1,op:'reset',seed}).ok) throw RangeError('Invalid performance seed');
  return (result,input,details)=>{
    const {attention,offer,turning,lift,frame}=result;
    const value=play({...details,v:1,op:'step',dt:input.dt,commands:input.commands,frame,
      scene:{attention,offer,turning,lift}});
    if (value.error) throw Error(value.error);
    return applyAvoidance(value,details.avoidance);
  };
}

// A view supplies projection and hit testing, a body supplies the latest frame
// and a queue(...command) sink. The host retains its own clock and scene transport.
export function createInteractionSession(body,view,options={}) {
  const interaction=new Interaction({projectedHeadTouch:options.projectedHeadTouch??true}), portrait=new Portrait();
  const partnerInput=createPartnerInput({hoverMs:options.hoverMs??750});
  const respond=options.respond??createResponse(options);
  let now=0, events=[], acted, avoidance;
  function drain() {
    const commands=interaction.drain();
    for(const cmd of commands) body.queue(...cmd);
    return commands;
  }
  return {
    interaction,portrait,
    get status(){return acted?.status;},
    handle(event) {
      now=event.now;
      portrait.input(event,interaction,body,view);
      if(event.type!=='down'||interaction.press) events.push(event);
      return drain();
    },
    tick(time) {
      now=time;
      interaction.update(now,body,view);
      drain();
    },
    depth(amount,forward) {
      const moved=interaction.depth(amount,forward,body,view);
      drain();
      return moved;
    },
    prepare(input,scene) {
      // A scene step may omit its queue. Keep generated commands on the
      // request that actually crosses the scene boundary.
      if(input.commands===undefined)input.commands=[];
      const cursor=interaction.cursor;
      const fear=!!options.fear;
      // A direct touch can have no pointer, for example on the cheek.
      // Pause idle gestures without changing the observer or a held grip.
      const status=view.touches?.length&&!interaction.press?{...acted?.status,pauseIdle:true}:acted?.status;
      const next=partnerInput.step({...input,scene,now,events,interaction,status,
        action:input.commands.find(c=>c[0]==='gesture')?.[1],portraitPlaying:portrait.playing,
        invite:!fear && options.invite!==false,proactive:!fear && options.proactive!==false,
        fear,aversion:!!options.aversion,pointer:cursor?[cursor.x,cursor.y]:null,
        scale:view.scale,center:fear?view.project('chest'):null,walkRoom:view.walkRoom,bearing:view.bearing});
      input.partner=next.partner;
      input.restYaw=next.restYaw;
      avoidance=next.avoidance;
    },
    present(result,input,canRetireArms=false) {
      const {frame}=result;
      const {commands=[]}=input;
      const action=commands.find(c=>c[0]==='gesture')?.[1];
      const sample={t:frame.time,dt:input.dt,now,frame,scene:result,interaction,commands,
        events:boundedEvents(events),action,view,fear:!!options.fear};
      events=[];
      const request=portrait.request(sample,interaction,acted?.status.guarded||acted?.status.wary);
      const {interaction:hit,view:projection,contact}=presentationInput(sample,request,canRetireArms);
      const details={now,interaction:hit,contact,events:sample.events,action,view:projection,avoidance};
      acted=respond(result,input,details);
      sample.guarded=acted.status.guarded;
      const cheek=portrait.layer(acted,sample,null,acted.portrait);
      return {details,acted,sample,cheek,arm:portrait.arm};
    }
  };
}
