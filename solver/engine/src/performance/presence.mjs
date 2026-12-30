// Only the visible surface and captured drags supply pointer events.
export const presence=[
  ['arrival','启动桌宠','挥手，抬头微笑','curious','perk','joy'],
  ['curtain','重新显示隐藏的桌宠','稍稍探头，再放松','doubt','peek','soft'],
  ['home','从菜单回到右下角','抬起下巴，露出微笑','focus','chin','proud'],
  ['rescale','明显放大或缩小后停一下','低头看一眼，再抬眼','curious','checkHand','soft'],
  ['set-down','右键拖到新位置后松开','朝移动的方向看一眼，再转回来','focus','look','relief'],
  ['dizzy','右键拖动时大幅来回折返再松开','轻轻晃头，再看向前方','worry','shake','doubt'],
  ['nod-back','从菜单选择点头','偏头听，点头微笑','focus','listen','soft'],
  ['mouse-close','从脸侧移向脸中央，停一会儿','目光跟随，头稍稍后仰','curious','recoil','shy'],
  ['whisper','把鼠标移到耳边的发梢，停半秒','侧过头听，露出浅笑','curious','listen','tender'],
  ['start-low','从鞋边快速向上移到脸前','目光一转，抬头再看一眼','startle','doubleTake','grin'],
  ['inspect-outfit','从领口沿衣服向下划过腹部到腰间','顺着轨迹向下看，再抬头','doubt','glance','proud'],
  ['choose-hand','从一只手掌快速移到另一只手掌','视线在两手间来回移动','curious','doubleTake','plead'],
  ['near-miss','在手掌上停半秒，伸手前移出轮廓','抬起刚才那只手，歪头看一眼再放下','plead','inspect','doubt'],
  ['hide-seek','在同一处快速移入、移出三次','偏头寻找鼠标，微微一笑','focus','peek','mischief'],
  ['draw-loop','绕胸口或腰部画一个小圈','歪头看向鼠标','wow','tilt','doubt'],
  ['stare','移到躯干后停留约两秒','短暂移开视线，再看回来','shy','turnAway','soft'],
  ['breather','牵手连续走一段路，松手停下','抬手到胸前，低头呼气','drowsy','sigh','relief'],
  ['fix-hair','轻抚头发后松开，稍等片刻','抬手拢一拢头发','soft','groom','shy'],
  ['dust-off','摔倒后让她自己爬起来，等她站稳、抗议完','有时她会低头拍两下衣服上的灰，再站直','worry','dust','focus'],
  ['sleeve','原地轻牵手掌片刻后松开','低头，用另一只手整理袖口','focus','cuff','soft'],
  ['think','独处片刻，看完手后安静站着','抬手到下巴附近，偏头出神','curious','think','soft'],
  ['stretch','较长时间站立休息','双臂先后向上伸展，再放松','effort','stretch','relief'],
  ['yawn','长时间没有互动','眯眼，抬手掩口打哈欠','drowsy','yawn','soft'],
  ['wake','打哈欠时把鼠标移回身上','睁眼抬头，露出浅笑','startle','perk','shy'],
  ['palm-study','安静时她低下头看手','注视抬起的手，再抬眼','focus','palm','curious']
];

const handZone=z=>z==='palm'||z==='fingers';
const faceZone=z=>['hair','forehead','cheek','lips','chin'].includes(z);
const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);

// Track deliberate screen travel. Breathing, camera alignment, a hovering
// fingertip and the moving window can all change a hit without a mouse move.
class PointerPath {
  enter=[];
  trail=[];

