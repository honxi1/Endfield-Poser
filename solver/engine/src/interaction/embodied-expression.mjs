// SPDX-License-Identifier: AGPL-3.0-only
import {add,sub,rotate} from '../model/math.mjs';
// Optional eye and expression accents. Physics, tracking, gestures and
// speech playback are owned by their existing layers.
const clamp=(x,min=0)=>Math.min(1,Math.max(min,x));
const blend=(a,b,rate,dt)=>a+(b-a)*-Math.expm1(-rate*dt);
const smooth=x=>clamp(x)**2*(3-2*clamp(x));
const gate=(t,a,b,c,d)=>smooth((t-a)/(b-a))*smooth((d-t)/(d-c));

export function expression(style){
  const open=style==='open';
  let t=0,start=null,reflex=null,relief=null,side=1,effort=0;
  let gazeX=0,gazeY=0,blink=0,mouth=0,brow=0;
  return (dt,body,playing)=>{
    t+=dt;
    if(playing)start??=t;
    if(body.edge==='disturbed'){
      reflex=t;relief=null;effort=0;
      side=body.event.affected==='left'?1:body.event.affected==='right'?-1:0;
    }
    if(body.edge==='recovered'&&reflex!==null)relief=t;
    if(body.event?.pending){
      const {angle,hip}=body.motion;
      effort=Math.max(effort,clamp(2.5*angle+4*Math.max(0,hip)));
    }
    // Try to look away during delivery. Return to the partner if the
    // player pauses or a physical correction takes precedence.
    const speaking=start===null?0:t-start;
    const glance=playing?gate(speaking,0,.17,.55,1.12):0;
    const reacting=reflex!==null;
    const elapsed=reacting?t-reflex:0;
    const calm=relief===null?0:smooth((t-relief)/(open?1.05:.44));
    const urgent=reacting?Math.exp(-elapsed/.18):0;
    const tension=reacting?(1-calm)*(.38+.62*urgent):0;
    const intensity=reacting?0:gate(t,0,.18,1.05,1.85);
    const concern=reacting?(1-calm)*smooth((elapsed-.12)/.35)*(open?.32:.06):0;
    const blinkTarget=reacting?gate(elapsed,-.03,.035,.072,.17):.24*gate(speaking,0,.045,.067,.14);
    const x=reacting?side*.28*tension:(open?.12:.33)*glance;
    // In the pose contract positive pitch looks down.
    const y=reacting?.52*tension:.08*intensity;
    const brows=clamp(.66*tension+concern+(open?.19:.055)*intensity);
    const lips=playing?.17:clamp(.31*urgent+(open?.16:.035)*tension);
    gazeX=blend(gazeX,x,16,dt);
    gazeY=blend(gazeY,y,16,dt);
    blink=blend(blink,blinkTarget,42,dt);
    brow=blend(brow,brows,reacting?17:9,dt);
    mouth=blend(mouth,lips,22,dt);
    // A gesture or contact can still take priority over this amplitude.
    // The first sample has zero amplitude but contact can already take over.
    const age=t-relief,end=open?1.31:.66;
    const release=relief===null||age>=end?null:
      effort*(open?gate(age,0,.21,.39,end):.38*gate(age,0,.16,.21,end));
    return {face:{gazeX,gazeY,blink,brow,mouth},release};
  };
}

// The final display can decline an arm. Keep only rotations that were
// actually applied, never world positions, a solver pose or an actor ID.
const sides=['left','right'];
// Surface sites and explicit touch commands use the actor's side.
// The shared shoulder span has no unique side and protects both arms.
const occupiesArm=(k,site)=>site==='shoulders'||site===k+'Shoulder'||site===k+'Elbow'||
  site===k+'UpperArm'||site===k+'Forearm'||site===k+'Wrist'||site===k+'Hand';
