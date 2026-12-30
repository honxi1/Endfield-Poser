import {HZ} from '../model/time.mjs';
import {add, mul, sub, mix, flat, length, rotate, lerp, ease, delta, approach, dot, clamp, limit} from '../model/math.mjs';
import {planSupport, palmTarget, palmHeight} from './fall-plan.mjs';
import {riseProfile, transferAt} from './fall-reference.mjs';
import {supineMotion, extendLeg} from './supine.mjs';
import {sides, sign} from './stride.mjs';
import {heel} from './guided-walk.mjs';
import {standardRig} from '../model/rig.mjs';

const phase = (a,b,t) => ease((t-a)/(b-a));
const floorOffset = .082;
// Shared anchors for both feet and the pelvis on the seated path.
const heelContact = 1.50, seatedRest = -.520, seatedStand = -.377;
export {palmHeight};

// The hip and planted ankle fix a circle of possible knee positions.
// Rotate on that circle to clear the ground, preserving both bone lengths.
export function clearKnee(hip,knee,ankle,side,yaw) {
  const floor = .067, band = .012;
  if (knee[1] >= floor+band) return knee;
  const span = sub(ankle,hip);
  const axis = mul(span,1/Math.max(1e-9,length(span)));
  const horizontal = Math.hypot(axis[0],axis[2]);
  if (horizontal < 1e-8) return knee;
  const center = add(hip,mul(axis,dot(sub(knee,hip),axis)));
  const offset = sub(knee,center);
  const radius = length(offset);
  if (radius < 1e-8) return knee;
  const across = [axis[2]/horizontal,0,-axis[0]/horizontal];
  const up = [-axis[0]*axis[1]/horizontal,horizontal,-axis[2]*axis[1]/horizontal];
  const height = Math.max(knee[1],floor)+Math.max(0,band-Math.abs(knee[1]-floor))**2/(4*band);
  const lift = clamp((height-center[1])/horizontal,-radius,radius);
  const lateral = dot(across,offset);
  const direction = Math.abs(lateral)>1e-8 ? lateral : dot(rotate([sign(side),0,0],yaw),across);
  const width = Math.sqrt(Math.max(0,radius*radius-lift*lift));
  return add(add(center,mul(up,lift)),mul(across,direction<0 ? -width : width));
}

// The ankle can be high even when a pitched shoe is resting on the ball
// of the foot. Only the remaining clearance belongs to the incoming swing.
function supportHeight(pitch) {
  const c = Math.cos(pitch), s = Math.sin(pitch);
  return Math.max(floorOffset,.076*c+.178*s,floorOffset*c+.161*s);
}

// Stride updates positions in place during recovery. Snapshot each vector
// independently so the initial contact remains fixed for the entire fall.
function snapshotFeet(stride) {
  const result = {};
  for (const side of sides) {
    // Support timing and foot order use the stance anchors. Only the
    // incoming pose needs the heel roll around the planted toe.
    const foot = stride.feet[side], rolled = heel(stride,side);
    const clearance = Math.max(0,foot.position[1]-supportHeight(foot.pitch));
    result[side] = {...foot,position:[...foot.position],clearance};
    if (rolled!==foot) result[side].roll = rolled;
  }
  return result;
}

