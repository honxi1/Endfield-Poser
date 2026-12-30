const plain = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const twistAxes = ['UpperArm', 'LowerArm', 'Hand', 'UpperLeg', 'LowerLeg', 'Foot'];

export const defaultJointLimits = Object.freeze({
  twist: Object.freeze({
    UpperArm: Object.freeze([-85, 95]),
    LowerArm: Object.freeze([-85, 85]),
    Hand: Object.freeze([-45, 45]),
    UpperLeg: Object.freeze([-45, 50]),
    LowerLeg: Object.freeze([-25, 25]),
    Foot: Object.freeze([-30, 30]),
  }),
  clavicle: Object.freeze({
    elevateMaxDeg: 22,
  }),
  physics: Object.freeze({
    kneePlaneDeg: 60,
    elbowCap: 0.00018,
  }),
});

export function resolveJointLimits(input) {
  if (input === 'host' || input === false) {
    return Object.freeze({enabled: false, mode: 'host'});
  }
  if (input == null || input === 'engine' || input === true) {
    return Object.freeze({
      enabled: true,
      mode: 'engine',
      twist: defaultJointLimits.twist,
      clavicle: defaultJointLimits.clavicle,
      physics: defaultJointLimits.physics,
    });
  }
  if (!plain(input)) return null;
  if (Object.isFrozen(input) && typeof input.enabled === 'boolean' &&
      (input.mode === 'engine' || input.mode === 'host')) return input;
  const {mode, twist, clavicle, physics, ...rest} = input;
  if (Object.keys(rest).length > 0) return null;
  if (mode === 'host') {
    if (twist !== undefined || clavicle !== undefined || physics !== undefined) return null;
    return Object.freeze({enabled: false, mode: 'host'});
  }
  if (mode !== undefined && mode !== 'engine') return null;

  const outTwist = {};
  if (twist !== undefined) {
    if (!plain(twist)) return null;
    for (const key of Object.keys(twist)) {
      if (!twistAxes.includes(key)) return null;
    }
  }
  for (const key of twistAxes) {
    const raw = twist?.[key];
    if (raw === undefined) {
      outTwist[key] = defaultJointLimits.twist[key];
      continue;
    }
    if (!Array.isArray(raw) || raw.length !== 2) return null;
    const [lo, hi] = raw;
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo < -180 || hi > 180 || lo > hi) return null;
    outTwist[key] = Object.freeze([lo, hi]);
  }

  let elevateMaxDeg = defaultJointLimits.clavicle.elevateMaxDeg;
  if (clavicle !== undefined) {
    if (!plain(clavicle)) return null;
    for (const key of Object.keys(clavicle)) {
      if (key !== 'elevateMaxDeg') return null;
    }
    if (clavicle.elevateMaxDeg !== undefined) {
      if (!Number.isFinite(clavicle.elevateMaxDeg) || clavicle.elevateMaxDeg < 0 || clavicle.elevateMaxDeg > 45) {
        return null;
      }
      elevateMaxDeg = clavicle.elevateMaxDeg;
    }
  }

  let kneePlaneDeg = defaultJointLimits.physics.kneePlaneDeg;
  let elbowCap = defaultJointLimits.physics.elbowCap;
  if (physics !== undefined) {
    if (!plain(physics)) return null;
    for (const key of Object.keys(physics)) {
      if (key !== 'kneePlaneDeg' && key !== 'elbowCap') return null;
    }
    if (physics.kneePlaneDeg !== undefined) {
      if (!Number.isFinite(physics.kneePlaneDeg) || physics.kneePlaneDeg < 0 || physics.kneePlaneDeg > 90) {
        return null;
      }
      kneePlaneDeg = physics.kneePlaneDeg;
    }
    if (physics.elbowCap !== undefined) {
      if (!Number.isFinite(physics.elbowCap) || physics.elbowCap < 0 || physics.elbowCap > 0.01) {
        return null;
      }
      elbowCap = physics.elbowCap;
    }
  }

  return Object.freeze({
    enabled: true,
    mode: 'engine',
    twist: Object.freeze(outTwist),
    clavicle: Object.freeze({elevateMaxDeg}),
    physics: Object.freeze({kneePlaneDeg, elbowCap}),
  });
}
