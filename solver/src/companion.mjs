import {Worker} from 'node:worker_threads';
import {observerInView} from './visibility.mjs';

const partNames = {head:'头',hips:'腰',leftShoulder:'左肩',rightShoulder:'右肩',
  leftHand:'左手',rightHand:'右手',leftElbow:'左肘',rightElbow:'右肘',
  leftKnee:'左膝',rightKnee:'右膝',leftAnkle:'左脚踝',rightAnkle:'右脚踝'};
const guidance = b => b.grip?.guidance.mode ?? 'none';
const available = b => b.state === 'idle' && !b.grip && !b.recovery && !b.attention.event;
const waiting = b => b.offer && !b.offer.outcome && b.state==='offer' && !b.grip && !b.recovery;
const handAction = action => action==='offer_hand' || action==='withdraw_hand';
const worker = config => new Worker(new URL('./mind-worker.mjs',import.meta.url),{workerData:config});

// Only semantic changes leave the body. In particular, never disclose an
// unseen person's bearing, the camera vector, or an actor/rig/scene ID.
export function perception(body,events) {
  const {observer:eye,blink,facingScreen,partner} = body.attention;
  const visible = eye && blink < .65 && observerInView(body.pose,eye);
  return {events,state:body.state,guidance:guidance(body),held:body.grip?.part ?? null,
    observer:!eye ? 'unknown' : visible ? 'visible' : 'unseen',
    ...(partner && eye && {partner:'same_person',...(available(body) && {activity:partner.activity})}),
    ...(visible && typeof facingScreen === 'boolean' && {facingScreen})};
}

export class Companion {
  constructor(spawn = worker,{offers=false}={}) {
    this.spawn = spawn;
    this.offers = offers;
    this.epoch = this.id = 0;
  }

  close() {
    if (this.invitation && !this.invitation.offer.outcome &&
        this.invitation.body.offer === this.invitation.offer) this.invitation.body.cancelOffer();
    this.invitation = null;
    const w = this.worker;
    this.worker = this.inbox = this.turn = this.ready = this.out = null;
    this.events = [];
    if (w) void w.terminate();
  }

  emit(status,extra) {
    this.out = {epoch:this.epoch,status,...extra};
  }

  interrupt() {
    this.worker.postMessage({type:'cancel'});
    this.turn = this.inbox = null;
  }

  // A window may lose focus without becoming hidden. Invalidate a pending
  // invitation only, so ordinary answers can still arrive in another window.
  dismissOffer(body) {
    if (!this.offers) return;
    if (this.turn) this.turn.actions = this.turn.actions.filter(a=>!handAction(a));
    body.cancelOffer();
  }

  control(c,b) {
    if (!Number.isSafeInteger(c?.epoch) || c.epoch <= this.epoch) return;
    this.epoch = c.epoch;
    if (c.op === 'disable') return this.close();
    if (c.op === 'enable') {
      this.close();
      b.attention.partner?.suspend();
      this.event = b.attention.event;
      this.guidance = guidance(b);
      this.falls = b.falls;
      this.falling = !!b.recovery;
      this.paused = false;
      this.nextAuto = this.pending = this.revision = 0;
      const w = this.worker = this.spawn(c.config);
      const failed = () => {
        if (w === this.worker && this.inbox?.type !== 'error') this.inbox = {type:'error',code:'worker'};
      };
      w.on('message',m=>{
        if (w === this.worker && (m.id == null || m.id === this.turn?.id)) this.inbox = m;
      });
      w.on('error',failed);
      w.on('exit',failed);
      return;
    }
    if (!this.ready) return;
    this.interrupt();
    const pause = c.op === 'pause';
    if (pause || this.paused) b.attention.partner?.suspend();
    this.paused = pause;
    // A voice follow-up pauses automatic speech while the microphone is on.
    // Keep waiting for the hand until an explicit interruption or suspension.
    if (this.offers && waiting(b) && (c.op==='cancel' || (this.paused && !c.listening))) b.cancelOffer();
    this.pending = 0;
    this.nextAuto = b.time+3;
    if (c.op === 'chat' && typeof c.text === 'string' && c.text.trim())
      this.ask(b,c.text.trim());
    else this.emit(this.paused ? 'paused' : 'ready');
  }

  ask(b,text,initiative) {
    const id = ++this.id;
    const partner=b.attention.partner;
    if (text) partner?.interact(b.time,true);
    const context = perception(b,this.events);
    if (initiative) context.initiative=initiative;
    const seen=!initiative || context.observer==='visible';
    const actions = available(b) && seen ? ['none','nod','wave'] : ['none'];
    if (this.offers) {
      if (b.offer) context.offer = b.offer.phase;
      if (text && waiting(b)) {
        context.offeredHand = b.offer.part;
        actions.push('withdraw_hand');
      } else if ((text || (initiative && seen && b.time >= (this.nextOffer ?? 0))) && available(b) && b.canOfferHand()) {
        actions.push('offer_hand');
        // The body remembers a stationary, just-seen face across a blink.
        if (context.observer==='unseen') context.recentlySeen = true;
      }
    }
    this.turn = {id,auto:!text,at:b.time,revision:this.revision,actions,initiative,
      partnerRevision:partner?.revision,
      waitingFor:actions.includes('withdraw_hand') ? b.offer : null};
    this.worker.postMessage({type:'turn',id,text,context,actions});
    this.events = [];
    this.pending = 0;
    this.nextAuto = b.time + 6;
    this.emit('thinking');
  }

  record(s) {
    this.events.push(s);
    if (this.events.length > 8) this.events.shift();
  }

