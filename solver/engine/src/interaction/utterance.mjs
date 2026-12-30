// SPDX-License-Identifier: AGPL-3.0-only
// The player owns progress. No interpolation from time, mouth pose or text length.
export function utterance(text){
  const chars=[...text];
  let status='waiting',count=0,known=true,stop=false;
  const live=()=>status==='waiting'||status==='speaking';
  return {
    playback(receipt){
      if(!live()||!receipt||typeof receipt!=='object'||Array.isArray(receipt))return false;
      const {count:n,started=false,done=false,interrupted=false}=receipt;
      if(![started,done,interrupted].every(b=>typeof b==='boolean')||
        (done&&(interrupted||n!==chars.length))||(started&&status!=='waiting')||
        (n===undefined&&!started&&!interrupted)||
        (n!==undefined&&(!Number.isSafeInteger(n)||n<count||n>chars.length)))return false;
      if(stop&&!interrupted&&!done)return false;
      if(n===count&&status==='speaking'&&!interrupted&&!done&&known)return false;
      if(n!==undefined)count=n;
      // A start with no aligned boundaries only proves that output began.
      if(started&&n===undefined)known=false;
      if(n!==undefined)known=true;
      status=interrupted?'interrupted':done?'completed':'speaking';
      return true;
    },
    requestStop(){
      if(stop||!live())return false;
      stop=true;
      if(status==='waiting')status='cancelled';
      return true;
    },
    cancel(){
      if(!live())return;
      status=status==='speaking'?'interrupted':'cancelled';
    },
    snapshot(){
      if(!known)return {status,spoken:'',remaining:'',known:false};
      return {status,spoken:chars.slice(0,count).join(''),remaining:chars.slice(count).join('')};
    },
    get stopping(){return stop&&live();},
    get playing(){return status==='speaking';}
  };
}
