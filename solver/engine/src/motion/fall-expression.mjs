import {clamp, ease} from '../model/math.mjs';

// Sample from recovery age in seconds. All envelopes have zero slope at
// their ends, so seeking, stepping and replaying use the same expression.
function pulse(t, start, peak, release, end) {
  return ease((t-start)/(peak-start)) - ease((t-release)/(end-release));
}

export function fallExpression(age, back, first, intensity = 1, rise = age) {
  const gain = Number.isFinite(intensity) ? clamp(intensity) : 0;
  if (!gain || !Number.isFinite(age) || age <= 0 || rise >= 2.78) {
    return {blink:0, surprise:0, pain:0, aa:0, ih:0, ou:0, oh:0, x:0, y:0};
  }

  // Anticipate contact with the lids, then let the brow soften more slowly.
  // A seated catch loads the hands slightly later than a forward one.
  const t = age - (back ? .03 : 0);
  const surprise = .59*pulse(age,.018,.134,.189,.456);
  const blink = pulse(t,.419,.511,.618,.855) + .13*pulse(rise,1.48,1.595,1.62,1.81);
  const pain = .54*pulse(t,.445,.631,.689,1.153)
             + .14*pulse(t,.585,.834,.913,1.52)
             + .19*pulse(rise,1.35,1.602,1.656,2.21);

  // 唉 → 哟. Open, narrow, then round the lips. A softer breath trails
  // the second syllable, with a smaller exhale as the hands push off.
  const aa = .41*pulse(t,.475,.607,.643,.782);
  const ih = .24*pulse(t,.583,.714,.748,.906);
  const ou = .22*pulse(t,.749,.839,.872,1.061) + .085*pulse(t,.973,1.082,1.125,1.37);
  const oh = .14*pulse(age,.061,.193,.235,.48)
           + .34*pulse(t,.796,.929,.982,1.193)
           + .095*pulse(rise,1.524,1.693,1.741,2.057);

  // +X is the character's left and +Y on the gaze channel is down.
  // Look towards the catch, pick up the first foot, then lift the eyes
  // slightly ahead of the head as the body straightens.
  const side = first < 0 ? -1 : 1;
  const x = side*(.26*pulse(age,.035,.163,.264,.547)
                + .32*pulse(age,.953,1.139,1.291,1.618)
                - .12*pulse(rise,1.466,1.684,1.754,2.028));
  const y = (back ? -.14 : .43)*pulse(age,.08,.234,.371,.614)
          + .22*pulse(t,.68,.89,.95,1.25)
          + .58*pulse(rise,.992,1.174,1.418,1.94)
          - .13*pulse(rise,1.823,2.151,2.228,2.712);

  return {blink:gain*blink, surprise:gain*surprise, pain:gain*pain,
    aa:gain*aa, ih:gain*ih, ou:gain*ou, oh:gain*oh, x:gain*x, y:gain*y};
}
