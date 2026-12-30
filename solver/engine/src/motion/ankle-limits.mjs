import {add,clamp,dot,flat,length,mul,sub,turnTowards} from '../model/math.mjs';

const radius=Math.hypot(.15,.045);
// Measured from knee -> ankle, the neutral toe ray is 73 degrees off
// the shin. Leave room both to point a loose foot and to load a bent leg.
const lo=Math.cos(102*Math.PI/180), hi=Math.cos(30*Math.PI/180);
const unit=(v,fallback)=>length(v)>1e-8 ? mul(v,1/length(v)) : fallback;
const across=([x,,z])=>[z,0,-x];

function floorCircle(v,prior,y) {
  const out=mul(unit(flat(v),unit(flat(prior),[0,0,1])),Math.sqrt(1-y*y));
  out[1]=y;
  return out;
}

// Project the toe onto its existing sphere around the ankle. At floor
// contact the sphere becomes a horizontal circle. Enforce the same shin
// limit on that circle so clearing the floor cannot refold the ankle.
function project(v,shin,y,prior) {
  const d=dot(shin,v), c=clamp(d,lo,hi);
  if (d!==c) {
    const pole=t=>sub(t,mul(shin,dot(t,shin)));
    const tangent=unit(pole(v),unit(pole(prior),unit(across(shin),[1,0,0])));
    v=add(mul(shin,c),mul(tangent,Math.sqrt(1-c*c)));
  }
  if (v[1]>=y) return v;
  const r=Math.sqrt(1-y*y);
  const h=floorCircle(v,prior,y);
  const a=dot(shin,h), b=clamp(a,lo,hi);
  if (a===b) return h;
  const span=length(flat(shin));
  if (span<1e-8) return h;
  const axis=mul(flat(shin),1/span), side=across(axis);
  const along=clamp((b-y*shin[1])/span,-r,r);
  const sign=dot(side,prior)<0 ? -1 : 1;
  const out=add(mul(axis,along),mul(side,sign*Math.sqrt(Math.max(0,r*r-along*along))));
  out[1]=y;
  return out;
}

export function placeToe(p,side,prev,goal,turn,floor=.026) {
  const ankle=p[side+'Ankle'];
  const shin=unit(sub(ankle,p[side+'Knee']),[0,-1,0]);
  const prior=unit(sub(prev[side+'Toe'],prev[side+'Ankle']),[0,0,1]);
  const ground=clamp((floor-ankle[1])/radius,-1,0);
  // Start lifting the toe before the ankle descends onto its stop. At
  // high speed there may be less than one tick between toe and heel strike.
  const drop=prev[side+'Ankle'][1]-ankle[1];
  let y=ground;
  if (drop>0) {
    const ticks=Math.max(0,ankle[1]-.082)/drop;
    const angle=Math.asin((floor-.082)/radius)-ticks*turn;
    const reach=Math.asin(clamp(prior[1],-1,1))+turn;
    if (angle> -Math.PI/2) y=Math.max(y,Math.sin(Math.min(angle,reach)));
  }
  const want=turnTowards(prior,unit(goal,prior),turn);
  let toe=project(want,shin,y,prior);
  // An older pose can enter recovery already outside the cone. Unwind
  // that initial error at the recovery rate instead of snapping upright.
  const before=unit(sub(prev[side+'Ankle'],prev[side+'Knee']),shin);
  const previous=dot(before,prior);
  if (previous<lo-1e-6 || previous>hi+1e-6) {
    const step=turnTowards(prior,toe,turn);
    toe=step[1]>=ground ? step : floorCircle(step,prior,ground);
  }
  p[side+'Toe']=add(ankle,mul(toe,radius));
}
