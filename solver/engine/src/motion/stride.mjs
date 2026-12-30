import {add, mul, sub, length, mix, ease, flat, rotate, approach, clamp, delta, limit} from '../model/math.mjs';

import {timing,swing as rollFoot,drive,brakeSwing} from './guided-walk.mjs';

export const sides = ['left', 'right'];
export const sign = side => side === 'left' ? 1 : -1;
const neutral = (position, yaw, side) => add(position, rotate([sign(side)*.112, .082, 0], yaw));
const toeOut = side => sign(side)*.09;
const other = side => side === 'left' ? 'right' : 'left';
const minWidth = .184;

// A smooth velocity ramp at both ends of the swing brings the ankle to
// rest before contact. Position, velocity and acceleration join the stance.
function transfer(t) {
  const ramp = .33;
  if (t > .5) return 1-transfer(1-t);
  const u = t/ramp;
  return (t < ramp ? ramp*u**3*(1-u*.5) : t-.5*ramp)/(1-ramp);
}

// Plan in a frame turning about the stance ankle. Both ends of the curve live
// on the same side of this frame, even if a straight world-space line would
// pass through the stance shoe on a tight turn.
function landing(step, center, heading) {
  const {side, support, from} = step;
  const aim = neutral(center, heading, side);
  if (step.guided) {
    const offset=rotate([-sign(side)*.027*step.guided,0,0],heading);
    aim[0]+=offset[0]; aim[2]+=offset[2];
  }
  const reach = Math.min(.965+.236*step.guided, (2.57+.39*ease((step.duration-.25)/.06))*step.duration);
  const bounded = add(from, limit(sub(aim, from), reach));
  const relative = rotate(sub(bounded, support), -heading);
  const s = sign(side);
  // The planted shoe may point across this heading while the body pivots.
  const toeClearance = .15 + .15*s*Math.sin(step.supportYaw-heading);
  relative[0] = s*clamp(s*relative[0], Math.max(minWidth-.023*step.guided,toeClearance), .50);
  const span = .51+.095*step.guided - .14*ease(Math.abs(delta(step.supportYaw,heading))/1.18);
  relative[2] = clamp(relative[2], -span, span);
  return relative;
}

// One planted stance foot, one optional swing. Never advance both contacts with the root.
export class Stride {
  constructor() {
    this.feet = {};
    for (const side of sides) {
      this.feet[side] = {position: neutral([0,0,0], 0, side), yaw: toeOut(side), pitch: 0};
    }
    this.shift = this.count = this.swing = this.lift = 0;
    this.lateral = this.arm = this.stepLengthSq = this.trend = 0;
    this.stanceYaw = this.previousYaw = this.previousSpeed = 0;
    this.last = this.step = null;
  }

  // A staggered stance can be a stable stop without lining up both feet.
  balanced(position, yaw) {
    const {left, right} = this.feet;
    const mid = flat(mix(left.position,right.position,.5));
    const [width,, stagger] = rotate(sub(left.position,right.position),-yaw);
    return length(sub(mid,position)) < .093 && width > .17 && width < .32 && Math.abs(stagger) < .22 &&
      sides.every(side => Math.abs(delta(this.feet[side].yaw,yaw+toeOut(side))) < .28);
  }

