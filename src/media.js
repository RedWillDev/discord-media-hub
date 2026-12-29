import { createHash, randomBytes } from 'node:crypto';
import {playbackPlan} from './native-playback.js';
import {describeSource,sanitizeTranscoding} from './playback-diagnostics.js';

export class MediaError extends Error {
  constructor(message, status = 502) { super(message); this.status = status; }
}
const safeId = /^[a-zA-Z0-9_-]{1,64}$/;
export function validateId(id) {
  if (typeof id !== 'string' || !safeId.test(id)) throw new MediaError('Identifiant invalide', 400);
  return id;
}
export async function fetchChecked(url, options = {}, fetcher = fetch) {
  const response = await fetcher(url, {redirect:'error', signal:AbortSignal.timeout(20000), ...options});
  if (!response.ok) throw new MediaError('Le serveur média a refusé la requête');
  return response;
}
export class Navidrome {
  constructor(config, fetcher = fetch) {
    this.config = config; this.fetcher = fetcher;
    if (!config.apiKey && (!config.username || !config.password)) throw new Error('Configure NAVIDROME_API_KEY ou NAVIDROME_USER/NAVIDROME_PASSWORD');
  }
  endpoint(name, params = {}) {
    const {url,apiKey,username,password} = this.config;
    const target = new URL(url + '/rest/' + name);
    const auth = apiKey ? {apiKey} : (() => {
      const s = randomBytes(12).toString('hex');
      return {u:username,s,t:createHash('md5').update(password+s).digest('hex')};
    })();
    target.search = new URLSearchParams({v:'1.16.1',c:'discord-media-hub',f:'json',...auth,...params});
    return target;
  }
  async json(name, params) {
    const r = await fetchChecked(this.endpoint(name,params),{},this.fetcher);
    const data = (await r.json())['subsonic-response'];
    if (data?.status !== 'ok') throw new MediaError('Navidrome : requête refusée');
    return data;
  }
  async search(query) {
    const data = await this.json('search3',{query,songCount:'20',artistCount:'0',albumCount:'0'});
    return (data.searchResult3?.song || []).map(this.track);
  }
  track(s) {
    return {id:validateId(s.id), title:String(s.title||'Sans titre'), artist:String(s.artist||''), album:String(s.album||''), duration:Number(s.duration||0), ...(typeof s.coverArt==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(s.coverArt)?{coverArt:s.coverArt}:{})};
  }
  async album(query) {
    const data=await this.json('search3',{query,songCount:'0',artistCount:'0',albumCount:'1'});
    const item=data.searchResult3?.album?.[0];
    if(!item) return [];
    return ((await this.json('getAlbum',{id:item.id})).album?.song || []).map(this.track);
  }
  async playlist(query) {
    const data=await this.json('getPlaylists');
    const item=data.playlists?.playlist?.find(p=>p.name.toLowerCase().includes(query.toLowerCase()));
    if(!item) return [];
    return ((await this.json('getPlaylist',{id:item.id})).playlist?.entry || []).map(this.track);
  }
  async random() {
    return ((await this.json('getRandomSongs',{size:'15'})).randomSongs?.song || []).map(this.track);
  }
  async song(id) {
    return this.track((await this.json('getSong',{id:validateId(id)})).song);
  }
  async cover(track) {
    const id=track.coverArt||validateId(track.id);
    if(!/^[a-zA-Z0-9_-]{1,128}$/.test(id))return null;
    const r=await fetchChecked(this.endpoint('getCoverArt',{id,size:'320'}),{signal:AbortSignal.timeout(5000)},this.fetcher);
    const mime=r.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    const extension=({'image/jpeg':'jpg','image/png':'png','image/webp':'webp'})[mime];
    if(!extension||!r.body){await r.body?.cancel();return null;}
    const max=1024*1024;if(Number(r.headers.get('content-length'))>max){await r.body.cancel();return null;}
    const reader=r.body.getReader(),chunks=[];let total=0;
    try{while(true){const {done,value}=await reader.read();if(done)break;total+=value.length;if(total>max){await reader.cancel();return null;}chunks.push(Buffer.from(value));}}finally{reader.releaseLock();}
    const attachment=Buffer.concat(chunks);
    const valid=extension==='jpg'?attachment[0]===0xff&&attachment[1]===0xd8:extension==='png'?attachment.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):attachment.toString('ascii',0,4)==='RIFF'&&attachment.toString('ascii',8,12)==='WEBP';
    return valid?{attachment,name:'redify-cover.'+extension}:null;
  }
  async stream(id, signal) {
    return fetchChecked(this.endpoint('stream',{id:validateId(id),format:'raw'}),{signal},this.fetcher);
  }
}
const textSubtitleCodecs=new Set(['srt','subrip','ass','ssa','vtt','webvtt','text','mov_text','ttml','smi','sami']);
const trackIndex=value=>Number.isSafeInteger(value)&&value>=0&&value<=65535;
const textSubtitle=stream=>stream.IsTextSubtitleStream===true||(stream.IsTextSubtitleStream!==false&&textSubtitleCodecs.has(String(stream.Codec||'').toLowerCase()));
function trackInfo(stream) {
  const language=/^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})?$/.test(stream.Language||'')?stream.Language:'und';
  const codec=String(stream.Codec||'').replace(/[^a-zA-Z0-9_.-]/g,'').slice(0,16).toUpperCase();
  const label=String(stream.DisplayTitle||stream.Title||'').replace(/https?:\/\/\S+/gi,'').replace(/[\r\n]+/g,' ').trim().slice(0,100);
  return {index:stream.Index,language,label:label||[language==='und'?'Piste '+stream.Index:language,codec].filter(Boolean).join(' · '),...(stream.IsForced?{forced:true}:{})};
}
function mediaSource(item) {
  const source=item.MediaSources?.[0];
  if(!source?.Id)throw new MediaError('Aucune source vidéo disponible');
  return {source,streams:(Array.isArray(source.MediaStreams)&&source.MediaStreams.length?source.MediaStreams:Array.isArray(item.MediaStreams)?item.MediaStreams:[]).filter(s=>s&&trackIndex(s.Index))};
}
export class Jellyfin {
  constructor(config, fetcher = fetch) {
    this.config=config; this.fetcher=fetcher; this.token=null; this.uid=null; this.loginPromise=null;
  }
  base(path) { return new URL(this.config.url + '/' + path.replace(/^\//,'')); }
  authorization(token,deviceId='discord-media-hub') {
    return 'MediaBrowser Client="Discord Media Hub", Device="Server", DeviceId="'+deviceId+'", Version="0.1.0"' + (token ? ', Token="'+token+'"' : '');
  }
  headers(token,deviceId) {return {Authorization:this.authorization(token,deviceId),'X-Emby-Token':token};}
  async login() {
    if(this.token&&this.uid) return;
    if(!this.loginPromise) this.loginPromise=(async()=>{
      if(this.config.apiKey){
        const token=this.config.apiKey;
        let user;
        if(this.config.userId){
          const response=await fetchChecked(this.base('Users/'+validateId(this.config.userId)),{headers:this.headers(token)},this.fetcher);
          user=await response.json();
          if(String(user?.Id).replaceAll('-','').toLowerCase()!==this.config.userId.replaceAll('-','').toLowerCase())throw new MediaError('Utilisateur Jellyfin introuvable. Vérifie JELLYFIN_USER_ID.');
        }else{
          const name=this.config.username?.toLowerCase();
          if(!name)throw new MediaError('Configure JELLYFIN_USER ou JELLYFIN_USER_ID avec la clé API.');
          const response=await fetchChecked(this.base('Users'),{headers:this.headers(token)},this.fetcher);
          const users=await response.json();
          const matches=Array.isArray(users)?users.filter(u=>typeof u.Name==='string'&&u.Name.toLowerCase()===name):[];
          if(matches.length!==1)throw new MediaError('Utilisateur Jellyfin introuvable. Vérifie JELLYFIN_USER.');
          user=matches[0];
        }
        if(!user?.Id||user.Policy?.IsDisabled||user.Policy?.EnableMediaPlayback===false)throw new MediaError('Le compte Jellyfin choisi ne peut pas lire les médias.');
        this.uid=validateId(user.Id);this.token=token;
        return;
      }
      const r=await fetchChecked(this.base('Users/AuthenticateByName'),{method:'POST',headers:{Authorization:this.authorization(),'Content-Type':'application/json'},body:JSON.stringify({Username:this.config.username,Pw:this.config.password})},this.fetcher);
      const data=await r.json();
      if(!data.AccessToken || !data.User?.Id) throw new MediaError('Authentification Jellyfin impossible');
      this.uid=validateId(data.User.Id);this.token=data.AccessToken;
    })().finally(()=>{this.loginPromise=null;});
    return this.loginPromise;
  }
  async request(url, options={}) {
    const target=new URL(url),base=this.base('');
    if(target.origin!==base.origin||!target.pathname.startsWith(base.pathname)||target.username||target.password||options.method&&options.method.toUpperCase()!=='GET'&&!(options.method.toUpperCase()==='HEAD'&&/\/Videos\/[a-zA-Z0-9_-]+\/stream$/i.test(target.pathname)&&target.searchParams.get('Static')==='true'))throw new MediaError('Requête média externe ou non autorisée.');
    // Only read requests to the configured Jellyfin host ever receive the token.
    await this.login();
    const {deviceId,...requestOptions}=options;
    const device=typeof deviceId==='string'&&/^discord-media-hub-[a-f0-9]{24}$/.test(deviceId)?deviceId:undefined;
    const send=()=>this.fetcher(target,{signal:AbortSignal.timeout(30000),...requestOptions,redirect:'error',headers:{...options.headers,...this.headers(this.token,device)}});
    let r=await send();
    if(r.status===401&&!this.config.apiKey) {
      await r.body?.cancel(); this.token=null;this.uid=null; await this.login(); r=await send();
    }
    if(!r.ok) {await r.body?.cancel(); throw new MediaError('Jellyfin : requête refusée ('+r.status+')',r.status===404?404:502);}
    return r;
  }
  async search(query) {
    await this.login();
    const url=this.base('Items');
    url.search=new URLSearchParams({UserId:this.uid,Recursive:'true',IncludeItemTypes:'Movie,Episode',SearchTerm:query||'',Limit:'40',SortBy:query?'SortName':'DateCreated',SortOrder:query?'Ascending':'Descending',Fields:'ProductionYear,RunTimeTicks'});
    const data=await (await this.request(url)).json();
    return (data.Items||[]).map(this.item);
  }
  item(item) {
    if(!item || !['Movie','Episode'].includes(item.Type)) throw new MediaError('Vidéo indisponible',404);
    return {id:validateId(item.Id),title:item.Type==='Episode'?[item.SeriesName,item.Name].filter(Boolean).join(' — '):item.Name,year:item.ProductionYear||null,duration:(item.RunTimeTicks||0)/1e7};
  }
  async getItem(id) {
    await this.login();
    id=validateId(id);
    if(this.config.apiKey){
      // A server-wide key must not turn a client-supplied item ID into unrestricted access.
      // Query from the selected user's library root before fetching playback details.
      const list=this.base('Items');
      list.search=new URLSearchParams({UserId:this.uid,Ids:id,Recursive:'true',IncludeItemTypes:'Movie,Episode',Limit:'1'});
      const {Items}=await (await this.request(list)).json();
      const canonical=value=>String(value).replaceAll('-','').toLowerCase();
      if(!Array.isArray(Items)||!Items.some(item=>canonical(item.Id)===canonical(id)&&['Movie','Episode'].includes(item.Type)))throw new MediaError('Vidéo indisponible',404);
    }
    const item=this.config.apiKey?this.base('Items/'+id):this.base('Users/'+this.uid+'/Items/'+id);
    if(this.config.apiKey)item.searchParams.set('UserId',this.uid);
    return (await this.request(item)).json();
  }
  async tracks(id) {
    const item=await this.getItem(validateId(id));this.item(item);
    const {source,streams}=mediaSource(item);
    const audio=streams.filter(s=>s.Type==='Audio').map(trackInfo);
    const subtitles=streams.filter(s=>s.Type==='Subtitle').map(s=>({...trackInfo(s),method:textSubtitle(s)?'text':'burn'}));
    const defaultAudio=audio.find(s=>s.index===source.DefaultAudioStreamIndex)?.index??audio[0]?.index??null;
    return {audio,subtitles,defaultAudio};
  }
  async subtitle(id,index) {
    id=validateId(id);
    const item=await this.getItem(id);this.item(item);
    const {source,streams}=mediaSource(item);
    if(!trackIndex(index)||!streams.some(s=>s.Index===index&&s.Type==='Subtitle'&&textSubtitle(s)))throw new MediaError('Sous-titre texte indisponible',400);
    return this.base('Videos/'+id+'/'+validateId(source.Id)+'/Subtitles/'+index+'/0/Stream.vtt');
  }
  async playback(id,options={}) {return (await this.preparePlayback(id,options)).url;}
  async preparePlayback(id,{audioIndex=null,burnSubtitleIndex=null,capabilities=null,strategy='auto'}={}) {
    id=validateId(id);
    const item=await this.getItem(id);
    this.item(item);
    const {source,streams}=mediaSource(item);
    if(audioIndex!==null&&(!trackIndex(audioIndex)||!streams.some(s=>s.Index===audioIndex&&s.Type==='Audio')))throw new MediaError('Piste audio indisponible',400);
    if(burnSubtitleIndex!==null&&(!trackIndex(burnSubtitleIndex)||!streams.some(s=>s.Index===burnSubtitleIndex&&s.Type==='Subtitle'&&!textSubtitle(s))))throw new MediaError('Sous-titre à incruster indisponible',400);
    const audio=audioIndex??source.DefaultAudioStreamIndex??streams.find(s=>s.Type==='Audio')?.Index;
    const plan=playbackPlan({source,streams,audioIndex:audio,burnSubtitles:burnSubtitleIndex!==null,capabilities,strategy,maxBitrate:this.config.maxBitrate});
    const url=this.base('Videos/'+id+(plan.transport==='direct'?'/stream':'/master.m3u8'));
    url.search=new URLSearchParams({UserId:this.uid,DeviceId:'discord-media-hub-'+randomBytes(12).toString('hex'),MediaSourceId:validateId(source.Id),PlaySessionId:randomBytes(16).toString('hex')});
    if(plan.transport==='direct'){
      url.searchParams.set('Static','true');url.searchParams.set('Container',plan.extension);
    }else{
      const options={VideoCodec:plan.videoCodec,AudioCodec:plan.audioCodec,SegmentContainer:plan.segmentContainer,MinSegments:'1',BreakOnNonKeyFrames:'false',RequireAvc:'false',EnableAutoStreamCopy:'true',AllowVideoStreamCopy:String(plan.copyVideo),AllowAudioStreamCopy:String(plan.copyAudio),EnableAdaptiveBitrateStreaming:'false'};
      if(plan.maxBitrate!==null)options.VideoBitrate=String(plan.maxBitrate);
      // Request the source dimensions when conversion is actually required. Never downscale to 720p.
      const original=describeSource(source,streams,audio);
      if(!plan.copyVideo&&original.width>0&&original.height>0){options.Width=String(original.width);options.Height=String(original.height);}
      if(!plan.copyAudio){options.AudioBitrate='192000';options.TranscodingMaxAudioChannels='2';}
      if(trackIndex(audio))options.AudioStreamIndex=String(audio);
      if(burnSubtitleIndex!==null){options.SubtitleStreamIndex=String(burnSubtitleIndex);options.SubtitleMethod='Encode';options.AllowVideoStreamCopy='false';}
      for(const [key,value] of Object.entries(options))url.searchParams.set(key,value);
    }
    return {url,transport:plan.transport,extension:plan.extension,source:describeSource(source,streams,audio),requested:{maxBitrate:plan.maxBitrate,maxWidth:null,maxHeight:null,videoCodec:plan.videoCodec,audioCodec:plan.audioCodec,copyVideo:plan.copyVideo,copyAudio:plan.copyAudio,burnSubtitles:burnSubtitleIndex!==null}};
  }
  async transcodingInfo(deviceId){
    if(typeof deviceId!=='string'||!/^discord-media-hub-[a-f0-9]{24}$/.test(deviceId))return null;
    const url=this.base('Sessions');url.searchParams.set('deviceId',deviceId);
    try{
      const data=await (await this.request(url,{signal:AbortSignal.timeout(3000)})).json();
      // No matching device (or no active report) is NOT evidence of direct play.
      const matches=Array.isArray(data)?data.filter(s=>s?.DeviceId===deviceId):[];
      return matches.length===1?sanitizeTranscoding(matches[0].TranscodingInfo):null;
    }catch{return null;}
  }
}
