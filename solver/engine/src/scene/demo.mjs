import {add, ease, rotate, sub} from '../model/math.mjs';

// Demonstrations drive precisely the same world-space hold as a pointer.
export function beginDemo(body, name, fallIndex = 0) {
  if (!body.grab('leftHand')) return null;
  body.grip.canInvite = name === 'guide';
  if (name === 'guide') {
    // One world-space mark per demonstration. Releasing or replacing the
    // grip also drops its target, even if the demo callback never runs again.
    const grip = body.grip;
    // Keep the mark in peripheral view while checking on a person to the side.
    const eye = grip.seen && body.attention.observer;
    const [x,,z] = eye ? rotate(sub(eye,body.position),-body.yaw) : [0,0,0];
    const side = !eye || Math.atan2(x,z) > .52 ? 1 : -1;
    grip.stimulus = {id:'guide-'+body.time, kind:'waypoint',
      position:add(body.position,rotate([side*.82,.002,1.4],body.yaw))};
    let joined = false;
    return t => {
      if (body.grip !== grip) return false;
      if (body.pose.invitation?.phase === 'wait') joined = body.follow(true);
      if (t > 7.2 || (joined && !body.pose.invitation)) {
        body.release(false);
        return false;
      }
      return true;
    };
  }
  const {start} = body.grip;
  const yaw = body.yaw;
  const duration = {walk:4.3, turn:3.9, fall:.65, pull:3.6}[name];
  return t => {
    if (t > duration || !body.grip) {
      body.release(false);
      return false;
    }
    let target;
    if (name === 'walk') {
      const u = ease(t/4);
      target = [.58*Math.sin(Math.PI*u),.17*ease(t/.55),2.48*u];
    } else if (name === 'pull') {
      const one = ease((t-.32)/.21), two = ease((t-1.2)/.26), three = ease((t-2.22)/.28);
      target = [.48*one-.12*two+.28*three,.045*one,.56*one+.75*two+.58*three];
    } else if (name === 'turn') {
      const x = ease(t/1.5) - 1.83*ease((t-1.67)/1.93);
      target = [1.33*x,.13*ease(t/.6),.55*ease(t/3)];
    } else {
      const u = ease((t-.32)/.21);
      const direction = [[.35,-.49,1.23],[.12,-.17,-1.55],[-1.42,-.23,.06]][fallIndex%3];
      target = direction.map(value => value*u);
    }
    body.move(add(start,rotate(target,yaw)));
    return true;
  };
}
