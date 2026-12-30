import {clamp, ease, mix} from '../model/math.mjs';

// Local metres. The shoulder delta rotates the shoulder line about the spine.
// The wrist offset starts at that displaced shoulder, before idle and overrides.
export function naturalSwing(stride, speed, side, walking) {
  const s = side === 'left' ? 1 : -1;
  const arm = s*stride.swing;
  const offset = [s*.108, -.487+.051*Math.abs(arm), .085+.20*arm];
  const shoulder = [0,0,.033*arm];
  const weight = clamp(walking)*ease(speed/.30);
  if (!weight) return {offset, shoulder};

  // The supporting-side weight shift peaks between opposing foot strikes.
  // Use that quarter-cycle to let the shoulder lead the wrist through a pass.
  const pace = ease(speed/1.3);
  const transfer = s*clamp((stride.shift ?? 0)/.033,-1,1)*pace;
  const twist = (.108+.055*pace)*arm + .029*transfer;
  const turn = [s*.19*(Math.cos(twist)-1), .004*arm-.003*transfer, .19*Math.sin(twist)];

  // Fold the elbow on the forward stroke and let it lengthen behind.
  // A circular sweep keeps the hand low at mid-swing without a vertical kink.
  const reach = .516-.015*arm-.007*arm*arm;
  const out = .082-.034*arm-.012*arm*arm;
  const radius = Math.sqrt(reach*reach-out*out);
  const angle = .106+(.302+.131*pace)*arm+.025*arm*arm-.036*transfer;
  const swing = [s*out, -radius*Math.cos(angle), radius*Math.sin(angle)];
  return {offset:mix(offset,swing,weight), shoulder:mix(shoulder,turn,weight)};
}
