import {add, approach, clamp, delta, ease, flat, length, limit, mix, mul, rotate, sub} from '../model/math.mjs';

const historySeconds = .25;
const catchUpSpeed = .29; // m/s of extra speed available during a sustained walk
const courseSpeed = .12;

// The last quarter second of horizontal hand motion provides a direction
// and a pace. A single swept distance cannot tell a lead from a jerk.
export class Guidance {
  constructor(grip) {
    this.mode = 'hold';
    this.anchor = flat(sub(grip.start,grip.center));
    this.pocket = [grip.part === 'leftHand' ? .288 : -.288,0,.094];
    this.samples = [{time:0,point:flat(grip.start),distance:0}];
    this.cooperation = this.strain = this.travel = this.quiet = this.time = 0;
    this.interval = this.still = 0;
    this.sincePull = Infinity;
    this.course = null;
    this.steady = this.overload = 0;
  }

  jumped(target,previous=this.samples.at(-1).point) {
    return Math.hypot(target[0]-previous[0],target[2]-previous[2]) > .54;
  }

  measure(grip,dt) {
    const point = flat(grip.target);
    const last = this.samples.at(-1);
    const moved = length(sub(point,last.point));
    this.time += dt;
    if (moved > .0001) {
      // Interpolated ticks supply direction and load, not fresh camera
      // observations. Wait at least one real packet gap before coasting.
      this.interval = Math.min(.20,Math.max(this.time-last.time,grip.cadence ?? 0));
      this.travel += moved;
      this.samples.push({time:this.time,point,distance:last.distance+moved});
    }
    const end = this.samples.at(-1);
    this.quiet = this.time-end.time;
    const cutoff = end.time-historySeconds;
    // Measure between actual hand samples. At 5 Hz a naive 250 ms sum
    // alternately sees one or two packets from the exact same steady walk.
    while (this.samples.length > 2 && this.samples[1].time <= cutoff) this.samples.shift();
    const [a,b] = this.samples;
    const f = b ? clamp((cutoff-a.time)/(b.time-a.time)) : 0;
    const start = b ? mix(a.point,b.point,f) : a.point;
    const displacement = sub(end.point,start);
    this.path = end.distance-a.distance-(b ? f*(b.distance-a.distance) : 0);
    this.moving = 1-ease((this.quiet-this.interval)/.14);
    const rate = this.moving/historySeconds;
    this.signal = mul(displacement,rate);
    this.pace = length(this.signal);
    // Reserve the full catch-up allowance until the lead is twice that
    // fast. Use net progress: camera jitter accumulates path even at rest.
    this.walk = ease(this.pace/(2*catchUpSpeed));
    this.straight = length(displacement)/Math.max(.001,this.path);
    if (this.pace > courseSpeed) {
      this.course = Math.atan2(displacement[0],displacement[2]);
      this.still = 0;
    } else this.still += dt;
    return moved;
  }

  advance(body,offset,dt) {
    const g = body.grip, wrist = g.wrist;
    const moved = this.measure(g,dt);
    const distance = length(flat(offset));
    const shock = moved > .30 || (g.shock > .37 && distance > .30);
    const consistent = this.samples.length >= 3 && this.straight > .83 && this.pace > .145 && this.pace < 1.43;
    this.steady = consistent ? this.steady+dt : 0;
    // A sustained gap means the partner has outpaced even a willing
    // follower. Brief gaps during a step or a sparse input packet are OK.
    const losingGround = distance > .47 && length(body.velocity)+.06 < this.pace;
    this.overload = (losingGround || distance > .62) ? this.overload+dt : 0;
    const rushed = this.pace > 1.59 || body.startle > .18 || this.overload > .13;
    this.sincePull += dt;
    if (shock || rushed || (!wrist && distance > .13)) {
      this.mode = 'pulled';
      this.sincePull = 0;
    } else if (Math.max(this.quiet,this.still) > Math.max(.28,2.1*this.interval) && this.sincePull > .42 && distance < .29) {
      this.mode = 'hold';
      this.travel = 0;
    } else if (wrist && this.sincePull > .44 && this.steady > .16 && this.travel > .265 && distance < .43) {
      this.mode = 'together';
    }
    const together = this.mode === 'together';
    this.cooperation = approach(this.cooperation,together ? 1 : 0,together ? 8 : 13,dt);
    this.strain = approach(this.strain,this.mode === 'pulled' ? ease(distance/.57) : 0,12,dt);
    // Reposition alongside a moving partner. Rotate the rest offset with
    // the torso gradually so a turn cannot instantly tow the root sideways.
    this.arc = this.course === null ? 0 : delta(body.yaw,this.course);
    // At a U-turn both arcs are about as short. Turn toward the held
    // hand so it travels in front of the chest instead of behind the back.
    if (Math.abs(this.arc) > 2.54 && this.cooperation > .6) this.arc = Math.sign(this.pocket[0])*2.54;
    this.correction = [0,0,0];
    if (wrist && this.cooperation > .02) {
      const pivot = ease((this.cooperation-.64)/.34)*ease(Math.abs(this.arc)/.7)*ease(this.pace/.25);
      const yaw = body.yaw+pivot*clamp(this.arc*5,-2.85,2.85)*.16;
      const shift = sub(rotate(this.pocket,yaw),this.anchor);
      // Changing an offered arm into an arm at one's side also moves the
      // effective target. At low speed give correction of existing lag
      // priority over this extra motion. Stop both when the hand rests.
      const pocketSpeed = (.44*this.walk+.47*pivot)*this.walk;
      const velocity = limit(mul(shift,6*this.cooperation),pocketSpeed);
      this.anchor = add(this.anchor,mul(velocity,dt));
      this.correction = mul(velocity,pivot);
    }
  }

  drive(offset,force,yaw,direction) {
    if (this.cooperation < .001 || this.course === null) return {force,direction};
    // Follow the partner's velocity even when the wrist is within the
    // passive arm's slack. Positional feedback trims slowly accumulated lag.
    const trim = mul(offset,3.9);
    const pace = sub(mul(this.signal,.92),this.correction);
    const speed = this.pace+catchUpSpeed*this.walk+length(this.correction);
    const drive = limit(mul(add(pace,trim),8.3),Math.min(10.4,speed*8.3));
    const steering = this.cooperation*ease(this.pace/.3);
    return {
      // Keep the physical pull for a stationary hand beyond reach, even
      // while the cooperative behaviour is waiting for its hold timeout.
      force:mix(force,drive,this.cooperation*this.moving),
      direction:yaw+delta(yaw,direction)*(1-steering)+this.arc*steering,
    };
  }
}
