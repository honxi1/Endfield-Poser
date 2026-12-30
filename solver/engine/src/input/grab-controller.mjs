import {Quaternion, Vector3} from 'three';
import {interactionPoints, liftPoints, validTarget} from '../model/interaction-points.mjs';
const vector = (v,n) => Array.isArray(v) && v.length === n && Array.from(v).every(Number.isFinite);
const positive = n => Number.isSafeInteger(n) && n > 0;
const flag = x => x === undefined || typeof x === 'boolean';
const seconds = x => Number.isFinite(x) && x >= 0;

// A quarter second is exact in binary. Allow for rounding at a clock
// boundary, but a full representable step over the gap must reset dwell.
const dwellGap = (now, last) => (now - .25) - last >= .5 * Number.EPSILON * now;

function dwellDue(now, start) {
  const elapsed = now - start;
  if (elapsed >= .6 - 1e-9) return true;
  // Absolute timestamps can be coarser than a nanosecond. Only near
  // the deadline, allow one unit of the clock's floating-point spacing.
  if (elapsed <= 0 || .6 - elapsed > Number.EPSILON * now) return false;
  const scale = 2 ** Math.floor(Math.log2(now));
  return .6 - elapsed <= Number.EPSILON * (scale > now ? scale/2 : scale);
}

export function validGrab(m) {
  if (!m || !flag(m.mouse) || !flag(m.touchOnly) || !flag(m.depth) ||
      (m.zone !== undefined && typeof m.zone !== 'string')) return false;
  const clear = m.anchor === 'unpinAll' && m.phase === 'end' && !m.cancelled;
  if (m.anchor != null && !clear && !(liftPoints.includes(m.bone) &&
      (m.anchor === 'pin' || (m.anchor === 'unpin' && m.phase === 'end')))) return false;
  return (positive(m.id) || (clear && m.id === 0)) && positive(m.seq) && seconds(m.t) && interactionPoints.includes(m.bone) &&
    ['start','move','end'].includes(m.phase) && flag(m.cancelled) && flag(m.lift) && flag(m.stale) &&
    (!m.cancelled || m.phase === 'end') && (!m.stale || m.phase === 'move') &&
    (m.pressSeconds === undefined || (m.phase === 'end' && seconds(m.pressSeconds))) &&
    (m.tap === undefined || (m.phase === 'end' && typeof m.tap === 'boolean')) &&
    validTarget(m.target) && (m.point === undefined || validTarget(m.point)) &&
    (m.source_to_world === undefined ||
      (vector(m.source_to_world,4) && Math.abs(Math.hypot(...m.source_to_world)-1) < .01));
}

// Each grip is bound to its original joint and axes. A fall can invalidate
// the body's grip before the corresponding end event arrives.
export class GrabController {
  constructor(reflectZ) {
    this.reflectZ = reflectZ;
    this.seq = this.id = this.time = 0;
    this.current = null;
  }

  get active() {
    return !!this.current && this.current.body.grip === this.current.grip;
  }

  cancel() {
    if (this.active) this.current.body.release(false);
    this.current = null;
  }

  expire(t) {
    // Millisecond timestamps converted to seconds can straddle the boundary
    // by one ULP. Keep exactly 1000 ms inclusive, like the input tracker.
    if (this.current && (!this.active || t - this.current.lastFresh > 1 + 1e-9)) this.cancel();
  }

  handle(body, m, tickTime) {
    if (m.seq <= this.seq || m.t < this.time) return false;
    if (m.phase === 'start') {
      if (this.active || m.id <= this.id || body.recovery || !validTarget(body.pose[m.bone])) return false;
      if (!body.grab(m.bone)) return false;
      const inverse = new Quaternion();
      if (m.source_to_world) inverse.fromArray(m.source_to_world).normalize().invert();
      this.current = {body, grip:body.grip, bone:m.bone, inverse, started:m.t,
        origin:new Vector3().fromArray(body.pose[m.bone]), start:new Vector3().fromArray(m.target),
        dwellStart:m.t, auto:m.lift === undefined && liftPoints.includes(m.bone), lastFresh:tickTime};
      this.id = m.id;
    } else {
      const g = this.current;
      if (!this.active || m.id !== this.id || m.bone !== g.bone) return false;
      // If the input device reports its own lock decision, it owns the dwell
      // clock for the rest of this press, including an explicit false.
      if (m.lift !== undefined) g.auto = false;
      if (m.stale) {
        g.dwellStart = null;
      } else if (!m.cancelled) {
        const point = new Vector3().fromArray(m.target);
        if (m.phase === 'move' && !g.grip.rigid && liftPoints.includes(g.bone)) {
          // A translated 45 mm displacement can round just above the limit.
          if (g.auto && point.distanceTo(g.start) > .045 + Number.EPSILON * Math.max(1, g.start.length()))
            g.auto = false;
          if (g.dwellStart === null || dwellGap(m.t, this.time) || dwellGap(tickTime, g.lastFresh))
            g.dwellStart = m.t;
          if ((m.lift || (g.auto && dwellDue(m.t, g.dwellStart))) && body.beginLift(g.bone)) {
            // Rebase once at the live joint, without adding the initial drag.
            g.grip = body.grip;
            g.origin.fromArray(body.pose[g.bone]);
            g.start.copy(point);
          }
        }
        // Absolute displacement avoids accumulating drift over a long drag.
        const d = point.sub(g.start).applyQuaternion(g.inverse);
        if (this.reflectZ) d.z = -d.z;
        if (!body.move(d.add(g.origin).toArray())) return false;
        g.lastFresh = tickTime;
      }
      if (m.phase === 'end') {
        body.release(!m.cancelled,m.pressSeconds ?? m.t-g.started,m.tap !== false);
        this.current = null;
      }
    }
    this.seq = m.seq;
    this.time = m.t;
    return true;
  }
}

