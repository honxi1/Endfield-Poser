import * as T from 'three';

// Restrict each piece of skin to the joints that can move it. Fingers, hair
// and clothes follow their nearest named ancestor in the VRM hierarchy.
function surfaceRegions(avatar) {
  const regions = new Map();
  function bind(name, ...parts) {
    const node = avatar.raw(name);
    if (node) regions.set(node, parts);
    const driver=avatar.normalized?.(name);
    if(driver)regions.set(driver,parts);
  }
  bind('head', 'head');
  bind('neck', 'head', 'chest');
  bind('chest', 'chest');
  bind('upperChest', 'chest');
  bind('spine', 'chest', 'hips');
  bind('hips', 'hips');
  for (const side of ['left', 'right']) {
    const shoulder = side + 'Shoulder', elbow = side + 'Elbow', hand = side + 'Hand';
    const knee = side + 'Knee', ankle = side + 'Ankle';
    bind(shoulder, shoulder);
    bind(side + 'UpperArm', shoulder, elbow);
    bind(side + 'LowerArm', elbow, hand);
    bind(hand, hand);
    bind(side + 'UpperLeg', knee);
    bind(side + 'LowerLeg', knee, ankle);
    bind(side + 'Foot', ankle);
  }
  return bone => {
    while (bone && !regions.has(bone)) bone = bone.parent;
    return regions.get(bone);
  };
}

function partAt(hit, bones, project, cursor) {
  const {face, barycoord} = hit;
  const {skinIndex, skinWeight} = hit.object.geometry.attributes;
  const weights = new Map();
  // Interpolate all three vertices of the frontmost triangle. The largest
  // influence decides which limb, even when another joint is closer in 2D.
  for (const [i, factor] of [[face.a, barycoord.x], [face.b, barycoord.y], [face.c, barycoord.z]]) {
    for (let j = 0; j < skinWeight.itemSize; j++) {
      const weight = factor * skinWeight.getComponent(i, j);
      if (weight <= 0) continue;
      const region = bones[skinIndex.getComponent(i, j)];
      if (region) weights.set(region, (weights.get(region) ?? 0) + weight);
    }
  }
  let region, best = 0;
  for (const [parts, weight] of weights) {
    if (weight > best) { region = parts; best = weight; }
  }
  if (!region) return null;
  const [a, b] = region;
  if (!b) return a;
  // Once the visible segment is known, split it at the midpoint the user
  // sees. A forearm pointing at the camera can be strongly foreshortened.
  const distance = name => {
    const [x,y] = project(name);
    return Math.hypot(x - cursor.x, y - cursor.y);
  };
  return distance(a) <= distance(b) ? a : b;
}

// Use the deformed triangle, not a frozen world point, to track the surface.
// Evaluate just three vertices per frame while the arm or face moves.
function surfaceAnchor({object,face,barycoord}) {
  const vertex=new T.Vector3(), position=new T.Vector3();
  return ()=>{
    position.set(0,0,0);
    position.addScaledVector(object.getVertexPosition(face.a,vertex),barycoord.x);
    position.addScaledVector(object.getVertexPosition(face.b,vertex),barycoord.y);
    position.addScaledVector(object.getVertexPosition(face.c,vertex),barycoord.z);
    return position.applyMatrix4(object.matrixWorld).toArray();
  };
}

// A palm hit can land on a moving cuff. Keep only the secondary forearm
// branches that actually skin that triangle. Exclude the hand chain and
// skip rigs with twist nodes between the forearm and wrist.
function cuffAt({object,face,barycoord},avatar,part){
  const fore=avatar.raw?.(part.slice(0,-4)+'LowerArm'),hand=avatar.raw?.(part);
  if(!fore || hand?.parent!==fore)return [];
  const {skinIndex,skinWeight}=object.geometry.attributes;
  const nodes=new Set();
  for(const [index,w] of [[face.a,barycoord.x],[face.b,barycoord.y],[face.c,barycoord.z]]){
    for(let j=0;j<skinIndex.itemSize;j++){
      if(w*skinWeight.getComponent(index,j)<=0)continue;
      const node=object.skeleton.bones[skinIndex.getComponent(index,j)];
      if(node?.parent===fore && node!==hand)nodes.add(node);
    }
  }
  return Array.from(nodes,node=>({node,rotation:node.quaternion.clone()}));
}

