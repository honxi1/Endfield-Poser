import {zero, segment, add, sub, mul, mix, flat, length, ease, clamp, delta, limit, rotate, approach} from '../model/math.mjs';
import {guide} from '../motion/guided-walk.mjs';
import {planCatch} from '../motion/recovery.mjs';
import {DT} from '../model/time.mjs';

const shockRate = 6;
const shockDecay = Math.exp(-DT*shockRate);
// Mean fraction of an evenly applied impulse still present at the end
// of an interval, using the same exponential decay as the body.
function retained(t) {
  return -Math.expm1(-t*shockRate)/(t*shockRate);
}

// Mouse/camera updates may arrive much more slowly than display frames.
// Interpolate continuous input on the physics clock. Leave a discontinuous
// yank intact so a lost grip does not survive for an extra half-frame.
export function samplePull(g,time,interval) {
  if (!g || g.rigid || g.previousGoal===g.goal) return null;
  const start=g.previousGoal, end=g.goal;
  const span=g.sampleTime===null ? 0 : time-g.sampleTime;
  g.sampleTime=time;
  g.cadence = span>interval+1e-9 && span<=.20+1e-9 ? Math.min(.20,span) : 0;
  // An ankle or an assisted lead need not advance the gait observer.
  // Compare consecutive device targets, never the whole drag since grab.
  if (g.guidance.jumped(end,start)) return null;
  // For a held sample we already integrated the intervening quiet ticks.
  // Credit only the part of this new motion still acting on the body.
  const weight=g.cadence ? retained(Math.max(DT,g.cadence))/retained(Math.max(DT,interval)) : 1;
  return remainder=>{
    const point=remainder>1e-10 ? mix(start,end,clamp(1-remainder/interval)) : end;
    loadGrip(g,point,weight);
  };
}

export function loadGrip(g,point,weight=1) {
  if (g.input===point) return;
  const travel = length(sub(point,g.input));
  if (travel>1e-6) g.dirty = true;
  g.shock = Math.min(2.5,g.shock+travel*weight);
  g.input = point;
  g.target = add(point,g.bias);
  // Retire the displayed arm as its physical counterpart actually moves.
  if (g.handoff) g.carry = Math.min(g.carry,1-segment(0,.15*g.armScale,length(sub(point,g.start))));
}

// Integrate ground forces and transfer unstable actors to the recovery planner.
export function gripOffset(actor) {
  const g = actor.grip;
  // A shoulder moves around the trunk as it turns. Follow its original
  // lever arm without feeding breathing or a crouch back into the feet.
  const anchor = g.shoulder ? rotate(g.guidance.anchor,actor.yaw-g.yaw) : g.guidance.anchor;
  const offset = sub(sub(g.target,actor.position),anchor);
  offset[1] = g.target[1]-g.start[1];
  return offset;
}

export function reactToPull(actor,offset) {
  const g = actor.grip;
  g.dirty = false;
  const excess = length(flat(offset)) + .85*Math.max(0,-offset[1]);
  // In a moving stance a one-tick yank past arm's reach can topple
  // the body even from a crossed wrist. Use the current torso and
  // the latest hand sample, never the grip's pre-turn world bearing.
  const reach = flat(sub(g.target,actor.position));
  const overreach = (g.wrist || g.part === 'chest') && g.guidance.jumped(g.target) &&
    length(actor.velocity) > .25 && length(reach) > 1.01;
  if ((excess > 1.06 || overreach) && g.shock > .72) {
    stumble(actor,overreach ? reach : offset);
    return true;
  }
  // A shorter impulse can be caught with a balancing step. Oppose it with
  // the free arm and absorb the landing in the knees, then settle.
  const impulse = segment(.4,.86,excess)*segment(.37,.66,g.shock);
  if (impulse > actor.startle) {
    const kick = limit(mul(flat(offset),1.9),1);
    actor.velocity = limit(add(actor.velocity,mul(kick,.86*(impulse-actor.startle))),1.35);
    actor.startle = impulse;
  }
  return false;
}

