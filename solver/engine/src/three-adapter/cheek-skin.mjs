import {Matrix3, Matrix4, Vector3} from 'three';
import {faceAxes} from './picking.mjs';

const unit = x=>Math.max(0,Math.min(1,x));
function ramp(lo,hi,x){
  const t=unit((x-lo)/(hi-lo));
  return t*t*(3-2*t);
}

// VRM 0 files often provide only numeric Three morph keys. The primitive
// extras carry the actual names, including separate left and right blinks.
function eyelids(mesh){
  const values=mesh.morphTargetInfluences;
  if(!values?.length)return;
  const names=[];
  for(const [name,i] of Object.entries(mesh.morphTargetDictionary??{}))names[i]=name;
  const slots={values,shared:[]};
  for(let i=0;i<values.length;i++){
    const name=mesh.geometry?.userData?.targetNames?.[i]??mesh.userData?.targetNames?.[i]??names[i];
    if(/(?:EYE_Close|Blink|EyeBlink)[_. -]?(L|Left)$/i.test(name))slots.left=i;
    else if(/(?:EYE_Close|Blink|EyeBlink)[_. -]?(R|Right)$/i.test(name))slots.right=i;
    else if(/Fcl_(ALL_|EYE_)|(^|[_. ])blink$/i.test(name))slots.shared.push(i);
  }
  return slots;
}

// Cache only the triangles bordering a moving vertex. The mouth and gaze
// can change every frame even when the visitor holds perfectly still.
function neighborhood(geometry,weights){
  const {index,attributes:{position}}=geometry;
  const at=i=>index?index.getX(i):i;
  const triangles=[],points=new Map();
  function point(i){
    if(!points.has(i))points.set(i,new Vector3());
    return points.get(i);
  }
  const count=index?.count??position.count;
  for(let i=0;i+2<count;i+=3){
    const a=at(i),b=at(i+1),c=at(i+2);
    const du=weights[b]-weights[a],dv=weights[c]-weights[a];
    if(!du && !dv)continue;
    triangles.push({a:point(a),b:point(b),c:point(c),du,dv});
  }
  return {triangles,points};
}

// For each triangle the pull field is p' = p + weight(p) * translation.
// Its oriented area projected onto the original normal is multiplied by
// 1 + gradient(weight) dot translation. Use the skinned, animated surface
// to avoid folding across a talking mouth or the lower eyelid.
function resistance({mesh,points,triangles},world){
  for(const [i,p] of points)mesh.getVertexPosition(i,p).applyMatrix4(mesh.matrixWorld);
  const u=new Vector3(),v=new Vector3();
  let compression=0;
  for(const {a,b,c,du,dv} of triangles){
    u.subVectors(b,a);
    v.subVectors(c,a);
    const uu=u.lengthSq(),vv=v.lengthSq(),uv=u.dot(v),det=uu*vv-uv*uv;
    if(det<=1e-8*uu*vv)continue;
    const ratio=((du*vv-dv*uv)*u.dot(world)+(dv*uu-du*uv)*v.dot(world))/det;
    compression=Math.max(compression,-ratio);
  }
  // Introduce resistance progressively instead of stopping at a hard edge.
  return compression<=.5?1:(.5+.28*Math.tanh((compression-.5)/.28))/compression;
}

// Convert bind positions to world metres. Re-evaluate this transform as
// the head moves. The patch stays attached to the original triangle.
function headMatrix(mesh,joint){
  const {bones,boneInverses}=mesh.skeleton;
  return new Matrix4().multiplyMatrices(mesh.matrixWorld,mesh.bindMatrixInverse)
    .multiply(bones[joint].matrixWorld).multiply(boneInverses[joint]).multiply(mesh.bindMatrix);
}