// Preserve the last stance and the direction of the impulse. A pull from
// behind is caught in a seated position rather than spinning through a half turn.
export function planCatch(body, offset) {
  const pull = flat(offset);
  const angle = length(pull) < .1 ? 0 : delta(body.yaw, Math.atan2(pull[0],pull[2]));
  const back = Math.abs(angle) > Math.PI*.60;
  const turn = back ? delta(body.yaw, body.yaw + angle + Math.PI) : angle;
  const heading = body.yaw + turn;
  const first = Math.abs(Math.sin(angle)) > .16 ? Math.sign(Math.sin(angle)) :
    body.grip?.part === 'rightHand' ? -1 : 1;
  const feet = snapshotFeet(body.stride);
  // Finish the airborne foot first, even just after toe-off or just before
  // touchdown. Only use the pull direction when both shoes support equally.
  const leading = Math.sign(feet.left.clearance-feet.right.clearance) || first;
  // Carry the entry tangent instead of braking the root and retracting a
  // pulled wrist on the same tick. Sample in world space before dropping grip.
  const p = body.pose, previous = body.previousPose ?? p;
  const speed = key => mul(sub(p[key],previous[key]),HZ);
  const hands = {};
  for (const side of sides) {
    const key = side+'Hand';
    hands[side] = {position:p[key],velocity:limit(speed(key),5.5)};
  }
  const intensity = clamp(.76+.28*(length(pull)-.72)+.07*length(body.velocity),.7,1);
  const rig = body.rig ?? standardRig;
  // A long thigh needs a higher kneel. Allow for the extra vertical reach
  // and the shorter shin as the leading ankle passes under the pelvis.
  const kneelLift = back ? 0 : Math.max(0,...sides.map(side=>
    rig[side].thigh-standardRig[side].thigh+.5*(standardRig[side].shin-rig[side].shin)));
  const r = {rig, kneelLift, start:body.time, center:body.position, lean:body.lean, tilt:body.tilt, yaw:body.yaw,
    turn, heading, catchHeading:heading, back, first, leading, feet, shift:body.stride.shift, swing:body.stride.swing,
    lift:body.stride.lift, bend:0, brace:0, hands, intensity,
    velocity:[...body.velocity], dropSpeed:clamp(-speed('hips')[1],-.3,1.85),
    compression:body.compression, leanSpeed:clamp(HZ*(p.lean-previous.lean),-2,2),
    tiltSpeed:clamp(HZ*(p.roll-previous.roll),-2,2), lateral:Math.abs(Math.sin(turn))};
  r.plan = planSupport(body,offset,r);
  // With no timely palm, a lateral pull takes the outside hip down. Keep
  // the legs across the direction of travel instead of pivoting face first.
  r.seated = back || (r.plan.kind === 'none' && Math.abs(angle)>Math.PI*.30);
  r.path = heading;
  if (r.seated && !back) {
    r.path = heading-Math.sign(turn)*Math.PI;
    r.turn = delta(r.yaw,r.path)*.45;
    r.heading = r.yaw+r.turn;
  }
  r.profile = riseProfile(r);
  return r;
}

// Hermite initial tangent term. Its position and velocity both vanish at end.
const carry = (t,end) => t*clamp(1-t/end)**2;
const pulse = (t,start,peak,end) => phase(start,peak,t)-phase(peak,end,t);

// The estimated deadline ends the free reach. Weight absorption takes
// additional time. Bound the phase change to preserve foot and arm speeds.
function catchTime(r,t) {
  return t + clamp(.46-r.plan.deadline,-.065,.055)*pulse(t,.035,.545,1.09);
}

