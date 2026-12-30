// Metres, right-handed, +Y up, +Z forward. Arrays cross the adapter boundary.
export const clamp = (x, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
export const lerp = (a, b, f) => a + (b - a) * f;
export const ease = x => (x = clamp(x), x * x * (3 - 2 * x));
export const approach = (x, target, speed, dt) => lerp(x, target, -Math.expm1(-speed * dt));
export const delta = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a, n) => [a[0] * n, a[1] * n, a[2] * n];
export const mix = (a, b, f) => add(a, mul(sub(b, a), f));
export const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
export const length = a => Math.sqrt(dot(a, a));
export const flat = a => [a[0], 0, a[2]];
export const limit = (a, r) => mul(a, Math.min(1, r / Math.max(1e-9, length(a))));
export const rotate = ([x,y,z], yaw) =>
  [x * Math.cos(yaw) + z * Math.sin(yaw), y, z * Math.cos(yaw) - x * Math.sin(yaw)];

// Rotate a segment on its sphere, keeping its exact length even across an IK pole.
export function turnTowards(before, after, maxAngle) {
  const radius = length(after);
  const u = mul(before, 1/length(before));
  const projection = dot(after, u);
  if (projection >= radius * Math.cos(maxAngle)) return after;
  let tangent = sub(after, mul(u, projection));
  if (length(tangent) < 1e-8) {
    const a = Math.abs(u[0]) < .9 ? [1,0,0] : [0,1,0];
    tangent = sub(a, mul(u, dot(u, a)));
  }
  return add(mul(u, radius*Math.cos(maxAngle)), mul(tangent, radius*Math.sin(maxAngle)/length(tangent)));
}

// Analytic two-link IK. Project the preferred bend onto the plane normal to the limb.
export function chain(base, end, pole, a, b) {
  const span = sub(end, base);
  const d = clamp(length(span), Math.abs(a-b) + .0001, a+b - .0001);
  const axis = length(span) < 1e-8 ? [0,-1,0] : mul(span, 1 / length(span));
  let bend = sub(pole, mul(axis, dot(axis, pole)));
  if (length(bend) < 1e-4) {
    const other = Math.abs(axis[1]) < .8 ? [0,1,0] : [1,0,0];
    bend = sub(other, mul(axis, dot(axis, other)));
  }
  const along = (d*d + a*a - b*b) / (2*d);
  const h = Math.sqrt(Math.max(0, a*a - along*along));
  return [add(add(base, mul(axis, along)), mul(bend, h / length(bend))), add(base, mul(axis, d))];
}

export const zero = () => [0,0,0];
export const segment = (from,to,t) => ease((t-from)/(to-from));
