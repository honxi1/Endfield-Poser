import {MathUtils, Matrix4, Quaternion, Vector3} from 'three';

const DEG2RAD = Math.PI / 180;
const defaultEncoderLimits = {
  enabled: true,
  twist: {
    UpperArm: [-85, 95],
    LowerArm: [-85, 85],
    Hand: [-45, 45],
    UpperLeg: [-45, 50],
    LowerLeg: [-25, 25],
    Foot: [-30, 30],
  },
  clavicle: {elevateMaxDeg: 22},
};

export function swingTwist(q, axis) {
  const nq = q.clone().normalize();
  const dot = nq.x * axis.x + nq.y * axis.y + nq.z * axis.z;
  const twist = new Quaternion(dot * axis.x, dot * axis.y, dot * axis.z, nq.w);
  if (twist.lengthSq() < 1e-12) twist.set(0, 0, 0, 1);
  else twist.normalize();
  if (twist.w < 0) twist.set(-twist.x, -twist.y, -twist.z, -twist.w);
  const swing = nq.clone().multiply(twist.clone().invert()).normalize();
  const sinHalf = twist.x * axis.x + twist.y * axis.y + twist.z * axis.z;
  return {swing, twist, angle: 2 * Math.atan2(sinHalf, twist.w)};
}

export function clampTwist(q, axis, minRad, maxRad) {
  const {swing, angle} = swingTwist(q, axis);
  if (angle >= minRad && angle <= maxRad) return q.clone().normalize();
  const clamped = MathUtils.clamp(angle, minRad, maxRad);
  return swing.multiply(new Quaternion().setFromAxisAngle(axis, clamped)).normalize();
}

const sides = ['left', 'right'];
const hierarchy = {
  hips: null, spine: 'hips', chest: 'spine', neck: 'chest', head: 'neck',
};
for (const side of sides) {
  for (const [root, chain] of [
    ['chest', ['Shoulder', 'UpperArm', 'LowerArm', 'Hand']],
    ['hips', ['UpperLeg', 'LowerLeg', 'Foot', 'Toes']],
  ]) {
    let parent = root;
    for (const joint of chain) {
      hierarchy[side + joint] = parent;
      parent = side + joint;
    }
  }
}
export const bones = Object.freeze(Object.keys(hierarchy));
export const parents = Object.freeze(bones.map(name => bones.indexOf(hierarchy[name])));
const arms = sides.map(side => ({
  side,
  shoulder: bones.indexOf(side+'Shoulder'), upper: bones.indexOf(side+'UpperArm'),
}));
const vowels = ['aa', 'ih', 'ou', 'oh'];

// Each pair of adjacent poses must contain both endpoints for interpolation.
// Use the generic VRM preset gains, independent of model morphs and rendering.
const weight = value => Number.isFinite(value) ? MathUtils.clamp(value, 0, 1) : 0;
function encodeExpressions({gaze, expression}) {
  const expr = {
    blink: weight(gaze?.blink ?? expression?.blink),
    surprised: .65 * Math.max(weight(gaze?.wide), weight(expression?.surprise)),
    sad: .54 * weight(expression?.pain),
  };
  for (const key of vowels) expr[key] = weight(expression?.[key]);
  return expr;
}

const up = new Vector3(0, 1, 0);
const down = new Vector3(0, -1, 0);
const left = new Vector3(1, 0, 0);
const forward = new Vector3(0, 0, 1);
const yaw = angle => new Quaternion().setFromAxisAngle(up, angle);
const pitch = angle => new Quaternion().setFromAxisAngle(left, angle);
const roll = angle => new Quaternion().setFromAxisAngle(forward, angle);
const delta = (a, b) => new Vector3(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// Slope is the desired vertical drop divided by horizontal shoulder span.
// Zero leaves the horizontal T-pose clavicles uncorrected.
export function shoulderBasis(slope) {
  if (!Number.isFinite(slope)) throw new TypeError('invalid shoulderSlope');
  const angle = Math.atan(slope);
  return {left:roll(-angle), right:roll(angle)};
}

function torso(vertical, lateral, fallback) {
  const y = vertical.normalize();
  const z = lateral.cross(y);
  if (z.lengthSq() < 1e-10) return fallback;
  z.normalize();
  const x = new Vector3().crossVectors(y, z);
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, z));
}

// The joint positions determine swing, but not axial twist. Transport the last
// twist through a reach antiparallel to the reference, then ease back to neutral.
function swing(axis, target, previous, reference) {
  if (target.lengthSq() < 1e-10) return previous ?? new Quaternion();
  target.normalize();
  const origin = reference ? axis.clone().applyQuaternion(reference) : axis;
  const shortest = new Quaternion().setFromUnitVectors(origin, target);
  if (reference) shortest.multiply(reference);
  if (!previous) return shortest;
  const before = axis.clone().applyQuaternion(previous);
  const carried = new Quaternion().setFromUnitVectors(before, target).multiply(previous);
  if (origin.dot(target) < -.97) return carried;
  return carried.rotateTowards(shortest, .14);
}

