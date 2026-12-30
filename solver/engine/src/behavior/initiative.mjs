import {add, approach, clamp, delta, dot, ease, flat, length, limit, mix, mul, rotate, sub} from '../model/math.mjs';
import {Guidance} from './guidance.mjs';

const lift = {notice:0, check:.35, tug:.8, wait:.42, lead:.32, arrive:1, lookBack:.52};
const accepting = new Set(['tug','wait','lead']);
const unit = v => mul(v,1/Math.max(.001,length(v)));

// The person owns the grip. Looking and offering are autonomous. Travel
// requires either movement along the invitation or explicit, held assent.
export class Initiative {
  constructor() {
    this.phase = this.lastId = null;
    this.assisted = false;
    this.show = this.strength = 0;
  }

  change(body,phase) {
    this.phase = phase;
    this.since = body.time;
    if (phase === 'tug' || phase === 'wait') this.origin = body.grip.input;
    if (phase === 'lead') {
      this.lastFollow = body.time;
      this.progress = 0;
      this.start = body.position;
    }
  }

  finish(body) {
    const g = body.grip;
    // The partner's yielded travel remains in world space after stopping.
    // It must not turn into recoil or count as a new input sample.
    if (g && this.assisted) {
      g.guidance = new Guidance({part:g.part,start:add(this.anchor,g.bias),center:body.position});
    }
    this.assisted = false;
    this.phase = null;
    this.show = this.strength = 0;
  }

  oppose(body,point) {
    if (!this.assisted) return;
    const input = sub(point,this.anchor);
    if (dot(input,this.direction) < -.06 || length(input) > .17) this.finish(body);
  }

  follow(body,yes) {
    if (!yes) {
      if (this.phase) this.finish(body);
      return false;
    }
    if (!body.grip || !accepting.has(this.phase)) return false;
    if (!this.assisted) {
      this.anchor = body.grip.input;
      const g = body.grip;
      g.guidance = new Guidance({part:g.part,start:g.target,center:body.position});
    }
    this.assisted = true;
    return true;
  }

  update(body,dt,canLook) {
    const {grip:g, time:t, attention, stimulus} = body;
    const c = attention.curiosity;
    const sharing = this.phase === 'lookBack' || this.phase === 'check' || this.phase === 'wait';
    if (!g?.wrist || g.canInvite === false || body.guard > .10 ||
        g.guidance.mode === 'pulled' || body.tension > .52 || !stimulus ||
        stimulus.id !== c.id || stimulus.share === false || t-c.last > (sharing ? .62 : .18)) {
      if (this.phase) this.finish(body);
      return;
    }
    if (!this.phase) {
      // Don't interrupt a walk or change the grip while the user is steering.
      if (g.guidance.mode !== 'hold' || length(body.velocity) > .10 || g.guidance.quiet < .32) return;
      const distance = length(flat(sub(c.point,body.position)));
      // An explicitly requested guide can start without seeing the partner.
      // The target itself must still have been seen in either case.
      if (c.id === this.lastId || t-g.since < .86 || t-c.seenAt < .22 ||
          (stimulus.remaining ?? Infinity) < 3.6 || distance < .72 || distance > 2.65 ||
          (!g.seen && !canLook && g.canInvite !== true) || g.shock > .15) return;
      this.lastId = c.id;
      this.point = c.point;
      this.partner = canLook ? attention.event.point : null;
      this.origin = g.input;
      this.change(body,'notice');
    } else if (c.id !== this.lastId) {
      this.finish(body);
      return;
    }
    if (canLook) this.partner = attention.event.point;
    this.point = mix(this.point,c.point,1-Math.exp(-dt*10));
    const toward = flat(sub(this.point,body.position));
    const distance = this.distance = length(toward);
    this.direction = unit(toward);
    const age = t-this.since;
    const motion = flat(sub(g.input,this.assisted ? this.anchor : this.origin));
    const along = dot(motion,this.direction);
    const offAxis = length(sub(motion,mul(this.direction,along)));
    if (along < -.07 || offAxis > .26 || (this.assisted && length(motion) > .17) ||
        distance > 3) {
      this.finish(body);
      return;
    }
    switch (this.phase) {
      case 'notice':
        if (age >= .49) this.change(body,'check');
        break;
      case 'check':
        if (age >= .46) this.change(body,'tug');
        break;
      case 'tug':
        if (age >= .43) this.change(body,this.assisted || along >= .055 ? 'lead' : 'wait');
        break;
      case 'wait':
        if (this.assisted || along >= .055) this.change(body,'lead');
        else if (age > 2.45) this.finish(body);
        break;
      case 'lead': {
        const moved = length(flat(sub(body.position,this.start)));
        if (distance < .76) this.change(body,'arrive');
        else if (age > 3.1 || moved > 1.55) this.finish(body);
        else if (!this.assisted) {
          if (along > this.progress+.008) {
            this.progress = along;
            this.lastFollow = t;
          }
          if (t-this.lastFollow > .30 || moved > this.progress+.14) this.change(body,'wait');
        }
        break;
      }
      case 'arrive':
        if (age > .88) this.change(body,'lookBack');
        break;
      case 'lookBack':
        if (age > .75) this.finish(body);
        break;
    }
    if (!this.phase) return;
    const settle = this.phase === 'lookBack' ? 1-ease((age-.16)/.4) : 1;
    this.show = approach(this.show,lift[this.phase]*settle,9,dt);
    const tug = ease((t-this.since)/.16)*(1-ease((t-this.since-.22)/.21));
    const strength = this.phase === 'tug' ? tug : this.phase === 'lead' ? .52 : this.phase === 'wait' ? .16 : 0;
    this.strength = approach(this.strength,strength,19,dt);
  }

  drive(body,force,direction) {
    if (!this.phase) return {force,direction};
    const heading = Math.atan2(this.direction[0],this.direction[2]);
    if (this.phase === 'notice' || this.phase === 'check') return {force:mul(force,.78),direction};
    // A tentative tug shifts the torso and arm above planted feet.
    // Repeating it must never drag a stationary person across the room.
    if (this.phase === 'tug') return {force:mul(force,.4),direction};
    if (this.phase === 'lead') {
      const speed = .70*ease((body.time-this.since)/.33)*clamp((this.distance-.6)/.34,.24,1);
      const steer = clamp(delta(body.yaw,heading),-.27,.27);
      return {force:limit(add(mul(this.direction,8.3*speed),mul(force,.17)),6.8),direction:body.yaw+steer};
    }
    return {force:mul(force,.16),direction:body.yaw};
  }

  // When the user holds Follow, the virtual partner yields with the
  // actual planted stride. No cursor movement or synthetic Body.move().
  yieldGrip(body,previous) {
    const g = body.grip;
    if (!this.assisted || !g || this.phase !== 'lead') return;
    const translation = sub(body.position,previous);
    const shift = sub(rotate(g.guidance.pocket,body.yaw),g.guidance.anchor);
    const adjust = limit(mul(shift,.085),.0034);
    g.guidance.anchor = add(g.guidance.anchor,adjust);
    g.bias = add(g.bias,add(translation,adjust));
    g.target = add(g.input,g.bias);
  }

  snapshot(body) {
    if (!this.phase || !body.grip) return null;
    const {phase,direction,point,strength,show,assisted} = this;
    const cue = add(body.grip.target,add(mul(direction,.24),[0,.09,0]));
    return {phase,direction,point,strength,show,assisted,cue,age:body.time-this.since};
  }
}
