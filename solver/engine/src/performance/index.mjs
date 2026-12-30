import {IdleMotion} from './idle-motion.mjs';
import {Reactions} from './reactions.mjs';
import {HandTouches} from './hand-touches.mjs';
import {Performance} from './performance.mjs';
import {PortraitMotion} from './portrait.mjs';
import {PerformanceDirector} from './director.mjs';
import {accent} from './accent.mjs';
import {baseFrame,validStep,contactSample} from './request.mjs';
export {protestMotion,protestDuration} from './protest-motion.mjs';
const blushByZone=new Map(Object.entries({cheek:.46,belly:.31,waist:.35,neck:.28}));

// Some hosts reuse their joint buffers immediately after a step. Keep neither
// those buffers nor mutable references to the actor's previous blending pose.
function snapshot(value){
  if(value==null || typeof value!=='object')return value;
  if(Array.isArray(value))return value.map(snapshot);
  const out={...value};
  for(const key of Object.keys(out))out[key]=snapshot(out[key]);
  return out;
}

class Player {
  constructor(random){
    this.player=new Performance(random);
  }
  idle=new IdleMotion();
  reactions=new Reactions();
  hands=new HandTouches();
  cheeks=new PerformanceDirector();
  portrait=new PortraitMotion();
  time=-Infinity;
  blush=0;
  cheekUntil=-Infinity;

  step(r){
    const {dt,action,events=[],commands=[]}=r;
    const frame=baseFrame(snapshot(r.frame));
    const t=this.time=frame.time,now=r.now??t*1000;
    const interaction=snapshot(r.interaction??{});
    const cancel=events.some(e=>e.type==='suspend'||e.type==='cancel');
    if(cancel){
      this.cancelledSince=interaction.press?.since??this.press?.since;
      interaction.press=interaction.tap=null;
      this.cheeks.stop();
    }else if(this.cancelledSince!=null){
      // A queued sample from the previous press may arrive after focus loss.
      // A real down or a changed timestamp starts a new contact.
      if(interaction.press?.since===this.cancelledSince && !events.some(e=>e.type==='down')){
        interaction.press=null;
      }else this.cancelledSince=null;
    }
    this.press=interaction.press=contactSample(this.press,interaction.press);
    this.tap=interaction.tap=contactSample(this.tap,interaction.tap);
    interaction.active=!!this.press;
    const view={...r.view,scale:r.view?.scale??1,bearing:r.view?.bearing??0,
      project:part=>r.view?.points?.[part]??null};
    const scene={...snapshot(r.scene??{}),frame};
    scene.performance=cancel?null:this.cheeks.step(dt,r.contact??{},scene.lift?{...frame,lift:true}:frame);
    const engaged=interaction.active || !!interaction.hover || !!scene.attention?.event || !!scene.turning;
    const rest=this.idle.update(frame,dt,engaged);
    // The same direct head touch can also own the primary pointer. Count
    // that stroke once while preserving all ordinary mouse and ray input.
    const zone=interaction.press?.zone;
    const direct=(zone==='hair'||zone==='forehead')&&interaction.touches?.some(t=>t.zone===zone);
    const response=this.reactions.update(scene,rest,direct?{...interaction,press:null}:interaction,view,now,dt);
    const {guarded}=this.reactions;
    const sample={t,dt,now,frame,scene,interaction,commands,events,action,view,guarded,pet:this.reactions.pet};
    const out=this.player.step(sample,response);
    const fx=this.portrait.layer(out,sample,this.player);
    const directPet=this.hands.apply(out,sample);
    this.player.mood.directStroke(out,directPet,dt);
    const pet=Math.max(this.reactions.pet,directPet);
    const caress=this.player.caress;
    const blocked=cancel || interaction.fear || guarded || this.portrait.blocked || frame.anchors?.length;
    if(blocked){
      this.cheekUntil=-Infinity;
      this.blush=0;
    }else{
      if(out.cue==='touch-cheek')this.cheekUntil=t+.82;
      const strength=blushByZone.get(caress.site?.zone)??0;
      const target=Math.max(t<this.cheekUntil ? .54 : 0,.37*pet,.46*this.hands.cheek,
        strength*caress.weight,.46*(fx?.squint??0),.52*(fx?.rub??0));
      this.blush+=(target-this.blush)*-Math.expm1(-dt*(target>this.blush?4.2:2.6));
      if(this.blush<.001)this.blush=0;
    }
    const layer=accent(sample,this.player,out.pose);
    const m=this.player.temper;
    const baseFingers=this.player.caress.fingers(this.idle.fingers());
    const fingers=out.fingers?{...baseFingers,...out.fingers}:baseFingers;
    return {v:1,pose:snapshot(out.pose),weights:{...out.weights},cue:out.cue??null,
      fingers,accent:layer,portrait:{fx:snapshot(fx),
        playing:this.portrait.playing,blocked:this.portrait.blocked},
      status:{active:this.player.active || this.portrait.playing || guarded || pet>.02 || this.hands.active,
        ...(this.player.pauseIdle?{pauseIdle:true}:{}),
        guarded,pet,blush:this.blush,
        wary:m.guarded,anger:m.anger,effort:m.effort?.weight??0,
        protest:m.protest?.age??null,mood:this.player.mood.snapshot()}};
  }
}

// One instance per actor. No scene graph, input device or renderer is owned
// by this module. All calls use the same data contract as the native ABI.
export function createPerformance({random=Math.random}={}){
  let source=random,player=new Player(source);
  return request=>{
    const invalid=()=>({v:1,error:'invalid_request'});
    if(request?.v!==1)return invalid();
    if(request.op==='reset'){
      if(request.seed!==undefined){
        let seed=request.seed;
        if(!Number.isInteger(seed) || seed<0 || seed>0xffffffff)return invalid();
        source=()=>((seed=Math.imul(seed,1664525)+1013904223)>>>0)/4294967296;
      } else source=random;
      player=new Player(source);
      return {v:1,ok:true};
    }
    if(request.op!=='step' || !validStep(request))return invalid();
    const reset=request.action==='reset' || request.events?.some(e=>e.type==='suspend');
    if(reset)player=new Player(source);
    else if(request.frame.time<player.time)return invalid();
    return player.step(request);
  };
}
