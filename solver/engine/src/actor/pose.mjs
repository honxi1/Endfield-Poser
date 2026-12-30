import {segment, add, sub, mul, mix, flat, length, lerp, ease, clamp, rotate, approach, chain, turnTowards} from '../model/math.mjs';
import {beckon} from '../behavior/beckon.mjs';
import {heel,coordinate} from '../motion/guided-walk.mjs';
import {naturalSwing} from '../motion/natural-swing.mjs';
import {sides, sign} from '../motion/stride.mjs';
import {relaxArm} from '../motion/supine.mjs';
import {fallExpression} from '../motion/fall-expression.mjs';
import {catchHand, clearKnee, palmHeight} from '../motion/recovery.mjs';
import {standardRig} from '../model/rig.mjs';
import {DT} from '../model/time.mjs';
import {gripOffset} from './balance.mjs';

// Blend into the reach limit over the last 25 mm without exceeding either bound.
const ceiling = (y, limit) => Math.min(y,limit)-Math.max(.025-Math.abs(y-limit),0)**2/.1;

// Organic inhale-fast, exhale-slow, brief-pause breathing in [-1, 1] (~3.1s period, 0 at t=0).
function breathCycle(t) {
  const u = (((t * 0.32 + 0.17) % 1) + 1) % 1;
  if (u < 0.34) return -1 + 2 * ease(u / 0.34);
  if (u < 0.84) return 1 - 2 * ease((u - 0.34) / 0.50);
  return -1;
}

// Slow contrapposto weight shift (~10.5s period, 0 at t=0, dwells softly left/right).
function weightShift(t) {
  const s = Math.sin(t * 0.60);
  return Math.tanh(s * 2.1) / Math.tanh(2.1);
}

