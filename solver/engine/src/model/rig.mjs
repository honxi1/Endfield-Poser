// World metres in the solver's space. A rig belongs to one body for its
// entire lifetime, including transitions into suspension and recovery.
function segments(upper,fore,thigh,shin) {
  return Object.freeze({upper,fore,thigh,shin,arm:upper+fore,leg:thigh+shin});
}

const standard = segments(.28,.26,.43,.44);
export const standardRig = Object.freeze({left:standard,right:standard});

// Preserve the joint's limiting angle when the two links change length.
export function minSpan(a,b,baseA,baseB,span) {
  if (a===baseA && b===baseB) return span;
  return Math.sqrt((a-b)**2 + a*b*(span**2-(baseA-baseB)**2)/(baseA*baseB));
}

// The renderer already applies a single uniform scale to the whole avatar.
// Keep left and right measurements separate. Reject degenerate bind poses
// before they can enter the IK or the inverse-mass constraints.
export function measuredRig(measures) {
  const rig = {};
  for (const side of ['left','right']) {
    const {upper,fore,thigh,shin} = measures?.[side] ?? {};
    if (![upper,fore,thigh,shin].every(x=>Number.isFinite(x) && x>.001)) return standardRig;
    const limb = segments(upper,fore,thigh,shin);
    if (Math.abs(limb.leg-standard.leg)>.05 || limb.arm<.25 || limb.arm>.9 ||
        Math.min(upper,fore)<limb.arm*.2 || Math.min(thigh,shin)<limb.leg*.2) return standardRig;
    rig[side] = limb;
  }
  // Optional symmetric shoulder sockets in the same scaled bind pose.
  // Leave older rigs and degenerate measurements on the standard torso.
  const {shoulderWidth,shoulderHeight}=measures;
  if (Number.isFinite(shoulderWidth) && shoulderWidth>=.20 && shoulderWidth<=.50 &&
      Number.isFinite(shoulderHeight) && shoulderHeight>=.32 && shoulderHeight<=.54) {
    rig.shoulderWidth=shoulderWidth;
    rig.shoulderHeight=shoulderHeight;
  }
  return Object.freeze(rig);
}