export function catchHand(r, side, t, shoulder, relaxed) {
  const s = sign(side), lead = s === r.first;
  const onset = r.plan.start[side];
  const lag = clamp(r.plan.arrival[side]-r.plan.deadline+.065,0,.1);
  const world = v => rotate(v,r.heading);
  const hand = r.hands[side];
  const coast = add(hand.position,mul(hand.velocity,carry(t,.17)));
  if (!r.plan.palms[side]) {
    // Free wrists never receive a floor target. In the rear slip (CMU
    // 90_18) both wrists rise past the elbows after the pelvis hits.
    const recoil = pulse(t,.50,.86,1.38);
    const clear = pulse(t,1.015,1.48,2.03);
    let flung = add(shoulder,world(r.seated
      ? [s*(.22+.10*clear),-.19+.33*recoil+(lead ? .319 : .18)*clear,.23+.11*recoil+(lead ? .145*clear : 0)]
      : [s*(.22+.11*clear),-.16+.10*recoil+(lead ? .18 : .095)*clear,.28+(lead ? .134 : .04)*clear]));
    if (r.supine && lead) {
      // Let the elbow stay soft as the hand counterbalances the roll.
      const reach = mul(sub(flung,shoulder),r.rig[side].arm/standardRig[side].arm);
      flung = add(shoulder,reach);
    } else if (r.supine) {
      // As one knee folds, bring the other arm alongside the hip. The
      // earlier missed catch must not suddenly become a locked palm.
      const reach = phase(1.04,1.62,t);
      const low = add(shoulder,world([s*.17,-.37-.15*reach,-.06-.11*reach]));
      low[1] = Math.max(low[1],.105);
      const hold = phase(1.86,2.46,r.supine.age)*(1-phase(1.60,2.14,t));
      flung = mix(flung,low,hold);
    }
    const protect = mix(coast,flung,phase(onset,.48+lag,t));
    return mix(protect,relaxed,phase(1.78,2.54,t));
  }
  const intercept = add(shoulder,world([s*(.13+.05*r.lateral),-.31,r.back ? -.31 : .345]));
  const reach = mix(coast,intercept,phase(onset,Math.max(onset+.14,.245+lag),t));
  const contact = palmTarget(r,side);
  const target = mix(reach,contact,phase(Math.max(onset,.17+lag),.48+lag,t));
  // The free arm counterbalances. The opposite hand keeps the floor until
  // the first foot has weight. Lift fingers before sweeping the arm inwards.
  const off = r.back ? (lead ? 1.18 : 1.30)
    : (lead || r.plan.kind==='single' ? 1.56 : 1.32);
  const free = phase(off,off+.19,t);
  const rise = phase(off+.04,off+.46,t);
  const clear = lead ? pulse(t,1.26,1.59,2.11) : 0;
  const air = add(shoulder,world([s*(r.back ? .23+.16*clear : .14-.115*clear),
    -.23+(r.back ? 0 : .075*clear),r.back ? .31 : .28+.12*clear]));
  const arc = mix(air,relaxed,phase(1.89+(lead ? 0 : .09),2.61,t));
  const wrist = mix(target,arc,rise);
  wrist[1] += .073*free*(1-rise);
  // Swing around the raised thigh. The seated elbow must clear the knee
  // before the hand can come forward for counterbalance.
  if (lead && r.back) return add(wrist,world(mul([s*.202,.362,0],pulse(t,1.16,1.52,1.96))));
  if (lead) return add(wrist,world(mul([-s*.145,.104,.012],pulse(t,1.59,1.77,2.06))));
  return wrist;
}

// The new stance may be nearly perpendicular to the previous step. Reserve
// enough lateral space for the toes as each shoe swivels past its neighbour.
function separateShoes({left, right}, heading, leftLift, rightLift) {
  const lateral = rotate([1,0,0],heading);
  const gap = dot(sub(left.position,right.position),lateral);
  const inward = a => Math.max(.156*a,-.06*a);
  const width = .163 + inward(Math.sin(heading-left.yaw)) + inward(Math.sin(right.yaw-heading));
  const adjust = Math.max(0,width-gap);
  if (!adjust) return;
  left.position = add(left.position,mul(lateral,adjust*leftLift));
  right.position = sub(right.position,mul(lateral,adjust*rightLift));
}

