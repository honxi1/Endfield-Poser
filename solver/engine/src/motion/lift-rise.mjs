import {add, chain, clamp, delta, dot, ease, flat, length, lerp, limit, mix, mul, rotate, sub, turnTowards} from '../model/math.mjs';
import {riseProfile, riseDetail, transferAt} from './fall-reference.mjs';
import {fallExpression} from './fall-expression.mjs';
import {placeToe} from './ankle-limits.mjs';
import {sides, sign, Stride} from './stride.mjs';
import {standardRig, minSpan} from '../model/rig.mjs';

const phase=(a,b,t)=>ease((t-a)/(b-a));
const pulse=(a,b,c,d,t)=>phase(a,b,t)-phase(c,d,t);
const unit=(v,fallback=[0,1,0])=>length(v)>1e-7 ? mul(v,1/length(v)) : fallback;
const cross=([x,y,z],[a,b,c])=>[y*c-z*b,z*a-x*c,x*b-y*a];
const middle=(p,key)=>mix(p['left'+key],p['right'+key],.5);
const across=(p,key)=>unit(sub(p['left'+key],p['right'+key]),[1,0,0]);
const turn=(start,end,w)=>unit(mix(start,end,w),end);
const heading=v=>Math.atan2(v[0],v[2]);
const zero=()=>[0,0,0];
const profile=riseProfile({seated:false,plan:{kind:'pair'}});
const backProfile=riseProfile({seated:true,back:true});
const sideProfile=riseProfile({seated:true,back:false});

// Rotate the crossbars about the spine. A supine shoulder line and a
// prone one can be exact opposites, so interpolating the endpoints would
// collapse the chest to zero width and then swap shoulders in one frame.
function basis(up,yaw) {
  const lateral=rotate([1,0,0],yaw);
  const x=unit(sub(lateral,mul(up,dot(lateral,up))),[1,0,0]);
  return {x,y:up,z:cross(up,x)};
}

function tilt(axis,frame) {
  return {angle:Math.atan2(dot(axis,frame.z),dot(axis,frame.x)),
    slope:Math.asin(clamp(dot(axis,frame.y),-1,1))};
}

function unroll(axis,frame,w) {
  const a=axis.angle*(1-w), b=axis.slope*(1-w);
  const across=add(mul(frame.x,Math.cos(a)),mul(frame.z,Math.sin(a)));
  return add(mul(across,Math.cos(b)),mul(frame.y,Math.sin(b)));
}

// Follow each link on its sphere; at contact the floor intersects that
// sphere in a circle. Preserve the last azimuth near a vertical segment.
function link(base,before,goal,r,floor,angle) {
  const prior=mul(unit(before),r), desired=mul(unit(goal),r);
  let v=turnTowards(prior,desired,angle);
  // At tangency, rounding in different JS runtimes can disagree about
  // the sign of the gap. A resting foot already has its desired azimuth.
  if (base[1]+v[1]<floor-1e-10) {
    const y=clamp(floor-base[1],-r,r);
    const old=heading(prior);
    const azimuth=old+clamp(delta(old,heading(v)),-angle*2,angle*2);
    v=rotate([0,y,Math.sqrt(Math.max(0,r*r-y*y))],azimuth);
  }
  const out=add(base,v);
  if (out[1]<floor && out[1]>=floor-1e-10) out[1]=floor;
  return out;
}

const palmReach=limb=>clamp(.62*limb.fore,.095,.16);

// Save both planned arms before sharing corrections. A roll off the
// back also turns the palms out of the forearm plane as the shoulders
// come forward. Reserve their sweep until the torso has rolled upright.
export function clearReturningArms(p,prev,rig,upperStep,lowerStep,floor,separate) {
  const peers=separate && sides.map(side=>{
    const elbow=p[side+'Elbow'],hand=p[side+'Hand'],reach=palmReach(rig[side]);
    const tip=add(hand,mul(sub(hand,elbow),reach/rig[side].fore));
    return {elbow,tip,radius:.104+reach*p.recline};
  });
  for (const [i,side] of sides.entries())
    clearReturningArm(p,side,prev,rig[side],upperStep,lowerStep,floor,peers?.[1-i]);
}

