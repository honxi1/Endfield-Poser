import {onHand} from '../performance/sites.mjs';

// The scene's attention clock decides when it has been quiet. Only a real
// contact starts a new quiet period. A timeout is not another invitation.
export class Invitation {
  constructor({hoverMs=1100}={}) {
    this.hoverMs=hoverMs;
  }
  hover = null;
  preferred = null;
  next = 0;
  invited = false;
  lastAutomatic = '';
  nextGlance = 0;

  step(input, interaction, scene, commands, guarded, pauseIdle=false) {
    const {now, action, invite, proactive} = input;
    const touched = commands.some(([op]) => op === 'touch' || op === 'grab');
    const suspended = input.events.some(event => event.type === 'suspend') || commands.some(c=>c[0]==='suspend');
    const explicit = commands.some(c=>c[0]==='offer');
    const cancel = commands.some(c=>c[0]==='cancelOffer');
    if (touched || suspended) {
      this.invited = false;
      if (!commands.some(c=>c[0]==='interact') && commands.length<128) commands.push(['interact', false]);
      const zone=interaction.press?.zone ?? interaction.tap?.zone;
      const hand = commands.find(([op,part]) => op === 'grab' && onHand(part,zone));
      if (hand) this.preferred = hand[1];
    }
    const disabled = this.lastAutomatic === 'quiet' ? !proactive :
      this.lastAutomatic === 'hover' && !invite;
    if (suspended || (!explicit && !cancel && disabled && scene.offer && !scene.offer.outcome)) {
      if (!cancel && commands.length<128) commands.push(['cancelOffer']);
      this.lastAutomatic = '';
      this.hover = null;
    }
    // Do not bank a hover while the hands are busy. Start timing it again
    // after the gesture and its quiet interval, even if the pointer stayed.
    const hovered = invite && !pauseIdle && !guarded && !suspended && !explicit && !cancel && onHand(interaction.hover,interaction.surface?.zone)
      ? interaction.hover : null;
    if (hovered !== this.hover) {
      this.hover = hovered;
      this.since = now;
    }
    const available = !action && !interaction.active && !interaction.press && !touched && !guarded &&
      !suspended && !explicit && !cancel && commands.length<128;
    const allowed = !pauseIdle && available && scene.canOffer && scene.attention?.visible && now >= this.next;
    const quiet = scene.attention?.partner?.initiative === 'quiet';
    const nearby = !!hovered && now - this.since >= this.hoverMs;
    if (allowed && (nearby || (proactive && !this.invited && quiet && !interaction.hover))) {
      this.invited = true;
      this.lastAutomatic = nearby ? 'hover' : 'quiet';
      commands.push(['offer',nearby ? hovered : this.preferred]);
      this.since = Infinity;
      this.next = now + 15000;
    }
    if ((action === 'offer' || explicit) && !suspended && !cancel && (explicit || commands.length<128)) {
      this.invited = true;
      this.lastAutomatic = '';
      if (!explicit) commands.push(['offer',this.preferred ?? 'leftHand']);
      this.next = now + 15000;
    }
    // Leave more time between glances on the desktop. A gesture does not
    // reset the partner's quiet clock the way physical contact does.
    const activity=scene.attention?.partner?.activity;
    if(!scene.attention?.partner?.leisure && (activity==='check_hand'||activity==='look_around'))this.nextGlance=now+6000;
    return {enabled:!!proactive,busy:!available,take:!!proactive&&!this.invited&&available&&!pauseIdle,
      pauseIdle:pauseIdle||now<this.nextGlance};
  }
}

