import {IdleMotion as Idle} from '../performance/idle-motion.mjs';
export {knee} from '../performance/idle-motion.mjs';

const links = ['Proximal', 'Intermediate', 'Distal'];

// Apply each multiplier once to the baseline written by the VRM adapter.
export function applyFingers(avatar, factors, changed=false) {
  for (const [finger,multiplier] of Object.entries(factors)) {
    for (const link of links) {
      const node = avatar.normalized(finger+link);
      if (node) {
        node.rotation.z *= multiplier;
        changed = true;
      }
    }
  }
  if (changed) avatar.syncBones();
}

export class IdleMotion extends Idle {
  update(frame,dt,engaged) {
    this.applied = false;
    return super.update(frame,dt,engaged);
  }
  applyFingers(avatar,changed=false,factors=this.fingers()) {
    if (this.applied) {
      if (changed) avatar.syncBones();
      return;
    }
    this.applied = true;
    applyFingers(avatar,factors,changed);
  }
}
