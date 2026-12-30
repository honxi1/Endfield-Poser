import {Touch,touch} from './touch.mjs';
import {BodyCaress} from './caress.mjs';
import {incline} from '../src/performance/portrait.mjs';
import {Presence,presence} from '../src/performance/presence.mjs';
import {Balance,balance} from '../src/performance/balance.mjs';
import {Companionship,companionship} from '../src/performance/companionship.mjs';
import {Acting,arm,beats} from './acting.mjs';
import {ContactMotion} from '../src/performance/contact-motion.mjs';
import {Temper,consequences,stable} from '../src/performance/temper.mjs';
import {resistMotion} from '../src/performance/resist-motion.mjs';
import {Mood} from './mood.mjs';

export const groups=[['受力与情绪',[...consequences,...touch]],['陪伴与牵引',companionship],
  ['平衡与恢复',balance],['注意力与日常',presence]];
export const catalog=new Map(groups.flatMap(([,rows])=>rows.map(row=>[row[0],row])));

function pinnedSet(frame,pose){
  const out=new Set();
  if(frame.grip?.part)out.add(frame.grip.part);
  if(pose.held)out.add(pose.held);
  if(pose.rigid?.part)out.add(pose.rigid.part);
  for(const a of frame.anchors??[])out.add(a.part);
  return out;
}

// Only self-directed gestures reserve time. A pointer press, explicit
// command or change of physical support always goes through immediately.
const autonomous=new Set(['stretch','think','yawn','breather','fix-hair','sleeve',
  'dust-off','near-miss','offer-expired']);

// Keep the live beat at its current phase while a fingertip contact is
// still a possible tap. Nothing is queued. Once the arms start coming down
// or the gesture loses ownership there is no continuation to restore.
function acknowledgeTap(actor,s,cue){
  const a=actor.current;
  if(!a?.arms || a.row[0]!=='stretch' || s.t-a.lastTime>.15)return false;
  const phase=(a.lastTime-a.start)/beats.stretch[0];
  if(!(phase>=.2-1e-6 && phase<=.5+1e-6))return false;
  const {press,tap}=s.interaction,hit=press??tap;
  if(hit?.zone!=='fingers' || !['leftHand','rightHand'].includes(hit.part) ||
     hit.moved || hit.locked || hit.grabbed || s.scene.attention?.event?.seen===false ||
     s.commands.some(([op,part])=>op==='touch' && part!==hit.part))return false;
  if(press ? cue : cue!=='touch-fingertips')return false;
  const h=a.fingertip??={part:hit.part,t:s.t,since:hit.since,waiting:true,retireArms:s.interaction.retireArms};
  if(!h.waiting || hit.part!==h.part || (press && press.since!==h.since) ||
     s.now-h.since>=320 || s.t-h.t>.4)return false;
  h.waiting=!!press;
  actor.holdPhase(s.t);
  return true;
}

// A contact has a physical anchor, a location on the skin and an intention.
// Keep the small local reflex even when there is no larger social gesture.
export class Performance {
  constructor(random){this.temper=new Temper(random);}