// Find the point of the returning forearm (including the palm beyond
// the wrist) nearest the body segment. Correct in the tangent plane of
// each bone, preserving its radius and the per-tick angular budget.
function clearReturningArm(p,side,prev,limb,upperStep,lowerStep,floor,peer) {
  const shoulder=p[side+'Shoulder'];
  let elbow=p[side+'Elbow'],hand=p[side+'Hand'];
  const prior=sub(prev[side+'Elbow'],prev[side+'Shoulder']);
  const lower=sub(prev[side+'Hand'],prev[side+'Elbow']);
  const tip=1+palmReach(limb)/limb.fore;
  let arm=sub(elbow,shoulder),fore=sub(hand,elbow);
  function clear(a,b,radius,share=1) {
    const axis=sub(b,a),offset=sub(elbow,a);
    const aa=dot(fore,fore),bb=dot(axis,axis),ab=dot(fore,axis);
    const x=dot(fore,offset),y=dot(axis,offset),denom=aa*bb-ab*ab;
    let t=denom>1e-10 ? clamp((ab*y-bb*x)/denom,0,tip) : 0;
    const v=clamp((ab*t+y)/bb);
    t=clamp((ab*v-x)/aa,0,tip);
    const gap=sub(add(offset,mul(fore,t)),mul(axis,v));
    const d=length(gap);
    if (d>=radius) return false;
    // A planted wrist cannot escape a descending chest by moving down.
    // Use the horizontal component so the hand slides alongside the body.
    const planted=gap[1]<0 && hand[1]<floor+.04 && elbow[1]<.10;
    const n=planted || d<1e-8 ?
      unit(flat(gap),unit(flat(sub(shoulder,p.chest)),rotate([sign(side),0,0],p.yaw))) : mul(gap,1/d);
    const u=sub(n,mul(arm,dot(n,arm)/(limb.upper**2)));
    const f=mul(sub(n,mul(fore,dot(n,fore)/aa)),t);
    const k=(radius-d)*share/Math.max(.1,dot(u,u)+dot(f,f));
    elbow=link(shoulder,prior,add(arm,mul(u,k)),limb.upper,.054,upperStep);
    hand=link(elbow,lower,add(fore,mul(f,k)),limb.fore,floor,lowerStep);
    arm=sub(elbow,shoulder);
    fore=sub(hand,elbow);
    return true;
  }
  for (let i=0;i<4;i++) {
    // Two free arms share the correction. Keep the torso and legs last
    // so avoiding the other palm never takes priority over the body.
    let adjusted=peer && clear(peer.elbow,peer.tip,peer.radius,.5);
    adjusted=clear(p.hips,p.chest,.20) || adjusted;
    adjusted=clear(p.chest,p.head,.21) || adjusted;
    adjusted=clear(p.leftHip,p.leftKnee,.14) || adjusted;
    adjusted=clear(p.rightHip,p.rightKnee,.14) || adjusted;
    if (!adjusted) break;
  }
  p[side+'Elbow']=elbow;
  p[side+'Hand']=hand;
}

// Law of cosines: maximum turn from the outward axis on a link of
// length b, given the elbow's distance a from the exclusion centre.
const cone=(a,b,r2)=>Math.acos(clamp((r2-a*a-b*b)/Math.max(1e-9,2*a*b),-1,1));

// The two links turn at different rates. Apply the suspended body's
// wrist clearances to the solved forearm, even when the target is legal.
function clearWrist(p,side,prev,dt,{upper,fore}) {
  const elbow=p[side+'Elbow'], key=side+'Hand';
  const rest=standardRig[side];
  const folded=minSpan(upper,fore,rest.upper,rest.fore,.15);
  for (const [center,r] of [[p.chest,.19],[p[side+'Shoulder'],folded]]) {
    const hand=p[key];
    if (length(sub(hand,center))>=r) continue;
    const away=sub(elbow,center), arm=sub(hand,elbow);
    let aim=turnTowards(unit(away),arm,cone(length(away),fore,r*r));
    if (elbow[1]+aim[1]<.061) {
      // On contact solve on the floor circle. Clamping Y alone would
      // shorten the forearm or push the wrist back into the shoulder.
      const y=.061-elbow[1], radius=Math.sqrt(Math.max(0,fore**2-y*y));
      const planar=cone(length(flat(away)),radius,r*r-(center[1]-.061)**2);
      const out=rotate([sign(side),0,0],p.yaw);
      aim=turnTowards(unit(flat(away),out),mul(unit(flat(arm),out),radius),planar);
      aim[1]=y;
    }
    p[key]=link(elbow,sub(prev[key],prev[side+'Elbow']),aim,fore,.061,12*dt);
  }
}

// Keep the two palms apart while the crossed arms clear the ribs.
function clearHands(p,prev,dt,rig) {
  for (let i=0;i<=6;i++) {
    for (const side of sides) clearWrist(p,side,prev,dt,rig[side]);
    const gap=sub(p.leftHand,p.rightHand);
    if (length(gap)>=.12 || i===6) return;
    const apart=mul(unit(gap,across(p,'Shoulder')),(.12-length(gap))*.6);
    for (const side of sides) {
      const elbow=p[side+'Elbow'], arm=sub(p[side+'Hand'],elbow);
      p[side+'Hand']=link(elbow,arm,add(arm,mul(apart,sign(side))),rig[side].fore,.061,1.8*dt);
    }
  }
}

// With the ankle stationary the knee moves on the intersection of the
// thigh and shin spheres. Only the arc above the floor is available.
// Carry the incoming bend along that arc as the pelvis rolls over the foot.
function plantedKnee(hip,ankle,before,pole,dt,{thigh,shin}) {
  const axis=unit(sub(ankle,hip));
  const [aim]=chain(hip,ankle,pole,thigh,shin);
  const center=add(hip,mul(axis,dot(sub(aim,hip),axis)));
  const radius=length(sub(aim,center));
  const across=unit(cross(axis,[0,1,0]),[1,0,0]), high=cross(across,axis);
  const angle=v=>Math.atan2(dot(v,across),dot(v,high));
  const limit=Math.acos(clamp((.072-center[1])/Math.max(1e-8,radius*high[1]),-1,1));
  const prior=angle(sub(before,center)), target=angle(sub(aim,center));
  const turn=limit===Math.PI ? delta(prior,target) : clamp(target,-limit,limit)-prior;
  const step=prior+clamp(turn,-6*dt,6*dt);
  const a=limit===Math.PI ? step : clamp(step,-limit,limit);
  return add(center,add(mul(across,radius*Math.sin(a)),mul(high,radius*Math.cos(a))));
}