// Poser v1 embeds anchor transitions in the grab stream. Keep them outside
// the base controller: game adapters already own their own stroke arbitration.
export class WireGrabController extends GrabController {
  cancel() {
    this.fixed = null;
    super.cancel();
  }

  expire(t) {
    if (this.fixed && t - this.fixed.lastFresh > 1 + 1e-9) this.cancel();
    super.expire(t);
  }

  handle(body, m, tickTime) {
    if (m.seq <= this.seq || m.t < this.time) return false;
    // Mouse and tracked producers can reuse an id. Sequence is shared,
    // but only the producer that started a press can move or end it.
    const start = m.phase === 'start', mouse = !!m.mouse;
    if (m.anchor !== 'unpinAll' && !start && mouse !== !!this.mouse) return false;
    const previous = this.id;
    if (start && mouse !== !!this.mouse) {
      // Pin and touch-only starts cancel in applyEvent after validation.
      // Body.grab rejects a lift or a drag outliving its last pin.
      // Cancelling first would drop the current press without a successor.
      if (m.anchor !== 'pin' && !m.touchOnly) {
        if (body.lift || body.anchors?.count === 0) return false;
        this.cancel();
      }
      this.id = 0;
    }
    if (!this.applyEvent(body,m,tickTime)) {
      this.id = previous;
      return false;
    }
    if (start) this.mouse = mouse;
    return true;
  }

  applyEvent(body, m, tickTime) {
    const start = m.phase === 'start', end = m.phase === 'end';
    if (m.anchor === 'unpinAll') {
      this.cancel();
      body.unpinAll();
    } else if (start && m.touchOnly) {
      // No physical grip for a presentation-only press.
      if (m.id <= this.id) return false;
      this.cancel();
      this.id = m.id;
    } else if (start && m.anchor === 'pin') {
      const pin = body.pinned.find(a => a.part === m.bone);
      if (!pin || m.id <= this.id) return false;
      this.cancel();
      this.id = m.id;
      const inverse = new Quaternion();
      if (m.source_to_world) inverse.fromArray(m.source_to_world).normalize().invert();
      this.bindPin(m, pin.target, inverse, tickTime);
    } else if (this.fixed && !start) {
      const g = this.fixed;
      if (m.id !== this.id || m.bone !== g.bone) return false;
      if (!m.cancelled && !m.stale && body.pinned.some(a => a.part === g.bone)) {
        if (m.anchor === 'unpin') body.unpin(g.bone);
        else {
          const delta = new Vector3().fromArray(m.target).sub(g.start).applyQuaternion(g.inverse);
          if (this.reflectZ) delta.z = -delta.z;
          const target = delta.add(g.origin).toArray();
          if (target.some((v,i) => Math.abs(v-g.previous[i]) > 1e-7) &&
              validTarget(target) && body.pin(g.bone,target)) g.previous = target;
        }
        g.lastFresh = tickTime;
      }
      if (end) this.fixed = null;
    } else {
      const pin = !start && !m.cancelled && !m.stale && m.anchor === 'pin';
      if (!super.handle(body,pin ? {...m,phase:'move'} : m,tickTime)) return false;
      if (start) this.fixed = null;
      if (pin) {
        const target = body.lift?.goal ?? body.grip?.target;
        const inverse = this.current.inverse;
        if (validTarget(target) && body.pin(m.bone,target)) {
          this.cancel();
          if (!end) this.bindPin(m,target,inverse,tickTime);
        } else if (end) this.cancel();
      }
      return true;
    }
    this.seq = m.seq;
    this.time = m.t;
    return true;
  }

  bindPin(m,target,inverse,lastFresh) {
    this.fixed = {bone:m.bone,inverse,lastFresh,start:new Vector3().fromArray(m.target),
      origin:new Vector3().fromArray(target),previous:[...target]};
  }
}
