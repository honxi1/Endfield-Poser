import {add, clamp, dot, flat, length, mix, mul, rotate, sub} from '../model/math.mjs';
import {sides, sign} from './stride.mjs';
import {standardRig} from '../model/rig.mjs';

export const palmHeight = .040;

export function palmTarget(r, side) {
  const s = sign(side);
  // The no-catch trajectory may pivot away from this initial bearing.
  return add(r.center,rotate([s*(r.back ? .288 : .233),palmHeight,
    (r.back ? -.88 : .68)+(s===r.first ? .014 : -.014)],r.catchHeading ?? r.heading));
}

// Time budget for the first catch, not a prediction of contact force.
// Approximate the trunk by a point above the pelvis. A grounded shoe ahead
// of this point can brake the descent, especially if its knee is flexed.
function timeToGround(p, offset, toward, r) {
  const trunk = mix(p.hips,p.chest,.4);
  let brake = 0;
  for (const side of sides) {
    const foot = r.feet[side];
    const planted = clamp(1-(foot.position[1]-.082)/.045);
    const toe = dot(rotate([0,0,1],foot.yaw),toward);
    const edge = dot(sub(foot.position,trunk),toward)+.06+.10*Math.max(0,toe);
    const support = clamp((edge+.12)/.26);
    const bend = length(flat(sub(p[side+'Knee'],mix(p[side+'Hip'],foot.position,.5))));
    brake += planted*support*(.045+.035*clamp(bend/.2));
  }
  // Offset is a displacement in metres. Excess travel and an already
  // falling hip shorten the window. Only part of hip speed carries into
  // the trunk while the planted leg still absorbs the initial compression.
  const pull = Math.max(0,length(flat(offset))-.95)+Math.max(0,-offset[1])*.6;
  const down = .4*r.dropSpeed + .8*pull + .16*dot(r.velocity,toward);
  const height = Math.max(0,trunk[1]-.16);
  return clamp((Math.sqrt(down*down+2*9.81*height)-down)/9.81+brake,.18,.65);
}

function timeToPalm(body, offset, toward, r, side) {
  const hand = r.hands[side];
  const contact = palmTarget(r,side);
  // Drift during the first part of the reaction. Moving away from the
  // contact costs time even if the wrist is already low.
  const coast = add(hand.position,mul(hand.velocity,.05));
  const travel = length(sub(contact,coast));
  const held = body.grip?.part === side+'Hand' && !body.grip.released;
  const tether = held ? .16*(1-.6*clamp(-offset[1]/.45)) : 0;
  // A trailing shoulder must turn into the fall. Reaching behind the
  // torso also takes longer. These delays are controller approximations.
  const behind = dot(sub(body.pose.chest,body.pose[side+'Shoulder']),toward);
  const react = .08 + (r.back ? .055 : 0) + .4*Math.max(0,behind);
  // Median of the six 200 ms wrist approach speeds in CMU 90_16–18.
  // This is an estimate for reaching a point, not a measured impact time.
  return {start:react+tether,arrival:react+tether+travel/3.545};
}

export function planSupport(body, offset, r) {
  // Normalize before projecting so a downward tug has no preferred foot
  // or shoulder, even if its horizontal component contains a little noise.
  const toward = mul(flat(offset),1/Math.max(1e-6,length(offset)));
  const deadline = timeToGround(body.pose,offset,toward,r);
  const palms = {}, arrival = {}, start = {};
  let pitch = 0;
  for (const side of sides) {
    const arm = timeToPalm(body,offset,toward,r,side);
    start[side] = arm.start;
    arrival[side] = arm.arrival;
    // The old brace assumes the full length of the reference arm. Budget
    // at most 20 degrees of extra pitch about the hip-to-shoulder lever.
    const shortfall = Math.max(0,standardRig[side].arm+r.kneelLift-r.rig[side].arm);
    const angle = Math.asin(clamp(shortfall/.42));
    palms[side] = arrival[side] <= deadline && angle <= Math.PI/9;
    if (palms[side]) pitch = Math.max(pitch,angle);
  }
  const kind = palms.left && palms.right ? 'pair' : palms.left || palms.right ? 'single' : 'none';
  return {kind,palms,deadline,arrival,start,pitch};
}