function placeFeet(body,r,t) {
  for (const side of sides) {
    const foot = body.stride.feet[side], initial = r.feet[side], s = sign(side);
    const lead = s === r.first;
    // Move only one shoe at a time, including the pivot into a lateral fall.
    const prepare = s === r.leading ? phase(0,.255,t) : phase(.255,.554,t);
    // Return to the original stance inputs as soon as the roll is over.
    const roll = prepare < 1 ? initial.roll : null;
    const start = roll ?? initial;
    // With the pelvis level with the heels, stop the first shoe in front
    // of the seat. Rock onto it only after that sole is on the floor.
    const step = r.seated ? (lead ? phase(1.15,heelContact,t) : phase(heelContact+.02,2.06,t)) :
      lead ? phase(1.15,1.55,t) : phase(1.86,2.27,t);
    const turn = Math.sin(prepare*Math.PI), swing = Math.sin(step*Math.PI);
    const yaw = r.heading+s*.09;
    const local = v => rotate(v,r.heading);
    const stance = add(r.center,local([s*(r.seated ? .145 : .112),floorOffset,r.seated ? 0 : -.146]));
    // Leave room for the first knee to fold during the seated rock.
    const z = r.seated ? (lead ? -.207 : -.413) : (lead ? .455 : .299);
    const end = add(r.center,local([s*(r.seated ? .137 : .117),floorOffset,z]));
    if (r.seated && !r.back) {
      // The torso has turned away from the path of the fall. Return the
      // extended heels in front of the new seat, not across the other hip.
      const adjust = sub(rotate([0,0,seatedStand],r.path),local([0,0,seatedStand]));
      for (const axis of [0,2]) {
        stance[axis] += adjust[axis]*phase(.41,.77,t);
        end[axis] += adjust[axis];
      }
    }
    const elevation = Math.min(.084,length(flat(sub(initial.position,stance)))*.53+.023*Math.abs(r.turn));
    foot.yaw = initial.yaw + delta(initial.yaw,yaw)*prepare;
    const tuck = r.seated ? 0 : phase(.27,.62,t)*(1-phase(0,.72,step));
    foot.pitch = lerp(start.pitch,0,prepare) + 1.08*tuck + .12*swing;
    const a = foot.pitch;
    // Roll about the ball of the foot. The forward step sweeps to the
    // outside of the bent knee instead of passing through the shin.
    const reach = .178*(1-Math.cos(a))+.076*Math.sin(a);
    const planted = add(stance,rotate([0,0,reach],yaw));
    foot.position = mix(mix(start.position,planted,prepare),end,step);
    const clearance = (r.seated ? .028 : .026)*swing + elevation*turn;
    // A rear slip rotates the incoming shoe again. Blend its clearance
    // from a flat sole, then add the roll once at the final pitch.
    const base = r.supine && roll ? floorOffset : supportHeight(a);
    foot.position[1] = base + initial.clearance*(1-prepare) + clearance;
    const out = r.seated ? .023*swing : lead ? -.055*pulse(t,1.14,1.38,1.55) : .044*swing;
    foot.position = add(foot.position,local([s*out,0,0]));
    if (r.supine) {
      extendLeg(r,foot,s,body.position);
      if (roll) foot.position[1] += supportHeight(foot.pitch)-floorOffset;
    }
  }
  if (t < .554) {
    // Share clearance through the double-support pivot, including the
    // instant both soles are down. Zero total lift is not zero clearance.
    const lead = 1-phase(.12,.405,t);
    const left = r.leading === 1 ? lead : 1-lead;
    separateShoes(body.stride.feet,body.yaw,left,1-left);
  }
}

