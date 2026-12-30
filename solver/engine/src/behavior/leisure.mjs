import {approach,clamp,dot,rotate,segment,sub} from '../model/math.mjs';

// Optional quiet activities. Times are seconds on the scene clock. Pick among
// eligible actions, leaving long gaps and never queuing work during a grab.
// name, initial wait, cooldown, relative weight, minimum and maximum length
const stationary=[
  ['think',18,105,2,.3,.3],
  ['stretch',35,140,1.4,.3,.3],
  ['yawn',54,160,1.2,.3,.3],
  ['nap',65,155,3,8,19],
  ['check_hand',115,210,.45,1.48,1.48],
];
const choices=[
  ['squat',12,72,3,5,10],
  ['stroll',12,55,3,2.6,3.4],
  ...stationary,
];

export class Leisure {
  constructor(seed,stationaryIdle=false){
    this.seed=seed;
    this.stationaryIdle=stationaryIdle;
    this.until=new Map();
    this.next=this.range(15,29);
    this.glance=this.range(2.6,5.3);
    this.rested=0;
    this.squat=this.sleep=this.drive=0;
    this.current=null;
  }
  range(a,b){
    this.seed=(Math.imul(this.seed,1664525)+1013904223)>>>0;
    return a+(b-a)*this.seed/4294967296;
  }
  choose(b){
    const t=b.time;
    const actions=this.stationaryIdle?stationary:choices;
    const pool=actions.filter(([id,delay])=>id!==this.last && t-this.rested>=delay &&
      t>=(this.until.get(id)??0));
    if(!pool.length){this.next=t+6;return;}
    let pick=this.range(0,pool.reduce((sum,row)=>sum+row[3],0));
    const [kind,,cool,,lo,hi]=pool.find(row=>(pick-=row[3])<=0);
    this.last=kind;
    this.until.set(kind,t+cool);
    const duration=this.range(lo,hi);
    this.next=t+duration+this.range(14,36)+(kind==='nap'?12:0);
    const cue=this.current={kind,start:t,end:t+duration,side:this.range(0,1)<.5?-1:1};
    if(kind==='stroll'){
      // Aim relative to the last user-selected place, not each new footfall.
      this.home??=b.position.slice();
      cue.axis=rotate([1,0,0],b.restYaw??b.yaw);
      const x=dot(sub(b.position,this.home),cue.axis);
      const [left,right]=b.attention.partner.walkRoom??[1,1];
      const room=s=>Math.min(s<0?left:right,.75-s*x);
      if(Math.abs(x)>.18)cue.side=-Math.sign(x);
      if(room(cue.side)<.43 && room(-cue.side)>room(cue.side))cue.side*=-1;
      cue.distance=Math.min(this.range(.43,.68),room(cue.side));
      if(cue.distance<.32){this.current=null;return;}
      cue.from=b.position.slice();
    }
  }
  advance(b,dt){
    const a=b.attention,p=a.partner,t=b.time;
    const contact=b.grip || b.lift || b.anchors || b.recovery || b.gesture || b.offer || b.offerTail ||
      a.hover || a.event || p.busy || !!p.evade || b.petWeight>.02;
    if(contact){
      if(!this.interrupted){
        this.wait=this.range(14,29);
        this.lookWait=this.range(4,10);
      }
      this.rested=t;
      this.next=t+this.wait;
      this.glance=t+this.lookWait;
      if(b.grip||b.lift||b.anchors||b.recovery||p.evade)this.home=null;
      if(b.offer)this.until.set('check_hand',Math.max(this.until.get('check_hand')??0,t+120));
    }
    this.interrupted=!!contact;
    if(contact || p.pauseIdle || (this.current && t>=this.current.end)){
      if(this.current)this.glance=Math.max(this.glance,t+this.range(5,15));
      this.current=null;
    }
    if(!contact && !p.pauseIdle && !this.current && b.state==='idle' && a.restTurn.target==null){
      if(t>=this.next)this.choose(b);
      else if(t>=this.glance && t+3<this.next){
        this.current={kind:'look_around',side:this.range(0,1)<.5?-1:1,start:t,end:t+this.range(.75,1.95)};
        this.glance=t+this.range(9,24);
      }
    }
    const c=this.current;
    const weight=c?segment(0,1.1,t-c.start)*segment(0,1.2,c.end-t):0;
    this.squat=approach(this.squat,c?.kind==='squat'?weight:0,contact?4:14,dt);
    this.sleep=approach(this.sleep,c?.kind==='nap'?weight:0,contact?14:10,dt);
    this.drive=0;
    if(c?.kind==='stroll'){
      const left=c.distance-c.side*dot(sub(b.position,c.from),c.axis);
      const speed=clamp(left*3,0,.41)*segment(.26,.66,t-c.start)*segment(0,.48,c.end-t);
      this.drive=9.5*speed*c.side;
    }
  }
}
