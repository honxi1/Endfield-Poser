import {pipeline} from 'node:stream/promises';
import {Body} from './body.mjs';
import {AnkleGrab} from './ankle-grab.mjs';
import {JointGrab} from './joint-grab.mjs';
import {LocalFloor} from './local-floor.mjs';
import {add} from './math.mjs';
import {PoserGrab, validGrab} from './poser-grab.mjs';
import {encodeLocalPose, poserHello} from './poser.mjs';
import {sampleFrame} from './sample-frame.mjs';
import {Companion} from './companion.mjs';

// One private pipe pair per actor. Closing stdin discards all state, including
// the root anchor, grip sequence and previous joint rotations.
const floor = new LocalFloor();
const body = new Body({workspace:floor,joints:new JointGrab(),ankles:new AnkleGrab(),
  // A visible face can briefly catch our attention at rest. It must never
  // become a destination for the autonomous hand-leading behaviour.
  scene:() => body.attention.facingScreen === true
    ? {id:'observer',position:body.attention.observer,share:false} : null,
});
floor.anchor = [...body.pose.hips];
const grab = new PoserGrab({local:true});
const mind = new Companion();
let last;

function solve(tick) {
  const {v,type,t,observer,events} = tick;
  if (v !== 1 || type !== 'tick' || !Number.isFinite(t) || t < 0 || (last && t <= last.t) ||
      !Array.isArray(events) || !events.every(e=>validGrab(e,true)) ||
      (observer !== null && !(Array.isArray(observer) && observer.length === 3 && observer.every(Number.isFinite)))) {
    throw new Error('invalid_tick');
  }
  // Visibility at contact is decided immediately, before the first substep.
  const desktop = tick.desktop;
  body.setObserver(observer === null ? null : add(body.pose.hips,observer),desktop?.looking);
  for (const event of events) grab.handle(body,event);
  // Each tick replaces the complete hover snapshot. A grab, even a short
  // press and release in one tick, takes priority over a palm contact.
  const palm = body.attention.observer && !events.length && !body.grip && !body.recovery && !body.lift ? desktop : null;
  body.notice(palm?.notice);
  if (palm?.touch) body.touch(palm.touch);
  body.advance(last ? Math.min(.1,t-last.t) : 0,b=>floor.step(b));
  const response = mind.update(body,tick.mind);
  const {pose} = sampleFrame(body);
  last = encodeLocalPose(pose,floor.anchor,last ? last.seq+1 : 0,t,last);
  return {...last, state:body.state, held:body.grip?.part ?? null, feet:floor.feet(body,pose),
    fall:floor.recovery(body,pose), gaze:[pose.gaze.x,pose.gaze.y], focus:pose.gaze.phase,
    ...(response && {mind:response})};
}

async function* replies(input) {
  yield JSON.stringify(poserHello('000000'))+'\n';
  // Bound the input before decoding or parsing, even when no newline arrives.
  const line = Buffer.alloc(64*1024);
  const decoder = new TextDecoder('utf-8',{fatal:true});
  let size = 0;
  for await (const chunk of input) {
    for (let start=0; start<chunk.length;) {
      const lf = chunk.indexOf(10,start);
      const end = lf < 0 ? chunk.length : lf;
      if (size+end-start > line.length) throw new Error('line_too_long');
      size += chunk.copy(line,size,start,end);
      if (lf < 0) break;
      const tick = JSON.parse(decoder.decode(line.subarray(0,size)));
      yield JSON.stringify(solve(tick))+'\n';
      size = 0;
      start = lf+1;
    }
  }
  if (size) throw new Error('truncated_tick');
}

try {
  await pipeline(process.stdin,replies,process.stdout);
} catch {
  // Never echo untrusted input or diagnostics onto the pose stream.
  process.stderr.write('Local solver stopped on invalid input or a broken pipe.\n');
  process.exitCode = 1;
} finally {
  mind.close();
}
