// Version 1 world-space command stream, with a separate clock per instance.
import {Body} from '../actor/body.mjs';
import {Leisure} from '../behavior/leisure.mjs';
import {measuredRig} from '../model/rig.mjs';
import {sampleFrame} from '../actor/sample-frame.mjs';
import {observerInView} from '../behavior/visibility.mjs';
import {beginDemo} from './demo.mjs';
import {validRequest} from './request.mjs';
import {frameOf} from './snapshot.mjs';
import {PerformanceDirector} from '../performance/director.mjs';
import {ContactField} from '../actor/contact-field.mjs';

export function createScene() {
  let body, demo, offerRef, eventRef, offerId=0, eventId=0, director, performance;
  let field;
  function reply(samples, take=false) {
    const b=body, a=b.attention, p=a.partner, e=a.event, o=b.offer;
    if(o && o!==offerRef) {offerRef=o; offerId++;}
    if(e && e!==eventRef) {eventRef=e; eventId++;}
    const frame=frameOf(sampleFrame(b), b.pinned, b.exertion,b.palmSupport);
    const visible=!!a.observer && a.blink<.65 && observerInView(b.pose,a.observer);
    return {v:1,frame,samples,...(director?{performance}:{}),
      ...(field&&Object.keys(field.report).length?{surfaces:field.report}:{}),
      ...(b.restYaw!=null?{turning:a.restTurn.since!=null}:{}),clock:b.time,falls:b.falls,gesture:!!b.gesture,
      lift:!!b.lift,demo:!!demo,canOffer:b.canOfferHand(),
      offer:o ? {id:offerId,part:o.part,phase:o.phase,outcome:o.outcome} : null,
      outcome:offerRef?.outcome ?? null,
      attention:{visible,hover:a.hover,blink:a.blink,
        event:e ? {id:eventId,part:e.part,seen:e.seen,found:e.found} : null,
        partner:p && {revision:p.revision,activity:p.activity,...(b.leisure?{leisure:true}:{}),
          initiative:take ? p.take(b,b.state==='idle' && !e && !a.hover && !b.leisure?.current) : null}}};
  }
  function command(c) {
    const [op,a,b]=c;
    const p=body.attention.partner;
    switch(op) {
      case 'notice': body.notice(a); break;
      case 'touch': body.touch(a,b); break;
      case 'grab': if(!body.grip) body.grab(a,undefined,b); break;
      case 'release': demo=null; body.release(a); break;
      case 'move': body.move(a); break;
      case 'lift': if(body.grip?.part===a) body.beginLift(a,b); break;
      case 'pin': body.pin(a,b,c[3]); break;
      case 'unpin': body.unpin(a); break;
      case 'unpinAll': body.unpinAll(); break;
      case 'gesture':
        if(body.state==='idle' && !body.attention.event)
          body.gesture={part:a==='nod'?'chest':'rightHand',start:body.time};
        break;
      case 'offer':
        if(!a || body.attention.sees(body,a)) body.offerHand(a ?? undefined);
        break;
      case 'cancelOffer': body.cancelOffer(); break;
      case 'interact': p?.interact(body.time,a); break;
      case 'suspend': p?.suspend(); break;
      case 'demo': {
        if(body.grip || body.lift || body.recovery || body.anchors?.support) break;
        const update=beginDemo(body,a,b);
        if(update) demo={update,start:body.time};
        break;
      }
    }
  }
  return input=>{
    if (!validRequest(input,!!body,!!director)) return {v:1,error:'invalid_request'};
    if (input.op==='init') {
      const jointLimits=input.jointLimits ?? 'engine';
      body=input.trial ? new Body({cameraPartner:true,rig:measuredRig(input.rig),extendedContacts:true,jointLimits})
        : new Body({jointLimits});
      body.attention.hoverReach=input.hoverReach ?? true;
      if(input.idleSeed!==undefined)body.leisure=new Leisure(input.idleSeed,input.stationaryIdle);
      // IDs stay unique for the lifetime of the handle, including resets.
      demo=offerRef=eventRef=null;
      field=null;
      director=input.performance ? new PerformanceDirector() : null;
      performance=null;
      return reply();
    }
    const {commands=[],dt,view,observer,capture=false,partner}=input;
    body.gait=input.gait??'A';
    body.restYaw=input.restYaw;
    if(body.restYaw==null)body.attention.restTurn.reset();
    if(observer!==undefined) body.setObserver(observer,null,view);
    const p=body.attention.partner;
    if(p && partner) {p.enabled=partner.enabled;p.busy=partner.busy;}
    if(p)p.pauseIdle=partner?.pauseIdle===true;
    if(body.leisure){
      p.walkRoom=partner?.walkRoom;
      p.evade=partner?.evade??0;
    }
    if(director && commands.some(([op])=>['touch','grab','pin','gesture','suspend','demo','offer'].includes(op)))
      director.stop();
    for(const c of commands) command(c);
    const samples=capture ? [] : undefined;
    const free=()=>!demo&&!body.lift&&!body.anchors&&!body.recovery&&!body.grip?.rigid;
    const responsive=()=>free()||!!body.anchors?.support||!demo&&!body.recovery&&
      (body.anchors?.acceptsContact||body.lift&&body.grip?.rigid&&!body.lift.rise);
    const suspended=commands.some(([op])=>op==='suspend');
    const surfaces=!suspended&&responsive()?input.surfaces:undefined;
    const measured=surfaces&&(surfaces.left?.length||surfaces.right?.length);
    // A grip or a pin update owns at least one of the player's hands.
    // Legacy senders can submit two palms without identifying the owner.
    // An existing, stationary world pin alone occupies neither hand.
    const ambiguous=input.palms?.left&&input.palms.right&&
      (body.grip||commands.some(([op])=>op==='pin'));
    const support=body.sampleSupport(measured&&!ambiguous?input.palms:null,surfaces,dt);
    if(support){
      // Palm suspension itself uses an anchor controller with zero pins.
      support.balanceTarget=!body.grip&&!body.anchors?.count&&!body.lift&&!body.recovery&&!input.push&&
        !commands.some(c=>['pin','unpin','unpinAll','grab','release','lift','move'].includes(c[0]))?
          input.balanceTarget:undefined;
    }
    if(measured)field??=new ContactField();
    const push=input.push&&free()&&(!body.grip||measured)&&!suspended&&
      !commands.some(([op])=>op==='release')?input.push:undefined;
    if(!responsive()||suspended)body.contactField=field=null;
    let forces=measured?field.prepare(body,surfaces):undefined;
    if(support)forces=forces.filter(f=>!support.pads[f.source]?.active);
    function advanceContacts(b){
      if(support&&free())b.carry(support);
      if(!responsive()){b.contactField=field=null;return;}
      if(!field)return;
      if(!field.step(b,forces))field=null;
      b.contactField=field;
    }
    body.advance(dt,capture ? b=>samples.push({...frameOf(b),attention:{event:!!b.attention.event}}) : undefined,
      demo ? b=>{if(demo && !demo.update(b.time-demo.start)) demo=null;} :
        field ? advanceContacts : undefined,push);
    if(field&&!measured)field.report={};
    if(director)performance=director.step(dt,input.performance,body);
    return reply(samples,partner?.take);
  };
}
