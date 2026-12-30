import {canPet} from '../src/performance/sites.mjs';

const affectionate=new Set([
  'touch-rest','touch-caress','touch-comb','touch-backtrack','touch-circle',
  'touch-pause','touch-resume','touch-lift-away','touch-cheek','touch-chin',
  'touch-lips','touch-heart',
]);

// Each cue has a readable first pose and a different settling expression.
// These are independent brow, eye and mouth weights, never baked animations.
export const faces={
  neutral:{},
  soft:{BRW_Joy:.22,EYE_Joy:.13,MTH_Up:.48},
  joy:{BRW_Joy:.62,EYE_Joy:.62,MTH_Joy:.58,MTH_Up:.23},
  grin:{BRW_Fun:.5,EYE_Joy:.7,MTH_Fun:.58,MTH_Joy:.28},
  curious:{BRW_Surprised:.48,EYE_Surprised:.15,MTH_Surprised:.16},
  wow:{BRW_Surprised:.93,EYE_Surprised:.65,MTH_Surprised:.57},
  startle:{BRW_Surprised:.82,EYE_Surprised:.83,MTH_Surprised:.76,MTH_Down:.1},
  shy:{BRW_Sorrow:.39,EYE_Joy:.18,MTH_Up:.37,MTH_Fun:.15},
  relief:{BRW_Sorrow:.35,EYE_Joy:.43,MTH_Up:.5},
  worry:{BRW_Sorrow:.58,EYE_Sorrow:.31,MTH_Down:.5},
  effort:{BRW_Angry:.64,EYE_Angry:.27,MTH_Angry:.51},
  focus:{BRW_Angry:.39,EYE_Angry:.21,MTH_Down:.15},
  annoy:{BRW_Angry:.84,EYE_Angry:.52,MTH_Angry:.22,MTH_Down:.5},
  doubt:{BRW_Sorrow:.36,BRW_Angry:.21,EYE_Sorrow:.23,MTH_Down:.37},
  mischief:{BRW_Angry:.26,BRW_Fun:.28,EYE_Joy:.24,MTH_Up:.68},
  sad:{BRW_Sorrow:.81,EYE_Sorrow:.48,MTH_Sorrow:.48},
  drowsy:{BRW_Sorrow:.35,EYE_Sorrow:.45,MTH_Surprised:.27},
  proud:{BRW_Fun:.32,EYE_Joy:.18,MTH_Up:.64},
  tender:{BRW_Joy:.4,EYE_Joy:.35,MTH_Up:.55,MTH_Fun:.15},
  plead:{BRW_Sorrow:.68,EYE_Surprised:.34,MTH_Surprised:.22}
};

// Seconds, head yaw, pitch, roll, gaze horizontal/vertical and eyelid accent.
// Yaw is signed relative to the stimulus. The eyes start ahead of the neck.
export const beats={
  lipSmile:[1.68,-.13,-.08,.16,-.26,.11,.74],
  heartSmile:[2.12,.07,.18,-.16,.08,.24,.86],
  nod:[1.05,0,.22,0,0,.3,.36], tilt:[1.42,.08,-.045,.42,.36,-.08,.1],
  peek:[1.4,-.25,.13,-.2,.67,.1,.23], recoil:[1,-.16,-.17,.17,.34,0,.6],
  perk:[1.05,.08,-.14,.09,.08,-.23,.1], flinch:[.85,-.2,.12,.21,.16,.21,.85],
  shiver:[1.28,.11,.1,.24,.26,.25,.46], lean:[1.36,.15,.135,-.17,.28,.12,.18],
  duck:[1.1,-.11,.26,.15,.12,-.21,.54], shake:[1.42,.27,.05,.21,.35,0,.26],
  sigh:[1.74,0,.18,.12,0,.35,.67], bounce:[1.13,.03,-.12,.15,.08,-.14,.33],
  chin:[1.3,.1,-.2,.1,.08,-.65,.2], glance:[1.14,.23,.065,.12,.68,.32,.1],
  listen:[1.62,-.14,.052,.47,.34,-.08,.12], hesitate:[1.6,.15,.13,.14,-.48,.33,.3],
  doubleTake:[1.38,.3,-.09,.18,.68,.13,.19], scan:[1.9,.28,.065,.18,.64,.4,.14],
  checkHand:[1.5,.2,.23,.12,.48,.62,.14], shrug:[3.1,-.1,.2,-.18,.1,.32,.3],
  look:[2.4,.24,.04,.07,.56,.08,.14], inspect:[3.4,.31,.10,-.14,.38,.32,.24],
  giggle:[1.6,-.09,.135,.19,.17,.18,.54], brace:[1,-.12,.12,.21,0,.23,.55],
  turnAway:[1.65,-.39,.05,-.24,-.59,.24,.27], reach:[1.3,.15,.04,-.18,.4,.17,.12],
  groom:[2.25,-.18,.08,.33,.17,-.12,.46], dust:[1.55,.16,.37,.16,.21,.78,.35],
  cuff:[2.12,.13,.26,.12,.26,.53,.13], think:[2.55,.08,-.075,-.37,.48,-.45,.19],
  stretch:[4,0,-.24,.18,0,-.27,.68], yawn:[2.62,.06,-.16,.13,0,.15,.94],
  palm:[2,.21,.11,.11,.43,.4,.2]
};

