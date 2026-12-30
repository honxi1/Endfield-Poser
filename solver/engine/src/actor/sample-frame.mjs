import {HZ} from '../model/time.mjs';
import {clamp, lerp, mix} from '../model/math.mjs';

// Draw between two completed poses, one physics tick behind. No extrapolation
// through a foot contact, and no modification of the recorded or transmitted pose.
export function sampleFrame(body) {
  const {previousPose:a, pose:b, remainder} = body;
  if (!a) return body;
  const f = clamp(remainder*HZ);
  const pose = {...b};
  for (const key of Object.keys(b)) {
    if (Array.isArray(b[key]) && Array.isArray(a[key])) pose[key] = mix(a[key],b[key],f);
    else if (typeof b[key] === 'number' && typeof a[key] === 'number') pose[key] = lerp(a[key],b[key],f);
  }
  pose.gaze = {...b.gaze};
  if (b.rigid && a.rigid?.part===b.rigid.part)
    pose.rigid = {...b.rigid,target:mix(a.rigid.target,b.rigid.target,f),weight:lerp(a.rigid.weight,b.rigid.weight,f)};
  if (a.rigid?.wrists && b.rigid?.wrists) {
    const from=a.rigid.wrists,to=b.rigid.wrists;
    pose.rigid={...pose.rigid,wrists:{left:lerp(from.left,to.left,f),right:lerp(from.right,to.right,f)}};
  }
  for (const key of ['x','y','blink','wide']) pose.gaze[key] = lerp(a.gaze[key],b.gaze[key],f);
  if (b.offer && a.offer?.side===b.offer.side) {
    pose.offer = {...b.offer,weight:lerp(a.offer.weight,b.offer.weight,f),smile:lerp(a.offer.smile,b.offer.smile,f)};
    if (a.grasp.side===b.grasp.side)
      pose.grasp = {...b.grasp,weight:lerp(a.grasp.weight,b.grasp.weight,f)};
  }
  // A contact belongs to one joint. A fall cancels it in the same tick as the grip.
  if (b.gaze.part && a.gaze.part === b.gaze.part) pose.gaze.touch = lerp(a.gaze.touch,b.gaze.touch,f);
  return {pose,time:body.time-(1-f)/HZ,position:body.position,velocity:body.velocity,
    steps:body.steps,state:body.state,tension:body.tension,grip:body.grip,recovery:body.recovery,stride:body.stride};
}