// Reserve height inside the workspace. Scaling all three axes together makes
// a crouch or fall float above the ground after a long walk.
function visualOffset(hips, anchor, radius) {
  const offset = delta(hips, anchor);
  const distanceSq = offset.lengthSq();
  if (!Number.isFinite(distanceSq)) throw new RangeError('Invalid root offset');
  if (distanceSq <= radius * radius) return offset.toArray();
  const y = MathUtils.clamp(offset.y, -radius, radius);
  const reachSq = radius * radius - y * y;
  offset.setY(0).clampLength(0, Math.sqrt(reachSq));
  // Leave room for rounding at the sphere boundary without changing Y.
  if (Math.hypot(offset.x, y, offset.z) > radius) {
    offset.setLength(Math.sqrt(Math.max(0, reachSq - 8 * Number.EPSILON * radius * radius)));
  }
  return offset.setY(y).toArray();
}

// Normalized humanoid T pose, anatomical left +X, forward +Z.
// Output rotations are local XYZW quaternions in parent-first order.
export function encodePose(pose, bindingHips, previous, shoulders, radius, limits = defaultEncoderLimits) {
  const suspended = weight(pose.ragdoll);
  const world = {};
  const rot = [];
  const heading = yaw(pose.yaw);
  const pelvis = (pose.gaitYaw ? yaw(pose.yaw+pose.gaitYaw) : heading.clone()).multiply(pitch(pose.pelvisPitch ?? 0));
  if (pose.gaitRoll) pelvis.multiply(roll(pose.gaitRoll));
  const chest = torso(delta(pose.neck, pose.chest),
    delta(pose.leftShoulder, pose.rightShoulder), pelvis);
  const spine = torso(delta(pose.chest, pose.spine),
    delta(pose.leftHip, pose.rightHip), pelvis);
  const head = yaw(pose.headYaw).multiply(pitch(pose.headPitch)).multiply(roll(-.45 * (pose.roll ?? 0)));
  if (suspended) {
    // Horizontal yaw becomes ambiguous during a roll or inversion. Recover
    // the anatomical axes from the solved crossbars and the neck instead.
    pelvis.slerp(torso(delta(pose.spine,pose.hips),delta(pose.leftHip,pose.rightHip),pelvis),suspended);
    const facing = swing(up,delta(pose.head,pose.neck),null,chest).multiply(yaw(pose.neckYaw ?? 0));
    head.slerp(facing,suspended);
  }
  const body = {hips: pelvis, spine, chest, neck: chest.clone().slerp(head, .35), head};
  const directions = {};
  const wristWeights = {};
  for (const side of sides) {
    const outward = new Vector3(side === 'left' ? 1 : -1, 0, 0);
    const segment = (from, to) => delta(pose[side + to], pose[side + from]);
    directions[side + 'UpperArm'] = [outward, segment('Shoulder', 'Elbow')];
    // A folded elbow can put the forearm almost opposite its parent. Use a
    // heading-relative reference so a grant mid-wave gives the same twist.
    // Tilt that reference forward as the hand rises to avoid an overhead pole.
    const forearm = segment('Elbow', 'Hand').normalize();
    const lift = MathUtils.smoothstep(forearm.y, 0, .8);
    const vertical = roll(-outward.x * Math.PI / 2);
    const reference = heading.clone().multiply(pitch(-lift * Math.PI / 3)).multiply(vertical);
    if (suspended) reference.slerp(chest.clone().multiply(vertical),suspended);
    directions[side + 'LowerArm'] = [outward, forearm, reference];
    // The T-pose palm faces down and its fingers point along the outward axis.
    const hand = side + 'Hand';
    wristWeights[hand] = pose[side + 'Brace'] ?? pose.brace ?? 0;
    if (pose.cheekArm?.hand === hand) {
      const {reach, back, fingers} = pose.cheekArm;
      // Let the forearm rise before turning the palm. Near the hanging
      // pose the target is almost antiparallel and the shortest arc can flip.
      wristWeights[hand] = MathUtils.smoothstep(reach, .25, 1);
      if (wristWeights[hand]) body[hand] = torso(new Vector3(...back), new Vector3(...fingers), heading);
    } else if (wristWeights[hand]) {
      // LiftRise has separate brace weights but no authored wrist headings.
      // Use the forward two-palm stance from the regular floor recovery.
      const palmYaw = pose[side+'PalmYaw'] ?? (pose.yaw + outward.x*.30);
      body[hand] = yaw(palmYaw - outward.x*Math.PI/2);
    }
    directions[side + 'UpperLeg'] = [down, segment('Hip', 'Knee')];
    directions[side + 'LowerLeg'] = [down, segment('Knee', 'Ankle')];

    // A planted shoe already slopes downward from its ankle to the toe.
    const toe = segment('Ankle', 'Toe');
    const span = Math.hypot(toe.x, toe.z);
    const facing = span > 1e-6 ? Math.atan2(toe.x, toe.z) : pose.yaw;
    body[side + 'Foot'] = yaw(facing).multiply(pitch(Math.atan2(-toe.y, span) - Math.atan2(.045, .15)));
    if (suspended) {
      // A dangling shoe can turn sole-up. Carry its twist through the
      // vertical and keep the ankle-to-toe vector aligned with the solver.
      const before = previous && new Quaternion().fromArray(previous.rot[0]);
      if (before) for (const joint of ['UpperLeg','LowerLeg','Foot'])
        before.multiply(new Quaternion().fromArray(previous.rot[bones.indexOf(side+joint)]));
      const shoe = swing(new Vector3(0,-.045,.15).normalize(),toe,before,pelvis);
      body[side+'Foot'].slerp(shoe,suspended);
    }
  }
  for (const name of bones) {
    const parent = world[hierarchy[name]] ?? new Quaternion();
    const inverse = parent.clone().invert();
    let q;
    if (directions[name]) {
      const [axis, direction, reference] = directions[name];
      const prior = previous && new Quaternion().fromArray(previous.rot[rot.length]);
      // The swing solver works in chest space. Undo the previous frame's
      // counter-rotation before transporting twist, including across a reach.
      if (prior && name.endsWith('UpperArm')) {
        prior.premultiply(new Quaternion().fromArray(previous.rot[bones.indexOf(hierarchy[name])])).normalize();
      }
      direction.applyQuaternion(inverse);
      q = swing(axis, direction, prior, reference && inverse.multiply(reference));
    } else {
      q = body[name] ? inverse.multiply(body[name]) : new Quaternion();
      // Blend from forearm alignment to the planted wrist, then release.
      if (wristWeights[name]) q = new Quaternion().slerp(q, wristWeights[name]);
    }
    q.normalize();
    if (limits?.enabled && limits.twist) {
      const sideSign = name.startsWith('left') ? 1 : name.startsWith('right') ? -1 : 0;
      const kind = sideSign ? name.slice(sideSign > 0 ? 4 : 5) : '';
      const range = limits.twist[kind];
      if (range) {
        const twistAxis = kind === 'Foot' ? forward
          : (kind === 'UpperLeg' || kind === 'LowerLeg') ? down
            : new Vector3(sideSign, 0, 0);
        q = clampTwist(q, twistAxis, range[0] * DEG2RAD, range[1] * DEG2RAD);
      }
    }
    world[name] = parent.clone().multiply(q);
    rot.push(q.toArray());
  }
  relaxShoulders(pose, up.clone().applyQuaternion(chest), rot, shoulders, limits);
  const pos = visualOffset(pose.hips, bindingHips, radius);
  if (!pos.every(Number.isFinite) || !rot.every(q => q.every(Number.isFinite))) {
    throw new RangeError('Invalid body pose');
  }
  return {rot, root: {pos, rot: [0, 0, 0, 1]}, expr: encodeExpressions(pose)};
}

