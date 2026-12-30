import {add, sub, mul, mix, length, rotate, ease} from '../model/math.mjs';
import {standardRig} from '../model/rig.mjs';

const phase = (a,b,t) => ease((t-a)/(b-a));
const arc = (t,a,b,c,d) => phase(a,b,t)-phase(c,d,t);

// Integral of a linear ramp. Slow the leg-transfer clock to a stop after
// impact, then smoothly rejoin the seated rise without repeating the impact.
function ramp(t) {
  return t <= 0 ? 0 : t >= .46 ? t-.23 : t*t/.92;
}

// CMU 90_18: hips bottom out before the shoulders (~.26 s); the wrists
// rebound and the legs settle later. 140_08: chin, shoulders, then trunk.
// The two takes are independent. Only the time spent down is authored.
export function supineMotion(age) {
  return {
    age,
    phase:age-ramp(age-.55)+ramp(age-1.95),
    back:arc(age,.39,.87,1.82,2.60),
    head:arc(age,.54,1.01,1.61,2.38),
    pelvis:arc(age,.31,.88,2.05,2.77),
    curl:arc(age,1.62,2.12,2.12,2.66),
  };
}

// Measure spread from the pelvis, including on oblique entries where the
// hip travels across the original stance. Fold one leg before the other.
export function extendLeg(r,foot,s,hips) {
  const lead = s === r.first;
  const t = r.supine.age;
  const spread = lead ? arc(t,.29,1.02,1.50,2.49) : arc(t,.22,.92,1.93,2.79);
  if (!spread) return;
  const side = s > 0 ? 'left' : 'right';
  const scale = r.rig[side].leg/standardRig[side].leg;
  const heel = add(hips,rotate([s*(.096+(lead ? .164 : .204)*scale),0,(lead ? .823 : .83)*scale],r.heading));
  heel[1] = .082;
  foot.position = mix(foot.position,heel,spread);
  foot.pitch -= (lead ? 1.10 : 1.24)*spread;
  foot.yaw += s*.24*spread;
}

function direction(a,b,w,radius) {
  const v = mix(a,b,w);
  const d = length(v);
  return d < 1e-8 ? a : mul(v,radius/d);
}

// Hands which missed the floor cannot act as anchors. Rotate the two links
// separately: elbows drop out beside the ribs, then forearms settle under
// their own momentum. A wrist-only IK target flips the elbow at this bend.
export function relaxArm(r,s,shoulder,elbow,hand) {
  const lead = s === r.first;
  const t = r.supine.age;
  const w = arc(t,.30,.72,lead ? 1.91 : 2.13,lead ? 2.53 : 2.67);
  if (!w) return [elbow,hand];
  const rebound = lead ? arc(t,.49,.80,.80,1.16) : arc(t,.56,.94,.94,1.39);
  const curl = r.supine.curl;
  const elbowY = .055 + .035*rebound + (lead ? .12 : 0)*curl;
  const tuck = lead ? 0 : phase(1.84,2.38,t);
  const arm = rotate([s*(lead ? .154 : .18-.105*tuck),elbowY-shoulder[1],.212-.178*tuck],r.heading);
  const limb = r.rig[s > 0 ? 'left' : 'right'];
  const upper = direction(sub(elbow,shoulder),arm,w,limb.upper);
  // Roll onto the trailing elbow. Constrain its height on the upper-arm
  // sphere, without stretching the bone or pinning the wrist to the floor.
  const floor = Math.min(limb.upper,.048-shoulder[1]);
  if (upper[1] < floor) {
    const h = Math.sqrt(limb.upper**2-floor**2);
    const d = Math.hypot(upper[0],upper[2]);
    const [x,,z] = d > 1e-8 ? mul(upper,h/d) : rotate([s*h,0,0],r.heading);
    upper[0]=x; upper[1]=floor; upper[2]=z;
  }
  const mid = add(shoulder,upper);
  const lift = (lead ? .18 : .138)*rebound + (lead ? .16 : .016)*curl;
  const fold = phase(.58,1.23,t) - phase(1.78,2.37,t);
  const forearm = rotate([s*(.205-.047*rebound),.035+lift,.15-(lead ? .325 : .26)*fold],r.heading);
  const end = add(mid,direction(sub(hand,elbow),forearm,w,limb.fore));
  return [mid,end];
}
