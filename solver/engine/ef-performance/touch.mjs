import {canPet,sameSite} from '../src/performance/sites.mjs';

export const touch = [
  ['touch-cover','轻点胸口','她有些不好意思地侧过脸，抬起前臂挡在身前','shy','turnAway','shy'],
  ['touch-rear','她背对你时碰到臀部','她向前避让，手往身后护住，回头看一眼','startle','glance','shy'],
  ['touch-waist','先让她看到光标停在腰侧，再轻点','她缩一下腰，手肘收向被碰的一侧','curious','duck','soft'],
  ['touch-startle','她站稳后看向别处时，突然轻点腰侧','来不及防备时，她可能双脚轻跳，落地屈膝缓冲','startle','flinch','relief'],
  ['touch-fingertips','轻碰她的指尖','她收一下手，低头看向指尖','curious','checkHand','shy'],
  ['touch-chin','轻点下巴','抬起下巴，好奇地望着你','shy','chin','curious'],
  ['touch-lips','轻点嘴唇','她眨一下眼，抿嘴微笑，再看向你','curious','lipSmile','tender'],
  ['touch-heart','把指尖停在胸口或轻点一下','她放松地眯眼，微微低头，再抬眼看你','soft','heartSmile','tender'],
  ['touch-cheek','轻点脸颊','害羞地别过头，神情变得温柔','shy','turnAway','tender'],
  ['touch-rest','在头发或额头按住约半秒，保持不动','她微微低头靠过来','soft','lean','tender'],
  ['touch-caress','轻轻横向抚过头发','眯眼，带着笑意歪一下头','tender','tilt','joy'],
  ['touch-comb','从发顶或额头向下顺毛','顺着手势低下头，放松下来','soft','duck','relief'],
  ['touch-backtrack','在头发上来回轻抚','她眯眼笑，肩膀轻轻抖动','joy','giggle','mischief'],
  ['touch-circle','在头顶缓缓画一个圈','好奇地歪头，露出笑容','wow','tilt','grin'],
  ['touch-pause','摸头中途按住不动','悄悄抬眼，像在等下一下','drowsy','peek','plead'],
  ['touch-resume','停顿后不松手继续摸','舒一口气，又安心地眯起眼','relief','sigh','soft'],
  ['touch-tug','轻抚到一半，突然改为拉扯','惊讶地向后缩，有些困惑','wow','recoil','doubt'],
  ['touch-lift-away','摸头一秒多再松开','她抬起下巴，朝你看一眼','plead','chin','soft']
];

const distracted = new Set(['lookAround','checkHand','look_around','check_hand']);
const privateSite = zone => zone==='chest' || zone==='hipBack';

// A stroke is sampled in physical screen-plane metres from its original
// press. Camera motion, an animated head and desktop zoom do not add travel.
class Stroke {
  x=0; y=0; length=0; turn=0; extent=0;
  left=0; right=0; top=0; bottom=0;
  constructor(press, t, now) {
    this.start=t-Math.max(0, now-press.since)/1000;
    this.scale=press.scale;
    this.x0=press.x0; this.y0=press.y0;
  }
  sample(p,t) {
    if (p.grabbed) {
      if (this.pulled) return null;
      this.pulled=true;
      return this.brushed ? 'touch-tug' : null;
    }
    if (!p.stroke) {
      if (this.rested || p.moved || t-this.start<.58) return null;
      this.rested=true;
      return 'touch-rest';
    }
    const x=(p.x-this.x0)/this.scale, y=(p.y-this.y0)/this.scale;
    const dx=x-this.x, dy=y-this.y, step=Math.hypot(dx,dy);
    if (step<.009) {
      if (this.brushed && !this.paused && t-this.movedAt>=.46) {
        this.paused=true;
        return 'touch-pause';
      }
      return null;
    }
    this.x=x; this.y=y;
    this.movedAt=t;
    this.left=Math.min(this.left,x); this.right=Math.max(this.right,x);
    this.top=Math.min(this.top,y); this.bottom=Math.max(this.bottom,y);
    this.length+=step;
    const angle=Math.atan2(dy,dx);
    if (this.angle!=null) {
      const change=angle-this.angle;
      this.turn+=Math.atan2(Math.sin(change),Math.cos(change));
    }
    this.angle=angle;
    if (this.paused && !this.resumed) {
      this.resumed=true;
      return 'touch-resume';
    }
    if (!this.brushed) {
      if (this.length<.052) return null;
      this.brushed=true;
      const radius=Math.hypot(x,y);
      this.axis=radius>.025 ? [x/radius,y/radius] : [1,0];
      this.extent=radius;
      if (['hair','forehead'].includes(p.zone) && y>1.5*Math.abs(x)) return 'touch-comb';
      return 'touch-caress';
    }
    // A loop must occupy both axes, wind round in a consistent direction
    // and return near the starting point. A back-and-forth line cannot pass.
    if (!this.loop && this.length>.14 && Math.abs(this.turn)>4.7 &&
        Math.min(this.right-this.left,this.bottom-this.top)>.046 &&
        Math.hypot(x,y)<.25*this.length) {
      this.loop=true;
      return 'touch-circle';
    }
    const [a,b]=this.axis, along=x*a+y*b;
    this.extent=Math.max(this.extent,along);
    this.offAxis=Math.max(this.offAxis??0,Math.abs(x*b-y*a));
    if (!this.reversed && !this.loop && this.offAxis<.028 && this.extent-along>.046) {
      this.reversed=true;
      return 'touch-backtrack';
    }
    return null;
  }
}

