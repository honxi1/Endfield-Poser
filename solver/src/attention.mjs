import {approach, clamp, delta, ease, length, rotate, sub} from './math.mjs';
import {Curiosity} from './curiosity.mjs';
import {observerInView, visibility} from './visibility.mjs';

const ramp = (a,b,t) => ease((t-a)/(b-a));
const blink = t => ramp(0,.044,t)-ramp(.063,.155,t);
const sideOf = part => part.startsWith('left') ? 1 : part.startsWith('right') ? -1 : 0;
const signed = n => clamp(n,-1,1);

function angles(body,point,near = false) {
  const [x,y,z] = rotate(sub(point,body.pose.head),-body.yaw);
  const depth = near ? Math.max(.23,z) : z;
  return [Math.atan2(x,depth), Math.atan2(-y,Math.hypot(x,depth))];
}

// A short-lived visual memory and tactile reflex, advanced on the physics
// clock. The virtual observer can move independently from the held joint.
// Nothing here chooses a new contact, applies a force or translates a foot.
export class Attention {
  constructor() {
    this.curiosity = new Curiosity();
    this.observer = this.event = this.hover = null;
    this.phase = 'idle';
    this.x = this.y = this.blink = this.wide = this.shrug = this.side = 0;
    this.nextBlink = 2.65;
    this.lastSurprise = -Infinity;
    this.lastSeen = -Infinity;
    this.lastPart = null;
    this.person = null;
    this.sighted = -Infinity;
    this.aimYaw = this.aimPitch = this.changed = 0;
    this.touch = 0;
    this.preview = null;
  }

  snapshot() {
    const {x,y,blink,wide,phase} = this;
    return {x,y,blink,wide,phase,part:this.event?.part ?? this.hover,touch:this.touch};
  }

  notice(part) {
    if (part !== this.hover) this.preview = null;
    this.hover = part;
  }

  sees(body,part) {
    if (!this.observer) return true; // Scripted inputs without a viewpoint.
    if (this.preview && part === this.hover && length(sub(this.observer,this.preview)) < .45) return true;
    const {visible} = visibility(body.pose,this.observer,part);
    if (visible && (this.blink < .65 || this.remembers(body))) {
      this.lastPart = part;
      this.lastSeen = body.time;
      this.lastPlace = this.observer;
      if (part === this.hover) this.preview = this.observer;
      return true;
    }
    // A blink or looking down at the offered hand shouldn't erase an
    // approach. Don't transfer that expectation to a new point behind us.
    return part === this.lastPart && body.time-this.lastSeen < .25 &&
      length(sub(this.observer,this.lastPlace)) < .55;
  }

  remembers(body) {
    return this.person && this.observer && body.time-this.sighted < .21 &&
      length(sub(this.observer,this.person)) < .36;
  }

  contact(body,part) {
    const t = body.time;
    const seen = this.sees(body,part);
    this.notice(null);
    // Seeing the person and noticing the reach are different. Store a
    // visible face even if the far shoulder hid the approaching hand.
    const visible = this.observer && this.blink < .65 && observerInView(body.pose,this.observer);
    const point = visible ? this.observer : this.remembers(body) ? this.person :
      seen && this.observer ? this.lastPlace : null;
    const prev = this.event;
    if (prev?.part === part && prev.seen === seen && t-prev.start < .30) return seen;
    const strength = seen ? 0 : (point ? .52 : 1)*(.28 + .72*ramp(.45,3.2,t-this.lastSurprise));
    if (!seen) {
      this.lastSurprise = t;
      this.nextBlink = t+2.35;
    }
    const local = rotate(sub(body.pose[part],body.pose.chest),-body.yaw);
    this.side = Math.abs(local[0]) > .06 ? Math.sign(local[0]) : sideOf(part) || 1;
    const yaw = point ? angles(body,point)[0] : 0;
    // Choose a finite search arc from touch alone. Never use the hidden
    // person's true bearing, even to break the tie directly behind us.
    let pivot = point ? (Math.abs(yaw) > .84 ? body.yaw+.9*yaw : null)
      : seen ? null : body.yaw+this.side*2.24;
    if (prev?.part === part && prev.pivot != null && t-prev.start < 1.6 && !point) pivot = prev.pivot;
    this.event = {part, start:t, seen, strength, found:point ? t : null,
      pivot, point, sight:t, released:null, turning:prev?.part === part && prev.pivot != null
        ? Math.max(t-.5,prev.turning) : t};
    return seen;
  }

  release(time) {
    if (this.event) this.event.released = time;
  }

  cancel() {
    this.notice(null);
    this.curiosity.clear();
    if (this.partner) {
      this.pastime = null;
      this.partner.activity = 'rest';
    }
    this.event = null;
    this.aimYaw = this.aimPitch = this.touch = this.shrug = this.wide = this.x = this.y = this.blink = 0;
    this.phase = 'idle';
  }