  actor=new Acting();
  contact=new ContactMotion();
  balance=new Balance();
  company=new Companionship();
  touch=new Touch();
  caress=new BodyCaress();
  presence=new Presence();
  mood=new Mood();
  gazeTrack={x:0,y:0,weight:0};
  active=false;
  pauseIdle=false;
  restUntil=-Infinity;
  step(s,pose){
    const {interaction:i,frame}=s;
    const m=this.temper, signal=m.update(s);
    const balance=this.balance.update(s),company=this.company.update(s),touch=this.touch.update(s);
    const presence=this.presence.update(s,this.pauseIdle);
    const protective=touch==='touch-cover'||touch==='touch-rear';
    const free=!m.effort;
    const local=s.scene?.turning || ['contact','pull','flinch','reach','rub','lower','lookBack'].includes(s.scene?.performance?.phase);
    const cue=signal||balance||(!s.guarded && (protective?touch:!local && free&&(company||touch||presence)))||null;
    const check=this.actor.current?.fingertip;
    const contact=s.events.some(e=>e.type==='down') || check?.waiting;
    const cancel=s.guarded || s.scene?.turning || s.events.some(e=>e.type==='cancel'||e.type==='suspend');
    // A grab and release in the same packet also count as a takeover.
    const blocked=(contact || check) && (s.action || !free || local || pose.expression || !stable(frame) ||
      s.commands.some(([op])=>op!=='notice' && op!=='interact' && op!=='touch'));
    const keep=contact && !cancel && !blocked && acknowledgeTap(this.actor,s,cue);
    if(cancel || blocked || (contact && !keep))this.actor.interrupt();
    if(cue && !keep){
      this.actor.play(catalog.get(cue),s);
      this.contact.start(cue,s);
    }
    const out=this.actor.update(pose,s);
    const acting=this.actor.current;
    // Count from the last displayed frame, including the return stroke.
    // A new touch need not wait, and there is no queue of missed gestures.
    const reserved=!!acting?.arms && autonomous.has(acting.row[0]);
    if(this.reserved&&!reserved)this.restUntil=s.t+3;
    this.reserved=reserved;
    this.pauseIdle=reserved||s.t<this.restUntil;
    out.pose=this.contact.update(out.pose,s,out.weights);
    const pinned=pinnedSet(frame,pose);
    const {tap}=i;
    const age=tap?(s.now-tap.since)/1000:Infinity;
    const tapFree=!frame.recovery && !(pose.ragdoll>0) && !frame.grip && !pose.offer &&
      (!tap || !pinned.has(tap.part)) && (frame.state==='idle' || frame.state==='locked');
    if(age<.72 && !s.guarded && free && !this.contact.action && tapFree){
      const p=out.pose={...out.pose,gaze:{...out.pose.gaze}};
      const side=tap.part.startsWith('left')?1:tap.part.startsWith('right')?-1:Math.sign(i.tapSide)||1;
      const sideName=side>0?'left':'right';
      const armFree=!pinned.has(sideName+'Hand') && !pinned.has(sideName+'Elbow') && !pinned.has(sideName+'Shoulder');
      const headFree=!pinned.has('head');
      const a=Math.sin(Math.PI*Math.min(age/.24,1)*.5)*Math.min(1,(.72-age)/.48);
      switch(tap.zone){
        case 'forehead':case 'hair':p.gaze.blink=Math.max(p.gaze.blink,.62*a);if(headFree)p.headPitch+=.09*a;break;
        case 'cheek':if(headFree){p.roll+=side*.115*a;p.headYaw-=side*.07*a;}break;
        case 'chin':if(headFree)p.headPitch-=.09*a;break;
        case 'neck':case 'collar':if(headFree){p.roll+=side*.23*a;p.headPitch+=.09*a;}break;
        case 'belly':
          if(headFree){p.headPitch+=.17*a;p.headYaw+=side*.12*a;}
          p.gaze.y+=.32*a;
          if(!pinned.size && !i.fear && !p.support && !p.brace && !p.seated){
            const flinch=a*Math.max(0,1-age/.44);
            p.gaze.blink=Math.max(p.gaze.blink,.88*flinch);
            incline(p,.05*side*flinch,-.115*flinch);
          }
          break;
        case 'back':
          if(headFree){p.headPitch+=.09*a;p.headYaw+=side*.1*a;}p.gaze.y+=.12*a;break;
        case 'fingers':if(!acting?.fingertip && armFree)arm(p,side,a,[.24,.14],[.12,.76]);break;
        case 'forearm':case 'elbow':if(armFree)arm(p,side,a,[.29,.08],[.08,.48]);break;
        case 'upperArm':case 'shoulder':if(armFree)arm(p,side,a,[.35,-.1],[.06,.31]);break;
        case 'thigh':case 'shin':case 'knee':case 'boot':
          p.gaze.y+=.22*a;if(headFree){p.headPitch+=.11*a;p.headYaw+=side*.09*a;}break;
      }
      p.gaze.y=Math.min(1,p.gaze.y);
      p.headPitch=Math.max(-.54,Math.min(.54,p.headPitch));
    }
    if(m.effort)out.pose=resistMotion(out.pose,frame,m.effort);
    this.caress.apply(out,s,!free || s.guarded || local || !!this.contact.action);
    // All-state face, gaze, and finger channel (active whenever any part is constrained)
    const constrained=!!(pose.ragdoll>0 || pose.rigid || pinned.size>0);
    const track=this.gazeTrack;
    if(!constrained){
      track.x=track.y=track.weight=0;
    }else{
      let gx=0,gy=0,weight=0;
      if(i.cursor && s.view?.project && s.view.scale>0){
        // A display sample contains already-projected [x,y] coordinates.
        // The renderer's eyeCenter() callback never crosses the API boundary.
        const hp=s.view.eyeCenter ?? s.view.project('head');
        if(hp && out.pose?.gaze){
          const dx=(i.cursor.x-hp[0])/(s.view.scale*.85);
          const dy=(i.cursor.y-hp[1])/(s.view.scale*.72);
          const roll=out.pose.roll??0;
          const inv=out.pose.head && out.pose.neck && out.pose.head[1]<out.pose.neck[1];
          const cr=Math.cos(roll), sr=Math.sin(roll);
          let lx=dx*cr+dy*sr, ly=-dx*sr+dy*cr;
          if(inv){lx=-lx; ly=-ly;}
          const relYaw=(out.pose.headYaw??0)-(s.view.bearing??0);
          const facing=Math.max(0,Math.min(1,(Math.cos(relYaw)-.15)/.65));
          gx=Math.max(-.52,Math.min(.52,lx-relYaw*.45))*facing;
          gy=Math.max(-.38,Math.min(.48,ly-(out.pose.headPitch??0)*.35))*facing;
          const alert=(1-.65*(frame.exertion?.fatigue??this.mood.fatigue))*(1-.65*(frame.exertion?.groundReach??0));
          weight=alert*facing;
        }
      }
      // Filter the weighted target and its influence together. A missing
      // projection fades back to the live solver gaze, even on leave.
      const k=-Math.expm1(-9*Math.max(0,Math.min(.1,s.dt??0)));
      track.weight+=(weight-track.weight)*k;
      track.x+=(gx*weight-track.x)*k;
      track.y+=(gy*weight-track.y)*k;
      if(track.weight<1e-5)track.x=track.y=track.weight=0;
      if(track.weight && out.pose.gaze){
        const gaze=out.pose.gaze;
        out.pose={...out.pose,gaze:{...gaze,
          x:(gaze.x??0)*(1-.68*track.weight)+.68*track.x,
          y:(gaze.y??0)*(1-.62*track.weight)+.62*track.y}};
      }
      if(tap && age<.65 && !s.guarded){
        const a=Math.sin(Math.PI*Math.min(age/.2,1)*.5)*Math.min(1,(.65-age)/.45);
        const w=out.weights;
        if(tap.zone==='hair'||tap.zone==='forehead'){
          out.pose={...out.pose,gaze:{...out.pose.gaze,blink:Math.max(out.pose.gaze?.blink??0,.55*a)}};
          w.MTH_Up=Math.max(w.MTH_Up??0,.22*a);
        }else if(tap.zone==='cheek'||tap.zone==='chin'||tap.zone==='lips'){
          w.MTH_Up=Math.max(w.MTH_Up??0,.20*a);
          w.EYE_Squint=Math.max(w.EYE_Squint??0,.25*a);
        }else if(['chest','hips','waist','belly','hipBack'].includes(tap.zone)){
          w.BRW_Surprised=Math.max(w.BRW_Surprised??0,.32*a);
          w.MTH_O=Math.max(w.MTH_O??0,.22*a);
        }
      }
      const ex=frame.exertion;
      if(ex){
        const w=out.weights;
        const fl=ex.flinch??0;
        const lm=ex.loom??0;
        const af=ex.aftermath;
        const afGuard=af?.phase==='guard' ? af.weight : 0;
        const afExhale=af?.phase==='exhale' ? af.weight : 0;
        if(ex.struggle>.02 || fl>.02 || afGuard>.05)w.EYE_Squint=Math.max(w.EYE_Squint??0,Math.min(1,.55*ex.struggle+.65*fl+.30*afGuard));
        if(fl>.02 || lm>.05 || (ex.floorBrace??0)>.05)w.BRW_Surprised=Math.max(w.BRW_Surprised??0,Math.min(1,.78*fl+.45*(ex.floorBrace??0)+.42*lm));
        const sorrow=.35*ex.fatigue+.25*ex.struggle+.38*afGuard;
        if(sorrow>.02)w.BRW_Sorrow=Math.max(w.BRW_Sorrow??0,Math.min(1,sorrow));
        const mouth=.38*ex.breath+.22*ex.struggle+.55*fl+.16*lm+.32*afExhale;
        if(mouth>.02)w.MTH_O=Math.max(w.MTH_O??0,Math.min(1,mouth));
        const curl=((ex.floorBrace??0)>.25 || (ex.moroOpen??0)>.3) ? 0 : Math.max(
          ex.struggle>.05 ? .25+.55*ex.struggle : .12*(1-.5*ex.fatigue),
          .88*fl,
          .46*lm,
          .75*(ex.moro??0),
        );
        out.fingers={leftThumb:curl*.7,leftIndex:curl,leftMiddle:curl,leftRing:curl,leftLittle:curl,
          rightThumb:curl*.7,rightIndex:curl,rightMiddle:curl,rightRing:curl,rightLittle:curl};
      }
    }
    this.mood.update(s,cue,this.caress.weight);
    this.mood.apply(out,s);
    this.active=this.actor.active||!!this.contact.action||m.active||this.caress.weight>.01;
    out.cue=cue;
    return out;
  }
}
