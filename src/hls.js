import {randomBytes} from 'node:crypto';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {MediaError} from './media.js';
import {filterNativeManifest,pinNativeCopyUrl,probeNativePlayback} from './native-playback.js';

export function rewriteManifest(text, base, issue) {
  const origin=base.origin;
  const resolve=(name)=>{
    const target=new URL(name,base);
    if(target.origin!==origin || target.username || target.password || /%(?:2f|5c|25)|\\/i.test(target.pathname)) throw new MediaError('Référence HLS externe refusée');
    const marker=base.pathname.toLowerCase().indexOf('/videos/');
    const prefix=marker>=0?base.pathname.slice(0,marker+8).toLowerCase():'/videos/';
    const item=base.pathname.slice(prefix.length).split('/')[0].toLowerCase();
    if(!target.pathname.toLowerCase().startsWith(prefix+item+'/')) throw new MediaError('Chemin HLS inattendu');
    for(const key of [...target.searchParams.keys()]) if(['api_key','apikey','token','x-emby-token','access_token','authorization','x-emby-authorization','x-mediabrowser-authorization','x-mediabrowser-token'].includes(key.toLowerCase())) target.searchParams.delete(key);
    return issue(target);
  };
  return text.split(/\r?\n/).map(line=>{
    line=line.trim();
    if(!line) return line;
    if(line.startsWith('#')) {
      // Drop non-HLS comments, which can contain internal addresses or transcoder paths.
      if(!/^#(?:EXTM3U|EXTINF:|EXT-X-)/.test(line))return '';
      if(/^#EXT-X-(?:SESSION-DATA|DEFINE|DATERANGE):/.test(line))return '';
      if(line.startsWith('#EXTINF:'))line=line.split(',')[0]+',';
      const rewritten=line.replace(/URI="([^"]+)"/g,(_,uri)=>'URI="'+resolve(uri)+'"');
      // Fail closed rather than forwarding an unfamiliar tag containing an upstream URL or credential.
      if(/(?:https?:\/\/|\b(?:api_key|apikey|access_token|x-emby-token|token)=|\bURI=(?!"))/i.test(rewritten))throw new MediaError('Référence HLS non prise en charge');
      return rewritten;
    }
    return resolve(line.trim());
  }).join('\n');
}
export class Tickets {
  constructor({clock=Date.now,max=60000,ttl=6*3600e3}={}) {
    this.clock=clock;this.max=max;this.ttl=ttl;this.data=new Map();this.lookup=new Map();
  }
  issue(session,version,url) {
    const key=[session,version,url.href].join('|');
    const previous=this.lookup.get(key);
    if(previous && this.get(previous)) return previous;
    if(this.data.size>=this.max) this.sweep();
    if(this.data.size>=this.max) throw new MediaError('Trop de flux actifs',503);
    const ticket=randomBytes(24).toString('base64url');
    this.data.set(ticket,{session,version,url,key,expires:this.clock()+this.ttl});
    this.lookup.set(key,ticket);return ticket;
  }
  get(ticket) {
    const entry=this.data.get(ticket);
    if(entry && entry.expires>this.clock()) return entry;
    if(entry) this.remove(ticket,entry);
    return null;
  }
  remove(ticket,entry) {this.data.delete(ticket);if(this.lookup.get(entry.key)===ticket)this.lookup.delete(entry.key);}
  sweep(){for(const [ticket,entry] of this.data)if(entry.expires<=this.clock())this.remove(ticket,entry);}
  revokeSession(session){for(const [ticket,entry] of this.data)if(entry.session===session)this.remove(ticket,entry);}
}
export async function serveHls(req,res,{tickets,jellyfin,check,rooms}) {
  const entry=tickets.get(req.params.ticket);
  if(!entry) throw new MediaError('Flux expiré',404);
  const session=await check(entry.session);
  if(rooms.get(session.roomKey??session.channel).mediaVersion!==entry.version) throw new MediaError('Flux remplacé',410);
  const direct=session.playback?.ticket===req.params.ticket&&session.playback.transport==='direct';
  const playback=direct?session.playback:null;
  const subtitles=/\/Subtitles\/\d+\/0\/Stream\.vtt$/i.test(entry.url.pathname);
  const native=session.playback?.version===entry.version&&session.playback.nativeCopy&&!subtitles?session.playback:null;
  if(native?.nativeBlocked)throw new MediaError('Réencodage vidéo détecté : lecture bloquée',422);
  const range=req.headers.range;
  if(range&&(typeof range!=='string'||!/^bytes=(?:\d+-\d*|-\d+)$/.test(range)||range.length>80))throw new MediaError('Plage invalide',416);
  const abort=new AbortController();
  const closed=()=>abort.abort();
  res.once('close',closed);
  let monitor=null,checking=false;
  monitor=setInterval(async()=>{if(checking)return;checking=true;try{await check(entry.session);if(rooms.get(session.roomKey??session.channel).mediaVersion!==entry.version||(direct&&session.playback!==playback)||!tickets.get(req.params.ticket))throw new Error('Flux remplacé');}catch{abort.abort();res.destroy();}finally{checking=false;}},5000);monitor.unref?.();
  try {
    const deviceId=session.playback?.version===entry.version?session.playback.deviceId:undefined;
    const r=await jellyfin.request(entry.url,{signal:abort.signal,deviceId,...(direct&&req.method==='HEAD'?{method:'HEAD'}:{}),headers:{...(range?{Range:range}:{}),'Accept-Encoding':'identity'}});
    try{await check(entry.session);}catch(e){await r.body?.cancel();throw e;}
    const type=r.headers.get('content-type')||'application/octet-stream';
    res.set('Cache-Control','private, no-store');
    if(/\/Subtitles\/\d+\/0\/Stream\.vtt$/i.test(entry.url.pathname)) {
      // Only a bounded, valid WebVTT document can leave this endpoint; no upstream error body is forwarded.
      if(!r.body||Number(r.headers.get('content-length'))>4*1024*1024){await r.body?.cancel();throw new MediaError('Sous-titre trop volumineux');}
      const reader=r.body.getReader(),chunks=[];let total=0;
      try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.length;if(total>4*1024*1024){await reader.cancel();throw new MediaError('Sous-titre trop volumineux');}chunks.push(Buffer.from(value));}}finally{reader.releaseLock();}
      const vtt=Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/,'');
      if(!/^WEBVTT(?:[ \t].*)?(?:\r?\n|$)/.test(vtt))throw new MediaError('Sous-titre indisponible');
      const cleaned=vtt.split(/\r?\n\r?\n/).filter(block=>!/^\s*(?:NOTE(?:[ \t]|\r?\n|$)|STYLE(?:\r?\n|$))/.test(block)).join('\n\n');
      return res.type('text/vtt').send(cleaned);
    }
    if(direct){
      const allowed={'mp4':['video/mp4','application/mp4','application/octet-stream'],'webm':['video/webm','application/octet-stream'],'mkv':['video/x-matroska','video/matroska','application/octet-stream']};
      const mime=type.split(';')[0].trim().toLowerCase();
      if(!allowed[playback.extension]?.includes(mime)||r.status!==200&&r.status!==206){await r.body?.cancel();throw new MediaError('Réponse directe inattendue');}
      if(range&&r.status!==206){await r.body?.cancel();throw new MediaError('Lecture directe : plages non supportées',502);}
      res.status(r.status).type({'mp4':'video/mp4','webm':'video/webm','mkv':'video/x-matroska'}[playback.extension]);
      for(const name of ['content-length','content-range','accept-ranges']){const value=r.headers.get(name);if(value&&!(name==='content-length'&&r.headers.has('content-encoding')))res.set(name,value);}
      if(req.method==='HEAD'){await r.body?.cancel();return res.end();}
      playback.directServed=true;
      if(!r.body)return res.end();
      return await pipeline(Readable.fromWeb(r.body),res);
    }
    if(entry.url.pathname.endsWith('.m3u8') || /mpegurl/i.test(type)) {
      const manifest=await r.text();
      const filtered=native?filterNativeManifest(manifest,entry.url,native.rootUrl):manifest;
      const rewritten=rewriteManifest(filtered,entry.url,url=>{
        if(native)url=pinNativeCopyUrl(url,native.rootUrl);
        const ticket=tickets.issue(entry.session,entry.version,url);
        return './'+ticket+(url.pathname.endsWith('.m3u8')?'.m3u8':'');
      });
      return res.type('application/vnd.apple.mpegurl').send(rewritten);
    }
    if(!/^(?:video\/|audio\/|application\/(?:octet-stream|mp4)(?:;|$)|text\/vtt(?:;|$))/i.test(type)){await r.body?.cancel();throw new MediaError('Type de flux inattendu');}
    if(native)void probeNativePlayback(jellyfin,native);
    res.status(r.status).set('Content-Type',type);
    for(const name of ['content-length','content-range','accept-ranges']) {
      if(name==='content-length' && r.headers.has('content-encoding'))continue;
      const value=r.headers.get(name);if(value)res.set(name,value);
    }
    if(!r.body) return res.end();
    await pipeline(Readable.fromWeb(r.body),res);
  } finally {if(monitor)clearInterval(monitor);res.off('close',closed);}
}