  // Quiet moments in the standalone trial. Work from sightings only: once
  // someone leaves the field of view, their new position is not a target.
  atEase(body) {
    const t = body.time, age = t-this.sighted;
    const present = age < .18; // bridge a blink
    const engaged = present && t < this.partner.attendUntil;
    let cue = this.pastime;
    if (!cue || (present && !cue.present) || (engaged && cue.kind !== 'attend')) {
      cue = {kind:present ? 'attend' : 'rest',until:t+2.25};
    }
    if (cue.kind === 'attend' && !present && age > .72) {
      cue = {kind:'rest',until:t+1.8};
    }
    if (engaged) cue.until = Math.max(cue.until,this.partner.attendUntil);
    if (t >= cue.until) {
      // Vary dwell times on the simulation clock. Keep the same targets
      // through a fixation, even if the display or API stalls.
      if (cue.kind === 'attend' || (cue.kind === 'rest' && !present)) {
        this.breaks = (this.breaks ?? 0)+1;
        const kind = ['rest','look_around','check_hand','look_around'][this.breaks%4];
        const side = kind === 'look_around' && Math.abs(body.look) > .12 ?
          -Math.sign(body.look) : Math.sign(Math.sin(this.breaks*2.44));
        const duration = kind === 'check_hand' ? 1.48 : .98+.29*Math.sin(t*1.6);
        cue = {kind,side,start:t,until:t+duration};
      } else {
        cue = {kind:present ? 'attend' : 'rest',until:t+2.56+.71*Math.cos(t*1.27)};
      }
    }
    cue.present = present;
    this.pastime = cue;
    this.partner.activity = cue.kind;
    if (cue.kind === 'attend') {
      const [yaw,pitch] = angles(body,this.person);
      return [present ? 'face' : 'search',clamp(yaw,-1.22,1.22),clamp(pitch,-.45,.48)];
    }
    if (cue.kind === 'look_around') {
      return ['lookAround',cue.side*(.52+.12*Math.cos(cue.start)),.12*Math.sin(cue.start)];
    }
    if (cue.kind === 'check_hand') {
      const wrist = cue.side > 0 ? body.pose.leftHand : body.pose.rightHand;
      const [yaw,pitch] = angles(body,wrist,true);
      const lift = 1.56*cue.side*ramp(.09,.42,t-cue.start)*ramp(0,.34,cue.until-t);
      return ['checkHand',clamp(yaw,-.78,.78),clamp(pitch,0,.74),lift];
    }
    return null;
  }

