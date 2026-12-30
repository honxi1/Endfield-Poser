import {clamp} from '../model/math.mjs';
import {SuspensionExertion} from '../motion/suspension-exertion.mjs';

// Collect every physically constrained body part across all motion modes.
// Reflexes, head-patting, and overlays query this mask instead of mode flags.
export function pinnedParts(body) {
  const out = new Set();
  if (body.grip?.part) out.add(body.grip.part);
  if (body.lift?.part && !body.lift.released) out.add(body.lift.part);
  if (body.anchors) {
    for (const part of body.anchors.anchors.keys()) out.add(part);
    if (body.anchors.drag?.part) out.add(body.anchors.drag.part);
  }
  return out;
}

// Head-patting is allowed whenever the body is grounded, not recovering or
// mid-gesture/grip, and the head itself is not physically pinned.
export function canPetHead(body) {
  if (body.grip || body.lift || body.recovery || body.gesture || body.offer) return false;
  if (body.anchors && (body.anchors.airborne || body.anchors.rise)) return false;
  return !pinnedParts(body).has('head');
}

export function noticeLifeLayer(body, part) {
  body.anchors?.notice(part);
  if (body.lift && !body.lift.released) {
    body._liftLife = body._liftLife ?? new SuspensionExertion();
    body._liftLife.onNotice(part);
  }
}

export function lifeExertionSnapshot(body) {
  if (body.anchors) return body.anchors.exertionSnapshot();
  if (body.lift && !body.lift.released && body._liftLife) return body._liftLife.snapshot();
  return null;
}

// Always-on life overlay that runs after every pose producer in Body.advance().
// Covers both anchored states (standing or airborne) and active single-hand lifts.
export function applyLifeLayer(body, dt) {
  const pose = body.pose;
  if (!pose || body.recovery) return;

  const pinned = pinnedParts(body);

  // 1. Anchored states (1-point or multi-point, grounded or airborne)
  if (body.anchors && !body.anchors.rise) {
    body._liftLife = null;
    const grounded = !body.anchors.airborne;
    if (grounded && !body.anchors.released) {
      const ex = body.anchors.exertion;
      if (body.anchors.lift) ex.step(dt, false, []);
      ex.applyStandingPose(pose, body, pinned);
      return;
    }
    const pet = body.petWeight ?? 0;
    if (pet > 0.01 && !pinned.has('head') && pose.gaze) {
      pose.roll = clamp((pose.roll ?? 0) + (body.petSide ?? 0) * 0.14 * pet, -0.45, 0.45);
      pose.gaze.blink = Math.max(pose.gaze.blink, 0.68 * pet);
      pose.gaze.pet = pet;
    }
    return;
  }

  // 2. Active single-hand RigidLift (dragging before stage-2 pin)
  if (body.lift && !body.lift.released) {
    const airborne = !!(body.lift.airborne && !body.lift.balance?.flying && body.lift.doll);
    if (airborne || body._liftLife) {
      body._liftLife = body._liftLife ?? new SuspensionExertion();
      const ex = body._liftLife;
      const t = body.lift.target;
      const list = airborne ? [{part: body.lift.part, target: {x: t[0], y: t[1], z: t[2]}}] : [];
      ex.step(dt, airborne, list);
      if (airborne) {
        pose.exertion = ex.snapshot();
        if (ex.moro > 0.05 && pose.expression) {
          pose.expression.surprise = Math.max(pose.expression.surprise ?? 0, clamp(0.75 * ex.moro));
          pose.expression.oh = Math.max(pose.expression.oh ?? 0, clamp(0.55 * ex.moro));
        }
      } else if (ex.loom > 0.02 || ex.flinch > 0.02) {
        ex.applyStandingPose(pose, body, pinned);
      }
    }
    return;
  }

  body._liftLife = null;
}
