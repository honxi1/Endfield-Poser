// Slow-decaying emotional memory (relax, shy, fatigue) shared across states.
// Pure JS, deterministic, no scene or renderer dependencies.
const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
const approach = (x, target, rate, dt) => x + (target - x) * (-Math.expm1(-rate * dt));

const shyCues = new Set([
  'stare', 'whisper', 'mouse-close',
  'touch-cover', 'touch-rear', 'touch-waist',
]);

function relaxedFace(w,amount){
  for(const [name,scale] of [['MTH_Up',.18],['BRW_Joy',.14]]){
    const v=scale*amount;
    if(v>.002)w[name]=clamp(Math.max(w[name]??0,v));
  }
}

export class Mood {
  relax = 0;
  shy = 0;
  fatigue = 0;
  #before = 0;
  #offered = null;
  #welcome = 0;

  update(s, cue, caressWeight = 0) {
    const dt = Math.max(0, Math.min(0.1, s.dt ?? 0));
    this.#before=this.relax;
    // A scene outcome describes the last invitation and can persist
    // indefinitely. Both projected and full frames carry the actual grip.
    const grip=s.frame?.grip;
    const joined=grip?.offered===true?grip.part:null;
    if(joined&&joined!==this.#offered)this.#welcome=.18;
    this.#offered=joined;
    if(s.events?.some(e=>e.type==='suspend'))this.#welcome=0;
    if (dt <= 0) return;
    const {frame, interaction: i, scene} = s;
    const pet = Math.max(s.pet ?? 0, frame?.pose?.gaze?.pet ?? 0);
    const ex = frame?.exertion;

    // 1. Relax / warmth: rises on petting, caress, accepted offers, gentle taps
    const gentleTap = i?.tap && (s.now - i.tap.since) < 120 &&
      ['hair', 'forehead', 'cheek', 'palm', 'fingers'].includes(i.tap.zone);
    const relaxDrive = Math.max(
      pet > 0.05 ? 0.24 * pet : 0,
      caressWeight > 0.05 ? 0.20 * caressWeight : 0,
      .22 * Math.min(dt,this.#welcome)/dt,
      gentleTap ? 0.18 : 0,
    );
    this.#welcome=Math.max(0,this.#welcome-dt);
    if (relaxDrive > 0) this.relax = clamp(this.relax + relaxDrive * dt);
    else this.relax = Math.max(0, this.relax * Math.exp(-0.025 * dt));

    // 2. Shyness: rises on intimate/close cues, sensitive taps, flinch, and cheek pulls
    const cheekPull = scene?.performance?.phase === 'pull' || scene?.performance?.phase === 'rub';
    const shyTap = i?.tap && (s.now - i.tap.since) < 160 &&
      ['waist', 'belly', 'hips', 'hipBack', 'thigh'].includes(i.tap.zone);
    const flinchDrive = (ex?.flinch ?? 0) > 0.35 ? 0.30 * ex.flinch : 0;
    const shyDrive = (cue && shyCues.has(cue) ? 0.45 : 0) + (cheekPull ? 0.22 : 0) + (shyTap ? 0.35 : 0) + flinchDrive;
    if (shyDrive > 0) this.shy = clamp(this.shy + shyDrive * dt);
    else this.shy = Math.max(0, this.shy * Math.exp(-0.035 * dt));

    // 3. Fatigue memory: tracks suspension exertion and lingers after landing
    const exFatigue = ex?.fatigue ?? 0;
    const exStruggle = ex?.struggle ?? 0;
    if (exFatigue > this.fatigue || exStruggle > 0.05) {
      const target = clamp(Math.max(exFatigue, this.fatigue + 0.05 * exStruggle * dt));
      this.fatigue = approach(this.fatigue, target, 4, dt);
    } else if (frame?.state === 'suspended') {
      this.fatigue = clamp(this.fatigue + 0.015 * dt);
    } else {
      this.fatigue = Math.max(0, this.fatigue * Math.exp(-0.03 * dt));
    }
  }

  // Direct hands are sampled after the portrait and head limits. Reuse
  // this tick's starting value so a simultaneous pointer or second hand
  // cannot integrate relaxation twice. Never replay the gaze or pose.
  directStroke(out,pet,dt){
    if(!(pet>.05&&dt>0))return;
    const value=clamp(this.#before+.24*pet*dt);
    if(value<=this.relax)return;
    this.relax=value;
    relaxedFace(out.weights,value);
  }

  apply(out, s) {
    if (this.relax < 0.005 && this.shy < 0.005 && this.fatigue < 0.005) return;
    const w = out.weights;
    const t = s.t ?? 0;
    const addW = (k, v) => {
      if (v > 0.002) w[k] = clamp(Math.max(w[k] ?? 0, v));
    };

    if (this.relax >= 0.005) relaxedFace(w,this.relax);
    if (this.shy >= 0.005) {
      addW('BRW_Sorrow', 0.12 * this.shy);
      addW('MTH_Up', 0.10 * this.shy);
      const standingFree = s.frame?.state === 'idle' && !s.frame?.grip && !s.frame?.recovery && !(out.pose?.ragdoll > 0);
      if (standingFree && this.shy > 0.22 && out.pose) {
        const k = clamp((this.shy - 0.22) / 0.78);
        // Head and body yaw are world angles. Limit only this layer's offset,
        // preserving a wider turn already supplied by tracking or animation.
        const yaw = out.pose.yaw ?? 0;
        const head = out.pose.headYaw ?? yaw;
        const relative = Math.atan2(Math.sin(head - yaw), Math.cos(head - yaw));
        const sway = Math.sin(t * 0.65) * 0.075 * k;
        out.pose = {
          ...out.pose,
          headPitch: clamp((out.pose.headPitch ?? 0) + 0.085 * k, -0.54, 0.54),
          headYaw: head + clamp(sway, Math.min(0, -0.85 - relative), Math.max(0, 0.85 - relative)),
          roll: clamp((out.pose.roll ?? 0) + Math.sin(t * 0.55) * 0.045 * k, -0.45, 0.45),
        };
      }
      if (out.pose?.gaze) {
        const avert = Math.sin(t * 0.9) * 0.14 * this.shy;
        out.pose.gaze = {
          ...out.pose.gaze,
          x: clamp((out.pose.gaze.x ?? 0) + avert, -1, 1),
          y: clamp((out.pose.gaze.y ?? 0) + 0.12 * this.shy, -1, 1),
        };
      }
    }
    if (this.fatigue >= 0.005) {
      const breath = 0.5 - 0.5 * Math.cos(t * 2.1);
      addW('MTH_O', 0.16 * this.fatigue * (0.4 + 0.6 * breath));
      addW('BRW_Sorrow', 0.15 * this.fatigue);
      if (out.pose?.gaze) {
        out.pose.gaze = {
          ...out.pose.gaze,
          blink: clamp(Math.max(out.pose.gaze.blink ?? 0, 0.14 * this.fatigue)),
        };
      }
    }
  }

  snapshot() {
    return {relax: this.relax, shy: this.shy, fatigue: this.fatigue};
  }
}
