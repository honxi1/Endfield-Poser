import {PortraitMotion,portraitBlocked} from '../performance/portrait.mjs';

const ease=t=>t*t*(3-2*t);

// Keep the original mesh hit and its evolving arm target inside the renderer.
export class Portrait {
  site=null;
  arm=null;
  playing=false;
  input(event,interaction,frame,view){
    const down=event.type==='down';
    const start=down && !interaction.press?(interaction.contacts?.length??0):null;
    if(event.type==='move' && interaction.press?.zone==='cheek' &&
       Number.isFinite(event.peakX) && Number.isFinite(event.peakY))
      interaction.handle({...event,x:event.peakX,y:event.peakY},frame,view);
    interaction.handle(event,frame,view);
    // Only an accepted press takes ownership. A miss or duplicate down
    // must not displace a pending release or interrupt the captured patch.
    if(down){
      if(start!=null && interaction.press)this.pendingDown={accepted:true,start};
      else this.pendingDown??={accepted:false,start:0};
    }
  }
  request(tick,i,blocked){
    const events=[];
    const lost=tick.events.some(e=>e.type==='cancel'||e.type==='suspend');
    const down=this.pendingDown;
    this.pendingDown=null;
    const interrupt=!!tick.action || lost || (down?.accepted??tick.events.some(e=>e.type==='down'));
    if(interrupt)this.site=null;
    // Discard only superseded presentation events, before budgeting peaks.
    const pending=i.drainContacts();
    const first=lost?0:down?.start??0;
    for(let n=first;n<pending.length;n++){
      const e=pending[n];
      if(e.type==='down')this.site={side:e.side,anchor:e.anchor,patch:e.patch};
      if(e.type==='cancel')this.site=null;
      events.push({type:e.type,zone:e.zone,side:e.side,delta:e.delta,previewed:e.previewed});
    }
    const hoverSide=i.surface?.zone==='cheek'?i.surface.side:0;
    const comfort=!!i.press?.stroke && tick.now-i.press.stroke.time<190;
    return {events,interrupt,hoverSide,comfort,blocked:!!(blocked || lost || tick.action)};
  }
  layer(out,s,owner,prepared){
    const {dt}=s;
    // Standalone users can supply a precomputed layer. Never incline the
    // torso twice or serialize a mesh reference along with the response.
    if(!prepared){
      this.motion??=new PortraitMotion();
      const fx=this.motion.layer(out,s,owner);
      prepared={fx,playing:this.motion.playing,blocked:this.motion.blocked};
    }
    const {fx,playing,blocked=portraitBlocked(s,owner,out.pose)}=prepared;
    const site=fx && this.site?.side===fx.side?this.site:null;
    if(!fx)this.site=null;

    // On a second touch allow the previous hand to lower. A real constraint,
    // recovery or loss of input always wins immediately.
    if(blocked)this.arm=null;
    else if(site && fx.reach>0)this.arm={...site,reach:fx.reach,rub:fx.rub,stroke:fx.stroke};
    else if(this.arm && this.arm.reach>.01 && (!fx || fx.phase!=='lookBack')){
      const a=this.arm;
      a.initial??=a.reach;
      a.fade=Math.min(1,(a.fade??0)+dt/.24);
      a.reach=a.initial*(1-ease(a.fade));
      a.rub=0;
    }else this.arm=null;
    this.playing=!!this.arm || !!playing;
    if(!fx)return null;
    return {patch:site?.patch,side:fx.side,delta:fx.delta,squint:fx.squint};
  }
}