// During a roll the thigh can lift faster than the trailing ankle.
// Project the free shin into the forward hinge sector in the moving hip
// frame. As a reversed target crosses the pole, pass through extension
// instead of snapping the shoe around a fully flexed knee.
function gatherShin(p,hip,knee,want) {
  const u=unit(sub(knee,hip)), v=unit(want);
  const toward=cross(across(p,'Hip'),u);
  if (length(toward)<1e-6) return want;
  const normal=unit(toward), side=cross(u,normal);
  const x=dot(v,u), y=dot(v,normal), z=dot(v,side);
  if (y>=Math.abs(z)/Math.sqrt(3) && x>=-.82) return want;
  const angle=clamp(Math.atan2(z,y),-Math.PI/3,Math.PI/3);
  const pole=add(mul(normal,Math.cos(angle)),mul(side,Math.sin(angle)));
  const bend=clamp(Math.atan2(Math.max(0,dot(v,pole)),x),0,Math.acos(-.82));
  return add(mul(u,Math.cos(bend)),mul(pole,Math.sin(bend)));
}

// Classify the settled torso once. A second contact during the rise
// must not switch from sitting to kneeling or reverse the heading.
export class LiftRise {
  constructor(body,anchorSide=null) {
    const p=this.start=body.pose;
    this.rig=body.rig ?? standardRig;
    this.pivot=Math.min(this.rig.left.thigh,this.rig.right.thigh)-.004;
    this.standing=Math.min(.929,.082+Math.min(this.rig.left.leg,this.rig.right.leg)-.004);
    this.age=0;
    this.origin=flat(p.hips);
    this.up=unit(sub(p.neck,p.hips));
    const shoulders=across(p,'Shoulder'), hips=across(p,'Hip');
    if (this.rig.shoulderWidth) {
      this.halfWidth=length(sub(p.leftShoulder,p.rightShoulder))*.5;
      this.shoulderRise=dot(sub(middle(p,'Shoulder'),p.chest),this.up);
    }
    this.short=p.hips[1]>.48 && this.up[1]>.20;
    const facing=cross(shoulders,this.up);
    // The spine points at the head, not the feet. On the back, sit up
    // towards the feet. Facing the head would require rolling onto the chest.
    const feet=sub(middle(p,'Ankle'),p.hips);
    const sitting=this.up[1]>.62 && dot(flat(feet),flat(facing))>.14;
    this.entry=this.short ? 'standing' : sitting ? 'sitting' : facing[1]>.45 ? 'back' :
      facing[1]>-.45 && Math.abs(shoulders[1])>.53 ? 'side' : 'front';
    this.seated=!this.short && this.entry!=='front';
    const forward=this.short || sitting || length(flat(this.up))<.25 ? facing :
      this.seated ? mul(this.up,-1) : this.up;
    this.entryYaw=body.yaw;
    this.yaw=body.yaw+delta(body.yaw,heading(forward));
    const frame=basis(this.up,this.yaw);
    this.shoulders=tilt(shoulders,frame);
    this.hips=tilt(hips,frame);
    // Both girdles must unwind the same way across the +/- pi seam.
    this.hips.angle=this.shoulders.angle+delta(this.shoulders.angle,this.hips.angle);
    const side=p.leftShoulder[1]-p.rightShoulder[1];
    this.lead=Math.abs(side)>.02 ? Math.sign(side) :
      dot(sub(p.leftKnee,p.rightKnee),rotate([0,0,1],this.yaw))>=0 ? 1 : -1;
    const knees=sub(p.leftKnee,p.rightKnee);
    const ankles=sub(p.leftAnkle,p.rightAnkle);
    // Even with the knees in order, staggered boots can sweep through
    // each other as the knees close. Allow one shin diameter of clearance.
    this.crossed=!this.short && (dot(knees,hips)<-.02 || dot(ankles,hips)<.128);
    const gap=Math.abs(knees[1])>.012 ? knees[1] : ankles[1];
    this.top=Math.abs(gap)>.012 ? Math.sign(gap) : this.lead;
    this.roll=Math.abs(this.shoulders.angle)/Math.PI;
    this.prep=this.short ? 0 : .62+.72*this.roll+(this.crossed ? .17 : 0);
    this.duration=this.short ? .72+.60*phase(.9,.45,p.hips[1])+.42*this.roll : this.prep+2.25;
    this.center=this.short ? add(this.origin,limit(flat(sub(middle(p,'Ankle'),p.hips)),.18)) :
      add(this.origin,this.world([.16*this.roll*Math.sign(this.shoulders.angle),0,0]));
    this.end=this.short ? this.center : add(this.center,this.world([0,0,-.18]));
    if (this.seated) {
      // If the shoulders are nearly level, use the hand that is already
      // closest to a brace and fold the more tucked leg first.
      const local=key=>rotate(sub(p[key],this.origin),-this.yaw);
      const cost=s=>length(sub(local(s+'Hand'),[sign(s)*.30,.066,-.12]));
      this.prop=Math.abs(side)>.035 ? -Math.sign(side) : cost('left')+.01<cost('right') ? 1 : -1;
      const ahead=local('leftAnkle')[2]-local('rightAnkle')[2];
      this.lead=Math.abs(ahead)>.06 ? -Math.sign(ahead) : -this.prop;
      const curl=phase(.55,-.12,this.up[1]);
      this.prep=sitting ? .32 : .72+.22*curl+(this.entry==='side' ? .10 : 0)+(this.crossed ? .08 : 0);
      this.duration=this.prep+1.82;
      this.center=this.origin;
      this.end=add(this.center,this.world([0,0,.36]));
    }
    this.pin={...p.rigid,airborne:false,weight:0};
    if (anchorSide) {
      this.anchor={side:anchorSide,start:p[this.pin.part]};
      this.lead=sign(anchorSide);
      if (this.pin.part===anchorSide+'Knee') {
        const {thigh,shin}=this.rig[anchorSide];
        const [knee]=chain([this.lead*.096,this.standing,0],[this.lead*.112,.082,0],
          [this.lead*.105,0,1],thigh,shin);
        this.kneeOffset=flat(knee);
      }
      this.top=-this.lead;
      this.plant(this.anchor.start);
      this.pin.weight=1;
    }
  }