export function armHandoff(){
  let last={},retired={};
  function clear(){
    last={};retired={};
  }
  function step(clock,wish,body,input,frame,tracking){
    if(body.edge==='disturbed'||body.edge==='recovered')clear();
    if(!wish&&!last.left&&!last.right)return null;
    const arms={},amount=wish?.release;
    if(amount!=null||last.left||last.right){
      const p=frame.pose;
      const free=body.now.settled&&body.now.nearFloor&&!body.now.count&&!frame.grip&&
        !frame.anchors?.length&&!frame.recovery&&!p.ragdoll&&!p.rigid?.airborne&&
        !p.brace&&!p.seated&&!p.support&&!p.held&&!p.invitation&&!p.offer?.weight&&
        tracking?.left!==false&&tracking?.right!==false;
      const rest=frame.state==='idle'||frame.state==='landing';
      const canFade=rest||frame.state==='wave'||frame.state==='nod';
      const hits=Object.values(input.surfaces??{}).flat();
      const side=body.event?.affected;
      const oneSide=sides.includes(side);
      for(const k of sides){
        if(!free||!canFade||(oneSide&&side!==k)||p[k+'Brace']||p[k+'Support']||
            hits.some(c=>occupiesArm(k,c.site))||
            input.commands?.some(([op,part])=>op==='touch'&&occupiesArm(k,part))){
          retired[k]=true;
          delete last[k];
        }else if(rest&&amount>.001&&!retired[k])arms[k]=amount;
        else if(last[k]){
          // Age from the last visible source frame, never per eye or per query.
          retired[k]=true;
          const weight=last[k].weight*(1-smooth((clock-last[k].at)/0.16));
          if(weight>.001)arms[k]=weight;
          else delete last[k];
        }
      }
    }
    return wish||arms.left||arms.right?{face:wish?.face??null,arms}:null;
  }
  function present(clock,acted,display,playing){
    const out=applyExpression(acted,display.face,playing,display.arms);
    display.drawn=null;
    for(const k of Object.keys(display.arms)){
      if(out?.pose?.[k+'Hand']!==acted?.pose?.[k+'Hand']){
        const weight=display.arms[k];
        (display.drawn??={})[k]=weight;
        if(!retired[k]&&display.face)last[k]={weight,at:clock};
      }else{
        retired[k]=true;
        delete last[k];
      }
    }
    return out;
  }
  return {step,present,clear};
}

// Merge into the normal layer once, without touching joints or overriding
// a guarded portrait, existing blink or lip sync. The demo can separately
// draw mouth as a speech indicator; it is not a synthesized phoneme.
export function applyExpression(acted,face,playing,arms){
  if(!acted?.pose||acted.status?.guarded||acted.portrait?.playing)return acted;
  if(!face){
    if(acted.accent?.weight||acted.arm||acted.pose.ragdoll)return acted;
    const pose={...acted.pose};
    for(const k of Object.keys(arms))releaseArm(pose,k,arms[k]);
    return {...acted,pose};
  }
  const {gazeX,gazeY,blink,brow,mouth}=face;
  if(Math.max(Math.abs(gazeX),Math.abs(gazeY),blink,brow,playing?0:mouth,...Object.values(arms))<.001)return acted;
  const pose={...acted.pose},g=pose.gaze;
  if(g)pose.gaze={...g,x:clamp((g.x??0)+gazeX,-1),y:clamp((g.y??0)+gazeY,-1),
    blink:Math.max(g.blink??0,blink)};
  const weights={...acted.weights};
  const add=(name,v)=>{if(v>.001)weights[name]=clamp((weights[name]??0)+v);};
  add('BRW_Surprised',.72*brow);
  add('BRW_Sorrow',.28*brow);
  if(!playing)add('MTH_Surprised',mouth);
  if(!acted.accent?.weight&&!acted.arm&&!acted.pose.ragdoll)
    for(const k of Object.keys(arms))releaseArm(pose,k,arms[k]);
  return {...acted,pose,weights};
}

// Rotate the two original bone vectors in torso space. The shoulder,
// forearm lengths and wrist ownership do not drift on repeated renders.
function releaseArm(p,side,amount){
  const yaw=p.yaw??0,sign=side==='left'?1:-1;
  const elbow=side+'Elbow',hand=side+'Hand',socket=p[side+'Shoulder'];
  if(!socket||!p[elbow]||!p[hand])return;
  const turn=(v,out,flex)=>{
    const [x,y,z]=rotate(v,-yaw);
    const a=out*sign*amount,b=flex*amount;
    const h=y*Math.cos(a)+x*Math.sin(a);
    return rotate([x*Math.cos(a)-y*Math.sin(a),h*Math.cos(b)+z*Math.sin(b),
      z*Math.cos(b)-h*Math.sin(b)],yaw);
  };
  const upper=turn(sub(p[elbow],socket),.082,.018);
  const lower=turn(sub(p[hand],p[elbow]),.034,.13);
  p[elbow]=add(socket,upper);
  p[hand]=add(p[elbow],lower);
}
