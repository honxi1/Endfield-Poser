import {onHand,canPet,sameSite,directGripSite} from '../performance/sites.mjs';
import {interactionPoints as parts, liftPoints, validTarget as valid3} from '../model/interaction-points.mjs';
import {validArmSample} from '../scene/request.mjs';
import {clamp} from '../model/math.mjs';
export {onHand,canPet,pokeSite,sameSite} from '../performance/sites.mjs';
export {parts};
export {presentationInput,boundedEvents} from './presentation.mjs';
const canLift = part => liftPoints.includes(part);
const holdMs = 600;
const pinHoldMs = 750;
const dblClickMs = 380;
const tapMs = 320;
const unavailable = f => !f?.pose || f.recovery || f.state === 'landing' || f.state === 'rise';
const valid2 = p => p?.length===2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);

// Horizontal and vertical reach from the press (projected metres), then
// initial pull speed (metres/second). Hair and cheek have their own solvers.
export const strokeProfiles=Object.freeze({
  lips:     [.044,.031,.72],
  chin:     [.060,.046,.84],
  neck:     [.074,.065,.94],
  collar:   [.104,.079,1.04],
  chest:    [.140,.110,1.24],
  belly:    [.132,.115,1.18],
  waist:    [.115,.088,1.05],
  back:     [.155,.175,1.35],
  hipBack:  [.112,.090,1.02],
  shoulder: [.091,.085,1.04],
  upperArm: [.080,.122,1.12],
  elbow:    [.070,.075,.93],
  forearm:  [.078,.117,1.05],
  palm:     [.062,.073,.83],
  fingers:  [.052,.063,.78],
  thigh:    [.112,.156,1.20],
  knee:     [.078,.082,.96],
  shin:     [.081,.152,1.13],
  boot:     [.086,.085,.96]
});

const edgeSlop=.012,edgeSpeed=.8;
const edgeTravel=ms=>Math.max(edgeSlop,edgeSpeed*ms/1000);

// A native cursor can skip the first few pixels of a stroke or briefly
// lose its projected joint. Give short movements a minimum sample window.
// At the edge, a deliberate outward tug still takes over immediately.
function strokeRange(d,now,distance,radius,speed){
  const active=d.stroke!=null || d.caressTime!=null;
  const grace=d.strokeGraceMs??0;
  if(!active && !d.touchOnly && distance>speed*Math.max(1,grace,now-d.since)/1000)return false;
  if(radius>1){
    if(!grace || radius>1.25)return false;
    // A press near the hairline may already be on the ellipse's edge.
    if(!active && distance>.04)return false;
    if(active && distance-d.strokeDistance>edgeTravel(now-d.strokeAt))return false;
  }
  if(grace){d.strokeDistance=distance;d.strokeAt=now;}
  return true;
}

function gentle(d,x,y,now){
  if(!d.profile || d.pulling || d.locked)return false;
  const [rx,ry,speed]=d.profile;
  const u=(x-d.x0)/d.scale,v=(y-d.y0)/d.scale;
  if(!strokeRange(d,now,Math.hypot(u,v),Math.hypot(u/rx,v/ry),speed))return false;
  d.caressTime=now;
  return true;
}

// A short back-and-forth can fit entirely inside the lift radius. Match
// MouseLift's desktop-pixel test: ignore jitter and require a reversal.
function shortStroke(d,x,y,now){
  if(d.moved || d.locked || (!d.profile && !canPet(d)))return false;
  const drift=Math.hypot(x-d.x0,y-d.y0);
  const trail=d.trail??={x:d.x0,y:d.y0,length:0,now:d.since};
  const step=Math.hypot(x-trail.x,y-trail.y);
  if(step<3)return false;
  if(drift>d.slop){
    // A reversal can cross slop on the very sample that would lock.
    // Count only slow returns within this surface's usual stroke bounds.
    if(!trail.length || !d.profile || now-d.since<holdMs)return false;
    const [rx,ry,speed]=d.profile;
    if(step/d.scale>speed*Math.max(1,now-trail.now)/1000 ||
       Math.hypot((x-d.x0)/rx,(y-d.y0)/ry)>d.scale)return false;
  }
  trail.x=x;trail.y=y;trail.now=now;trail.length+=step;
  return trail.length>=12 && trail.length-drift>=5;
}

const leftStop=(d,x,y)=>!d.stillPos || Math.hypot(x-d.stillPos[0],y-d.stillPos[1])>=6;

// Use the view at press time, even if the character turns to look at us.
function dragDelta(d) {
  const dx=d.x-d.x0,dy=d.y0-d.y;
  return d.right.map((r,i)=>(dx*r+dy*d.up[i])/d.scale);
}

const headRadius=(u,v)=>Math.hypot(u/.165,(v-.035)/.185);
const brushSpeed=1.42;

