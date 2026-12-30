import {Vector3} from 'three';
import {approach, clamp, ease} from '../model/math.mjs';

const sideSign = side => (side === 'left' ? 1 : -1);

export class SuspensionExertion {
  fatigue = 0;
  struggle = 0;
  breathPhase = 0;
  breath = 0;
  breathRate = 0;
  headDroop = 0;
  groundReach = 0;
  floorBrace = 0;
  flinch = 0;
  squeeze = 0;
  ankleCross = 0;
  loom = 0;
  loomPart = null;
  headDwell = 0;
  headLoom = 0;
  neckPitch = 0;
  neckTurn = 0;
  moro = 0;
  moroOpen = 0;
  wristGuard = 0;
  gravityLoad = 0;
  gravitySag = 0;
  impactShock = 0;
  armLoad = {left: 0, right: 0};
  sag = 0;
  posture = 'upright';
  age = 0;
  timer = 0;
  bursting = false;
  burstDur = 1.4;
  restDur = 2.2;
  burstDir = 1;
  crossDir = 1;
  touchCue = null;
  aftermath = null;
  shudderAge = 99;
  nextShudder = 4.2;
  moroAge = 99;
  prevAirborne = false;

  onTouch(part) {
    this.burstDir = -this.burstDir;
    const streak = (this.aftermath?.kind === 'touch' && this.aftermath.age < 2.8)
      ? Math.min(3, this.aftermath.streak + 1)
      : 0;
    // 3-stage proximal-to-distal cascade: s0=0ms core, s1=30ms shoulders/head, s2=60ms knees/limbs
    this.touchCue = {part, age: 0, dur: 0.58, s0: false, s1: false, s2: false, dir: this.burstDir};
    this.aftermath = {
      kind: 'touch',
      part,
      age: 0,
      dur: 2.7 + 0.45 * streak,
      dir: this.burstDir,
      streak,
      intensity: clamp(0.75 + 0.12 * streak),
    };
    this.flinch = 1;
    if (part === 'hips' || part === 'chest' || part.endsWith('Knee') || part.endsWith('Ankle')) {
      this.squeeze = 1;
    }
  }

  onNotice(part) {
    const sensitive = part === 'hips' || part === 'chest' || part === 'head' ||
      part?.endsWith('Knee') || part?.endsWith('Ankle');
    this.loomPart = sensitive ? part : null;
    if (part !== 'head') this.headDwell = 0;
  }

  onImpact(intensity) {
    const k = clamp(intensity);
    if (k > this.impactShock) {
      this.impactShock = k;
      this.flinch = Math.max(this.flinch, 0.7 * k);
    }
  }

