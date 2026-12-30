import {add, dot, flat, length, limit, mul, sub} from '../model/math.mjs';

export class LocalFloor {
  constructor(travelRadius) {
    if (!Number.isFinite(travelRadius) || travelRadius<=.05)
      throw new RangeError('travelRadius must exceed 5 cm');
    this.travelRadius = travelRadius;
    // Reserve 5 cm for weight transfer and idle sway.
    this.walkingRadius = travelRadius-.05;
  }

  velocity(position,velocity,dt) {
    const {walkingRadius} = this;
    const offset = flat(sub(position,this.anchor));
    const r = length(offset);
    if (!r) return velocity;
    // Bleed off only the outward component before the stride planner sees
    // it. Tangential pulls can turn along the edge, inward pulls return.
    const outward = dot(offset,velocity)/r;
    const available = Math.max(0,walkingRadius-r);
    const excess = outward-available*4;
    if (excess>0) velocity = sub(velocity,mul(offset,excess/r));
    const next = add(offset,mul(velocity,dt));
    if (length(next)<=walkingRadius) return velocity;
    return mul(sub(limit(next,walkingRadius),offset),1/dt);
  }

  fitHips(hips) {
    if (!this.anchor) return;
    // A deep crouch moves the pelvis back as well as down. Constrain this
    // residual shift before solving the legs so both ankles stay planted.
    const delta = sub(hips,this.anchor);
    const reach = Math.sqrt(Math.max(0,this.travelRadius**2-delta[1]**2));
    if (length(flat(delta))<=reach) return;
    const center = add(this.anchor,limit(flat(delta),reach));
    hips[0] = center[0];
    hips[2] = center[2];
  }

  step(body) {
    this.previous = this.current;
    // After a pin has regained a regular walking stance, the host should
    // lock the support shoe horizontally just as it does for an ordinary pull.
    const lift=body.lift;
    const walking=lift?.gait && !lift.doll && !lift.leg && !lift.released &&
      (!lift.plant || lift.plant.blend===1) && body.pose.hips[1]>.67 &&
      Math.min(body.pose.leftAnkle[1],body.pose.rightAnkle[1])<.087;
    if (body.recovery || body.anchors || (lift && !walking)) {
      // A fall releases the grab and can transport the entire stance. Carry
      // the floor origin with the excess so the new stance starts in range.
      if (!body.grip) {
        const offset = flat(sub(body.position,this.anchor));
        this.anchor = add(this.anchor,sub(offset,limit(offset,this.walkingRadius)));
      }
      this.current = 'recovery';
      return;
    }
    const swing = body.stride.step;
    // During toe-off only the toe remains planted. Pinning the ankle as
    // well would cancel the roll and make the boot cut through the floor.
    const rolling=body.stride.walk?.bias>0 ? (body.stride.walk.side>0?'right':'left') : null;
    this.current = body.ankles?.lifted ?? (rolling ?? (swing && (swing.age>swing.shift ||
      (swing.guided && body.stride.feet[swing.side].pitch>.001)) ? swing.side : null));
  }

  inRecovery(body) {
    return !!body.recovery || this.previous==='recovery' || this.current==='recovery';
  }

  // Falling feet may roll or slide. Report clearance rather than pinning an
  // ankle. Use the interpolated pose that supplied the packet's rotations,
  // including the last mixed sample after the simulation has stood up.
  recovery(body,pose) {
    // The host must release both legs in flight. Even a fall packet would
    // start its floor IK and shift the pelvis away from the grab target.
    if (!this.inRecovery(body) || pose.rigid?.airborne) return;
    if (pose.hips[1]<0 || pose.hips[1]>1.5) return;
    const lift=[], pitch=[];
    for (const side of ['left','right']) {
      const ankle=pose[side+'Ankle'];
      const [x,y,z]=sub(pose[side+'Toe'],ankle);
      const angle=Math.atan2(-y,Math.hypot(x,z))-Math.atan2(.045,.15);
      // recovery.mjs rolls over two forefoot contacts. supine.mjs keeps
      // the heel at the normal ankle height when the toes point upwards.
      const c=Math.cos(angle), s=Math.sin(angle);
      const support=angle>0 ? Math.max(.082,.076*c+.178*s,.082*c+.161*s) : .082;
      const clearance=Math.max(0,ankle[1]-support);
      // One pinned ankle can still be far above a grounded torso. Omit
      // the optional correction outside v1's bounds instead of clipping it.
      if (clearance>1.5 || angle < -2 || angle > 1.5) return;
      pitch.push(angle);
      lift.push(clearance);
    }
    return {hip:pose.hips[1],lift,pitch};
  }

  feet(body,pose) {
    if (this.inRecovery(body)) return;
    // sampleFrame interpolates from the previous substep. At its exact start
    // only that contact counts. In between, both endpoints must be planted.
    const down = side => this.previous!==side && (body.remainder<=1e-10 || this.current!==side);
    return {left:sub(pose.leftAnkle,pose.hips), right:sub(pose.rightAnkle,pose.hips),
      leftDown:down('left'), rightDown:down('right')};
  }
}
