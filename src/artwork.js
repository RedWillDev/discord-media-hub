// Artwork is separate from media tickets: switching a movie never exposes or invalidates catalog URLs.
import {randomBytes} from 'node:crypto';
import {MediaError,validateId} from './media.js';
const sizes={poster:{maxWidth:'320',maxHeight:'480'},episode:{maxWidth:'424',maxHeight:'240'},backdrop:{maxWidth:'1440',maxHeight:'810'}};
const formats=new Set(['image/jpeg','image/png','image/webp']);
const MAX_IMAGE=2*1024*1024,MAX_CACHE=32*1024*1024,TICKET_TTL=8*3600e3,CACHE_TTL=5*60e3;
function validImage(bytes,mime){
  return mime==='image/jpeg'?bytes[0]===255&&bytes[1]===216:mime==='image/png'?bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP';
}
export class Artwork {
  constructor(jellyfin,{navidrome,clock=Date.now,maxTickets=24000,maxPerSession=1600,parallel=6,queueLimit=100}={}){
    Object.assign(this,{jellyfin,navidrome,clock,maxTickets,maxPerSession,parallel,queueLimit});
    this.tickets=new Map();this.bySession=new Map();this.cache=new Map();this.inflight=new Map();this.cacheBytes=0;this.active=0;this.queue=[];
  }
  issue(session,id,type,variant,tag){
    validateId(id);
    if(!['Primary','Backdrop','Thumb'].includes(type)||!Object.hasOwn(sizes,variant)||typeof tag!=='string'||! /^[a-zA-Z0-9._-]{1,128}$/.test(tag))return null;
    return this.issueEntry(session,{id,type,variant,tag,key:[id,type,variant,tag].join(':')});
  }
  issueMusic(session,id){
    if(!this.navidrome||typeof id!=='string'||! /^[a-zA-Z0-9_-]{1,128}$/.test(id))return null;
    return this.issueEntry(session,{id,source:'music',key:'music:'+id});
  }
  issueEntry(session,data){
    const {key}=data;
    let index=this.bySession.get(session);
    if(!index){index=new Map();this.bySession.set(session,index);}
    const existing=index.get(key),entry=this.tickets.get(existing);
    if(entry&&entry.expires>this.clock())return './art/'+existing;
    if(existing)this.remove(existing);
    while(index.size>=this.maxPerSession)this.remove(index.values().next().value);
    while(this.tickets.size>=this.maxTickets)this.remove(this.tickets.keys().next().value);
    // Eviction may have removed the empty session map.
    if(!this.bySession.has(session))this.bySession.set(session,index);
    const token=randomBytes(24).toString('base64url');
    this.tickets.set(token,{session,...data,expires:this.clock()+TICKET_TTL});index.set(key,token);
    return './art/'+token;
  }
  remove(token){const entry=this.tickets.get(token);if(!entry)return;this.tickets.delete(token);const index=this.bySession.get(entry.session);index?.delete(entry.key);if(index?.size===0)this.bySession.delete(entry.session);}
  revokeSession(session){for(const token of this.bySession.get(session)?.values()||[])this.remove(token);}
  get(token){if(typeof token!=='string'||! /^[A-Za-z0-9_-]{32}$/.test(token))return null;const entry=this.tickets.get(token);if(entry&&entry.expires>this.clock())return entry;if(entry)this.remove(token);return null;}
  dropCache(key){const entry=this.cache.get(key);if(!entry)return;this.cacheBytes-=entry.bytes.length;this.cache.delete(key);}
  sweep(){for(const [token,entry] of this.tickets)if(entry.expires<=this.clock())this.remove(token);for(const [key,entry] of this.cache)if(entry.expires<=this.clock())this.dropCache(key);}
  async slot(){
    if(this.active<this.parallel){this.active++;return;}
    if(this.queue.length>=this.queueLimit)throw new MediaError('Images temporairement indisponibles',503);
    await new Promise(resolve=>this.queue.push(resolve));
  }
  release(){const next=this.queue.shift();if(next)next();else this.active--;}
  async load(entry){
    const cached=this.cache.get(entry.key);
    if(cached&&cached.expires>this.clock()){this.cache.delete(entry.key);this.cache.set(entry.key,cached);return cached;}
    if(cached)this.dropCache(entry.key);
    if(this.inflight.has(entry.key))return this.inflight.get(entry.key);
    const task=(async()=>{
      await this.slot();
      try{
        let bytes,mime;
        if(entry.source==='music'){
          const cover=await this.navidrome.cover({coverArt:entry.id});
          bytes=cover?.attachment;
          mime=({'jpg':'image/jpeg','png':'image/png','webp':'image/webp'})[cover?.name?.split('.').pop()];
          if(!Buffer.isBuffer(bytes)||bytes.length>MAX_IMAGE||!formats.has(mime))throw new MediaError('Image indisponible',404);
        }else{
        const url=this.jellyfin.base('Items/'+entry.id+'/Images/'+entry.type);
        url.search=new URLSearchParams({...sizes[entry.variant],quality:entry.variant==='backdrop'?'76':'80',format:'Jpg',tag:entry.tag});
        const r=await this.jellyfin.request(url,{signal:AbortSignal.timeout(8000)});
        mime=(r.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
        if(!formats.has(mime)||!r.body||Number(r.headers.get('content-length'))>MAX_IMAGE){await r.body?.cancel();throw new MediaError('Image indisponible',404);}
        const reader=r.body.getReader(),chunks=[];let total=0;
        try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.length;if(total>MAX_IMAGE){await reader.cancel();throw new MediaError('Image trop volumineuse',404);}chunks.push(Buffer.from(value));}}finally{reader.releaseLock();}
        bytes=Buffer.concat(chunks);
        }
        if(!validImage(bytes,mime))throw new MediaError('Image indisponible',404);
        while(this.cacheBytes+bytes.length>MAX_CACHE&&this.cache.size)this.dropCache(this.cache.keys().next().value);
        const result={bytes,mime,expires:this.clock()+CACHE_TTL};this.cache.set(entry.key,result);this.cacheBytes+=bytes.length;return result;
      }finally{this.release();}
    })();
    this.inflight.set(entry.key,task);
    try{return await task;}finally{this.inflight.delete(entry.key);}
  }
}
