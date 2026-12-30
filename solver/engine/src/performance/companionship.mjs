import {onHand} from './sites.mjs';

// The solver owns the hands, feet and offer lifecycle. These observations
// only select a performance cue; they never generate or modify commands.
export const companionship = [
  ['offer-await', '等她把手伸出来，先别接', '她看一眼伸出的手，抬眼微笑', 'shy', 'checkHand', 'tender'],
  ['offer-joined', '她伸手时，握住递来的手掌轻轻带一下', '她抬眼，笑容渐渐放松', 'joy', 'perk', 'tender'],
  ['offer-switch', '她伸手时，轻轻牵住另一只手', '她换个方向看，嘴角微微扬起', 'doubt', 'doubleTake', 'soft'],
  ['offer-expired', '让她一直等到自己收手', '她先垂下眼睛，收回手后轻轻摊手', 'sad', 'shrug', 'soft'],
  ['offer-late', '趁她等完往回收手时牵住这只手', '她抬眉回看，随后放松下来', 'wow', 'doubleTake', 'relief'],

  ['reclasp-hand', '牵住后松开，两秒内再牵同一只手', '她轻点一下头，眉眼放松', 'relief', 'nod', 'tender'],
  ['trade-grip', '牵住后松开，两秒内换牵另一只手', '她往换手的方向看，露出笑意', 'curious', 'glance', 'joy'],
  ['shake-hands', '站在原地握着手，上下轻晃两次', '她跟着轻轻点头，眯眼笑起来', 'mischief', 'giggle', 'grin'],
  ['loop-wrist', '她站定时，牵着手画小圈回到原处', '她的目光左右移动，随后微笑', 'curious', 'scan', 'tender'],
  ['palm-raised', '她站定时，缓缓把手掌抬过肩', '她顺势抬眼，眉毛轻轻扬起', 'curious', 'chin', 'soft'],
  ['cross-chest', '牵着手斜向上移，越过她的胸前中线', '她侧头看一眼，略微收起下巴', 'curious', 'peek', 'shy'],
  ['slack-return', '轻牵手掌向外移，再送回原处，全程不迈步', '她低眼看手，随后放松', 'doubt', 'checkHand', 'soft'],
  ['linked-elbow', '从手肘向斜上方轻轻挽起，保持双脚不动', '她往手肘那侧看，微微偏头', 'curious', 'glance', 'soft'],
  ['knees-yield', '按住躯干或膝盖往下移，直到她原地屈膝', '她收紧眉头，低眼看向脚下', 'worry', 'brace', 'focus'],

  ['walk-side-by-side', '匀速牵手，等她迈步跟上', '她抬眼看向前方，眉头放松', 'focus', 'perk', 'soft'],
  ['halt-together', '牵着手走几步，停下后继续牵着', '她收住脚步，轻轻偏头', 'relief', 'listen', 'curious'],
  ['walk-resume', '她站稳后继续牵着手往前走', '她再次迈步，神情轻快起来', 'soft', 'perk', 'tender'],
  ['double-back', '牵着手走出几步，再沿原路折返', '她转动视线，重新看向前方', 'curious', 'scan', 'focus'],
  ['sudden-tug', '还没一起走起来，就突然用力拉手', '她眨眼一缩，随即皱眉', 'startle', 'flinch', 'worry'],
  ['lose-pace', '同行时突然拉快，让她跟不上', '她眉头一紧，头略往后缩', 'worry', 'recoil', 'effort'],
  ['recover-pace', '拉快后放缓，等她重新跟上', '她侧眼看了一下，紧绷的眉眼放松', 'effort', 'glance', 'relief'],
  ['guide-stance', '扶着肩或腰往侧面带，直到她挪步', '她往侧下方看，眉头微蹙', 'focus', 'glance', 'doubt'],

  ['release-walking', '牵手同行时，在她迈步途中松手', '她停顿一下，抬眉侧看', 'curious', 'hesitate', 'focus'],
  ['release-tension', '她的手被拉紧时松开', '她先皱眉，随后放松下来', 'effort', 'sigh', 'relief'],
  ['release-settled', '牵她走完一段，等她站稳再松手', '她轻点一下头，嘴角微微扬起', 'tender', 'nod', 'soft']
];

