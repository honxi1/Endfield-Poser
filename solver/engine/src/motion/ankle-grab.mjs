import {add, approach, clamp, delta, ease, flat, length, limit, mix, mul, rotate, sub} from '../model/math.mjs';
import {sign} from './stride.mjs';

const floor = .082; // ankle centre above the sole, same as Stride
const other = side => side === 'left' ? 'right' : 'left';

// Keep the shin on its own side of the planted shoe. For a long horizontal
// drag, bend and lift the leg instead of forcing the pelvis down to the floor.
function reachable(body, side, point, support) {
  const s = sign(side);
  const hip = flat(body.pose[side+'Hip']);
  const local = rotate(sub(point,hip),-body.yaw);
  const shoe = rotate(sub(support,hip),-body.yaw);
  const x = s*clamp(s*local[0], clamp(s*shoe[0]+.175,-.14,.39), .39);
  const z = clamp(local[2],-.39,.46);
  const reach = body.rig[side].leg-.011;
  const lift = .93-Math.sqrt(Math.max(0,reach**2-x*x-z*z));
  return add(hip,rotate([x,clamp(local[1],Math.max(floor,lift),.62),z],body.yaw));
}

// Own at most one ankle, including the return after pointer-up. Body.solve
// still performs the actual two-link IK and the shared pelvis reach limit.
export class AnkleGrab {
  constructor() { this.reset(); }

  reset() {
    this.lifted = null;
    this.transfer = 0;
    this.velocity = [0,0,0];
  }

  advance(body,dt) {
    const {grip, stride} = body;
    const held = grip?.part === 'leftAnkle' ? 'left' : grip?.part === 'rightAnkle' ? 'right' : null;
    this.transfer = Math.max(0,this.transfer-dt);
    if (!this.lifted && !held) return false;
    // Finish any swing on the opposite side before removing its support.
    if (stride.step && stride.step.side !== held) {
      this.transfer = .04;
      return false;
    }
    body.yaw = stride.previousYaw;
    const side = this.lifted ?? held, s = sign(side);
    const foot = stride.feet[side], support = stride.feet[other(side)].position;
    const [dx,dy,dz] = held === side ? sub(grip.target,grip.start) : [0,0,0];
    const moving = Math.hypot(dx,Math.max(0,dy),dz) > .006;
    if (!this.lifted) {
      if (this.transfer || (!moving && !stride.step)) return true;
      this.lifted = side;
      this.home = stride.balanced(body.position,body.yaw) && !stride.step
        ? foot.position : add(support,rotate([s*.224,0,0],body.yaw));
      if (stride.step && body.previousPose) {
        this.velocity = limit(mul(sub(foot.position,body.previousPose[side+'Ankle']),1/dt),2.35);
      }
      stride.step = null;
    }

    const goal = moving ? reachable(body,side,grip.target,support) : this.home;
    // Give a horizontal drag toe clearance, then taper it as the foot returns.
    const travel = length(flat(sub(goal,this.home)));
    const target = [...goal];
    target[1] = Math.max(target[1],floor+.043*ease(travel/.15));
    const error = sub(target,foot.position);
    const rate = moving ? 29 : 22;
    const force = sub(mul(error,rate*rate),mul(this.velocity,2*rate));
    this.velocity = limit(add(this.velocity,mul(force,dt)),2.35);
    // A near-straight knee turns a small ankle movement into a fast swing.
    const vertical = .90+1.45*ease((foot.position[1]-floor)/.13);
    this.velocity[1] = clamp(this.velocity[1],-vertical,vertical);
    foot.position = add(foot.position,mul(this.velocity,dt));
    if (foot.position[1] < floor) {
      foot.position[1] = floor;
      this.velocity[1] = 0;
    }
    const load = ease((foot.position[1]-floor)/.12);
    foot.pitch = approach(foot.pitch,.18*load,18,dt);
    foot.yaw += delta(foot.yaw,body.yaw+s*.09)*Math.min(1,14*dt);
    // Transfer the pelvis over the stationary shoe, not toward the cursor.
    const center = flat(mix(support,this.home,.5));
    const desired = mix(center,flat(support),.83*load);
    let speed = limit(mul(sub(desired,body.position),9),.95);
    if (body.workspace) speed = body.workspace.velocity(body.position,speed,dt);
    body.position = add(body.position,mul(speed,dt));
    body.velocity = [0,0,0];
    stride.stanceYaw = body.yaw;
    stride.previousSpeed = stride.trend = stride.lateral = stride.arm = stride.stepLengthSq = 0;
    stride.shift = approach(stride.shift,0,18,dt);
    stride.swing = approach(stride.swing,0,13,dt);
    stride.lift = approach(stride.lift,0,13,dt);

    if (!moving && length(error)<.001 && length(this.velocity)<.02) {
      foot.position = this.home;
      foot.pitch = 0;
      this.reset();
      this.transfer = .04; // double support between consecutive opposite grabs
    }
    return true;
  }
}