  world(v) { return rotate(v,this.yaw); }

  // Keep the stagger from the weight transfer in the next walking stance.
  // Anchored legs have an exact end point in plant().
  stance(s) {
    const stagger=this.seated && !this.anchor;
    return add(this.end,this.world([s*(stagger ? .127 : .112),.082,stagger ? -.038*s*this.lead : 0]));
  }

  follows(point) {
    return (!!this.kneeOffset || point[1]<=.094) && length(sub(point,this.anchor.start))<.035;
  }

  plant(point) {
    this.pin.target=point;
    this.end=sub(flat(point),this.world(this.kneeOffset ?? [this.lead*.112,0,0]));
    this.center=add(this.end,this.world([0,0,this.seated ? -.36 : .18]));
  }

  sitUp(t) {
    // Keep the pelvis low while the head, chest and then waist uncurl.
    // Gather the two feet in succession. Rock over them before standing.
    const side=this.entry==='side';
    const turn=phase(.10,.94,this.age/this.prep);
    const gather=phase(-.38,.45,t);
    const detail=riseDetail(this.entry,(t-.04)*8);
    // Compress the initial push for our shorter arms. Retain the small
    // dip in the measured pelvis just before the legs extend.
    const stand=detail.height*lerp(.10,1,phase(.43,.80,t));
    const {progress,pitch}=transferAt(side ? sideProfile : backProfile,t+.62);
    const shift=this.prop*(.041*phase(.24,.80,this.age/this.prep)*(1-phase(.10,.66,t))+
      .035*pulse(.32,.62,.66,.97,t))+.036*this.lead*pulse(.76,1.10,1.14,1.64,t);
    const hips=mix(this.start.hips,this.center,turn);
    const base=lerp(this.start.hips[1],.124,turn);
    hips[1]=lerp(base,this.standing,stand);
    const travel=.28*progress+.72*phase(.39,1.37,t);
    const root=add(add(hips,this.world([shift,0,0])),mul(sub(this.end,this.center),travel));
    const lean=lerp(-.22,.022,stand)+.22*phase(-.09,.43,t)*(1-stand)
      +.10*pulse(.14,.45,.55,.83,t)+.64*pulse(.48,1.03,1.08,1.62,t)-.36*pitch*(1-stand);
    // Bring the load over the supporting palm before push-off. A short
    // arm needs more shoulder drop than the original performer's arm.
    const arm=this.rig[this.prop>0 ? 'left' : 'right'].arm;
    const span=Math.sqrt(Math.max(0,arm**2-(.10+.42*Math.sin(lean))**2-.11**2));
    const drop=clamp((hips[1]+.42*Math.cos(lean)-.066-span)/.19,0,.34);
    const brace=drop*pulse(-.18,.24,.44,.77,t);
    return {hips:root,lean,turn,gather,stand,detail,brace};
  }

  posture(t) {
    const p=this.start;
    if (this.seated) return this.sitUp(t);
    if (this.short) {
      const rise=phase(0,this.duration-.16,t);
      const hips=mix(p.hips,add(this.end,[0,this.standing,0]),rise);
      return {hips,lean:.022,turn:rise,gather:rise,stand:rise};
    }
    const roll=phase(this.crossed ? .19 : .05,this.prep,this.age);
    const gather=phase(0,.67,t), detail=riseDetail('front',(t-.35)*7.5);
    const stand=lerp(phase(1.05,1.92,t),detail.height,.6*phase(.99,1.31,t));
    const {progress,pitch}=transferAt(profile,t+.44);
    // Pivot about the kneecaps instead of bringing the legs through the
    // ground. The hip travels back first, then over the leading shoe.
    const arc=lerp(.13,1.82,gather);
    const hips=mix(p.hips,this.center,roll);
    hips[1]=lerp(p.hips[1],.078+this.pivot*Math.sin(arc),roll);
    const shift=this.lead*(.055*pulse(.91,1.15,1.45,1.84,t)-.043*pulse(.43,.67,.86,1.1,t));
    // The knee arc depends on thigh length. Finish over the same two
    // planted feet regardless of how far that arc moved the pelvis.
    const stride=.1776+(.426-this.pivot)*(Math.cos(1.82)-Math.cos(.13));
    const travel=this.pivot*(Math.cos(arc)-Math.cos(.13))+.17*progress+stride*stand;
    const root=add(hips,this.world([shift,0,travel]));
    root[1]=lerp(root[1]-.026*progress,this.standing,stand)-.01*pulse(1.76,1.89,1.93,2.12,t);
    const lean=lerp(1.40+.044*gather+pitch*.4,.022,phase(.84,1.98,t));
    return {hips:root,lean,turn:roll,gather,stand,detail};
  }

