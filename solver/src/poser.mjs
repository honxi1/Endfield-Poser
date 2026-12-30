import {MathUtils, Matrix4, Quaternion, Vector3} from 'three';

const endpoint = 'ws://127.0.0.1:18923/ws/interaction';
const rate = 60;
const slot = t => Math.floor(t * rate + 1e-6); // Keep exact 1/60 steps despite floating point drift.
const sides = ['left', 'right'];
const parents = {
  hips: null, spine: 'hips', chest: 'spine', neck: 'chest', head: 'neck',
};
for (const side of sides) {
  for (const [root, chain] of [
    ['chest', ['Shoulder', 'UpperArm', 'LowerArm', 'Hand']],
    ['hips', ['UpperLeg', 'LowerLeg', 'Foot', 'Toes']],
  ]) {
    let parent = root;
    for (const joint of chain) {
      parents[side + joint] = parent;
      parent = side + joint;
    }
  }
}
const bones = Object.keys(parents);
const arms = sides.map(side => ({
  side,
  shoulder: bones.indexOf(side+'Shoulder'), upper: bones.indexOf(side+'UpperArm'),
}));
const vowels = ['aa', 'ih', 'ou', 'oh'];

export function poserHello(pair) {
  return {
    v: 1, type: 'hello', source: 'npc-runtime', version: '1', pair, rate,
    expressions: ['blink', 'surprised', 'sad', ...vowels], capabilities: ['grab'],
    skeleton: {
      id: 'vrm-humanoid-21', rest: 'normalized',
      bones: [...bones], parents: bones.map(name => bones.indexOf(parents[name])),
    },
  };
}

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

// Standard MMD drops 0.1 units over 0.8 from shoulder to arm. Measure each
// target's own bind vector once, preserving its forward sweep and bone length.
export function shoulderCorrection(offset) {
  const horizontal = Math.hypot(offset.x, offset.z);
  if (horizontal < 1e-6) return new Quaternion();
  const axis = new Vector3().crossVectors(offset, down).normalize();
  const angle = Math.atan2(.1, .8) + Math.atan2(offset.y, horizontal);
  return new Quaternion().setFromAxisAngle(axis, angle);
}

// Poser receives a normalized horizontal T rig. A VRM supplies its own pair.
const poserShoulders = {left: shoulderCorrection(left), right: shoulderCorrection(left.clone().negate())};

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

export const visualRadius = 1.5;

