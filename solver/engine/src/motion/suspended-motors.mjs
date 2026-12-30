import {Vector3} from 'three';
import {approach, clamp, ease} from '../model/math.mjs';
import {sign} from './stride.mjs';

const ramp=(a,b,x)=>ease((x-a)/(b-a));
const down=new Vector3(0,-1,0);
const unitUp=new Vector3(0,1,0);
const arrival=(height,vy)=>(vy+Math.sqrt(vy*vy+19.62*Math.max(0,height)))/9.81;
function local(d,x,y,z) {
  return d.right.clone().multiplyScalar(x).addScaledVector(d.up,y).addScaledVector(d.front,z).normalize();
}

// Clamp a direction in the moving torso frame. Do not change the centre
// of mass to apply an anatomical limit, even if one end is held.
function stop(a,b,axis,lo,hi,strength,cap) {
  const x=b.p.dot(axis)-a.p.dot(axis);
  const f=clamp((x-clamp(x,lo,hi))*strength,-cap,cap)/(a.w+b.w);
  a.p.addScaledVector(axis,f*a.w);
  b.p.addScaledVector(axis,-f*b.w);
  return f;
}

// The lateral axis rotates with the trunk. A pair of equal, opposite
// corrections still has a moment (hip-knee) x impulse. Apply its reaction
// around the torso mass centre before the next rigid fit.
function reactToLimit(d,a,b,axis,f) {
  if (!f) return;
  const {right,up,front,ix,iy,dx,dy}=d;
  const torque=dx.subVectors(b.p,a.p).cross(axis).multiplyScalar(f);
  const omega=dy.copy(right).multiplyScalar(torque.dot(right)/ix)
    .addScaledVector(up,torque.dot(up)/iy)
    .addScaledVector(front,torque.dot(front)/(ix+iy));
  for (const n of d.torso) {
    dx.copy(right).multiplyScalar(n.x).addScaledVector(up,n.y);
    n.p.add(d.axis.crossVectors(omega,dx));
  }
}

// Bound the bend plane, not just the length of the leg. In the pelvis
// frame a flexing knee has (thigh x shin) pointing towards local +X.
// Allow hip rotation, but resist sideways bending before it reverses.
function kneePlane(d,l) {
  const {base:a,mid:b,end:c}=l;
  const u=d.axis.subVectors(b.p,a.p), v=d.temp.subVectors(c.p,b.p);
  const n=l.normal.crossVectors(u,v), size=n.length();
  const deg=d.limits?.physics?.kneePlaneDeg ?? 60;
  const cosine=Math.cos(deg*Math.PI/180);
  const error=cosine*size-n.dot(d.right);
  if (error<=0 || size<1e-9) return;
  // Gradients of dot(n,+X) - cos(limit)*|n|. They sum to zero so
  // the correction cannot translate a free body or move a fixed pin.
  n.multiplyScalar(-cosine/size).add(d.right);
  const ga=l.ga.crossVectors(n,v), gc=l.gc.crossVectors(n,u);
  const gb=l.gb.addVectors(ga,gc).negate();
  const mass=a.w*ga.lengthSq()+b.w*gb.lengthSq()+c.w*gc.lengthSq();
  if (mass<1e-10) return;
  const impulse=Math.min(d.reflex.leg ? .008 : .002,error*.35/mass);
  a.p.addScaledVector(ga,a.w*impulse);
  b.p.addScaledVector(gb,b.w*impulse);
  c.p.addScaledVector(gc,c.w*impulse);
}