  torso(p,pose,prev,t,dt) {
    const {lean,turn:w,detail}=pose;
    const load=this.short ? 0 : this.seated ? pulse(-.16,.20,1.24,1.62,t) : pulse(.12,.48,1.56,1.98,t);
    const mirror=this.seated ? -this.prop : -this.lead;
    const twist=load ? mirror*detail.twist*load*(this.seated ? .64 : .75) : 0;
    const dip=(load ? -mirror*Math.asin(detail.shoulder/.38)*load*.73 : 0)+
      (this.seated ? this.prop*pose.brace : 0);
    // Let the shoulders take the load first. Keep the lower spine closer
    // to the pelvis, then let the chest follow the leg drive out of the squat.
    const bend=this.short ? 0 : this.seated ?
      .11*pulse(-.24,.29,.34,.74,t)-.14*pulse(.72,1.02,1.17,1.56,t) :
      -.15*pulse(-.12,.42,.69,1.11,t)+.13*pulse(1.08,1.44,1.51,1.98,t);
    const direction=(pitch,share)=>{
      const roll=p.roll+share*dip;
      return this.world(rotate([Math.sin(roll)*Math.cos(pitch),Math.cos(roll)*Math.cos(pitch),
        Math.sin(pitch)],share*twist));
    };
    const aim=direction(lean,.4);
    const up=turn(this.up,aim,w);
    const frame=basis(up,this.yaw);
    const hips=unroll(this.hips,frame,this.short ? w : phase(this.crossed ? .27 : .14,this.prep+.04,this.age));
    const shoulders=turn(unroll(this.shoulders,frame,w),
      this.world(rotate([Math.cos(dip),-Math.sin(dip),0],twist)),w*w*phase(0,.1,load));
    const origin=this.start;
    const axis=(a,b,delay,share)=>{
      const start=unit(sub(origin[b],origin[a]));
      const target=direction(lean+(share-.38)*bend,share);
      if (this.seated) return turn(start,target,phase(delay,.79+delay,this.age/this.prep));
      return turn(start,turn(this.up,target,w),w);
    };
    p.hips=pose.hips;
    p.spine=add(p.hips,mul(axis('hips','spine',.21,.08),.16));
    p.chest=add(p.spine,mul(axis('spine','chest',.13,.58),.23));
    p.neck=add(p.chest,mul(axis('chest','neck',.06,1),.13));
    // Keep the incoming socket spacing through the first ground contact.
    const settle=phase(0,.3,this.age);
    const halfWidth=lerp(this.halfWidth ?? .19,.19,settle);
    const center=add(p.chest,mul(up,lerp(this.shoulderRise ?? .03,.03,settle)));
    for (const side of sides) {
      p[side+'Hip']=add(p.hips,mul(hips,sign(side)*.096));
      p[side+'Shoulder']=add(center,mul(shoulders,sign(side)*halfWidth));
    }
    let lift=Math.max(0,.056+.096*Math.abs(hips[1])-p.hips[1],
      .058+halfWidth*Math.abs(shoulders[1])-center[1],.087-p.neck[1]);
    if (this.anchor && !this.kneeOffset) {
      // Make space for the folded shin as the pelvis passes over a fixed
      // boot. A smooth upper bound on the clearance circle avoids the
      // infinite vertical speed at its rim.
      const side=this.anchor.side;
      const {thigh,shin}=this.rig[side], rest=standardRig[side];
      const radius=minSpan(thigh,shin,rest.thigh,rest.shin,.258);
      const leg=sub(p[side+'Hip'],this.pin.target);
      const clearance=radius-length(flat(leg))**2/(2*radius);
      lift=Math.max(lift,(clearance-leg[1])*phase(0,.23,this.age));
    }
    const trunk=['hips','spine','chest','neck','leftHip','rightHip','leftShoulder','rightShoulder'];
    if (lift) for (const k of trunk) p[k][1]+=lift;
    if (this.kneeOffset) {
      // The knee stays on the grip. Rotate its hip around that knee,
      // carrying the torso as a whole while the free leg gathers under it.
      const side=this.anchor.side, key=side+'Hip', pin=this.pin.target;
      const from=sub(prev[key],prev[side+'Knee']);
      const floor=p[key][1]-p.hips[1]+.056+.096*Math.abs(hips[1]);
      const hip=link(pin,from,sub(p[key],pin),this.rig[side].thigh,floor,5*dt);
      const shift=sub(hip,p[key]);
      for (const k of trunk) p[k]=add(p[k],shift);
    } else if (this.anchor) {
      // A small adjustment of a planted boot can exceed the last few
      // millimetres of leg reach. Move the trunk with it and bound flexion
      // speed near extension, where a tiny change in span swings the knee.
      const side=this.anchor.side;
      const {thigh,shin}=this.rig[side];
      const span=length(sub(prev[side+'Hip'],prev[side+'Ankle']));
      const sum=thigh**2+shin**2, product=2*thigh*shin;
      const bend=Math.acos(clamp((span**2-sum)/product,-1,1));
      const reach=a=>Math.sqrt(sum+product*Math.cos(clamp(a,0,Math.PI)));
      const leg=sub(p[side+'Hip'],this.pin.target), d=length(leg);
      const fit=clamp(d,reach(bend+10*dt),Math.min(thigh+shin-.0001,reach(bend-10*dt)));
      if (fit!==d) {
        const shift=mul(unit(flat(leg)),Math.sqrt(Math.max(0,fit**2-leg[1]**2))-length(flat(leg)));
        if (leg[1]>fit) shift[1]=fit-leg[1];
        for (const k of trunk) p[k]=add(p[k],shift);
      }
    }
    p.lean=Math.acos(clamp(up[1],-1,1));
    p.headPitch=p.lean-(this.short ? 0 : .4*w*(1-pose.stand));
    if (this.seated) {
      const local=rotate(up,-this.yaw);
      p.lean=Math.atan2(local[2],local[1]);
      const curl=pulse(.005,.39,.43,1.04,this.age/this.prep);
      p.headPitch=lean*w+(1-w)*p.lean+.54*curl+.21*pulse(-.22,.18,.37,.81,t)
        -.29*pulse(.58,.97,1.05,1.43,t)+.078*pulse(1.19,1.43,1.47,1.72,t);
      p.seated=t<.87;
      p.recline=1-w;
    } else if (!this.short) {
      p.headPitch=lean*w+(1-w)*p.lean-.29*w*(1-pose.stand)
        -.22*pulse(.02,.48,.62,1.09,t)+.14*pulse(.86,1.17,1.26,1.63,t);
    }
    p.headYaw=this.yaw+.43*twist+(this.short ? 0 : this.lead*.19*pulse(.19,.58,.83,1.42,t));
    p.neckYaw=-.42*twist+(this.short ? 0 : this.lead*.105*pulse(.16,.44,.68,1.07,t));
    const look=rotate([0,Math.cos(p.headPitch),Math.sin(p.headPitch)],p.headYaw);
    p.head=link(p.neck,sub(prev.head,prev.neck),look,.147,.103,4.8*dt);
    p.pelvisPitch=.43*p.lean;
  }