const clamp=x=>Math.min(1,Math.max(0,x));
const ease=x=>(x=clamp(x),x*x*(3-2*x));
const lerp=(a,b,u)=>a+(b-a)*u;
const envelope=(t,a,b,c,d)=>ease((t-a)/(b-a))*(1-ease((t-c)/(d-c)));
const add=(a,b)=>a.map((x,i)=>x+b[i]);
const sub=(a,b)=>a.map((x,i)=>x-b[i]);
const sides=[[1,'left'],[-1,'right']];

// Give an overhead reach a continuous angle through the front of the body.
// atan2 alone jumps by a full turn as a raised forearm passes vertical.
function bend(forward,y){
  const a=Math.atan2(forward,-y);
  return a < -Math.PI/2 ? a+2*Math.PI : a;
}

// Author arm silhouettes in the body frame. Interpolate the two directions
// separately instead of translating the hand through the torso.
export function arm(p,sign,weight,upper,lower){
  if(weight<=0)return;
  const k=sign>0?'left':'right', base=p[k+'Shoulder'], mid=p[k+'Elbow'], end=p[k+'Hand'];
  const c=Math.cos(p.yaw),s=Math.sin(p.yaw);
  const direct=([x,y,z],[out,angle],w)=>{
    const length=Math.hypot(x,y,z), lateral=lerp(x*c-z*s,sign*out*length,w);
    const r=Math.sqrt(Math.max(0,length**2-lateral**2));
    const a=lerp(bend(z*c+x*s,y),angle,w);
    return [lateral*c+r*Math.sin(a)*s,-r*Math.cos(a),r*Math.sin(a)*c-lateral*s];
  };
  const elbow=p[k+'Elbow']=add(base,direct(sub(mid,base),upper,weight));
  p[k+'Hand']=add(elbow,direct(sub(end,mid),lower,lerp(weight,ease(weight),.3)));
}

function gesture(p,id,beat,u,side,level){
  const w=level*envelope(u,.045,.39,.57,1);
  const arc=Math.sin(2*Math.PI*u);
  switch(beat){
    case 'groom':arm(p,side,w,[.48,2.13+.12*arc],[-.69,3.37-.21*arc]);break;
    case 'dust':{
      // Draw the wrist up and out, pat down towards the cloth twice.
      // The second lift is smaller and the hand trails the elbow.
      const lift=envelope(u,.04,.22,.24,.36)+.78*envelope(u,.36,.48,.51,.65);
      const hand=envelope(u,.06,.24,.26,.37)+.78*envelope(u,.37,.50,.53,.66);
      arm(p,side,level*envelope(u,.04,.23,.71,.98),
        [.33+.11*lift,.10+.29*lift],[-.28+.09*hand,.48+.81*hand]);
      break;
    }
    case 'cuff':
      // Present the wrist first, then brush it with the other fingertips.
      arm(p,side,w,[.24,.30],[-.38,1.76]);
      arm(p,-side,level*envelope(u,.12,.42,.56,.88),[-.29,.25],
        [-.81-.045*Math.sin(5*Math.PI*u),1.88+.10*Math.sin(5*Math.PI*u)]);break;
    case 'think':arm(p,side,w,[-.09,.44],[-.26,2.78]);break;
    case 'yawn':arm(p,side,w,[-.13,1.05],[-.48,3.23]);break;
    case 'palm':arm(p,side,w,[.34,.78],[-.22,2.45]);break;
    case 'stretch':
      arm(p,side,w,[.58,2.65],[-.24,3.07]);
      arm(p,-side,level*envelope(u,.12,.46,.55,.96),[.72,2.57],[.09,2.9]);break;
  }
  if(id==='breather')arm(p,side,w,[.19,.53],[-.69,2.96]);
  if(id==='near-miss')arm(p,side,w,[.26,.32],[.14,1.08]);
}

