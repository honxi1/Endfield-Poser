import {canPet} from './sites.mjs';

const clamp = (x,lo=0,hi=1) => Math.max(lo,Math.min(hi,x));
const mix = (a,b,t) => a+(b-a)*t;
const smooth = x => (x=clamp(x),x*x*(3-2*x));
const delta = (a,b) => Math.atan2(Math.sin(b-a),Math.cos(b-a));
const sub = (a,b) => a.map((x,i)=>x-b[i]);
const add = (a,b) => a.map((x,i)=>x+b[i]);
const upper = ['spine','chest','neck','head','leftShoulder','rightShoulder',
  'leftElbow','rightElbow','leftHand','rightHand'];

// Changes apply to the display pose only. The host may omit screen points
// when no pointer or projection is available.
export class Reactions {
  pet=0;
  lean=0;
  look=0;
  eyes=0;
  eyesY=0;
  attentionWeight=0;
  guarded=false;
  faceSince=null;
  blinkAt=-Infinity;
  nextBlink=0;
  strokeSide=0;
  releasedSide=0;
  strokeDepth=0;
  releasedDepth=0;
  strokeSince=null;

  update(scene, pose, interaction, view, now, dt) {
    const {frame,attention}=scene;
    const {press,hover,cursor}=interaction;
    const physical=frame.recovery || pose.expression || pose.ragdoll || pose.rigid ||
      pose.seated || pose.support || pose.brace ||
      pose.leftSupport || pose.rightSupport || pose.leftBrace || pose.rightBrace;
    const approach=hover==='head' && cursor && attention?.visible && !attention.event;
    // The physical solver owns the complete pose throughout a fall or lift.
    if(physical || frame.state!=='idle' || frame.grip || pose.offer || pose.held){
      this.faceSince=null;
      this.pet=this.lean=this.look=this.eyes=this.eyesY=this.attentionWeight=0;
      this.strokeDepth=this.releasedDepth=this.strokeSide=this.releasedSide=0;
      this.strokeSince=null;
      this.guarded=false;
      if(!physical && !pose.offer && pose.gaze.wide>.01)
        return {...pose,expression:{surprise:.7*pose.gaze.wide}};
      return pose;
    }
    const stroking=!!(press?.stroke && now-press.stroke.time<190);
    const resting=!!(canPet(press) && !press.moved && !press.grabbed && !press.locked && now-press.since>=450);
    const petting=stroking || resting;
    this.guarded=false;
    const follow=(a,b,rate)=>mix(a,b,1-Math.exp(-dt*rate));
    // Keep the old tilt at its actual release weight. A fresh press must
    // never amplify it again as pet rises, even after a short pause.
    const rate=stroking?12:resting?4:4.5;
    // A release can have zero duration or share a frame with a new down.
    if(!petting || this.strokeSince!==press.since){
      this.releasedSide+=this.strokeSide*this.pet;
      this.releasedDepth+=this.strokeDepth*this.pet;
      this.strokeSide=this.strokeDepth=0;
    }
    this.strokeSince=petting?press.since:null;
    if(petting){
      this.strokeSide=follow(this.strokeSide,stroking?press.stroke.side:(press.side||0)*.25,rate);
      this.strokeDepth=follow(this.strokeDepth,stroking?clamp(press.stroke.depth??0,-1,1):0,9);
    }
    this.releasedSide=follow(this.releasedSide,0,rate);
    // The original depth and pet weight decayed together on release.
    this.releasedDepth=follow(this.releasedDepth,0,9+4.5);
    this.pet=follow(this.pet,petting ? 1 : 0,petting ? 9 : 4.5);
    let aim=0, aimY=0;
    const head=approach && view?.scale>0 &&
      (view.eyeCenter ?? view.project?.('head') ?? view.points?.head);
    if(head && Number.isFinite(head[0]) && Number.isFinite(head[1]) &&
       Number.isFinite(cursor.x) && Number.isFinite(cursor.y)){
      const [hx,hy]=head;
      aim=clamp((cursor.x-hx)/(.125*view.scale),-1,1);
      // Legacy hosts project a marker above the face. A measured neutral
      // eye line already accounts for the model's head size and tilt.
      aimY=clamp(((cursor.y-hy)/view.scale-(view.eyeCenter ? 0 : .06))/.14,-1,1);
      if(this.faceSince===null){
        this.faceSince=now;
        if(now>=this.nextBlink){
          this.blinkAt=now;
          this.nextBlink=now+2400;
        }
      }
    } else this.faceSince=null;
    const tracking=this.faceSince!==null;
    const trackingAge=tracking ? now-this.faceSince : 0;
    this.eyes=follow(this.eyes,aim,32);
    this.eyesY=follow(this.eyesY,aimY,32);
    this.attentionWeight=follow(this.attentionWeight,tracking?1:0,tracking?32:12);
    this.look=follow(this.look,trackingAge>=85 ? aim : 0,9);
    this.lean=follow(this.lean,trackingAge>=115 ? 1-.7*smooth((trackingAge-450)/750) : 0,10);
    const blink=ms=>smooth(ms/55)*(1-smooth((ms-65)/115));
    const reflex=.54*blink(now-this.blinkAt);
    const pet=this.pet;
    const surprise=.74*(pose.gaze.wide??0)*(1-pet);
    if(!tracking && Math.abs(this.eyes)+Math.abs(this.look)+this.lean+
        this.attentionWeight+pet+reflex+surprise<.002){
      this.releasedSide=this.releasedDepth=0;
      return pose;
    }
    const p={...pose,gaze:{...pose.gaze}};
    p.gaze.blink=Math.max(p.gaze.blink,.97*smooth(pet),reflex);
    p.gaze.x=clamp((1-pet)*mix(p.gaze.x,.48*this.eyes,.83*this.attentionWeight),-1,1);
    p.gaze.y=(1-pet)*mix(p.gaze.y,.48*this.eyesY,.87*this.attentionWeight);
    p.headYaw+=.16*this.look;
    const side=this.strokeSide+(pet?this.releasedSide/pet:0);
    p.headYaw+=delta(p.headYaw,p.yaw+.23*side)*pet;
    p.headPitch=mix(p.headPitch-.115*this.lean+.052*this.eyesY*this.lean,.24+.16*this.strokeDepth,pet)
      +.16*this.releasedDepth;
    p.roll=(p.roll??0)+.29*side*pet;
    if(surprise>.01)p.expression={surprise};
    else if(pet>.001)p.offer={weight:0,smile:.86*pet};
    return p;
  }
}
