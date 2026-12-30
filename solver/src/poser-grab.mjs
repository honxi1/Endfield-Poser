import {Quaternion, Vector3} from 'three';

const parts = new Set(['leftHand','rightHand','hips','leftShoulder','rightShoulder']);
const localParts = new Set(['head','leftElbow','rightElbow','leftKnee','rightKnee','leftAnkle','rightAnkle']);
const vector = (v,n) => Array.isArray(v) && v.length === n && v.every(Number.isFinite);
const positive = n => Number.isSafeInteger(n) && n > 0;

export function validGrab(m,local=false) {
  return m?.v === 1 && m.type === 'grab' && positive(m.id) && positive(m.seq) &&
    Number.isFinite(m.t) && m.t >= 0 && (parts.has(m.bone) || (local===true && localParts.has(m.bone))) &&
    ['start','move','end'].includes(m.phase) && typeof m.cancelled === 'boolean' &&
    (!local || m.lift===undefined || typeof m.lift==='boolean') &&
    (!m.cancelled || m.phase === 'end') && vector(m.point,3) && vector(m.target,3) &&
    vector(m.source_to_world,4) && Math.abs(Math.hypot(...m.source_to_world)-1) < .01;
}

// One ordered grab stream per control grant. Identity matters: a fall can
// release this particular grip before its end message arrives.
export class PoserGrab {
  constructor({local=false}={}) {
    this.local = local;
    this.reset();
  }

  get active() {
    return !!this.current && this.current.body.grip === this.current.grip;
  }

  reset() {
    if (this.active) this.current.body.release(false);
    this.current = null;
    this.seq = this.id = this.time = 0;
  }

  handle(body, m, releaseLocal = () => body.release(false)) {
    if (!validGrab(m,this.local) || m.seq <= this.seq || m.t < this.time) return false;
    if (m.phase === 'start') {
      if (this.active || m.id <= this.id || body.recovery || !vector(body.pose[m.bone],3)) return false;
      const origin = new Vector3().fromArray(body.pose[m.bone]);
      releaseLocal();
      if (!body.grab(m.bone)) return false;
      this.current = {body, grip:body.grip, bone:m.bone, origin,
        start:new Vector3().fromArray(m.target),
        inverse:new Quaternion().fromArray(m.source_to_world).normalize().invert()};
      this.id = m.id;
    } else {
      const g = this.current;
      if (!this.active || body !== g.body || m.id !== this.id || m.bone !== g.bone) return false;
      if (!m.cancelled) {
        // Only the local overlay knows the mouse dwell, pixel travel and
        // wheel state. Other inputs can also hold still for a long time.
        // Rebase exactly once on the live joint, preserving the grant axes.
        if (this.local && m.phase==='move' && m.lift===true && !g.grip.rigid && body.beginLift(g.bone)) {
          g.grip = body.grip;
          g.origin.fromArray(body.pose[g.bone]);
          g.start.fromArray(m.target);
        }
        // Rotate the world displacement back into the actor's axes, then
        // undo the Z reflection. Never accumulate per-frame displacement.
        const d = new Vector3().fromArray(m.target).sub(g.start).applyQuaternion(g.inverse);
        d.z = -d.z;
        const target = d.add(g.origin).toArray();
        if (!target.every(Number.isFinite) || !body.move(target)) return false;
      }
      if (m.phase === 'end') {
        body.release(!m.cancelled);
        this.current = null;
      }
    }
    this.seq = m.seq;
    this.time = m.t;
    return true;
  }
}