function direction(s,id){
  const i=s.interaction;
  if(id==='set-down'){
    const move=s.events?.find(e=>e.type==='placed');
    const yaw=(s.view?.bearing??0)-(s.frame.pose?.yaw??0);
    return Math.sign(Math.abs(move?.x)>5 ? -move.x*Math.cos(yaw) : Math.sin(yaw))||1;
  }
  const recent=id==='sleeve'||id==='near-miss' ? s.presencePart : null;
  const part=recent ?? i.press?.part ?? i.hover ?? s.frame.grip?.part ?? s.scene.offer?.part ??
    i.tap?.part ?? s.scene.attention?.event?.part ?? '';
  return part.startsWith('right')?-1:part.startsWith('left')?1:Math.sign(i.press?.side??i.tapSide)||1;
}

// Retire only the previous display gesture. Keep the live simulation's
// shoulder, segment lengths, support and heading throughout the transition.
function retire({pose,base,t,weights,free},skipArms=false){
  const limbs=[];
  let duration=.20;
  if(free && !skipArms)for(const [side,k] of sides){
    const shoulder=k+'Shoulder', elbow=k+'Elbow', hand=k+'Hand';
    if(pose[elbow]===base[elbow] && pose[hand]===base[hand])continue;
    const c=Math.cos(pose.yaw),s=Math.sin(pose.yaw);
    const angles=([x,y,z])=>[side*(x*c-z*s)/Math.max(1e-6,Math.hypot(x,y,z)),bend(z*c+x*s,y)];
    const upper=angles(sub(pose[elbow],pose[shoulder]));
    const lower=angles(sub(pose[hand],pose[elbow]));
    const dy=pose[shoulder][1]-base[shoulder][1];
    const reach=Math.max(Math.hypot(...sub(pose[hand],base[hand])),Math.hypot(...sub(pose[elbow],base[elbow])));
    duration=Math.max(duration,.16+Math.min(.64,reach*.79));
    limbs.push({side,k,dy,upper,lower});
  }
  return {pose,base,t,weights,free,limbs,duration};
}

function settle(from,base,out,age){
  const p={...out.pose,gaze:{...out.pose.gaze}};
  const face=ease(age/.20);
  const weights={...out.weights};
  if(face<1){
    for(const key of Object.keys(weights))weights[key]*=face;
    for(const [key,v] of Object.entries(from.weights))weights[key]=(weights[key]??0)+v*(1-face);
    if(from.free && !base.expression){
      for(const key of ['headYaw','headPitch','roll']){
        const old=(from.pose[key]??0)-(from.base[key]??0);
        p[key]=lerp((base[key]??0)+old,p[key]??0,face);
      }
      for(const key of ['x','y','blink'])p.gaze[key]=lerp(from.pose.gaze[key],p.gaze[key],face);
      p.gaze.blink=Math.max(base.gaze.blink,p.gaze.blink);
    }
  }
  const u=ease(age/from.duration);
  for(const {side,k,dy,upper,lower} of from.limbs){
    const shift=lerp(base[k+'Shoulder'][1]+dy,p[k+'Shoulder'][1],u)-p[k+'Shoulder'][1];
    for(const joint of ['Shoulder','Elbow','Hand'])p[k+joint]=add(p[k+joint],[0,shift,0]);
    arm(p,side,1-u,upper,lower);
  }
  return {pose:p,weights};
}