export class Touch {
  previous=null;
  distractedAt=-Infinity;
  lastContact=-Infinity;
  jumpedAt=-Infinity;
  stableSince=null;
  lastWarm=-Infinity;

  onTap(t,hit) {
    const prev=this.previous;
    this.previous={...hit,t};
    if (sameSite(prev,hit) && t-prev.t<.82) return null;
    if (hit.zone==='fingers') return 'touch-fingertips';
    if (hit.zone==='chin') return 'touch-chin';
    if (hit.zone==='cheek') return 'touch-cheek';
    return null;
  }

  update({t,now=t*1000,frame,scene,interaction,action,events=[]}) {
    const {press,tap}=interaction;
    const fresh=tap && tap!==this.lastTap;
    this.lastTap=tap;
    const p=frame.pose;
    const stable=frame.state==='idle' && !frame.grip && !frame.recovery && !p?.rigid &&
      !p?.support && !p?.brace && !p?.seated && !p?.ragdoll && !p?.offer && !p?.held &&
      p?.hips?.[1]>.72 && Math.max(p.leftAnkle?.[1],p.rightAnkle?.[1])<.135 &&
      Math.hypot(...(frame.velocity??[0,0,0]))<.23;
    this.stableSince=stable ? this.stableSince??t : null;
    if (frame.recovery || frame.pose?.ragdoll || frame.pose?.rigid ||
        frame.state==='landing' || frame.state==='rise' || frame.state==='suspended' ||
        action==='reset' || events.some(e=>e.type==='suspend'||e.type==='cancel')) {
      this.contact=null;
      this.previous=null;
      this.distractedAt=-Infinity;
      this.stableSince=null;
      return null;
    }
    // Record attention *before* the touch turns her head. A blink alone
    // is not enough to erase a visible approach.
    if (!press && !fresh && (distracted.has(p?.gaze?.phase) ||
        distracted.has(scene?.attention?.partner?.activity))) this.distractedAt=t;
    const target=press || (fresh && tap);
    if (target && (!this.contact || (press && this.contact.since!==press.since))) {
      const event=scene?.attention?.event;
      const surprise=!interaction.previewed &&
        (t-this.distractedAt<.36 || (event?.part===target.part && event.seen===false));
      this.contact={since:press?.since,hop:stable && t-this.stableSince>.35 && surprise &&
        t-this.lastContact>3 && t-this.jumpedAt>8};
      if (canPet(press)) this.contact.stroke=new Stroke(press,t,now);
    }
    const contact=this.contact;
    if (target) this.lastContact=t;
    const zone=target?.zone;
    // Legacy hosts use the protective response and a shorter tap window.
    // A host using the slower stroke recognizer can opt into the warm response.
    const warm=interaction.touchStyle==='warm';
    if(zone==='lips' || (warm && zone==='chest')){
      if(!press)this.contact=null;
      // Commit on release or after one tap window, never twice on a long hold.
      if(target.moved || target.grabbed || target.locked || frame.grip ||
         frame.state!=='idle' || interaction.fear || action || contact.answered ||
         (press && now-press.since<320))return null;
      contact.answered=true;
      this.previous=null;
      if(t-this.lastWarm<1.35)return null;
      this.lastWarm=t;
      return zone==='lips'?'touch-lips':'touch-heart';
    }
    if ((privateSite(zone)||zone==='waist') && !target.moved && !target.locked && !target.grabbed) {
      this.previous=null;
      const held=press ? (now-press.since)/1000 : 0;
      if (!press) this.contact=null;
      if (frame.grip || frame.state!=='idle')return null;
      // Give an ordinary drag a few frames to declare itself.
      if (!contact.answered && (!press || held>=(warm ? .32 : .12))) {
        contact.answered=true;
        if (privateSite(zone)) {
          return zone==='chest'?'touch-cover':'touch-rear';
        }
        if (contact.hop && stable) {
          this.jumpedAt=t;
          return 'touch-startle';
        }
        return 'touch-waist';
      }
      return null;
    }
    if (press) {
      if (press.moved || press.locked) this.previous=null;
      if (!contact.stroke) return null;
      const result=contact.stroke.sample(press,t);
      if (result) {
        this.previous=null;
      }
      return result;
    }
    this.contact=null;
    if (fresh) return this.onTap(t,tap);
    const stroke=contact?.stroke;
    if (stroke && !stroke.pulled && (stroke.brushed || stroke.rested) &&
        t-stroke.start>=1.25 && events.some(e=>e.type==='up')) return 'touch-lift-away';
    return null;
  }
}
