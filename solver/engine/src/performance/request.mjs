import {validPerformance} from './director.mjs';
import {directTouchSite} from './sites.mjs';

const finite=Number.isFinite;
const object=x=>x!=null && typeof x==='object' && !Array.isArray(x);
const vector=(v,n=3)=>Array.isArray(v) && v.length===n && finite(v[0]) && finite(v[1]) && (n===2 || finite(v[2]));
const optional=(x,check)=>x==null || check(x);
const numbers=(o,...fields)=>fields.every(k=>optional(o[k],finite));
const point=p=>object(p) && finite(p.x) && finite(p.y);
const boundedList=(list,test)=>Array.isArray(list) && list.length<=128 && Array.from(list).every(test);
const joints=['hips','spine','chest','neck','head',...['left','right'].flatMap(side=>
  ['Shoulder','Elbow','Hand','Hip','Knee','Ankle'].map(joint=>side+joint))];
const part=x=>joints.includes(x) || x==='leftToe' || x==='rightToe';
const positive=x=>finite(x) && x>0;
const directTouch=t=>object(t)&&['left','right'].includes(t.hand)&&
  ['thumb','index','middle','ring','little','palm'].includes(t.source)&&
  directTouchSite(t.part,t.zone,t.side)&&
  finite(t.since)&&vector(t.point)&&vector(t.velocity)&&vector(t.normal)&&
  Math.abs(Math.hypot(...t.normal)-1)<.001&&finite(t.depth)&&t.depth>=0&&t.depth<=.25;
const directTouches=list=>Array.isArray(list)&&list.length<=2&&Array.from(list).every(directTouch)&&
  (list.length<2||list[0].hand!==list[1].hand);
const hit=h=>object(h) && part(h.part) && finite(h.since) &&
  numbers(h,'side','x','y','x0','y0','caressTime') && optional(h.scale,positive) &&
  optional(h.origin,vector) && optional(h.right,vector) && optional(h.up,vector) &&
  optional(h.surface,v=>vector(v) && Math.abs(Math.hypot(v[0],v[1])-1)<.001 && Math.abs(v[2])<=1) &&
  (!h.stroke || (finite(h.stroke.time) && finite(h.stroke.side) && numbers(h.stroke,'depth') &&
    ['x','y','x0','y0'].every(k=>finite(h[k])) && positive(h.scale)));

function validFrame(f){
  if(!object(f) || !object(f.pose) || !finite(f.time) || f.time<0 ||
     typeof f.state!=='string' || !f.state ||
     !optional(f.velocity,vector) || !numbers(f,'tension','steps'))return false;
  const p=f.pose;
  if(!joints.every(k=>vector(p[k])) || !optional(p.leftToe,vector) || !optional(p.rightToe,vector) ||
    !finite(p.yaw) || !numbers(p,'headYaw','headPitch','roll') ||
    !['support','brace','leftSupport','leftBrace','rightSupport','rightBrace'].every(k=>
      optional(p[k],x=>typeof x==='boolean'||finite(x))) ||
    !optional(p.gaze,g=>object(g) && numbers(g,'x','y','blink','wide')) ||
    !optional(p.grasp,g=>object(g) && numbers(g,'weight')))return false;
  if(f.grip && (!part(f.grip.part) || !vector(f.grip.target)))return false;
  if(p.rigid && !vector(p.rigid.target))return false;
  return true;
}

// Validate a complete tick before advancing any of the actor's clocks.
export function validStep(r){
  const {dt,frame,interaction:i={},view={},scene={},events=[],commands=[]}=r;
  return finite(dt) && dt>=0 && dt<=.1 && optional(r.now,finite) && validFrame(frame) &&
    object(scene) && optional(scene.offer?.part,part) && optional(scene.attention?.event?.part,part) &&
    optional(r.contact,validPerformance) && object(i) && optional(i.retireArms,x=>typeof x==='boolean') &&
    optional(i.touches,directTouches)&&
    optional(i.tap,hit) && optional(i.press,hit) && optional(i.fear,x=>typeof x==='boolean') &&
    optional(i.touchStyle,x=>x==='warm'||x==='cover') &&
    optional(i.hover,part) && optional(i.cursor,point) && numbers(i,'tapSide') &&
    object(view) && optional(view.right,vector) && optional(view.up,vector) &&
    optional(view.scale,positive) && optional(view.bearing,finite) &&
    optional(view.eyeCenter,v=>vector(v,2)) &&
    optional(view.points,map=>object(map) && Object.values(map).every(v=>vector(v,2))) &&
    boundedList(events,e=>object(e) && typeof e.type==='string' && numbers(e,'x','y')) &&
    boundedList(commands,c=>Array.isArray(c) && typeof c[0]==='string' && (c[0]!=='grab'||part(c[1])));
}

// A host can reuse its input buffers or send fresh JSON objects each frame.
// Object identity inside detectors lasts exactly as long as the contact.
export function contactSample(previous,next){
  if(!next)return null;
  if(!previous || previous.since!==next.since || previous.part!==next.part ||
     previous.zone!==next.zone)return {...next};
  for(const key of Object.keys(previous))if(!Object.hasOwn(next,key))delete previous[key];
  for(const key of Object.keys(next))if(key!=='__proto__')previous[key]=next[key];
  return previous;
}

export function baseFrame(frame){
  const p=frame.pose;
  return {...frame,velocity:frame.velocity??[0,0,0],tension:frame.tension??0,steps:frame.steps??0,
    pose:{...p,headYaw:p.headYaw??p.yaw,headPitch:p.headPitch??0,roll:p.roll??0,
      gaze:{x:0,y:0,blink:0,wide:0,phase:'idle',...p.gaze}}};
}