export class Acting {
  current=null;
  last=new Map();
  active=false;

  get waiting(){return !!this.current?.fingertip?.waiting;}

  // Advance neither the procedural gesture nor its host-sampled track.
  // Facial reactions and balance still use the unmodified scene clock.
  holdPhase(t){
    this.current.start+=t-this.current.lastTime;
  }

  interrupt(){
    if(!this.current)return;
    // A host may already be easing from the displayed arms when an
    // unconfirmed fingertip press outlasts the short decision window.
    const check=this.current.fingertip;
    if(this.previous)this.fade=retire(this.previous,check?.waiting && check.retireArms);
    this.previous=this.current=null;
  }

  play(row,s){
    if(!row || s.t-(this.last.get(row[0])??-Infinity)<.58)return;
    this.interrupt();
    this.last.set(row[0],s.t);
    const side=row[4]==='palm' && s.frame.pose?.headYaw!=null
      ? Math.sign(Math.sin(s.frame.pose.headYaw-s.frame.pose.yaw))||1 : direction(s,row[0]);
    this.current={row,start:s.t,side};
  }

  update(pose,s){
    const {frame,interaction}=s;
    const supported=!!(pose.rigid||pose.ragdoll||pose.support||pose.brace||frame.recovery||pose.seated||
      pose.leftSupport||pose.rightSupport||pose.leftBrace||pose.rightBrace);
    // A display-only grooming smile is carried on a zero-weight offer.
    const offering=frame.pose?.offer || (pose.offer && pose.offer.weight!==0);
    const free=!supported && frame.state==='idle' && !frame.grip && !offering && !pose.held && !pose.invitation;
    const warm=this.current?.row[4]==='lipSmile'||this.current?.row[4]==='heartSmile';
    if(warm && (!free || interaction.fear || interaction.press?.moved))this.interrupt();
    const inspecting=pose.gaze.phase==='checkHand' || s.scene?.attention?.partner?.activity==='check_hand';
    // A spontaneous palm check can wait for the second pat. A real grip
    // or loss of support always interrupts, even mid-stroke.
    const brushing=this.current?.arms && this.current.row[4]==='dust';
    const petting=!!(interaction.press && canPet(interaction.press) && !interaction.press.grabbed && !interaction.press.locked);
    const canAct=free && (!interaction.active || this.waiting || petting) && (!inspecting || brushing);
    // A new physical owner always takes the limbs immediately. In particular
    // an interrupted stretch must never restart after a quick grab/release.
    if(this.current?.arms && !canAct)this.interrupt();
    // A timeout arrives before the SDK has finished lowering the offered hand.
    // A late grip or another owner cancels the shrug even during this wait.
    if(this.current?.row[0]==='offer-expired'){
      if(interaction.active || frame.grip || supported || inspecting ||
         (frame.state!=='offer' && frame.state!=='idle'))this.interrupt();
      else if(canAct && !s.scene?.offer && !pose.expression){
        this.current.arms=true;
        this.current.released??=s.t;
      }
    }
    if(this.current){
      this.current.arms??=!warm && canAct && !pose.expression;
      this.current.sdkHand??=inspecting && this.current.row[4]==='palm';
    }
    if(this.fade && (s.t-this.fade.t>=this.fade.duration || this.fade.free!==free))this.fade=null;
    // A renderer with a later animation pass may own the return from the
    // visible pose. Keep the facial release, but never lower the arms twice.
    if(this.fade && interaction.retireArms===true){
      this.fade.limbs=[];
      this.fade.duration=.20;
    }
    let out=this.sample(pose,s,supported,free);
    if(this.fade)out=settle(this.fade,pose,out,s.t-this.fade.t);
    this.previous=this.current ? {...out,base:pose,t:s.t,free} : null;
    this.active=!!(this.current||this.fade);
    return out;
  }

