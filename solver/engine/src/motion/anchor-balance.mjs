import {Vector3} from 'three';
import {clamp, ease} from '../model/math.mjs';
import {sign} from './stride.mjs';

// Ground reactions while the arms are externally driven. A shoe may keep
// contact through small PBD projection errors but cannot acquire it in air.
export class AnchorBalance {
  constructor(d) {
    this.feet=d.limbs.filter(l=>l.leg).map(leg=>({leg,loaded:false}));
    this.predicted=new Vector3();
    this.swing=null;
    this.cooldown=0;
  }

  prepare(d,anchors) {
    // A cursor on the other wrist still drives both shoulders. Keep the
    // measured sockets and foot support, but leave the drag compliant.
    const wrists=anchors.length===2 && d.pinnedNodes.has(d.leftHand) && d.pinnedNodes.has(d.rightHand);
    this.active=anchors.length===2 && anchors.every(a=>a.rope===0 && (wrists || !a.soft)) &&
      d.limbs.filter(l=>!l.leg).every(l=>anchors.some(a=>a.node===l.mid || a.node===l.end));
    if (!this.active) {
      this.swing=null;
      this.cooldown=0;
      for (const f of this.feet) f.loaded=false;
      return;
    }
    this.ceiling=Infinity;
    for (const l of d.limbs) if (!l.leg) {
      const a=anchors.find(a=>a.node===l.end || a.node===l.mid);
      this.ceiling=Math.min(this.ceiling,a.target.y+.73*(l.a+(a.node===l.end ? l.b : 0))-.42);
    }
    for (const f of this.feet) {
      const n=f.leg.end;
      if (n.p.y<=n.r+.0005 && n.v.y<=.12) f.loaded=true;
    }
  }

  // Oppose horizontal sliding at the contact, with finite static
  // friction. A fast external pull can still break the stance.
  friction() {
    for (const f of this.feet) {
      if (!f.loaded || f===this.swing?.foot) continue;
      const {p,prior,r}=f.leg.end;
      if (p.y-r>.005) continue;
      p.x+=clamp(prior.x-p.x,-.00006,.00006);
      p.z+=clamp(prior.z-p.z,-.00006,.00006);
    }
  }

  contact() {
    if (!this.active) return false;
    for (const f of this.feet) {
      const n=f.leg.end;
      f.loaded=n.p.y-n.r<=(f.loaded ? .008 : .0005) && n.v.y<.8;
    }
    return this.feet.some(f=>f.loaded);
  }

  // Estimate the horizontal capture point. Use the free foot on the
  // outside of the pull first, then let the trailing foot catch up. Apply
  // bounded accelerations before collision/length projection, never move
  // an ankle directly. A held pose inside the stance needs no new step.
  drive(d,dt,height) {
    const {up,meanV,reflex,hips,chest,right}=d;
    const predicted=this.predicted.copy(reflex.centre).setY(0)
      .addScaledVector(meanV.clone().setY(0).clampLength(0,1.4),.18);
    const feet=this.feet;
    this.cooldown-=dt;
    if (!this.swing && this.cooldown<=0 && up.y>.54) {
      const axis=right.clone().setY(0).normalize();
      let best=.135;
      for (const f of feet) {
        const other=feet.find(g=>f!==g);
        if (!other.loaded) continue;
        const {end,side,reachScale}=f.leg;
        const delta=predicted.clone().sub(end.p).setY(0).addScaledVector(axis,sign(side)*.126);
        const spacing=predicted.clone().sub(other.leg.end.p).dot(axis)*sign(side);
        if (spacing<.035) continue;
        const score=delta.length()/reachScale+(!f.loaded ? .035 : 0);
        if (score>best) {
          best=score;
          const from=end.p.clone(),to=from.clone().add(delta.clampLength(0,.32*reachScale));
          to.y=end.r;
          this.swing={foot:f,from,to,t:0};
        }
      }
    }
    const s=this.swing;
    if (s) {
      s.t+=dt;
      const n=s.foot.leg.end;
      const u=clamp(s.t/.30),goal=s.from.clone().lerp(s.to,ease(u));
      goal.y+=.078*Math.sin(Math.PI*u)**2;
      const accel=goal.sub(n.p).multiplyScalar(1420).addScaledVector(n.v,-51);
      accel.y+=9.81;
      n.v.addScaledVector(accel.clampLength(0,75),dt);
      if (s.t>.42 || (u===1 && s.foot.loaded)) {
        this.swing=null;
        this.cooldown=.075;
      }
    }
    // Move the pelvis under the load instead of opposing the pull with
    // the chest alone. Outside the support area the next step takes over.
    const shift=chest.p.clone().sub(hips.p).setY(0).multiplyScalar(92)
      .addScaledVector(hips.v,-9).addScaledVector(chest.v,4).setY(0).clampLength(0,15);
    for (const n of [hips,d.leftHip,d.rightHip]) n.v.addScaledVector(shift,dt);
    const level=hips.p.clone().sub(d.head.p).multiplyScalar(48)
      .addScaledVector(hips.v,7).addScaledVector(d.head.v,-7).setY(0).clampLength(0,16);
    d.head.v.addScaledVector(level,dt);
    chest.v.addScaledVector(level,.5*dt);
    for (const f of feet) {
      const {base,mid,end,a,b}=f.leg;
      const line=end.p.clone().sub(base.p);
      if (f!==s?.foot) {
        const sep=line.dot(right)*sign(f.leg.side);
        if (sep<-.015) end.v.addScaledVector(right,sign(f.leg.side)*Math.min(35,(-.015-sep)*260)*dt);
        if (end.p.y-end.r<.09) end.v.y-=26*dt;
      }
      const swing=f===s?.foot ? Math.sin(Math.PI*clamp((s.t+.04)/.30))**2 : 0;
      line.y=end.r+.125*swing-Math.min(height+.032,base.p.y);
      const span=clamp(line.length(),.01,a+b);
      line.normalize();
      const along=(a*a-b*b+span*span)/(2*span);
      const bend=Math.sqrt(Math.max(0,a*a-along*along));
      const pole=d.front.clone().projectOnPlane(line).normalize();
      const aim=base.p.clone().addScaledVector(line,along).addScaledVector(pole,bend);
      mid.v.addScaledVector(aim.sub(mid.p).multiplyScalar(380+460*swing).addScaledVector(mid.v,-22).clampLength(0,38+48*swing),dt);
    }
  }
}
