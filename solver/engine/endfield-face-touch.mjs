import {incline} from './src/performance/portrait.mjs';
import {Quaternion,Euler} from 'three';

const unit=x=>Math.max(0,Math.min(1,x));
const ease=x=>(x=unit(x),x*x*(3-2*x));
const mix=(a,b,t)=>a+(b-a)*t;
const angle=x=>Math.atan2(Math.sin(x),Math.cos(x));
const faceChannels=['blink','oh','ou','efSmile','efWinkL','efWinkR'];
const faceZone=z=>z==='lips' || z==='chin' || z==='cheek';

// Let a lifted chin follow the pointer past the lower lip. The actor's
// response can move the landmarks even when the mouse is parked.
export function facePointer(raw,press) {
  if(!press?.touchOnly || press.outside || press.part!=='head' || raw?.part!=='head' ||
     raw.zone===press.zone || !faceZone(press.zone) || press.zone==='cheek')return raw;
  const x=(raw.x-press.x0)/press.scale,y=(raw.y-press.y0)/press.scale;
  const close=press.zone==='chin'? Math.abs(x)<.037 && y>-.084 && y<.026 : Math.hypot(x,y)<.033;
  return close?{...raw,zone:press.zone}:raw;
}

// The target rig has independent mouth, brow and wink tracks. These remain
// available when the solver owns both arms or is balancing on an anchor.
export class FaceTouch {
  step({press:p,t,dt,up,cancel,blocked,allowPose,arm,phase},pose){
    const canTouch=p?.part==='head' && faceZone(p.zone) && !p.outside &&
      !p.pulling && !p.grabbed && !p.locked && !p.pinned;
    if(cancel || blocked || (p && !canTouch)){
      this.hit=null;
      return;
    }
    if(canTouch){
      if(this.hit?.since!==p.since || this.hit.zone!==p.zone){
        this.hit={since:p.since,start:t,zone:p.zone,side:Math.sign(p.side)||1,travel:0,lift:0};
      }
      const dx=(p.x-p.x0)/p.scale,dy=(p.y0-p.y)/p.scale;
      this.hit.travel=Math.max(this.hit.travel,Math.hypot(dx,dy));
      this.hit.lift+=-Math.expm1(-26*dt)*(unit(dy/.055)-this.hit.lift);
      if(up)this.hit.end=t;
    }
    const h=this.hit;
    if(!h)return;
    if(!p && h.end==null){this.hit=null;return;}
    const age=t-h.start,elapsed=h.end==null?0:Math.max(0,t-Math.max(h.end,h.start+.34));
    const w=ease(age/.14)*(1-ease(elapsed/.48));
    if(elapsed>=.48){this.hit=null;return;}
    const settle=ease((age-.14)/.32),startle=1-settle;
    const side=h.side;
    let pitch=0,yaw=0,roll=0,bank=0,bend=0,blink=0,oh=0,ou=0,smile=0,wink=0;
    if(h.zone==='cheek'){
      const tug=unit(h.travel/.055);
      yaw=side*(.28-.48*tug);roll=side*(.43-.29*tug);pitch=.08-.13*tug;
      bank=-side*.076*(1-tug);bend=-.04;
      blink=.42+.23*startle;wink=.58;smile=.65-.36*tug;ou=.46*tug;
    }else if(h.zone==='lips'){
      // Open briefly on contact, purse, then look back up on release.
      pitch=-.22*startle+.08*settle;
      bend=.068*startle-.083*settle;blink=.92*startle+.35*settle;
      oh=.58*startle;ou=.56*settle;smile=.2*settle;
    }else{
      pitch=-.35-.14*h.lift;
      bend=-.075;blink=.55*startle+.15*settle;smile=.63*settle;oh=.26*startle;
    }
    // Never move the torso or alter the reach of a fixed limb. During
    // self-grooming the arm solver already used the current face orientation.
    const release=phase==='flinch' && h.end!=null?1-ease((t-h.end)/.10):1;
    const body=allowPose && !arm?(1-ease(elapsed/.48))*release:0;
    if(body && h.zone==='cheek'){
      const turn=w*release;
      incline(pose,bank*turn,bend*turn);
      const delta=pose.yaw+yaw-pose.headYaw;
      pose.headYaw+=turn*angle(delta);
      pose.headPitch=mix(pose.headPitch,pitch,turn);
      pose.roll=mix(pose.roll??0,roll,turn);
      pose.gaze={...pose.gaze,x:mix(pose.gaze.x,0,turn),y:mix(pose.gaze.y,0,turn)};
    }
    return {zone:h.zone,pitch,yaw,roll,bend,body,w,blink:blink*w,side,wink:wink*w,smile:smile*w,oh:oh*w,ou:ou*w,
      blush:w*(h.zone==='lips'?.64:.54)};
  }