  plan(position, velocity, yaw, speed, turnRate, acceleration, closeStance=false, opening=null,turnTarget=null) {
    const moving = speed > .21;
    const steady = speed < .35 && Math.abs(turnRate) < .35 && this.balanced(position,yaw);
    if (!opening && !moving && steady) {
      this.stanceYaw = yaw;
      return;
    }
    const pivoting = ease(Math.abs(turnRate)/2.45);
    const settling = ease((.27-speed)/.20);
    // When setting off, match the first contact to the expected walking
    // speed. A full slow step would leave the back leg at its reach limit.
    const pace = Math.min(1.27, speed + .22*clamp(acceleration,0,3));
    // The first foot starts level with its neighbour. Get it ahead sooner
    // and spend less time in double support while accelerating.
    const launch = this.last ? 0 : .04*ease(acceleration/2);
    let duration = clamp(.454 - launch - .110*pace - .146*pivoting - .174*settling, .245, .46);
    let shift = .093 - .020*ease((speed-.7)/.25)*ease(acceleration) - .051*ease(pace) - .022*pivoting;
    let guided=0;
    if (this.walk) [duration,shift,guided]=timing(this,duration,shift,speed,turnRate,opening||closeStance||turnTarget!=null);
    const ahead = add(position, mul(velocity, (duration + shift)*1.45));
    const coast = steady ? add(position,mul(velocity,.10)) : null;
    // A deliberate turn has a known destination. Aim ahead of the pelvis
    // so the trailing shoe can step through, not shuffle the lead foot twice.
    const pivot=turnTarget!=null && (!!opening || Math.abs(turnRate)>.02);
    const arc=opening ? .74 : .90;
    const heading = pivot ? yaw+clamp(turnTarget-yaw,-arc,arc) : yaw+turnRate*duration*.61;
    const lateral = rotate(velocity,-yaw)[0];
    let best;
    for (const side of sides) {
      const foot = this.feet[side];
      const support = this.feet[other(side)];
      const stance=pivot?heading:yaw;
      const turn = Math.abs(delta(foot.yaw, stance + toeOut(side)));
      const gap = length(sub(neutral(position, stance, side), foot.position));
      const desired = neutral(ahead, heading, side);
      const stride = length(sub(desired, foot.position));
      const sideStep = lateral*sign(side) > .14 && stride > .09;
      if (opening && sign(side)!==opening) continue;
      if (!opening && gap < (closeStance ? .04 : .079) && turn < .28 && !(moving && (stride >= .18 || sideStep))) continue;
      // Starting a transfer commits us to a step even if the hand lets go
      // on the next tick. At a slow walk, wait for the remaining coast to
      // justify the step instead of lifting a foot already under its hip.
      if (!opening && !closeStance && coast && length(sub(neutral(coast,yaw,side),foot.position)) < .09) continue;
      const step = {side, guided, duration, support:support.position, supportYaw:support.yaw, from:foot.position};
      const end = landing(step, ahead, heading);
      // Score the distance the shoe can actually cover. For a sideways pull
      // the leading foot has room to move, while the trailing one must wait.
      const miss = length(sub(desired, add(step.support, rotate(end, heading))));
      const swivel = Math.abs(delta(foot.yaw, heading+toeOut(side)));
      // Prioritize unwinding a planted leg before it twists past the torso.
      const score = stride - miss + .18*turn + .64*Math.max(0,swivel-.65)
        + (this.last === side ? 0 : .19) + (this.last ? .04 : .14)*lateral*sign(side);
      if (!best || score > best.score) {
        best = {...step, score, startYaw:foot.yaw, end, heading, pivot,
          start:rotate(sub(foot.position, step.support), -this.stanceYaw),
          age: 0, shift, brake:0};
      }
    }
    this.step = best || null;
    if (!best) this.stanceYaw = yaw;
  }

