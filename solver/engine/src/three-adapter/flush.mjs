import {BufferAttribute,Vector3} from 'three';
import {faceAxes} from './picking.mjs';

const clamp=x=>Math.max(0,Math.min(1,x));
const follow=(x,target,dt)=>x+(target-x)*(-Math.expm1(-dt/(target>x ? .28 : .92)));

// Build the two soft colour masks once in the actor's own face axes. With
// skinned vertex colours the warmth follows the jaw, morphs and cheek pull.
function regions(avatar){
  const result=[],axes=faceAxes(avatar);
  if(!axes)return result;
  const {origin,up,left,front,eyeY}=axes;
  const used=new Set(),shared=new Set(),skins=[];
  avatar.group.traverse(mesh=>{
    if(!mesh.isSkinnedMesh)return;
    if(used.has(mesh.geometry))shared.add(mesh.geometry);
    used.add(mesh.geometry);
    const materials=Array.isArray(mesh.material)?mesh.material:[mesh.material];
    const face=materials.find(m=>m?.isMToonMaterial && !m.isOutline && /face.*skin/i.test(m.name));
    if(face && !mesh.geometry.attributes.color && !face.vertexColors)skins.push([mesh,face]);
  });
  for(const [mesh,material] of skins){
    if(shared.has(mesh.geometry))continue;
    const count=mesh.geometry.attributes.position.count,points=[];
    const p=new Vector3();
    for(let i=0;i<count;i++){
      mesh.getVertexPosition(i,p).applyMatrix4(mesh.matrixWorld).sub(origin);
      const x=left.dot(p)/eyeY,y=up.dot(p)/eyeY,z=front.dot(p)/eyeY;
      if(z<.64 || Math.abs(x)<.16 || y<-.12 || y>.72)continue;
      const r2=((Math.abs(x)-.76)/.55)**2+((y-.33)/.35)**2;
      if(r2>=1)continue;
      points.push({i,side:Math.sign(x),factor:(1-r2)**2});
    }
    if(!points.length)continue;
    const attribute=new BufferAttribute(new Float32Array(count*3).fill(1),3);
    mesh.geometry.setAttribute('color',attribute);
    material.ignoreVertexColor=false;
    material.vertexColors=true;
    material.needsUpdate=true;
    result.push({attribute,points});
  }
  return result;
}

export class Flush {
  constructor(avatar){
    this.avatar=avatar;
    this.levels=[0,0];
  }
  reset(){
    this.levels=[0,0];
    for(const {attribute} of this.regions??[]){
      attribute.array.fill(1);
      attribute.needsUpdate=true;
    }
  }
  update(skin,fx,affection,dt){
    this.regions??=regions(this.avatar);
    const local=skin?clamp(.45*skin.squint+.66*Math.hypot(...skin.delta)/.02+.27*fx.rub):0;
    const soft=clamp(affection*.31);
    let changed=false;
    for(const i of [0,1]){
      const target=Math.max(soft,local*(skin?.side===(i===0?1:-1)?1:.22));
      const before=this.levels[i],next=follow(before,target,dt);
      this.levels[i]=next<.003?0:next;
      changed||=before!==this.levels[i];
    }
    if(changed)for(const {attribute,points} of this.regions){
      for(const {i,side,factor} of points){
        const w=factor*this.levels[side>0?0:1];
        attribute.setXYZ(i,1,1-.48*w,1-.32*w);
      }
      attribute.needsUpdate=true;
    }
    return Math.max(...this.levels);
  }
}
