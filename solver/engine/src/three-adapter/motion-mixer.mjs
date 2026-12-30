import {clips} from './motion-data.mjs';
import {available,free} from '../performance/accent.mjs';
export {accent} from '../performance/accent.mjs';

const clamp=x=>Math.min(1,Math.max(0,x));
const ease=x=>(x=clamp(x),x*x*(3-2*x));
const armSide=k=>k.startsWith('left')?1:k.startsWith('right')?-1:0;

function influence(name,bone){
  if(name==='stretch'){
    if(bone==='spine'||bone==='chest')return .66;
    if(bone==='neck'||bone==='head')return .49;
  }
  if(name==='inspect' && (bone==='neck'||bone==='head'))return .64;
  return 1;
}

// The VRM 0 rig is facing -Z before rotateVRM0. Reflect across the sagittal
// plane in source space first, then convert both local frames to this rig.
function read(out,track,index,mirror,legacy=true){
  const k=index*4;
  const turn=legacy?-1:1;
  return out.set(turn*track[k],mirror?-track[k+1]:track[k+1],
    (mirror?-turn:turn)*track[k+2],track[k+3]);
}

export class MotionMixer {
  // Keep the unmodified SDK pose for the next update, in particular when
  // the ragdoll solver uses the previous trunk as its initial condition.
  baseline=new Map();
  restore(){
    for(const [joint,rotation] of this.baseline){
      if(this.live)this.live.pose.set(joint,joint.quaternion.clone());
      joint.quaternion.copy(rotation);
    }
    this.baseline.clear();
  }

  apply(avatar,layer,s,pose=s?.frame.pose){
    // A spontaneous SDK hand check can share the short return motion. A
    // physical grab cannot. Discard stale rotations on seeks and resets.
    const elapsed=s?.t-this.last;
    this.last=s?.t;
    if(!(elapsed>=0 && elapsed<=.15))this.live=this.fade=null;
    const soft=s && available(s,pose) && free(s,pose) && !s.interaction.active &&
      !s.action && !s.events?.some(e=>e.type==='down');
    const key=layer && layer.name+layer.side;
    if(!soft)this.fade=null;
    else if(this.live && this.live.key!==key && this.live.weight>.025){
      const duration=this.live.name==='stretch' ? .58 : this.live.name==='inspect' ? .44 : .28;
      this.fade={pose:this.live.pose,start:s.t,duration};
    }
    this.live=null;
    if(layer?.weight>0){
      this.mix(avatar,layer);
      if(soft)this.live={key,name:layer.name,weight:layer.weight,pose:new Map()};
    }
    if(this.fade){
      const {start,duration,pose:previous}=this.fade;
      const u=ease((s.t-start)/duration);
      if(u>=1 || s.t<start)this.fade=null;
      else for(const [node,rotation] of previous){
        if(!this.baseline.has(node))this.baseline.set(node,node.quaternion.clone());
        node.quaternion.slerp(rotation,1-u).normalize();
      }
    }
    return this.baseline.size>0;
  }

  mix(avatar,layer){
    const {name,time,side}=layer, clip=clips[name];
    const frame=Math.max(0,Math.min(clip.count-1,time*clip.fps)), i=Math.floor(frame);
    const mirror=side<0 && name!=='swing';
    for(const [bone,track] of Object.entries(clip.tracks)){
      if(name==='swing' && armSide(bone)!==side)continue;
      const target=mirror && armSide(bone) ? 'right'+bone.slice(4) : bone;
      const node=avatar.normalized(target);
      if(!node)continue;
      const q=node.quaternion;
      this.baseline.set(node,q.clone());
      this.from??=q.clone();
      this.to??=q.clone();
      read(this.from,track,i,mirror,avatar.legacy);
      read(this.to,track,Math.min(i+1,clip.count-1),mirror,avatar.legacy);
      this.from.slerp(this.to,frame-i).normalize();
      q.slerp(this.from,layer.weight*influence(name,bone)).normalize();
    }
  }
}
