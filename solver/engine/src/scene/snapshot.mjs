// Only the selected data below crosses the JS boundary. Copy plain objects
// and vectors per sample, even if a stationary target spans several substeps.
// QuickJS has no structuredClone. A JSON round trip would also lose undefined.
function detach(value) {
  if (value===null || typeof value!=='object') return value;
  if (Array.isArray(value)) return value.map(detach);
  const copy={};
  for (const key of Object.keys(value)) copy[key]=detach(value[key]);
  return copy;
}

export function frameOf(b, anchors, exertion, support=b.palmSupport) {
  // Snapshot mutable contacts on each 120 Hz substep; never serialize live
  // solver instances, constraints, camera history or the current input.
  const {pose,time,position,velocity,steps,state,tension,grip,recovery,stride}=b;
  const foot=({yaw,pitch})=>({yaw,pitch});
  return detach({pose,time,position,velocity,steps,state,tension,
    grip:grip ? {part:grip.part,target:grip.target,rigid:!!grip.rigid,
      ...(grip.handoff ? {handoff:true} : {}),
      wrist:grip.part.endsWith('Hand'),offered:!!grip.offered,guidance:{mode:grip.guidance?.mode ?? 'none'}} : null,
    ...(anchors?.length ? {anchors} : {}),
    ...(support?{support:support.snapshot()}:{}),
    ...(exertion ? {exertion} : {}),
    recovery:recovery ? {back:recovery.back,seated:recovery.seated,lateral:recovery.lateral,
      first:recovery.first,plan:recovery.plan && {kind:recovery.plan.kind,palms:recovery.plan.palms}} : null,
    stride:{feet:{left:foot(stride.feet.left),right:foot(stride.feet.right)}}});
}
