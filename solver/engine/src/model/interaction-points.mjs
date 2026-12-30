// Stable AC_Part order for both incoming hit tests and outgoing point samples.
export const interactionPoints = Object.freeze([
  'leftHand','rightHand','leftShoulder','rightShoulder','hips','head',
  'leftElbow','rightElbow','leftKnee','rightKnee','leftAnkle','rightAnkle','chest',
]);
export const liftPoints = Object.freeze(interactionPoints.filter(p=>p!=='head' && p!=='chest'));

// Array.every skips holes. A missing axis is not a world-space position.
export function validTarget(p) {
  if (!Array.isArray(p) || p.length!==3) return false;
  for (let i=0; i<3; i++) if (!Number.isFinite(p[i]) || Math.abs(p[i])>=1e4) return false;
  return true;
}
