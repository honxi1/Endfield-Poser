import {incline} from './src/performance/portrait.mjs';

const clamp=(x,min=0,max=1)=>Math.max(min,Math.min(max,x));
const ease=x=>(x=clamp(x),x*x*(3-2*x));
const beat=(t,a,b,c,d)=>ease((t-a)/(b-a))*(1-ease((t-c)/(d-c)));
const mix=(a,b,w)=>a+(b-a)*w;

// Per local actor. Admit only an explicit touch-only down, and never infer a
// release from a missing pointer, a lost grant, or a stale solver packet.
export class Romance {
  reset(){this.active=false;this.track=this.effect=null;}

  sample({enabled,down,up,cancel,press,pointer,t}){
    if(!enabled || cancel){this.reset();return;}
    if(down){
      this.reset();
      this.active=true;
    }
    if(!this.active)return;
    if(up){
      const e=this.effect;
      // Leaning forward may move a lip marker under a parked pointer.
      // Only tolerate that drift within the same head and press slop.
      const still=e?.name==='near' && press && pointer &&
        Math.hypot(pointer.x-press.x0,pointer.y-press.y0)<=press.slop;
      if(!e || !this.track || !pointer?.part || this.track.part!==pointer.part ||
         (!still && this.track.zone!==pointer.zone) || press?.outside || press?.next || !press?.touchOnly){
        this.reset();return;
      }
      if(e.name==='near' && t-this.track.start>=.48){
        e.name='kiss';e.release=t;
      }else e.release=t;
      this.track=null;
      return;
    }
    if(this.effect?.release!=null)return;
    if(!press?.touchOnly || press.grabbed || press.locked || press.outside || !pointer?.part){
      this.reset();return;
    }
    if(press.next)return;
    const zone=pointer.zone;
    if(press.part!==pointer.part || (press.zone!==zone && !(zone==='ear' && press.zone==='neck')))return;
    const {x,y,scale}=pointer;
    if(!this.track || this.track.zone!==zone || this.track.since!==press.since){
      this.effect=null;
      const side=press.part.startsWith('left')?1:press.part.startsWith('right')?-1:
        Math.sign(pointer.surface?.[2]??press.side)||1;
      this.track={zone,part:press.part,side,start:t,since:press.since,x,y,scale,
        length:0,axis:null,forward:0,peak:0,used:false};
    }
    const a=this.track;
    const dx=(x-a.x)/a.scale,dy=(y-a.y)/a.scale;
    const dist=Math.hypot(dx,dy);
    if(dist>.22){this.reset();return;}
    if(a.used){
      if(this.effect?.name==='near' && Math.hypot(x-press.x0,y-press.y0)/a.scale>.038)this.reset();
      else {a.x=x;a.y=y;}
      return;
    }
    if(dist>=.002){
      a.x=x;a.y=y;
      a.length+=dist;
      a.axis??=[dx/dist,dy/dist];
      a.forward+=a.axis[0]*dx+a.axis[1]*dy;
      a.peak=Math.max(a.peak,a.forward);
    }
    const age=t-a.start;
    let name;
    switch(zone){
      case 'lips': if(age>=.32 && a.length<.045)name='near'; break;
      case 'chin': if(age>=.32 && (a.length<.023 || (press.y0-y)/scale>.012))name='chin'; break;
      case 'ear': case 'neck':
        if(age>=.22 && a.length>=.024 && a.length<age*.62)name='nuzzle';
        break;
      case 'collar': case 'chest':
        if(age>=.42 && a.length>=.04 && a.length<age*.52)name='heartbeat';
        break;
      case 'waist': if(age>=.25 && a.peak>.026 && a.peak-a.forward>.022)name='waist'; break;
      case 'palm': if(age>=.5 && a.length<.05)name='pinky'; break;
    }
    if(name){
      a.used=true;
      this.effect={name,side:a.side,start:t,hand:a.part};
    }
  }

  apply(input,pose){
    this.sample(input);
    const e=this.effect;
    if(!e)return;
    const t=input.t-e.start,side=e.side;
    const release=e.release==null?0:input.t-e.release;
    const kiss=e.name==='kiss';
    const fade=kiss?ease((release-.28)/.53):ease(release/.42);
    const hold=e.name==='near' || kiss || e.name==='pinky';
    const w=ease(t/.21)*(1-fade)*(hold?1:1-ease((t-1.26)/.72));
    if(fade>=1 || (!hold && t>=1.98)){
      this.effect=null;
      if(e.release!=null)this.reset();
      return;
    }
    const gaze=pose.gaze={...pose.gaze};
    let roll=0,yaw=0,pitch=0,bank=0,bend=0,lids=0,pout=0,blush=.62,look=0,down=0;
    switch(e.name){
      case 'chin':
        pitch=-.38;down=.12;bend=-.034;
        lids=.44*beat(t,0,.2,.31,.62);blush=.57;
        break;
      case 'near':case 'kiss':{
        const send=kiss?beat(release,0,.10,.21,.44):0;
        const relax=kiss?ease((release-.18)/.34):0;
        pitch=-.13;bend=-.115-.049*send;
        lids=(.72+.27*send)*(1-relax);pout=(.22+.52*send)*(1-relax);blush=.83;
        break;
      }
      case 'nuzzle':{
        const lean=beat(t,.1,.43,.78,1.36);
        roll=side*(.13+.33*lean);yaw=side*(.12-.32*lean);
        pitch=.08+.09*lean;bank=-.075*lean*side;
        lids=.86*lean;look=.31*side;blush=.74;
        break;
      }
      case 'heartbeat':{
        const beat1=beat(t,.03,.19,.24,.46),beat2=beat(t,.38,.52,.58,.85);
        bend=.04*(beat1+.76*beat2)-.035;pitch=.22-.29*ease((t-.42)/.74);
        yaw=-.28*side;roll=.16*side;look=.36*side;
        lids=.78*beat(t,.04,.23,.56,.91);blush=.87;
        break;
      }
      case 'waist':{
        const turn=beat(t,.14,.58,.92,1.4);
        bank=side*(.09-.05*turn);bend=.04;roll=-.3*side;
        pitch=.19-.25*turn;yaw=side*.52*turn;look=.52*side;
        lids=.84*beat(t,0,.18,.29,.49);
        break;
      }
      case 'pinky':
        pitch=.23*(1-ease((t-.4)/.65));yaw=.21*side;roll=.21*side;
        down=.48*(1-ease((t-.29)/.55));blush=.54;bank=-.04*side;
        break;
    }
    gaze.blink=Math.max(gaze.blink,w*lids);
    if(pout>0)pose.expression={...pose.expression,ou:w*pout};
    if(e.name==='chin' || e.name==='near' || kiss)
      return {name:e.name,blush:w*blush,lift:{w,pitch,bend,down}};
    incline(pose,bank*w,bend*w);
    const delta=pose.yaw+yaw-pose.headYaw;
    pose.headYaw+=Math.atan2(Math.sin(delta),Math.cos(delta))*w;
    pose.headPitch=mix(pose.headPitch,pitch,w);
    pose.roll=mix(pose.roll??0,roll,w);
    gaze.x=mix(gaze.x,look,w);gaze.y=mix(gaze.y,down,w);
    return {name:e.name,blush:w*blush,pinky:e.name==='pinky'?{hand:e.hand,weight:w}:null};
  }
}
