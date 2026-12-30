// SPDX-License-Identifier: AGPL-3.0-only
// A read-only, per-actor account of support. This layer never advances a body,
// drives a joint, or treats a missing controller as evidence of intent.
import {DT,MAX_STEP} from '../model/time.mjs';

const hands=['left','right'];
const finite=Number.isFinite;
const norm=x=>Math.max(0,Math.min(1,x));
const actorSide=site=>hands.find(side=>site?.startsWith(side))??null;
const mean=xs=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null;
const lostSource=(side,tracking)=>tracking?.[side]===true?'tracked':
  tracking?.[side]===false?'interrupted':'unknown';

function read(input,reply,rest,time){
  const f=reply?.frame,p=f?.pose;
  if(!p||!finite(p.hips?.[1])||!finite(f.time)||!finite(reply.clock)||reply.error)
    throw new TypeError('Invalid scene result');
  const near=hands.some(k=>['Ankle','Toe'].some(j=>p[k+j]?.[1]<=rest[k+j]+.02));
  const ground=near&&p.rigid?.airborne!==true;
  const airborne=p.rigid?.airborne??null;
  const load=f.support?.load??null,weight=f.support?.weight;
  const pads={};
  for(const side of hands){
    const h=f.support?.hands?.[side],points=input.surfaces?.[side];
    const point=input.palms?.[side]?.point;
    const hit=points?.find(x=>!x.swept);
    const share=weight>0&&h?Math.max(0,h.vertical/weight):0;
    pads[side]={share,site:h?.site??hit?.site??null,y:point?.[1]??null,
      bearing:!!h,contact:!!hit,slip:h?.slip??null};
  }
  const bearing=hands.filter(k=>pads[k].share>.04);
  return {time,clock:reply.clock,poseTime:f.time,hip:p.hips[1],tilt:p.roll??0,lean:p.lean??0,
    upright:p.head?.[1]>p.hips[1]&&Math.hypot(p.roll??0,p.lean??0)<.65,
    ground,airborne,load,pads,bearing,grip:f.grip?.part??null,pins:f.anchors?.length??0,
    anchors:f.anchors?.map(a=>a.part)??[],
    reflex:p.reflex??null,recovery:!!f.recovery,falls:reply.falls??0};
}

// Compare the *same material support*, never a centroid which jumps when
// a hand disappears. Keep an absent reference distinct from a stationary one.
function change(a,b,exclude){
  const travel=[];
  for(const hand of hands){
    if(hand===exclude)continue;
    const u=a.pads[hand],v=b.pads[hand];
    if(u.site&&u.site===v.site&&u.bearing&&v.bearing&&finite(u.y)&&finite(v.y))
      travel.push(u.y-v.y);
  }
  const palm=mean(travel),hip=a.hip-b.hip;
  return {hip,palm,relative:palm===null?null:hip-palm,
    angle:Math.hypot(b.tilt-a.tilt,b.lean-a.lean),seconds:b.time-a.time};
}

const location=(pads,sources)=>actorLocation(sources.map(k=>pads[k].site));
function actorLocation(parts){
  const sides=parts.map(actorSide);
  return !sides.length||sides.includes(null)?null:new Set(sides).size===2?'both':sides[0];
}

function sourceOf(values){
  if(values.includes('interrupted'))return 'interrupted';
  return values.length&&values.every(s=>s==='tracked')?'tracked':'unknown';
}