// Resolve trunk, feet and arms from the completed stance, in world metres.
export function solvePose(actor) {
  const {yaw, stride, time, recovery, gesture} = actor;
  const contact=recovery||actor.lift||actor.anchors?null:actor.contactField;
  const world = v => rotate(v,yaw);
  const cycle = recovery?.phase ?? 0;
  const drop = (recovery?.seated ? .838 : .49) * (recovery?.bend ?? 0);
  const catchWeight = recovery?.brace ?? 0;
  const palmWeight = segment(.19,.555,cycle)-segment(recovery?.seated ? 1.39 : 1.57,1.98,cycle);
  // Clear the knuckles before turning the wrist back towards the forearm.
  const floor = lerp(.081,palmHeight,palmWeight) + .028*Math.sin(Math.PI*palmWeight);
  const recline = recovery?.supine?.back ?? 0;
  const breath = breathCycle(time)*(1-.75*recline);
  const calm = (1-recline)*(1-actor.walking)*(actor.grip||recovery ? 0 : 1);
  const wShift = weightShift(time)*calm;
  const pulse = gesture ? time-gesture.start : 0;
  const gestureAmount = segment(0,.36,pulse) - segment(.94,1.35,pulse);
  // A tap may interrupt a nod or switch shoulders mid-flinch. The old
  // response releases continuously even if a fall has just taken over.
  const {shrug:drive,side:touched} = actor.attention;
  // Rotate both shoulders as a pair. Twisting the whole stance here
  // would make a straight drag steer continually toward the free side.
  const heldShoulder = actor.grip?.shoulder;
  const offer = actor.offer ?? actor.offerTail;
  const present = offer?.weight ?? 0;
  const twist = heldShoulder ? -heldShoulder*clamp(rotate(gripOffset(actor),-yaw)[2]*.85,-.22,.22)
    : offer ? -.085*offer.sign*present : actor.attention.restTurn.twist;
  actor.shoulderTwist = approach(actor.shoulderTwist,twist+(contact?.twist??0),12,DT);
  for (const side of sides) {
    const key = side+'Shrug';
    const goal = touched === sign(side) ? drive : 0;
    actor[key] = approach(actor[key],goal,goal > actor[key] ? 35 : 15,DT);
  }
  const shrug = Math.max(actor.leftShrug,actor.rightShrug);
  const impulse = gesture?.part === 'chest' ? gestureAmount*Math.sin(pulse*8) : 0;
  actor.nodGesture += clamp(impulse-actor.nodGesture,-10*DT,10*DT);
  const nod = actor.nodGesture;
  const walk = recovery || actor.lift || actor.anchors || !stride.walk?.flow ? null : stride.walk;
  const lean = (walk?.lean??0) + actor.lean - .092*shrug + .02 + .009*breath - nod*.075 + .044*present + (contact?.lean??0);
  const roll = (walk?.tilt??0) + actor.tilt - .087*(actor.leftShrug-actor.rightShrug) + .010*Math.sin(time*1.7) - .026*wShift - stride.shift*.59 + (contact?.roll??0);
  const sway = stride.shift + .006*Math.sin(time*1.7)*(1-recline) + .018*wShift;
  const hips = add(actor.position,world([sway+(walk?.x??0), .929+.004*breath+.012*stride.lift-drop-actor.compression,-.5*actor.compression+(walk?.z??0)]));
  if(contact)for(let i=0;i<3;i++)hips[i]+=contact.shift[i];
  if (actor.workspace && !recovery) actor.workspace.fitHips(hips);
  // The encoded pelvis and both leg sockets share the same local tilt.
  const hipAt = k => add(hips,walk ? rotate([.096*k*Math.cos(walk.roll),
    -.096*k*Math.sin(walk.roll),0],yaw+walk.hip) : world([.096*k,0,0]));
  const footAt = side => walk ? heel(stride,side) : stride.feet[side];
  // Compress the pelvis rather than stretching a planted leg on a long stride.
  for (const side of sides) {
    const hip = hipAt(sign(side));
    const ankle = footAt(side).position;
    const d = length(flat(sub(hip,ankle)));
    const reach = actor.rig[side].leg-.004;
    const cap=ankle[1]+(hips[1]-hip[1])+Math.sqrt(Math.max(0,reach**2-d*d));
    const y=ceiling(hips[1],cap);
    hips[1]=walk ? lerp(y,Math.min(hips[1],cap)-.0055*Math.log1p(Math.exp(-Math.abs(hips[1]-cap)/.0055)),walk.flow) : y;
  }
  if (actor.pose && cycle < .15) hips[1] = Math.min(hips[1], actor.pose.hips[1] + .64*DT);
  const up = world([Math.sin(roll)*Math.cos(lean),Math.cos(roll)*Math.cos(lean),Math.sin(lean)]);
  const along = h => add(hips,mul(up,h));
  const pet=recovery ? 0 : actor.petWeight;
  const headPitch = -1.55*(walk?.lean??0)+lerp(actor.nod,.24,pet) + .22*shrug + lean*.75 + nod*.29 + .018*Math.sin(time*2.1) + (contact?.pitch??0);
  const headYaw = yaw + lerp(actor.look,.13*actor.petSide,pet) + .038*Math.sin(time*1.55) + (contact?.yaw??0);
  const neck = along(.52);
  const head = add(neck, rotate([0,.147*Math.cos(headPitch),.147*Math.sin(headPitch)],headYaw));
  // A brief touch may end before the fingers close. On release or a fall
  // relax from the last actual curl, even when it was still zero.
  if (actor.grip?.presented || actor.grip?.handoff) actor.closure = segment(0,.24,time-actor.grip.since);
  // A tucked leg needs the pelvis to roll back with it until the thigh
  // has cleared the chest. Keep the existing full recline on the floor.
  const seatTilt = recovery?.seated ? .49*(segment(.22,.65,cycle)-segment(1.50,2.05,cycle)) : 0;
  const p = {hips, ...(walk && {gaitYaw:walk.hip,gaitRoll:-walk.roll}), spine:along(.16), chest:along(.39), neck, head, yaw, headYaw, headPitch,
    invitation:actor.initiative.snapshot(actor),
    grasp:{side:actor.hand,weight:actor.reach*actor.closure},
    stimulus:actor.stimulus, guidance:actor.grip?.guidance.mode ?? 'none',
    lean, roll, gaze:actor.attention.snapshot(), held:actor.grip?.part ?? null, brace:palmWeight,
    seated:!!recovery?.seated, pelvisPitch:-lerp(seatTilt,1.50,recovery?.supine?.pelvis ?? 0),
    recline,
    support:segment(.23,.56,cycle)-segment(recovery?.seated ? 1.33 : 1.53,1.97,cycle)};
  if (offer) p.offer = offer.snapshot();
  if (pet>.001) {
    p.gaze.pet=pet;
    p.gaze.blink=Math.max(p.gaze.blink,.68*pet);
    p.gaze.wide*=1-pet;
  }
  if (recovery) {
    const face = p.expression = fallExpression(recovery.supine?.age ?? cycle,recovery.seated,recovery.first,recovery.intensity,cycle);
    p.gaze.x = face.x;
    p.gaze.y = face.y;
    p.gaze.blink = face.blink;
    p.gaze.wide = face.surprise;
  }
  // Keep a short withdrawal arc on the free arm after the intention
  // itself has ended. A balance recovery always takes priority.
  if (p.invitation || recovery) {
    actor.shown = p.invitation;
    actor.shownAt = time;
  }
  let gestureTarget = p.invitation;
  if (!gestureTarget && actor.shown && time-actor.shownAt < .32) {
    gestureTarget = {...actor.shown,show:actor.shown.show*(1-segment(0,.32,time-actor.shownAt))};
  }
  const pace = length(actor.velocity);
  actor.walking = approach(actor.walking,recovery || gesture ? 0 : segment(.08,.56,pace),10,DT);
  for (const side of sides) {
    const s = sign(side), foot = footAt(side);
    const limb = actor.rig[side];
    const catches = recovery?.plan.palms[side];
    p[side+'Brace'] = catches ? p.brace : 0;
    p[side+'Support'] = catches ? p.support : 0;
    const palmFloor = catches ? floor : .081;
    const hip = p[side+'Hip'] = hipAt(s);
    // Once seated, the shins are almost parallel to the standing knee pole.
    // Bend toward the ceiling through that transition to keep both knees up.
    const kneeUp = recovery?.seated ? catchWeight : 0;
    const turnout = recovery?.first === s ? recovery.kneeOut : recovery?.trailingOut ?? 0;
    const poleLeg = world([(.105+turnout)*s+(actor.joints?.pole[side] ?? 0),kneeUp,1]);
    if(contact&&!actor.grip?.part?.startsWith(side))
      for(let i=0;i<3;i++)poleLeg[i]+=contact[side+'Leg'][i];
    const [knee, ankle] = chain(hip,foot.position,poleLeg,limb.thigh,limb.shin);
    const joint = recovery ? clearKnee(hip,knee,ankle,side,yaw) : knee;
    if (recovery) p[side+'KneePole'] = joint===knee ? poleLeg : sub(joint,hip);
    p[side+'Knee'] = joint;
    p[side+'Ankle'] = ankle;
    p[side+'Toe'] = add(ankle, rotate([0,-.045*Math.cos(foot.pitch)-.15*Math.sin(foot.pitch),
      .15*Math.cos(foot.pitch)-.045*Math.sin(foot.pitch)],foot.yaw));
    const swing = naturalSwing(stride,pace,side,actor.walking);
    if (walk) coordinate(walk,s,swing,actor.grip?.part===side+'Hand');
    const breathLift = .004*Math.max(0,breath);
    const socket = [.19*s*Math.cos(roll),-.19*s*Math.sin(roll)+.032*actor[side+'Shrug']+breathLift,0];
    const shoulder = p[side+'Shoulder'] = add(along(.42),
      world(rotate(add(socket,swing.shoulder),actor.shoulderTwist)));
    const idle = .012*Math.sin(time*2.08 + s*.46);
    let wrist = add(shoulder,world(add(swing.offset,[s*idle,0,idle])));
    // Leave a small inertial lag at the free wrist while the ribcage leads.
    const turnRate=actor.attention.restTurn.speed;
    if(turnRate && !recovery && !actor.grip)
      wrist=add(wrist,world([s*.011*Math.abs(turnRate),.017*Math.abs(turnRate),s*.046*turnRate]));
    wrist = add(wrist,world(mul([s*.022,.047,.065],Math.max(0,s*actor.attentionWeight))));
    if(!recovery && actor.leisure?.squat>0 && actor.grip?.part!==side+'Hand'){
      // Keep the elbows outside the knees and the hands ahead for balance.
      wrist=mix(wrist,add(knee,world([s*.075,.065,.105])),actor.leisure.squat);
    }
    wrist = add(wrist,world(mul([s*.30,.32,.097],actor.guard)));
    if (!recovery && actor.hand !== side+'Hand') {
      wrist = add(wrist,world(mul([s*.127,.13,-.145],actor.strain*(1-actor.guard))));
      wrist = beckon(shoulder,wrist,side,yaw,gestureTarget);
      if (offer?.side === side && offer.phase !== 'accepted')
        wrist = offer.wrist(shoulder,wrist,yaw,time);
    }
    // Swing, invitation and wave are authored in the reference arm's
    // space. The pointer, contact points and ground stay in world metres.
    const armScale = limb.arm/standardRig[side].arm;
    if (armScale!==1) wrist = add(shoulder,mul(sub(wrist,shoulder),armScale));
    // The incoming wrist may already be above or behind the shoulder. Hold
    // its bend plane until the visitor actually pulls it out of that pose.
    const carry = actor.hand===side+'Hand' ?
      actor.grip?.carry ?? (actor.wristRelease?.carry ?? 0)*actor.reach : 0;
    if (actor.hand === side+'Hand' && actor.reach > .001) {
      wrist = mix(wrist,actor.target,actor.reach);
      // Guide a cross-body pull around the chest, not through the ribcage.
      const local = rotate(sub(wrist,hips), -yaw);
      const center = rotate(sub(along(clamp(local[1],0,.65)),hips),-yaw);
      const margin = .205 + .059*segment(.38,.53,local[1]);
      const sideGap = s*(local[0]-center[0]);
      const inset = ease((margin+.098-sideGap)/.12);
      const clearance = (1-carry)*segment(-.29,-.13,local[1])*(1-segment(.79,.93,local[1]));
      // Crossing the midline requires extra room for the elbow, even with
      // the arm at full extension. Let a distant pull turn the body instead.
      const cross = ease((.15-sideGap)/.29);
      const front = center[2]+margin*Math.sqrt(1-clamp(sideGap/margin)**2)+.215*cross;
      local[0] = lerp(local[0],center[0]+s*Math.max(-.135,sideGap),clearance);
      local[2] = lerp(local[2],Math.max(local[2],front),clearance*inset);
      wrist = add(hips,world(local));
    }
    if (gesture?.part === side+'Hand') {
      wrist = mix(wrist, add(shoulder,world(mul([s*(.204+.115*Math.sin(16*pulse)),.284,.212],armScale))),gestureAmount);
    }
    if (recovery) {
      wrist = catchHand(recovery,side,cycle,shoulder,wrist);
      p[side+'PalmYaw'] = recovery.heading + s*(recovery.seated ? 1.94 : .30);
      wrist[1] = Math.max(palmFloor,wrist[1]);
    }
    // Open the elbow with the fingers. Pinning an offered wrist instantly
    // must not also swing its elbow out in one tick.
    const open = Math.max(segment(-.49,-.23,wrist[1]-shoulder[1]),catchWeight,
      actor.hand === side+'Hand' ? actor.reach*actor.closure : 0,gesture?.part === side+'Hand' ? gestureAmount : 0);
    let pole = world(mix([s*.43,-.89,-1],[s*1.23,-.89,-.74],open));
    if (carry) pole = mix(pole,sub(actor.pose[side+'Elbow'],actor.pose[side+'Shoulder']),carry);
    let [elbow, hand] = chain(shoulder,wrist,pole,limb.upper,limb.fore);
    if (actor.grip?.arm && actor.grip.part===side+'Elbow') {
      [elbow,hand] = actor.joints.arm(actor.grip,side,shoulder,yaw);
    }
    if (recovery?.supine) [elbow, hand] = relaxArm(recovery,s,shoulder,elbow,hand);
    if(contact)[elbow,hand]=contact.arm(side,shoulder,elbow,hand);
    if (actor.pose) {
      const prev = actor.pose;
      const upper = sub(prev[side+'Elbow'],prev[side+'Shoulder']);
      const lower = sub(prev[side+'Hand'],prev[side+'Elbow']);
      // A released hand needs time to untwist before it rejoins the arm swing.
      const returning = !actor.grip && !gesture && !recovery && actor.reach > .01 && actor.hand === side+'Hand';
      const forearm = turnTowards(lower, sub(hand,elbow), (returning ? 9 : 14)*DT);
      elbow = add(shoulder,turnTowards(upper, sub(elbow,shoulder), 11*DT));
      hand = add(elbow,forearm);
      if (hand[1] < palmFloor && recovery) {
        const y = palmFloor-elbow[1];
        const horizontal = flat(forearm);
        const span = Math.sqrt(Math.max(0,limb.fore**2-y*y));
        hand = add(elbow,mul(horizontal,span/Math.max(length(horizontal),1e-8)));
        hand[1] = palmFloor;
      }
    }
    p[side+'Elbow'] = elbow;
    p[side+'Hand'] = hand;
  }
  actor.previousPose = actor.pose;
  actor.pose = p;
}
