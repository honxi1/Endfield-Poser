// Shared by the scene's optional contact channel and the performance entry.
// Leave this source self-contained for hosts that supply their own bodies.
// World-space XYZ vectors are metres. The time step is in seconds.
const clamp=x=>Math.min(1,Math.max(0,x));
const lerp=(a,b,f)=>a+(b-a)*f;
const ease=x=>{const t=clamp(x);return t*t*(3-2*t);};
const approach=(x,target,rate,dt)=>lerp(x,target,-Math.expm1(-rate*dt));
const length=([x,y,z])=>Math.sqrt(x*x+y*y+z*z);
const mul=([x,y,z],n)=>[x*n,y*n,z*n];
const mix=(a,b,t)=>[lerp(a[0],b[0],t),lerp(a[1],b[1],t),lerp(a[2],b[2],t)];

const zero=()=>[0,0,0];
const rise=(t,start,duration)=>ease((t-start)/duration);
const beat=(t,start,attack,end,release)=>rise(t,start,attack)*(1-rise(t,end,release));
const cheek=s=>s===1||s===-1;
const flag=x=>x===undefined||typeof x==='boolean';

export function validPerformance(p) {
  if(!p || typeof p!=='object' || Array.isArray(p) ||
     !flag(p.blocked) || !flag(p.interrupt) || !flag(p.comfort) ||
     (p.rubThreshold!==undefined && (!Number.isFinite(p.rubThreshold) || p.rubThreshold<.012 || p.rubThreshold>.1)) ||
     (p.hoverSide!==undefined && p.hoverSide!==0 && !cheek(p.hoverSide)))return false;
  if(p.events===undefined)return true;
  if(!Array.isArray(p.events) || p.events.length>128)return false;
  for(const e of p.events){
    if(!e || !['down','move','up','cancel'].includes(e.type))return false;
    if(e.type==='cancel')continue;
    if(e.zone!=='cheek' || !cheek(e.side) || !flag(e.previewed) ||
       !Array.isArray(e.delta) || e.delta.length!==3)return false;
    for(const x of e.delta)if(!Number.isFinite(x) || Math.abs(x)>100)return false;
  }
  return true;
}

function signals(side,phase){
  return {side,phase,delta:zero(),squint:0,blink:0,brow:0,pout:0,soft:0,
    look:[0,0],focus:0,yaw:0,pitch:0,roll:0,reach:0,rub:0,stroke:0};
}

function safeToAct(body){
  const p=body.pose;
  return body.state==='idle' && !body.grip && !body.lift && !body.recovery &&
    !p.rigid && !p.ragdoll && !p.held && !p.brace && !p.support && !p.seated &&
    !p.leftSupport && !p.rightSupport && !p.leftBrace && !p.rightBrace &&
    !p.offer && !p.invitation && p.hips[1]>.68 && p.head[1]-p.hips[1]>.4;
}