// Observe one *actual* input and output packet in order. The host may report
// each hand as true (seen), false (tracking interrupted), or leave it unknown.
// Estimate foot proximity only on the level floor of the initial frame.
export function createBodyObserver(initial){
  const rest={};
  for(const side of hands)for(const part of ['Toe','Ankle']){
    const k=side+part;
    rest[k]=initial?.frame?.pose?.[k]?.[1];
    if(!finite(rest[k]))throw new TypeError('Missing foot reference');
  }
  const height=initial.frame.pose.hips[1]-Math.min(rest.leftAnkle,rest.rightAnkle);
  const scale=Math.min(1.4,Math.max(.65,height/.85));
  let prior=read({},initial,rest,0),history=[prior];
  const start=prior.clock;
  let episode=0,incident=0,story=null,possible=null,calm=0,loaded=false,apex=null;
  return {
    step(input,reply,{tracking,focused=true}={}){
      if(!finite(input?.dt)||input.dt<0||input.dt>MAX_STEP||!hands.every(s=>
          tracking?.[s]===undefined||typeof tracking[s]==='boolean'))
        throw new TypeError('Invalid observation interval or tracking');
      const b=read(input,reply,rest,prior.time+input.dt);
      // Substeps can leave a fractional remainder. A full interval must
      // always advance, even if the host copied a stale reply by value.
      if(b.clock<prior.clock||b.poseTime<prior.poseTime-1e-9||
          input.dt>=DT&&b.clock===prior.clock||Math.abs(b.clock-start-b.time)>DT+1e-8)
        throw new TypeError('Actor clock reset. Start a new observer.');
      const cancelled=!focused||input.commands?.some(c=>c[0]==='suspend');
      const fixed=!!(b.grip||b.pins);
      let edge=null;
      if(cancelled){
        possible=apex=null;history=[];calm=0;loaded=false;story=null;
      }
      // A time window, independent of render rate and the number of eyes.
      while(history.length>1&&history[1].time<=b.time-.13)history.shift();
      const past=history[0]??b;
      const span=change(past,b);
      const still=span.seconds>=.1&&Math.abs(span.hip)<.012*scale&&span.angle<.065;
      const held=(b.load??0)>.65||fixed;
      // A catch can fail just before its settling window closes. Stable
      // samples collected under a different load cannot finish recovery.
      const lost=!fixed&&!b.ground?hands.filter(k=>
        prior.pads[k].share>.12&&b.pads[k].share<.04):[];
      const departed=k=>!b.pads[k].contact||tracking?.[k]===false;
      const changed=lost.length>0||!fixed&&!b.ground&&!!(prior.grip||prior.pins);
      if(story?.pending&&changed)history=[];
      if(story?.pending&&lost.length){
        // An opposite hand can leave after the disturbance was announced.
        // Update the same incident, never request a second interruption.
        // A pad that is still touching can temporarily unload on a swing.
        const gone=lost.filter(departed);
        if(gone.length){
          const part=location(prior.pads,gone);
          const affected=part&&story.affected&&story.affected!==part?'both':story.affected;
          const source=sourceOf([story.source,...gone.map(k=>lostSource(k,tracking))]);
          story={...story,source,affected};
        }
      }
      const safe=!changed&&still&&b.upright&&!b.recovery&&(b.ground||held);
      calm=safe?calm+input.dt:0;
      const settled=calm>=.115;
      const enough=b.airborne===true&&((b.load??0)>.55||fixed);
      if(!cancelled&&enough&&!loaded&&!story?.pending){
        loaded=true;
        story={episode:++episode,kind:'supported',affected:null,source:'unknown',pending:false};
      }
      // A slow lowering can be smaller than tracking noise in any short
      // window. Retain one high point while both material contacts persist.
      if(cancelled||fixed||!b.airborne||b.bearing.length!==2)apex=null;
      else if(!apex||b.hip>apex.hip||hands.some(k=>apex.pads[k].site!==b.pads[k].site))apex=b;
      const interrupted=story?.pending;
      if(!cancelled&&loaded&&!interrupted&&!fixed&&!b.ground){
        // Pressure can fade on both hands without losing a single sample.
        // Track a falling contribution over a window as well as the hard edge.
        const removed=hands.filter(s=>prior.pads[s].share>.12&&!b.pads[s].bearing);
        const released=!!(prior.grip||prior.pins);
        // A prior commanded descent is not part of a subsequent slip.
        // Use the window to spot gradual fading, then measure only the
        // motion added since the first packet that lost support.
        const base=prior;
        const gone=removed.length?removed:hands.filter(s=>{
          const before=past.pads[s].share,after=b.pads[s].share;
          // The other hand can briefly compensate. A single fading pad
          // may lose its share gradually while total load stays high.
          const weak=before>.12&&after<.10&&b.pads[s==='left'?'right':'left'].share>.32;
          return weak||before-after>.13&&after<.16&&((b.load??0)<.68||!b.pads[s].bearing);
        });
        if(possible&&!possible.anchors.length&&
            Object.keys(possible.parts).every(k=>b.pads[k].share>.18))possible=null;
        if(base.airborne&&(gone.length||released)){
          // A fall can unload a second patch that is still touching, even
          // before the first loss has been confirmed. Keep the initiating
          // side unless that second contact actually leaves or loses tracking.
          const joining=possible?gone.filter(departed):gone;
          // Keep the original reference and merge losses until the body
          // actually starts falling. The two hands may report on different ticks.
          // Start the clock at the first evidence. Never lend the elapsed
          // time of a recovered hand to a new loss on the opposite side.
          possible??={base,since:b.time,parts:{},sources:{},
            anchors:released?[...prior.anchors,...(prior.grip?[prior.grip]:[])]:[]};
          for(const s of joining){
            possible.parts[s]??=base.pads[s].site;
            possible.sources[s]??=lostSource(s,tracking);
          }
        }
        if(possible){
          for(const s of Object.keys(possible.parts)){
            if(tracking?.[s]===false)possible.sources[s]='interrupted';
            if(b.pads[s].share>.18){delete possible.parts[s];delete possible.sources[s];}
          }
          const absent=Object.keys(possible.parts);
          // An unloaded pad may still touch as it moves away. Its travel
          // is not a reference for the mass still on the opposite palm.
          const other=absent[0]==='left'?'right':'left';
          const exclude=absent.length===1&&b.pads[other].share>.18?absent[0]:null;
          // On an exact handoff the new reference may not have borne
          // any load on the preceding tick. Measure from its first load.
          if(exclude&&!possible.base.pads[other].bearing&&b.pads[other].bearing)
            possible.base=b;
          const delta=change(possible.base,b,exclude);
          const releasedLast=possible.anchors.length>0;
          const sag=delta.relative??delta.hip;
          // A squeeze can briefly unload one palm. Require sustained loss
          // AND movement relative to the remaining load, or an unsupported drop.
          const falling=delta.relative!==null||!b.bearing.length;
          // A rising hand can change relative height even while the body
          // stays level. When the patch is still touching, wait for a
          // larger real descent. A measured catch ends the candidate first.
          const touching=!releasedLast&&absent.every(s=>b.pads[s].contact);
          const caught=absent.length===0&&(!releasedLast||b.bearing.length===2&&(b.load??0)>.65);
          if(caught||delta.seconds>.32)possible=null;
          else if(b.time-possible.since>=.04&&falling&&sag>.022*scale&&delta.hip>(touching?.032:.016)*scale){
            story={episode,incident:++incident,kind:'disturbed',pending:true,
              source:sourceOf([...Object.values(possible.sources),...(releasedLast?['unknown']:[])]),
              affected:actorLocation([...Object.values(possible.parts),...possible.anchors])};
            edge='disturbed';possible=null;calm=0;
          }
        }
        const descending=d=>d.palm>.024*scale&&d.hip>.014*scale&&Math.abs(d.relative)<.018*scale+d.palm*.18;
        if(!possible&&story?.kind==='supported'&&(descending(span)||apex&&descending(change(apex,b)))){
          story={...story,kind:'lowered'};
          edge='lowered';
        }
      }else possible=null;
      if(story?.pending&&settled&&edge!=='disturbed'){
        story={...story,pending:false,recovered:true};
        edge='recovered';
      }
      if(!cancelled&&prior.ground&&b.ground&&story?.kind==='lowered'&&!held){
        const ended=hands.filter(s=>prior.pads[s].contact&&!b.pads[s].contact);
        if(ended.length){
          story={...story,kind:'endedNearFloor',affected:location(prior.pads,ended),
            source:sourceOf(ended.map(s=>lostSource(s,tracking)))};
          edge='endedNearFloor';
        }
      }
      if(b.ground&&settled&&!held)loaded=false;
      // Coalesce repeated zero-time inputs without making the history grow
      // with the number of render callbacks between physical updates.
      if(history.length>1&&b.time-history.at(-2).time<.003)history.pop();
      if(history.at(-1)?.time===b.time)history.pop();
      history.push(b);
      prior=b;
      return {
        event:story?{...story}:null,edge,
        now:{airborne:b.airborne,nearFloor:b.ground,settled:settled&&!story?.pending&&!possible,
          count:b.bearing.length,side:location(b.pads,b.bearing),grip:b.grip,pins:b.pins},
        // These measurements stay local. A model only needs factual changes.
        motion:{...span,load:b.load,reflex:b.reflex,
          alarm:story?.pending?1:possible?norm((b.time-possible.since)/.10):0}
      };
    }
  };
}
