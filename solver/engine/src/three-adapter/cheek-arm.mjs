import {Vector3,Quaternion,Matrix4,MathUtils} from 'three';

const point=node=>node.getWorldPosition(new Vector3());
const rotation=node=>node.getWorldQuaternion(new Quaternion());
const vector=(x,y,z)=>new Vector3(x,y,z);
const amount=x=>Number.isFinite(x)?MathUtils.clamp(x,0,1):0;

function basis(axis,guide){
  const x=axis.clone().normalize();
  const z=x.clone().cross(guide).normalize();
  const y=z.clone().cross(x);
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x,y,z));
}

// The normalized T-pose palm faces down. VRM 0 turns both horizontal axes
// around during import, so the sign of a leftward offset depends on the rig.
function faceFrame(node,bind){
  const q=rotation(node);
  if(bind<0)q.multiply(new Quaternion(0,1,0,0));
  return q;
}

// Work on the tangent of the same deformed triangle as the touch. A
// skinned face can slope down sharply near the jaw.
function cheekNormal(patch,q,side){
  const {mesh,face}=patch??{};
  if(!face||!mesh?.getVertexPosition)return null;
  const skin=i=>mesh.getVertexPosition(i,new Vector3()).applyMatrix4(mesh.matrixWorld);
  const a=skin(face.a);
  const n=skin(face.b).sub(a).cross(skin(face.c).sub(a)).normalize().applyQuaternion(q.clone().invert());
  if(n.z<0)n.negate();
  return n.z>.01 && n.x*side>.05?n:null;
}

// The face is already moving with the response. Sample the actual skin
// triangle each frame and keep the fingertip orbit below the lower lid.
function contact(head,bind,{side,anchor,patch},rub,phase,span,start,minReach){
  const q=faceFrame(head,bind),center=point(head);
  const hit=typeof anchor==='function'?anchor():null;
  const p=hit?.length===3 && hit.every(Number.isFinite)
    ? new Vector3(...hit).sub(center).applyQuaternion(q.clone().invert())
    : vector(.054*side,.017,.091);
  p.set(side*MathUtils.clamp(side*p.x,.023,.087),MathUtils.clamp(p.y,.002,.03),MathUtils.clamp(p.z,.040,.113));
  const outward=vector(side*MathUtils.clamp(side*p.x/.085,.32,.85),0,1).normalize();
  const surface=cheekNormal(patch,q,side)??outward;
  if(surface!==outward)outward.lerp(vector(surface.x,0,surface.z).normalize(),.45).normalize();
  const across=vector(side*surface.z,0,-side*surface.x).normalize();
  const along=surface.clone().cross(across).multiplyScalar(side);
  p.addScaledVector(across,.005*rub*Math.sin(phase));
  p.addScaledVector(along,.006*rub*Math.cos(phase));
  // As the fingers close on the upstroke, let the wrist give a little.
  // Allow extra room at the side of the face and the underside of the jaw.
  const clearance=.0065*(1-surface.z)**2+.008*Math.max(0,-surface.y-.27);
  p.addScaledVector(outward,clearance+(.0018+.002*Math.cos(phase))*rub);
  // Angle in at the pads. The heel of the palm stays outside the chin.
  const fingers=vector(-.13*side,1,0).addScaledVector(outward,-.29).normalize();
  const palm=outward.clone().negate().projectOnPlane(fingers).normalize();
  const fingerAxis=side*bind;
  const hand=q.clone().multiply(basis(fingers.multiplyScalar(fingerAxis),palm.negate()));
  const pad=vector(.149*fingerAxis,-.028,.009*bind).multiplyScalar(span).applyQuaternion(hand);
  const site=p.applyQuaternion(q).add(center);
  // Turning toward the touching hand can bring the wrist right into the
  // shoulder. Pivot about the fingertip before closing the elbow too far.
  const axis=site.clone().sub(start);
  const d=axis.length(),size=pad.length();
  if(d>1e-5){
    axis.normalize();
    const limit=(d*d+size*size-minReach*minReach)/(2*d);
    if(pad.dot(axis)>limit && limit>-size){
      const next=pad.clone().projectOnPlane(axis);
      if(next.lengthSq()>1e-10){
        next.setLength(Math.sqrt(size*size-limit*limit)).addScaledVector(axis,limit);
        hand.premultiply(new Quaternion().setFromUnitVectors(pad.normalize(),next.clone().normalize()));
        pad.copy(next);
      }
    }
  }
  const wrist=site.sub(pad);
  return {hand,wrist};
}

// Bend the elbow on the shoulder-to-wrist circle. The outward pole keeps
// the forearm clear of the rib cage while the collar stays still.
function elbowFor(start,wrist,pole,a,b){
  const line=wrist.clone().sub(start);
  const d=MathUtils.clamp(line.length(),Math.abs(a-b)+.001,a+b-.0001);
  if(line.lengthSq()<1e-10)return null;
  line.normalize();
  const outward=pole.clone().projectOnPlane(line);
  if(outward.lengthSq()<1e-10)return null;
  const along=(a*a+d*d-b*b)/(2*d);
  return start.clone().addScaledVector(line,along).add(outward.setLength(Math.sqrt(Math.max(0,a*a-along*along))));
}

