import {randomBytes} from 'node:crypto';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {musicQueue,addTracks,finishTrack,previousTrack,editQueue,validRepeat} from './music-queue.js';

const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const ticketId=()=>randomBytes(24).toString('base64url');
const safeAudio=new Set(['audio/mpeg','audio/mp3','audio/mp4','audio/x-m4a','audio/aac','audio/flac','audio/x-flac','audio/ogg','audio/opus','audio/webm','audio/wav','audio/x-wav','audio/vnd.wave','audio/aiff','audio/x-aiff','application/ogg']);

// One isolated queue and one revocable playback capability per authenticated
// private Activity session. The voice bot and the other sessions are never used.
export class PersonalMusic{
  constructor(session,tickets){
    this.session=session;this.tickets=tickets;Object.assign(this,musicQueue());
    this.ticket=null;this.format='raw';this.status='idle';this.position=0;
  }
  revoke(){if(this.ticket)this.tickets.delete(this.ticket);this.ticket=null;}
  issue(format='raw'){
    this.revoke();this.format=format;this.ticket=ticketId();
    this.tickets.set(this.ticket,{session:this.session,trackId:this.current.id,format});
  }
  advance(){
    this.revoke();this.current=this.queue.shift()||null;this.position=0;
    this.status=this.current?'playing':'idle';
    if(this.current)this.issue();
  }
  add(tracks,mode){
    if(addTracks(this,tracks,mode)||!this.current)this.advance();
  }
  control(action,{mode,queueId,position,playbackId}={}){
    if(action==='stop'){this.revoke();Object.assign(this,musicQueue());this.status='idle';this.position=0;return;}
    if(action==='ended'||action==='failed'){
      // An old browser event must not skip the next song.
      if(!this.current||playbackId!==this.ticket)return;
      if(action==='failed'&&this.format==='raw'){this.position=0;this.issue('mp3');return;}
      if(action==='failed'){this.status='paused';this.revoke();return;} // do not loop through broken audio
      finishTrack(this,{natural:true});this.advance();return;
    }
    if(action==='resume'){
      if(!this.current)throw fail('Aucun titre à reprendre.');
      if(!this.ticket)this.issue('mp3');this.status='playing';return;
    }
    if(action==='pause'){if(this.current)this.status='paused';return;}
    if(action==='skip'){if(this.current){finishTrack(this);this.advance();}return;}
    if(action==='previous'){
      if(previousTrack(this,Number.isFinite(position)?Math.max(0,position):0)||!this.current)this.advance();return;
    }
    if(action==='repeat'){if(!validRepeat(mode))throw fail('Mode de répétition invalide.');this.repeat=mode;return;}
    if(['shuffle','clear','queue_play','queue_next','queue_remove','queue_up','queue_down'].includes(action)){
      if(editQueue(this,action,queueId)||!this.current&&this.queue.length)this.advance();return;
    }
    throw fail('Commande inconnue.');
  }
  snapshot(){return {current:this.current,queue:this.queue,queueCount:this.queue.length,position:this.position,status:this.status,repeat:this.repeat,hasPrevious:!!this.history.length};}
  transport(){return {personal:true,playbackId:this.ticket,stream:this.ticket?'./audio/'+this.ticket:null,format:this.format,failed:!!this.current&&!this.ticket&&this.format==='mp3'};}
  close(){this.control('stop');}
}

// Browser audio cannot attach a Bearer header. An opaque capability is bound to
// the current track and session, rechecked before/after connecting and during
// any long transfer, and revoked on track change or Activity logout.
export async function servePersonalAudio(req,res,{tickets,check,navidrome}){
  const key=req.params.ticket;
  if(typeof key!=='string'||!/^[A-Za-z0-9_-]{32}$/.test(key))throw fail('Flux expiré.',404);
  const entry=tickets.get(key);if(!entry)throw fail('Flux expiré.',404);
  const verify=async()=>{
    const session=await check(entry.session,'music');
    if(!session.external||session.personalMusic?.ticket!==key||tickets.get(key)!==entry)throw fail('Flux remplacé.',410);
    return session;
  };
  await verify();
  const range=req.headers.range;
  if(range&&(typeof range!=='string'||range.length>80||!/^bytes=(?:\d+-\d*|-\d+)$/.test(range)))throw fail('Plage invalide.',416);
  const abort=new AbortController();let monitor,checking=false;
  const closed=()=>abort.abort();res.once('close',closed);
  const timeout=setTimeout(()=>abort.abort(),15000);
  try{
    monitor=setInterval(async()=>{if(checking)return;checking=true;try{await verify();}catch{abort.abort();res.destroy();}finally{checking=false;}},5000);monitor.unref?.();
    const upstream=await navidrome.personalStream(entry.trackId,{format:entry.format,range,signal:abort.signal});
    clearTimeout(timeout);
    try{await verify();}catch(e){await upstream.body?.cancel();throw e;}
    const mime=(upstream.headers.get('content-type')||'').split(';')[0].trim().toLowerCase();
    if(!['','identity'].includes(upstream.headers.get('content-encoding')||'')||!safeAudio.has(mime)||![200,206].includes(upstream.status)||!upstream.body){await upstream.body?.cancel();throw fail('Format audio indisponible.',502);}
    const contentRange=upstream.headers.get('content-range');
    if(upstream.status===206&&(!contentRange||!/^bytes \d+-\d+\/(?:\d+|\*)$/.test(contentRange))){await upstream.body.cancel();throw fail('Plage audio invalide.',502);}
    res.status(upstream.status).set({'Content-Type':mime,'Cache-Control':'private, no-store','Content-Disposition':'inline'});
    if(contentRange&&upstream.status===206)res.set('Content-Range',contentRange);
    const length=upstream.headers.get('content-length');if(length&&/^\d+$/.test(length))res.set('Content-Length',length);
    if(upstream.headers.get('accept-ranges')==='bytes'||upstream.status===206)res.set('Accept-Ranges','bytes');
    if(req.method==='HEAD'){await upstream.body.cancel();return res.end();}
    await pipeline(Readable.fromWeb(upstream.body),res);
  }finally{clearTimeout(timeout);clearInterval(monitor);res.off('close',closed);abort.abort();}
}