  // Capture the displayed offsets on a change of ownership, even if that
  // frame was itself mid-transition. Keep the camera and physics live.
  transition({press,t,cancel,overHead},face,flirt,pose,base,mobile,locked){
    const pet=press?.part==='head' && !press.outside && !press.grabbed &&
      (press.zone==='hair' || press.zone==='forehead');
    const extra=flirt?.lift;
    const zone=face?.zone??(extra?(flirt.name==='chin'?'chin':'lips'):pet?'hair':null);
    const mode=locked?'locked':mobile?'free':null;
    const lift=face?.zone!=='cheek' && !!face?.body;
    const changed=zone!==this.zone || (zone && press && this.since!==press.since) ||
      lift!==this.lifting || (this.extra && !extra) || mode!==this.mode;
    if(changed){
      this.start=t;
      this.duration=cancel ? .16 : this.last && zone ? .24 : .19;
      this.from=mode && mode===this.mode?this.last:null;
      this.zone=zone;
      this.mode=mode;
      this.lifting=lift;
    }
    if(press)this.since=press.since;
    this.extra=!!extra;
    this.fade=ease((t-this.start)/this.duration);
    if(this.fade>=1)this.from=null;
    // Remember the gaze while hovering, before the press clears the hover.
    this.last=mode && (zone || this.from || overHead)?{}:null;
    if(!mobile || !this.last)return;

    const w=lift?face.body:0;
    let pitch=mix(pose.headPitch,face?.pitch??0,w);
    let bend=(face?.bend??0)*w;
    let down=mix(pose.gaze.y,face?.zone==='chin'?.24:0,w);
    if(extra){
      pitch=mix(pitch,flirt.name==='chin'?Math.min(pitch,extra.pitch):extra.pitch,extra.w);
      bend=mix(bend,extra.bend,extra.w);
      down=mix(down,extra.down,extra.w);
    }
    const old=this.from,fade=zone || old?this.fade:1;
    const blend=(key,value)=>this.last[key]=mix(old?.[key]??0,value,fade);
    incline(pose,0,blend('bend',bend));
    pose.headPitch=base.headPitch+blend('pitch',pitch-base.headPitch);
    pose.headYaw=base.headYaw+blend('yaw',angle(pose.headYaw-base.headYaw));
    pose.roll=(base.roll??0)+blend('roll',(pose.roll??0)-(base.roll??0));
    const eye=(key,target)=>Math.max(-1,Math.min(1,base.gaze[key]+blend(key,target-base.gaze[key])));
    pose.gaze={...pose.gaze,x:eye('x',pose.gaze.x),y:eye('y',down)};
  }

  // A planted wrist must never inherit any of the transition.
  anchoredHead(rot,face){
    if(!this.last)return;
    const head=new Quaternion().fromArray(rot[4]),target=new Quaternion();
    if(face){
      const room=unit((.90-head.angleTo(new Quaternion()))/.32);
      const aim=new Quaternion().setFromEuler(new Euler(face.pitch,face.yaw,-.45*face.roll,'YXZ'));
      target.slerp(aim,.58*room*face.w);
    }
    this.last.local=this.from?.local?.clone().slerp(target,this.fade)??target;
    rot[4]=head.multiply(this.last.local).normalize().toArray();
  }

  expression(expr,blush,blink){
    if(!this.last)return blush;
    if(this.from){
      for(const key of faceChannels)expr[key]=mix(this.from.expr[key],expr[key],this.fade);
      expr.blink=Math.max(blink,expr.blink);
      blush=mix(this.from.blush,blush,this.fade);
    }
    this.last.expr=expr;
    this.last.blush=blush;
    return blush;
  }
}

export function expressFace(expr,face,flirt){
  expr.efSmile=expr.efWinkL=expr.efWinkR=0;
  if(!face)return;
  const kissing=flirt?.name==='near' || flirt?.name==='kiss';
  expr.blink=Math.max(expr.blink,face.blink);
  expr.efSmile=face.smile;
  expr[face.side>0?'efWinkL':'efWinkR']=face.wink*(1-expr.blink);
  expr.oh=Math.max(expr.oh,face.oh);
  if(kissing)expr.ou=Math.min(1,expr.ou+(1-flirt.lift.w)*face.ou);
  else expr.ou=Math.max(expr.ou,face.ou);
  expr.oh=Math.min(expr.oh,1-expr.ou);
}
