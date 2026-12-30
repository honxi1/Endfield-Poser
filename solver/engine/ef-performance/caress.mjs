import {incline} from '../src/performance/portrait.mjs';

const clamp=x=>Math.max(0,Math.min(1,x));
const ease=x=>(x=clamp(x),x*x*(3-2*x));
const mix=(a,b,w)=>a+(b-a)*w;
const pulse=(t,a,b,c,d)=>ease((t-a)/(b-a))*(1-ease((t-c)/(d-c)));
const follow=(a,b,rate,dt)=>mix(a,b,1-Math.exp(-rate*dt));

// Start once per contact region. Reversals steer the gaze without restarting
// the gesture. Keep sampled offsets through release so they can fade.
export class BodyCaress {
  weight=0;
  // Track contact relative to the torso, but integrate only pointer travel.
  // Breathing or a shifting camera cannot pump the two springs at rest.
  chest(s,p,dx,dy,dt,bearing,yaw){
    const facing=Math.cos(yaw-bearing);
    // Optional projected left axis and signed contact coordinate. Only
    // rotate the new segment, never a past displacement or camera change.
    const [ax,ay,side]=p.surface??[facing,0,2*clamp(.5+((p.side??0)*.1+dx)*facing/.11)-1];
    s.side=follow(s.side,side,16,dt);
    const decay=Math.exp(-8*dt);
    const drag=(prior,delta)=>Math.max(-.024,Math.min(.024,decay*prior+.52*delta));
    const mx=dx-(s.dx??0),my=dy-(s.dy??0);
    s.u=drag(s.u??0,ax*mx+ay*my);
    s.v=drag(s.v??0,p.surface?ay*mx-ax*my:-my);
    s.dx=dx;s.dy=dy;
    s.lean=follow(s.lean??0,s.u/.024,15,dt);
    s.rise=follow(s.rise??0,s.v/.024,15,dt);
  }

  offset(){
    const s=this.site;
    if(s?.zone!=='chest' || this.weight<.002)return;
    // Anatomical right, left. The opposite side only contributes at centre.
    const r=this.weight*(1-s.side)/2,l=this.weight*(1+s.side)/2;
    return [r*s.u,r*s.v,l*s.u,l*s.v];
  }

