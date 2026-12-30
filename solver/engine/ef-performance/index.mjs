import {IdleMotion} from '../src/performance/idle-motion.mjs';
import {Reactions} from '../src/performance/reactions.mjs';
import {Performance} from './performance.mjs';
import {PortraitMotion} from '../src/performance/portrait.mjs';
import {PerformanceDirector} from '../src/performance/director.mjs';
import {accent} from '../src/performance/accent.mjs';
import {baseFrame,validStep,contactSample} from '../src/performance/request.mjs';
export {protestMotion,protestDuration} from '../src/performance/protest-motion.mjs';
const blushByZone=new Map(Object.entries({chest:.78,cheek:.46,belly:.31,waist:.35,lips:.48,neck:.28}));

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
  cheeks=new PerformanceDirector();
  portrait=new PortraitMotion();
  time=-Infinity;
  blush=0;
  warmUntil=-Infinity;

  step(r){
    const {dt,action,events=[],commands=[]}=r;
    const frame=baseFrame(snapshot(r.frame));
    const t=this.time=frame.time,now=r.now??t*1000;
    const interaction=snapshot(r.interaction??{});
    const cancel=events.some(e=>e.type==='suspend'||e.type==='cancel');
    if(cancel){
      interaction.press=interaction.tap=null;
      this.cheeks.stop();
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
    const response=this.reactions.update(scene,rest,interaction,view,now,dt);
    const {guarded,pet}=this.reactions;
    const sample={t,dt,now,frame,scene,interaction,commands,events,action,view,guarded,pet};
    const out=this.player.step(sample,response);
    const fx=this.portrait.layer(out,sample,this.player);
    const caress=this.player.caress;
    const blocked=cancel || interaction.fear || guarded || this.portrait.blocked || frame.anchors?.length;
    if(blocked){
      this.warmUntil=-Infinity;
      this.blush=0;
    }else{
      if(['touch-heart','touch-lips','touch-cheek'].includes(out.cue))this.warmUntil=t+.82;
      const strength=blushByZone.get(caress.site?.zone)??0;
      const target=Math.max(t<this.warmUntil ? .54 : 0,.37*pet,
        strength*caress.weight,.46*(fx?.squint??0),.52*(fx?.rub??0));
      this.blush+=(target-this.blush)*-Math.expm1(-dt*(target>this.blush?4.2:2.6));
      if(this.blush<.001)this.blush=0;
    }
    const targetOffset=blocked?null:caress.offset();
    if(blocked || interaction.press?.grabbed || interaction.press?.locked)this.chestOffset=null;
    else if(targetOffset || this.chestOffset){
      const k=-Math.expm1(-dt*(targetOffset?32:17));
      this.chestOffset=(this.chestOffset??[0,0,0,0]).map((v,j)=>v+k*((targetOffset?.[j]??0)-v));
      if(!targetOffset && this.chestOffset.every(v=>Math.abs(v)<.00005))this.chestOffset=null;
    }
    const chestOffset=this.chestOffset;
    const layer=accent(sample,this.player,out.pose);
    const m=this.player.temper;
    const baseFingers=this.player.caress.fingers(this.idle.fingers());
    const fingers=out.fingers?{...baseFingers,...out.fingers}:baseFingers;
    return {v:1,pose:snapshot(out.pose),weights:{...out.weights},cue:out.cue??null,
      fingers,accent:layer,portrait:{fx:snapshot(fx),
        playing:this.portrait.playing,blocked:this.portrait.blocked},
      status:{active:this.player.active || this.portrait.playing || guarded || pet>.02,
        ...(this.player.pauseIdle?{pauseIdle:true}:{}),
        guarded,pet,blush:this.blush,...(chestOffset?{chestOffset:[...chestOffset]}:{}),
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