  leg(p,side,pose,prev,t,dt) {
    const limb=this.rig[side];
    const s=sign(side), lead=s===this.lead;
    const hip=p[side+'Hip'];
    const step=this.seated ? phase(lead ? -.26 : .04,lead ? .33 : .60,t) :
      this.short ? phase(lead ? 0 : .24,lead ? .52 : .77,t/this.duration) :
      phase(lead ? .65 : 1.2,lead ? 1.15 : 1.65,t);
    const air=Math.sin(Math.PI*step);
    // Keep an already tucked heel near the seat. Extending it first
    // would make the foot slide away and then retrace the same path.
    const reach=this.seated ? clamp(dot(sub(this.start[side+'Ankle'],this.origin),
      this.world([0,0,1])),.38,.91*limb.leg) : 0;
    const folded=add(this.center,this.world(this.seated ?
      [s*.207,.084,reach] : [s*.156,.182,.024-limb.leg]));
    const foot=mix(this.short ? this.start[side+'Ankle'] : folded,this.stance(s),step);
    const swing=this.short ? .034 : this.seated ? .049 : .111;
    const goal=add(foot,this.world([s*swing*air,.049*air,0]));
    const high=this.seated ? 1-phase(.56,1.26,t) : 0;
    // Let the knees and toes open together while passing through a squat.
    const squat=this.seated ? .23*pulse(.23,.64,.91,1.39,t) : 0;
    const pole=this.world([s*(.105+(this.seated ? .17 : .83)*air+.19*high+squat),high,1]);
    let [knee,ankle]=chain(hip,goal,pole,limb.thigh,limb.shin);
    if (this.seated && this.crossed && this.age<.54) {
      const open=phase(.10,.48,this.age);
      const lift=s===this.top ? .18*pulse(.01,.15,.24,.54,this.age) : 0;
      knee=mix(this.start[side+'Knee'],knee,open);
      ankle=mix(this.start[side+'Ankle'],ankle,open);
      knee[1]+=lift;
      ankle[1]+=lift;
    } else if (!this.seated && !this.short && t<.67) {
      // Keep a support on each side of the roll before loading the knees.
      const axis=mul(across(p,'Hip'),s);
      const roll=phase(-.24,0,t);
      const anchor=mix(flat(p.hips),this.center,roll);
      const kneeBase=add(add(anchor,mul(axis,.155)),this.world([0,0,.008-limb.thigh]));
      const base=add(add(anchor,mul(axis,.169)),this.world([0,0,.016-limb.leg]));
      // The outside leg travels over the planted one, never through it.
      kneeBase[1]=.078+.206*Math.max(0,axis[1]);
      base[1]=.1+.082*pose.gather+.185*Math.max(0,axis[1]);
      const blend=phase(.49,.67,t);
      knee=mix(kneeBase,knee,blend);
      ankle=mix(base,ankle,blend);
      if (this.crossed && this.age<.62) {
        // Do not sweep two crossed knees through each other. Unload the
        // upper thigh before widening the stance and turning the pelvis.
        const open=phase(.175,.32,this.age);
        const lift=s===this.top ? .22*(1-phase(.435,.62,this.age)) : 0;
        knee=mix(this.start[side+'Knee'],knee,open);
        ankle=mix(this.start[side+'Ankle'],ankle,open);
        knee[1]+=lift;
        ankle[1]+=.76*lift;
      }
    }
    const thigh=sub(prev[side+'Knee'],prev[side+'Hip']);
    const shin=sub(prev[side+'Ankle'],prev[side+'Knee']);
    const speed=dt*(this.short ? 8.5 : 4.5+2.7*phase(-.19,.16,t))*phase(0,.135,this.age);
    const fixed=this.anchor?.side===side;
    let mid=fixed && this.kneeOffset ? this.pin.target : fixed ?
      plantedKnee(hip,this.pin.target,prev[side+'Knee'],
        this.seated ? pole : this.world([s*(.105+1.4*(1-pose.gather)),0,1]),dt,limb) :
      link(hip,thigh,sub(knee,hip),limb.thigh,.067,speed);
    if (this.anchor && !fixed) {
      // Only the free leg can go around the pinned one. Keep the thigh
      // length and knee clearance when separating crossed knees.
      const other=p[this.anchor.side+'Knee'];
      for (let i=0;i<4;i++) {
        const gap=sub(mid,other);
        if (length(gap)>=.15) break;
        const clear=add(other,mul(unit(gap),.15));
        mid=link(hip,sub(mid,hip),sub(clear,hip),limb.thigh,.067,4*dt);
      }
    }
    p[side+'Knee']=mid;
    const desired=gatherShin(p,hip,mid,sub(ankle,knee));
    const end=p[side+'Ankle']=fixed && !this.kneeOffset ? this.pin.target : link(mid,shin,desired,limb.shin,.082,speed*1.16);
    const pitch=fixed ? 0 : (this.short ? 0 : this.seated ? -.87*(1-step) : .93*pose.gather*(1-step))+.105*air;
    const yaw=this.yaw+s*(.09+.49*squat);
    const toe=rotate([0,-.045*Math.cos(pitch)-.15*Math.sin(pitch),.15*Math.cos(pitch)-.045*Math.sin(pitch)],yaw);
    placeToe(p,side,prev,toe,speed*1.27,.016);
    return {position:end,yaw,pitch};
  }