// Keep the elbow on its preferred side of the shoulder-to-hand line.
export function jointLimits(d,l) {
  const {base:a,mid:b,end:c,leg,side,proximalScale:r}=l;
  const s=sign(side), k=d.engaged;
  const lateral=d.temp.copy(d.right).multiplyScalar(s);
  // An imposed ankle/knee trajectory loads the hip directly and pulls
  // the shoulders into the floor during inversion. Elsewhere preserve
  // the softer limits used during a feet-first descent.
  const cap=d.reflex.leg ? .00032 : .000065;
  if (leg) {
    const impulse=stop(a,b,lateral,-.105*r,.307*r,.18*k,cap);
    if (d.reflex.arm && d.reflex.arm.end===d.pin && d.pin.w===0 && !d.onFloor &&
        (d.pinnedNodes?.size ?? 1)===1) reactToLimit(d,a,b,lateral,impulse);
    stop(a,b,d.front,-.202*r,l.a,.2*k,cap);
    stop(a,b,d.up,-l.a,.223*r,.24*k,cap);
    return kneePlane(d,l);
  }
  stop(a,b,lateral,-.109*r,l.a,.18*k,cap);
  stop(a,b,d.front,-.187*r,l.a,.19*k,cap);
  const chord=d.axis.subVectors(c.p,a.p);
  const span=chord.lengthSq();
  if (span<1e-6) return;
  const f=clamp((b.p.dot(chord)-a.p.dot(chord))/span);
  const n=d.temp.crossVectors(chord,d.right).negate().addScaledVector(d.right,.47*s*Math.sqrt(span));
  if (n.lengthSq()<.02*span) return;
  n.normalize();
  const depth=n.dot(b.p)-(1-f)*n.dot(a.p)-f*n.dot(c.p);
  if (depth>=0) return;
  // A crossed arm can approach the pole singularity. Cap the impulse
  // per solver pass so a sign change cannot flip a pinned elbow in a tick.
  const elbowCap=d.limits?.physics?.elbowCap ?? .000047;
  const corr=Math.min(-depth*.19*k,elbowCap)/(a.w*(1-f)**2+b.w+c.w*f*f);
  b.p.addScaledVector(n,corr*b.w);
  a.p.addScaledVector(n,-corr*a.w*(1-f));
  c.p.addScaledVector(n,-corr*c.w*f);
  // During settling, twenty projections per step can propel a folded
  // forearm past the return motion's 12 rad/s budget. Once it is already
  // turning that fast in the correction direction, move the velocity
  // reference with the joint. Keep the positional limit and the forces
  // from gravity, impacts and live grips intact.
  if (d.reflex.state==='settle' && b.v.dot(n)-c.v.dot(n)>12*l.b) {
    b.prior.addScaledVector(n,corr*b.w);
    a.prior.addScaledVector(n,-corr*a.w*(1-f));
    c.prior.addScaledVector(n,-corr*c.w*f);
  }
}

// Apply a bounded spring and damper on the tangent plane of the bone.
// The equal and opposite endpoint impulses conserve linear momentum. Feed
// the reaction torque back into the trunk so a kick cannot propel the body.
function muscle(d,a,b,dir,gain,dt,torque) {
  if (!a.w || !b.w || gain<.001) return;
  const r=b.p.clone().sub(a.p);
  const centre=a.v.clone().sub(b.v);
  // Two pins give both endpoints tiny inverse masses for constraint
  // projection. Bound the motor by the heavier physical endpoint so
  // those weights cannot amplify its reaction torque on the trunk.
  const inverseMass=Math.max(a.w+b.w,1/Math.max(a.mass,b.mass));
  const impulse=dir.multiplyScalar(r.length()).sub(r).multiplyScalar(142*gain)
    .addScaledVector(centre,14*Math.sqrt(gain)).projectOnPlane(r)
    .clampLength(0,40*gain).multiplyScalar(dt/inverseMass);
  a.v.addScaledVector(impulse,-a.w);
  b.v.addScaledVector(impulse,b.w);
  torque.sub(r.cross(impulse));
}

export class SuspensionReflex {
  constructor(d) {
    this.torque=new Vector3();
    this.drive=.58;
    this.alarm=0;
    this.side=0;
    this.reach=0;
    this.pull=0;
    this.mass=d.nodes.reduce((total,n)=>total+n.mass,0);
    this.centre=new Vector3();
    this.arm=d.limbs.find(l=>!l.leg && [l.base,l.mid,l.end].includes(d.pin));
    this.leg=d.limbs.find(l=>l.leg && [l.mid,l.end].includes(d.pin));
    this.state='balance';
    for (const l of d.limbs) {
      if (l.leg) {
        l.normal=new Vector3();
        l.ga=new Vector3();
        l.gb=new Vector3();
        l.gc=new Vector3();
      }
      l.upper=l.mid.p.clone().sub(l.base.p).normalize();
      l.lower=l.end.p.clone().sub(l.mid.p).normalize();
    }
  }