// Scrolling the view or tilting the head can move the original hair
// patch. A return may end at either the screen point or the local point.
function withinHairEdge(d,x,y,cx,cy,radius){
  const start=d.x0-cx;
  if(start*(x-cx)<=0)return false;
  if(radius<=headRadius(start/d.scale,(d.y0-cy)/d.scale))return true;
  if(!d.stroke || !d.hairOffset)return false;
  const [dx,dy]=d.hairOffset;
  if(dx*(x-cx)<=0)return false;
  if(radius<=headRadius(dx/d.scale,dy/d.scale))return true;
  const drift=Math.max(Math.abs(x-cx-dx),Math.abs(y-cy-dy));
  // Allow round-off in the two projections. Integer samples can each
  // round by half a pixel, but a full pixel of travel is a real move.
  const error=4*Number.EPSILON*Math.max(1,Math.abs(x),Math.abs(y),Math.abs(cx),Math.abs(cy));
  return drift<=error || (drift<1-error && [d.x0,d.y0,x,y].every(Number.isInteger));
}

// Two rounded endpoints bound each axis of travel to within one pixel.
const minPixels=(dx,dy)=>Math.hypot(Math.max(0,dx-1),Math.max(0,dy-1));
// Whole millisecond timestamps can overstate the time by up to 1 ms.
const couldPull=(dx,dy,scale,ms)=>Math.hypot(dx+1,dy+1)>
  brushSpeed*scale*(Number.isInteger(ms)?ms-1:ms)/1000;
const pixelStroke=(d,x,y,prevX,prevY)=>d.stroke && d.zone==='hair' &&
  [d.x0,d.y0,prevX,prevY,x,y].every(Number.isInteger);
const sameDirection=([x0,y0],prevX,prevY,x,y)=>
  (prevX-x0)*(x-prevX)+(prevY-y0)*(y-prevY)>0;

// Accept a possible slow return only if even the largest offset rules out
// a fast pull. At low zoom a single pixel can still be an abrupt tug.
function roundedBrush(d,x,y,prevX,prevY,elapsed){
  if(!pixelStroke(d,x,y,prevX,prevY))return false;
  const dx=Math.abs(x-prevX),dy=Math.abs(y-prevY);
  return minPixels(dx,dy)<=edgeSpeed*d.scale*elapsed/1000 && !couldPull(dx,dy,d.scale,elapsed);
}

// At high input rates a single small step can round below the speed limit.
// Only bridge one uncertain step between two quick moves in the same direction.
function continuesPull(d,x,y,now,prevX,prevY,elapsed){
  if(!d.fastFrom || !pixelStroke(d,x,y,prevX,prevY))return false;
  const [x0,y0,t0]=d.fastFrom;
  if(Math.hypot(prevX-x0,prevY-y0)>edgeSlop*d.scale ||
     !sameDirection(d.fastFrom,prevX,prevY,x,y))return false;
  return couldPull(Math.abs(x-prevX),Math.abs(y-prevY),d.scale,elapsed) &&
    minPixels(Math.abs(x-x0),Math.abs(y-y0))>edgeSpeed*d.scale*(now-t0)/1000;
}

// Allow one small displacement per burst, not per high-rate pointer event.
// Net travel lets an unsteady cursor return to the same spot without pulling.
function slowBrush(d,x,y,now,prevX,prevY){
  let previous=d.stroke?.time??d.lastMoveAt??d.since;
  const step=Math.hypot(x-prevX,y-prevY);
  // A repeated coordinate can end a pause, but low-resolution hosts also
  // repeat pixels during slow motion. Only date a clear jump from it.
  if(d.lastMoveAt>previous){
    const shortest=[x,y,prevX,prevY].every(Number.isInteger)?
      minPixels(Math.abs(x-prevX),Math.abs(y-prevY)):step;
    const gap=now-d.lastMoveAt;
    if(shortest/d.scale>edgeTravel(Number.isInteger(gap)?gap+1:gap))previous=d.lastMoveAt;
  }
  const elapsed=now-previous;
  const speed=d.stroke?edgeSpeed:brushSpeed;
  if(step/d.scale<=speed*elapsed/1000){
    d.pendingFrom=continuesPull(d,x,y,now,prevX,prevY,elapsed)?d.fastFrom:null;
    d.fastFrom=null;
    return true;
  }
  if(d.pendingFrom && step/d.scale>brushSpeed*elapsed/1000 &&
     sameDirection(d.pendingFrom,prevX,prevY,x,y))d.fastFrom=d.pendingFrom;
  d.pendingFrom=null;
  const [x0,y0,t0]=d.fastFrom??=[prevX,prevY,previous];
  // Check the full burst and the last step. A quick reversal can have
  // little net travel, and repeated rounding cannot mask a sustained tug.
  return Math.hypot(x-x0,y-y0)/d.scale<=edgeSlop ||
    (roundedBrush(d,x,y,x0,y0,now-t0) && roundedBrush(d,x,y,prevX,prevY,elapsed));
}