  step(dt, airborne, anchors) {
    if (!Number.isFinite(dt) || dt <= 0) return;
    this.age += dt;
    this.shudderAge += dt;
    this.moroAge += dt;
    if (this.touchCue) {
      this.touchCue.age += dt;
      if (this.touchCue.age >= this.touchCue.dur) this.touchCue = null;
    }
    if (this.aftermath) {
      this.aftermath.age += dt;
      if (this.aftermath.age >= this.aftermath.dur) this.aftermath = null;
    }
    this.sag = Math.max(0, this.sag - 2.0 * dt);
    this.flinch = Math.max(0, this.flinch - 3.0 * dt);
    this.impactShock = Math.max(0, this.impactShock - 2.6 * dt);

    const active = airborne && anchors.length > 0;
    if (active && !this.prevAirborne && this.moroAge > 1.0) {
      this.moroAge = 0;
      this.flinch = Math.max(this.flinch, 0.85);
      this.aftermath = {kind: 'moro', part: 'hips', age: 0, dur: 2.3, dir: this.burstDir, streak: 0, intensity: 0.9};
    }
    this.prevAirborne = active;
    if (this.moroAge < 0.36) {
      const mu = this.moroAge / 0.36;
      this.moro = Math.sin(Math.PI * mu);
      this.moroOpen = this.moroAge < 0.12 ? Math.sin((this.moroAge / 0.12) * Math.PI) : 0;
    } else {
      this.moro = 0;
      this.moroOpen = 0;
    }
    // A quick pass may catch the eyes. Only a sustained approach recruits
    // the neck. Keep its release independent of the next hovered part.
    if (this.loomPart === 'head') this.headDwell += dt;
    const nearHead = this.headDwell >= 0.085 && !this.touchCue;
    this.headLoom = approach(this.headLoom, nearHead ? 1 : 0, nearHead ? 9 : 12, dt);
    if (this.headLoom < 1e-5) this.headLoom = 0;
    const targetLoom = this.loomPart ? 1 : 0;
    this.loom = approach(this.loom, targetLoom, targetLoom > this.loom ? 11 : 4.2, dt);

    const afterTouchSqueeze = (this.aftermath?.kind === 'touch' && this.aftermath.age > 0.35 &&
      this.aftermath.age < this.aftermath.dur - 0.65 &&
      (this.aftermath.part === 'hips' || this.aftermath.part === 'chest' ||
       this.aftermath.part.endsWith('Knee') || this.aftermath.part.endsWith('Ankle')))
      ? 0.42 * this.aftermath.intensity * (1 - clamp((this.aftermath.age - 0.35) / Math.max(0.5, this.aftermath.dur - 1.0)))
      : 0;
    const targetSqueeze = active
      ? Math.max(
        this.touchCue ? 0.95 * (1 - clamp(this.touchCue.age / this.touchCue.dur)) : 0,
        afterTouchSqueeze,
        (this.loomPart === 'hips' || this.loomPart === 'chest' || this.loomPart?.endsWith('Knee')) ? 0.55 * this.loom : 0,
        this.shudderAge < 0.24 ? 0.65 : 0,
        (this.moroAge >= 0.11 && this.moroAge < 0.36) ? 0.72 * this.moro : 0,
      )
      : 0;
    this.squeeze = approach(this.squeeze, targetSqueeze, targetSqueeze > this.squeeze ? 16 : 3.2, dt);

    if (active) {
      let load = 1;
      const rigidList = anchors.filter(a => !a.soft);
      const left = rigidList.find(a => a.part === 'leftHand' || a.part === 'leftElbow');
      const right = rigidList.find(a => a.part === 'rightHand' || a.part === 'rightElbow');
      if (left && right) {
        const span = Math.hypot(
          left.target.x - right.target.x,
          left.target.y - right.target.y,
          left.target.z - right.target.z,
        );
        const avgY = 0.5 * (left.target.y + right.target.y);
        // Real vector tension T = mg / (2 cos θ) increases as hands spread wide
        const sinTheta = clamp(span / 1.25, 0, 0.86);
        const cosTheta = Math.max(0.50, Math.sqrt(1 - sinTheta * sinTheta));
        const angleLoad = clamp(0.5 / cosTheta, 0.5, 1.0);
        this.armLoad = {left: angleLoad, right: angleLoad};
        load = clamp(0.85 + 0.55 * (1 / cosTheta - 1) + 0.15 * clamp((avgY - 1.7) / 0.4), 1, 1.45);
      } else if (left || right) {
        const share = 1 / Math.max(1, rigidList.length);
        this.armLoad = {left: left ? share : 0, right: right ? share : 0};
        load = rigidList.length === 1 ? 1.22 : 1.0;
      } else {
        this.armLoad = {left: 0, right: 0};
      }
      this.gravityLoad = approach(this.gravityLoad, load, 6, dt);
      this.gravitySag = approach(this.gravitySag, clamp(this.fatigue * (0.65 + 0.35 * load) * (1 - 0.65 * this.struggle)), 3.5, dt);
      if (this.bursting) {
        this.timer += dt;
        const u = clamp(this.timer / Math.max(1e-4, this.burstDur));
        // Crisp snap onset (10% of burst), sustained effort, quick drop into release sag
        const env = u < 0.10 ? Math.sin((u / 0.10) * Math.PI * 0.5) : Math.cos(((u - 0.10) / 0.90) * Math.PI * 0.5);
        const peak = (1 - 0.70 * this.fatigue) * (1 - 0.25 * this.groundReach);
        this.struggle = peak * Math.max(0, env);
        if (this.timer >= this.burstDur) {
          this.bursting = false;
          this.timer = 0;
          this.restDur = 2.0 + 2.6 * this.fatigue;
          this.struggle = 0;
          this.sag = 1;
          this.crossDir = -this.crossDir;
        }
      } else {
        this.timer += dt;
        if (this.timer >= this.restDur) {
          this.bursting = true;
          this.timer = 0;
          this.burstDur = 1.05 + 0.60 * (1 - this.fatigue);
          this.burstDir = -this.burstDir;
        }
        this.struggle = approach(this.struggle, 0, 10, dt);
        // Occasional crisp micro-shudder during suspended rest
        if (this.age >= this.nextShudder && !this.touchCue) {
          this.shudderAge = 0;
          this.nextShudder = this.age + 4.4 + (this.fatigue * 2.2);
          this.flinch = Math.max(this.flinch, 0.55);
        }
      }
      this.fatigue = clamp(this.fatigue + (0.032 * load + 0.045 * this.struggle) * dt);
    } else {
      this.bursting = false;
      this.timer = 0;
      this.struggle = approach(this.struggle, 0, 6, dt);
      this.fatigue = Math.max(0, this.fatigue - 0.08 * dt);
      this.armLoad = {left: 0, right: 0};
      this.gravityLoad = approach(this.gravityLoad, 0, 8, dt);
      this.gravitySag = approach(this.gravitySag, 0, 6, dt);
    }

    const afterBreath = this.aftermath ? 0.32 * this.aftermath.intensity * (1 - clamp(this.aftermath.age / this.aftermath.dur)) : 0;
    const freq = 0.38 + 0.28 * clamp(0.6 * this.fatigue + 0.7 * this.struggle + 0.4 * this.flinch + 0.2 * this.loom + afterBreath);
    this.breathPhase = (this.breathPhase + dt * freq * Math.PI * 2) % (Math.PI * 2);
    const depth = 0.25 + 0.75 * this.fatigue;
    this.breath = depth * (0.5 - 0.5 * Math.cos(this.breathPhase));
    this.breathRate = depth * 0.5 * freq * Math.PI * 2 * Math.sin(this.breathPhase);

    const targetDroop = active
      ? Math.pow(this.fatigue, 1.15) * (1 - 0.65 * this.struggle) * (1 - 0.55 * this.groundReach) * (1 - 0.8 * this.flinch) * (1 - 0.5 * this.loom)
      : 0;
    this.headDroop = approach(this.headDroop, targetDroop, 4.5, dt);
  }

