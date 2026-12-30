// SPDX-License-Identifier: AGPL-3.0-only
// A host may ask for a slight change in balance on a measured platform.
// All coordinates are local to the host. No partner position goes to Mind.
const sides=['left','right'];
const finite=Number.isFinite;
const xyz=p=>Array.isArray(p)&&p.length===3&&finite(p[0])&&finite(p[1])&&finite(p[2]);
const clamp=(v,lo=0,hi=1)=>Math.max(lo,Math.min(hi,v));
const curve=t=>clamp(t)**2*(3-2*clamp(t));
const distance=(a,b)=>Math.hypot(a[0]-b[0],a[2]-b[2]);
const motion=([x,z],p,q)=>x*(p[0]-q[0])+z*(p[2]-q[2]);
const inhibited=new Set(['suspend','grab','move','lift','release','pin','unpin','unpinAll','demo']);
const minProgress=.002,goalDistance=.012;
const waitLimit=.72,returnLimit=.32;

function geometry(p,partner,pads,axis){
  const scale=clamp(p.head[1]-p.hips[1],.48,.9);
  const height=(pads.left.point[1]+pads.right.point[1])*.5;
  const span=distance(pads.left.point,pads.right.point);
  const center=(p.head[1]-height)/scale;
  const side=axis[0]*Math.cos(p.yaw)-axis[1]*Math.sin(p.yaw);
  return {height:center,span:span/scale,lateral:Math.abs(side),distance:distance(p.head,partner)};
}

function settings(features,tune){
  // Defaults are intentionally modest. A lab correction can supply only
  // these four bounded parameters, never a target, command or force.
  const rule={amount:.036,attack:.42,hold:.6,release:.45};
  if(!tune)return rule;
  try{
    const choice=tune(Object.freeze({...features}));
    if(!choice||!Object.keys(rule).every(k=>finite(choice[k])))return rule;
    return {amount:clamp(choice.amount,.008,.046),attack:clamp(choice.attack,.3,.7),
      hold:clamp(choice.hold,.28,.8),release:clamp(choice.release,.32,.8)};
  }catch{return rule;}
}

function platform(q,prior,body,host){
  const {now,motion}=body;
  if(now.airborne!==true||now.count!==2||now.pins||now.grip||body.event?.pending||
      motion.alarm>0||motion.load<.72||motion.load>1.4||
      Math.hypot(prior.frame.pose.lean,prior.frame.pose.roll)>.2)return false;
  const s=prior.frame.support;
  return sides.every(side=>{
    const hand=s?.hands[side],point=q.palms?.[side]?.point;
    return hand&&hand.vertical>.12*s.weight&&!hand.sliding&&xyz(point)&&host.tracking?.[side]!==false&&
      q.surfaces?.[side]?.some(c=>c.site===hand.site&&!c.swept&&!c.impact&&c.face!=='tip'&&c.depth>=.005);
  });
}

// A high centre of mass over an almost straight lower leg has too little
// recovery margin when a palm disappears. No deliberate tilt below the
// knee line. Passive support, joint protection and grip remain unchanged.
export function shiftable(p,palms){
  const knee=Math.max(p.leftKnee[1],p.rightKnee[1]);
  return sides.every(side=>palms?.[side]?.point?.[1]>knee+.025);
}

