import {length, sub, rotate} from '../model/math.mjs';
import {observerInView} from './visibility.mjs';

// A visible scene item competes for spare attention. Only attended time
// exhausts interest. A recently interrupted fixation is quicker to resume,
// but expires if the object leaves or the character goes elsewhere.
export class Curiosity {
  constructor() {
    this.clear();
  }

  clear() {
    this.id = null;
    this.last = this.seenAt = this.paused = -Infinity;
    this.point = this.rest = null;
    this.exposure = 0;
  }

  inspect(body,dt,available) {
    const {stimulus:item,time:t,pose} = body;
    if (!item || !item.id || (item.size ?? 1) <= .12) {
      this.clear();
      return null;
    }
    const visible = pose.gaze.blink < .65 && observerInView(pose,item.position);
    if (visible) {
      const local = rotate(sub(item.position,pose.head),-body.yaw);
      const near = Math.hypot(local[0],local[2]);
      // Looking around at rest never moves the feet or tracks a point
      // through the back of the head.
      if (local[2] > .04 && near < 3.6 && Math.abs(Math.atan2(local[0],local[2])) < 1.32) {
        if (item.id !== this.id) {
          this.clear();
          this.id = item.id;
          this.seenAt = t;
        }
        this.last = t;
        this.point = [...item.position];
      }
    }
    if (item.id !== this.id || t-this.last > .18) {
      if (t-this.last > .7) this.clear();
      return null;
    }
    if (!available) {
      this.paused = t;
      return null;
    }
    if (this.exposure > 4.1) {
      if (!this.rest) this.rest = {time:t,point:this.point};
      if (t-this.rest.time < 1.4 || length(sub(this.point,this.rest.point)) < .34) return null;
      this.rest = null;
      this.exposure = 2.6;
    }
    if (t-this.seenAt < .16 || t-this.paused < (this.exposure > 0 ? .105 : .24)) return null;
    this.exposure += dt;
    return this.point;
  }
}