  step(d,dt,held,exertion=null,support=null) {
    const {pin,up,front,right,head,hips,meanV}=d;
    const downSpeed=Math.max(0,-meanV.y);
    const headTime=arrival(head.p.y-head.r,head.v.y);
    const lowerFoot=Math.min(d.leftAnkle.p.y,d.rightAnkle.p.y);
    const feetFirst=up.y>.44 && lowerFoot<hips.p.y-.33 && lowerFoot<head.p.y-.36;
    const inverted=up.y<-.3;
    const settling=!held && d.onFloor>.05;
    // The weight hangs from the current contact. Measure horizontal leverage
    // around the actual mass centre, including the unoccupied limbs.
    this.centre.set(0,0,0);
    for (const n of d.nodes) this.centre.addScaledVector(n.p,n.mass/this.mass);
    const lever=pin.p.clone().sub(this.centre).setY(0);
    const relative=held ? pin.v.clone().sub(meanV) : meanV.clone().negate();
    this.side=approach(this.side,clamp(lever.dot(right)*2.4+.22*relative.dot(right),-1,1),8,dt);
    const unsettled=held ? Math.max(ramp(.07,.40,lever.length()),ramp(.33,2.4,relative.length())) : 0;
    this.pull=approach(this.pull,unsettled,unsettled>this.pull ? 11 : 3,dt);
    this.alarm=approach(this.alarm,Math.max(this.pull,
      ramp(.35,2.5,downSpeed),1-ramp(.1,.54,d.age)),10,dt);
    // Retain muscle tone at lift-off, then respond to load and changing
    // support. The grip never switches off every motor in one frame.
    let effort=settling ? 0 : held && d.onFloor>.15 ? .25 : .78+.4*this.alarm;
    if (exertion) effort*=clamp(1-.75*exertion.fatigue+.35*exertion.struggle,.18,1.15);
    this.drive=approach(this.drive,effort,settling ? 24 : 11,dt);
    const catchFeet=!held && feetFirst;
    const protect=inverted || (!feetFirst && (!held || headTime<.24));
    // A reachable floor can take priority over inspecting the grip before
    // release. Free the other arm for balance while the legs take the load.
    const multi=(d.pinnedNodes?.size ?? 0)>=2;
    const anchored=(d.pinnedNodes?.size ?? 0)>0;
    const landing=catchFeet || (held && feetFirst && d.support.reach>.5 && downSpeed>.06);
    const seek=!multi && held && this.arm && !protect && !landing && !d.onFloor && d.age>.17;
    this.reach=approach(this.reach,seek ? .73+.23*this.pull : 0,seek ? 6 : 14,dt);
    this.state=settling ? 'settle' : landing ? 'land' : protect ? 'guard' : 'balance';
    this.freeHand=null;
    let closest=Infinity;
    this.torque.set(0,0,0);
    for (const l of d.limbs) {
      const {side,base,mid,end,leg,reachScale}=l;
      const s=sign(side);
      const loaded=held && (pin===mid || pin===end || !!d.pinnedNodes?.has(mid) || !!d.pinnedNodes?.has(end));
      const plant=leg && !loaded ? d.support.reach : 0;
      const counter=clamp(-s*this.side,-1,1);
      let upper,lower;
      if (leg) {
        // A free knee softens and tucks while the other leg is lifted.
        const waist=held && pin===hips;
        const tuck=waist ? .27 : held && this.leg && !loaded ? .34 : 0;
        if (anchored && !catchFeet && !inverted && !waist && !this.leg) {
          // Anchored upright hanging: let 9.81 m/s^2 gravity pull legs straight & heavy
          // instead of holding a mid-air bent-knee panic pose.
          upper=down.clone().addScaledVector(front,.08).addScaledVector(right,s*.04).normalize();
          lower=down.clone().addScaledVector(front,-.10).normalize();
        } else {
          const bend=catchFeet ? .11 : .32+.21*this.alarm+.21*counter+tuck+(inverted ? .31 : 0);
          upper=local(d,s*(.18+.10*counter),-1,bend);
          lower=local(d,s*.035,-1,-.46-bend*.34);
        }
        if (catchFeet) {
          upper.lerp(down,.42).normalize();
          lower.lerp(down,.54).normalize();
        } else if (!loaded) {
          // Exhausted hanging legs progressively yield to 9.81 m/s^2 gravity
          const sag=exertion && !inverted && (exertion.squeeze??0)<.15 && (exertion.struggle??0)<.12 ?
            .65*(exertion.gravitySag??exertion.fatigue??0) : 0;
          if (sag>.02) {
            upper.lerp(down,sag).normalize();
            lower.lerp(down,sag).normalize();
          }
          // Inverted with the head near the floor, unfold the free shin if
          // the shoe can reach. Ease off before full extension removes the
          // bend plane and the next flexion might roll the knee sideways.
          const brace=held && this.leg ? ramp(-.3,-.65,up.y)*
            ramp(.22,.012,head.p.y-head.r)*ramp(0,.18,l.a+l.b+end.r-base.p.y)*
            ramp(.02,.09,1-base.p.distanceTo(end.p)/(l.a+l.b)) : 0;
          const seek=up.y>.55 && lowerFoot<.38 && downSpeed<.85 ? 1-ramp(.08,.38,end.p.y) : brace;
          if (seek>0) {
            if (up.y>.55) upper.lerp(down.clone().addScaledVector(front,.05).normalize(),.78*seek).normalize();
            lower.lerp(down,.82*seek).normalize();
          }
        }
        if (plant>0) {
          // Unfold a free leg toward world down before the shoe arrives.
          // Aim slightly ahead in the direction of travel, knees still soft.
          const aim=meanV.clone().setY(0).multiplyScalar(.11).clampLength(0,.14)
            .addScaledVector(right,.026*s).add(down);
          // A quiet, upright hover can spend a little of that bend. Reduce
          // both angles together by at most ~1 degree (about 1 mm of reach).
          // The normal muscle filters ease it in and out without a floor pin.
          const extend=held && !d.onFloor && d.support.upright && d.support.ready ?
            .018*ramp(.035,.004,end.p.y-end.r)*ramp(.65,.12,end.v.length())*
            ramp(.72,.94,up.y)*ramp(.7,.98,plant) : 0;
          upper.lerp(aim.clone().addScaledVector(front,.084-extend).normalize(),plant).normalize();
          lower.lerp(aim.addScaledVector(front,extend-.082).normalize(),plant).normalize();
        }
        if (d.support.gather>0 && !loaded) {
          // A folded leading knee buys room for the ankle to swing under
          // the body. Leave the other shoe available as a pivot.
          const lead=side===this.arm?.side;
          const tuck=d.support.gather*(lead ? 1 : .48);
          const next=this.centre.clone().sub(base.p).setY(0).multiplyScalar(1.8)
            .addScaledVector(right,.055*s).add(down);
          const bend=clamp(1.02-base.p.y/reachScale,.22,.67);
          upper.lerp(next.clone().addScaledVector(front,bend).normalize(),tuck).normalize();
          lower.lerp(next.addScaledVector(front,-bend).normalize(),tuck).normalize();
        }
      } else {
        const height=base.p.y-end.r;
        const travel=arrival(height-.45*reachScale,base.v.y);
        const handTime=Math.max(0,end.p.y-end.r)/4.2;
        const canBrace=!loaded && !held && !feetFirst && !settling && front.y<.26 &&
          height<.58*reachScale+Math.max(0,-base.v.y)*.19 && headTime+.025>Math.min(.35,handTime) &&
          (travel<.26 || height<.46*reachScale);
        if (canBrace) {
          this.state='brace';
          upper=local(d,s*.48,-.18,.48).lerp(down,.69).normalize();
          lower=down.clone().addScaledVector(d.front,.15).normalize();
        } else if (protect) {
          // Shield the side of the face without forcing an occupied hand.
          upper=local(d,s*.49,.07,1);
          lower=local(d,-s*.34,1,-.35);
        } else if ((anchored||support?.live.length) && !inverted) {
          // Anchored upright hanging: free arm drapes downward with real gravity weight
          // instead of floating out to the sides or lifting up in front of the chest.
          upper=down.clone().addScaledVector(right,s*.12).addScaledVector(front,.06).normalize();
          lower=down.clone().addScaledVector(front,.14).addScaledVector(right,-s*.04).normalize();
        } else {
          const spread=.62+.49*this.alarm+.35*counter;
          upper=local(d,s*spread,-.7+.35*this.alarm,.29);
          lower=local(d,-s*.25,.10+.55*this.alarm,1);
          const armSag=exertion && !inverted && !loaded && (exertion.struggle??0)<.12 ?
            .72*(exertion.gravitySag??exertion.fatigue??0) : 0;
          if (armSag>.02) {
            upper.lerp(down,armSag).normalize();
            lower.lerp(down,armSag).normalize();
          }
          if (held && this.reach>.015 && l!==this.arm) {
            // Reach toward the loaded arm where it is accessible. The free
            // wrist remains dynamic and never becomes a second pin.
            const target=this.arm.base.p.clone().lerp(this.arm.mid.p,.55)
              .addScaledVector(front,.125);
            const toward=target.clone().sub(base.p);
            const gain=this.reach*(1-ramp(.49,.72,toward.length()/reachScale));
            upper.lerp(toward.addScaledVector(front,.27).addScaledVector(up,-.13).normalize(),gain).normalize();
            lower.lerp(target.sub(mid.p).normalize(),gain).normalize();
            if (gain>.42 && !landing) this.state='reach';
          }
        }
        if (!loaded && !(held && this.arm===l) && base.p.y<closest) {
          closest=base.p.y;
          this.freeHand=end.name;
        }
      }
      // Blend in direction space so the incoming arm does not snap to a
      // template when a support or an available hand changes.
      const clearance=support?.clearance(d,l,upper)??0;
      const braced=support?.brace(d,l,upper,lower,held)??0;
      const rate=1-Math.exp(-dt*(protect ? 15 : 8+14*plant+6*clearance+21*braced));
      l.upper.lerp(upper,rate).normalize();
      l.lower.lerp(lower,rate).normalize();
      if (held && (mid===pin || d.pinnedNodes?.has(mid))) {
        // The regular muscle pair has no leverage on a fixed pivot.
        // Dampen motion relative to the moving grip, leaving its linear
        // velocity intact so the wrist or shoe cannot windmill around it.
        const axis=end.p.clone().sub(mid.p).normalize();
        const tangent=mid.v.clone().sub(end.v).projectOnPlane(axis);
        end.v.addScaledVector(tangent,1-Math.exp(-14*dt));
      }
      const footNearGround=leg && end.p.y<=end.r+.14;
      const anchoredRelax=anchored && !loaded && !protect && !landing && !catchFeet && !inverted && !footNearGround && !d.standing;
      const baseGain=loaded ? .10 : anchoredRelax ? (leg ? .24 : .22) : (leg ? .88 : 1.29);
      const gain=this.drive*baseGain+2.8*plant+10*braced;
      muscle(d,base,mid,l.upper.clone(),gain+6*clearance,dt,this.torque);
      muscle(d,mid,end,l.lower.clone(),gain,dt,this.torque);
      if (leg && d.support.gather>.01 && end.p.y<=end.r+.003 && !loaded) {
        const axis=base.p.clone().sub(end.p).normalize();
        // Only a planted, sufficiently vertical leg can push against the
        // ground. Equal, opposite impulses, capped by available extension.
        const extension=base.v.clone().sub(end.v).dot(axis);
        const support=ramp(.28,.68,axis.y)*ramp(.94,.78,base.p.y/reachScale);
        const push=clamp(1-extension/1.3)*this.mass*9.81*support*d.support.gather;
        base.v.addScaledVector(axis,push*dt*base.w);
        end.v.addScaledVector(axis,-push*dt*end.w);
      }
    }
    const seatedPin=held && up.y>.15 && (pin===hips || !!d.pinnedNodes?.has(hips) ||
      (!!d.pinnedNodes?.has(d.leftKnee) && !!d.pinnedNodes?.has(d.rightKnee)));
    if (seatedPin) {
      // A waist or dual-knee pin lets the trunk balance upright against gravity,
      // gradually slouching slightly as fatigue builds.
      const stamina=1-.42*clamp(exertion?.fatigue ?? 0);
      const pitchRate=head.v.clone().sub(hips.v).projectOnPlane(up).multiplyScalar(1/.667);
      const slouch=.16+.16*(1-stamina);
      const desired=unitUp.clone().addScaledVector(front,slouch-.14*d.support.reach).normalize();
      const torque=up.clone().cross(desired).multiplyScalar((145+65*d.support.reach)*stamina)
        .addScaledVector(up.clone().cross(pitchRate),-23)
        .clampLength(0,this.mass*9.81*.145*stamina);
      this.torque.addScaledVector(torque,dt);
    }
    const torqueScale=multi && !seatedPin ? .25 : 1;
    const omega=right.clone().multiplyScalar(this.torque.dot(right)*torqueScale/d.ix)
      .addScaledVector(up,this.torque.dot(up)*torqueScale/d.iy)
      .addScaledVector(front,this.torque.dot(front)*torqueScale/(d.ix+d.iy));
    for (const n of d.torso) {
      const arm=d.temp.copy(right).multiplyScalar(n.x).addScaledVector(up,n.y);
      n.v.add(d.axis.crossVectors(omega,arm));
    }
  }
}
