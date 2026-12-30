import {add, approach, clamp, ease, length, limit, mix, rotate, sub} from '../model/math.mjs';
import {observerInView} from './visibility.mjs';

const ramp = (a,b,t) => ease((t-a)/(b-a));
const bearing = (body,point) => {
  const [x,,z] = rotate(sub(point,body.pose.chest),-body.yaw);
  return Math.atan2(x,z);
};

// Only reach towards a person actually in front of us. A blink can bridge
// the last sighting, but a new observer behind us cannot steer the arm.
function partner(body) {
  const a = body.attention;
  const point = a.observer && a.blink < .65 && observerInView(body.pose,a.observer)
    ? a.observer : a.remembers(body) ? a.person : null;
  return point && Math.abs(bearing(body,point)) < 1.34 ? point : null;
}

export function canOffer(body) {
  return !body.offer && !body.offerTail && body.state === 'idle' &&
    !body.attention.event && body.guard < .08 && body.reach < .02 &&
    length(body.velocity) < .055 && !!partner(body);
}

// An invitation owns no grip, force, goal for the feet or network timer.
// Advance on the same fixed clock as attention and the two-link arm.
export class HandOffer {
  constructor(body,preferred) {
    this.point = partner(body);
    const yaw = bearing(body,this.point);
    this.side = preferred === 'leftHand' ? 'left' : preferred === 'rightHand' ? 'right'
      : yaw >= 0 ? 'left' : 'right';
    this.part = this.side+'Hand';
    this.sign = this.side === 'left' ? 1 : -1;
    this.heading = yaw;
    this.start = this.seen = body.time;
    this.phase = 'reach';
    this.outcome = null;
    this.weight = this.smile = 0;
    this.until = body.time+5.8;
  }

  finish(time,outcome) {
    if (this.outcome) return;
    this.outcome = outcome;
    this.phase = outcome === 'accepted' ? 'accepted' : 'withdraw';
    this.exit = {time,weight:this.weight,smile:this.smile};
  }

  advance(body,dt) {
    const t = body.time, age = t-this.start;
    if (!this.outcome) {
      const point = partner(body);
      if (point) {
        this.point = point;
        this.seen = t;
        this.heading = approach(this.heading,bearing(body,point),4,dt);
      }
      // Give a late approach time to land, once. A parked pointer cannot
      // keep an outstretched arm waiting indefinitely.
      if (this.phase === 'wait' && body.attention.hover === this.part && !this.approached) {
        this.approached = t;
        this.until = Math.max(this.until,t+1.15);
      }
      if (t-this.seen > .65) this.finish(t,'cancelled');
      else if (t >= this.until) this.finish(t,'timeout');
    }
    if (this.exit) {
      const elapsed = t-this.exit.time;
      const duration = this.phase === 'accepted' ? .38 : this.outcome === 'timeout' ? .79 : .52;
      this.weight = this.exit.weight*(1-ramp(0,duration,elapsed));
      if (this.phase === 'accepted') {
        // Look down at the contact, then let the smile linger just long
        // enough to meet the other person's eyes. Strain takes precedence.
        const soft = body.grip?.offered && body.grip.guidance.mode!=='pulled';
        const warmth = soft ? this.exit.smile+(1-this.exit.smile)*ramp(0,.26,elapsed) : 0;
        this.smile = approach(this.smile,warmth*(1-ramp(.42,.92,elapsed)),soft ? 17 : 12,dt);
        return elapsed < 1.12 && (elapsed < duration || this.smile > .001);
      }
      this.smile = this.exit.smile*(1-ramp(0,duration,elapsed));
      return elapsed < duration;
    }
    // Eyes lead, then the arm unfolds. Let the elbow soften a little while
    // waiting. Check the hand and the person's face, without looping a wave.
    this.phase = age < .86 ? 'reach' : 'wait';
    this.weight = ramp(.16,.86,age);
    this.smile = ramp(.04,.54,age)*(1-.32*ramp(1.1,3.7,age));
    this.checkHand = (age >= 1.12 && age < 1.57) || (age >= 3.85 && age < 4.22) ||
      (this.approached != null && t-this.approached < .32);
    return true;
  }

  snapshot() {
    const {side,phase,weight,smile} = this;
    return {side,phase,weight,smile};
  }

  wrist(shoulder,rest,yaw,t) {
    const s = this.sign, w = this.weight;
    const local = rotate(sub(rest,shoulder),-yaw);
    const outward = clamp(s*Math.sin(this.heading),-.48,1);
    const settle = ramp(1.1,4.1,t-this.start);
    // Leave 60 mm of bend for breathing and for the shoulder to return
    // after contact, even if the player holds the wrist perfectly still.
    const palm = limit([s*(.177+.20*outward),-.19-.038*settle+.007*Math.sin(2.6*t),
      .438-.13*outward*outward-.02*settle],.48);
    const arc = [s*.212,-.29,.255];
    return add(shoulder,rotate(mix(mix(local,arc,w),mix(arc,palm,w),w),yaw));
  }
}