export function balance(actor,push) {
  const g = actor.grip;
  let load;
  let force = zero(), direction = actor.yaw, crouch = 0, shoulderRoll = 0;
  if (g?.ankle) {
    actor.hand = null;
    actor.tension = 0;
  } else if (g) {
    const offset = gripOffset(actor);
    if (g.dirty && reactToPull(actor,offset)) return;
    if (!actor.initiative.assisted) g.guidance.advance(actor,offset,DT);
    const horizontal = flat(offset), distance = length(horizontal);
    load = actor.joints?.load(actor,offset);
    const slack = load?.slack ?? (g.wrist ? .15*g.armScale : .04);
    crouch = load?.crouch ?? clamp((-offset[1]-.018) * (g.wrist ? .5 : .83), -.014, .32);
    // A compliant grip. Small pulls are absorbed by the arm before the feet follow.
    force = limit(mul(horizontal, 26 * Math.max(0, 1-slack/Math.max(.001,distance))), 10.4);
    actor.tension = clamp((distance - slack*.4) * 1.45 + Math.abs(offset[1])*.45);
    g.shock *= shockDecay;
    if (distance > .095) {
      const desired = Math.atan2(horizontal[0], horizontal[2]);
      direction += delta(actor.yaw, desired) * ease((distance-.16)/.48);
    }
    if (g.shoulder) shoulderRoll = -g.shoulder*clamp(.9*offset[1],-.18,.18);
    if (load?.roll) shoulderRoll = load.roll;
    ({force,direction} = g.guidance.drive(horizontal,force,actor.yaw,direction));
    actor.reach = g.wrist ? approach(actor.reach, 1, 22, DT) : 0;
    actor.hand = g.wrist ? g.part : null;
  } else if (actor.wristRelease) {
    actor.reach = 1-segment(0,.52,actor.time-actor.wristRelease.time);
    if (!actor.reach) actor.wristRelease = null;
  } else {
    actor.reach = approach(actor.reach, 0, 10, DT);
  }
  actor.strain = g ? g.guidance.strain : approach(actor.strain,0,11,DT);
  actor.company = g ? g.guidance.cooperation : approach(actor.company,0,9,DT);
  const attention = actor.attention.advance(actor,DT);
  load?.aim?.(attention);
  actor.joints?.settle(load,DT);
  const {head,pitch,turn,offer} = attention;
  const rest=actor.leisure;
  if(rest && !g){
    crouch+=.41*rest.squat;
    if(rest.drive)force=add(force,mul(rest.current.axis,rest.drive));
    // The partner supplies a screen-relative speed. Ground forces, gait
    // planning and the existing workspace limits still own each step.
    const escape=actor.attention.partner.evade;
    if(escape && actor.restYaw!=null && !actor.gesture && !actor.offer && !actor.wristRelease){
      force=mul(rotate([escape,0,0],actor.restYaw),9.5);
      direction=actor.restYaw+Math.sign(escape)*(Math.abs(escape)>.85?1.31:.27);
    }
  }
  ({force,direction} = actor.initiative.drive(actor,force,direction));
  // A free hand can transfer momentum without creating a grab or changing
  // facing. The same ground damping, stance limits and stride planner below
  // absorb the load. No pressure survives into the next input interval.
  if(push&&!g)force=push;
  else if(push&&actor.contactField)force=add(force,push);
  direction += turn;
  actor.attentionWeight = approach(actor.attentionWeight,offer,8,DT);
  actor.startle *= Math.exp(-DT*4.6);
  actor.guard = approach(actor.guard,actor.startle,19,DT);
  crouch += .102*actor.guard + .034*actor.strain*(1-actor.guard);
  // Both feet stay planted when pressed down. Allow a small rebound on release.
  actor.compressionSpeed += ((crouch - actor.compression)*184 - actor.compressionSpeed*19)*DT;
  actor.compression += actor.compressionSpeed*DT;
  // Unit mass with viscous damping. Momentum continues briefly after release.
  const damping = g ? 8.3 : 9.5;
  actor.velocity = add(actor.velocity, mul(sub(force, mul(actor.velocity,damping)),DT));
  // Plan gait from achievable travel, including any host workspace limit.
  if (actor.workspace) actor.velocity = actor.workspace.velocity(actor.position,actor.velocity,DT);
  const speed = length(actor.velocity);
  const returning=actor.attention.restTurn;
  actor.yaw += (attention.restRate ?? clamp(delta(actor.yaw, direction)*5, -2.85, 2.85))*DT;
  guide(actor,speed,DT);
  const previous = actor.position;
  if (!actor.ankles?.advance(actor,DT)) {
    actor.position = actor.stride.advance(add(actor.position, mul(actor.velocity, DT)), actor.velocity, actor.yaw, DT,
      returning.opening,returning.target);
  }
  actor.initiative.yieldGrip(actor,previous);
  if (g) {
    const {strength,direction:lead} = actor.initiative;
    actor.target = strength ? add(g.target,mul(add(mul(lead,.11),[0,.14,0]),strength)) : g.target;
  }
  actor.steps = actor.stride.count;
  const active = actor.initiative;
  const weightShift = active.phase === 'tug' ? mul(active.direction,.10*active.strength) : zero();
  const local = rotate(add(weightShift,add(mul(force,.013),mul(actor.velocity,.075))),-actor.yaw);
  const effort = 1-.64*actor.company+.20*actor.strain;
  actor.tilt = approach(actor.tilt, local[0]*effort+shoulderRoll, 9, DT);
  actor.lean = approach(actor.lean, local[2]*(effort-.105*(actor.stride.walk?.flow??0)) + .022*speed + actor.compression*.93, 9, DT);
  actor.look += clamp((head-actor.look)*10,-4.6,4.6)*DT;
  actor.nod = approach(actor.nod, pitch, 8, DT);
}

function stumble(actor,offset) {
  actor.cancelOffer();
  actor.offer = actor.offerTail = actor.wristRelease = null;
  actor.recovery = planCatch(actor,offset);
  actor.ankles?.reset();
  actor.joints?.reset();
  actor.initiative.finish(actor);
  actor.attention.cancel();
  actor.company = actor.strain = 0;
  actor.grip = actor.gesture = actor.stride.step = null;
  actor.startle = 0;
  actor.velocity = zero();
  actor.tension = 0;
  actor.falls++;
}
