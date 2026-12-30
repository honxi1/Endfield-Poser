// Small, display-only offsets after the SDK's balance/attention solve. The
// renderer still gets its original contact and gaze targets, in metres.
const sides = ['left', 'right'];
const digits = ['Index', 'Middle', 'Ring', 'Little'];
const clamp = x => Math.min(1, Math.max(0, x));
const ease = x => (x = clamp(x), x*x*(3-2*x));
const add = (a,b) => [a[0]+b[0],a[1]+b[1],a[2]+b[2]];
const sub = (a,b) => [a[0]-b[0],a[1]-b[1],a[2]-b[2]];
const mul = (a,k) => [a[0]*k,a[1]*k,a[2]*k];
const dot = (a,b) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const length = a => Math.hypot(...a);

// Preserve both segment lengths and the original bend plane at a planted boot.
export function knee(hip, ankle, hint, thigh, shin) {
  const span = sub(ankle,hip);
  const d = length(span);
  const axis = mul(span,1/d);
  const along = (d*d + thigh*thigh - shin*shin)/(2*d);
  const pole = sub(hint,hip);
  const bend = sub(pole,mul(axis,dot(pole,axis)));
  const height = Math.sqrt(Math.max(0,thigh*thigh - along*along));
  return add(add(hip,mul(axis,along)),mul(bend,height/Math.max(1e-8,length(bend))));
}

function standing(p,t,weight) {
  const q = {...p};
  const c = Math.cos(p.yaw), s = Math.sin(p.yaw);
  const lateral = [c,0,-s];
  // Rotate segment directions in the actor's own coronal and sagittal planes.
  function tilt(v,roll,pitch) {
    const x = dot(v,lateral), y = v[1], z = s*v[0]+c*v[2];
    const u = x*Math.cos(roll)-y*Math.sin(roll);
    const h = x*Math.sin(roll)+y*Math.cos(roll);
    const w = z*Math.cos(pitch)+h*Math.sin(pitch);
    return [u*c+w*s,h*Math.cos(pitch)-z*Math.sin(pitch),w*c-u*s];
  }

  // Linger over one leg, then transfer. Leave reach in both knees even if
  // the last walk ended with one foot well ahead of the other.
  const load = weight*Math.tanh(1.8*Math.sin(.54*t+.47*Math.sin(.31*t)));
  let room = .017;
  const legs = sides.map(side => {
    const hip = p[side+'Hip'], mid = p[side+'Knee'], ankle = p[side+'Ankle'];
    const thigh = length(sub(mid,hip)), shin = length(sub(ankle,mid));
    room = Math.min(room,thigh+shin-length(sub(ankle,hip))-.002);
    return {side,hip,mid,ankle,thigh,shin};
  });
  const shift = mul(lateral,Math.max(0,room)*load);
  q.hips = add(p.hips,shift);
  for (const {side,hip,mid,ankle,thigh,shin} of legs) {
    const base = q[side+'Hip'] = add(hip,shift);
    if (room>0) q[side+'Knee'] = knee(base,ankle,mid,thigh,shin);
  }

  // The solver already moves the hips while breathing. Add a slower rib
  // expansion, counterbalance the pelvis and let the wrists follow late.
  const breath = weight*Math.sin(1.39*t+.32*Math.sin(.63*t));
  const roll = .017*load;
  q.spine = add(q.hips,tilt(sub(p.spine,p.hips),.4*roll,.003*breath));
  q.chest = add(q.spine,tilt(sub(p.chest,p.spine),roll,.014*breath));
  q.neck = add(q.chest,tilt(sub(p.neck,p.chest),roll,-.009*breath));
  q.head = add(q.neck,sub(p.head,p.neck));
  for (const side of sides) {
    const sign = side==='left' ? 1 : -1;
    const socket = side+'Shoulder', arm = side+'Elbow', wrist = side+'Hand';
    const sway = weight*Math.sin(1.14*t+sign*.83);
    const settle = weight*Math.sin(.78*t-sign*1.27);
    q[socket] = add(q.chest,tilt(sub(p[socket],p.chest),roll,-.009*breath));
    q[arm] = add(q[socket],tilt(sub(p[arm],p[socket]),.009*sway,.016*settle));
    q[wrist] = add(q[arm],tilt(sub(p[wrist],p[arm]),.016*settle,.025*sway));
  }
  return q;
}

export class IdleMotion {
  constructor() {
    this.time = this.rest = this.held = this.pressure = 0;
    this.hand = null;
  }

  update(frame,dt,engaged=false) {
    const p = frame.pose;
    dt = Number.isFinite(dt) ? Math.max(0,Math.min(.1,dt)) : 0;
    this.time += dt;
    const blocked = frame.recovery || p.rigid || p.ragdoll || p.support || p.brace ||
      p.seated || p.leftSupport || p.rightSupport || p.leftBrace || p.rightBrace;
    const grip = frame.grip?.part;
    const hand = !blocked && (frame.state==='walk' || frame.state==='hold') &&
      !frame.grip?.rigid && p.grasp?.side===grip &&
      (grip==='leftHand' || grip==='rightHand') ? grip : null;
    this.held = hand && hand===this.hand ? this.held+dt : 0;
    this.hand = hand;
    this.pressure = hand ? clamp(p.grasp.weight ?? 0) : 0;
    if (blocked || frame.state!=='idle' || frame.grip || p.held || p.offer ||
        p.invitation || p.grasp?.weight>.001) {
      this.rest = 0;
      return p;
    }
    this.rest = clamp(this.rest + dt*(engaged ? -4.5 : 1.15));
    return this.rest ? standing(p,this.time,ease(this.rest)) : p;
  }

  // Relative to the host's baseline curl. A missing key has multiplier 1.
  // Sampling twice gives the same values, with no skeleton or frame mutation.
  fingers() {
    const factors = {};
    if (!this.rest && !this.pressure) return factors;
    const weight = ease(this.rest);
    for (const side of sides) {
      const holding = this.hand===side+'Hand';
      if (!holding && !weight) continue;
      const phase = this.time*1.32+(side==='left' ? 0 : 2.1);
      for (const [i,digit] of digits.entries()) {
        // Fingers close in succession and ease back to the SDK grasp.
        const age = this.held - i*.027;
        const curl = holding ? .085*this.pressure*(ease(age/.16)-ease((age-.24)/.52)) :
          weight*(.11*Math.sin(phase-i*.32)+.065*Math.sin(.72*this.time+i*.7));
        if (curl) factors[side+digit] = 1+curl;
      }
    }
    return factors;
  }
}