// The solver may use the wrist to move a forearm or the elbow to move
// an upper arm. Read the skin location captured at press for social cues.
// A caller without mesh picking still supplies the actual joint directly.
function matchesSurface(part, zone) {
  if (!zone) return true;
  if (onHand(part)) return onHand(part,zone);
  if (part.endsWith('Elbow')) return zone === 'elbow';
  if (part.endsWith('Shoulder')) return zone === 'shoulder';
  if (part.endsWith('Knee')) return zone === 'knee';
  if (part === 'hips' || part === 'chest') return ['waist','belly','chest','back'].includes(zone);
  return false;
}
const dot = (v, axis) => v[0]*axis[0] + v[1]*axis[1] + v[2]*axis[2];
const diff = (a,b) => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];

function greeting(part, offer, released, t) {
  if (!onHand(part)) return null;
  if (offer && !offer.outcome) return part === offer.part ? 'offer-joined' : 'offer-switch';
  if (offer?.outcome === 'timeout' && part === offer.part) return 'offer-late';
  if (released && t-released.t < 2.4) return part === released.part ? 'reclasp-hand' : 'trade-grip';
  return null;
}

// Measure the hand path in the plane frozen on pointer-down, in metres.
// Using the displayed wrist instead would count the character's own sway.
function trace(h, target) {
  const d = diff(target,h.origin), x = dot(d,h.right), y = dot(d,h.up);
  h.area2 += h.x*y - h.y*x;
  h.path += Math.hypot(x-h.x,y-h.y);
  h.loX = Math.min(h.loX,x); h.hiX = Math.max(h.hiX,x);
  h.loY = Math.min(h.loY,y); h.hiY = Math.max(h.hiY,y);
  // Hysteresis between successive high and low points rejects mouse jitter.
  if (!h.sign || (y-h.peak)*h.sign < -.068) {
    if (h.sign || Math.abs(y) > .068) {
      h.sign = Math.sign(y-h.peak);
      h.peak = y;
      h.swings++;
    }
  } else if ((y-h.peak)*h.sign > 0) h.peak = y;
  h.x = x; h.y = y;
}

function contact(h, frame) {
  const {part,x,y,side} = h, p = frame.pose;
  if (frame.steps !== h.steps) return null;
  if (part.endsWith('Elbow') && x*side > .08 && y > .11) return 'linked-elbow';
  if ((part === 'hips' || part === 'chest' || part.endsWith('Knee')) &&
      y < -.115 && h.pelvis-p.hips[1] > .075 && frame.state === 'hold') return 'knees-yield';
  if (!onHand(part) || h.pulled) return null;
  const spanX = h.hiX-h.loX, spanY = h.hiY-h.loY;
  if (y > .24 && p[part][1] >= p[side > 0 ? 'leftShoulder' : 'rightShoulder'][1])
    return 'palm-raised';
  if (x*side < -.22 && y > .14 && dot(diff(frame.grip.target,p.chest),h.right)*side < -.015)
    return 'cross-chest';
  if (frame.state !== 'hold') return null;
  if (spanX < .065 && h.swings >= 3) return 'shake-hands';
  const gap = Math.hypot(x,y);
  if (gap > .035) return null;
  if (spanY < .055 && (side > 0 ? h.hiX : -h.loX) > .095) return 'slack-return';
  // A closed path with area distinguishes a loop from an out-and-back swipe.
  const perimeter = h.path + gap;
  if (spanX > .09 && spanY > .09 && 2*Math.PI*Math.abs(h.area2) > .55*perimeter**2)
    return 'loop-wrist';
  return null;
}

