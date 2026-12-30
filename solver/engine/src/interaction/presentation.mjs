// The protocol caps each event list at 128 items. Keep boundaries, the
// largest excursion of a pull, and the newest moves in chronological order.
export function boundedEvents(events) {
  if (events.length<=128) return events;
  const fixed=[], moves=[];
  let peak=-1, distance=-1, cancel=-1, suspend=-1;
  for (const [index,e] of events.entries()) {
    if (e.type==='cancel') cancel=index;
    if (e.type==='suspend') suspend=index;
    if (e.type!=='move') {fixed.push(index);continue;}
    moves.push(index);
    if (e.delta) {
      const d=Math.hypot(...e.delta);
      if (d>distance) {peak=index;distance=d;}
    }
  }
  if (fixed.length>=128) {
    // Repeated leave/up events must never crowd out a focus reset.
    const resets=[cancel,suspend].filter(i=>i>=0);
    const tail=fixed.filter(i=>i!==cancel && i!==suspend).slice(resets.length-128);
    return resets.concat(tail).sort((a,b)=>a-b).map(i=>events[i]);
  }
  const keep=moves.slice(fixed.length-128);
  if (peak>=0 && peak<keep[0]) keep[0]=peak;
  const indices=fixed.concat(keep).sort((a,b)=>a-b);
  return indices.map(index=>events[index]);
}

const point=p=>p?.length===2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);

// Ship only contact data. A mesh patch may contain a cyclic scene graph,
// and a hit's anchor is a callback into the renderer.
export function presentationInput(sample,contact,canRetireArms=false){
  const {dt,now,frame,scene,interaction:i,commands=[],action,view}=sample;
  const events=boundedEvents(sample.events??[]);
  if (contact?.events) contact={...contact,events:boundedEvents(contact.events).map(
    ({type,zone,side,delta,previewed})=>({type,zone,side,delta,previewed}))};
  const {hover,tap,tapSide,cursor,previewed,motion,surface}=i;
  const points={};
  const p=hover && view.project(hover);
  if(point(p))points[hover]=[...p];
  const eyes=hover==='head' && (typeof view.eyeCenter==='function'?view.eyeCenter():view.eyeCenter);
  let press=null;
  if(i.press && !i.press.outside){
    const {part,zone,side,since,x,y,x0,y0,moved,locked,grabbed,stroke,scale,right,up,origin}=i.press;
    press={part,zone,side,since,x,y,x0,y0,moved,locked,grabbed,stroke,scale,right,up,origin};
    if(i.press.caressTime!=null)press.caressTime=i.press.caressTime;
  }
  // These two sites use the slower stroke recognizer. The v1 timing hint
  // must not be sent as a blanket opt-in on other contacts.
  const delayedGuard=press?.zone==='waist' || press?.zone==='hipBack';
  // Two independent hand samples are display input, never drag commands.
  // Do not retain XRInputSource keys, mutable joint buffers or mesh objects.
  const touches=view.touches?.length?view.touches.map(
    ({hand,source,part,zone,side,since,point,normal,depth,velocity})=>
      ({hand,source,part,zone,...(zone==='cheek'&&side!==undefined?{side}:{}),
        since,point:[...point],normal:[...normal],depth,velocity:[...velocity]})):null;
  const {attention,offer,turning,lift}=scene;
  return {v:1,op:'step',dt,now,frame,scene:{attention,offer,turning,lift},events,commands,action,contact,
    interaction:{hover,tap,tapSide,cursor,previewed,motion,press,fear:!!sample.fear,
      ...(touches?{touches}:{}),
      ...(delayedGuard?{touchStyle:'warm'}:{}),
      surface:surface && {zone:surface.zone},
      retireArms:canRetireArms && events.some(e=>e.type==='down')},
    view:{points,...(point(eyes)?{eyeCenter:[...eyes]}:{}),bearing:view.bearing,scale:view.scale,right:view.right,up:view.up}};
}