function makePatch(avatar,patch,side,shared){
  const {mesh,face,barycoord}=patch;
  if(!mesh?.isSkinnedMesh || !face || !barycoord)return;
  const geometry=mesh.geometry,position=geometry.attributes.position;
  // Do not edit a common position buffer, absolute morph targets, or a
  // compressed integer stream. The eyelid animation still works by itself.
  if(shared.has(position) || !(position.array instanceof Float32Array) ||
      (geometry.morphAttributes.position?.length && !geometry.morphTargetsRelative))return;
  const joint=mesh.skeleton?.bones.indexOf(avatar.raw?.('head'))??-1;
  if(joint<0)return;
  const axes=faceAxes(avatar);
  if(!axes)return;
  const {origin,left,up,front,eyeY}=axes;
  const matrix=headMatrix(mesh,joint);
  const center=new Vector3(),p=new Vector3();
  for(const [i,k] of [[face.a,barycoord.x],[face.b,barycoord.y],[face.c,barycoord.z]])
    center.addScaledVector(p.fromBufferAttribute(position,i),k);
  center.applyMatrix4(matrix).sub(origin);
  if(center.dot(left)*side<=0)return;
  const weights=new Float32Array(position.count),vertices=[];
  const radius=Math.min(.056,Math.max(.028,.68*eyeY));
  for(let i=0;i<position.count;i++){
    p.fromBufferAttribute(position,i).applyMatrix4(matrix).sub(origin);
    const r=p.distanceTo(center)/radius;
    if(r>=1)continue;
    const x=p.dot(left)*side/eyeY,y=p.dot(up)/eyeY,z=p.dot(front)/eyeY;
    // Stop before the eyelid. Around mouth height allow only the outer
    // part of the cheek to move so that the lips can articulate freely.
    const jaw=ramp(-.36,-.05,y)*ramp(.23,.58,z);
    const lip=.43-.24*ramp(-.03,.27,y);
    const w=(1-ramp(.09,1,r))*jaw*ramp(lip,lip+.21,x)*(1-ramp(.24,.54,y));
    if(!(w>0))continue;
    weights[i]=w;
    vertices.push({i,w,p:new Vector3().fromBufferAttribute(position,i)});
  }
  if(!vertices.length)return;
  return {mesh,joint,position,vertices,...neighborhood(geometry,weights)};
}

export class CheekSkin {
  constructor(avatar){
    this.avatar=avatar;
    this.shared=new WeakSet();
    this.lids=[];
    this.edits=[];
    const seen=new WeakSet(),faces=new WeakSet();
    avatar.group.traverse(node=>{
      const position=node.geometry?.attributes?.position;
      if(position){
        if(seen.has(position))this.shared.add(position);
        seen.add(position);
      }
      const slots=eyelids(node);
      if(slots && !faces.has(slots.values)){
        faces.add(slots.values);
        this.lids.push(slots);
      }
    });
  }

  restore(){
    if(this.changed){
      const {position,vertices}=this.surface;
      for(const {i,p} of vertices)position.setXYZ(i,p.x,p.y,p.z);
      position.needsUpdate=true;
      this.changed=false;
    }
    for(const {values,i,before,after} of this.edits)if(values[i]===after)values[i]=before;
    this.edits.length=0;
  }

  apply(contact){
    this.restore();
    if(!contact || ![1,-1].includes(contact.side)){
      this.patch=this.surface=null;
      return 0;
    }
    const {patch,side,delta,squint}=contact;
    if(squint>0 && Number.isFinite(squint))for(const slots of this.lids){
      const i=side>0?slots.left:slots.right,values=slots.values;
      const before=values[i];
      if(!Number.isFinite(before))continue;
      let used=unit(before);
      for(const key of slots.shared)used+=unit(values[key]);
      if(!(used<1))continue;
      values[i]=before+(1-used)*unit(squint);
      this.edits.push({values,i,before,after:values[i]});
    }
    if(!patch || delta?.length!==3 || !delta.every(Number.isFinite))return 0;
    const world=new Vector3(...delta).clampLength(0,.020);
    if(world.lengthSq()<1e-12)return 0;
    if(this.patch!==patch || this.side!==side){
      this.patch=patch;
      this.side=side;
      this.surface=makePatch(this.avatar,patch,side,this.shared);
    }
    if(!this.surface)return 0;
    const {mesh,joint,position,vertices}=this.surface;
    const transform=new Matrix3().setFromMatrix4(headMatrix(mesh,joint));
    const d=world.clone().applyMatrix3(transform.invert());
    if(!Number.isFinite(d.lengthSq()) || !d.lengthSq())return 0;
    const gain=resistance(this.surface,world);
    if(!Number.isFinite(gain))return 0;
    d.multiplyScalar(gain);
    let peak=0;
    for(const {i,p,w} of vertices){
      position.setXYZ(i,p.x+d.x*w,p.y+d.y*w,p.z+d.z*w);
      peak=Math.max(peak,w);
    }
    position.needsUpdate=true;
    this.changed=true;
    return peak*world.length()*gain;
  }
}
