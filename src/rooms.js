import { randomBytes } from 'node:crypto';

export const positionAt = (state, now=Date.now()) => Math.max(0, Math.min(state.item?.duration || Infinity, state.position + (state.playing ? Math.max(0,now-state.updatedAt)/1000:0)));
export class Rooms {
  constructor(now=Date.now) { this.now=now; this.rooms=new Map(); }
  get(channel) {
    if(!this.rooms.has(channel)) this.rooms.set(channel,{host:null,hostReservedUntil:0,item:null,position:0,playing:false,autoplayPending:false,updatedAt:this.now(),revision:0,seekVersion:0,mediaVersion:null});
    return this.rooms.get(channel);
  }
  claim(channel,user,hostPresent,preferred=null) {
    const r=this.get(channel),now=this.now();
    const old=r.host;
    if(!r.host){
      r.host=preferred?.user||user;
      r.hostReservedUntil=preferred?.user&&preferred.user!==user?now+(preferred.grace||0):0;
    }else if(hostPresent(r.host)){
      // Once the launcher has authenticated, closing the Activity releases the role immediately.
      r.hostReservedUntil=0;
    }else if(now>=r.hostReservedUntil){
      r.host=user;r.hostReservedUntil=0;
    }
    if(old!==r.host)r.revision++;
    return r;
  }
  release(channel,user){
    const r=this.rooms.get(channel);
    if(r?.host===user)r.hostReservedUntil=0;
  }
  sweep(activeKeys){for(const key of this.rooms.keys())if(!activeKeys.has(key))this.rooms.delete(key);}
  assertHost(channel,user) {
    if(this.get(channel).host!==user) throw Object.assign(new Error('Seul l’organisateur peut contrôler la séance.'),{status:403});
  }
  select(channel,user,item) {
    this.assertHost(channel,user);
    const r=this.get(channel);
    Object.assign(r,{item,position:0,playing:false,autoplayPending:true,updatedAt:this.now(),revision:r.revision+1,mediaVersion:randomBytes(12).toString('hex')});
    return r;
  }
  ready(channel,user,mediaVersion) {
    this.assertHost(channel,user);
    const r=this.get(channel);
    if(!r.item||r.mediaVersion!==mediaVersion)throw Object.assign(new Error('Vidéo modifiée.'),{status:409});
    if(!r.autoplayPending)return r;
    Object.assign(r,{playing:true,autoplayPending:false,updatedAt:this.now(),revision:r.revision+1});
    return r;
  }
  control(channel,user,action,position) {
    this.assertHost(channel,user); const r=this.get(channel);
    if(!r.item) throw Object.assign(new Error('Choisis une vidéo.'),{status:400});
    const now=this.now(); let next=positionAt(r,now);
    if(action==='seek') {
      if(!Number.isFinite(position)||position<0) throw Object.assign(new Error('Position invalide.'),{status:400});
      next=Math.min(position,r.item.duration||position);r.seekVersion++;
    } else if(action==='play'){if(r.item.duration>0&&next>=r.item.duration){next=0;r.seekVersion++;}r.playing=true;r.autoplayPending=false;}
    else if(action==='pause'){r.playing=false;r.autoplayPending=false;}
    else throw Object.assign(new Error('Action inconnue.'),{status:400});
    Object.assign(r,{position:next,updatedAt:now,revision:r.revision+1});
    return r;
  }
  snapshot(channel,user) {
    const r=this.get(channel);
    const position=positionAt(r,this.now());
    if(r.playing&&r.item?.duration>0&&position>=r.item.duration){Object.assign(r,{position,playing:false,autoplayPending:false,updatedAt:this.now(),revision:r.revision+1});}
    return {item:r.item,host:r.host,canControl:r.host===user,waitingForHost:r.hostReservedUntil>this.now(),playing:r.playing,autoplayPending:r.autoplayPending,position,revision:r.revision,seekVersion:r.seekVersion,mediaVersion:r.mediaVersion};
  }
}