// The VRM 0 bind orientation can reverse local X. The two eye joints tell
// us which cheek is the actor's left, even in profile or with a tilted head.
export function faceAxes(avatar) {
  const point=name=>{
    const raw=avatar.raw?.(name);
    if(raw)return raw.getWorldPosition(new T.Vector3());
    const p=avatar.point?.(name);
    return p && new T.Vector3(...p);
  };
  const origin=point('head');
  if(!origin)return null;
  const head=avatar.normalized?.('head')??avatar.raw?.('head');
  const up=head ? new T.Vector3().setFromMatrixColumn(head.matrixWorld,1).normalize()
    : origin.clone().sub(point('neck')??origin).normalize();
  if(!up.lengthSq())up.set(0,1,0);
  const l=point('leftEye'),r=point('rightEye');
  const eyeY=l&&r ? l.clone().lerp(r,.5).sub(origin).dot(up) : 0;
  const left=l&&r ? l.sub(r) : new T.Vector3();
  if(left.lengthSq()<1e-6){
    const a=point('leftShoulder'),b=point('rightShoulder');
    if(head){
      left.setFromMatrixColumn(head.matrixWorld,0);
      if(a && b && a.sub(b).dot(left)<0)left.negate();
    }else if(a && b)left.subVectors(a,b);
    else return null;
  }
  const front=left.clone().cross(up).normalize();
  if(!front.lengthSq())return null;
  left.crossVectors(up,front).normalize();
  return {origin,left,up,front,eyeY:eyeY>.025 && eyeY<.11 ? eyeY : .07};
}

function headHit(hit,avatar) {
  const {object:mesh,face,barycoord}=hit;
  const material=Array.isArray(mesh.material)?mesh.material[face.materialIndex]:mesh.material;
  const name=mesh.name+' '+material?.name;
  if(/hair/i.test(name))return {zone:'hair'};
  const axes=faceAxes(avatar);
  if(!axes)return {zone:'forehead'};
  const offset=hit.point.clone().sub(axes.origin);
  const x=offset.dot(axes.left),y=offset.dot(axes.up),z=offset.dot(axes.front);
  if(y<-.048)return {zone:'neck'};
  if(z<.035)return {zone:'hair'};
  // Keep the eyelid rim and mouth corners out of the cheek pull. A head
  // drag is still available on the rest of the face and hair.
  if(y>=axes.eyeY*.56 || /eye|brow|lash/i.test(name))return {zone:'forehead'};
  // Vita's closed lip seam sits just above the head pivot. Use a small
  // face-local ellipse, so turning or zooming cannot slide it onto a cheek.
  const unit=axes.eyeY/.07;
  if((x/(.028*unit))**2+((y-.003*unit)/(.014*unit))**2<=1 ||
     (/mouth|lip/i.test(name) && Math.abs(x)<.033*unit && Math.abs(y)<.022*unit))
    return {zone:'lips'};
  if(y<.002 || Math.abs(x)<.017 || Math.abs(x)>.092 || /mouth|lip/i.test(name))return {zone:'chin'};
  return {zone:'cheek',side:Math.sign(x),site:hit.point.toArray(),patch:{mesh,face,barycoord}};
}

function zoneAt(hit,part,avatar) {
  const point=name=>new T.Vector3(...avatar.point(name));
  const offset=name=>hit.point.clone().sub(point(name));
  const distance=name=>offset(name).length();
  // The rear of the pelvis may be weighted to the upper leg. Identify
  // this patch in the pelvis frame before falling back to the leg split.
  if(part==='hips'||part.endsWith('Knee')){
    const up=point('spine').sub(point('hips')).normalize();
    const forward=point('leftHip').sub(point('rightHip')).cross(up).normalize();
    const d=offset('hips'),height=d.dot(up);
    if(height>-.105 && height<.072 && d.dot(forward)<-.052)return 'hipBack';
  }
  if(part==='hips'||part==='chest'){
    const up=point('neck').sub(point('hips')).normalize();
    const forward=point('leftShoulder').sub(point('rightShoulder')).cross(up).normalize();
    const h=offset('neck').dot(up);
    if(h>-.035)return 'neck';
    if(offset('chest').dot(forward)<-.04)return 'back';
    if(h>-.102)return 'collar';
    if(h>-.255)return 'chest';
    return h>-.44?'belly':'waist';
  }
  const side=part.startsWith('left')?'left':'right';
  const d=bone=>distance(side+bone);
  if(/Hand|Shoulder|Elbow/.test(part)){
    if(d('Shoulder')<.068)return 'shoulder';
    if(d('Elbow')<.058)return 'elbow';
    if(part.endsWith('Hand')){
      const dir=point(side+'Hand').sub(point(side+'Elbow')).normalize();
      const along=offset(side+'Hand').dot(dir);
      if(along>.067)return 'fingers';
      if(along>-.028)return 'palm';
    }
    return d('Shoulder')<d('Hand')?'upperArm':'forearm';
  }
  if(d('Ankle')<.115 || hit.point.distanceTo(point(side+'Toe'))<.09)return 'boot';
  if(d('Knee')<.067)return 'knee';
  return d('Hip')<d('Ankle')?'thigh':'shin';
}

