import {Body} from './actor/body.mjs';
import {MAX_STEP} from './model/time.mjs';
import {LocalFloor} from './actor/local-floor.mjs';
import {add, sub} from './model/math.mjs';
import {WireGrabController, validGrab} from './input/grab-controller.mjs';
import {validAnchor} from './scene/request.mjs';
import {encodePose, shoulderBasis} from './output/pose-encoder.mjs';
import {sampleFrame} from './actor/sample-frame.mjs';
import {interactionPoints, validTarget} from './model/interaction-points.mjs';
import {defaultJointLimits, resolveJointLimits} from './model/joint-limits.mjs';

export {createScene} from './scene/index.mjs';
export {validAnchor};
export {bones, parents} from './output/pose-encoder.mjs';
export {interactionPoints, liftPoints} from './model/interaction-points.mjs';
export {defaultJointLimits, resolveJointLimits};

function validDesktop(p) {
  return p === null || (typeof p === 'object' && !Array.isArray(p) &&
    (p.notice == null || interactionPoints.includes(p.notice)) &&
    (p.touch == null || interactionPoints.includes(p.touch)) &&
    (p.looking == null || typeof p.looking === 'boolean') &&
    (p.pet == null || (Number.isFinite(p.pet) && Math.abs(p.pet)<=1)) &&
    (p.wave == null || typeof p.wave === 'boolean') &&
    (p.invite == null || p.invite === 'leftHand' || p.invite === 'rightHand'));
}

// One solver per actor. All clocks are supplied by the host in seconds.
// Inputs use metres, relative to the initial target for grabs and current
// hips for the observer. The default converts mirrored Z grab deltas.
export function createSolver({travelRadius=1.5, shoulderSlope=.125, reflectZ=true,
  includePoints=false, companion=null, jointLimits='engine'}={}) {
  if (typeof reflectZ !== 'boolean') throw new TypeError('invalid reflectZ');
  if (typeof includePoints !== 'boolean') throw new TypeError('invalid includePoints');
  if (companion!=null && (typeof companion.update!=='function' || typeof companion.close!=='function'))
    throw new TypeError('invalid companion');
  const limits = resolveJointLimits(jointLimits);
  if (!limits) throw new TypeError('invalid jointLimits');
  const floor = new LocalFloor(travelRadius);
  const shoulders = shoulderBasis(shoulderSlope);
  const body = new Body({workspace:floor, extendedContacts:true, jointLimits:limits,
    scene:() => body.attention.facingScreen === true
      ? {id:'observer',position:body.attention.observer,share:false} : null,
  });
  floor.anchor = [...body.pose.hips];
  const grab = new WireGrabController(reflectZ);
  let previous, lastTime, invited, seq = 0, closed = false;

  function interact(palm) {
    if (palm?.invite !== invited) invited = null;
    body.notice(palm?.notice);
    if (!palm) return;
    // A wave and touch are edges. An open hand stays present for multiple
    // frames, so extend our hand only once per approach, after any reflex.
    // A screen tap on the head has no physical approach direction.
    if (palm.touch && !body.offer && !body.gesture) body.touch(palm.touch,{projected:palm.touch==='head'});
    if (palm.pet != null) body.petHead(palm.pet);
    else if (palm.invite && !invited && body.canOfferHand() &&
        body.attention.sees(body,palm.invite) && body.offerHand(palm.invite)) invited = palm.invite;
    else if (palm.wave) body.waveBack();
  }

  function step({t, observer=null, events=[], commands=[], desktop=null, mind}={}) {
    if (closed) throw new Error('solver closed');
    if (!Number.isFinite(t) || t < 0 || t <= lastTime ||
        (observer !== null && !validTarget(observer)) || !validDesktop(desktop) ||
        !Array.isArray(events) || !Array.isArray(commands) || commands.length>128 ||
        !Array.from(events).every(e=>Array.isArray(e)?validAnchor(e):validGrab(e)) ||
        !Array.from(commands).every(validAnchor)) throw new TypeError('invalid tick');
    body.setObserver(observer === null ? null : add(body.pose.hips,observer),desktop?.looking);
    grab.expire(t);
    let changed = false;
    for (const event of commands.length ? events.concat(commands) : events) {
      if (!Array.isArray(event)) {
        if (grab.handle(body,event,t)) changed=true;
        continue;
      }
      const [op,part,target,options]=event;
      if (op==='pin') {
        body.pin(part,target,options);
        grab.cancel();
      } else if (op==='unpin') body.unpin(part);
      else body.unpinAll();
      changed=true;
    }
    // A grip (including a complete tap in this tick) wins over hover.
    interact(changed || body.grip || body.lift || body.anchors || body.recovery ? null : desktop);
    body.advance(previous ? Math.min(MAX_STEP,t-lastTime) : 0,b=>floor.step(b));
    const response = companion?.update(body,mind);
    const {pose} = sampleFrame(body);
    const frame = encodePose(pose,floor.anchor,previous,shoulders,travelRadius,limits);
    // Use the same interpolated pose as the rotations and foot contacts.
    if (includePoints) frame.points = interactionPoints.map(name=>sub(pose[name],pose.hips));
    previous = {rot:frame.rot.map(q=>q.slice())};
    lastTime = t;
    return {seq:seq++, t, ...frame, state:body.state, held:body.grip?.part ?? null,
      ...(body.anchors ? {anchors:body.pinned} : {}),
      rigid:body.grip?.rigid === true, pet:body.petWeight, offer:body.offer?.part ?? null,
      feet:floor.feet(body,pose), fall:floor.recovery(body,pose),
      gaze:[pose.gaze.x,pose.gaze.y], focus:pose.gaze.phase, ...(response && {mind:response})};
  }

  function close() {
    if (closed) return;
    closed = true;
    grab.cancel();
    companion?.close();
  }
  return {step,close};
}