  applyForces(doll, anchors, dt) {
    if (!anchors.length) return;
    const pinned = doll.pinnedNodes;
    const inverted = doll.up.y < -0.15;
    const freeLegs = doll.limbs.filter(l => l.leg && !pinned?.has(l.mid) && !pinned?.has(l.end));
    const freeArms = doll.limbs.filter(l => !l.leg && !pinned?.has(l.mid) && !pinned?.has(l.end));
    const bound = anchors.length >= 3 || (freeLegs.length === 0 && freeArms.length === 0);
    const rigidCount = anchors.filter(a => a.rope === 0).length;
    const mob = rigidCount >= 3 ? 0.35 : rigidCount === 2 ? 0.56 : rigidCount === 1 ? 0.80 : 1;
    this.posture = inverted ? 'inverted' : bound ? 'bound' : 'upright';

    // 1. Breathing chest heave + post-burst slow release sag + real gravity fatigue sag
    if (!pinned?.has(doll.chest)) {
      doll.chest.v.y += clamp(this.breathRate * 0.015, -0.08, 0.08) * dt * 20;
      if (this.sag > 0.02 && !inverted && !doll.onFloor) {
        doll.chest.v.y -= 1.55 * this.sag * dt;
      }
      if (this.gravitySag > 0.04 && !inverted && !doll.onFloor) {
        doll.chest.v.y -= 0.75 * this.gravitySag * dt;
        // Single-arm gravity traction: unloaded side droops heavier under 100% body weight
        const asym = this.armLoad.left - this.armLoad.right;
        if (Math.abs(asym) > 0.5) {
          doll.chest.v.addScaledVector(doll.right, -Math.sign(asym) * 0.45 * this.gravitySag * dt);
        }
      }
    }

    // 2. Near-ground realistic reflexes (downward tiptoe reach & instant head-protect brace)
    const prevGroundReach = this.groundReach;
    let targetGroundReach = 0;
    if (!inverted && doll.up.y > 0.35 && freeLegs.length > 0 && !doll.onFloor) {
      const minFootClear = Math.min(...freeLegs.map(l => l.end.p.y - l.end.r));
      if (minFootClear > 0.008 && minFootClear < 0.38) {
        targetGroundReach = clamp(1 - (minFootClear - 0.025) / 0.355);
      }
    }
    this.groundReach = approach(this.groundReach, targetGroundReach, 14, dt);

    if (this.groundReach > 0.02) {
      const gr = this.groundReach;
      const justReached = prevGroundReach < 0.12 && targetGroundReach >= 0.20;
      if (!pinned?.has(doll.hips)) doll.hips.v.y -= 1.45 * gr * dt;
      for (const l of freeLegs) {
        const {mid: knee, end: ankle} = l;
        const clear = ankle.p.y - ankle.r;
        if (justReached) {
          ankle.v.y -= 0.75;
        }
        // Straighten knee and extend ankle strictly downward seeking floor contact
        knee.v.y -= 1.6 * gr * dt;
        knee.v.addScaledVector(doll.front, -0.55 * gr * dt);
        if (clear < 0.10) {
          // Grazing floor: alternating downward toe-press (never lifts upward)
          const press = 0.5 + 0.5 * Math.sin(this.age * 8.5 + (l.side === 'left' ? 0 : Math.PI));
          ankle.v.y -= (3.8 + 4.4 * press) * gr * dt;
        } else {
          ankle.v.y -= 6.4 * gr * dt;
        }
      }
    }

    const prevFloorBrace = this.floorBrace;
    let targetFloorBrace = 0;
    if (doll.up.y < 0.2 && freeArms.length > 0) {
      const headClear = doll.head.p.y - doll.head.r;
      if (headClear < 0.48) {
        targetFloorBrace = clamp(1 - (headClear - 0.05) / 0.43);
      }
    }
    this.floorBrace = approach(this.floorBrace, targetFloorBrace, 20, dt);

    if (this.floorBrace > 0.02) {
      const fb = this.floorBrace;
      const justBraced = prevFloorBrace < 0.12 && targetFloorBrace >= 0.18;
      if (justBraced) {
        this.flinch = Math.max(this.flinch, 0.75);
      }
      for (const l of freeArms) {
        const {mid: elbow, end: hand} = l;
        if (justBraced) {
          hand.v.y -= 1.25;
          hand.v.addScaledVector(doll.front, 0.55);
        }
        // Instant hand snap toward floor to protect head
        hand.v.y -= 7.2 * fb * dt;
        hand.v.addScaledVector(doll.front, 2.8 * fb * dt);
        elbow.v.y -= 2.6 * fb * dt;
        if (hand.p.y < hand.r + 0.10) {
          hand.v.y = Math.max(hand.v.y, -0.15);
          // Hand is braced on the floor: plant friction + push upper body away from floor
          const grip = Math.exp(-18 * dt);
          hand.v.x *= grip;
          hand.v.z *= grip;
          if (!pinned?.has(doll.chest)) doll.chest.v.y += 4.2 * fb * dt;
          if (!pinned?.has(doll.head)) doll.head.v.y += 3.2 * fb * dt;
        }
      }
      if (!pinned?.has(doll.head) && doll.head.p.y - doll.head.r < 0.24) {
        if (justBraced) doll.head.v.y += 0.55;
        doll.head.v.y += 3.8 * fb * dt;
      }
    }

    // 3. Cursor looming anticipation (preemptive guard before click)
    if (this.loom > 0.04 && !doll.onFloor) {
      const lm = this.loom;
      const lp = this.loomPart;
      if (lp === 'hips' || lp === 'chest') {
        if (!pinned?.has(doll.hips)) doll.hips.v.addScaledVector(doll.front, -1.6 * lm * dt);
        if (!pinned?.has(doll.chest)) doll.chest.v.y += 1.0 * lm * dt;
      } else if (lp?.endsWith('Ankle') || lp?.endsWith('Knee')) {
        const side = lp.startsWith('left') ? 'left' : 'right';
        const leg = freeLegs.find(l => l.side === side);
        if (leg && this.groundReach < 0.2) {
          leg.mid.v.addScaledVector(doll.right, -sideSign(side) * 2.4 * lm * dt);
          leg.end.v.y += 1.4 * lm * dt;
        }
      }
    }
    if (this.headLoom && !doll.onFloor && !pinned?.has(doll.chest)) {
      doll.chest.v.y += 0.85 * this.headLoom * dt;
    }

    // 4. Lower-limb midline reflexes: Knee Adduction (夹腿) & Suspended Ankle Crossing (交叠脚踝)
    const canCross = !inverted && !doll.onFloor && freeLegs.length === 2 &&
      this.groundReach < 0.10 && this.struggle < 0.10 && !this.touchCue && this.age > 2.2;
    this.ankleCross = approach(this.ankleCross, canCross ? 1 : 0, canCross ? 2.2 : 9.0, dt);

    if (!inverted && !doll.onFloor && freeLegs.length === 2 && this.groundReach < 0.22) {
      const sq = this.squeeze;
      if (sq > 0.04) {
        for (const l of freeLegs) {
          const s = sideSign(l.side);
          // Only pull knee inward while outside minimum hip clearance so it never fights PBD farHip constraint
          const lat = (l.mid.p.x - doll.hips.p.x) * doll.right.x + (l.mid.p.z - doll.hips.p.z) * doll.right.z;
          if (lat * s > 0.09) {
            l.mid.v.addScaledVector(doll.right, -s * 3.2 * sq * dt);
          }
          l.mid.v.addScaledVector(doll.front, 1.2 * sq * dt);
          const endLat = (l.end.p.x - doll.hips.p.x) * doll.right.x + (l.end.p.z - doll.hips.p.z) * doll.right.z;
          if (endLat * s > 0.05) {
            l.end.v.addScaledVector(doll.right, -s * 1.8 * sq * dt);
          }
        }
      } else if (this.ankleCross > 0.05) {
        const ac = this.ankleCross;
        const fidget = Math.sin(this.age * 2.2) * 0.40;
        for (const l of freeLegs) {
          const s = sideSign(l.side);
          const endLat = (l.end.p.x - doll.hips.p.x) * doll.right.x + (l.end.p.z - doll.hips.p.z) * doll.right.z;
          if (endLat * s > 0.03) {
            l.end.v.addScaledVector(doll.right, -s * 2.2 * ac * dt);
          }
          l.end.v.addScaledVector(doll.front, s * this.crossDir * 1.1 * ac * dt);
          const lat = (l.mid.p.x - doll.hips.p.x) * doll.right.x + (l.mid.p.z - doll.hips.p.z) * doll.right.z;
          if (lat * s > 0.09) {
            l.mid.v.addScaledVector(doll.right, -s * 1.2 * ac * dt);
          }
          l.end.v.addScaledVector(doll.front, fidget * ac * dt);
        }
      }
    }

    // 5. Proximal-to-Distal cascade touch reflex (0ms core -> 30ms shoulders/neck -> 60ms knees/ankles)
    if (this.touchCue) {
      const cue = this.touchCue;
      const u = clamp(cue.age / cue.dur);
      const env = Math.pow(1 - u, 1.75);
      const shiver = Math.sin(cue.age * 48) * 0.95 * Math.pow(1 - u, 2.0);
      const part = cue.part;
      const d = cue.dir;

      // Stage 0 (0ms): Core/spine recoil & tickle lateral C-curve (scaled by restraint tightness)
      if (!cue.s0) {
        cue.s0 = true;
        if (part === 'hips' || part === 'chest') {
          if (!pinned?.has(doll.hips)) {
            doll.hips.v.addScaledVector(doll.front, -1.55 * mob);
            doll.hips.v.addScaledVector(doll.right, 0.72 * d * mob);
          }
          if (!pinned?.has(doll.chest)) {
            doll.chest.v.addScaledVector(doll.front, 0.52 * mob);
            doll.chest.v.addScaledVector(doll.right, -0.48 * d * mob);
          }
        } else if (part.endsWith('Ankle') || part.endsWith('Knee')) {
          const s = part.startsWith('left') ? 1 : -1;
          if (!pinned?.has(doll.hips)) doll.hips.v.addScaledVector(doll.right, -0.45 * s * mob);
        }
      }

      // Stage 1 (30ms): Shoulder shrug & neck guard
      if (!cue.s1 && cue.age >= 0.03) {
        cue.s1 = true;
        if (!pinned?.has(doll.chest)) {
          doll.chest.v.y += ((part === 'hips' || part === 'chest') ? 0.72 : 0.52) * mob;
        }
      }

      // Stage 2 (60ms): Distal limbs snap — knee adduction (夹腿) + tuck / leg yank / arm recoil
      if (!cue.s2 && cue.age >= 0.06) {
        cue.s2 = true;
        if (part === 'hips' || part === 'chest') {
          for (const l of freeLegs) {
            const s = sideSign(l.side);
            l.mid.v.addScaledVector(doll.right, -s * 1.15);
            l.mid.v.y += 1.55;
            l.mid.v.addScaledVector(doll.front, 1.25);
            l.end.v.y += 0.95;
          }
        } else if (part.endsWith('Ankle') || part.endsWith('Knee')) {
          const side = part.startsWith('left') ? 'left' : 'right';
          const leg = freeLegs.find(l => l.side === side);
          const other = freeLegs.find(l => l.side !== side);
          if (leg) {
            leg.mid.v.y += 2.10;
            leg.mid.v.addScaledVector(doll.front, 1.50);
            leg.mid.v.addScaledVector(doll.right, -sideSign(side) * 0.85);
            leg.end.v.y += 1.80;
            if (other) other.end.v.y -= 0.45;
          }
        } else if (part.endsWith('Hand') || part.endsWith('Elbow') || part.endsWith('Shoulder')) {
          const side = part.startsWith('left') ? 'left' : 'right';
          const arm = freeArms.find(l => l.side === side);
          if (arm) {
            arm.end.v.y += 1.50;
            arm.end.v.addScaledVector(doll.front, 1.00);
            arm.mid.v.y += 0.90;
          }
        }
      }

      // Continuous follow-through hold + high-frequency shiver
      if (part === 'hips' || part === 'chest') {
        if (!pinned?.has(doll.hips)) {
          doll.hips.v.addScaledVector(doll.front, (-5.0 * env + shiver) * dt);
          doll.hips.v.addScaledVector(doll.right, (2.6 * d * env + shiver) * dt);
        }
        if (!pinned?.has(doll.chest)) {
          doll.chest.v.y += (2.4 * env + shiver) * dt;
          doll.chest.v.addScaledVector(doll.right, (-1.8 * d * env - shiver * 0.6) * dt);
          doll.chest.v.addScaledVector(doll.front, 2.0 * env * dt);
        }
        for (const l of freeLegs) {
          l.mid.v.y += 5.2 * env * dt;
          l.mid.v.addScaledVector(doll.front, 4.0 * env * dt);
        }
      } else if (part.endsWith('Ankle') || part.endsWith('Knee')) {
        const side = part.startsWith('left') ? 'left' : 'right';
        const leg = freeLegs.find(l => l.side === side);
        if (leg) {
          leg.mid.v.y += (7.5 * env + shiver) * dt;
          leg.end.v.y += (6.2 * env + shiver) * dt;
          leg.mid.v.addScaledVector(doll.front, 4.8 * env * dt);
        }
      } else if (part.endsWith('Hand') || part.endsWith('Elbow') || part.endsWith('Shoulder')) {
        const side = part.startsWith('left') ? 'left' : 'right';
        const arm = freeArms.find(l => l.side === side);
        if (arm) {
          arm.end.v.y += (4.5 * env + shiver) * dt;
          arm.mid.v.addScaledVector(doll.front, 3.2 * env * dt);
        }
      } else if (part === 'head') {
        if (!pinned?.has(doll.chest)) {
          doll.chest.v.y += (2.0 * env + shiver) * dt;
        }
      }
    }

    // 6. Occasional micro-shudder during suspended rest (0.24s crisp full-body twitch)
    if (this.shudderAge < 0.24) {
      const su = this.shudderAge / 0.24;
      const sEnv = Math.sin(Math.PI * su);
      const vib = Math.sin(this.shudderAge * 48) * 1.4 * sEnv;
      if (!pinned?.has(doll.chest)) {
        doll.chest.v.y += (2.2 * sEnv + vib) * dt;
        doll.chest.v.addScaledVector(doll.right, vib * 0.8 * dt);
      }
      for (const l of freeLegs) {
        l.mid.v.y += 2.6 * sEnv * dt;
        l.mid.v.addScaledVector(doll.front, 1.8 * sEnv * dt);
      }
    }

    // 6b. Weightless Moro startle reflex (sudden liftoff or sudden downward drop)
    if (!doll.onFloor && doll.hips.v.y < -1.35 && this.moroAge > 1.2) {
      this.moroAge = 0;
      this.flinch = Math.max(this.flinch, 0.85);
      this.aftermath = {kind: 'moro', part: 'hips', age: 0, dur: 2.3, dir: this.burstDir, streak: 0, intensity: 0.9};
    }
    if (this.moroAge < 0.36 && !doll.onFloor && !inverted) {
      const spread = this.moroAge < 0.12;
      const k = spread ? Math.sin((this.moroAge / 0.12) * Math.PI) : Math.sin(((this.moroAge - 0.12) / 0.24) * Math.PI);
      for (const l of freeArms) {
        const s = sideSign(l.side);
        if (spread) {
          l.end.v.addScaledVector(doll.right, s * 5.2 * k * dt);
          l.end.v.y += 2.8 * k * dt;
          l.end.v.addScaledVector(doll.front, 1.8 * k * dt);
        } else {
          l.end.v.addScaledVector(doll.right, -s * 4.2 * k * dt);
          l.end.v.addScaledVector(doll.front, 3.0 * k * dt);
          l.mid.v.y += 1.6 * k * dt;
        }
      }
      if (!spread) {
        for (const l of freeLegs) {
          l.mid.v.y += 2.2 * k * dt;
          l.mid.v.addScaledVector(doll.front, 2.0 * k * dt);
        }
      }
    }

    // 6d. Post-startle aftermath choreography:
    // - After touch: free arm guards the poked area, wary breathing, then a relief exhale settle.
    // - After Moro liftoff: quick downward height check + 2 subtle air-pedal kicks, then settle.
    if (this.aftermath && !doll.onFloor && !inverted && this.floorBrace < 0.15) {
      const af = this.aftermath;
      const tailStart = Math.max(0.8, af.dur - 0.75);
      if (af.kind === 'touch' && af.age > 0.30 && af.age < tailStart) {
        const u = clamp((af.age - 0.30) / Math.max(0.3, tailStart - 0.30));
        const guard = Math.sin(Math.min(1, u * 3) * Math.PI * 0.5) * (1 - 0.35 * u) * af.intensity;
        // Free arm rises to guard chest / waist / face after being poked
        if (freeArms.length > 0 && (af.part === 'hips' || af.part === 'chest' || af.part === 'head')) {
          const arm = freeArms[0];
          const anchorNode = af.part === 'head' ? doll.head : af.part === 'chest' ? doll.chest : doll.hips;
          const goal = anchorNode.p.clone()
            .addScaledVector(doll.front, af.part === 'head' ? 0.14 : 0.16)
            .addScaledVector(doll.up, af.part === 'hips' ? 0.12 : -0.04);
          const err = goal.sub(arm.end.p);
          if (err.lengthSq() > 1e-4) {
            err.clampLength(0, 0.38);
            arm.end.v.addScaledVector(err, 13 * guard * dt);
            arm.mid.v.addScaledVector(doll.front, 1.5 * guard * dt);
          }
        }
        // Subtle nervous weight shift / recoil hold
        if (!pinned?.has(doll.hips) && (af.part === 'hips' || af.part === 'chest')) {
          doll.hips.v.addScaledVector(doll.front, -1.1 * guard * mob * dt);
        }
      } else if (af.kind === 'moro' && af.age > 0.36 && af.age < tailStart && this.groundReach < 0.15) {
        const u = clamp((af.age - 0.36) / Math.max(0.3, tailStart - 0.36));
        const k = Math.sin(Math.PI * u) * af.intensity;
        // 2 quick alternating air-pedal kicks checking for ground
        for (const l of freeLegs) {
          const s = sideSign(l.side);
          const pedal = Math.sin(af.age * 8.2 + (s > 0 ? 0 : Math.PI));
          if (pedal > 0) {
            l.mid.v.addScaledVector(doll.front, 2.2 * pedal * k * dt);
            l.mid.v.y += 1.4 * pedal * k * dt;
          } else {
            l.end.v.y -= 1.6 * (-pedal) * k * dt;
          }
        }
      } else if (af.age >= tailStart) {
        // Relief exhale & shoulder drop settle
        const eu = clamp((af.age - tailStart) / Math.max(0.2, af.dur - tailStart));
        const exhale = Math.sin(Math.PI * eu) * af.intensity;
        if (!pinned?.has(doll.chest)) {
          doll.chest.v.y -= 0.95 * exhale * dt;
        }
      }
    }
    const pinnedArm = anchors.length === 1 && !anchors[0].soft &&
      (anchors[0].part.endsWith('Hand') || anchors[0].part.endsWith('Elbow')) ? anchors[0] : null;
    const canGuardWrist = !!pinnedArm && freeArms.length === 1 && !inverted && !doll.onFloor &&
      this.struggle < 0.10 && !this.touchCue && !this.aftermath && this.moroAge > 0.5 && this.floorBrace < 0.1 && this.age > 2.4;
    this.wristGuard = approach(this.wristGuard, canGuardWrist ? 1 : 0, canGuardWrist ? 2.4 : 8.0, dt);
    if (this.wristGuard > 0.04 && pinnedArm && freeArms.length === 1) {
      const arm = freeArms[0];
      const wg = this.wristGuard;
      const goal = pinnedArm.node.p.clone()
        .addScaledVector(doll.up, -0.11)
        .addScaledVector(doll.front, 0.08);
      const err = goal.sub(arm.end.p);
      if (err.lengthSq() > 1e-4) {
        err.clampLength(0, 0.35);
        arm.end.v.addScaledVector(err, 12 * wg * dt);
        arm.mid.v.addScaledVector(doll.front, 1.2 * wg * dt);
      }
    }

    // 7. Posture-specific struggle & inverted gravity drape
    if (inverted && this.floorBrace < 0.15) {
      for (const l of freeArms) {
        if (this.struggle <= 0.05) {
          l.end.v.y -= 1.6 * dt;
        } else {
          l.end.v.y += 4.6 * this.struggle * dt;
          l.end.v.addScaledVector(doll.front, 2.8 * this.struggle * dt);
        }
      }
    }

    if (this.struggle <= 0.02) return;
    const tremor = Math.sin(this.age * 32) * 0.65 * this.struggle;
    const legPinnedOnly = anchors.every(a => a.part.endsWith('Ankle') || a.part.endsWith('Knee'));

    if (inverted) {
      if (!pinned?.has(doll.chest)) {
        doll.chest.v.y += 2.2 * this.struggle * dt;
        doll.chest.v.addScaledVector(doll.front, (2.6 * this.struggle + tremor) * dt);
      }
      if (!pinned?.has(doll.hips)) {
        doll.hips.v.addScaledVector(doll.right, 1.4 * this.struggle * this.burstDir * dt);
      }
    } else if (legPinnedOnly) {
      return;
    } else if (bound) {
      if (!pinned?.has(doll.chest)) {
        doll.chest.v.addScaledVector(doll.front, (2.2 * this.struggle + tremor) * mob * dt);
        doll.chest.v.y += 1.6 * this.struggle * mob * dt;
      }
      if (!pinned?.has(doll.hips)) {
        doll.hips.v.addScaledVector(doll.front, -1.3 * this.struggle * mob * dt);
        doll.hips.v.addScaledVector(doll.right, 1.0 * this.struggle * this.burstDir * mob * dt);
      }
    } else {
      const liftAccel = 3.2 * this.struggle * mob;
      if (!pinned?.has(doll.chest) || doll.chest.w >= 0.05) {
        doll.chest.v.y += (liftAccel + tremor * mob) * dt;
      }
      if (!pinned?.has(doll.hips) || doll.hips.w >= 0.05) {
        doll.hips.v.y += liftAccel * 0.65 * dt;
      }
      const twist = 1.4 * this.struggle * this.burstDir * mob;
      if (!pinned?.has(doll.chest)) {
        doll.chest.v.addScaledVector(doll.right, twist * dt);
      }
      if (this.groundReach < 0.08) {
        for (const [side, dir] of [['left', 1], ['right', -1]]) {
          const knee = doll[side + 'Knee'], ankle = doll[side + 'Ankle'];
          if (!knee || !ankle || pinned?.has(knee) || pinned?.has(ankle)) continue;
          const phase = Math.sin(this.age * 7.5 + (dir > 0 ? 0 : Math.PI));
          const tuck = Math.max(0, phase * dir * this.burstDir) * this.struggle;
          const extend = Math.max(0, -phase * dir * this.burstDir) * this.struggle;
          if (tuck > 0) {
            knee.v.addScaledVector(doll.front, 4.6 * tuck * dt);
            knee.v.y += 3.9 * tuck * dt;
            ankle.v.y += 0.9 * tuck * dt;
          } else if (extend > 0) {
            ankle.v.y -= 2.4 * extend * dt;
          }
        }
      }
    }
  }

