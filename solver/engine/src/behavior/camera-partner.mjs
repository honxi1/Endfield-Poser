import {delta, sub} from '../model/math.mjs';

// The trial supplies orbit angles and log zoom independently from the
// camera's automatic follow. A synthetic observer can use a world point.
function viewpoint(body) {
  const [x,y,z] = sub(body.attention.observer,body.position);
  return [Math.atan2(x,z),Math.atan2(y,Math.hypot(x,z)),Math.log(Math.max(.01,Math.hypot(x,y,z)))];
}
const movement = (a,b) => Math.hypot(delta(a[0],b[0]),a[1]-b[1],a[2]-b[2]);
const stillSeconds = 30;
const cooldown = 12;

// One person per trial. The local clock can redirect attention immediately.
// Only take() grants a single optional dialogue turn, never a tick stream.
export class CameraPartner {
  activity = 'rest';
  attendUntil = -Infinity;
  quietSince = 0;
  lastSeen = -Infinity;
  nextCheck = 0;
  nextTurn = 0;
  revision = 0;
  #enabled = true;
  #busy = false;
  get enabled() { return this.#enabled; }
  set enabled(value) {
    if (value!==this.#enabled) this.suspend();
    this.#enabled=value;
  }
  get busy() { return this.#busy; }
  set busy(value) {
    if (value!==this.#busy) this.suspend();
    this.#busy=value;
  }

  suspend() {
    // Tab switches may span zero simulation ticks.
    this.revision++;
    this.motion = this.previous = null;
    this.hiddenMove = false;
  }

  interact(t,spoken=false) {
    this.revision++;
    this.motion = null;
    this.quietSince = t;
    this.quietSpent = false;
    if (spoken) this.attendUntil = t+2;
  }

  observe(body,visible) {
    const t=body.time;
    if (!body.attention.observer) {
      if (this.previous) this.suspend();
      this.lastSeen = -Infinity;
      return;
    }
    const view=this.view ?? viewpoint(body);
    const prev=this.previous;
    this.previous=view;
    const wasVisible=this.visible;
    this.visible=visible;
    const returning=visible && this.hiddenMove && Number.isFinite(this.lastSeen) && t-this.lastSeen>.75;
    if (visible) {
      this.lastSeen=t;
      this.hiddenMove=false;
    }
    if (!prev || this.busy || body.grip || body.attention.event || body.recovery) {
      this.quietSince=t;
      this.motion=null;
      return;
    }
    const moving=movement(prev,view)>.0001;
    if (moving) {
      this.quietSince=t;
      this.quietSpent=false;
      if (!visible && body.attention.blink < .65) {
        if (!this.hiddenMove) this.revision++;
        this.hiddenMove=true;
      }
    }
    if (!moving && !returning) return;
    if (!this.motion || t-this.motion.last>.85) {
      this.motion={start:t,last:t,origin:wasVisible ? prev : null};
      this.revision++;
    }
    const m=this.motion;
    m.last=t;
    if (!visible) {
      m.origin=null; // never infer a direction across a gap in sight
      return;
    }
    m.origin ??=view;
    const zoom=view[2]-m.origin[2];
    if (returning) m.kind='return';
    else if (m.kind!=='return' && movement(m.origin,view)>.095)
      m.kind=zoom<-.075 ? 'approach' : zoom>.075 ? 'recede' : 'move';
    if (m.kind) this.attendUntil=t+(m.kind==='approach' ? 2.25 : 1.65);
  }

  take(body,available) {
    const t=body.time;
    if (t<this.nextCheck) return;
    this.nextCheck=t+.1;
    if (!this.previous || this.busy || !this.enabled || !body.attention.observer) return;
    // A single blink must not spend the only opportunity for this event.
    if (body.attention.blink>=.65 && t-this.lastSeen<.21) return;
    const m=this.motion;
    let kind;
    if (m?.kind && !m.spent && (t-m.last>=.5 || t-m.start>=1.4)) {
      // A sustained move can capture attention before it stops. Do not fire
      // again at the end or save a stale request for after the cooldown.
      m.spent=true;
      if (this.visible && t-m.last<1.5) kind=m.kind;
    } else if (!this.quietSpent && t-this.quietSince>=(body.leisure?180:stillSeconds) && available) {
      this.quietSpent=true;
      kind='quiet';
    }
    if (!kind || !available || t<this.nextTurn) return;
    this.nextTurn=t+cooldown;
    return kind;
  }
}
