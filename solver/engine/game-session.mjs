// Poser-specific adapter. Keep the native capture/drag plane and the existing
// rig retargeter. Physics and grab input use the shared Engine. EF keeps a separate
// response profile for its legacy expression and contact channels. One instance belongs to exactly one local actor.
import {createPerformance} from './ef-performance/index.mjs';
import {Quaternion,Vector3} from 'three';
import solverPackage from './package.json' with {type:'json'};
import * as protocol from './src/protocol.mjs';
import {Body} from './src/actor/body.mjs';
import {LocalFloor} from './src/actor/local-floor.mjs';
import {sampleFrame} from './src/actor/sample-frame.mjs';
import {GrabController,validGrab} from './src/input/grab-controller.mjs';
import {interactionPoints,liftPoints,validTarget} from './src/model/interaction-points.mjs';
import {resolveJointLimits} from './src/model/joint-limits.mjs';
import {MAX_STEP} from './src/model/time.mjs';
import {Leisure} from './src/behavior/leisure.mjs';
import {RestTurn} from './src/behavior/rest-turn.mjs';
import {observerInView} from './src/behavior/visibility.mjs';
import {frameOf} from './src/scene/snapshot.mjs';
import {createInteractionSession,applyAvoidance,cheekArmPose} from './src/interaction/public.mjs';
import {encodePose,shoulderBasis} from './src/output/pose-encoder.mjs';
import {EndfieldHands,withFingers} from './endfield-hands.mjs';
import {Romance} from './endfield-romance.mjs';
import {FaceTouch,facePointer,expressFace} from './endfield-face-touch.mjs';

const travelRadius=5;
const part=p=>p==null || interactionPoints.includes(p);
const zones=new Set('hair forehead cheek chin lips neck collar chest belly waist shoulder upperArm elbow forearm palm fingers thigh knee shin boot'.split(' '));
const clear=e=>e.anchor==='unpinAll' && e.phase==='end';
// Older dev.14 bundles predate the shared wire validator.
function eventOK(e) {
  if(protocol.validWireGrab) return protocol.validWireGrab(e);
  return e?.v===1 && e.type==='grab' && (e.mouse==null || typeof e.mouse==='boolean') &&
    (clear(e)?validGrab({...e,id:1}):validGrab(e) && (e.anchor==null ||
      (liftPoints.includes(e.bone) && (e.anchor==='pin'||(e.anchor==='unpin' && e.phase==='end')))));
}
function pointerOK(p) {
  return p==null || (part(p.part) && p.scale>0 &&
    [p.scale,p.x,p.y,p.dx,p.dy,p.cx??-1,p.cy??-1].every(Number.isFinite));
}

// Endfield gives us projected joints, not a VRM surface. All offsets are
// screen metres, with +Y down. Prefer the native pick even over the torso.
function site(joint,{dx,dy,cheekSide},hit) {
  if(!joint) return null;
  let zone;
  // The local layer bends the selected ear or tail. Reuse neck/waist
  // responses for gaze and posture, with no new physical grip targets.
  if(hit==='ear' && joint==='head')zone='neck';
  else if(hit==='tail' && joint==='hips')zone='waist';
  else if(zones.has(hit)) zone=hit;
  else if(joint==='head') zone=dy<-.03?'hair':dy>.005 && Math.abs(dx)>.035?'cheek':'forehead';
  else if(joint==='chest') zone=dy<-.08?'collar':dy>.09?'belly':'chest';
  else if(joint==='hips') zone='waist';
  else if(joint.endsWith('Hand')) zone='palm';
  else if(joint.endsWith('Ankle')) zone='boot';
  else zone=joint.replace(/^(left|right)/,'').toLowerCase();
  return {part:joint,zone,side:zone==='cheek' && Math.abs(cheekSide)===1?cheekSide:Math.sign(dx)||1};
}