function align(q,axis,goal){
  const from=axis.clone().applyQuaternion(q).normalize();
  return q.premultiply(new Quaternion().setFromUnitVectors(from,goal.clone().normalize()));
}

export class CheekArm {
  constructor(avatar){
    this.avatar=avatar;
    this.edits=[];
  }

  restore(){
    for(const [joint,q] of this.edits)joint.quaternion.copy(q);
    this.edits.length=0;
  }

  write(joint,rotation){
    this.edits.push([joint,joint.quaternion.clone()]);
    joint.quaternion.copy(rotation);
  }

  apply(action){
    if(this.edits.length){
      this.restore();
      this.avatar.syncBones();
    }
    const t=amount(action?.reach);
    if(!t || Math.abs(action.side)!==1)return 0;
    const {side}=action;
    const rub=amount(action.rub);
    const phase=Number.isFinite(action.stroke)?action.stroke*2*Math.PI:0;
    const prefix=side>0?'left':'right';
    const norm=key=>this.avatar.normalized(key);
    const node=part=>norm(prefix+part);
    const head=norm('head'),chest=norm('upperChest')??norm('chest');
    const upper=node('UpperArm'),lower=node('LowerArm'),hand=node('Hand');
    if(!head||!chest||!upper?.parent||!lower||!hand)return 0;
    const start=point(upper),oldElbow=point(lower),oldWrist=point(hand);
    const a=start.distanceTo(oldElbow),b=oldElbow.distanceTo(oldWrist);
    const bind=Math.sign(lower.position.x)*side;
    if(!bind||a<.025||b<.025)return 0;
    const middle=node('MiddleDistal');
    const size=middle?oldWrist.distanceTo(point(middle))/.132:b/.232;
    const minReach=Math.sqrt(a*a+b*b+2*a*b*Math.cos(2.58));
    const goal=contact(head,bind,action,rub,phase,MathUtils.clamp(size,.72,1.28),start,minReach);
    const torso=faceFrame(chest,bind);
    const pole=vector(.40*side,-1,.06).applyQuaternion(torso);
    const endElbow=elbowFor(start,goal.wrist,pole,a,b);
    if(!endElbow)return 0;

    // Use the final hinge plane to choose humeral roll. Transport the palm
    // back along the forearm, leaving only the flexion angle for the wrist.
    const humerus=endElbow.clone().sub(start);
    const forearm=goal.wrist.clone().sub(endElbow);
    const hinge=humerus.clone().cross(forearm);
    const rest=basis(lower.position,vector(0,-side,0));
    const upperGoal=basis(humerus,hinge).multiply(rest.invert());
    const lowerGoal=align(goal.hand.clone(),hand.position,forearm);
    const wristLocal=lowerGoal.clone().invert().multiply(goal.hand);

    // Lift off in front of the body, then fold in for the last few cm.
    // Blend the existing rotations for axial roll and solve the curved path
    // independently so the contact survives head tilts and different arms.
    const path=oldWrist.clone().lerp(goal.wrist,t);
    path.addScaledVector(vector(.06*side,-.04,.17).applyQuaternion(torso),4*t*(1-t));
    const bend=oldElbow.clone().lerp(endElbow,t).sub(start);
    const elbow=elbowFor(start,path,bend,a,b);
    if(!elbow)return 0;
    const upperWorld=rotation(upper).slerp(upperGoal,t);
    align(upperWorld,lower.position,elbow.clone().sub(start));
    const lowerWorld=upperWorld.clone().multiply(lower.quaternion.clone().slerp(upperGoal.invert().multiply(lowerGoal),t));
    align(lowerWorld,hand.position,path.sub(elbow));
    this.write(upper,rotation(upper.parent).invert().multiply(upperWorld));
    this.write(lower,upperWorld.invert().multiply(lowerWorld));
    this.write(hand,hand.quaternion.clone().slerp(wristLocal,t));

    // Leave a little space between the thumb and index. The outer fingers
    // curl a little more, softening the shape of the palm against the face.
    const curl=side*bind;
    for(const [i,digit] of ['Index','Middle','Ring','Little'].entries()){
      for(const [j,link] of ['Proximal','Intermediate','Distal'].entries()){
        const joint=node(digit+link);
        if(!joint)continue;
        const arc=[.11,.21,.10][j]+.026*i+.023*rub*Math.cos(phase-.32*i);
        const turn=new Quaternion().setFromAxisAngle(vector(0,0,1),-curl*arc);
        this.write(joint,joint.quaternion.clone().slerp(turn,t));
      }
    }
    const thumb=node('ThumbMetacarpal');
    if(thumb)this.write(thumb,thumb.quaternion.clone().multiply(
      new Quaternion().setFromAxisAngle(vector(0,1,0),side*.26*t)));
    this.avatar.syncBones();
    return t;
  }
}