function gait(h, frame) {
  const mode = frame.grip.guidance?.mode;
  const walking = frame.state === 'walk' && frame.steps > h.steps;
  if (!onHand(h.part)) {
    if (((h.part === 'hips' && (!h.zone || h.zone === 'waist')) || h.part.endsWith('Shoulder')) &&
        walking && Math.abs(h.x) > .25)
      return 'guide-stance';
    return null;
  }
  if (mode === 'pulled' && !h.pulled) {
    h.pulled = true;
    return h.paired && !h.paused ? 'lose-pace' : 'sudden-tug';
  }
  if (mode === 'hold' && frame.state === 'hold' && h.paired && !h.paused) {
    h.paused = true;
    h.pulled = false;
    h.atRest = h.x;
    return 'halt-together';
  }
  if (mode !== 'together' || !walking) return null;
  if (!h.paired || h.pulled || h.paused) {
    const event = h.pulled ? 'recover-pace' : h.paused ? 'walk-resume' : 'walk-side-by-side';
    h.paired = true;
    h.pulled = h.paused = false;
    h.direction = Math.sign(h.x-h.atRest);
    h.furthest = h.x*h.direction;
    return event;
  }
  const progress = h.x*h.direction;
  h.furthest = Math.max(h.furthest,progress);
  if (h.furthest-progress > .22) return 'double-back';
  return null;
}

export class Companionship {
  update({t, frame, scene, commands=[], events=[], interaction, view, action}) {
    const {grip, pose, state} = frame;
    if (action === 'reset' || events.some(e=>e.type==='cancel'||e.type==='suspend') ||
        grip?.rigid || frame.recovery || pose.rigid || pose.ragdoll ||
        !['idle','hold','walk','offer','wave','nod','settle'].includes(state)) {
      this.offer = this.held = this.released = null;
      return null;
    }
    // The SDK's top-level outcome lingers after recovery. Only compare the
    // active invitation with the last visible one, never that stale field.
    const previous = this.offer;
    const next = this.offer = scene.offer;
    if (commands.some(c=>c[0]==='touch')) this.released = null;
    if (!grip) {
      const h = this.held;
      this.held = null;
      if (h?.deliberate && onHand(h.part,h.zone) && commands.some(c=>c[0]==='release' && !c[1])) {
        if (h.mode === 'pulled') return 'release-tension';
        this.released = {t,part:h.part};
        if (h.paired && h.paused) return 'release-settled';
        if (h.paired && h.mode === 'together') return 'release-walking';
      }
      if (next?.phase === 'wait' && previous?.phase !== 'wait') return 'offer-await';
      if (next?.outcome === 'timeout' && previous?.outcome !== 'timeout') return 'offer-expired';
      return null;
    }
    const part = grip.part;
    if (!this.held || this.held.part !== part || commands.some(c=>c[0]==='grab')) {
      const press = interaction?.press;
      this.held = {
        part, zone:press?.zone, since:t, steps:frame.steps, pelvis:pose.hips[1], side:part.startsWith('left')?1:-1,
        greeting:greeting(part,previous,this.released,t), seen:new Set(),
        origin:press?.origin ?? grip.target, right:press?.right ?? view?.right ?? [1,0,0],
        up:press?.up ?? view?.up ?? [0,1,0],
        atRest:0, x:0, y:0, peak:0, sign:0, swings:0, loX:0, hiX:0, loY:0, hiY:0,
        area2:0, path:0
      };
      this.released = null;
    }
    const h = this.held;
    if (!matchesSurface(part,h.zone)) return null;
    if(interaction?.press?.caressTime!=null){
      h.greeting=null;
      h.deliberate=false;
      return null;
    }
    trace(h,grip.target);
    h.mode = grip.guidance?.mode;
    // A short ordinary tap belongs to the tap recognizer. Wait until this
    // press has actually moved or stayed down beyond the tap window.
    h.deliberate ||= interaction?.press?.moved || Math.hypot(h.x,h.y) > .04 || t-h.since >= .32;
    if (!h.deliberate) return null;
    // A sudden jerk can coincide with taking a proffered hand. Drop that
    // greeting for good, including while the hand is still under tension.
    const strained = onHand(part) && h.mode === 'pulled';
    const id = strained ? gait(h,frame) : h.greeting ?? gait(h,frame) ?? contact(h,frame);
    h.greeting = null;
    if (!id || h.seen.has(id)) return null;
    h.seen.add(id);
    return id;
  }
}
