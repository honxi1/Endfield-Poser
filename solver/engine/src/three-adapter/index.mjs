import {bindFace} from './face.mjs';
import {CheekArm} from './cheek-arm.mjs';
import {CheekSkin} from './cheek-skin.mjs';
import {BodyContinuity} from './body-continuity.mjs';
import {MotionMixer} from './motion-mixer.mjs';
import {applyFingers} from './idle-motion.mjs';
import {Flush} from './flush.mjs';

export {bindFace,CheekArm,CheekSkin,BodyContinuity,MotionMixer,applyFingers,Flush};
export {createPicker,faceAxes} from './picking.mjs';

// Restore the previous offsets before updating the base skeleton. Sample
// the last displayed hands first so re-grabs have a continuous starting pose.
export async function createPresentation(avatar) {
  const face=await bindFace(avatar),skin=new CheekSkin(avatar);
  const arm=new CheekArm(avatar),flush=new Flush(avatar);
  const continuity=new BodyContinuity(avatar), mixer=new MotionMixer();
  function restore(layer) {
    if(layer) continuity.preview(layer.sample,layer.acted);
    skin.restore();
    continuity.restore();
    arm.restore();
    face.restore();
    mixer.restore();
  }
  return {
    continuity,restore,
    apply({acted,sample,cheek,arm:target}) {
      const mixed=mixer.apply(avatar,acted.accent,sample,acted.pose);
      applyFingers(avatar,acted.fingers??{},mixed);
      arm.apply(target);
      continuity.apply(sample,acted);
      face(acted.weights);
      const mood=acted.status.mood, ex=sample.frame.exertion;
      flush.update(cheek,acted.portrait?.fx,Math.max(acted.status.pet,acted.weights.BRW_Joy??0,
        mood?mood.shy*.55+mood.relax*.22+mood.fatigue*.40:0,
        ex?ex.fatigue*.55+ex.struggle*.35:0),sample.dt);
      skin.apply(cheek);
      avatar.finishEyes?.();
    },
    clear(){restore();continuity.reset();flush.reset();}
  };
}
