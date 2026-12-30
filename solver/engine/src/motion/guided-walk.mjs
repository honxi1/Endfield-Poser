// Cooperative wrist walk. The stance planner owns foot contacts and the
// ground controller owns braking. No clip, wall clock or global state.
import {approach,clamp,ease,lerp} from '../model/math.mjs';
const {sin,cos,PI,max,min,abs}=Math;

export function guide(actor,speed,dt) {
  const s=actor.stride, g=actor.grip;
  const ready=(actor.gait==='B'||actor.gait==='C') && g?.wrist && !g.rigid &&
    g.guidance.mode==='together' && actor.attention.restTurn.target==null &&
    !actor.initiative.assisted && !actor.anchors && !actor.lift && !actor.recovery;
  if (!ready && !s.walk) return;
  const w=s.walk??={load:0,flow:0,upper:0,x:0,z:0,hip:0,roll:0,rise:0,
    chest:0,arm:0,lean:0,tilt:0,phase:0,side:0,bias:0};
  const aligned=(actor.velocity[0]*sin(actor.yaw)+actor.velocity[2]*cos(actor.yaw))/max(.01,speed);
  const weight=ready ? ease((speed-.36)/.28)*ease((aligned-.9)/.085)*
    (1-ease((g.guidance.pace-1.01)/.14))*(1-ease((abs(g.guidance.arc)-.05)/.21))*
    (1-ease((actor.tension-.064)/.19)) : 0;
  // Confirm a sustained low-load lead before committing to a longer step.
  // A short tug followed by a reversal stays on the reactive planner.
  w.steady=weight>.12 ? (w.steady??0)+dt : 0;
  w.ready=w.steady>=.95;
  w.released=!g;
  w.load=approach(w.load,w.ready?weight:0,w.ready?6:24,dt);
  w.flow=approach(w.flow,w.load,w.ready?9:22,dt);
  w.upper=approach(w.upper,actor.gait==='C'?1:0,15,dt);
  if (!ready && w.flow<1e-5 && !s.step?.guided) s.walk=null;
}

// Set duration only at takeoff. A switch never moves the planted foot
// or restarts a swing already underway.
export function timing(s,duration,shift,speed,turn,opening) {
  if (!s.walk?.ready || !s.last || opening || speed<=.43) return [duration,shift,0];
  const a=s.walk.flow*(1-ease((abs(turn)-.08)/.35))*(1-ease((abs(s.trend)-.17)/1.2));
  const period=min(lerp(.631,.561,clamp((speed-.75)/.25)),.574/max(.5,speed));
  const next=lerp(shift,.123*period,a);
  return [lerp(duration,period-next,a),next,a];
}

// A cooperative release can arrive after the regular planner has committed
// to a long step. Shorten only the remaining forward travel of the airborne
// foot, preserving its current velocity and landing at rest. Never move the
// planted ankle or add momentum to the root.
export function brakeSwing(s,step,position,velocity,dt) {
  if (!step.guided || !s.walk) return;
  const foot=s.feet[step.side], w=s.walk;
  const prior=step.previousFoot;
  if (w.released && !step.stop && prior) {
    const remaining=step.shift+step.duration-step.age+dt*(step.finishRate??1);
    if (remaining>.09) {
      const x=sin(step.heading),z=cos(step.heading);
      const project=p=>x*p[0]+z*p[2];
      const start=project(prior),speed=(step.forwardSpeed??0)/(step.finishRate??1);
      const goal=project(position)+project(velocity)*.095+.022;
      const target=max(goal,start+max(0,speed)*remaining*.20);
      step.stop={x,z,start,speed,target,remaining};
    }
  }
  const cut=step.stop;
  if (cut) {
    const {x,z,start,speed,target,remaining}=cut;
    const t=clamp(1-(step.duration+step.shift-step.age)/remaining);
    const at=start+(target-start)*t**3*(10+t*(-15+6*t))+speed*remaining*t*(1-t)**3*(1+3*t);
    const dz=at-x*foot.position[0]-z*foot.position[2];
    foot.position[0]+=x*dz;
    foot.position[2]+=z*dz;
  }
  if (prior) step.forwardSpeed=((foot.position[0]-prior[0])*sin(step.heading)+
    (foot.position[2]-prior[2])*cos(step.heading))/dt;
  step.previousFoot=foot.position;
}