// A contact is measured in world metres from the initial press. The maximum
// excursion determines the consequence, the current one deforms the skin.
class Pull {
  constructor(event,prior){
    this.side=event.side;
    this.prior=prior;
    this.startle=event.previewed ? .28 : 1;
    this.age=0;
    this.peak=0;
    this.offset=zero();
    this.target=zero();
    this.load=0;
    this.released=null;
  }
  move(delta){
    const d=length(delta);
    this.peak=Math.max(this.peak,d);
    this.target=d<1e-7?zero():mul(delta,.020*Math.tanh(d/.056)/d);
  }
  follow(dt){
    this.age+=dt;
    this.offset=mix(this.offset,this.target,-Math.expm1(-dt/.042));
    const load=length(this.offset)/.020;
    this.load=approach(this.load,load,load>this.load?24:12,dt);
  }
  release(threshold=.030){
    this.released=0;
    this.rub=this.peak>=threshold;
    this.strength=ease((this.peak-.012)/.105);
    // A short pull gets one pass. Sustained pressure gets a second,
    // smaller pass. Pressure alone, without a pull, never starts an arm.
    this.passes=(this.strength>.78 || this.age>1.05)?2:1;
    this.delay=.10+.10*(1-this.strength);
    this.span=.50+.12*(1-this.strength);
    this.end=this.delay+.54+this.passes*this.span;
  }
  sample(dt){
    const released=this.released!==null;
    if(released)this.released+=dt;
    else this.follow(dt);
    const t=this.released??0,side=this.side;
    const decay=1-rise(t,0,.215);
    const a=signals(side,'contact');
    a.delta=mul(this.offset,decay);
    const pressure=this.load*(1-rise(t,.025,.31));
    const jolt=this.startle*beat(this.age+t,0,.055,.078,.17);
    a.squint=clamp(.94*ease(pressure*1.65)+.18*jolt);
    a.blink=.47*jolt+.11*pressure;
    a.brow=.44*pressure+.23*jolt;
    a.pout=.47*pressure+.14*jolt;
    a.focus=.72*pressure;
    a.look=[side*.53,.27];
    const withdraw=rise(this.age+t,.045,.14)*(pressure+.28*jolt);
    a.yaw=-side*.145*withdraw;
    a.roll=side*.082*withdraw;
    a.pitch=-.052*withdraw;
    if(!released){
      if(this.peak>.012)a.phase='pull';
      return a;
    }
    if(!this.rub){
      if(t>.48)return null;
      a.phase='release';
      // The host may add its own tap. Don't claim an arm for a small touch.
      return a;
    }
    const end=this.end;
    if(t>end+1.12)return null;
    const start=this.delay+.54;
    const u=Math.max(0,(t-start)/this.span);
    a.reach=beat(t,this.delay,.54,end,.61);
    a.stroke=u%1;
    a.rub=beat(t,start,.13,end-.16,.16)*(1-.22*clamp(u-1));
    const caress=.5-.5*Math.cos(2*Math.PI*u);
    const down=beat(t,.018,.116,end-.18,.28);
    const glance=beat(t,end+.05,.15,end+.54,.42);
    const check=beat(t,.12,.34,end-.10,.65);
    const tight=beat(t,.02,.18,end+.13,.57);
    const wince=beat(t,.04,.075,.135,.19);
    a.phase=t<this.delay?'flinch':t<start?'reach':t<end?'rub':t<end+.61?'lower':'lookBack';
    a.focus=Math.max(a.focus,down*.91,glance*.80);
    a.look=[side*(.43*down-.054*glance),.61*down-.055*glance];
    a.yaw+=side*(.12*check-.042*glance);
    a.pitch+=.13*check+.035*caress*a.rub-.048*glance;
    a.roll-=side*(.105*check+.035*caress*a.rub);
    a.blink=Math.max(a.blink,wince*(.48+.40*this.strength),.31*a.rub*caress);
    a.squint=Math.max(a.squint,a.rub*(.28+.42*caress));
    a.brow=Math.max(a.brow,(.34+.23*this.strength)*tight);
    a.pout=Math.max(a.pout,tight*(.26+.26*this.strength)+this.prior*.19*glance);
    a.soft=glance*.24*(1-this.prior)*(1-this.strength);
    return a;
  }
}

export class PerformanceDirector {
  memory={1:0,'-1':0};
  caution=0;
  side=0;
  comfort=0;
  pull=null;

  stop(){
    this.pull=null;
    this.caution=this.comfort=this.side=0;
  }

  step(dt,input={},body){
    const {events=[],hoverSide=0,comfort=false}=input;
    const fade=Math.exp(-dt*(comfort?2.1:.185));
    for(const side of [1,-1])this.memory[side]*=fade;
    if(input.interrupt)this.stop();
    if(input.blocked || !safeToAct(body)){
      this.stop();
      return null;
    }
    for(const e of events){
      if(e.type==='cancel'){this.stop();continue;}
      if(e.type==='down'){
        this.stop();
        this.pull=new Pull(e,this.memory[e.side]);
      }
      const c=this.pull;
      if(!c || c.side!==e.side || c.released!=null)continue;
      c.move(e.delta);
      if(e.type==='up'){
        c.release(input.rubThreshold);
        if(c.rub)this.memory[c.side]=clamp(c.prior+.42+.40*c.strength);
        else this.memory[c.side]*=.72;
      }
    }
    if(this.pull){
      const output=this.pull.sample(dt);
      if(output)return output;
      this.pull=null;
    }
    this.comfort=approach(this.comfort,comfort?1:0,comfort?3.4:2.5,dt);
    if(this.comfort>.025){
      const a=signals(0,comfort?'soothe':'exhale');
      a.soft=.39*this.comfort;
      a.blink=.28*this.comfort;
      a.pitch=.04*this.comfort;
      return a;
    }
    // Only a repeat approach to the same side elicits anticipation. A quiet
    // interval, a soft tap or a slow stroke of the hair lets it subside.
    if(hoverSide && this.side!==hoverSide){this.side=hoverSide;this.caution=0;}
    const risk=hoverSide?this.memory[hoverSide]:0;
    this.caution=approach(this.caution,risk,hoverSide?11:6,dt);
    if(this.caution<.028)return null;
    const a=signals(this.side,'wary');
    a.look=[this.side*.55,.15];
    a.focus=this.caution;
    a.yaw=-this.side*.18*this.caution;
    a.roll=this.side*.11*this.caution;
    a.squint=.28*this.caution;
    a.brow=.30*this.caution;
    a.pout=.23*this.caution;
    return a;
  }
}