  arm(p,side,prev,t,dt,time,detail) {
    const limb=this.rig[side], scale=limb.arm/standardRig[side].arm;
    const s=sign(side), lead=s===this.lead;
    const shoulder=p[side+'Shoulder'];
    const prop=this.prop===s;
    const release=this.short ? 1 : this.seated ? (prop ? phase(.44,.91,t) : phase(.16,.84,this.age/this.prep)) :
      phase(lead ? .52 : .91,lead ? .98 : 1.30,t);
    const relax=this.short ? 1 : this.seated ? phase(prop ? 1.11 : 1.21,prop ? 1.54 : 1.68,t) :
      phase(lead ? 1.25 : 1.48,lead ? 2 : 2.11,t);
    const axis=mul(turn(across(p,'Shoulder'),this.world([1,0,0]),phase(-.20,0,t)),s);
    // A seated rise loads the low hand behind the pelvis. Only a prone
    // rise brings both wrists underneath their shoulders.
    const high=Math.max(0,axis[1]), low=Math.max(0,-axis[1]);
    const anchor=mix(flat(p.hips),this.center,phase(-.26,0,t));
    const planted=this.seated ? add(this.center,this.world([s*.316,0,prop ? -.096 : -.05])) :
      add(add(anchor,mul(axis,.296)),this.world([0,0,.063+.719*low]));
    const over=s*this.shoulders.angle>0 ? this.roll*pulse(.04,.2,.44,.66,this.age) : 0;
    planted[1]=this.seated ? .066 : .074+.413*high+.19*over;
    let sweep;
    if (this.seated) {
      // Counterbalance with the free hand. Keep the supporting elbow low
      // through the push and let that wrist trail behind instead of copying
      // the reach of the opposite arm.
      const swing=pulse(.31,.68,.83,1.3,t);
      const gather=phase(.14,.70,t);
      const lower=phase(.76,1.13,t);
      sweep=prop ? [s*(.16+.12*pulse(.52,.84,1.26,1.49,t)),-.397,.78*detail.propZ] :
        [s*(.23+.09*swing),lerp(.005,lerp(.28,.78,lower)*detail.freeY,gather),lerp(.27,.79*detail.freeZ,gather)];
    } else {
      const swing=pulse(1.1,1.42,1.51,1.91,t);
      sweep=lead ? [s*(.15+.06*swing),-.31+.11*swing,.26+.052*swing] :
        [s*.19,-.37,.11-.23*swing];
    }
    const reach=add(shoulder,this.world(mul(sweep,scale)));
    const sway=.012*Math.sin(time*2.08+s*.46)*(1-p.ragdoll);
    const idle=add(shoulder,this.world(mul([s*(.108+sway),-.487,.085+sway],scale)));
    const wrist=mix(mix(planted,reach,release),idle,relax);
    const lift=this.seated && !prop ? pulse(.17,.5,.83,1.19,t) : 0;
    const pole=this.seated ? this.world([s*(.47+1.06*(1-relax)),-.91+1.12*lift,-1]) :
      add(mul(axis,lerp(1.08,.43,relax)),this.world([s*.24*low,.8*over-.89*relax,-.6-.4*relax]));
    const [elbow,hand]=chain(shoulder,wrist,pole,limb.upper,limb.fore);
    const upper=sub(prev[side+'Elbow'],prev[side+'Shoulder']);
    const lower=sub(prev[side+'Hand'],prev[side+'Elbow']);
    const speed=dt*(this.short ? 8.3 : 6+2.3*phase(-.15,.26,t))*phase(0,.17,this.age);
    const mid=p[side+'Elbow']=link(shoulder,upper,sub(elbow,shoulder),limb.upper,.054,speed);
    p[side+'Hand']=link(mid,lower,sub(hand,elbow),limb.fore,.061,speed*1.23);
    const onElbow=this.entry==='side' && prop;
    p[side+'Brace']=(1-release)*(onElbow ? phase(0,.21,this.age) : phase(.145,this.prep,this.age));
  }