export function recover(body,dt) {
  const r = body.recovery;
  // balance() can detect a fall inside a tick or release() between ticks.
  if (!r.started) {
    r.start = Math.min(r.start,body.time-dt);
    r.started = true;
  }
  const age = catchTime(r,body.time-r.start), back = r.seated;
  const missed = r.plan.kind === 'none';
  const downOnBack = r.supine = back && missed ? supineMotion(age) : null;
  const t = r.phase = downOnBack?.phase ?? age;
  const single = r.plan.kind === 'single';
  const supportSide = single ? (r.plan.palms.left ? 1 : -1) : r.first;
  const {progress,pitch} = transferAt(r.profile,t);
  const land = phase(.015,.624,t);
  const load = pulse(t,.455,.65,1.058);
  const push = back ? phase(heelContact,2.39,t) : phase(1.52,2.46,t);
  const settle = pulse(t,2.19,2.47,2.76);
  const down = land*(1-push);
  const gather = pulse(t,.72,1.095,1.518);
  const pivot = pulse(t,.967,1.407,1.77);
  // Abduct the leading thigh as the ankle tucks underneath. A straight
  // sagittal hinge here sends the knee through the chest or supporting arm.
  r.kneeOut = back ? .20*pulse(t,1.21,1.65,2.06) :
    .89*(phase(1.09,1.34,t)-phase(1.55,1.95,t));
  r.trailingOut = back ? .16*pulse(t,1.25,1.73,2.10) : 0;
  const shift = phase(1.268,1.91,t)-phase(2.15,2.52,t);
  const swing = Math.sin(Math.PI*push);
  const delay = carry(t,.24);
  // Let the arms and knees take the last part of the descent. The hips
  // rock back a little before the first foot comes through.
  const depth = back ? .838 : .49;
  const sink = (back ? depth : depth-r.kneelLift)*down + (back ? .005 : .009)*(load-down)
    - (back ? 0 : .022*pivot);
  r.bend = (sink + delay*r.dropSpeed + .014*settle)/depth;
  r.brace = land*(1-phase(1.49,2.33,t));
  // Transfer across the first bent leg using the measured pelvis travel
  // profile, scaled to the distance left in this stance.
  // Let the trunk curl first. Only the horizontal travel is delayed.
  const travel = back
    ? (seatedRest-.018)*phase(.018,.64,t)+.018*phase(.64,.95,t)
      +(seatedStand-seatedRest)*transferAt(r.profile,t-.44).progress
    : .201*phase(.015,.622,t)-.037*phase(.622,.95,t)+.122*progress+.091*phase(1.58,2.19,t);
  const start = add(r.center,mul(r.velocity,carry(t,back ? .46 : .33)));
  body.position = add(start,rotate([0,0,travel],r.path));
  if (back && !r.back) {
    // After a side roll the seated rock follows the new facing direction.
    // Both hips should approach their own heels without crossing the stance.
    const remaining = [0,0,(travel-seatedStand)*phase(.78,1.35,t)];
    body.position = add(body.position,sub(rotate(remaining,r.heading),rotate(remaining,r.path)));
  }
  body.yaw = r.yaw+r.turn*phase(0,.58,t);
  // Tuck the chin, absorb through the elbows, then look up before the
  // torso unrolls. A seated fall needs a forward rock to get over the heels.
  const tilt = phase(.015,.55,t)*(1-phase(back ? .96 : 1.54,back ? 1.845 : 2.57,t));
  const brace = back ? (missed ? -.63 : -.47) : (missed ? .90 : 1.39);
  const effort = back ? .56*pulse(t,1.29,1.87,2.52) : -.20*swing;
  // Retain pitch changes relative to the source stance. Limit extension
  // when a weight-bearing wrist must stay below a short avatar's shoulder.
  const pitchGain = back ? -.75 : missed ? 1 : single ? .63 : .43;
  const transfer = pitch*pitchGain*(1-phase(1.6,1.92,t));
  body.lean = r.lean*(1-land)+r.leanSpeed*delay + brace*tilt + transfer +
    (back ? -.11 : missed ? .32 : .133)*load + effort - .038*settle;
  // Keep the palm fixed in world space. A shorter supporting arm takes the
  // missing reach from trunk pitch and releases it as the wrist lifts.
  const braced = phase(.18,.55,t)*(1-phase(back ? 1.18 : 1.56,back ? 1.52 : 1.97,t));
  body.lean += (back ? -1 : 1)*r.plan.pitch*braced;
  const side = r.first;
  const lateral = r.seated && !r.back ? side*.34*pulse(t,.23,.728,1.63) : 0;
  // Keep the upper body over the opposite hip until the raised knee
  // clears the shoulder. Lean back over the planted foot as it takes weight.
  const rock = back ? -side*.16*pulse(t,1.07,1.54,1.98) : supportSide*.134*pivot;
  body.tilt = r.tilt*(1-land)+r.tiltSpeed*delay+side*((.105+.26*r.lateral)*pulse(t,.01,.29,.61)
    -.083*gather + .065*shift - .04*settle) + lateral + supportSide*.081*load + rock;
  const foot = pulse(t,.935,1.292,1.697);
  const chin = pulse(t,.486,.711,1.119);
  let head = back ? .39*tilt+.212*chin+.27*foot
    : -.507*tilt+.417*chin+.237*foot-.13*pulse(t,1.38,1.73,2.13);
  let look = .32*Math.sin(r.turn)*(1-land)+side*(.255*foot-.093*shift);
  if (downOnBack) {
    const {back,head:rest,curl} = downOnBack;
    body.lean = lerp(body.lean,-1.565,back);
    body.tilt = lerp(body.tilt,side*(.016-.16*curl),back);
    head = lerp(head,-.27,rest);
    look += side*(.15*rest-.26*curl);
  }
  body.nod = approach(body.nod,head,14,dt);
  body.look = approach(body.look,look,10,dt);
  body.reach = approach(body.reach,0,12,dt);
  body.guard = approach(body.guard,0,10,dt);
  body.compression = r.compression*(1-land);
  body.compressionSpeed = body.attentionWeight = 0;
  const stride = body.stride;
  stride.shift = r.shift*(1-land)+side*(-.038*gather+(back ? .043 : .08)*shift-.009*settle)
    + supportSide*(.016*load+.013*pivot);
  stride.swing = r.swing*(1-land);
  stride.lift = r.lift*(1-land);
  placeFeet(body,r,t);
  if (t >= 2.77) {
    stride.stanceYaw = stride.previousYaw = body.yaw;
    stride.previousSpeed = stride.lateral = stride.arm = stride.stepLengthSq = stride.trend = 0;
    body.recovery = null;
  }
}