export function weightShift(attempt,issued,tune){
  const sign=attempt.goal==='space'?-1:1;
  let base=null,applied=0,above=0,peak=0,finished=false,gap;
  function propose(q,prior,body,host){
    if(finished||attempt.result==='unavailable')return;
    const age=prior.clock-issued;
    if(host.focused===false||q.push||q.balanceTarget!==undefined||q.commands?.some(c=>inhibited.has(c[0]))||
       body.now.grip||body.now.pins||body.event?.pending)return {reason:'occupied'};
    if(attempt.goal==='stay')return {reason:'stay'};
    // A host may keep observing without requesting movement for a while.
    // An old wish cannot restart merely because the platform is stable now.
    if(!base&&age>=waitLimit||gap!=null&&prior.clock-gap>=returnLimit)
      return {reason:'noPlatform'};
    const p=prior.frame.pose,target=host.partner;
    if(!xyz(target))return {reason:'noTarget'};
    const d=distance(p.head,target);
    if(d<.4||d>2.6||Math.abs(p.head[1]-target[1])>1.2||
        base&&distance(target,base.target)>.12)return {reason:'unreachable'};
    if(!platform(q,prior,body,host)||(!base||gap!=null)&&!body.now.settled){
      // Withdraw the drive now. Allow the observer to distinguish a
      // momentary gap from an actual disturbance before ending the attempt.
      return {reason:'waiting'};
    }
    if(!shiftable(p,q.palms))return {reason:'longLever'};
    if(!base){
      const dx=(target[0]-p.head[0])/d,dz=(target[2]-p.head[2])/d;
      if(dx*Math.sin(p.yaw)+dz*Math.cos(p.yaw)<.1)return {reason:'unreachable'};
      const axis=[sign*dx,sign*dz];
      const features=geometry(p,target,q.palms,axis);
      base={axis,time:prior.clock,hips:[...p.hips],head:[...p.head],distance:d,target:[...target],
        hands:sides.map(k=>[...q.palms[k].point]),params:settings(features,tune),features};
    }
    const {amount,attack,hold,release}=base.params;
    const time=prior.clock+q.dt-base.time;
    if(time>=attack+hold+release)return {reason:'elapsed'};
    const level=amount*curve(time/attack)*curve((attack+hold+release-time)/release);
    return {reason:'aim',target:[...target],value:base.axis.map(x=>x*level)};
  }
  function stop(status){
    finished=true;
    if(attempt.result!=='reached')attempt.result=status;
  }
  function observe(clock){
    if(finished||attempt.result==='unavailable')return;
    above=0;
    if(!base){
      if(clock-issued>=waitLimit)stop('unavailable');
    }else{
      gap??=clock;
      if(clock-gap>=returnLimit)stop(peak>=minProgress?'progress':'stopped');
    }
  }
  function resolve(decision,input,reply,body){
    if(!decision)return null;
    const {reason}=decision;
    let travel=null,relative=null,lean=null,shortening=null;
    const p=reply.frame.pose,used=reply.frame.support?.balance;
    if(reason!=='aim'){
      above=0;
      if(base)gap??=reply.clock;
    }else gap=null;
    if(body.edge==='disturbed')stop('interrupted');
    else if(reason==='stay'){
      if(body.now.settled&&reply.clock-issued>.2)stop('reached');
      else if(reply.clock-issued>waitLimit)stop('unavailable');
    }else if(reason==='elapsed'){
      stop(peak>=minProgress?'progress':'stopped');
    }else if(reason==='aim'){
      const {axis,head,hips,hands}=base;
      travel=motion(axis,p.head,head);
      const anchor=sides.reduce((a,k,i)=>a+motion(axis,input.palms[k].point,hands[i]),0)/2;
      relative=travel-anchor;
      lean=travel-motion(axis,p.hips,hips);
      shortening=sign*(base.distance-distance(p.head,decision.target));
      // Exclude moving the partner, carrying the whole body, or a stale
      // target. Only count a sustained result under actual control.
      const gain=Math.min(travel,relative,lean,shortening);
      if(used){
        applied+=input.dt;
        peak=Math.max(peak,gain);
        if(gain>=minProgress&&attempt.result==='waiting')attempt.result='progress';
      }
      above=used&&gain>=goalDistance?above+input.dt:0;
      if(above>=.08&&applied>.12)attempt.result='reached';
    }else if(reason!=='waiting')stop(base?'stopped':'unavailable');
    return {reason,requested:decision.value??null,applied:used?[...used]:null,
      travel,relative,lean,shortening,peak,seconds:applied};
  }
  return {propose,resolve,observe,get finished(){return finished;}};
}