// Compare motion in metres at the displayed scale. The original press is
// deliberately unpinned until the pointer leaves the hair or pulls quickly.
function brush(d, x, y, now, view, prevX=x, prevY=y) {
  let point=view.project('head');
  let hit;
  const slow=!d.strokeGraceMs && slowBrush(d,x,y,now,prevX,prevY);
  if(valid2(point)){
    // Hosts may reuse one projection buffer for several joints.
    d.headCenter=[...point];
    d.missingSince=null;
  }else if(d.strokeGraceMs){
    d.missingSince??=now;
    if(now-d.missingSince<=d.strokeGraceMs)point=d.headCenter;
  }else if(d.zone && slow && valid2(d.headCenter)){
    // A visible surface can outlive its joint marker. Only a fresh hit
    // on the same site can reuse the last centre. The initial speed
    // check in strokeRange still applies on the first move past slop.
    hit=view.pick?.({x,y},!d.touchOnly);
    if(hit?.part==='head' && hit.zone===d.zone)point=d.headCenter;
  }
  if (!valid2(point)) return false;
  const [cx, cy] = point;
  const u = (x-cx)/d.scale, v = (y-cy)/d.scale;
  const distance = Math.hypot(x-d.x0,y-d.y0)/d.scale;
  let radius=headRadius(u,v);
  // Visible hair can start outside the fallback ellipse. Below the crown,
  // allow a slow return only as far as the same edge, never across the head.
  if(radius>1 && d.zone==='hair' && v>=-.32 && Math.abs(u)<=.165){
    // Native grace already handles this edge and caps the first sample.
    if(v<=-.09 || (slow && v<=.035 && withinHairEdge(d,x,y,cx,cy,radius))){
      // A held pointer needs a current ray hit. A cached hover can still
      // report hair after the camera or the visible surface has moved.
      hit??=view.pick?.({x,y},!d.touchOnly);
      if(hit?.part==='head' && hit.zone==='hair')radius=1;
    }
  }
  if(!strokeRange(d,now,distance,radius,brushSpeed))return false;
  d.stroke = {time: now, side: clamp(u/.11,-1,1),depth:clamp((v+.045)/.12,-1,1)};
  return true;
}

// A touch-only sweep follows visible surfaces. Never move a grip, pin or
// captured cheek patch. Ignore a fleeting occluder and motion under a still mouse.
function sweep(d,event,frame,view) {
  const {x,y,now}=event;
  if(!d.touchOnly || !view.pick || !d.zone || d.site)return false;
  const travel=Math.hypot(x-d.x0,y-d.y0);
  if(!d.moved && travel<=d.slop)return false;
  const hit=view.pick(event,false);
  const valid=parts.includes(hit?.part) && valid3(frame.pose[hit.part]) &&
    (canPet(hit) || hit.zone==='cheek' || Object.hasOwn(strokeProfiles,hit.zone));
  const head=valid && canPet(d) && canPet(hit);
  // A turned head can project both cheeks to the same side of its joint.
  // Follow the picked landmark with the same dwell filter as a zone change.
  const cheekSide=hit?.zone==='cheek'?Math.sign(hit.side)||0:0;
  const same=valid && (head || (d.part===hit.part && d.zone===hit.zone &&
    (!cheekSide || cheekSide===Math.sign(d.side))));
  const moved=x!==d.x || y!==d.y;
  if(d.outside && !valid){d.next=null;d.x=x;d.y=y;return true;}
  if(!same || d.outside){
    if(!d.next && !moved)return true;
    const key=valid?hit.part+'/'+hit.zone+'/'+cheekSide:'';
    if(d.next?.key!==key)d.next={key,now,x:d.x,y:d.y};
    d.moved=true;
    // Do not feed a pending site's movement into the previous site's spring.
    if(now-d.next.now<48 || Math.hypot(x-d.next.x,y-d.next.y)<Math.max(1.5,d.scale*.008))return true;
    d.x=x;d.y=y;
    d.next=null;
    d.outside=!valid;
    d.caressTime=d.stroke=null;
    if(!valid)return true;
    const center=view.project(hit.part);
    Object.assign(d,{part:hit.part,zone:hit.zone,anchor:hit.anchor,origin:[...frame.pose[hit.part]],
      since:now,x0:x,y0:y,scale:view.scale,profile:strokeProfiles[hit.zone]??null,
      side:cheekSide || (valid2(center)?clamp((x-center[0])/(view.scale*.10),-1,1):0)});
  }else{
    d.next=null;
    if(!moved)return true;
    if(head && hit.zone)d.zone=hit.zone;
    d.moved=true;
    d.x=x;d.y=y;
  }
  // A verified hit stays a stroke even across the initial reach ellipse.
  if(canPet(d))brush(d,x,y,now,view);
  else d.caressTime=now;
  return true;
}

