import {arm} from './acting.mjs';
import {knee} from './idle-motion.mjs';

const upper=['spine','chest','neck','head','leftShoulder','rightShoulder',
  'leftElbow','rightElbow','leftHand','rightHand'];
const sides=['left','right'];
const distance=(a,b)=>Math.hypot(...a.map((x,i)=>x-b[i]));
const addY=([x,y,z],h)=>[x,y+h,z];
const ease=x=>(x=Math.max(0,Math.min(1,x)),x*x*(3-2*x));
const pulse=(x,a,b,c,d)=>ease((x-a)/(b-a))*(1-ease((x-c)/(d-c)));
const turn=(x,z,a)=>[x*Math.cos(a)+z*Math.sin(a),z*Math.cos(a)-x*Math.sin(a)];

// Bend and turn the ribcage around a fixed pelvis. Apply exactly the same
// rotation to the whole shoulder chain, in the character's own frame.
function recoil(p,lean,roll,yaw){
  const [hx,hy,hz]=p.hips;
  for(const key of upper){
    const v=p[key];
    const [x,z]=turn(v[0]-hx,v[2]-hz,-p.yaw);
    const [h,w]=turn(v[1]-hy,z,-lean);
    const [side,y]=turn(x,h,roll);
    const [px,pz]=turn(side,w,p.yaw+yaw);
    p[key]=[hx+px,hy+y,hz+pz];
  }
}

// A small reflex jump is local to the desktop renderer. The centre rises
// on a ballistic arc. Knee flexion absorbs the landing at the original feet.
function hop(p,t){
  const start=.145, flight=.214, air=t-start, land=air-flight;
  const lift=air>0 && land<0 ? .5*9.81*air*(-land) : 0;
  const sink=.027*pulse(t,.012,.087,.092,start)+.043*pulse(land,0,.096,.106,.42);
  if(!lift&&!sink)return;
  for(const k of ['hips',...upper])p[k]=addY(p[k],lift-sink);
  for(const side of sides){
    const hip=side+'Hip',joint=side+'Knee',foot=side+'Ankle',toe=side+'Toe';
    const a=p[hip],b=p[joint],c=p[foot];
    p[hip]=addY(a,lift-sink);
    if(lift){
      for(const key of [joint,foot,toe])if(p[key])p[key]=addY(p[key],lift);
    }else{
      // Use the previous bend pole. A straight knee needs a forward hint.
      const hint=[b[0]+.08*Math.sin(p.yaw),b[1],b[2]+.08*Math.cos(p.yaw)];
      p[joint]=knee(p[hip],c,hint,distance(a,b),distance(b,c));
    }
  }
}

const special=new Set(['touch-cover','touch-rear','touch-waist','touch-startle']);
const sideOf=(hit,i)=>hit.part.startsWith('left')?1:hit.part.startsWith('right')?-1:
  Math.sign(hit.side??i.tapSide)||1;
const blocked=(frame,p)=>frame.state!=='idle'||frame.grip||frame.recovery||p.rigid||p.held||
  p.ragdoll||p.brace||p.seated||p.support||p.leftSupport||p.rightSupport||
  p.leftBrace||p.rightBrace||p.invitation||
  // A zero-weight offer added by Reactions carries only the grooming smile.
  frame.pose?.offer||(p.offer&&p.offer.weight!==0);

// The response carries its own start time. A held press and its eventual
// release are one event. No motion here is ever sent back as solver input.
export class ContactMotion {
  start(id,s){
    if(!special.has(id))return;
    const i=s.interaction, hit=i.press??i.tap;
    if(!hit)return;
    const previous=this.action;
    if(previous?.id==='touch-startle' && s.t-previous.start<.8)return;
    if(previous?.id===id && s.t-previous.start<.9){
      previous.press=i.press;
      return;
    }
    this.action={id,zone:hit.zone,side:sideOf(hit,i),
      start:s.t,press:i.press,carry:0,cover:0,fold:0};
  }

  update(pose,s,weights={}){
    const {frame,interaction:i,t}=s;
    if(blocked(frame,pose)||s.guarded||s.events?.some(e=>e.type==='cancel'||e.type==='suspend')){
      this.action=null;
      return pose;
    }
    const a=this.action;
    if(!a)return pose;
    const age=t-a.start;
    if(age>=1.55){this.action=null;return pose;}
    const p={...pose,gaze:{...pose.gaze}};
    const side=a.side;
    if(a.id==='touch-startle'||a.id==='touch-waist'){
      const jump=a.id==='touch-startle';
      const k=pulse(age,.01,.17,.29,.86);
      // Draw the near elbow back and in. Keep both forearms pointing
      // down so the hands follow the hips through takeoff and landing.
      const fold=pulse(age,.035,.19,.36,1.02);
      arm(p,side,fold,[.09,-.34],[.15,.38]);
      if(jump){
        arm(p,-side,pulse(age,.058,.22,.28,.78),[.22,-.21],[.14,.53]);
        hop(p,age);
      }
      recoil(p,.069*k,-side*.079*k,-side*.11*k);
      return p;
    }
    const rear=a.zone==='hipBack';
    const close=a.cover=ease(age/.34)*(1-ease((age-.79)/.7));
    const fold=a.fold=pulse(age,.10,.40,.65,1.34);
    if(rear){
      arm(p,side,close,[.28,-.35],[-.38,-.14]);
      recoil(p,.14*close,-side*.065*close,side*.32*close);
      const yaw=p.headYaw-p.yaw;
      const turnLeft=Math.atan2(Math.sin(yaw),Math.cos(yaw))*side;
      p.headYaw+=side*Math.max(0,Math.min(.36,1.06-turnLeft))*close;
    }else{
      arm(p,side,close,[.053,.57],[-.78,2.91]);
      arm(p,-side,fold,[.05,.20],[-.70,1.84]);
      recoil(p,-.091*close,-side*.039*close,-side*.22*close);
      p.headYaw-=side*.25*close;
    }
    return p;
  }
}