  update(s){
    const {t,events,interaction:i,view}=s;
    const {hover:part,cursor}=i;
    const {scale}=view,zone=i.surface?.zone;
    const sample=events.findLast(e=>e.type==='move'||e.type==='leave');
    const old=this.at;
    const moved=sample && (!old || distance(sample,old)>Math.max(2,.015*scale));
    const prev=this.watch;
    // Near a hair silhouette the mesh can miss for a frame while the
    // projected head still owns the hover. That isn't another entry.
    if(part!=='head' || !cursor)this.headEntered=false;
    if(moved)this.at={x:sample.x,y:sample.y,t};
    if(!part||!cursor||!zone){
      this.watch=null;
      if(prev?.hand && moved && sample.type==='leave' && t-prev.t>.42 && t-prev.t<1 &&
          distance(prev,sample)>.035*scale){
        // Give a direct move to the other hand time to finish.
        this.withdraw={part:prev.part,t};
      }
      if(this.withdraw && t-this.withdraw.t>.25){
        const w=this.withdraw;
        this.withdraw=null;
        if(t-w.t<.6){s.presencePart=w.part;return 'near-miss';}
      }
      return null;
    }
    const hand=handZone(zone) && part.endsWith('Hand');
    const changed=part!==prev?.part || hand!==prev.hand;
    if(changed && !moved){this.watch=null;return null;}
    if(changed){
      this.trail=[];
      this.watch={part,hand,t,...cursor,last:t};
    }
    const watch=this.watch;
    const point=view.project(part);
    if(!point){this.watch=null;return null;}
    const [cx,cy]=point;
    const x=(cursor.x-cx)/scale;
    if(moved){
      this.withdraw=null;
      const first=!prev;
      const travel=old && t-old.t<1.2 && distance(cursor,old)>.025*scale;
      watch.last=t;
      watch.deliberate ||= travel || distance(watch,cursor)>.04*scale;
      if(first && sample.type==='move' && !this.headEntered){
        this.headEntered=part==='head';
        this.enter=this.enter.filter(e=>t-e.t<1.6 && e.part===part);
        this.enter.push({part,t});
        if(this.enter.length>=3 && travel){this.enter=[];return 'hide-seek';}
      }
      if(hand){
        const other=this.hand;
        this.hand={part,t,...cursor};
        if(other && other.part!==part && t-other.t<1.3 && distance(cursor,other)>.18*scale)
          return 'choose-hand';
      }
      if(zone==='boot')this.low={t,y:cursor.y};
      if(zone==='collar'||zone==='chest')this.collar??={t,y:cursor.y};
      if(this.collar && t-this.collar.t>1.55)this.collar=null;
      if(this.collar && zone==='belly')this.collar.belly=true;
      if(this.collar?.belly && (zone==='waist'||zone==='thigh') && cursor.y-this.collar.y>.22*scale){
        this.collar=null;watch.done=true;return 'inspect-outfit';
      }
      if(faceZone(zone) && this.low && t-this.low.t<.92 && this.low.y-cursor.y>.85*scale){
        this.low=null;watch.done=true;return 'start-low';
      }
      if(faceZone(zone)){
        watch.edge=zone==='hair' && Math.abs(x)>.083;
        watch.approach=Math.abs(x)<.075 && (Math.abs(watch.x-cx)-Math.abs(cursor.x-cx))>.035*scale;
      }
      if(part==='chest'||part==='hips'){
        // Freeze the centre for this trace so a moving torso can't wind it.
        watch.cx??=cx;watch.cy??=cy;
        const dx=cursor.x-watch.cx,dy=cursor.y-watch.cy;
        if(Math.hypot(dx,dy)>.028*scale){
          const a=Math.atan2(dy,dx);
          this.trail=this.trail.filter(p=>t-p.t<1.9);
          const prior=this.trail.at(-1);
          const d=prior?Math.atan2(Math.sin(a-prior.a),Math.cos(a-prior.a)):0;
          if(!prior || Math.abs(d)>.09)this.trail.push({a,t,d:Math.abs(d)<1.65?d:0});
          if(!watch.done && Math.abs(this.trail.reduce((total,p)=>total+p.d,0))>5.45){
            watch.done=true;return 'draw-loop';
          }
        }
      }
    }
    if(watch.done || !watch.deliberate)return null;
    const still=t-watch.last;
    if(faceZone(zone) && ((watch.edge && zone==='hair' && still>.56) || (watch.approach && still>.27))){
      watch.done=true;return watch.edge?'whisper':'mouse-close';
    }
    if((part==='chest'||part==='hips') && still>1.85){
      watch.done=true;return 'stare';
    }
    return null;
  }
}

export class Presence {
  seen=new Set();
  resting=0;
  stride=0;
  lastEvent=-Infinity;
  lastHover=-Infinity;
  drowsy=-Infinity;

  // Remember only the current contact. A tug, a fall or a new contact must
  // not leave a delayed sleeve or grooming gesture queued for a later rest.
  aftermath(s){
    const {t,dt,now,frame,interaction:i,events}=s;
    const {state,grip}=frame;
    const p=i.press;
    if((p && this.press!==p) || events.some(e=>e.type==='down')){
      this.memory=null;
      this.seen.clear();
      this.stride=0;
      this.heldStill=true;
    }
    this.press=p;
    const mode=grip?.guidance?.mode;
    const held=grip?.wrist && handZone(p?.zone) && !p.locked && !grip.rigid && mode!=='pulled';
    if(state==='walk' || mode==='pulled' || grip?.rigid || p?.locked)this.heldStill=false;
    if(state==='rise'){
      this.memory=null;
    } else if(state==='walk'){
      this.stride=held && mode==='together'?this.stride+dt:0;
      this.memory=this.stride>1.8 ? {id:'breather',t} : null;
    } else if(p?.stroke && (p.zone==='hair'||p.zone==='forehead')){
      if(now-p.since>240 && p.moved)this.memory={id:'fix-hair',t};
    } else if(held && state==='hold' && this.heldStill && p.caressTime==null && now-p.since>420){
      this.memory={id:'sleeve',part:grip.part,t};
    } else if(frame.recovery || grip?.rigid || mode==='pulled' || (p && !held)){
      this.memory=null;
    }
    if(this.memory && t-this.memory.t>4.2)this.memory=null;
  }

