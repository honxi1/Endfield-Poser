import {Quaternion, Vector3} from 'three';
import {add, approach, clamp, ease, length, lerp, rotate, sub} from '../model/math.mjs';
import {sides, sign} from './stride.mjs';

const joints = new Set(['head','leftElbow','rightElbow','leftKnee','rightKnee']);

// Local joint handles absorb a small displacement before it drives a step.
// The original, unfiltered pull still reaches the balance and fall detector.
export class JointGrab {
  constructor() { this.reset(); }
  reset() { this.pole = {left:0,right:0}; }
  accepts(part) { return joints.has(part); }

  load(body,offset) {
    const g = body.grip;
    if (!this.accepts(g.part)) return;
    const [x,y,z] = rotate(offset,-body.yaw);
    if (g.part==='head') {
      // Blend out autonomous head aiming only as the hand takes up slack.
      const weight = ease(length(offset)/.08);
      return {slack:.15, roll:clamp(x*.83,-.16,.16), aim(attention) {
        attention.head = lerp(attention.head,clamp(x*5,-1,1),weight);
        attention.pitch = lerp(attention.pitch,clamp(-y*2.2+z*1.2,-.48,.55),weight);
      }};
    }
    const side = g.part.startsWith('left') ? 'left' : 'right';
    if (g.part.endsWith('Knee')) {
      // With the ankle planted a knee can only travel on the circle at
      // the intersection of the thigh and shin spheres. Lower the pelvis
      // to bend into a pull; never let its pole turn through the other leg.
      const s = sign(side);
      const pole = s*clamp(s*x*6,-.29,.85);
      const crouch = clamp(.62*z+.36*Math.abs(x)-.74*y,-.012,.25);
      return {slack:.18,side,pole,crouch};
    }
    if (!g.arm) {
      const elbow = body.pose[g.part];
      g.arm = {
        length:body.rig[side].upper,
        upper:new Vector3(...sub(elbow,body.pose[side+'Shoulder'])).normalize(),
        lower:new Vector3(...sub(body.pose[side+'Hand'],elbow)),
      };
    }
    return {slack:.22};
  }

  settle(load,dt) {
    for (const side of sides) {
      const goal = load?.side===side ? load.pole : 0;
      this.pole[side] = approach(this.pole[side],goal,16,dt);
    }
  }

  arm(grip,side,shoulder,yaw) {
    const s = sign(side);
    const [x,y,z] = rotate(sub(grip.target,shoulder),-yaw);
    // Keep the elbow outside the rib cage and away from the folded pole.
    const across = s*Math.max(s*x,.035-.13*ease((z-.08)/.16));
    const upper = new Vector3(...rotate([across,y,z],yaw)).normalize();
    const swing = new Quaternion().setFromUnitVectors(grip.arm.upper,upper);
    const elbow = add(shoulder,upper.multiplyScalar(grip.arm.length).toArray());
    // Transport the bent forearm with the humerus instead of pinning the
    // wrist to its idle target or stretching the bones toward the pointer.
    const hand = add(elbow,grip.arm.lower.clone().applyQuaternion(swing).toArray());
    return [elbow,hand];
  }
}