// Distances are in desktop pixels. Hover has a small hysteresis band so that
// breathing or a swaying wrist cannot rapidly switch the point of attention.
function nearest(cursor, frame, view, hover, press = false, displayPos = null) {
  if (!cursor || unavailable(frame) || frame.grip) return null;
  if(frame.pose.ragdoll&&!frame.anchors?.length){
    // A carried body is dynamic, but a deliberate near grip may take the
    // load. Keep the fall, screen-distance fallback and hover guards intact.
    if(!frame.support||!press||cursor.touchOnly)return null;
    const hit=view.pick?.(cursor,true);
    if(!hit?.near||!parts.includes(hit.part)||!valid3(frame.pose[hit.part]))return null;
    const direct=hit.directGrip===true&&directGripSite(hit.part,hit.zone);
    return direct||onHand(hit.part,hit.zone)?hit:null;
  }
  // Only a physical press can edit a pin. In touch mode its projected
  // handle must not mask the visible skin, including during preview.
  if (cursor.touchOnly!==true && frame.anchors?.length && view.projectPoint && !view.spatialPins) {
    let bestAnchor = null, bestDist = Infinity;
    const hitRadius = Math.max(15, view.scale * .055);
    for (const a of frame.anchors) {
      if (!parts.includes(a.part) || !valid3(a.target) || !valid3(frame.pose[a.part])) continue;
      const p = view.projectPoint(displayPos ? displayPos(a, frame) : a.target);
      if (!valid2(p)) continue;
      const d = Math.hypot(cursor.x - p[0], cursor.y - p[1]);
      if (d <= hitRadius && d < bestDist) {
        bestAnchor = a;
        bestDist = d;
      }
    }
    if (bestAnchor) return {part: bestAnchor.part, pinnedAnchor: bestAnchor};
  }
  // A visible forearm may cross the torso. Resolve the surface first, then
  // use proximity for antialiased edges and hosts without a mesh picker.
  const picked = view.pick?.(cursor, press);
  const part=picked?.part ?? picked;
  if (parts.includes(part) && valid3(frame.pose[part])) return picked?.part ? picked : {part};
  let best = null, score = Infinity;
  for (const part of parts) {
    if (!valid3(frame.pose[part])) continue;
    const p = view.project(part);
    if (!valid2(p)) continue;
    const radius = part === 'head' ? .20 : part === 'hips' ? .17 : .125;
    const margin = part === hover ? clamp(view.scale * .024, 2, 6) : 0;
    const d = Math.hypot(cursor.x - p[0], cursor.y - p[1]) - margin;
    if (d < score && d <= Math.max(9, view.scale * radius)) {
      best = part;
      score = d;
    }
  }
  return best ? {part:best} : null;
}

