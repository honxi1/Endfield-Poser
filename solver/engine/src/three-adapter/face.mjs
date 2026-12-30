// GLTFLoader puts primitive extras on geometry. Vita's dictionary itself
// has numeric keys, but the per-primitive targetNames survive VRM retargeting.
function faceChannels(node) {
  const values = node.morphTargetInfluences;
  if (!values?.length) return null;
  const names = [];
  for (const [name, i] of Object.entries(node.morphTargetDictionary ?? {})) names[i] = name;
  const channels = [];
  for (let i = 0; i < values.length; i++) {
    const name = node.geometry?.userData?.targetNames?.[i] ?? node.userData?.targetNames?.[i] ?? names[i];
    if (typeof name !== 'string') continue;
    const key = name.split('Fcl_').at(-1);
    const group = key.slice(0, 3);
    if (!['ALL', 'BRW', 'EYE', 'MTH'].includes(group) || key[3] !== '_') continue;
    const writable = /^(BRW_(Joy|Angry|Fun|Sorrow|Surprised)|EYE_(Joy|Sorrow|Angry|Surprised)|MTH_(Up|Down|Angry|Fun|Joy|Sorrow|Surprised))$/.test(key);
    channels.push({i, key, group, writable, vowel: /^MTH_[AIUEO]$/.test(key)});
  }
  return channels.length ? {values, channels} : null;
}

const weight = x => Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0;

export async function bindFace(avatar) {
  const faces = new Map();
  avatar.group.traverse(node => {
    if (!node.morphTargetInfluences || faces.has(node.morphTargetInfluences)) return;
    const face = faceChannels(node);
    if (face) faces.set(face.values, face);
  });
  const edits = [];
  // Restore before avatar.update so an SDK channel with the exact same
  // value as our last edit can still become the new baseline.
  function restore() {
    for (const {values, i, before, after} of edits)
      if (values[i] === after) values[i] = before;
    edits.length = 0;
  }
  function applyFace(weights) {
    restore();
    if (!weights || !Object.keys(weights).length) return 0;
    const peaks = new Map();
    for (const {values, channels} of faces.values()) {
      // Share the remaining range per facial region. The SDK owns full
      // expressions, eyelids and vowels. Never scale down its own shapes.
      const used = {ALL: 0, BRW: 0, EYE: 0, MTH: 0};
      const demand = {BRW: 0, EYE: 0, MTH: 0};
      let talking = false;
      for (const {i, key, group, writable, vowel} of channels) {
        used[group] += weight(values[i]);
        if (vowel && values[i] > 0) talking = true;
        if (writable) demand[group] += weight(weights[key]);
      }
      if (talking) used.MTH = 1;
      for (const {i, key, group, writable} of channels) {
        if (!writable || !demand[group] || !Number.isFinite(values[i])) continue;
        const room = weight(1 - used.ALL - used[group]);
        const add = weight(weights[key]) * room / Math.max(1, demand[group]);
        if (!add) continue;
        const before = values[i];
        values[i] = weight(before + add);
        const after = values[i];
        edits.push({values, i, before, after});
        peaks.set(key, Math.max(peaks.get(key) ?? 0, after - before));
      }
    }
    // The same channels occur on all ten Vita face materials. Report each
    // actual morph once, independently of how many primitives share it.
    return [...peaks.values()].reduce((sum, value) => sum + value, 0);
  }
  applyFace.restore = restore;
  return applyFace;
}