  applyPose(pose, doll, dt) {
    const inverted = doll.up.y < -0.15;
    let pitchAdd = 0.10 * this.headLoom;
    let yawAdd = 0.12 * this.burstDir * this.headLoom;
    if (this.headDroop > 0.01 && !doll.onFloor && !inverted) {
      pitchAdd += 0.42 * this.headDroop;
    }
    if (this.groundReach > 0.04 && !inverted) {
      pitchAdd += 0.26 * this.groundReach;
    }
    // Preemptive looming head/gaze reaction
    if (this.loom > 0.04 && !this.touchCue && !doll.onFloor) {
      const lp = this.loomPart;
      if (lp === 'hips' || lp === 'chest' || lp?.endsWith('Knee') || lp?.endsWith('Ankle')) {
        pitchAdd += 0.16 * this.loom;
        pose.gaze.y = clamp(Math.max(pose.gaze.y ?? 0, 0.42 * this.loom), -1, 1);
      }
    }
    // Sharp startle head jerk on touchCue (peaks at Stage 1 ~30-70ms) or micro-shudder
    let touchBlink = 0;
    if (this.touchCue) {
      const cue = this.touchCue;
      const u = clamp(cue.age / cue.dur);
      const snap = u < 0.10 ? (u / 0.10) : Math.pow(1 - (u - 0.10) / 0.90, 1.7);
      const vib = Math.sin(cue.age * 46) * 0.05 * Math.pow(1 - u, 2);
      if (cue.part === 'head') {
        yawAdd += 0.28 * cue.dir * snap + vib;
        pitchAdd += 0.16 * snap;
      } else if (cue.part === 'hips' || cue.part === 'chest') {
        yawAdd += 0.18 * cue.dir * snap + vib;
        pitchAdd += 0.22 * snap;
      } else {
        const s = cue.part.startsWith('left') ? 1 : -1;
        yawAdd += 0.22 * s * snap + vib;
        pitchAdd += 0.14 * snap;
      }
      touchBlink = u < 0.26 ? 0.94 * Math.sin((u / 0.26) * Math.PI) : 0;
    }
    if (this.shudderAge < 0.24) {
      const sEnv = Math.sin(Math.PI * (this.shudderAge / 0.24));
      yawAdd += Math.sin(this.shudderAge * 48) * 0.07 * sEnv;
      touchBlink = Math.max(touchBlink, 0.72 * sEnv);
    }

    // Post-startle aftermath head/gaze/exhale choreography
    let afterExhale = 0;
    if (this.aftermath && !this.touchCue && !doll.onFloor) {
      const af = this.aftermath;
      const tailStart = Math.max(0.8, af.dur - 0.75);
      if (af.age < tailStart) {
        const u = clamp(af.age / tailStart);
        const k = Math.sin(Math.min(1, u * 2.5) * Math.PI * 0.5) * (1 - 0.3 * u) * af.intensity;
        if (af.kind === 'moro' && !inverted) {
          // Look down checking height above ground after sudden liftoff
          pitchAdd += 0.26 * k;
          pose.gaze.y = clamp(Math.max(pose.gaze.y ?? 0, 0.48 * k), -1, 1);
        } else if (af.kind === 'touch') {
          // Wary side-glance / shy check after being poked
          const sideDir = af.part.startsWith('left') ? 1 : af.part.startsWith('right') ? -1 : af.dir;
          yawAdd += 0.16 * sideDir * k;
          pitchAdd += (af.part === 'head' ? 0.08 : 0.15) * k;
          if (af.part !== 'head') pose.gaze.y = clamp(Math.max(pose.gaze.y ?? 0, 0.30 * k), -1, 1);
        }
      } else {
        // Relief exhale + slow blink
        const eu = clamp((af.age - tailStart) / Math.max(0.2, af.dur - tailStart));
        afterExhale = Math.sin(Math.PI * eu) * af.intensity;
        touchBlink = Math.max(touchBlink, 0.55 * afterExhale);
      }
    }

    // Preserve the neck direction solved by SuspendedAttention. The torso
    // can be upside down. Limit only the local additions, including when
    // a reflex ends or another target replaces the head mid-hover.
    if (doll.pinnedNodes?.has(doll.head)) {
      this.neckPitch = this.neckTurn = 0;
    } else {
      // Keep the horizon in view when pulled backwards. On touchdown,
      // unwind the downward look with the same rate limit as in flight.
      if (doll.onFloor) {
        pitchAdd = doll.balance?.active && doll.standing ? clamp(doll.front.y * .38, -.14, .22) : 0;
        yawAdd = 0;
      }
      this.neckPitch += clamp(pitchAdd - this.neckPitch, -3 * dt, 3 * dt);
      this.neckTurn += clamp(yawAdd - this.neckTurn, -4 * dt, 4 * dt);
      pose.headYaw += this.neckTurn;
      pose.neckYaw = clamp(pose.neckYaw + this.neckTurn, -0.85, 0.85);
    }
    if (this.neckPitch) {
      const pitch = this.neckPitch * ease((pose.head[1] - 0.148) / 0.10);
      pose.headPitch += pitch;
      const neck = new Vector3(...pose.neck);
      const axis = doll.right.clone().applyAxisAngle(doll.up, pose.neckYaw);
      pose.head = new Vector3(...pose.head).sub(neck).applyAxisAngle(axis, pitch).add(neck).toArray();
    }
    pose.gaze.blink = Math.max(
      pose.gaze.blink,
      clamp(0.48 * this.fatigue * (1 - 0.5 * this.struggle) + 0.22 * this.struggle + 0.18 * this.loom),
      touchBlink,
    );
    if (this.groundReach > 0.05 && !inverted) {
      pose.gaze.y = clamp(Math.max(pose.gaze.y ?? 0, 0.58 * this.groundReach), -1, 1);
    }
    pose.expression.surprise = Math.max(
      pose.expression.surprise ?? 0,
      clamp(0.78 * this.flinch + 0.45 * this.floorBrace + 0.35 * this.loom),
    );
    pose.expression.oh = Math.max(
      pose.expression.oh ?? 0,
      clamp((0.18 + 0.32 * this.fatigue) * this.breath + 0.62 * this.flinch + 0.18 * this.loom + 0.34 * afterExhale),
    );
    pose.expression.pain = Math.max(
      pose.expression.pain ?? 0,
      clamp(0.28 * this.struggle + 0.14 * this.fatigue + 0.25 * this.floorBrace + 0.42 * this.flinch),
    );
    pose.exertion = this.snapshot();
  }

