import {Vector3} from 'three';
import {approach,ease} from '../model/math.mjs';

// Tunable limits for this rig, in m/s, m/s and m/s² respectively.
const downLimit=3, slideLimit=1.8, accelerationLimit=23;

// Catch a descent on an available leg. A hand on the floor, a pinned ankle
// or a head contact must never count as a supporting foot.
export class LiftSupport {
  constructor(d) {
    this.legs=d.limbs.filter(l=>l.leg);
    this.velocity=new Vector3();
    this.acceleration=new Vector3();
    this.reach=this.shock=this.gather=0;
    this.missed=false;
  }

  prepare(d,held,dt) {
    const {meanV,up,hips,pin}=d;
    const free=this.legs.filter(l=>!held || (pin!==l.mid && pin!==l.end && !d.pinnedNodes?.has(l.mid) && !d.pinnedNodes?.has(l.end)));
    const height=Math.min(...free.map(l=>l.base.p.y-l.end.r-l.a-l.b));
    // Filter before differentiating. Pointer samples and the two constraint
    // substeps do not arrive at the same frequency. Keep a short memory of
    // abrupt braking/reversals, separate from the speed on the way down.
    if (!d.age) this.velocity.copy(meanV);
    const dv=meanV.clone().sub(this.velocity).multiplyScalar(1-Math.exp(-24*dt));
    this.velocity.add(dv);
    this.acceleration.lerp(dv.multiplyScalar(1/dt),1-Math.exp(-16*dt));
    if (held && !d.onFloor)
      this.shock=Math.max(this.shock*Math.exp(-9*dt),this.acceleration.length());
    else this.shock*=Math.exp(-9*dt);

    // Only the remaining unassisted drop adds gravitational energy. The
    // height reached earlier in a controlled lowering is irrelevant.
    // Preserve incoming momentum across a one-frame stop, until the
    // acceleration filter has had time to register the braking impulse.
    const down=Math.max(0,-meanV.y,-this.velocity.y);
    const speed2=down*down+(held ? 0 : 2*9.81*Math.max(0,height));
    const lateral2=Math.max(meanV.x**2+meanV.z**2,this.velocity.x**2+this.velocity.z**2);
    const load=speed2/downLimit**2+lateral2/slideLimit**2+(this.shock/accelerationLimit)**2;
    // Once released, collision damping cannot retroactively save a fall.
    if (!held && load>1) this.missed=true;
    const upright=up.y>.55 && hips.p.y>.56 &&
      free.some(l=>l.end.p.y<hips.p.y-.38*l.reachScale);
    const descending=!held || (pin.v.y<.12 && meanV.y<.3 && d.age>.08);
    // A grip above the hips can carry part of the load while a trailing
    // foot comes forward. A bent elbow can give the same support as a wrist.
    const arm=d.reflex.arm;
    const assisted=held && (arm?.end===pin || arm?.mid===pin) && pin.p.y>hips.p.y+.24 &&
      pin.p.y>1 && up.y>.17 && hips.p.y>.30 && height<.18 && load<1;
    this.gather=approach(this.gather,assisted && descending ?
      1-ease((up.y-.55)/.22)*ease((hips.p.y-.55)/.23) : 0,13,dt);
    const prepare=(upright || assisted) && descending && !this.missed;
    const near=1-ease((height-.035-Math.min(.30,down*.15))/.28);
    this.reach=approach(this.reach,prepare ? near : 0,prepare ? 19 : 24,dt);
    this.ready=prepare && load<=1;
    this.upright=upright;
  }

  catch(d,held) {
    if (!this.ready) return;
    const {pin,meanV,reflex}=d;
    // Project the moving centre of mass over the sole and the area within
    // reach of one corrective step. The grip can take some load while held.
    const predicted=reflex.centre.clone().addScaledVector(meanV,held ? .14 : .23);
    for (const l of this.legs) {
      if (held && (pin===l.mid || pin===l.end || d.pinnedNodes?.has(l.mid) || d.pinnedNodes?.has(l.end))) continue;
      const foot=l.end.p;
      // Close enough to reach is not yet support. The shoe itself must
      // have received a floor reaction during the last physics substep.
      if (!l.end.contact || foot.y>l.end.r+.0005 || l.end.v.y>.12) continue;
      // Compare extension and available corrective step in reference-leg
      // units. Contact tolerances above are physical shoe clearances.
      const span=(l.base.p.y-foot.y)/l.reachScale;
      const centre=predicted.clone().sub(foot).setY(0);
      if (this.upright && span>=.46 && centre.length()<=(held ? .43 : .35)*l.reachScale) return l.side;
      // A high arm grip provides a second support. If the projected
      // centre is between it and a loaded shoe, the other leg can step in.
      if (!held || this.gather<.4 || span<.26 || d.onFloor<.04 || meanV.length()>1.15) continue;
      const bridge=pin.p.clone().sub(foot).setY(0);
      const share=centre.dot(bridge)/Math.max(.001,bridge.lengthSq());
      if (share<0 || share>.85 || centre.addScaledVector(bridge,-share).length()>.25) continue;
      this.assisted=true;
      return l.side;
    }
  }
}
