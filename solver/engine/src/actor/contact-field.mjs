// Fleeting world-space contacts. Each player hand contributes a bounded load,
// irrespective of how many joints its runtime reports. There are no grips here.
import {add,sub,mul,dot,length,limit,rotate,clamp,zero} from '../model/math.mjs';
import {validTarget} from '../model/interaction-points.mjs';
import {DT} from '../model/time.mjs';
import {endpoints} from '../motion/contact-support.mjs';

const sides=['left','right'];
const faces=['palm','back','edge','tip'];
const sites=new Set(['head','neck','spine','shoulders','trunk','chest','collar','belly','hips']);
for(const side of sides)for(const segment of ['UpperArm','Forearm','Wrist','Hand','Thigh','Calf','Foot'])
  sites.add(side+segment);
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];

export function validPalms(palms,surfaces){
  if(!palms||typeof palms!=='object'||Array.isArray(palms))return false;
  for(const side of Object.keys(palms)){
    const p=palms[side];
    if(!sides.includes(side)||!surfaces?.[side]?.length||
      !validTarget(p?.point)||!validTarget(p.back)||Math.abs(Math.hypot(...p.back)-1)>.002)return false;
  }
  return true;
}

export function validSurfaces(value){
  if(!object(value)||!Object.keys(value).every(k=>sides.includes(k)))return false;
  for(const side of sides){
    if(!Object.hasOwn(value,side))continue;
    const list=value[side];
    if(!Array.isArray(list)||list.length>19)return false;
    let used=0,impacts=0;
    for(const c of list){
      if(!object(c)||!sites.has(c.site)||!Number.isInteger(c.link)||c.link<0||c.link>=19||
        (used&(1<<c.link))||!validTarget(c.point)||!validTarget(c.normal)||Math.abs(length(c.normal)-1)>.002||
        !Number.isFinite(c.depth)||c.depth<=0||c.depth>.08||
        c.velocity!==undefined&&(!validTarget(c.velocity)||length(c.velocity)>5.001)||
        c.face!==undefined&&!faces.includes(c.face)||
        c.swept!==undefined&&typeof c.swept!=='boolean')return false;
      if(c.impact!==undefined&&(!Number.isFinite(c.impact)||c.impact<=0||c.impact>5||
        !c.velocity||-dot(c.normal,c.velocity)+.001<c.impact||++impacts>1))return false;
      used|=1<<c.link;
    }
  }
  return true;
}

// Exact critically damped response for a constant input over one simulation
// step. Integrate on the body clock, never once per eye or controller.
class Spring {
  x=zero();
  v=zero();
  step(goal,w){
    const a=Math.exp(-w*DT);
    let active=false;
    for(let i=0;i<3;i++){
      const d=this.x[i]-goal[i],q=this.v[i]+w*d;
      this.x[i]=goal[i]+(d+q*DT)*a;
      this.v[i]=(this.v[i]-w*q*DT)*a;
      active ||= Math.abs(this.x[i])>1e-6||Math.abs(this.v[i])>1e-5;
    }
    return active;
  }
}

function turn(v,angle){
  const m=length(angle);
  if(m<1e-8)return v;
  const k=mul(angle,1/m),c=Math.cos(m);
  return add(add(mul(v,c),mul(cross(k,v),Math.sin(m))),mul(k,dot(k,v)*(1-c)));
}

function load(c){
  // Compression only. Sliding friction vanishes with load, never acting
  // as a sticky constraint when the visitor withdraws.
  const n=c.normal,v=c.velocity??zero(),vn=dot(n,v);
  const slip=sub(v,mul(n,vn));
  const amount=clamp(c.depth/.047);
  const pressure=amount*(1+.18*clamp(-vn/.55));
  return {force:mul(sub(limit(mul(slip,.55),.21),n),pressure),pressure,slip:length(slip)};
}

// Split the reaction between the material segment's two endpoints when
// the character is hanging from constraints. Never change a pin target.
function applyLoad(body,site,point,force,impulse){
  const pins=body.anchors,lift=pins?.lift??body.lift;
  const doll=lift?.doll??pins?.doll;
  if(!doll)return;
  const [a,b]=endpoints(site).map(k=>doll[k]);
  if(!a||!b)return;
  const start=a.p.toArray(),axis=sub(b.p.toArray(),start);
  const t=clamp(dot(sub(point,start),axis)/Math.max(1e-6,dot(axis,axis)));
  for(const [node,weight] of [[a,1-t],[b,t]]){
    if(node.name===lift?.part||pins?.anchors.has(node.name)||pins?.drag?.part===node.name)continue;
    const dv=mul(force,weight*(impulse ? .073 : 5.4*DT)/Math.max(1,node.mass));
    node.v.x+=dv[0];node.v.y+=dv[1];node.v.z+=dv[2];
  }
}

