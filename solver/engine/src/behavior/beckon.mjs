import {add, clamp, ease, limit, mix, rotate, sub} from '../model/math.mjs';

// The invitation owns the envelope, so interrupting a gesture or changing phase
// can retrace the same arc without restarting a second clock in the arm.
export function beckon(shoulder, wrist, side, yaw, invitation) {
  if (!invitation || !(invitation.show > 0)) return wrist;
  const {point, show} = invitation;
  if (point?.length !== 3 || !point.every(Number.isFinite)) return wrist;
  const s = side === 'left' ? 1 : -1;
  const [x,y,z] = rotate(sub(point,shoulder),-yaw);
  const weight = clamp(show) * ease((z+.24)/.30);
  if (!weight) return wrist;

  // Present just below the object. Keep a bent elbow and let the torso turn
  // towards targets on the far side instead of sweeping across the ribcage.
  const range = Math.hypot(x,z);
  const across = ease((-s*x-.10)/.45);
  const heading = clamp(Math.atan2(s*x+.055,Math.max(z,.16)), -.105, 1.12);
  const reach = .254 + .213*ease((range-.34)/.34) - .06*across;
  const height = clamp((y-.165)/Math.max(1,1.6*range),-.32,.16);
  const offer = limit([s*reach*Math.sin(heading),height,reach*Math.cos(heading)],.494);

  // Sweep outwards first, then float the wrist under the object. A quadratic
  // curve keeps the target inside the reach sphere throughout the lift.
  const arc = [s*.227,-.181,.234];
  const rest = rotate(sub(wrist,shoulder),-yaw);
  const local = mix(mix(rest,arc,weight),mix(arc,offer,weight),weight);
  return add(shoulder,rotate(local,yaw));
}