  // Keep grounded anchored poses alive without moving any pinned joint
  applyStandingPose(pose, body, pinned = null) {
    const headPinned = !!pinned?.has('head');
    // Contact with the floor can happen while still inverted. A rigid
    // pose already carries the torso's world rotation in these channels.
    const offset = (angle, add, lo, hi) => pose.rigid
      ? (angle ?? 0) + clamp(add, lo, hi) : clamp((angle ?? 0) + add, lo, hi);
    let pitchAdd = headPinned ? 0 : 0.025 * Math.sin(this.breathPhase);
    let yawAdd = headPinned ? 0 : 0.042 * Math.sin(this.age * 0.85);
    let touchBlink = 0;
    if (!headPinned) {
      pose.roll = offset(pose.roll, 0.018 * Math.sin(this.age * 0.65), -0.45, 0.45);
    }

    if (!headPinned) {
      pitchAdd += 0.08 * this.headLoom;
      yawAdd += 0.10 * this.burstDir * this.headLoom;
    }
    if (this.loom > 0.04 && !this.touchCue) {
      const lp = this.loomPart;
      if (lp === 'hips' || lp === 'chest' || lp?.endsWith('Knee') || lp?.endsWith('Ankle')) {
        pitchAdd += 0.14 * this.loom;
        pose.gaze.y = clamp(Math.max(pose.gaze.y ?? 0, 0.38 * this.loom), -1, 1);
      }
    }

    if (this.touchCue) {
      const cue = this.touchCue;
      const u = clamp(cue.age / cue.dur);
      const snap = u < 0.10 ? (u / 0.10) : Math.pow(1 - (u - 0.10) / 0.90, 1.7);
      const vib = Math.sin(cue.age * 46) * 0.045 * Math.pow(1 - u, 2);
      if (cue.part === 'head') {
        yawAdd += 0.24 * cue.dir * snap + vib;
        pitchAdd += 0.14 * snap;
      } else if (cue.part === 'hips' || cue.part === 'chest') {
        yawAdd += 0.16 * cue.dir * snap + vib;
        pitchAdd += 0.18 * snap;
      } else {
        const s = cue.part.startsWith('left') ? 1 : -1;
        yawAdd += 0.20 * s * snap + vib;
        pitchAdd += 0.12 * snap;
      }
      touchBlink = u < 0.26 ? 0.92 * Math.sin((u / 0.26) * Math.PI) : 0;
    }

    const pet = body.petWeight ?? 0;
    if (pet > 0.01) {
      pose.roll = offset(pose.roll, (body.petSide ?? 0) * 0.14 * pet, -0.45, 0.45);
      pitchAdd -= 0.06 * pet;
      pose.gaze.blink = Math.max(pose.gaze.blink, 0.68 * pet);
      pose.gaze.pet = pet;
    }

    if (yawAdd) pose.headYaw = offset(pose.headYaw, yawAdd, -0.85, 0.85);
    if (pitchAdd) pose.headPitch = offset(pose.headPitch, pitchAdd, -0.65, 0.85);
    if (touchBlink > 0) pose.gaze.blink = Math.max(pose.gaze.blink, touchBlink);

    pose.expression.surprise = Math.max(
      pose.expression.surprise ?? 0,
      clamp(0.72 * this.flinch + 0.30 * this.loom),
    );
    pose.expression.oh = Math.max(
      pose.expression.oh ?? 0,
      clamp(0.14 * this.breath + 0.55 * this.flinch + 0.14 * this.loom),
    );
    pose.expression.pain = Math.max(
      pose.expression.pain ?? 0,
      clamp(0.35 * this.flinch),
    );
    pose.exertion = this.snapshot();
  }

  snapshot() {
    return {
      fatigue: this.fatigue,
      struggle: this.struggle,
      breath: this.breath,
      headDroop: this.headDroop,
      groundReach: this.groundReach,
      floorBrace: this.floorBrace,
      flinch: this.flinch,
      squeeze: this.squeeze,
      ankleCross: this.ankleCross,
      loom: this.loom,
      moro: this.moro,
      moroOpen: this.moroOpen,
      wristGuard: this.wristGuard,
      gravityLoad: this.gravityLoad,
      gravitySag: this.gravitySag,
      impactShock: this.impactShock,
      aftermath: this.aftermath ? {
        kind: this.aftermath.kind,
        phase: this.aftermath.age >= Math.max(0.8, this.aftermath.dur - 0.75) ? 'exhale' : 'guard',
        weight: clamp(1 - this.aftermath.age / this.aftermath.dur) * this.aftermath.intensity,
        streak: this.aftermath.streak,
      } : null,
      posture: this.posture,
    };
  }
}