  // Record what the body actually did, including a silent invitation. These
  // observations never schedule more requests or label a timeout a refusal.
  observeOffer(b) {
    const previous = this.invitation;
    let accepted;
    if (previous?.body===b) {
      const {outcome} = previous.offer;
      if (!outcome && b.offer===previous.offer) return;
      if (outcome==='accepted') accepted = previous.offer.part;
      this.record(outcome==='accepted' ? '伸出的手被牵住了' :
        outcome==='timeout' ? '等了一会儿后收回手' : '收回伸出的手');
    }
    this.invitation = null;
    if (waiting(b)) {
      this.record('伸手邀请牵手');
      this.nextOffer=b.time+24;
      this.invitation = {body:b,offer:b.offer};
    }
    return accepted;
  }

  actOnOffer(b,t,action) {
    if (!this.offers || !t.actions.includes(action) || t.revision!==this.revision) return false;
    if (action==='offer_hand') {
      if (!available(b) || !b.canOfferHand() || !b.offerHand()) return false;
    } else {
      // A reply to a previous invitation cannot withdraw a new one.
      if (!waiting(b) || t.waitingFor!==b.offer) return false;
      b.cancelOffer();
    }
    this.observeOffer(b);
    return true;
  }

  observe(b,accepted) {
    if (b.lift) {
      if (this.turn?.auto) {
        this.interrupt();
        this.emit('ready');
      }
      this.pending = 0;
      this.guidance = 'none';
      this.event = null;
      return;
    }
    const e = b.attention.event, mode = guidance(b);
    const note = (s,trigger=true) => {
      this.record(s);
      if (trigger && !this.paused && !this.turn && b.time >= this.nextAuto)
        this.pending ||= b.time+.48; // coalesce the initial touch and first steps
    };
    if (b.falls !== this.falls) {
      this.revision++;
      this.falls = b.falls;
      if (this.turn?.auto) this.interrupt();
      this.pending = 0;
      if (!this.paused && !this.turn && this.ready) {
        this.nextAuto = b.time;
        this.emit('interrupt');
      }
      note('失去平衡，摔倒了');
    } else if (this.falling && !b.recovery) note('已重新站稳',false);
    this.falling = !!b.recovery;
    if (e && e !== this.event) {
      b.attention.partner?.interact(b.time);
      this.revision++;
      const sight = !b.attention.observer ? '视野未知' :
        e.seen ? '看到了伸手动作' : '没看见伸手动作';
      // Taking the offered hand already has a physical response. Remember
      // which side for questions without charging for a second reaction.
      note((partNames[e.part] ?? '身体')+'被碰到，'+sight,e.part!==accepted);
      this.found = e.found != null;
    } else if (e && !this.found && e.found != null && b.attention.observer) {
      this.found = true;
      note('转头后看见了人',false);
    }
    this.event = e;
    if (mode !== this.guidance) {
      this.guidance = mode;
      if (mode === 'pulled') note('被用力拉着走');
      if (mode === 'together') note('正在牵手同行');
      if (mode === 'none' && !b.recovery) note('接触已结束',false);
    }
  }

  update(b,command) {
    try {
      const accepted = this.offers && this.worker ? this.observeOffer(b) : null;
      if (command) this.control(command,b);
      if (!this.worker) return;
      this.observe(b,accepted);
      const partner=b.attention.partner;
      // Drop a stale invitation before applying any gesture. The model may
      // have been thinking while a hand took over or the person moved away.
      if (this.turn?.initiative && (partner?.revision!==this.turn.partnerRevision ||
          !available(b) || b.time-this.turn.at>5 || !partner.enabled || partner.busy)) {
        this.interrupt();
        this.emit('ready');
      }
      const m = this.inbox;
      this.inbox = null;
      if (m?.type === 'ready') {
        this.ready = true;
        this.emit('ready');
      } else if (m?.type === 'error') {
        if (m.id == null) this.close();
        this.turn = null;
        this.pending = 0;
        this.nextAuto = b.time+30;
        this.emit('error',{code:m.code});
      } else if (m?.type === 'reply' && m.id === this.turn?.id) {
        const t = this.turn;
        this.turn = null;
        if (handAction(m.action) && !this.actOnOffer(b,t,m.action)) {
          // Drop the associated line too. Do not promise a hand that is
          // already occupied or treat an interrupted invitation as spoken.
          this.interrupt();
          this.emit('ready');
        } else if (t.auto && (b.time-t.at > 5 || t.revision !== this.revision)) {
          this.emit('ready');
        } else {
          let action = 'none';
          if (handAction(m.action)) action = m.action;
          else if (t.revision === this.revision && available(b) &&
              (m.action === 'wave' || m.action === 'nod')) {
            action = m.action;
            b.gesture = {part:action === 'nod' ? 'chest' : 'rightHand',start:b.time};
          }
          this.worker.postMessage({type:'accept',id:m.id});
          this.emit('reply',{text:m.text,action});
        }
      }
      if (this.ready && !this.paused && !this.turn && this.pending && !b.grip?.lockPending && b.time >= this.pending)
        this.ask(b,'');
      if (partner && this.ready && !this.paused) {
        const initiative=partner.take(b,!this.turn && !this.pending && !this.out &&
          available(b) && !b.attention.hover && b.time>=this.nextAuto);
        if (initiative && (initiative==='quiet' || perception(b,[]).observer==='visible'))
          this.ask(b,'',initiative);
      }
    } catch {
      this.close();
      this.emit('error',{code:'worker'});
    }
    const result = this.out;
    this.out = null;
    return result;
  }
}