function makeView() {
  return {
    nativeDwell:true,strokeGraceMs:80,scale:500,right:[1,0,0],up:[0,1,0],walkRoom:[1,1],
    pick() { return this.pointer && site(this.pressed||this.pointer.part,this.pointer,this.zone||this.pointer.zone); },
    project(joint) {
      const p=this.pointer;
      if(!p) return null;
      if(joint===(this.pressed||p.part)) return [p.x-p.dx*p.scale,p.y-p.dy*p.scale];
      if(joint==='chest' && p.cx>=0 && p.cy>=0) return [p.cx,p.cy];
      return null;
    }
  };
}

// The original mouse/VR controller identifiers can overlap. Source events
// are ordered by their common stream sequence. A re-grab of a fixed point
// starts a new plane at its last target, never at the moving rendered wrist.
class Contacts {
  // Unity points are immutable between deliberate mouse edits. Solver targets
  // have a different origin and Z axis and cannot be used as game positions.
  world=new Map();
  controller=new GrabController(true);
  seq=0;
  serial=0;
  pending=null;
  stop() {
    this.controller.cancel();
    this.pending=null;
  }
  handle(body,e,t,sendPointer,pointer) {
    if(e.seq<=this.seq) return;
    this.seq=e.seq;
    if(clear(e)) {
      this.stop();
      sendPointer('cancel');
      body.unpinAll();
      this.world.clear();
      return;
    }
    const start=e.phase==='start', end=e.phase==='end', bone=e.bone;
    if(start) {
      // A missing mouse-up must not pass its brush or grab to a new press.
      if(this.pending?.initial.mouse) sendPointer('cancel');
      this.stop();
      // The surface event and the camera projection are published separately.
      // Keep a missing first projection from turning a stroke into a grab.
      const waiting=e.mouse && !pointer && !e.anchor && (e.touchOnly || !!e.zone);
      this.pending={initial:e,id:++this.serial,last:t,waiting};
    }
    const g=this.pending;
    if(!g || g.initial.id!==e.id || g.initial.bone!==bone || !!g.initial.mouse!==!!e.mouse) return;
    g.last=t;
    if(end) this.pending=null;
    let down=start;
    if(g.waiting && !e.cancelled) {
      if(!e.lift && !e.depth && !e.anchor) {
        if(pointer?.part!==bone || t-g.initial.t>.25) return;
        // Never apply the motion of a missing ray on the first valid sample.
        g.strokeTarget=[...e.target];
        g.projected=true;
        if(end) sendPointer('down',bone,g.initial);
        else down=true;
      }
      g.waiting=false;
    }
    const pressed=e.mouse && sendPointer(e.cancelled?'cancel':down?'down':end?'up':'move',bone,g.initial);
    if(g.initial.touchOnly) return;
    if(e.cancelled || e.anchor==='unpin') {
      this.controller.cancel();
      if(!e.cancelled && body.unpin(bone)) this.world.delete(bone);
      return;
    }
    if(start && e.anchor==='pin') {
      const fixed=body.pinned.find(a=>a.part===bone);
      if(!fixed) { this.pending=null; return; }
      this.bind(g,e,fixed.target);
    }
    if(g.anchor) {
      if(e.stale) return;
      const a=g.anchor;
      const delta=new Vector3().fromArray(e.target).sub(a.start).applyQuaternion(a.inverse);
      delta.z=-delta.z;
      const target=delta.add(a.origin).toArray();
      if(validTarget(target) && target.some((v,i)=>Math.abs(v-a.previous[i])>1e-7) && body.pin(bone,target)) {
        a.previous=target;
        // A newly selected marker can lag the solver by a render frame.
        // Preserve the old world point and apply only this drag's delta.
        this.world.set(bone,a.world.map((v,i)=>v+(e.target[i]-a.raw[i])));
      }
      return;
    }
    // Let the shared interaction detector distinguish a touch or stroke from
    // a pull. A native depth change or lock must work with a stationary cursor.
    if(!g.started) {
      // A missed projection cannot turn a brush into a grab. A stream
      // without a projected press (e.g. VR) still owns its world input.
      if(pressed)g.projected=true;
      if(g.projected && !pressed?.grabbed && !e.lift && !e.anchor && !e.depth) {
        // Match Interaction's last brush sample. Camera motion and the
        // path already consumed by the stroke must not enter the pull.
        if(!e.stale && (pressed?.stroke || pressed?.caressTime!=null))g.strokeTarget=[...e.target];
        return;
      }
      g.started=true;
      const target=g.strokeTarget??g.initial.target;
      if(!this.controller.handle(body,{...g.initial,target,id:g.id,lift:false},t)) return;
    }
    if(start || !this.controller.active) return;
    // A caress on an already held palm keeps the wrist in place. Rebase
    // before a subsequent pull to avoid applying the entire stroke at once.
    if(pressed?.caressTime!=null && !pressed.pulling && !e.anchor && !e.lift && !e.depth && !body.grip?.rigid) {
      const grip=this.controller.current;
      grip.start.fromArray(e.target);
      grip.origin.fromArray(body.grip.target);
      if(end) e={...e,tap:false};
    }
    // Convert Shift-release to a final move before transferring ownership.
    const pin=e.anchor==='pin';
    const moved=this.controller.handle(body,{...e,id:g.id,phase:pin?'move':e.phase,lift:!!e.lift},t);
    if(!moved || !pin || e.stale) return;
    const target=body.lift?.goal??body.grip?.target;
    if(validTarget(target) && body.pin(bone,target)) {
      this.controller.cancel();
      this.world.set(bone,[...e.target]);
      this.bind(g,e,target);
    } else if(end) this.controller.cancel();
  }
  bind(g,e,target) {
    const inverse=new Quaternion();
    if(e.source_to_world) inverse.fromArray(e.source_to_world).normalize().invert();
    g.anchor={inverse,start:new Vector3().fromArray(e.target),raw:[...e.target],
      world:[...(this.world.get(e.bone)??e.target)],
      origin:new Vector3().fromArray(target),previous:[...target]};
  }
}

