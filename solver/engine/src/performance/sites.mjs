export const onHand = (part,zone) => part?.endsWith('Hand') &&
  (zone==null || zone==='palm' || zone==='fingers');
export const canPet = hit => hit?.part==='head' && (!hit.zone || hit.zone==='hair' || hit.zone==='forehead');
export const pokeSite = hit => canPet(hit) || (hit?.part?.endsWith('Shoulder') &&
  (hit.zone==null || hit.zone==='shoulder'));
const limb = hit => hit.part.match(/^(left|right)/)?.[0];
export const sameSite = (a,b) => !!a && !!b && (a.zone ?? a.part)===(b.zone ?? b.part) &&
  (a.zone!=='cheek' || a.side===b.side) &&
  (a.part===b.part || (!!a.zone && limb(a)===limb(b)));

// Only explicit, near grips may bypass the stroke recogniser. The paired
// zones share a physical handle while retaining a distinct surface sample.
export function directGripSite(part,zone){
  switch(zone){
    case 'shoulder':return part==='leftShoulder'||part==='rightShoulder';
    case 'upperArm':case 'forearm':return part==='leftElbow'||part==='rightElbow';
    case 'waist':case 'back':return part==='hips';
    case 'thigh':case 'shin':return part==='leftKnee'||part==='rightKnee';
    default:return false;
  }
}

// Display contacts can be more specific than physical grip handles.
// Cheek side is actor-relative (+1 left), independent of the touching hand.
export function directTouchSite(part,zone,side){
  switch(zone){
    case 'hair':case 'forehead':case 'chin':return part==='head';
    case 'cheek':return part==='head'&&(side===undefined||side===1||side===-1);
    case 'collar':case 'chest':return part==='chest';
    case 'belly':return part==='hips';
    case 'palm':return part==='leftHand'||part==='rightHand';
    default:return directGripSite(part,zone);
  }
}