  advance(body,dt,target=null) {
    this.age+=dt;
    if (target) this.plant(target);
    else if (this.anchor) this.pin.weight=Math.max(0,this.pin.weight-dt/.16);
    if (this.age>=this.duration) {
      body.stride=new Stride();
      body.stride.count=body.steps;
      body.stride.stanceYaw=body.stride.previousYaw=body.yaw=this.yaw;
      body.position=this.end;
      for (const side of sides) {
        const foot=body.stride.feet[side];
        foot.position=this.stance(sign(side));
        foot.yaw+=this.yaw;
      }
      body.velocity=zero();
      body.compression=body.compressionSpeed=body.lean=body.tilt=body.reach=body.tension=0;
      body.nod=body.look=body.walking=body.leftShrug=body.rightShrug=body.shoulderTwist=0;
      body.hand=null;
      body.attention.cancel();
      body.solve();
      return false;
    }
    const t=this.age-this.prep, prev=body.pose;
    const pose=this.posture(t);
    const end=phase(this.duration-.43,this.duration-.04,this.age);
    // Meet Body.solve() at the current breathing and idle sway phases.
    // Returning to the centre of the idle cycle would jolt both wrists.
    const breath=Math.sin(body.time*2.46), sway=Math.sin(body.time*1.7);
    pose.hips=add(pose.hips,this.world([.009*sway*end,.004*breath*end,0]));
    pose.lean=lerp(pose.lean,.02+.009*breath,end);
    const blink=body.time-body.attention.nextBlink;
    if (blink>.17) body.attention.nextBlink=body.time+3.2;
    const wake=phase(0,.18,this.age);
    // The landing is over. Reuse only the effort and eye-lift portion of
    // the ordinary fall expression, timed to this push rather than impact.
    const effort=fallExpression(3,this.seated,this.lead,this.short ? 0 : 1,t+(this.seated ? .68 : .22));
    const checkHand=this.short ? 0 : (this.prop ?? -this.lead)*.23*pulse(.1,.36,.52,.93,this.age/this.prep);
    const checkFoot=this.lead*.26*pulse(-.19,.06,.29,.53,t);
    const p={yaw:lerp(this.entryYaw,this.yaw,pose.turn),roll:.014*sway*end,
      grasp:{side:null,weight:0},held:target ? this.pin.part : null,guidance:'none',
      brace:0,support:0,seated:false,recline:0,invitation:null,stimulus:null,
      rigid:{...this.pin},ragdoll:1-end,
      gaze:{phase:'settle',x:this.short ? 0 : (checkHand+checkFoot+effort.x)*(1-end),
        y:(.26*wake*(1-pose.gather)+effort.y)*(1-end),wide:0,touch:0,part:null,
        blink:Math.max((this.start.gaze?.blink ?? 0)*(1-wake),pulse(0,.048,.066,.16,blink),effort.blink)},
      expression:{pain:lerp(this.start.expression?.pain ?? 0,.1*(1-pose.gather)+effort.pain,wake),surprise:0,oh:effort.oh}};
    this.torso(p,pose,prev,t,dt);
    const order=this.anchor && this.lead<0 ? ['right','left'] : sides;
    for (const side of order) {
      body.stride.feet[side]=this.leg(p,side,pose,prev,t,dt);
      this.arm(p,side,prev,t,dt,body.time,pose.detail);
    }
    clearHands(p,prev,dt,this.rig);
    clearReturningArms(p,prev,this.rig,8.3*dt,12*dt,.061,p.recline>0);
    body.stride.step=null;
    body.yaw=p.yaw;
    body.position=flat(p.hips);
    body.velocity=mul(sub(p.hips,prev.hips),1/dt);
    body.previousPose=prev;
    body.pose=p;
    return true;
  }
}
