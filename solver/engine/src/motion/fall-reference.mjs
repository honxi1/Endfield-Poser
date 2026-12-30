// CMU Graphics Lab Motion Capture Database, subject 140 (NSF EIA-0196217).
// 100 ms samples centred on fastest knee lift. Distances are cumulative
// horizontal pelvis travel in mm. Pitch is the angle from vertical in degrees.
// Historical reference: npc-runtime 565c2b3, tools/cmu/measure.py and docs/fall-recovery.md.
const prone = {
  travel:[0,33,76,133,217,320,433,514,557],
  pitch:[71,67,65,65,68,74,75,73,72],
};
const pivot = {
  travel:[0,43,97,167,254,338,390,418,431],
  pitch:[77,73,72,72,73,72,72,71,69],
};
const side = {
  travel:[0,18,40,68,110,163,199,223,242],
  pitch:[9,15,17,14,7,1,4,4,8],
};
const supine = {
  travel:[0,13,24,47,79,120,165,207,248],
  pitch:[12,17,18,15,11,7,7,7,9],
};

export function riseProfile(r) {
  if (r.seated) return r.back ? supine : side;
  return r.plan.kind === 'pair' ? prone : pivot;
}

// C1 interpolation with a stationary start/end and no overshoot on extrema.
function slope(x,y) { return x*y > 0 ? 2*x*y/(x+y) : 0; }
function sample(a,u) {
  const last=a.length-1;
  if (u<=0) return a[0];
  if (u>=last) return a[last];
  const i=Math.floor(u), f=u-i, gap=a[i+1]-a[i];
  const left=i===0 ? 0 : slope(a[i]-a[i-1],gap);
  const right=i===last-1 ? 0 : slope(gap,a[i+2]-a[i+1]);
  return a[i]+gap*f*f*(3-2*f)+f*(1-f)*((1-f)*left-f*right);
}

// CMU 140_08, 140_04 and 140_02. Sampled every 24 frames, starting
// at frames 354, 540 and 324 respectively. See measure.py --rise-detail.
// Heights, shoulder difference and wrist offsets from the same shoulder
// are centimetres. Twist is in degrees. The right arm supports the rise
// in the seated examples. Mirror the entire transfer, not individual keys.
const seatedBack={
  height:[0,1,5,11,15,19,23,20,26,41,57,70,78],
  shoulder:[0,-1,-2,-3,0,9,15,14,11,6,1,-2,-3],
  twist:[-8,-6,-2,-5,-18,-28,-46,-48,-37,-23,-10,-1,0],
  freeY:[-45,-47,-51,-54,-51,-25,-12,-15,-20,-28,-41,-47,-50],
  freeZ:[2,-8,-7,-10,6,35,43,46,43,30,11,-3,-5],
  propZ:[-7,-13,-15,-14,-16,-21,-29,-33,-21,-5,3,3,-1],
};
const seatedSide={
  height:[0,1,7,12,14,20,27,23,31,50,67,75,78],
  shoulder:[-1,-2,-2,-2,-1,8,15,13,9,5,3,5,3],
  twist:[4,3,5,8,2,-8,-28,-32,-26,-18,-11,-1,1],
  freeY:[-43,-47,-53,-56,-55,-42,-23,-23,-32,-40,-43,-44,-43],
  freeZ:[4,-6,-8,-6,-8,10,24,36,32,17,-2,-19,-29],
  propZ:[4,-7,-10,-8,-12,-18,-25,-29,-24,-22,-21,-13,-1],
};
const faceDown={
  height:[0,7,10,10,10,9,11,10,14,33,48,56,58],
  shoulder:[-1,-1,-6,-13,-8,-4,-1,-1,-2,-1,-1,1,0],
  twist:[-2,0,-2,-12,-13,-3,5,6,3,2,-1,1,4],
};

export function riseDetail(entry,u) {
  const a=entry==='front' ? faceDown : entry==='side' ? seatedSide : seatedBack;
  // The prone controller already raises the body to a kneel. Start the
  // extension curve from that plateau, not from the first push on the palms.
  const start=a===faceDown ? a.height[3] : 0;
  const detail={
    height:Math.max(0,sample(a.height,u)-start)/(a.height.at(-1)-start),
    shoulder:sample(a.shoulder,u)*.01,
    twist:sample(a.twist,u)*Math.PI/180,
  };
  if (a!==faceDown) {
    detail.freeY=sample(a.freeY,u)*.01;
    detail.freeZ=sample(a.freeZ,u)*.01;
    detail.propZ=sample(a.propZ,u)*.01;
  }
  return detail;
}

export function transferAt(profile,t) {
  // Align to the first tucked foot, not to the beginning of the source file.
  const u=(t-.95)*10;
  return {progress:sample(profile.travel,u)/profile.travel[8],
    pitch:(sample(profile.pitch,u)-profile.pitch[0])*Math.PI/180};
}