  apply(out,s,blocked){
    const {interaction:i,frame,now,dt=0}=s;
    const p=i.press, base=out.pose;
    const palm=p?.zone==='palm' && frame.grip?.part===p.part && !frame.grip?.rigid;
    if(blocked || i.fear || frame.recovery || base.ragdoll || base.rigid || base.expression ||
       base.support || base.brace || base.seated || base.invitation || base.offer?.weight>0 ||
       (frame.grip && !palm) || !(frame.state==='idle'||(palm && frame.state==='hold')) ||
       (p && p.caressTime==null) || s.action || s.events?.some(e=>e.type==='cancel'||e.type==='suspend')){
      this.weight=0;
      this.site=null;
      return;
    }
    const moving=p?.caressTime!=null && now-p.caressTime<190;
    if(moving){
      const dx=p.scale && p.x!=null && p.x0!=null ? (p.x-p.x0)/p.scale : 0;
      const dy=p.scale && p.y!=null && p.y0!=null ? (p.y-p.y0)/p.scale : 0;
      if(!this.site || this.site.since!==p.since || this.site.zone!==p.zone || this.site.part!==p.part){
        const side=p.part.startsWith('left')?1:p.part.startsWith('right')?-1:
          Math.sign(Math.abs(p.side??0)>.12?p.side:dx)||1;
        this.site={since:p.since,zone:p.zone,part:p.part,side:p.zone==='chest'?0:side,start:now,x:0,y:0};
        this.weight=0;
      }
      if(p.zone==='chest')this.chest(this.site,p,dx,dy,dt,s.view?.bearing??0,base.yaw);
      this.site.x=follow(this.site.x,2*clamp(.5+dx*6)-1,13,dt);
      this.site.y=follow(this.site.y,2*clamp(.5+dy*5)-1,13,dt);
    }
    if(!this.site)return;
    if(!moving && this.site.zone==='chest'){
      const a=this.site;
      a.u*=Math.exp(-10*dt);a.v*=Math.exp(-10*dt);
      a.lean*=Math.exp(-7*dt);a.rise*=Math.exp(-7*dt);
    }
    const w=this.weight=follow(this.weight,moving?1:0,moving?13:6,dt);
    if(w<.002){if(!p)this.site=null;return;}
    const {side,zone,start,x,y}=this.site;
    const t=(now-start)/1000;
    const first=1-ease((t-.18)/.41), settle=ease((t-.22)/.48);
    const glance=1-ease((t-.48)/.6), blink=pulse(t,0,.085,.12,.23);
    // Attention settles even if the visitor keeps moving indefinitely.
    const level=w*(1-.59*ease((t-1.15)/1.9));
    const turn=level*ease((t-.04)/.23);
    let yaw=0,pitch=0,roll=0,look=0,down=0,lids=0,bank=0,bend=0;
    let face;
    switch(zone){
      case 'cheek':
        yaw=.18; roll=.25; pitch=.08+.08*y; lids=.64;
        face={BRW_Joy:.25,MTH_Up:.38,EYE_Joy:.26};
        break;
      case 'lips':
        look=-.35*first; roll=-.17*glance; pitch=-.06*settle; lids=.82*blink;
        face={BRW_Surprised:.59*first,MTH_Surprised:.33*first,MTH_Up:.39*settle,BRW_Joy:.29*settle};
        break;
      case 'chin':
        pitch=-.25; roll=.25; down=-.35; look=.14;
        face={BRW_Surprised:.4,EYE_Surprised:.21,MTH_Up:.19*settle};
        break;
      case 'neck':
        roll=.33; pitch=.13; bank=.042*glance; lids=.63*blink;
        face={BRW_Sorrow:.34*first,EYE_Joy:.25,MTH_Fun:.43*settle};
        break;
      case 'collar':
        down=.53*glance; pitch=.19*glance; yaw=.16; look=.31*glance;
        face={BRW_Surprised:.28,MTH_Fun:.15};
        break;
      case 'chest':{
        const {lean,rise}=this.site;
        const moving=Math.min(1,Math.hypot(lean,rise));
        // First look down, then avert the gaze. The shoulders follow each
        // reversal without restarting the blink or retriggering a tap.
        pitch=.22*glance+.075*settle-.12*rise; down=.44*first+.18*settle-.25*rise;
        yaw=.25*glance-.33*settle;look=.46*first-.34*settle;
        lids=Math.max(.78*pulse(t,.04,.26,.39,.69),(.37+.38*moving)*settle);
        roll=-.18; bend=.055*first+.044*rise;
        face={BRW_Sorrow:.42*first,BRW_Joy:.24*settle,MTH_Up:.46*settle,EYE_Joy:.17};
        break;
      }
      case 'belly':{
        const chuckle=pulse(t,.04,.16,.22,.39)+.62*pulse(t,.31,.44,.49,.72);
        bend=-.066*chuckle; pitch=.12+.085*chuckle; lids=.71*chuckle;
        face={EYE_Joy:.44*glance,MTH_Joy:.63*chuckle,MTH_Fun:.31*settle};
        break;
      }
      case 'waist':
        bank=.076*glance; roll=.24*glance; yaw=.24; look=.55*glance; down=.35*glance;
        face={BRW_Surprised:.72*first,EYE_Surprised:.43*first,MTH_Fun:.45*settle};
        break;
      case 'back':
        bend=.043*settle; pitch=-.085*settle; yaw=.32*glance; look=.64*glance;
        lids=.46*pulse(t,.34,.58,.75,1.12);
        face={BRW_Sorrow:.2,MTH_Up:.24*settle};
        break;
      case 'hipBack':
        yaw=.56*(.5+.5*glance); look=.77*glance; roll=-.15;
        face={BRW_Surprised:.44,MTH_Surprised:.2*first,MTH_Fun:.18*settle};
        break;
      case 'shoulder':
        yaw=.49*glance; look=.71*glance; roll=-.27; bank=-.043*settle;
        face={BRW_Surprised:.36*first,MTH_Up:.27*settle};
        break;
      case 'upperArm':
        yaw=.28; pitch=.12; roll=-.22; look=.45; down=.26; bank=-.03;
        face={BRW_Joy:.23,MTH_Up:.26};
        break;
      case 'elbow':
        yaw=.31*glance; pitch=.22*glance; roll=.21*glance; down=.55*glance; look=.53*glance;
        face={BRW_Surprised:.54*first,EYE_Surprised:.35*first,MTH_Surprised:.27*first};
        break;
      case 'forearm':
        yaw=.22; pitch=.22+.075*y; down=.43+.26*y; look=.48+side*.22*x;
        face={BRW_Surprised:.26,MTH_Up:.16*settle};
        break;
      case 'palm':
        pitch=.2*glance; yaw=.18*glance; down=.52*glance; look=.39*glance;
        face={BRW_Joy:.21*settle,MTH_Up:.42*settle};
        break;
      case 'fingers':
        down=.52*glance; look=.38*glance+side*.18*x; pitch=.22*glance; roll=.2;
        face={BRW_Surprised:.34*first,MTH_Fun:.32*settle};
        break;
      case 'thigh':
        down=.58*glance; pitch=.24*glance; look=.3; yaw=.18; roll=-.1;
        face={BRW_Sorrow:.21,MTH_Up:.11*settle};
        break;
      case 'knee':
        down=.78*glance; pitch=.38*glance; look=.23*glance; roll=.23*settle;
        face={BRW_Surprised:.48*glance,EYE_Surprised:.21*first,MTH_Surprised:.23*first};
        break;
      case 'shin':
        pitch=.34+.085*y; down=.65+.24*y; yaw=.13; look=.24+side*.12*x;
        face={BRW_Surprised:.22};
        break;
      case 'boot':
        pitch=.41*glance; down=.87*glance; look=.21*glance; roll=-.33*settle;
        face={BRW_Surprised:.52*settle,MTH_Surprised:.24*settle};
        break;
      default:return;
    }
    const gaze={...base.gaze};
    gaze.x=mix(gaze.x,side*look,level);
    gaze.y=mix(gaze.y,down,level);
    gaze.blink=Math.max(gaze.blink,w*lids);
    const relative=base.headYaw-base.yaw;
    const pose=out.pose={...base,gaze,roll:mix(base.roll??0,side*roll,turn),
      headPitch:mix(base.headPitch,pitch,turn),
      headYaw:base.headYaw+turn*(side*yaw-Math.atan2(Math.sin(relative),Math.cos(relative)))};
    if(!frame.grip)incline(pose,zone==='chest'?-w*(.06*this.site.lean+.026*side):turn*side*bank,turn*bend);
    const weights=out.weights={...out.weights};
    for(const [key,value] of Object.entries(face))
      if(value>0)weights[key]=Math.max(weights[key]??0,value*level);
    this.site.age=t;
  }

  fingers(factors){
    const a=this.site;
    if(!a || this.weight<.002 || !['palm','fingers'].includes(a.zone))return factors;
    const side=a.side>0?'left':'right';
    for(const [j,digit] of ['Index','Middle','Ring','Little'].entries()){
      const t=a.age-.045*j;
      const amount=a.zone==='palm'?.37*pulse(t,.04,.3,.48,.94):-.56*pulse(t,0,.13,.24,.54);
      const key=side+digit;
      factors[key]=(factors[key]??1)*(1+amount*this.weight);
    }
    return factors;
  }
}
