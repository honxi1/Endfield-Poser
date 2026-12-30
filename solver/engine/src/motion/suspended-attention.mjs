import {Vector3} from 'three';
import {approach, clamp, ease, length, sub} from '../model/math.mjs';
import {observerInView} from '../behavior/visibility.mjs';

const vec = a=>new Vector3(...a);
const steer = (from,to,speed,dt)=>from+clamp(approach(from,to,9,dt)-from,-speed*dt,speed*dt);

// The torso can roll through 180 degrees. Evaluate sight, neck limits and eye
// excursions in its own frame, leaving the simulated head mass untouched.
export class SuspendedAttention {
  constructor(body) {
    this.x = body.pose.gaze.x;
    this.y = body.pose.gaze.y;
    this.yaw = this.pitch = this.age = this.until = this.strain = 0;
    this.pull = this.reach = this.landing = this.sighted = 0;
  }

  update(body,p,dt) {
    this.age += dt;
    const up = vec(sub(p.head,p.neck)).normalize();
    const front = vec(sub(p.leftShoulder,p.rightShoulder)).cross(up).normalize();
    const side = up.clone().cross(front);
    const local = point=>{
      const ray = vec(sub(point,p.head));
      return [ray.dot(side),ray.dot(up),ray.dot(front)];
    };
    const view = {head:[0,0,0],headYaw:this.yaw,headPitch:this.pitch,gaze:{x:this.x,y:this.y}};
    const observer = body.attention.observer;
    const person = observer && local(observer);
    const visible = person && person[2]>0 && (p.gaze.blink<.65 || this.focus==='face') && observerInView(view,person);
    this.sighted = visible ? this.sighted+dt : 0;
    const grip = p.held && p[p.held];
    const free = p.freeHand && p.freeHand!==p.held && local(p[p.freeHand]);
    const floor = front.clone().setY(0).normalize().multiplyScalar(Math.max(.5,p.head[1]*1.18))
      .add(vec(p.head)).addScaledVector(vec(body.velocity),.16).setY(0);
    const ground = local(floor.toArray());
    const targets = {contact:grip && local(grip),checkHand:free && free[2]>-.05 && free,
      observe:ground[2]>.02 && ground,face:visible && person,path:[0,-.08,1]};
    const settling = !p.held && !p.rigid.airborne;

    // A fresh tug or a guarding reach draws the eyes. Let a brief pause in
    // either motion pass without flicking back and forth between two hands.
    if (grip && (!this.grip || length(sub(grip,this.grip))>.48*dt)) this.pull = this.age+.38;
    const guard = p.reflex==='guard' || p.reflex==='brace' || p.reflex==='reach';
    if (free && (guard || (this.free && length(sub(free,this.free))>.43*dt))) this.reach = this.age+.29;
    this.grip = grip;
    this.free = free;
    const down = -body.velocity[1];
    const clearance = Math.min(p.head[1]-.148,p.hips[1]-.118,p.leftAnkle[1]-.082,p.rightAnkle[1]-.082);
    if (!settling && (!p.held || p.reflex==='land' || (down>.55 && clearance<.32+.4*down)))
      this.landing = this.age+.19;

    // Imminent impact interrupts fixation. Otherwise keep looking as long
    // as the same stimulus is relevant. Losing sight removes a face at once.
    const urgent = targets.observe && this.age<this.landing;
    const wanted = settling ? 'path' : urgent ? 'observe' :
      grip && this.age<this.pull ? 'contact' :
      targets.checkHand && this.age<this.reach ? 'checkHand' :
      this.sighted>.075 ? 'face' : 'path';
    if (wanted!==this.focus && (settling || urgent || !targets[this.focus] || this.age>=this.until)) {
      this.focus = wanted;
      this.until = this.age+(wanted==='face' ? .39 : wanted==='path' ? .08 : .24);
    }
    const [x,y,z] = targets[this.focus];
    const depth = Math.max(.21,z);
    const yaw = Math.atan2(x,depth), pitch = Math.atan2(-y,Math.hypot(x,depth));
    const relax = settling ? 0 : 1;
    this.x = approach(this.x,relax*clamp((yaw-this.yaw)/.45,-1,1),37,dt);
    this.y = approach(this.y,relax*clamp((pitch-this.pitch)/.30,-1,1),33,dt);
    this.yaw = steer(this.yaw,relax*clamp(.69*yaw,-.78,.78),3.35,dt);
    this.pitch = steer(this.pitch,relax*clamp(.61*pitch,-.34,.46),2.5,dt);
    // Protect the floor contact of the physical head. Rotation about the
    // neck axis turns the face independently of the 147 mm head segment.
    const bend = this.pitch*ease((p.head[1]-.148)/.10);
    this.contact = settling ? (this.contact ?? 0)+dt : 0;
    p.neckYaw = this.yaw*(1-ease(this.contact/.20));
    p.head = vec(p.neck).addScaledVector(up,.147*Math.cos(bend))
      .addScaledVector(front,.147*Math.sin(bend)*Math.cos(p.neckYaw))
      .addScaledVector(side,.147*Math.sin(bend)*Math.sin(p.neckYaw)).toArray();
    const startle = Math.exp(-this.age * 0.55);
    const load = p.rigid.airborne ? (.14 * startle + .33 * ease(Math.abs(body.velocity[1]) / 3)) : 0;
    this.strain = approach(this.strain,load,8,dt);
    Object.assign(p.gaze,{x:this.x,y:this.y,phase:settling ? 'settle' : this.focus,
      wide:Math.max(p.gaze.wide,this.strain)});
    p.expression.surprise = Math.max(p.expression.surprise,this.strain);
    p.expression.oh = Math.max(p.expression.oh,this.strain*(.37+.12*Math.sin(this.age*5)));
  }
}
