import {add, clamp, dot, ease, length, mix, mul, rotate, sub} from '../model/math.mjs';

const valid = p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
const contacts = ['leftHand','rightHand','leftShoulder','rightShoulder','chest','hips','back',
  'head','leftElbow','rightElbow','leftKnee','rightKnee','leftAnkle','rightAnkle'];
const threshold = .12;

function unpitch([x,y,z], angle) {
  const c = Math.cos(angle), s = Math.sin(angle);
  return [x,y*c+z*s,z*c-y*s];
}

// Undo the head's YXZ rotation, then the local eye yaw and downward pitch.
// The inner field is clear, with a softer periphery and more room below.
function inView(pose, point) {
  const local = rotate(sub(point,pose.head),-pose.headYaw);
  const [x,y,z] = unpitch(local,pose.headPitch);
  const roll = .45*(pose.roll ?? 0), c = Math.cos(roll), s = Math.sin(roll);
  const level = [x*c-y*s,x*s+y*c,z];
  const yaw = .45*clamp(pose.gaze?.x ?? 0,-1,1);
  const pitch = .30*clamp(pose.gaze?.y ?? 0,-1,1);
  const [l,h,f] = unpitch(rotate(level,-yaw),pitch);
  const horizontal = Math.atan2(l,f);
  const vertical = Math.atan2(-h,Math.hypot(l,f));
  const radius = Math.hypot(horizontal/1.93,vertical/(h < 0 ? 1.19 : 1));
  return 1-ease((radius-.38)/.62);
}

function observerScore(pose, observer) {
  if (!valid(observer) || !valid(pose?.head) || length(sub(observer,pose.head)) < 1e-4) return 0;
  const score = inView(pose,observer);
  return Number.isFinite(score) ? score : 0;
}

// Turning to locate someone after contact only requires seeing their head.
export function observerInView(pose, observer) {
  return observerScore(pose,observer) >= threshold;
}

// Approximate a reaching arm by the segment from its owner's head to the
// contact. A row of overlapping spheres follows the actual hip-to-chest axis.
function clearance(pose, observer, target) {
  const ray = sub(observer,target);
  const span = dot(ray,ray);
  if (span < 1e-8) return 0;
  let gap = Infinity;
  for (let i=0; i<=3; i++) {
    const center = mix(pose.hips,pose.chest,i/3);
    const at = clamp(dot(sub(center,target),ray)/span);
    gap = Math.min(gap,length(sub(center,add(target,mul(ray,at)))));
  }
  return ease((gap-.10)/.05);
}

// Evaluate the pre-contact pose. A lowered wrist can be outside the field
// while the approaching person is clearly visible. No pixels or history.
export function visibility(pose, observer, part) {
  const unseen = {visible:false,confidence:0};
  const source = observerScore(pose,observer);
  if (!source || !valid(pose.hips) || !valid(pose.chest) || !contacts.includes(part)) return unseen;
  let target = pose[part];
  let facing = 1;
  if (part === 'chest' || part === 'back' || part === 'hips') {
    // Joint centers sit inside the torso. Use its front or rear surface.
    const center = part === 'hips' ? pose.hips : pose.chest;
    const lean = part === 'hips' ? pose.pelvisPitch ?? 0 : pose.lean;
    const normal = rotate([0,-Math.sin(lean),Math.cos(lean)],pose.yaw);
    const outward = part === 'back' ? mul(normal,-1) : normal;
    target = add(center,mul(outward,.15));
    const side = sub(observer,center);
    facing = ease(dot(side,outward)/Math.max(1e-4,.23*length(side)));
  }
  if (!valid(target)) return unseen;
  const reach = mix(target,observer,.56/Math.max(.56,length(sub(observer,target))));
  const confidence = source*(.8+.2*inView(pose,reach))*clearance(pose,observer,target)*facing;
  return Number.isFinite(confidence) ? {visible:confidence >= threshold,confidence} : unseen;
}