  update(s,pauseIdle=false){
    const {t,dt,frame,interaction:i,scene,events,view,action}=s;
    const suspended=events.some(e=>e.type==='suspend');
    const moved=events.find(e=>e.type==='placed'||e.type==='shaken');
    const resized=this.scale!=null && this.scale!==view.scale;
    if(resized)this.zoom={from:this.zoom?.from??this.scale,t};
    this.scale=view.scale;
    const busy=frame.state!=='idle'||i.active||frame.grip||frame.recovery||scene.attention?.event;
    const activity=scene.attention?.partner?.activity;
    const prior=this.activity;
    this.activity=activity;
    if(busy||i.hover||resized||action||moved||suspended)this.resting=0;
    else this.resting+=dt;

    if(action||suspended||moved||events.some(e=>e.type==='cancel')){
      this.path=null;
      this.memory=this.zoom=null;
      this.lastEvent=t;
      this.drowsy=-Infinity;
      if(suspended)return 'curtain';
      if(moved && !busy)return moved.type==='placed'?'set-down':'dizzy';
      if(action==='nod' && frame.state==='nod')return 'nod-back';
      if(action==='greet' && frame.state==='wave')return 'arrival';
      return action==='reset' && events.some(e=>e.type==='recall')?'home':null;
    }
    this.aftermath(s);
    if(pauseIdle && !busy){
      // Keep the deliberate approach that wakes a yawning actor. A cursor
      // merely crossed by an animated hand must never count as an approach.
      this.zoom=null;
      this.memory=null;
      if(t>=this.drowsy){this.path=null;return null;}
    }
    if(busy || resized){
      this.path=null;
      this.lastEvent=t;
      this.drowsy=-Infinity;
      if(busy)this.zoom=null;
      if(resized)this.memory=null;
      return null;
    }
    if(this.zoom){
      const {from,t:when}=this.zoom;
      if(t-when<.35)return null;
      this.zoom=null;
      if(Math.abs(view.scale-from)>=32 && t-when<.7 && t-this.lastHover>2){
        this.lastHover=t;
        return 'rescale';
      }
    }
    this.path??=new PointerPath();
    const cue=this.path.update(s);
    if(i.hover){
      this.memory=null;
      if(t<this.drowsy && this.path.watch?.deliberate){
        this.drowsy=-Infinity;
        this.path.watch.done=true;
        return 'wake';
      }
    }
    if(pauseIdle)return null;
    if(cue && t-this.lastHover>1.4){
      this.lastHover=t;
      return cue;
    }
    if(this.resting<1.35 || t-this.lastHover<1.8)return null;
    if(this.memory){
      const {id,part}=this.memory;
      this.memory=null;
      if(activity==='check_hand')return null;
      this.lastEvent=t;
      if(part)s.presencePart=part;
      return id;
    }

    // An opted-in scene selects one independent activity. Physical actions
    // already own the skeleton; only request the matching authored accents.
    if(scene.attention?.partner?.leisure){
      if(activity===prior || t-this.lastEvent<5)return null;
      if(!['check_hand','think','stretch','yawn'].includes(activity))return null;
      this.lastEvent=t;
      if(activity==='yawn')this.drowsy=t+2.45;
      return activity==='check_hand'?'palm-study':activity;
    }
    // The SDK already lifts a wrist on check_hand. Follow its onset once,
    // then reserve a quiet interval after the arm has returned for larger
    // gestures. Never start a different pose in the middle of that lift.
    if(prior==='check_hand' && activity==='attend')this.lowered=t;
    if(this.resting>5 && activity==='check_hand' && prior!==activity &&
        !this.seen.has('palm-study') && t-this.lastEvent>5){
      this.seen.add('palm-study');
      this.lastEvent=t;
      return 'palm-study';
    }
    if(activity!=='attend'||this.lowered==null||t-this.lowered<3||t-this.lowered>6||
       t-this.lastEvent<13)return null;
    for(const [delay,id] of [[18,'think'],[32,'stretch'],[60,'yawn']]){
      if(this.resting<=delay || this.seen.has(id))continue;
      this.seen.add(id);
      this.lastEvent=t;
      if(id==='yawn')this.drowsy=t+2.45;
      return id;
    }
    return null;
  }
}