  sample(pose,s,supported,free){
    const empty={pose,weights:{}};
    if(!this.current)return empty;
    const {row,start,side}=this.current;
    const [id,,,first,beat,last]=row;
    const [length,yaw,pitch,roll,x,y,lids]=beats[beat];
    const elapsed=s.t-start, u=elapsed/length;
    if(u>=1){this.current=null;return empty;}
    const {frame,interaction}=s;
    const constrained=supported || !!frame.grip;
    const tracking=['contact','offerHand','path','approach','checkHand'].includes(pose.gaze.phase)?1:0;
    // Do not switch amplitudes in a single frame as the SDK looks back up.
    const dt=Math.max(0,s.t-(this.current.lastTime??s.t));
    this.current.lastTime=s.t;
    const focus=this.current.focus=lerp(this.current.focus??tracking,tracking,1-Math.exp(-dt*10));
    const aff=affectionate.has(id);
    const level=aff ? (constrained ? .45 : .82) : lerp(constrained ? .35 : .66,.23,focus);
    const firstWeight=envelope(u,0,.11,.31,.56);
    const finalWeight=envelope(u,.32,.58,.72,1);
    const weights={};
    // Lead changes with the eyebrows. Let the mouth finish a fraction later.
    for(const [mood,weight] of [[first,firstWeight],[last,finalWeight]]){
      for(const [key,amount] of Object.entries(faces[mood])){
        const lag=key.startsWith('MTH')?ease(elapsed/.16):1;
        weights[key]=(weights[key]??0)+amount*weight*lag*(pose.expression ? .40 : .84);
      }
    }
    // The SDK already raises the wrist and aims at the moving hand.
    if(this.current.sdkHand)return {pose,weights};
    const p={...pose,gaze:{...pose.gaze}};
    const eyes=envelope(u,0,.075,.30,.58);
    const turn=envelope(u,.056,.24,.42,.86);
    const answer=envelope(u,.48,.62,.72,.98);
    const accent=turn-.14*envelope(u,0,.045,.06,.12)-.12*answer;
    let pan=accent, lift=accent;
    if(beat==='doubleTake')pan=accent-1.6*envelope(u,.28,.42,.51,.69)+.58*answer;
    if(beat==='scan'||beat==='shake'||beat==='shiver')pan=turn*Math.sin(u*Math.PI*({scan:3,shake:6,shiver:12}[beat]));
    if(beat==='giggle'||beat==='bounce'||beat==='nod')lift=accent*(.53-.55*Math.cos(u*Math.PI*(beat==='giggle'?10:6)));
    const eyePan=beat==='look'?envelope(u,0,.09,.48,.74):
      beat==='inspect'?envelope(u,.05,.19,.74,.94):
      ['doubleTake','scan','shake','shiver'].includes(beat)?pan:eyes;
    p.gaze.x=lerp(p.gaze.x,side*x*Math.sign(eyePan),clamp(Math.abs(eyePan)*level*.78));
    p.gaze.y=lerp(p.gaze.y,y,eyes*level*.77);
    const blink=['sigh','stretch','yawn','giggle'].includes(beat)
      ? envelope(u,.14,.26,.51,.7)
      : aff && ['lean','tilt','duck'].includes(beat)
        ? envelope(u,.10,.24,.55,.82)
        : envelope(elapsed,0,.05,.063,.155);
    if(!pose.expression)p.gaze.blink=Math.max(p.gaze.blink,lids*blink*level);
    if(free && !pose.expression && (beat==='lipSmile'||beat==='heartSmile')){
      const lips=beat==='lipSmile';
      const soften=lips?envelope(elapsed,.035,.11,.14,.24):envelope(u,.06,.21,.33,.54);
      const meet=envelope(u,.34,.54,.76,1);
      p.gaze.blink=Math.max(p.gaze.blink,lids*soften);
      p.gaze.x=lerp(p.gaze.x,0,.88*meet);
      p.gaze.y=lerp(p.gaze.y,-.1,.86*meet);
      p.headPitch=lerp(p.headPitch,lips?-.045:.13,.68*turn);
      p.headPitch=lerp(p.headPitch,-.05,.73*answer);
      if(lips){
        const surprise=.42*envelope(elapsed,0,.08,.14,.31);
        weights.MTH_Surprised=Math.max(weights.MTH_Surprised??0,surprise)*(1-ease((elapsed-.16)/.16));
        if(surprise>0)p.expression={oh:surprise};
      }
      weights.MTH_Up=(weights.MTH_Up??0)+.19*meet;
      weights.BRW_Joy=(weights.BRW_Joy??0)+.27*meet;
    }
    if(beat==='yawn')weights.MTH_Surprised=.63*envelope(u,.15,.36,.56,.76);
    if(!supported && !pose.expression){
      const strength=aff ? (!free ? .35 : .78) : lerp(!free ? .21 : interaction.press?.stroke ? .35 : .67,.21,focus);
      // Never compound an already large SDK head turn or downwards glance.
      const room=(base,amount,max)=>amount*clamp((max-Math.sign(amount)*base)/Math.max(.08,Math.abs(amount)));
      p.headYaw+=room(Math.atan2(Math.sin(p.headYaw-p.yaw),Math.cos(p.headYaw-p.yaw)),side*yaw*pan*strength,.94);
      p.headPitch+=room(p.headPitch,pitch*lift*strength,.54);
      p.roll=(p.roll??0)+room(p.roll??0,side*roll*pan*strength,.44);
      if(this.current.arms){
        gesture(p,id,beat,u,side,1);
        if(beat==='dust'){
          const look=envelope(u,.035,.22,.67,.94);
          p.headPitch=lerp(p.headPitch,.39,look);
          p.gaze.y=lerp(p.gaze.y,.76,look);
          p.gaze.x=lerp(p.gaze.x,side*.24,look);
        }
        if(beat==='inspect'){
          // The captured hand pauses below eye level and slightly inside the
          // head turn. Keep looking down through the pause, then lead it home.
          const focus=envelope(u,.035,.20,.71,.92);
          p.headPitch=lerp(p.headPitch,.36,focus);
          p.gaze.y=lerp(p.gaze.y,.46,focus);
          p.gaze.x=lerp(p.gaze.x,-side*.14,focus);
        }
        if(beat==='palm'||beat==='think'||beat==='stretch'){
          const focus=envelope(u,.08,.33,.64,.96);
          const target=beat==='palm' ? side*.39 : 0;
          p.headYaw+=Math.atan2(Math.sin(p.yaw+target-p.headYaw),Math.cos(p.yaw+target-p.headYaw))*focus;
          p.headPitch=lerp(p.headPitch,beat==='palm' ? .22 : beat==='think' ? .04 : -.24,focus);
          p.gaze.x=lerp(p.gaze.x,beat==='palm' ? side*.28 : 0,focus);
        }
        const check=this.current.fingertip;
        if(check && s.t-check.t<.61){
          // This contact belongs to the raised display hand. The solver's
          // unheld hand is still beside the hip and would draw the eyes down.
          const age=s.t-check.t, sign=check.part==='leftHand'?1:-1;
          const glance=envelope(age,0,.08,.23,.52);
          const follow=envelope(age,.07,.21,.30,.61);
          const aim=1-ease((age-.32)/.20);
          p.gaze.x=lerp(p.gaze.x,sign*.48*glance,aim);
          p.gaze.y=lerp(p.gaze.y,-.18-.10*glance,aim);
          p.gaze.blink=Math.max(pose.gaze.blink,p.gaze.blink*(1-glance));
          p.headYaw+=sign*.14*follow;
          if(follow>0)weights.BRW_Surprised=.34*follow;
        }
        // Secondary movement travels from collar to wrist, with a slower
        // release than the face. Leave both legs and every planted point alone.
        const pulse=beat==='shrug' ? .026 : beat==='giggle' ? .012 : beat==='stretch' ? .03 : .005;
        for(const sign of [-1,1]){
          const k=sign===1?'left':'right';
          const delayed=envelope(u,sign===side ? .05 : .09,.27,.43,.87);
          const dy=pulse*(beat==='giggle'?lift:delayed)*(sign===side?1:.66);
          for(const joint of ['Shoulder','Elbow','Hand'])p[k+joint]=add(p[k+joint],[0,dy,0]);
        }
      }
    }
    return {pose:p,weights};
  }
}