// Reserve height inside the v1 sphere. Scaling all three axes together makes
// a crouch or fall float above the ground after a long walk.
function visualOffset(hips, anchor) {
  const offset = delta(hips, anchor);
  const radius = visualRadius;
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

// Normalized VRM T pose, anatomical left +X, forward +Z. All rotations on the
// wire are local. The receiving adapter owns the conversion into game space.
export function encodePose(pose, bindingHips, seq, t, previous = null, shoulders = poserShoulders) {
  return encodeFrame(pose,bindingHips,seq,t,previous,shoulders,0);
}

// The local solver has a suspended-body frame. Keep the public WebSocket
// and the preview's separately blended VRM rig on their existing encoder.
export function encodeLocalPose(pose, bindingHips, seq, t, previous = null) {
  return encodeFrame(pose,bindingHips,seq,t,previous,poserShoulders,weight(pose.ragdoll));
}

function encodeFrame(pose, bindingHips, seq, t, previous, shoulders, suspended) {
  const world = {};
  const rot = [];
  const heading = yaw(pose.yaw);
  const pelvis = heading.clone().multiply(pitch(pose.pelvisPitch ?? 0));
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
    if (wristWeights[hand]) {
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
    const parent = world[parents[name]] ?? new Quaternion();
    const inverse = parent.clone().invert();
    let q;
    if (directions[name]) {
      const [axis, direction, reference] = directions[name];
      const prior = previous && new Quaternion().fromArray(previous.rot[rot.length]);
      // The swing solver works in chest space. Undo the previous frame's
      // counter-rotation before transporting twist, including across a reach.
      if (prior && name.endsWith('UpperArm')) {
        prior.premultiply(new Quaternion().fromArray(previous.rot[bones.indexOf(parents[name])])).normalize();
      }
      direction.applyQuaternion(inverse);
      q = swing(axis, direction, prior, reference && inverse.multiply(reference));
    } else {
      q = body[name] ? inverse.multiply(body[name]) : new Quaternion();
      // Blend from forearm alignment to the planted wrist, then release.
      if (wristWeights[name]) q = new Quaternion().slerp(q, wristWeights[name]);
    }
    q.normalize();
    world[name] = parent.clone().multiply(q);
    rot.push(q.toArray());
  }
  relaxShoulders(pose, up.clone().applyQuaternion(chest), rot, shoulders);
  const pos = visualOffset(pose.hips, bindingHips);
  if (!pos.every(Number.isFinite) || !rot.every(q => q.every(Number.isFinite))) {
    throw new RangeError('Invalid body pose');
  }
  return {v: 1, type: 'pose', seq, t, rot, root: {pos, rot: [0, 0, 0, 1]}, expr: encodeExpressions(pose)};
}

// Redistribute rotation between the clavicle and upper arm without changing
// the solved world orientations of the elbow, forearm or hand.
function relaxShoulders(pose, chestUp, rot, shoulders) {
  for (const {side, shoulder, upper} of arms) {
    if (!shoulders[side]) continue;
    const socket = pose[side+'Shoulder'], elbow = pose[side+'Elbow'], hand = pose[side+'Hand'];
    const arm = delta(socket, elbow);
    const reach = arm.length() + delta(elbow, hand).length();
    // Full at 30 degrees from down, zero at horizontal. A bent arm can
    // raise the hand before the elbow, so also fade with wrist height.
    const lowered = MathUtils.smoothstep(arm.normalize().dot(chestUp), 0, Math.cos(Math.PI/6));
    const hanging = MathUtils.smoothstep(delta(socket, hand).dot(chestUp) / Math.max(reach, 1e-6), 0, .65);
    const load = Math.max(weight(pose[side+'Support'] ?? pose.support), weight(pose[side+'Brace'] ?? pose.brace));
    const amount = lowered * hanging * (1 - load);
    if (!amount) continue;
    const correction = new Quaternion().slerp(shoulders[side], amount);
    rot[shoulder] = correction.toArray();
    rot[upper] = correction.invert().multiply(new Quaternion().fromArray(rot[upper])).normalize().toArray();
  }
}

// No socket is opened until the local user pairs. A grant belongs to exactly
// one socket and actor. Late events from replaced sockets cannot authorize it.
export function createPoserLink(onState = () => {}, openSocket = url => new WebSocket(url), game = {}) {
  let socket, state = 'idle', anchor, lastFrame;
  let negotiated = false, gameClock = false, lastTick = null;
  function transition(next, detail = '', useTicks = false) {
    if (gameClock) game.reset?.();
    gameClock = useTicks;
    lastTick = null;
    state = next;
    anchor = lastFrame = null;
    onState(next, detail);
  }
  function finish(next, detail) {
    const old = socket;
    socket = null;
    negotiated = false;
    old?.close();
    transition(next, detail);
  }
  function connect(pair) {
    if (typeof pair !== 'string' || !/^\d{6}$/.test(pair)) {
      finish('error', 'invalid_pair');
      return;
    }
    if (socket) finish('closed');
    transition('connecting');
    try {
      socket = openSocket(endpoint);
    } catch {
      finish('error', '连接失败');
      return;
    }
    const peer = socket;
    function on(type, callback) {
      peer.addEventListener(type, event => {
        if (peer === socket) callback(event);
      });
    }
    on('open', () => peer.send(JSON.stringify(poserHello(pair))));
    on('error', () => finish('error', '无法连接本机 Poser'));
    on('close', () => finish('closed'));
    on('message', ({data}) => {
      let msg;
      try { msg = JSON.parse(data); }
      catch { return finish('error', 'invalid_message'); }
      if (msg?.v !== 1) return finish('error', 'unsupported_version');
      switch (msg.type) {
        case 'error':
          return finish('error', msg.code);
        case 'welcome':
          if (state !== 'connecting') return finish('error', 'invalid_message');
          negotiated = Array.isArray(msg.capabilities) && msg.capabilities.includes('grab');
          return transition('pending');
        case 'bind':
          if (state === 'pending' && typeof msg.actor?.key === 'string' && msg.actor.key) {
            return transition('bound', msg.actor.key);
          }
          return finish('error', 'invalid_message');
        case 'control':
          if (msg.state === 'granted' && state === 'bound') {
            return transition('granted', '', negotiated && msg.grab === true && typeof game.tick === 'function');
          }
          if (msg.state === 'revoked' && state !== 'connecting') return transition('pending', msg.reason);
          return finish('error', 'invalid_message');
        case 'unbind':
          // A revoke already stopped the stream. Keep its reason visible
          // through the following unbind until the next bind or disconnect.
          if (state === 'pending') return;
          if (state !== 'connecting') return transition('pending');
          return finish('error', 'invalid_message');
        case 'grab':
          if (gameClock) game.grab?.(msg);
          return;
        case 'tick': {
          if (!gameClock || !Number.isFinite(msg.t) || msg.t < 0 || (lastTick !== null && msg.t <= lastTick)) return;
          // Poser supplies absolute monotonic seconds. Rebase on every grant,
          // skip stale ticks and never integrate a whole suspension at once.
          const dt = lastTick === null ? 0 : Math.min(.1, msg.t - lastTick);
          lastTick = msg.t;
          const pose = game.tick(dt);
          if (pose && gameClock) transmit(pose, msg.t);
          return;
        }
      }
    });
  }
  function transmit(pose, timeSeconds) {
    if (state !== 'granted' || socket.readyState !== 1 || socket.bufferedAmount > 8192 ||
        !Number.isFinite(timeSeconds) || timeSeconds < 0) return false;
    // Only the local render clock needs decimation. A second 60 Hz slot
    // filter would drop adjacent game ticks on opposite sides of a jitter.
    if (!gameClock && lastFrame && slot(timeSeconds) <= slot(lastFrame.t)) return false;
    let frame;
    try {
      frame = encodePose(pose, anchor ?? pose.hips, lastFrame ? lastFrame.seq + 1 : 0, timeSeconds, lastFrame);
      socket.send(JSON.stringify(frame));
    } catch (error) {
      // A bad sample or lost socket must not halt the local simulation.
      finish('error', error instanceof RangeError ? 'invalid_pose' : '发送失败');
      return false;
    }
    anchor ??= [...pose.hips];
    lastFrame = frame;
    return true;
  }
  return {connect, disconnect: () => finish('closed'),
    get gameClock() { return gameClock; },
    send: (pose, t) => !gameClock && transmit(pose, t)};
}