export class Interaction {
  constructor({projectedHeadTouch=false}={}) {
    this.projectedHeadTouch=projectedHeadTouch;
    this.commands = [];
    this.contacts = [];
    this.anchorOffsets = new Map();
    this.hover = this.cursor = this.press = this.motion = null;
    this.tap = this.surface = this.tapAnchor = this.lastPinClick = null;
  }
  anchorDisplayPos(anchor, frame) {
    // The captured surface stays in world space even if the primary
    // socket changes when a second constraint enters or leaves.
    const offset=this.anchorOffsets.get(anchor.part)?.offset ?? frame?.pose?.rigid?.offset;
    return anchor.target.map((v,i)=>v+(offset?.[i]??0));
  }
  get active() { return this.press !== null; }
  get pinReady() { return !!this.press?.pinned; }
  drain() {
    const commands = this.commands;
    this.commands = [];
    return commands;
  }
  // Local presentation input. No mesh references cross the SDK boundary.
  drainContacts() {
    const contacts=this.contacts;
    this.contacts=[];
    return contacts;
  }
  contact(type,now) {
    const d=this.press;
    if(d?.zone!=='cheek' || !d.site)return;
    const delta=dragDelta(d).map(x=>clamp(x,-100,100));
    // Keep a pull that goes out and back between two rendered frames.
    d.moved ||= Math.hypot(...delta)>=.012;
    if(Number.isFinite(now))d.contactTime=now;
    this.contacts.push({type,now:d.contactTime,zone:d.zone,side:d.side,site:[...d.site],
      anchor:d.anchor,patch:d.patch,previewed:d.previewed,delta});
  }
  queue(op, ...args) {
    // A busy mouse can submit many moves between two solver updates.
    // Never coalesce across a change in ownership or a lock transition.
    if ((op === 'move' || op === 'notice' || op === 'pin') && this.commands.at(-1)?.[0] === op) {
      if (op !== 'pin' || this.commands.at(-1)[1] === args[0]) this.commands.pop();
    }
    this.commands.push([op, ...args]);
  }
  grab(d,frame,view) {
    const arm = frame.state==='idle' && d.part.endsWith('Hand') && view.handoff?.(d.part);
    const side=d.part.slice(0,-4), pose=frame.pose;
    if (validArmSample(arm) && valid3(pose[side+'Shoulder']) && valid3(pose[side+'Elbow'])) {
      // A move can arrive in the same batch as down. Use the same two
      // directions as the solver until its first accepted target arrives.
      const shoulder=pose[side+'Shoulder'], elbow=pose[side+'Elbow'];
      const segment=(a,b,from,to)=>{
        const dir=b.map((x,i)=>x-a[i]);
        const scale=Math.hypot(...to.map((x,i)=>x-from[i]))/Math.hypot(...dir);
        return dir.map(x=>x*scale);
      };
      const upper=segment(arm.shoulder,arm.elbow,shoulder,elbow);
      const fore=segment(arm.elbow,arm.hand,elbow,pose[d.part]);
      d.origin=shoulder.map((x,i)=>x+upper[i]+fore[i]);
      d.pinTarget=[...d.origin];
      this.queue('grab',d.part,arm);
    } else this.queue('grab',d.part);
    if(d.part.endsWith('Hand')){
      const visible=view.point?.(d.part);
      const other=frame.anchors?.length===1 && frame.anchors[0];
      if(valid3(visible) && other && other.part!==d.part && other.part.endsWith('Hand') &&
          !other.rope && valid3(pose.rigid?.offset)){
        // A second grip uses the same world-to-solver translation as
        // the first. Sample once so arm motion cannot feed back as input.
        const origin=visible.map((v,i)=>v-pose.rigid.offset[i]);
        const distance=Math.hypot(...origin.map((v,i)=>v-d.origin[i]));
        if(valid3(origin) && distance<2 && Math.hypot(...pose.rigid.offset)<2){
          this.queue('lift',d.part,[...pose.rigid.offset]);
          d.origin=origin;
          d.pinTarget=[...origin];
          if(distance>1e-6)this.queue('move',[...origin]);
        }
      } else if(valid3(visible) && !frame.anchors?.length) {
        // Shift can pin a wrist before the dwell timer ever starts a lift.
        const offset=visible.map((v,i)=>v-d.origin[i]);
        const size=Math.hypot(...offset);
        if(size>1e-6 && size<2)d.socket=offset;
      }
    }
    d.grabbed=true;
  }
  // Positive amounts move away from the camera (against its local +Z).
  // Rebase the drag origin as well, so the next planar move keeps depth.
  depth(amount, forward, frame, view) {
    const d=this.press;
    if (!d || d.touchOnly || d.zone==='cheek' || !Number.isFinite(amount) || !amount ||
        !valid3(forward) || unavailable(frame)) return false;
    const shift=p=>p.map((x,j)=>x-amount*forward[j]);
    // Adopting the displayed arm can replace the original joint target.
    // Stage that first grab until its depth displacement has been validated.
    const start=this.commands.length;
    const next=d.grabbed || d.pinned ? d : {...d};
    if (next!==d) this.grab(next,frame,view);
    const target=shift(next.pinTarget);
    if (!valid3(target)) {this.commands.length=start;return false;}
    if (next!==d) Object.assign(d,next);
    if (d.stroke || d.caressTime!=null) {
      d.x0=d.x;d.y0=d.y;
      d.origin=d.pinTarget;
      d.stroke=d.caressTime=null;
    }
    d.moved=d.pulling=true;
    d.origin=shift(d.origin);
    d.pinTarget=target;
    d.stillPos=null;
    d.pinHolding=false;
    if (d.pinned) this.queue('pin',d.part,target);
    else this.queue('move',target);
    return true;
  }
  notice(part) {
    if (this.hover === part) return;
    this.hover = part;
    this.queue('notice', part);
  }
  indicator(now, frame = null) {
    const d = this.press;
    if (!d) {
      return this.hover ? {
        part: this.hover,
        anchor: this.surface?.anchor,
        target: this.surface?.pinnedAnchor ? this.anchorDisplayPos(this.surface.pinnedAnchor, frame) : undefined,
        progress: 0,
        stage2Progress: 0,
        locked: false,
        stage: 0,
        pinned: false
      } : null;
    }
    if (d.pinned) {
      return {
        part: d.part,
        anchor: d.anchor,
        target: this.anchorDisplayPos({part: d.part, target: d.pinTarget}, frame),
        progress: 1,
        stage2Progress: 1,
        locked: true,
        stage: 2,
        pinned: true
      };
    }
    if (d.locked) {
      const stage2Progress = d.pinHolding ? clamp((now - d.stillSince) / pinHoldMs, 0, 1) : 0;
      return {
        part: d.part,
        anchor: d.anchor,
        progress: 1,
        stage2Progress,
        locked: true,
        stage: d.pinHolding ? 2 : 1,
        pinned: false
      };
    }
    const progress = d.touchOnly || d.moved || !canLift(d.part) ? 0 : clamp((now - d.since) / holdMs, 0, 1);
    return {
      part: d.part,
      anchor: d.anchor,
      progress,
      stage2Progress: 0,
      locked: false,
      stage: 1,
      pinned: false
    };
  }
  update(now, frame, view, allowPin = true) {
    const click=this.lastPinClick;
    if(click && (now<click.now || now-click.now>dblClickMs ||
        !frame?.anchors?.some(a=>a.part===click.part)))this.lastPinClick=null;
    if (this.anchorOffsets.size) {
      const activeParts = new Set((frame?.anchors ?? []).map(a => a.part));
      for (const [part,entry] of this.anchorOffsets) {
        // An up event may enqueue a pin before the host's next scene step.
        if (activeParts.has(part)) entry.pending=null;
        else if (entry.pending!==frame?.pose && this.press?.part!==part) this.anchorOffsets.delete(part);
      }
    }
    const d = this.press;
    if (!d) {
      const attentive = this.motion && now-this.motion.now<2650;
      const hit=attentive ? nearest(this.cursor,frame,view,this.hover,false,(a,f)=>this.anchorDisplayPos(a,f)) : null;
      if(!sameSite(this.surface,hit))this.overSince=now;
      this.surface=hit;
      this.notice(this.surface?.part??null);
      return;
    }
    // The solver can drop a grip on a fall. Do not reattach until a new press.
    const anchoredRise=d.locked && frame?.state==='rise' && frame.grip?.part===d.part;
    if ((unavailable(frame) && !anchoredRise) || (frame.grip && frame.grip.part !== d.part) ||
        (d.zone==='cheek' && !d.pinned && (frame.grip ||
          ((frame.pose.ragdoll || frame.pose.rigid) && !(d.touchOnly && frame.anchors?.length)))) ||
        (d.accepted && !frame.grip && !d.pinned)) {
      this.contact('cancel',now);
      this.press = null;
      return;
    }
    // Some hosts own the hold timer and the drag plane. A touch-only
    // press cannot acquire a physical constraint, even after a long pause.
    if (d.touchOnly || view?.nativeDwell) return;
    if (allowPin && d.locked && !d.pinned && canLift(d.part)) {
      if (leftStop(d,d.x,d.y)) {
        d.stillPos = [d.x, d.y];
        d.stillSince = now;
        d.pinHolding = false;
      } else {
        const stillFor = now - d.stillSince;
        if (stillFor >= 80) d.pinHolding = true;
        if (stillFor >= pinHoldMs) {
          const target = !d.moved && valid3(frame.grip?.target) ? [...frame.grip.target] :
            valid3(d.pinTarget) ? [...d.pinTarget] : [...frame.pose[d.part]];
          if (valid3(target)) {
            const vis = d.anchor?.() ?? view.point?.(d.part);
            if (valid3(vis)) {
              this.anchorOffsets.set(d.part,{offset:vis.map((v,i)=>v-target[i]),pending:frame.pose});
            }
            d.displayTarget = valid3(vis) ? [...vis] : [...target];
            d.pinned = true;
            d.pinHolding = false;
            d.pinTarget = target;
            d.origin = [...target];
            d.x0 = d.x;
            d.y0 = d.y;
            d.moved = false;
            this.queue('pin', d.part, target);
          }
        }
      }
    }
    if (frame.grip?.part === d.part) {
      if(!d.accepted && frame.grip.handoff && !d.moved)d.origin=[...frame.grip.target];
      d.accepted = true;
    }
    // The tap window ended while the gesture still owned the raised hand.
    // Take that displayed arm now, before it starts falling away from the
    // pointer. The usual hold threshold still controls rigid lifting.
    if (!d.grabbed && !d.moved && d.zone==='fingers' && view.pendingHand===d.part &&
        !view.wary && frame.state==='idle' && now-d.since>=tapMs) {
      this.grab(d,frame,view);
      return;
    }
    if (d.locked || !canLift(d.part) || d.moved || now - d.since < holdMs) return;
    if (frame.anchors?.length) {
      d.locked = true;
      d.stillPos = [d.x, d.y];
      d.stillSince = now;
      d.pinHolding = false;
      if (!d.grabbed) this.grab(d, frame, view);
      d.pinTarget = [...(frame.grip?.target ?? frame.pose[d.part])];
      return;
    }
    const joint = frame.pose[d.part], visible = view.point?.(d.part) ?? joint;
    if (!valid3(visible) || !valid3(joint)) return;
    // Capture the VRM-to-physics offset once. A moving window or a changing
    // pose must not be fed back into the target on later pointer events.
    const offset = visible.map((v, i) => v - joint[i]);
    if (Math.hypot(...offset) >= 2) return;
    d.origin = [...joint];
    d.x0 = d.x;
    d.y0 = d.y;
    d.locked = true;
    d.stillPos = [d.x, d.y];
    d.stillSince = now;
    d.pinHolding = false;
    d.pinTarget = [...joint];
    if(!d.grabbed)this.queue('grab',d.part);
    d.grabbed=true;
    this.queue('lift', d.part, offset);
  }
  handle(event, frame, view) {
    const {type, x, y, now} = event;
    if (type === 'cancel' || type === 'suspend' || type === 'leave') {
      this.cursor = null;
      this.surface = null;
      this.notice(null);
      // The native host keeps mouse capture outside the transparent bounds.
      if (type !== 'leave') {
        this.contact('cancel',now);
        if (this.press?.grabbed) this.queue('release', false);
        this.press = null;
        this.motion = null;
        this.lastPinClick=this.tap=this.tapAnchor=null;
        this.tapSide=undefined;
      }
      return;
    }
    if (!Number.isFinite(now)) return;
    const inside = Number.isFinite(x) && Number.isFinite(y);
    if (type === 'down') {
      if (this.press || !inside || !(view?.scale > 0) || !Number.isFinite(view.scale) ||
          !valid3(view.right) || !valid3(view.up)) return;
      const hit = nearest(event, frame, view, null, true, (a, f) => this.anchorDisplayPos(a, f));
      if (!hit) {this.lastPinClick=null;return;}
      const {part,zone,anchor}=hit;
      const touchOnly=event.touchOnly===true;
      const pinnedAnchor = !touchOnly && (hit.pinnedAnchor ?? frame.anchors?.find(a => a.part === part && valid3(a.target)));
      if (!pinnedAnchor || this.lastPinClick?.part!==part) this.lastPinClick=null;
      const center=view.project(part);
      // Retain warning time before the SDK clears its gaze target.
      this.previewed=sameSite(hit,this.surface) && now-this.overSince>=180;
      this.tap=this.surface=this.tapAnchor=null;
      this.tapSide=undefined;
      this.cursor = this.hover = null; // SDK contact clears the previous notice.
      this.motion = {x,y,now};
      // An offered hand must stay pinned from the moment we accept it.
      // Other surfaces begin without a one-frame physical constraint.
      // A physical grip at a measured contact is already intentional.
      // Other hosts still distinguish strokes from pulls by their motion.
      const direct=hit.near===true && hit.directGrip===true && directGripSite(part,zone);
      const grabbed=!touchOnly && !pinnedAnchor && (direct ||
        onHand(part,zone) && (frame.state==='offer' || (!view.wary && zone!=='fingers')));
      const profile=!direct && frame.state!=='offer' && Object.hasOwn(strokeProfiles,zone)?strokeProfiles[zone]:null;
      this.press = {part, zone, anchor, grabbed, touchOnly, pinned:!!pinnedAnchor, wasPinned:!!pinnedAnchor, locked:!!pinnedAnchor,
        strokeGraceMs:touchOnly?0:view.strokeGraceMs??0,
        headCenter:part==='head' && valid2(center)?[...center]:null,
        pinHolding:false, dragDist:0, pinTarget:pinnedAnchor?[...pinnedAnchor.target]:[...frame.pose[part]],
        stillPos:null, stillSince:now, since: now, moved: false, accepted: false,
        stroke: null, side: valid2(center)?clamp((x-center[0])/(view.scale*.10),-1,1):0,
        origin: pinnedAnchor ? [...pinnedAnchor.target] : [...frame.pose[part]], x0: x, y0: y, x, y, scale: view.scale,
        right: [...view.right], up: [...view.up], profile,
        slop:touchOnly?clamp(view.scale*.009,1.5,4):
          pinnedAnchor?3:profile?clamp(view.scale*Math.min(.024,.38*profile[0],.38*profile[1]),1.5,8):
          clamp(view.scale*.03,3,8)};
      if(!touchOnly && zone==='hair' && valid2(center))
        this.press.hairOffset=[x-center[0],y-center[1]];
      if(zone==='cheek' && !pinnedAnchor){
        const d=this.press;
        d.side=Math.sign(hit.side)||Math.sign(d.side)||1;
        d.site=[...(hit.site??anchor?.()??d.origin)];
        d.patch=hit.patch;
        d.previewed=this.previewed;
        this.contact('down',now);
      }
      if(pinnedAnchor) return;
      if(grabbed){
        this.press.cuff=hit.cuff;
        this.grab(this.press,frame,view);
      }
      // The spatial picker marks actual hand overlap as near. A screen
      // hit or distant ray must not commit a turn toward the camera.
      else if (part==='head' && this.projectedHeadTouch && hit.near!==true)
        this.queue('touch',part,{projected:true});
      else this.queue('touch',part);
      return;
    }
    if (type !== 'move' && type !== 'up') return;
    if (!this.press) {
      if (inside && type === 'move') {
        // A moving layered window can generate a leave and another move
        // under a parked mouse. Only visitor movement renews attention.
        if (!this.motion || Math.hypot(x-this.motion.x,y-this.motion.y) > Math.max(3,view.scale*.022))
          this.motion = {x,y,now};
        this.cursor = event.touchOnly===true ? {x,y,touchOnly:true} : {x,y};
        this.update(now, frame, view);
      }
      return;
    }
    // Include the current sample in both dwell decisions. A motion first
    // seen on the deadline must not leave a pin at the old coordinates.
    const held=this.press;
    const short=inside && shortStroke(held,x,y,now);
    if(short)held.moved=true;
    const moving=inside && held.locked && !held.pinned && leftStop(held,x,y);
    this.update(now, frame, view, !moving);
    const d = this.press;
    if (!d) return;
    if(d.stroke && type==='move' && d.x===x && d.y===y)d.lastMoveAt=now;
    if (d.site && !d.pinned) {
      // Pull skin locally. The solver still receives the initial touch for
      // its attention reflex, but the cursor never acquires the head joint.
      if(inside){d.x=x;d.y=y;}
      this.contact(type,now);
    } else if (inside && !sweep(d,event,frame,view) && (d.x !== x || d.y !== y)) {
      const prevX = d.x, prevY = d.y;
      d.x = x;
      d.y = y;
      d.dragDist = Math.hypot(x - d.x0, y - d.y0);
      const pastSlop = d.dragDist > d.slop || short;
      if(!pastSlop && !d.stroke && canPet(d))d.lastMoveAt=now;
      // The stillness clock starts at this input sample, even when a
      // slow renderer does not redraw before the next release.
      if (d.locked && !d.pinned && leftStop(d,x,y)) {
        d.stillPos=[x,y];
        d.stillSince=now;
        d.pinHolding=false;
      }
      if (d.pinned && (d.moved || pastSlop)) {
        d.moved = true;
        const delta = dragDelta(d);
        const target = d.origin.map((v, i) => v + delta[i]);
        if (valid3(target)) {
          d.pinTarget = target;
          this.queue('pin', d.part, target);
        }
      } else if (!d.pinned && (pastSlop || d.caressTime!=null) && gentle(d,x,y,now)) {
        d.moved=true;
      } else if (!d.pinned && canPet(d) && !d.grabbed && (pastSlop || d.stroke) &&
                 brush(d,x,y,now,view,prevX,prevY)) {
        d.moved = true;
      } else if (d.touchOnly && pastSlop) {
        d.moved=true;
        d.caressTime=d.stroke=null;
      } else if (!d.pinned && !d.touchOnly && (d.moved || pastSlop)) {
        d.pulling=true;
        if (d.stroke || d.caressTime!=null) {
          // Consume only the new segment. An already held palm keeps the
          // solver's wrist target, even when the visible cuff is offset.
          d.x0 = prevX;
          d.y0 = prevY;
          d.origin = [...(frame.grip?.part===d.part && frame.grip.target ||
            (d.grabbed?d.origin:frame.pose[d.part]))];
          d.stroke = null;
          d.caressTime=null;
        }
        if (!d.grabbed) {
          this.grab(d,frame,view);
          if (frame.anchors?.length) {
            d.locked = true;
            d.stillPos = [d.x, d.y];
            d.stillSince = now;
            d.pinHolding = false;
          }
        }
        d.moved = true;
        const delta=dragDelta(d);
        const target = d.origin.map((v, i) => v + delta[i]);
        if (valid3(target)) {
          d.pinTarget = target;
          this.queue('move', target);
        }
      }
    }
    if (type === 'up') {
      if (event.shiftKey && d.grabbed && !d.pinned) {
        if(!d.locked && !frame.anchors?.length && d.socket){
          this.queue('lift',d.part,d.socket);
          this.anchorOffsets.set(d.part,{offset:d.socket,pending:frame.pose});
        }
        d.pinned=true;
        // A surface drag can still be several centimetres ahead of the
        // limb. Applying that error as a sudden lift can launch the actor.
        // Wrists keep their own calibrated targets, including during lifts.
        const reached=view?.spatialPins && directGripSite(d.part,d.zone) &&
          frame.grip?.part===d.part && valid3(frame.pose[d.part]);
        this.queue('pin',d.part,[...(reached ? frame.pose[d.part] : d.pinTarget)]);
      }
      if (d.pinned) {
        if (!d.moved && d.wasPinned) {
          if (this.lastPinClick?.part === d.part) {
            this.anchorOffsets.delete(d.part);
            this.queue('unpin', d.part);
            this.lastPinClick = null;
          } else {
            this.lastPinClick = {part: d.part, now};
          }
        } else if (d.moved) {
          this.lastPinClick = null;
        }
        this.press = null;
        return;
      }
      // Long holds have already been sampled. Releasing one is never a new tap.
      const tap = !d.moved && !d.locked && now - d.since < tapMs;
      if (tap) {
        this.tap = {part: d.part, since: now};
        if(d.zone)this.tap.zone=d.zone;
        this.tapAnchor=d.anchor;
        this.tapSide = d.side;
      }
      if (d.grabbed) this.queue('release', tap && onHand(d.part,d.zone) && d.zone!=='fingers');
      this.press = null;
    }
  }
}
