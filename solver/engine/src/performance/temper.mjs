// One interaction can run through several SDK states. Keep the cause until
// the body has actually settled, including a release that lands on its feet.
export const consequences=[
  ['air-resist','提起她，让双脚失去支撑一会儿','她找支点，悬空的腿交替收起和伸出','worry','flinch','worry']
];

const dustChance=.4;
const clamp=x=>Math.min(1,Math.max(0,x));
const length=v=>Math.hypot(...v);
const dist=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
const follow=(a,b,rate,dt)=>a+(b-a)*(1-Math.exp(-rate*dt));
const sideOf=(part,i)=>part.startsWith('right')?-1:part.startsWith('left')?1:
  Math.sign(i.press?.side)||1;

export function stable(f){
  const p=f.pose;
  return f.state==='idle' && !f.grip && !f.recovery && !p.rigid && !p.held &&
    !p.support && !p.brace && !p.offer && !p.ragdoll && !p.seated &&
    p.hips[1]>.74 && p.head[1]>p.hips[1]+.45 &&
    Math.max(p.leftAnkle[1],p.rightAnkle[1])<.13 && length(f.velocity)<.2;
}

class Episode {
  constructor(part,i,t){
    this.part=part;
    this.side=sideOf(part,i);
    this.began=t;
    this.pinSince=this.airSince=this.upright=null;
    this.load=this.distress=this.peakPull=this.drop=this.pain=0;
    this.fell=this.rose=this.wasLow=this.air=this.struggled=false;
  }

  held(s){
    const {frame:f,t,dt}=s, {grip:g,pose:p}=f;
    const hanging=f.state==='suspended';
    this.airSince=hanging?this.airSince??t:null;
    this.air ||= hanging;
    const timeUp=hanging?t-this.airSince:0;
    const speed=this.target?dist(g.target,this.target)/Math.max(.008,dt):0;
    this.target=g.target;
    const load=hanging && timeUp>.11 ? .68+.22*clamp(timeUp)+.1*clamp(speed) : 0;
    if(hanging!==this.hanging){
      this.hanging=hanging;
      this.load=0;
      this.clear=0;
      this.resisting=null;
    }
    this.load=follow(this.load,load,load>this.load?11:7,dt);
    this.distress+=dt*this.load;
    if(this.load<.055 || !hanging || timeUp<.11){
      this.resisting=null;
      return null;
    }
    if(this.resisting==null && this.load<.20)return null;
    this.resisting??=t;
    const age=t-this.resisting;
    const strain=clamp(this.load);
    // Keep breathing room between efforts even if held indefinitely.
    const fatigue=1-.38*clamp((age-3)/5);
    // A land reflex can appear for only one or two samples while swaying.
    // Wind down the previous effort instead of dropping a raised foot.
    const carrying=this.clear>0;
    this.clear=clamp(this.clear+(p.reflex==='land'?-1:1)*dt/.14);
    const weight=clamp(age/.18)*strain*fatigue*this.clear;
    const kind='air-resist';
    this.struggled ||= weight>.27;
    return {part:g.part,age,side:this.side,weight,strain,airborne:true,carrying,kind};
  }

  observe({frame:f,t,scene}){
    const p=f.pose;
    this.upright=stable(f) && !scene?.turning?this.upright??t:null;
    if(f.recovery)this.fell=true;
    if(f.state==='rise' && !f.grip)this.rose=true;
    if(f.state==='landing' || f.recovery || f.state==='rise'){
      this.pain=Math.max(this.pain,p.expression?.pain??0);
      this.drop=Math.max(this.drop,-f.velocity[1]);
      // A low ankle, pain, landing or an assisted rise does not prove a
      // drop. Check the trunk after the hand has actually let go.
      if(!f.grip && f.state==='landing' && p.hips[1]<.5 && p.head[1]<.76)this.wasLow=true;
      if(this.wasLow && f.state==='rise')this.fell=true;
    }
  }
}

export class Temper {
  constructor(random=Math.random){this.random=random;}

  episode=null;
  protest=null;
  effort=null;
  wary=0;
  anger=0;
  soothing=0;
  lastFall=-Infinity;
  nextWary=-Infinity;
  warySince=-Infinity;
  warySide=1;

  get guarded(){return false;}
  get active(){return !!this.effort;}

  update(s){
    const {t,frame:f,interaction:i,events,commands,dt}=s;
    if(s.action==='reset' || events.some(e=>e.type==='suspend')){
      Object.assign(this,new Temper(this.random));
      return null;
    }
    let signal=null;
    const grabbed=commands.find(c=>c[0]==='grab');
    const part=f.grip?.part??grabbed?.[1];
    if(part && (!this.episode || this.episode.part!==part || this.episode.released)){
      this.episode=new Episode(part,i,t);
      this.effort=null;
    }
    const ep=this.episode;
    if(ep){
      ep.observe(s);
      if(ep.rose && (i.active || events.some(e=>e.type==='down'||e.type==='cancel')))ep.rose=false;
      if(f.grip && !f.recovery && f.state!=='rise'){
        const old=this.effort;
        this.effort=ep.held(s);
        if(this.effort && this.effort.kind!==old?.kind && ep.lastKind!==this.effort.kind){
          signal=ep.lastKind=this.effort.kind;
        }
      }else{
        ep.released=true;
        const effort=this.effort;
        if(effort?.airborne && !f.grip && f.state==='landing' && f.pose.rigid?.airborne &&
           !f.recovery && effort.weight>.02){
          // Freeze the phase on release. Only the existing pose unwinds,
          // and only while the feet have clearance for that motion.
          effort.releasing=true;
          effort.releaseTime??=t-dt;
          effort.initial??=effort.weight;
          const u=clamp((t-effort.releaseTime)/.15);
          effort.weight=effort.initial*(1-u*u*(3-2*u));
        }else this.effort=null;
      }

      if(ep.upright!=null && t-ep.upright>=.22 && !this.effort){
        if(ep.fell && ep.rose){
          const p=f.pose;
          if(!s.guarded && !p.expression && !p.invitation &&
             !p.leftSupport && !p.rightSupport && !p.leftBrace && !p.rightBrace &&
             p.gaze?.phase!=='checkHand' && s.scene?.attention?.partner?.activity!=='check_hand' &&
             !s.scene?.attention?.event && !(i.hover && s.now-i.motion?.now<350) &&
             this.random()<dustChance)signal='dust-off';
        }
        this.episode=null;
      }
    }
    this.anger=0;
    this.protest=null;
    this.wary=0;
    return signal;
  }
}