  focus(body,dt) {
    const t = body.time, e = this.event;
    const speed = length(body.velocity);
    const inView = this.observer && this.blink < .65 && observerInView(body.pose,this.observer);
    this.partner?.observe(body,!!inView);
    if (inView) {
      this.person = this.observer;
      this.sighted = t;
    }
    if (e && !body.grip) {
      const min = e.seen ? 1.2 : 2.55;
      if (t-e.start > min && t-(e.released ?? e.start) > .48) this.event = null;
    }
    const free = !this.event && !body.offer && !body.gesture && !body.stride.step && speed < .08;
    const offered = free && this.hover && this.sees(body,this.hover);
    const interest = this.curiosity.inspect(body,dt,free && !offered);
    if (this.partner) {
      this.partner.activity = 'rest';
      if (free && !body.grip && !body.recovery && !offered && !interest) {
        const focus = this.atEase(body);
        if (focus) return focus;
      } else this.pastime = null;
    }
    if (!this.event) {
      const invite = body.offer;
      if (invite && !invite.outcome) {
        // The face target is a sighting, never a hidden camera location.
        // Glance down at the actual solved wrist, then meet their eyes again.
        if (invite.checkHand || t-invite.seen > .21) {
          const [yaw,pitch] = angles(body,body.pose[invite.part],true);
          return ['offerHand',clamp(yaw,-.8,.8),clamp(pitch,-.4,.72)];
        }
        const [yaw,pitch] = angles(body,invite.point);
        return ['face',yaw,clamp(pitch,-.48,.52)];
      }
      if (offered) {
        return ['approach',sideOf(this.hover)*.44,.32];
      }
      if (interest) {
        const [yaw,pitch] = angles(body,interest);
        return ['observe',yaw,clamp(pitch,-.45,.56)];
      }
      return ['idle',.075*Math.sin(t*1.12),.042*Math.sin(t*1.77)];
    }

    const age = t-e.start;
    // Different entry and exit thresholds keep gaze stable through a slow step.
    e.walking = speed > (e.walking ? .13 : .22) || body.tension > (e.walking ? .28 : .41);
    const walking = e.walking;
    if (walking || body.grip?.maxTravel > .16) e.pivot = null; // Locomotion has priority.
    if (!e.seen && age < .115) return ['flinch',body.look,.15];

    if (inView) {
      if (e.found === null) {
        e.found = t;
        const yaw = angles(body,this.observer)[0];
        if (e.pivot !== null) e.pivot = Math.abs(yaw) > .72 ? body.yaw+.9*yaw : null;
      }
      e.point = this.observer;
      e.sight = t;
    }
    const cycle = e.found === null ? 0 : (t-e.found) % 2.65;
    const canLook = e.point && t-e.sight < .48;
    const invitation = body.initiative;
    invitation.update(body,dt,canLook);
    if (invitation.phase) {
      const share = ['check','wait','lookBack'].includes(invitation.phase);
      if (share && canLook) {
        const [yaw,pitch] = angles(body,e.point);
        if (Math.abs(yaw) < 1.32) return ['face',yaw,clamp(pitch,-.48,.52)];
      }
      if (share && invitation.partner) {
        const [yaw,pitch] = angles(body,invitation.partner);
        return ['search',clamp(yaw,-1.22,1.22),clamp(pitch,-.38,.45)];
      }
      if (share) {
        const [yaw,pitch] = angles(body,body.pose[e.part],true);
        return ['contact',clamp(yaw,-.82,.82),clamp(pitch,-.4,.55)];
      }
      const [yaw,pitch] = angles(body,invitation.point);
      return ['observe',clamp(yaw,-1.2,1.2),clamp(pitch,-.45,.56)];
    }
    const mode = body.grip?.guidance.mode;
    const bracing = mode === 'pulled' || body.guard > .12 || body.tension > .72;
    const firstLook = !bracing && e.seen && age < .36;
    if (firstLook) {
      const [yaw,pitch] = angles(body,body.pose[e.part],true);
      return ['contact',clamp(yaw,-.91,.91),clamp(pitch,-.5,.72)];
    }
    // Count completed steps, not seconds. Look over during a stable
    // stride, breaking eye contact immediately if balance is challenged.
    if (mode === 'together') {
      e.nextCheck ??= body.steps+4;
      if (canLook && !bracing && body.steps >= e.nextCheck) {
        e.checkUntil = t+.38;
        e.nextCheck = body.steps+5;
      }
    }
    if (bracing) e.checkUntil = 0;
    const check = mode === 'together' && t < e.checkUntil && canLook &&
      Math.abs(angles(body,e.point)[0]) < 1.25;
    if (bracing || (walking && (age > .79 || !e.seen) && !check)) {
      const heading = speed > .1 ? Math.atan2(body.velocity[0],body.velocity[2]) :
        (body.grip?.guidance.course ?? body.yaw);
      return ['path',clamp(delta(body.yaw,heading),-.83,.83),bracing ? .36 : .14];
    }
    if (canLook && (cycle < 1.94 || walking || !body.grip)) {
      const [yaw,pitch] = angles(body,e.point);
      if (Math.abs(yaw) > 1.34) return ['search',Math.sign(yaw)*1.24,0];
      return ['face',yaw,clamp(pitch,-.48,.52)];
    }
    if (e.found === null && age < 1.9) return ['search',this.side*1.24,age < .34 ? .29 : .015];
    if (body.grip && (cycle >= 1.94 || !canLook)) {
      const [yaw,pitch] = angles(body,body.pose[e.part],true);
      return ['contact',clamp(yaw,-.77,.77),clamp(pitch,-.45,.56)];
    }
    return ['settle',0,0];
  }

  advance(body,dt) {
    const t = body.time;
    const [phase,yaw,pitch,lift=0] = this.focus(body,dt);
    const e = this.event, age = e ? t-e.start : Infinity;
    const strength = e?.strength ?? 0;
    this.touch = 1-ramp(0,.37,age);
    this.shrug = strength*(ramp(.015,.115,age)-ramp(.14,.48,age));
    this.wide = strength*(ramp(.09,.20,age)-ramp(.36,.84,age));
    if (t-this.nextBlink > .17) this.nextBlink = t+3.3+.84*Math.sin(t*2.83);
    this.blink = Math.max(blink(t-this.nextBlink),strength*blink(age-.008));

    // Saccade, delayed head follow, then a limited pivot via the stride
    // planner. As the head catches up, the eyes re-centre on the target.
    if (phase !== this.phase) {
      this.changed = t;
      this.phase = phase;
    }
    const {headYaw,headPitch} = body.pose;
    this.x = approach(this.x,signed(delta(headYaw,body.yaw+yaw)/.45),40,dt);
    this.y = approach(this.y,signed((pitch-headPitch)/.30),36,dt);
    if (t-this.changed >= .075 || phase === 'idle') {
      this.aimYaw = clamp(.78*yaw,-.91,.91);
      this.aimPitch = clamp(.72*pitch,-.36,.49);
    }
    // Never twist a stationary wrist away from the person's grip to
    // improve eye contact. A moving lead already steers the feet.
    const turn = !body.grip && e?.pivot != null && age < 2.08
      ? clamp(delta(body.yaw,e.pivot),-.44,.44)*ramp(.29,.47,t-e.turning) : 0;
    return {head:this.aimYaw,pitch:this.aimPitch,turn,
      offer:phase === 'approach' && this.hover.endsWith('Hand') ? sideOf(this.hover) : lift};
  }
}