// Sample once per host frame, including frames shorter than DT. A report
// must describe the current hands even when no body tick is due yet.
function sample(surfaces,impulse=false){
  const report={},forces=[];
  for(const source of sides){
    const list=surfaces?.[source];
    if(!list?.length)continue;
    const entries=[...list].sort((a,b)=>a.link-b.link);
    let total=0,peak=0,slip=0;
    const contacts=entries.map(c=>{
      const x=impulse?{force:mul(c.normal,-c.impact),pressure:c.impact,slip:0}:load(c);
      total+=x.pressure;peak=Math.max(peak,x.pressure);
      slip+=x.slip*x.pressure;
      return {c,...x};
    });
    let resultant=zero();
    const scale=peak/Math.max(1e-10,total);
    for(const {c,force} of contacts){
      const f=mul(force,scale);
      forces.push({source,f,point:c.point,site:c.site});
      resultant=add(resultant,f);
    }
    const areas=[...new Set(entries.map(c=>c.face).filter(Boolean))];
    report[source]={count:entries.length,pressure:clamp(peak),slip:slip/Math.max(total,1e-10),force:resultant,
      ...(areas.length?{faces:areas}:{})};
  }
  return {forces,report};
}

// The same world forces act at changing lever arms as the body moves.
// Opposing forces can cancel translation while still producing a twist.
function loads(forces,body,impulse=false){
  const pose=body.pose;
  const g={trunk:zero(),hip:zero(),neck:zero()};
  for(const side of sides){
    g[side+'Upper']=zero();g[side+'Lower']=zero();g[side+'Leg']=zero();
  }
  for(const {f,point,site} of forces){
    const side=site.startsWith('left')?'left':site.startsWith('right')?'right':null;
    if(body.anchors||body.lift)applyLoad(body,site,point,f,impulse);
    const arm=side&&/Arm$|Forearm$|Wrist$|Hand$/.test(site);
    const leg=side&&!arm;
    const lever=base=>limit(sub(point,pose[base]),.86);
    const transfer=arm ? .24 : leg ? .13 : 1;
    g.trunk=add(g.trunk,mul(cross(lever('hips'),f),transfer));
    g.hip=add(g.hip,mul(f,leg ? .46 : transfer));
    if(arm){
      const upper=side+'Upper',lower=side+'Lower';
      g[upper]=add(g[upper],cross(lever(side+'Shoulder'),f));
      if(site!==side+'UpperArm')g[lower]=add(g[lower],cross(lever(side+'Elbow'),f));
    }else if(leg){
      if(site!==side+'Foot')g[side+'Leg']=add(g[side+'Leg'],f);
    }else if(site==='head'||site==='neck'){
      g.neck=add(g.neck,cross(lever('neck'),f));
    }
  }
  return g;
}

export class ContactField {
  springs={};
  report={};
  last={};
  pending=null;
  held=null;
  // Apply a single change of velocity on the next physics tick. A packet
  // can contain zero, one or several fixed steps. Repeated impacts while
  // the hand stays down are not a continuous source of energy.
  prepare(body,surfaces){
    for(const side of sides){
      const strike=surfaces?.[side]?.find(c=>c.impact);
      if(!strike||body.time-(this.last[side]??-1)<.14)continue;
      this.last[side]=body.time;
      this.pending??={};
      this.pending[side]=[{site:strike.site,link:strike.link,point:[...strike.point],
        normal:[...strike.normal],impact:strike.impact}];
    }
    const {forces,report}=sample(surfaces);
    this.report=report;
    return forces;
  }
  step(body,forces=[]){
    const g=loads(forces,body);
    const impact=this.pending?loads(sample(this.pending,true).forces,body,true):null;
    this.pending=null;
    let active=false;
    const spring=(name,gain,max,rate)=>{
      const s=this.springs[name]??=new Spring();
      if(impact)s.v=limit(add(s.v,limit(mul(impact[name],gain*23),max*rate*1.75)),max*rate*2);
      if(s.step(limit(mul(g[name],gain),max),rate))active=true;
      return s.x;
    };
    const local=v=>rotate(v,-body.yaw);
    const t=local(spring('trunk',.152,.112,27));
    const neck=local(spring('neck',.74,.103,32));
    const hip=spring('hip',.019,.024,23);
    this.roll=-t[2];this.lean=t[0];this.twist=t[1];
    this.pitch=neck[0];this.yaw=neck[1];
    this.shift=[hip[0],Math.min(0,hip[1]),hip[2]];
    this.held=body.grip?.part??body.anchors?.lift?.part;
    for(const side of sides){
      this[side+'Upper']=spring(side+'Upper',.41,.175,32);
      this[side+'Lower']=spring(side+'Lower',.62,.18,35);
      this[side+'Leg']=spring(side+'Leg',.27,.29,29);
    }
    return active||forces.length>0;
  }
  arm(side,shoulder,elbow,hand){
    if(this.held?.startsWith(side))return [elbow,hand];
    const upper=this[side+'Upper'],lower=this[side+'Lower'];
    const joint=add(shoulder,turn(sub(elbow,shoulder),upper));
    return [joint,add(joint,turn(turn(sub(hand,elbow),upper),lower))];
  }
}