// Redistribute rotation between the clavicle and upper arm without changing
// the solved world orientations of the elbow, forearm or hand.
function relaxShoulders(pose, chestUp, rot, shoulders, limits) {
  const maxElev = limits?.enabled ? (limits.clavicle?.elevateMaxDeg ?? 0) * DEG2RAD : 0;
  for (const {side, shoulder, upper} of arms) {
    const hasSlope = !!shoulders?.[side];
    if (!hasSlope && maxElev <= 0) continue;
    const sign = side === 'left' ? 1 : -1;
    const socket = pose[side+'Shoulder'], elbow = pose[side+'Elbow'], hand = pose[side+'Hand'];
    const arm = delta(socket, elbow);
    const armDir = arm.clone().normalize();
    const reach = arm.length() + delta(elbow, hand).length();
    // Full at 30 degrees from down, zero at horizontal. A bent arm can
    // raise the hand before the elbow, so also fade with wrist height.
    const lowered = hasSlope ? MathUtils.smoothstep(armDir.dot(chestUp), 0, Math.cos(Math.PI/6)) : 0;
    const hanging = hasSlope ? MathUtils.smoothstep(delta(socket, hand).dot(chestUp) / Math.max(reach, 1e-6), 0, .65) : 0;
    const load = Math.max(weight(pose[side+'Support'] ?? pose.support), weight(pose[side+'Brace'] ?? pose.brace));
    const lowerAmount = lowered * hanging * (1 - load);
    const elevAmount = maxElev > 0 ? MathUtils.smoothstep(-armDir.dot(chestUp), .08, .92) : 0;
    if (!lowerAmount && !elevAmount) continue;
    const correction = new Quaternion();
    if (lowerAmount > 0) correction.slerp(shoulders[side], lowerAmount);
    if (elevAmount > 0) correction.multiply(roll(sign * maxElev * elevAmount));
    rot[shoulder] = correction.toArray();
    rot[upper] = correction.clone().invert().multiply(new Quaternion().fromArray(rot[upper])).normalize().toArray();
  }
}
