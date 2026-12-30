import {clamp,delta,ease,length} from '../model/math.mjs';

// Optional home direction supplied by a fixed-view host. This is a remembered
// standing orientation, not a measurement of an out-of-view visitor.
export class RestTurn {
  reset(){
    this.since=this.target=this.bearing=null;
    this.speed=0;
    this.twist=0;
    this.opening=null;
  }
  constructor({threshold=1.02,offset=.27,delay=.38,drift=Infinity}={}){
    this.threshold=threshold;
    this.offset=offset;
    this.delay=delay;
    this.drift=drift;
    this.reset();
  }

  advance(body,dt){
    const home=body.restYaw;
    if(home==null || body.grip || body.lift || body.recovery || body.ankles?.lifted ||
       body.offer || body.offerTail || body.gesture || body.petWeight>.02 ||
       body.attention.event || body.guard>.08 || length(body.velocity)>.045){
      this.reset();
      return null;
    }
    const angle=delta(body.yaw,home);
    if(this.target==null){
      // Comfortable glances never drag the pelvis around. Finish the last
      // walking step first, including any pending transfer after a release.
      if(Math.abs(angle)<this.threshold || body.stride.step || !body.stride.balanced(body.position,body.yaw)){
        this.reset();
        return null;
      }
      // Wait for a steady view. Measure drift over the whole interval so a
      // slow camera orbit cannot be mistaken for a stationary viewpoint.
      if(this.since==null || Math.abs(delta(this.bearing,home))>this.drift){
        this.bearing=home;
        this.since=body.time;
      }
      if(body.time-this.since<this.delay)return null;
      this.side=Math.sign(angle);
      this.target=body.yaw+angle-this.side*this.offset;
      this.start=body.time;
    }
    // Commit to the initial side across the +/- pi seam. Eyes move on the
    // first tick, neck follows through Attention and the stance moves last.
    const remaining=this.target-body.yaw;
    const age=body.time-this.start;
    // Load the support side before opening the leading foot. The chest
    // leads the pelvis, then unwinds over the last pair of contacts.
    this.twist=this.side*.25*ease((age-.085)/.21)*ease(Math.abs(remaining)/.52);
    this.opening=age>=.18 && age<.18+dt ? this.side : null;
    const goal=age<.295 ? 0 : clamp(remaining*4.6,-1.63,1.63);
    this.speed+=clamp(goal-this.speed,-5.8*dt,5.8*dt);
    if(Math.abs(remaining)<.006 && !body.stride.step){
      this.reset();
      return null;
    }
    return {rate:this.speed,look:clamp(remaining+this.side*this.offset,-1.19,1.19)};
  }
}