// Distances are in projected metres. Measure both pointer samples against
// the same torso so that breathing or walking past a parked mouse is safe.
export class Avoidance {
  constructor(){ this.reset(); }
  reset(){
    this.previous=null;
    this.started=this.closing=0;
    this.side=this.speed=this.until=this.next=this.pressure=this.last=0;
    this.fear=this.disgust=this.evade=0;
    this.phase='';
  }
  step(input,center,dt,blocked){
    const {now,pointer,scale,walkRoom}=input;
    if(!input.fear || !pointer || !center || !(scale>0) || blocked){
      this.reset();
      return;
    }
    const prev=this.previous;
    if(!prev || Math.abs(prev.scale-scale)>scale*.01 || now-prev.now>250 || now<prev.now){
      this.reset();
      this.previous={pointer:[...pointer],scale,now};
      return;
    }
    this.previous={pointer:[...pointer],scale,now};
    const distance=([x,y])=>Math.hypot((x-center[0])/scale,
      Math.max(0,Math.abs((y-center[1])/scale)-.35));
    const d=distance(pointer);
    const dx=(pointer[0]-center[0])/scale;
    const closer=distance(prev.pointer)-d;
    // Ignore hand tremor. A chase takes more travel than a single
    // approach from the edge of the detection area to its centre.
    this.closing=d<.53?Math.max(0,this.closing+closer):0;
    const approach=this.closing>.026 && closer>.001;
    if(now-this.last>550)this.pressure=Math.max(0,this.pressure-dt*.65);
    if(approach){
      const travel=this.closing;
      this.closing=0;
      this.last=now;
      const away=-Math.sign(dx)||Math.sign(pointer[0]-prev.pointer[0])||1;
      if(now>=this.next && now>=this.until){
        this.side=away;
        this.speed=.54;
        this.until=now+420;
        this.next=now+850;
        this.started=now;
      }
      if(away===this.side){
        this.pressure=Math.min(1.6,this.pressure+Math.min(.09,travel));
        if(this.pressure>.56 && now-this.started>=260 && this.speed<1 && now<this.next){
          this.speed=1.55;
          this.until=now+790;
          this.next=this.until+430;
        }
      }
    }
    const moving=now<this.until;
    const room=walkRoom?.[this.side>0?1:0]??Infinity;
    this.evade=moving?this.side*Math.min(this.speed,room*5):0;
    const upset=input.aversion && this.pressure>.75 && now-this.last<1900;
    this.fear+=(Number(moving)-this.fear)*(1-Math.exp(-dt*(moving?13:4)));
    this.disgust=input.aversion?this.disgust+(Number(upset)-this.disgust)*(1-Math.exp(-dt*6)):0;
    this.phase=moving?(room<.05?'corner':this.speed>1?'run':'dodge'):
      this.disgust>.04?'disgust':this.fear>.04?'settle':'';
  }
  apply(acted){
    return applyAvoidance(acted,this);
  }
}

// Keep recorded input free of live state and reusable across renderers.
export function applyAvoidance(acted,state) {
  if(!state?.phase)return acted;
  const a=state.disgust, f=state.fear*(1-a);
  const weights={...acted.weights};
  for(const key in weights)weights[key]*=1-Math.max(a,f);
  const emotion={BRW_Sorrow:.78*f,EYE_Surprised:.58*f,BRW_Angry:.84*a,
    EYE_Angry:.57*a,MTH_Down:.55*f+.68*a};
  for(const [key,value] of Object.entries(emotion))weights[key]=(weights[key]??0)+value;
  acted.weights=weights;
  const pose=acted.pose;
  acted.pose={...pose,headYaw:pose.headYaw+state.side*(.39*a-.16*f),
    headPitch:pose.headPitch+.10*f-.07*a,roll:pose.roll+state.side*.055*f};
  return acted;
}

// One controller per actor. Call before submitting the next scene step.
// A caller that already has a dialogue partner can pass its admission flags.
// Only the existing command queue is modified, never the previous scene.
export function createPartnerInput(options) {
  const invitation=new Invitation(options), avoidance=new Avoidance();
  return {
    step(input) {
      const {commands,scene,interaction={},events=[],dt,partner,action,walkRoom,bearing}=input;
      const frame=scene.frame, status=input.status??{};
      const lost=events.some(e=>e.type==='cancel'||e.type==='suspend');
      const reserved=commands.some(([op])=>['gesture','demo','cancelOffer','suspend','pin','lift'].includes(op));
      const active=!!(interaction.active || interaction.press);
      const guarded=!!(status.guarded || status.pet>.02 || status.wary);
      const free=!active && !action && !lost && !reserved && !input.portraitPlaying &&
        !status.guarded && status.protest==null && !frame.anchors?.length && !scene.demo;
      const blocked=!!(guarded || input.portraitPlaying || scene.turning || partner?.busy ||
        lost || reserved || frame.grip || frame.recovery || frame.anchors?.length || scene.demo);
      const enabled=!!(input.proactive && partner?.enabled!==false);
      const wait=!!(status.pauseIdle || partner?.pauseIdle);
      const priorTouch=commands.some(([op])=>op==='touch'||op==='grab'||op==='offer');
      // The host may throttle a frame to a second while simulating only 100 ms.
      // Keep dodge duration and pressure on the body's clock. Hover and hold
      // remain wall-clock gestures. Leave and cancel always break a pursuit.
      if (events.some(e=>e.type==='leave')) avoidance.reset();
      const now=Number.isFinite(frame.time)?frame.time*1000:input.now;
      avoidance.step({...input,now},input.center,dt,!free || blocked || priorTouch || !!scene.offer ||
        !['idle','settle'].includes(frame.state));
      const next=invitation.step({...input,events,proactive:enabled},interaction,scene,commands,
        blocked || !!avoidance.phase,wait);
      if (partner) next.take=next.take && partner.take===true;
      if (walkRoom) next.walkRoom=[...walkRoom];
      if (avoidance.phase) next.evade=avoidance.evade;
      if (commands.length<128 && !lost && !reserved && (action==='wave'||action==='nod'||action==='greet'))
        commands.push(['gesture',action==='nod'?'nod':'wave']);
      const {phase,side,evade,fear,disgust}=avoidance;
      return {partner:next,restYaw:free?bearing:undefined,avoidance:{phase,side,evade,fear,disgust}};
    }
  };
}