export function createGameSession(companion) {
  const hands=new EndfieldHands();
  const romance=new Romance();
  const faceTouch=new FaceTouch();
  const floor=new LocalFloor(travelRadius), limits=resolveJointLimits('engine'), shoulders=shoulderBasis(.125);
  const body=new Body({workspace:floor,extendedContacts:true,cameraPartner:true,jointLimits:limits,
    scene:()=>body.attention.facingScreen===true?
      {id:'observer',position:body.attention.observer,share:false}:null});
  floor.anchor=[...body.pose.hips];
  body.attention.hoverReach=false;
  // At close range even a small sidestep can strand the neck at 30 degrees.
  // Let the feet catch up after the camera settles and the interaction ends.
  body.attention.restTurn=new RestTurn({threshold:.30,offset:.08,delay:.9,drift:.09});
  body.leisure=new Leisure(42);
  let previous,last,seq=0,closed=false,event,offer,eventId=0,offerId=0;
  const view=makeView(), contacts=new Contacts(), options={};
  let commands=[];
  const proxy={queue:(...args)=>commands.push(args)};
  // EF-specific legacy expression cues stay out of the standalone SDK.
  const play=createPerformance();
  play({v:1,op:'reset',seed:173});
  options.respond=(result,input,details)=>{
    // The warm response intentionally ignores contact when frightened.
    // Preserve the protective gesture in that mode.
    details.interaction.touchStyle=options.fear?'cover':'warm';
    if(details.contact)details.contact.rubThreshold=.018;
    const press=details.interaction.press, surface=view.pointer?.surface;
    // The adapter owns these two gestures. Suppress the generic stroke
    // pose on the presentation copy only, keeping the actual stroke intact.
    if(press?.part==='head' && (press.zone==='lips' || press.zone==='chin'))delete press.caressTime;
    if(press?.zone==='chest' && view.pointer?.zone==='chest' && Array.isArray(surface) &&
       surface.length===3 && surface.every(Number.isFinite) &&
       Math.abs(Math.hypot(surface[0],surface[1])-1)<.001 && Math.abs(surface[2])<=1)
      press.surface=surface;
    const {attention,offer,turning,lift,frame}=result;
    const value=play({...details,v:1,op:'step',dt:input.dt,commands:input.commands,frame,
      scene:{attention,offer,turning,lift}});
    if(value.error)throw Error(value.error);
    return applyAvoidance(value,details.avoidance);
  };
  const ui=createInteractionSession(proxy,view,options);

  function snapshot(take=false) {
    const a=body.attention,p=a.partner,e=a.event,o=body.offer;
    if(e && event!==e) {event=e;eventId++;}
    if(o && offer!==o) {offer=o;offerId++;}
    const frame=frameOf(sampleFrame(body),body.pinned,body.exertion);
    Object.assign(proxy,frame,{anchors:frame.anchors??[]});
    return {frame,lift:!!body.lift,canOffer:body.canOfferHand(),gesture:!!body.gesture,
      offer:o?{id:offerId,part:o.part,phase:o.phase,outcome:o.outcome}:null,
      attention:{visible:!!a.observer && a.blink<.65 && observerInView(body.pose,a.observer),
        hover:a.hover,blink:a.blink,event:e?{id:eventId,part:e.part,seen:e.seen,found:e.found}:null,
        partner:{revision:p.revision,activity:p.activity,leisure:true,
          initiative:take?p.take(body,body.state==='idle' && !e && !a.hover && !body.leisure.current):null}}};
  }
  let scene=snapshot();

  function step(tick) {
    const {t,observer=null,events,desktop,behavior={},mind,action}=tick;
    let pointer=facePointer(tick.pointer,ui.interaction.press);
    if(closed || tick.v!==1 || tick.type!=='tick' || !Number.isFinite(t) || t<0 || t<=last ||
       (observer!==null && !validTarget(observer)) || !Array.isArray(events) || events.length>128 ||
       !events.every(eventOK) || !pointerOK(pointer) || !part(desktop?.notice) || !part(desktop?.touch))
      throw TypeError('invalid_tick');
    const dt=last===undefined?0:Math.min(MAX_STEP,t-last), now=t*1000;
    body.setObserver(observer && body.pose.hips.map((x,i)=>x+observer[i]),desktop?.looking);
    commands=[];
    body.gait=tick.gait==='B'||tick.gait==='C'?tick.gait:'A';
    options.invite=options.proactive=behavior.invite!==false;
    options.fear=behavior.fear===true;
    options.aversion=behavior.aversion===true;
    view.pointer=pointer;
    if(pointer) view.scale=pointer.scale;
    const hasBearing=observer && Math.hypot(observer[0],observer[2])>.01;
    view.bearing=hasBearing?Math.atan2(observer[0],observer[2]):0;
    const c=Math.cos(view.bearing),s=Math.sin(view.bearing);
    view.right=[c,0,-s];
    const offset=body.pose.hips.map((v,i)=>v-floor.anchor[i]);
    const x=offset[0]*c-offset[2]*s;
    const span=Math.sqrt(Math.max(0,floor.walkingRadius**2-(offset[0]*s+offset[2]*c)**2));
    view.walkRoom=[Math.max(0,span+x),Math.max(0,span-x)];
    if(pointer?.cx>=0 && pointer.width>0) {
      view.walkRoom=view.walkRoom.map((room,i)=>Math.min(room,
        Math.max(0,(i?pointer.width-pointer.cx:pointer.cx)/pointer.scale-.2)));
    }
    view.wary=!!ui.status?.wary;
    let down=false,up=false,cancel=false,released=null;
    const sendPointer=(type,bone,source)=>{
      const prior=ui.interaction.press;
      if(type==='cancel')cancel=true;
      if(!pointer && type!=='cancel' && type!=='leave') {
        if(prior && type==='up'){cancel=true;ui.handle({type:'cancel',now});}
        return null;
      }
      // Chin/lip tracking belongs only to the previous contact. The next
      // press must pick the current landmark, even in the same native tick.
      if(type==='down')view.pointer=pointer=tick.pointer;
      view.pressed=type==='down'?bone:null;
      view.zone=type==='down'?source?.zone:null;
      ui.handle({type,now,x:pointer?.x,y:pointer?.y,touchOnly:source?.touchOnly===true});
      if(type==='down'){
        down=!prior && ui.interaction.press?.touchOnly===true;
        if(prior || !ui.interaction.press)cancel=true;
        else {released=null;up=cancel=false;}
      }
      if(type==='up'){up=true;released=prior;}
      view.pressed=null;
      view.zone=null;
      return type==='up'?prior:ui.interaction.press;
    };
    if(contacts.pending && t-contacts.pending.last>.25) {
      contacts.stop();
      sendPointer('cancel');
    }
    for(const e of events) contacts.handle(body,e,t,sendPointer,pointer);
    if(!events.some(e=>e.mouse)) {
      if(pointer) sendPointer('move');
      else if(ui.interaction.cursor) sendPointer('leave');
    }
    ui.tick(now);
    if(action && !events.length && !ui.interaction.active && !body.grip && !body.anchors &&
       !body.recovery && !body.lift) {
      if(action==='offer') commands.push(['offer']);
      else if(action==='wave' || action==='nod') commands.push(['gesture',action]);
    }
    // Performance observes the entire contact history. Only the native world
    // stream above writes constraints; the projected cursor never moves them.
    const input={dt,commands:commands.slice(-128)};
    ui.prepare(input,scene);
    body.restYaw=hasBearing && !body.leisure.current?input.restYaw:undefined;
    if(body.restYaw==null) body.attention.restTurn.reset();
    const p=body.attention.partner;
    Object.assign(p,{enabled:input.partner.enabled,busy:input.partner.busy,
      pauseIdle:input.partner.pauseIdle,walkRoom:input.partner.walkRoom,evade:input.partner.evade??0});
    for(const [op,a] of input.commands) {
      if(op==='touch') body.touch(a,{projected:true});
      if(op==='gesture' && body.state==='idle' && !body.attention.event)
        body.gesture={part:a==='nod'?'chest':'rightHand',start:body.time};
      if(op==='interact') p.interact(body.time,a);
      if(op==='cancelOffer') body.cancelOffer();
      if(op==='offer' && (!a || body.attention.sees(body,a))) body.offerHand(a??undefined);
    }
    if(!body.grip && !body.recovery && !body.lift && !events.length) {
      const palm=observer && !ui.interaction.hover && !ui.interaction.active?desktop:null;
      body.notice(ui.interaction.hover??palm?.notice);
      if(palm?.touch) body.touch(palm.touch);
    }
    const stroke=ui.interaction.press?.stroke;
    if(body.anchors && stroke && now-stroke.time<190) body.petHead(stroke.side);
    body.advance(dt,b=>floor.step(b));
    const response=companion?.update(body,mind);
    scene=snapshot(input.partner.take);
    const {acted,arm}=ui.present(scene,input);
    const free=!body.grip && !body.recovery && !body.pinned.length && !body.lift;
    const pose=cheekArmPose({...scene.frame.pose,...acted.pose},free?arm:null);
    // Pass the orbit, not the normalized wrist target. Only the host knows
    // its actual fingertip length and cheek surface. Send Cartesian offsets
    // so the renderer can interpolate through the wrap of the stroke phase.
    let cheekContact;
    if(pose.cheekArm){
      const phase=2*Math.PI*arm.stroke;
      cheekContact=[arm.side,pose.cheekArm.reach,.005*arm.rub*Math.sin(phase),.006*arm.rub*Math.cos(phase)];
    }
    const press=ui.interaction.press;
    const enabled=behavior.adultRomance===true && !options.fear && !options.aversion &&
      free && !arm && !action && body.state==='idle' && !acted.portrait.blocked &&
      !acted.status.wary && !acted.status.guarded && !acted.status.effort && acted.status.protest==null;
    const sample={enabled,down,up,cancel,press:released??press,pointer,t,dt,
      overHead:ui.interaction.hover==='head'};
    const face=faceTouch.step({...sample,arm,phase:acted.portrait.fx?.phase,
      allowPose:free && body.state==='idle' && !acted.portrait.blocked,
      blocked:options.fear || options.aversion || !!action || !!body.recovery || !!body.lift ||
        !!body.grip || !!pose.support || !!pose.brace || (press && !pointer)},pose);
    const flirt=romance.apply(sample,pose);
    const available=!options.fear && !options.aversion && !action && !pose.support && !pose.brace;
    const locked=available && body.pinned.length>0 && body.state==='locked';
    const mobile=available && free && !arm;
    faceTouch.transition(sample,face,flirt,pose,scene.frame.pose,mobile,locked);
    const encoded=encodePose(pose,floor.anchor,previous,shoulders,travelRadius,limits);
    if(locked)faceTouch.anchoredHead(encoded.rot,face);
    hands.append(encoded.rot,pose,acted.fingers,arm,dt,flirt?.pinky);
    const w=acted.weights, expr=encoded.expr;
    expr.surprised=Math.min(1,Math.max(expr.surprised,w.EYE_Surprised??0));
    expr.sad=Math.min(1,Math.max(expr.sad,w.BRW_Sorrow??0,w.MTH_Down??0));
    expr.blink=Math.min(1,Math.max(expr.blink,w.EYE_Close??0));
    expressFace(expr,face,flirt);
    const blush=faceTouch.expression(expr,Math.max(acted.status.blush,flirt?.blush??0,face?.blush??0),
      scene.frame.pose.gaze.blink);
    previous={rot:encoded.rot};
    last=t;
    const zone=press?.zone==='neck' && pointer?.zone==='ear'?'ear':
      press?.zone==='waist' && pointer?.zone==='tail'?'tail':press?.zone;
    const touch=press && !press.outside && !press.grabbed && !press.locked && !body.grip?
      {zone,stroke:now-(press.stroke?.time??press.caressTime??-Infinity)<190}:null;
    const strokeId=press && !press.locked && !press.pulling && !press.outside &&
      now-(press.stroke?.time??press.caressTime??-Infinity)<190 ? contacts.pending?.initial.id : 0;
    return {v:1,type:'pose',seq:seq++,t,...encoded,state:body.state,held:body.grip?.part??null,
      guidedWalking:(body.stride.walk?.flow??0)>.1,
      anchors:body.pinned.map(a=>({...a,world:contacts.world.get(a.part)})),
      touch,pulling:!!(body.grip && press?.pulling),evade:input.partner.evade??0,
      rigid:body.grip?.rigid===true,offer:body.offer?.part??null,
      feet:floor.feet(body,pose),fall:floor.recovery(body,pose),
      gaze:[pose.gaze.x,pose.gaze.y],focus:pose.gaze.phase,
      ...(strokeId && {strokeId}),...(flirt && {romance:flirt.name}),
      ...(cheekContact && {cheekContact}),
      ...((cheekContact || face) && {faceGesture:cheekContact?'rub':face.zone}),
      blush,
      ...(acted.status.chestOffset && {chestOffset:acted.status.chestOffset}),
      cue:acted.cue??'',pet:Math.max(acted.status.pet,body.petWeight),...(response && {mind:response})};
  }
  return {
    hello:()=>{
      const info=protocol.hello(true);
      return {...info,skeleton:withFingers(info.skeleton),expressions:[...info.expressions,'efSmile','efWinkL','efWinkR'],
        engine:'AwakenCore',engineVersion:solverPackage.version};
    },
    step,
    close() {
      if(closed) return;
      closed=true;
      contacts.stop();
      companion?.close();
    }
  };
}
