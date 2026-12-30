import express from 'express';
import {randomBytes,randomInt} from 'node:crypto';
import {resolve} from 'node:path';
import {Rooms} from './rooms.js';
import {Tickets,serveHls} from './hls.js';
import {validateId,MediaError} from './media.js';
import {expectedReasons} from './playback-diagnostics.js';
import {normalizeCapabilities,normalizeStrategy,probeNativePlayback} from './native-playback.js';
import {Library,libraryOffset} from './library.js';
import {Artwork} from './artwork.js';
import {MusicLibrary,musicOffset} from './music-library.js';
import {validInstanceId,verifyActivityInstance,HOST_GRACE} from './activity-launches.js';

const SESSION_TTL=8*3600e3;
const token=()=>randomBytes(32).toString('base64url');
function error(message,status=400){return Object.assign(new Error(message),{status});}
function validQuery(q){return String(q||'').trim().slice(0,120);}
function optionalTrack(value){if(value===undefined||value===null)return null;if(!Number.isSafeInteger(value)||value<0||value>65535)throw error('Piste invalide.',400);return value;}
export function createApp({config,bot,jellyfin,navidrome,fetcher=fetch,clock=Date.now}) {
  const app=express();app.disable('x-powered-by');
  const rooms=new Rooms(clock),tickets=new Tickets(),sessions=new Map(),library=new Library(jellyfin),artwork=new Artwork(jellyfin,{navidrome}),musicLibrary=new MusicLibrary(navidrome);
  const musicArt=req=>id=>artwork.issueMusic(req.sessionId,id);
  const artFor=req=>(id,type,variant,tag)=>artwork.issue(req.sessionId,id,type,variant,tag);
  let totalAuth=0;
  const ACTIVE_TTL=45_000;
  function activeInRoom(key,user){
    const now=clock();
    for(const s of sessions.values())if(s.roomKey===key&&s.user===user&&s.expires>now&&now-s.lastSeen<ACTIVE_TTL&&bot.present(s.user,s.channel))return true;
    return false;
  }
  function claim(s,preferred=null){
    return rooms.claim(s.roomKey,s.user,host=>activeInRoom(s.roomKey,host),preferred);
  }
  function dropSession(id){
    const s=sessions.get(id);sessions.delete(id);tickets.revokeSession(id);artwork.revokeSession(id);
    if(s&&!activeInRoom(s.roomKey,s.user))rooms.release(s.roomKey,s.user);
  }
  app.use((req,res,next)=>{
    if(req.url.startsWith('/.proxy/'))req.url=req.url.slice(7);
    res.set('X-Content-Type-Options','nosniff');
    res.set('Referrer-Policy','no-referrer');
    res.set('X-Robots-Tag','noindex, nofollow, noarchive');
    next();
  });
  app.use(express.json({limit:'16kb'}));
  async function check(id) {
    const s=sessions.get(id);
    if(!s||s.expires<=clock()){if(s)dropSession(id);throw error('Session expirée : relance l’Activity.',401);}
    if(!bot.present(s.user,s.channel))throw error('Tu dois rester dans le salon vocal.',403);
    if(config.roleId && clock()-s.checkedAt>30000){await bot.authorized(s.user,s.channel);s.checkedAt=clock();}
    return s;
  }
  async function auth(req,res,next) {
    const id=req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]+)$/)?.[1];
    if(!id)throw error('Authentification requise.',401);
    req.session=await check(id);req.session.lastSeen=clock();req.sessionId=id;next();
  }
  app.get('/healthz',(_,res)=>res.json({ok:true,discord:bot.client.isReady()}));
  app.get('/api/config',(_,res)=>res.set('Cache-Control','no-store').json({clientId:config.clientId,cinema:config.cinema,music:config.music,names:config.names||{cinema:'Jellyfin',music:'Navidrome'}}));
  app.post('/api/token',async(req,res)=>{
    if(!config.cinema)throw error('Activity désactivée.',404);
    if(totalAuth>=15||sessions.size>=200)throw error('Trop de connexions.',429);
    const {code,channelId,guildId,instanceId}=req.body||{};
    if(typeof code!=='string'||code.length>500||!/^\d{17,20}$/.test(channelId||'')||guildId!==config.guildId)throw error('Ouvre l’Activity depuis le serveur vocal autorisé.',403);
    if(!validInstanceId(instanceId))throw error('Relance l’Activity pour obtenir un identifiant de séance.',400);
    totalAuth++;
    try {
      const exchange=await fetcher('https://discord.com/api/v10/oauth2/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:config.clientId,client_secret:config.secret,grant_type:'authorization_code',code}),signal:AbortSignal.timeout(12000),redirect:'error'});
      if(!exchange.ok)throw error('Autorisation Discord refusée. Relance l’Activity.',401);
      const data=await exchange.json();
      const who=await fetcher('https://discord.com/api/v10/users/@me',{headers:{Authorization:'Bearer '+data.access_token},signal:AbortSignal.timeout(12000),redirect:'error'});
      if(!who.ok)throw error('Identité Discord introuvable.',401);
      const user=await who.json();
      await bot.authorized(user.id,channelId);
      await verifyActivityInstance({fetcher,config,instanceId,user:user.id,channel:channelId});
      // Slash and button launches carry a server-verified instance ID. Wait for the
      // callback if a guest authenticates while Discord is still returning it.
      await bot.activityLaunches?.wait(channelId);
      const hint=bot.activityLaunches?.get(instanceId,channelId);
      const preferred=hint&&bot.present(hint.user,channelId)?{user:hint.user,grace:HOST_GRACE}:null;
      const id=token(),now=clock();
      const session={user:user.id,channel:channelId,roomKey:instanceId,expires:now+SESSION_TTL,lastSeen:now,checkedAt:now,playback:null};
      sessions.set(id,session);
      claim(session,preferred);
      res.set('Cache-Control','no-store').json({access_token:data.access_token,session:id});
    } finally {totalAuth--;}
  });
  app.use('/api',(_,res,next)=>{res.set('Cache-Control','private, no-store');next();});
  app.get('/api/movies',auth,async(req,res)=>{
    if(!config.cinema)throw error('Module désactivé.',404);
    res.json(await jellyfin.search(validQuery(req.query.q)));
  });
  app.get('/api/library',auth,async(req,res)=>{
    if(!config.cinema)throw error('Module désactivé.',404);
    res.json(await library.list(req.query.type,validQuery(req.query.q),libraryOffset(req.query.offset),{genre:req.query.genre,sort:req.query.sort,issue:artFor(req)}));
  });
  app.get('/api/library/home',auth,async(req,res)=>{
    if(!config.cinema)throw error('Module désactivé.',404);
    res.json(await library.home(artFor(req)));
  });
  app.get('/api/library/genres',auth,async(req,res)=>{
    if(!config.cinema)throw error('Module désactivé.',404);
    res.json(await library.genres(req.query.type||'all'));
  });
  app.get('/api/library/saved',auth,async(req,res)=>{
    if(!config.cinema)throw error('Module désactivé.',404);
    res.json(await library.saved(req.query.ids||'',artFor(req)));
  });
  app.get('/api/library/series/:series/seasons',auth,async(req,res)=>{
    if(!config.cinema)throw error('Module désactivé.',404);
    res.json(await library.seasons(req.params.series));
  });
  app.get('/api/library/series/:series/seasons/:season/episodes',auth,async(req,res)=>{
    if(!config.cinema)throw error('Module désactivé.',404);
    res.json(await library.episodes(req.params.series,req.params.season,libraryOffset(req.query.offset),artFor(req)));
  });
  app.get('/api/art/:ticket',async(req,res)=>{
    const entry=artwork.get(req.params.ticket);
    if(entry&&(entry.source==='music'?!config.music:!config.cinema))throw error('Module désactivé.',404);
    if(!entry)throw error('Image indisponible.',404);
    await check(entry.session);
    const image=await artwork.load(entry);
    await check(entry.session);
    if(!artwork.get(req.params.ticket))throw error('Image indisponible.',404);
    res.set('Cache-Control','private, no-store').type(image.mime).send(image.bytes);
  });
  app.get('/api/room',auth,(req,res)=>{
    const s=req.session;
    claim(s);
    res.json(rooms.snapshot(s.roomKey,s.user));
  });
  app.post('/api/room/select',auth,async(req,res)=>{
    const s=req.session;
    claim(s);rooms.assertHost(s.roomKey,s.user);
    const item=jellyfin.item(await jellyfin.getItem(validateId(req.body?.id)));
    rooms.select(s.roomKey,s.user,item);
    res.json(rooms.snapshot(s.roomKey,s.user));
  });
  app.post('/api/room/ready',auth,(req,res)=>{
    const s=req.session;
    claim(s);rooms.ready(s.roomKey,s.user,req.body?.mediaVersion);
    res.json(rooms.snapshot(s.roomKey,s.user));
  });
  app.post('/api/room/control',auth,(req,res)=>{
    const s=req.session;
    claim(s);rooms.control(s.roomKey,s.user,req.body?.action,req.body?.position);
    res.json(rooms.snapshot(s.roomKey,s.user));
  });
  app.get('/api/room/tracks',auth,async(req,res)=>{
    const s=req.session,r=rooms.get(s.roomKey),version=r.mediaVersion;
    if(!r.item||version!==req.query.mediaVersion)throw error('Vidéo modifiée.',409);
    const tracks=await jellyfin.tracks(r.item.id);
    if(rooms.get(s.roomKey).mediaVersion!==version)throw error('Vidéo modifiée.',409);
    res.json(tracks);
  });
  app.post('/api/room/stream',auth,async(req,res)=>{
    const s=req.session,r=rooms.get(s.roomKey),version=r.mediaVersion;
    if(!r.item||version!==req.body?.mediaVersion)throw error('Vidéo modifiée.',409);
    const audioIndex=optionalTrack(req.body?.audioIndex),burnSubtitleIndex=optionalTrack(req.body?.burnSubtitleIndex);
    if(burnSubtitleIndex!==null)throw error('Sous-titres graphiques indisponibles : le mode natif interdit toute incrustation.',422);
    const capabilities=normalizeCapabilities(req.body?.capabilities),strategy=normalizeStrategy(req.body?.strategy);
    const key=JSON.stringify([audioIndex,burnSubtitleIndex,capabilities,strategy]);
    const sequence=s.streamSequence=(s.streamSequence||0)+1;
    if(s.playback?.version!==version||s.playback.key!==key||!tickets.get(s.playback.ticket)) {
      const choice={audioIndex,burnSubtitleIndex,capabilities,strategy};
      const prepared=jellyfin.preparePlayback?await jellyfin.preparePlayback(r.item.id,choice):{url:await jellyfin.playback(r.item.id,choice),source:null,requested:null};
      const {url,source,requested}=prepared;
      const transport=prepared.transport==='direct'?'direct':'hls',extension=transport==='direct'&&['mp4','webm','mkv'].includes(prepared.extension)?prepared.extension:'m3u8';
      if(rooms.get(s.roomKey).mediaVersion!==version||s.streamSequence!==sequence)throw error('Vidéo modifiée.',409);
      tickets.revokeSession(req.sessionId);
      const mediaToken=tickets.issue(req.sessionId,version,url);
      s.playback={version,key,ticket:mediaToken,transport,extension,directServed:false,nativeCopy:transport==='hls'&&requested?.nativeVideoOnly===true,nativeBlocked:false,rootUrl:url,deviceId:url.searchParams.get('DeviceId'),source,requested,diagnosticCache:null,diagnosticPending:null};
    }
    if(s.playback.nativeBlocked)throw error('Jellyfin a signalé un réencodage vidéo : lecture bloquée.',422);
    res.json({url:'./media/'+s.playback.ticket+'.'+s.playback.extension,transport:s.playback.transport,copyAudio:s.playback.requested?.copyAudio!==false});
  });
  app.get('/api/room/diagnostics',auth,async(req,res)=>{
    const s=req.session,r=rooms.get(s.roomKey),p=s.playback;
    if(!p||r.mediaVersion!==req.query.mediaVersion||p.version!==r.mediaVersion||!tickets.get(p.ticket))throw error('Vidéo modifiée.',409);
    if(p.transport==='direct')return res.json({source:p.source,requested:p.requested,actual:p.directServed&&p.source?{...p.source,mode:'direct-play',fps:null,reasons:[]}:null,expectedReasons:[],transport:'Direct'});
    await probeNativePlayback(jellyfin,p,{maxAge:5000});
    if(s.playback!==p||rooms.get(s.roomKey).mediaVersion!==p.version)throw error('Vidéo modifiée.',409);
    res.json({source:p.source,requested:p.requested,actual:p.diagnosticCache?.actual??null,expectedReasons:expectedReasons(p.source,p.requested),transport:'HLS',nativeBlocked:p.nativeBlocked});
  });
  app.post('/api/room/subtitle',auth,async(req,res)=>{
    const s=req.session,r=rooms.get(s.roomKey),version=r.mediaVersion;
    if(!r.item||version!==req.body?.mediaVersion)throw error('Vidéo modifiée.',409);
    const index=optionalTrack(req.body?.index);
    if(index===null)throw error('Sous-titre invalide.',400);
    const url=await jellyfin.subtitle(r.item.id,index);
    if(rooms.get(s.roomKey).mediaVersion!==version)throw error('Vidéo modifiée.',409);
    const ticket=tickets.issue(req.sessionId,version,url);
    res.json({url:'./media/'+ticket+'.vtt'});
  });
  app.get('/api/media/:ticket',async(req,res)=>{
    req.params.ticket=req.params.ticket.replace(/\.(?:m3u8|vtt|mp4|webm|mkv)$/,'');
    await serveHls(req,res,{tickets,jellyfin,check,rooms});
  });
  app.get('/api/music/search',auth,async(req,res)=>{
    if(!config.music)throw error('Module musique désactivé.',404);
    const query=validQuery(req.query.q);res.json(query?(await navidrome.search(query)).map(track=>musicLibrary.track(track,musicArt(req))).filter(Boolean):[]);
  });
  app.get('/api/music/library/home',auth,async(req,res)=>{
    if(!config.music)throw error('Module musique désactivé.',404);
    res.json(await musicLibrary.home(musicArt(req)));
  });
  app.get('/api/music/library/genres',auth,async(req,res)=>{
    if(!config.music)throw error('Module musique désactivé.',404);
    res.json(await musicLibrary.genres());
  });
  app.get('/api/music/library',auth,async(req,res)=>{
    if(!config.music)throw error('Module musique désactivé.',404);
    res.json(await musicLibrary.list(req.query.type,{q:validQuery(req.query.q),offset:musicOffset(req.query.offset),genre:validQuery(req.query.genre),sort:req.query.sort,issue:musicArt(req)}));
  });
  app.get('/api/music/library/:kind/:id',auth,async(req,res)=>{
    if(!config.music)throw error('Module musique désactivé.',404);
    res.json(await musicLibrary.details(req.params.kind,req.params.id,musicOffset(req.query.offset),musicArt(req)));
  });
  app.get('/api/music/state',auth,(req,res)=>{
    if(!config.music)throw error('Module musique désactivé.',404);
    res.json(musicLibrary.state(bot.snapshot(req.session.channel,200),musicArt(req)));
  });
  app.post('/api/music/add',auth,async(req,res)=>{
    if(!config.music)throw error('Module musique désactivé.',404);
    const tracks=await musicLibrary.enqueue(req.body?.kind??'song',req.body?.id);
    if(req.body?.shuffle===true)for(let i=tracks.length-1;i>0;i--){const j=randomInt(i+1);[tracks[i],tracks[j]]=[tracks[j],tracks[i]];}
    await bot.enqueue(req.session.user,req.session.channel,tracks);res.json({ok:true,count:tracks.length});
  });
  app.post('/api/music/control',auth,async(req,res)=>{
    if(!config.music)throw error('Module musique désactivé.',404);
    await bot.control(req.session.user,req.session.channel,req.body?.action);res.json({ok:true});
  });
  app.post('/api/logout',auth,(req,res)=>{dropSession(req.sessionId);res.json({ok:true});});
  app.use('/api',(_req,res)=>res.status(404).json({error:'Route inconnue.'}));
  app.use(express.static(resolve('dist'),{index:'index.html',maxAge:0}));
  app.use((err,req,res,next)=>{
    if(res.headersSent)return next(err);
    const status=Number(err.status)||500;
    if(status>=500)console.warn('Erreur de service HTTP',status);
    res.status(status>=400&&status<=599?status:500).json({error:status>=500?'Service indisponible.':err.type==='entity.parse.failed'?'Requête invalide.':err.status?err.message:'Requête invalide.'});
  });
  const timer=setInterval(()=>{
    for(const [id,s] of sessions)if(s.expires<=clock()||clock()-s.lastSeen>600000||!bot.present(s.user,s.channel))dropSession(id);
    rooms.sweep(new Set([...sessions.values()].map(s=>s.roomKey)));
    bot.activityLaunches?.sweep();tickets.sweep();artwork.sweep();
  },60000);timer.unref();
  return {app,rooms,tickets,close:()=>clearInterval(timer)};
}