  advance(position, velocity, yaw, dt,opening=null,turnTarget=null) {
    const speed = length(velocity);
    const turnRate = clamp(delta(this.previousYaw, yaw) / dt, -3, 3);
    const acceleration = (speed-this.previousSpeed)/dt;
    this.previousYaw = yaw;
    this.previousSpeed = speed;
    // Suppress individual hand samples while retaining a sustained launch.
    this.trend = approach(this.trend,clamp(acceleration,-5,5),8,dt);
    const gaining = clamp(this.trend,0,2);
    if (!this.step) this.plan(position, velocity, yaw, speed, turnRate, acceleration,false,opening,turnTarget);
    // At a stroll there may be several planted ticks between swings.
    // Keep the knees soft through this gap instead of standing up twice.
    let shift = 0, rise = 0, stepLength = .5*Math.min(.35,speed);
    if (this.step) {
      const s = this.step, foot = this.feet[s.side];
      // Once released, finish the existing swing on the shorter reactive
      // cadence. Ramp the clock instead of jumping to a different phase.
      if (s.guided && this.walk?.released) {
        s.finishRate=approach(s.finishRate??1,1+.48*s.guided,12,dt);
      }
      s.age += dt*(s.finishRate??1);
      const t = clamp((s.age - s.shift) / s.duration);
      // Re-aim early if the hand is released or changes direction. Commit before landing.
      if (t < .65) {
        // Aim half a step ahead, so the center crosses the stance ankle
        // near mid-stride. A decelerating body needs a shorter final step.
        s.brake = approach(s.brake,ease(-acceleration/3),14,dt);
        const lead = ((1-t)*s.duration + (.55-.047*s.guided)*(s.duration+s.shift))*(1-.71*s.brake);
        // Include the extra distance covered while getting up to speed.
        const extra = .5*lead*lead*gaining/Math.max(speed,.6);
        const heading = s.pivot && turnTarget!=null ? s.heading : yaw + turnRate*(1-t)*s.duration;
        const f = 1 - Math.exp(-19*dt*(1-ease((t-.38)/.27)));
        s.end = mix(s.end, landing(s, add(position,mul(velocity,lead+extra)), heading), f);
        s.heading += delta(s.heading, heading) * f;
      }
      const travel = length(sub(add(s.support, rotate(s.end,s.heading)), s.from));
      const size = clamp(travel/.965, .06, 1);
      // Lift early to clear the toe, with a cubic taper at both contacts.
      const wave = Math.sin(Math.PI * (t+.17*t*(1-t)));
      const arc = wave**2 * (1-(1-wave)**3);
      const curve = transfer(t+s.guided*t*(1-t)*(-.087+.57*ease((t-.52)/.38)));
      const heading = this.stanceYaw + delta(this.stanceYaw, s.heading)*curve;
      const arcPoint = add(mix(s.start,s.end,curve),
        [sign(s.side)*.019*arc*Math.sqrt(size), arc*(.016+.051*size), 0]);
      foot.position = add(s.support, rotate(arcPoint, heading));
      foot.pitch = .29 * size * Math.sin(2*Math.PI*t) * arc;
      foot.yaw = s.startYaw + delta(s.startYaw, s.heading + toeOut(s.side))*curve;
      // Synchronise weight transfer to the full step including double
      // support. Complete the half-wave on an actual solver tick.
      const period = s.duration+s.shift;
      const phase = clamp(s.age/(Math.ceil(period/dt)*dt));
      if (this.walk) {
        rollFoot(this,s,t,size,arc,phase);
        brakeSwing(this,s,position,velocity,dt);
        drive(this,s,phase,speed,dt);
      }
      const weight = Math.sin(Math.PI*phase);
      const sway = (.015+.020*Math.sqrt(size))*(1-.19*ease((speed-.55)/.7));
      // A continuous walk crosses centre at speed. A slow step eases
      // into centre so the body can pause there before the next step.
      const pause = ease((.35-speed)/.12);
      shift = -sign(s.side)*sway*weight*(1-pause*(1-weight));
      stepLength = Math.min(.48,speed*period+.10*gaining);
      rise = weight**3;
      if (t >= 1) {
        this.stanceYaw = s.heading;
        foot.pitch = 0;
        this.last = s.side;
        this.step = null;
        this.count++;
      }
    } else if (this.walk) drive(this,null,0,speed,dt);
    // Recovery can move the body while the planner is inactive.
    if (!this.step && speed === 0) this.lateral = this.arm = this.stepLengthSq = this.trend = 0;
    this.lateral = approach(this.lateral,shift,36,dt);
    this.shift = approach(this.shift,this.lateral,36,dt);
    // Drive the free arm from the actual leading foot. This stays continuous
    // through touchdown, repeated steps on one side and changes of direction.
    const separation = rotate(sub(this.feet.right.position,this.feet.left.position),-yaw);
    const swing = clamp(separation[2]/.45,-1,1)*ease(speed/.35);
    this.arm = approach(this.arm,swing,26,dt);
    this.swing = approach(this.swing,this.arm,26,dt);
    // Soften the knees before double support. The vertical clearance
    // needed by a nearly straight leg grows quadratically with stride.
    // Body.solve scales lift by 12 mm; negative values lower the pelvis.
    // Don't straighten the knees on a sudden stop before the forward
    // shoe, already committed to its landing point, has taken the load.
    const response = 14-11*ease(-this.trend/.9);
    this.stepLengthSq = approach(this.stepLengthSq,stepLength**2,response,dt);
    const height = (.005+.15*this.stepLengthSq)*rise - .265*this.stepLengthSq;
    const flow=this.walk?.flow??0;
    const lift=this.walk ? height*(1-flow)+this.walk.rise : height;
    this.lift = approach(this.lift,lift/.012,60,dt);
    // Ease the leg reach limit with foot height. Suddenly enabling a hard
    // stance limit on touchdown produces a visible pop after a reversal.
    let result = position;
    for (const side of sides) {
      const foot = this.feet[side];
      const support = flat(sub(foot.position, rotate([sign(side)*.096,0,0], yaw)));
      const d = sub(result,support);
      const radius = length(d), clearance = foot.position[1]-.082;
      // Taper only the outward radial motion before the planted leg
      // reaches its limit. Keep tangential travel through a turn.
      const outward = Math.max(0,d[0]*velocity[0]+d[2]*velocity[2])/Math.max(.001,radius);
      const brake = ease((radius-.287-.08*flow)/.14)*(1-ease(clearance/.030));
      result = add(support,limit(d,Math.min(.37+.046*flow+.65*clearance,radius-brake*dt*outward)));
    }
    return result;
  }
}