// Three caches a skinned mesh's first bounding sphere, even after the model
// walks away from it. Build small bind-space boxes just once. Their animated
// union encloses the weighted skin without re-skinning every vertex on hover.
function pickBounds(mesh) {
  const {position,skinWeight,skinIndex}=mesh.geometry.attributes;
  const boxes=new Map(), vertex=new T.Vector3(), local=new T.Vector3();
  for(let i=0;i<position.count;i++){
    vertex.fromBufferAttribute(position,i).applyMatrix4(mesh.bindMatrix);
    for(let j=0;j<skinWeight.itemSize;j++){
      if(skinWeight.getComponent(i,j)<=0)continue;
      const bone=skinIndex.getComponent(i,j);
      if(!boxes.has(bone))boxes.set(bone,new T.Box3());
      boxes.get(bone).expandByPoint(local.copy(vertex).applyMatrix4(mesh.skeleton.boneInverses[bone]));
    }
  }
  const spheres=Array.from(boxes,([index,box])=>({
    bone:mesh.skeleton.bones[index],sphere:box.getBoundingSphere(new T.Sphere())
  }));
  const temp=new T.Sphere(),bounds=new T.Sphere();
  return ()=>{
    if(mesh.morphTargetInfluences?.some(weight=>weight!==0)){
      mesh.boundingSphere=null; // Expression offsets may exceed the rest envelope.
      return;
    }
    bounds.makeEmpty();
    for(const {bone,sphere} of spheres)
      bounds.union(temp.copy(sphere).applyMatrix4(bone.matrixWorld));
    mesh.boundingSphere=bounds.applyMatrix4(mesh.bindMatrixInverse);
  };
}

export function createPicker(avatar, camera, project) {
  const classify = surfaceRegions(avatar);
  const meshes = [], regions = new Map();
  avatar.group.traverseVisible(mesh => {
    if (!mesh.isSkinnedMesh || !mesh.geometry.attributes.skinWeight) return;
    meshes.push(mesh);
    if (!regions.has(mesh.skeleton))
      regions.set(mesh.skeleton, mesh.skeleton.bones.map(classify));
  });
  const updates = meshes.map(pickBounds);
  const ray = new T.Raycaster();
  let last = null;
  return (cursor, rect, now, press, layers) => {
    if (!rect) return null;
    const x = cursor.x - rect.x, y = cursor.y - rect.y;
    if (x < 0 || y < 0 || x >= rect.width || y >= rect.height) return null;
    // Reuse a hover sample while the pointer is still. A press always
    // samples the actual displayed pose, including the current camera turn.
    if (!press && last && last.scale === rect.scale && now - last.time < 90 &&
        Math.hypot(last.x - cursor.x, last.y - cursor.y) < 3) return last.selection;
    ray.setFromCamera({x: 2 * (x + .5) / rect.width - 1, y: 1 - 2 * (y + .5) / rect.height}, camera);
    for (const update of updates) update();
    const hits = ray.intersectObjects(meshes, false);
    const hit = hits[0];
    const identify = h => partAt(h, regions.get(h.object.skeleton), project, cursor);
    const part = hit ? identify(hit) : null;
    if (layers) for (const h of hits) layers.push(identify(h));
    const region=part && (part==='head' ? headHit(hit,avatar) : {zone:zoneAt(hit,part,avatar)});
    const selection=part && {part:region.zone==='hipBack'?'hips':part,...region,anchor:surfaceAnchor(hit)};
    if(press && region?.zone==='palm')selection.cuff=cuffAt(hit,avatar,part);
    last = {x: cursor.x, y: cursor.y, time: now, scale: rect.scale, selection};
    return selection;
  };
}