// Lift the trailing heel before the voluntary handover. Preserve the anchor used by the planner.
export function heel(s,side){
  const w=s.walk,f=s.feet[side],k=side==='left'?1:-1;
  if(!w?.bias||k===w.side)return f;
  const t=w.bias;
  const z=.153*sin(t)+.133*(1-cos(t));
  return {...f,pitch:t,position:[f.position[0]+z*sin(f.yaw),f.position[1]+.082*(cos(t)-1)+.161*sin(t),f.position[2]+z*cos(f.yaw)]};
}
export function swing(s,st,u,size,arc,t){
  if(!s.walk || !st.guided)return;
  const f=s.feet[st.side],a=st.guided;
  if(st.heel==null)st.heel=s.walk.bias||0;
  const first=.312*(ease((t+.09)/.20)-ease(.45))*(1-ease((t-.13)/.19));
  const toe=(lerp(st.heel,.60*a,ease((t-.050)/.267))+first*a)*(1-ease((t-.383)/.353));
  const heel=.181*ease((t-.587)/.237)*(1-ease((t-.819)/.181));
  const tip=f.pitch;
  const air=.066*sin(PI*clamp(u+.16*u*(1-u)))**2 + .010*sin(PI*ease((u-.41)/.53))**2;
  // Roll the boot about its toe, then the heel. Flat ankle position is preserved at each end.
  f.pitch=tip*(1-a)+toe-heel*a;
  const h=ang=>.082*(cos(ang)-1)+(ang>=0?.161:-.054)*sin(ang);
  const dz=.153*sin(toe-heel*a)+.133*(1-cos(toe))-.049*(1-cos(heel*a));
  f.position[1]+=h(f.pitch)-h(tip)*(1-a)+a*(air-arc*(.016+.051*size));
  const travel=dz*(1-ease((t-.27)/.34))-.151*heel*a;
  f.position[0]+=travel*sin(f.yaw);f.position[2]+=travel*cos(f.yaw);
}

export function drive(s,step,phase,speed,dt) {
  const w=s.walk;
  if (!w) return;
  if (step) {
    w.side=step.side==='left'?1:-1;
    w.period=step.duration+step.shift;
    w.phase=phase;
  }
  const d=w.side,t=w.phase,a=w.flow,u=w.upper,r=PI*t,period=w.period??.4;
  w.bias=step && w.ready ? .312*step.guided*ease((t-.91)/.20) : 0;
  const follow=(key,target,k)=>{ w[key]=approach(w[key],target*a,k,dt); };
  // Zero net displacement over one contact cycle.
  follow('z',(sin(2*r+.23)-sin(.23))*.190*period*min(speed,1.06)/(2*PI),47);
  follow('hip',.088*d*cos(r+lerp(.04,-.285,u)),42);
  follow('roll',lerp(.032,.063,u)*d*sin(r+.79*u),32);
  follow('chest',.135*d*cos(r+.342),30);
  follow('arm',d*cos(PI*(t+.060)),42);
  const low=.004+.081*min(.58,speed*period)**2;
  const rise=lerp(-low,.0155,.5-.5*cos(2*PI*(t-.042)))-.018*Math.exp(-(((t-.89)/.116)**2));
  const load=-.0036*Math.exp(-(((t-.138)/.096)**2))-.018*Math.exp(-(((t+.11)/.116)**2));
  follow('rise',rise+load,50);
  follow('lean',.019*sin(2*r+.8)*u,23);
  follow('tilt',.010*d*sin(r+.52)*u,26);
  follow('x',d*lerp(-.0075*sin(r),.008*sin(r)-.018*cos(r),u),26);
}

export function coordinate(w,k,swing,held) {
  if (!w.upper) return;
  const blend=w.flow*w.upper;
  swing.shoulder[2]=swing.shoulder[2]*(1-blend)+w.upper*k*.19*sin(w.chest);
  swing.shoulder[0]=swing.shoulder[0]*(1-blend)+w.upper*k*.19*(cos(w.chest)-1);
  if (held) return;
  const sw=k*w.arm,theta=.122+.334*sw,out=.082-.014*sw;
  // Reference-arm metres. solvePose applies the avatar scale once.
  const len=.521-.012*sw-.012*sw*sw;
  const r=Math.sqrt(max(0,len*len-out*out));
  const target=[out*k,-r*cos(theta),r*sin(theta)];
  swing.offset=swing.offset.map((v,i)=>lerp(v,target[i],blend));
}
