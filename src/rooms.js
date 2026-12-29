import { randomBytes } from 'node:crypto';

export const positionAt = (state, now=Date.now()) => Math.max(0, Math.min(state.item?.duration || Infinity, state.position + (state.playing ? Math.max(0,now-state.updatedAt)/1000:0)));
export class Rooms {
  constructor(now=Date.now) { this.now=now; this.rooms=new Map(); }
  get(channel) {
    if(!this.rooms.has(channel)) this.rooms.set(channel,{host:null,item:null,position:0,playing:false,updatedAt:this.now(),revision:0,mediaVersion:null});
    return this.rooms.get(channel);
  }
  claim(channel,user,hostPresent) {
    const r=this.get(channel);
    if(!r.host || !hostPresent(r.host)) r.host=user;
    return r;
  }
  assertHost(channel,user) {
    if(this.get(channel).host!==user) throw Object.assign(new Error('Seul l’organisateur peut contrôler la séance.'),{status:403});
  }
  select(channel,user,item) {
    this.assertHost(channel,user);
    const r=this.get(channel);
    Object.assign(r,{item,position:0,playing:false,updatedAt:this.now(),revision:r.revision+1,mediaVersion:randomBytes(12).toString('hex')});
    return r;
  }
  control(channel,user,action,position) {
    this.assertHost(channel,user); const r=this.get(channel);
    if(!r.item) throw Object.assign(new Error('Choisis une vidéo.'),{status:400});
    const now=this.now(); let next=positionAt(r,now);
    if(action==='seek') {
      if(!Number.isFinite(position)||position<0) throw Object.assign(new Error('Position invalide.'),{status:400});
      next=Math.min(position,r.item.duration||position);
    } else if(action==='play') r.playing=true;
    else if(action==='pause') r.playing=false;
    else throw Object.assign(new Error('Action inconnue.'),{status:400});
    Object.assign(r,{position:next,updatedAt:now,revision:r.revision+1});
    return r;
  }
  snapshot(channel,user) {
    const r=this.get(channel);
    return {item:r.item,host:r.host,canControl:r.host===user,playing:r.playing,position:positionAt(r,this.now()),revision:r.revision,mediaVersion:r.mediaVersion};
  }
}
