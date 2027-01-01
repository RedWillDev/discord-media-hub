import express from 'express';
import {randomBytes} from 'node:crypto';
import {resolve} from 'node:path';
import {Rooms} from './rooms.js';
import {Tickets,serveHls} from './hls.js';
import {validateId,MediaError} from './media.js';
import {expectedReasons} from './playback-diagnostics.js';
import {normalizeCapabilities,normalizeStrategy,probeNativePlayback} from './native-playback.js';
import {Library,libraryOffset} from './library.js';
import {Artwork} from './artwork.js';
import {MusicLibrary,musicOffset} from './music-library.js';
import {validMode,shuffleTracks} from './music-queue.js';
import {PersonalMusic,servePersonalAudio} from './personal-music.js';
import {AccessPolicy,discordUserId} from './access-policy.js';
import {validInstanceId,verifyActivityInstance,HOST_GRACE} from './activity-launches.js';

const SESSION_TTL=8*3600e3;
const token=()=>randomBytes(32).toString('base64url');
function error(message,status=400){return Object.assign(new Error(message),{status});}
function validQuery(q){return String(q||'').trim().slice(0,120);}
function optionalTrack(value){if(value===undefined||value===null)return null;if(!Number.isSafeInteger(value)||value<0||value>65535)throw error('Piste invalide.',400);return value;}
export function createApp({config,bot,jellyfin,navidrome,fetcher=fetch,clock=Date.now,dmScheduler=null,access=bot.access||new AccessPolicy(null,config.guildId,config.adminUserId)}) {
  const app=express();app.disable('x-powered-by');
  const rooms=new Rooms(clock),tickets=new Tickets(),sessions=new Map(),audioTickets=new Map(),library=new Library(jellyfin),artwork=new Artwork(jellyfin,{navidrome}),musicLibrary=new MusicLibrary(navidrome);
  const musicArt=req=>id=>artwork.issueMusic(req.sessionId,id);
  const artFor=req=>(id,type,variant,tag)=>artwork.issue(req.sessionId,id,type,variant,tag);
  let totalAuth=0;
  const ACTIVE_TTL=45_000,EXTERNAL_ACTIVITY_TTL=15_000;
  const externalAllowed=s=>access.externalAllowed(s.user,s.guildId,s.channel)&&(!(config.roleId&&s.guildId===config.guildId)||access.isExempt(s.user));
  const sessionPresent=s=>s.external?externalAllowed(s)&&clock()-s.activityVerifiedAt<EXTERNAL_ACTIVITY_TTL:bot.present(s.user,s.channel);
  const rolesAllow=s=>access.isExempt(s.user)||(!s.rolesDirty&&s.roleAllowed!==false);
  function activeInRoom(key,user){
    const now=clock();
    for(const s of sessions.values())if(s.roomKey===key&&s.user===user&&s.expires>now&&now-s.lastSeen<ACTIVE_TTL&&rolesAllow(s)&&access.allowed(s.user,'cinema',s.context)&&sessionPresent(s))return true;
    return false;
  }
  function claim(s,preferred=null){
    return rooms.claim(s.roomKey,s.user,host=>activeInRoom(s.roomKey,host),preferred);
  }
  function dropSession(id){
    const s=sessions.get(id);sessions.delete(id);s?.personalMusic?.close();tickets.revokeSession(id);artwork.revokeSession(id);
    if(s&&!activeInRoom(s.roomKey,s.user))rooms.release(s.roomKey,s.user);
  }
  // A personal Activity installation does not require the bot to be a guild
  // member. Only the explicit admin or an approved location is accepted, and only while Discord
  // independently confirms that identity in this exact application instance.
  async function checkExternalActivity(id,s){
    if(!externalAllowed(s)){dropSession(id);throw error('Ce salon Activity n’est pas autorisé.',403);}
    if(s.activityPending)return s.activityPending;
    if(sessionPresent(s))return;
    const pending=(async()=>{
      try{
        await verifyActivityInstance({fetcher,config:{...config,guildId:s.guildId},instanceId:s.roomKey,user:s.user,channel:s.channel,retries:false});
        if(sessions.get(id)!==s)throw error('Session expirée : relance l’Activity.',401);
        s.activityVerifiedAt=clock();
      }catch(e){if(e.status===403)dropSession(id);throw e;}
    })();
    s.activityPending=pending;try{await pending;}finally{if(s.activityPending===pending)s.activityPending=null;}
  }
  app.use((req,res,next)=>{
    if(req.url.startsWith('/.proxy/'))req.url=req.url.slice(7);
    res.set('X-Content-Type-Options','nosniff');
    res.set('Referrer-Policy','no-referrer');
    res.set('X-Robots-Tag','noindex, nofollow, noarchive');
    next();
  });
  app.use(express.json({limit:'16kb'}));
  async function refreshRoles(s){
    if(access.isExempt(s.user)||s.external){s.roleAllowed=true;s.rolesDirty=false;s.checkedAt=clock();return;}
    if(s.rolesPending)return s.rolesPending;
    if(clock()-s.checkedAt<30000)return;
    const epoch=s.roleEpoch||0;
    const pending=(async()=>{
      if(config.roleId&&s.guildId===config.guildId||access.hasRoles(s.guildId)||s.rolesDirty){
        let allowed=false,context;
        try{
          const checked=await bot.accessContext?.(s.user,s.channel,{force:true});
          if(checked){if(checked.guildId!==s.guildId)throw error('Serveur modifié.',403);context={guildId:checked.guildId,roleIds:checked.roleIds};allowed=!(config.roleId&&s.guildId===config.guildId)||checked.roleIds.includes(config.roleId);}
          else {await bot.authorized(s.user,s.channel);allowed=true;}
        }catch{}
        if((s.roleEpoch||0)!==epoch)return;
        if(context)s.context={guildId:context.guildId,roleIds:context.roleIds,channelId:s.channel};s.roleAllowed=allowed;s.rolesDirty=false;
      }
      s.checkedAt=clock();
    })();
    s.rolesPending=pending;try{await pending;}finally{if(s.rolesPending===pending)s.rolesPending=null;}
  }
  async function refreshIdentity(s){await refreshRoles(s);s.admin=await bot.isAdmin?.(s.user)===true;}
  function moduleAccess(s,scope){
    if(!config[scope])throw error('Module désactivé.',404);
    if(s.external&&!externalAllowed(s))throw error('Ce salon Activity n’est pas autorisé.',403);
    if(!rolesAllow(s))throw error('Rôle Discord requis.',403);
    access.assert(s.user,scope,s.context);
  }
  function capabilities(s){return {admin:!!s.admin,cinema:!!config.cinema&&rolesAllow(s)&&access.allowed(s.user,'cinema',s.context),music:!!config.music&&rolesAllow(s)&&access.allowed(s.user,'music',s.context),bot:!s.external&&rolesAllow(s)&&access.allowed(s.user,'bot',s.context),...(s.external?{external:true,personalMusic:!!config.music,privateChannel:s.guildId===null}:{})};}
  async function check(id,scope=null) {
    const s=sessions.get(id);
    if(!s||s.expires<=clock()){if(s)dropSession(id);throw error('Session expirée : relance l’Activity.',401);}
    if(s.external)await checkExternalActivity(id,s);
    else if(!bot.present(s.user,s.channel))throw error('Tu dois rester dans le salon vocal.',403);
    if(scope){await refreshRoles(s);moduleAccess(s,scope);}
    return s;
  }
  const authenticate=scope=>async(req,res,next)=>{
    const id=req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]+)$/)?.[1];
    if(!id)throw error('Authentification requise.',401);
    req.session=await check(id,scope);req.session.lastSeen=clock();req.sessionId=id;
    if(scope){const json=res.json.bind(res);res.json=body=>{if(res.statusCode<400)moduleAccess(req.session,scope);return json(body);};}
    next();
  };
  const auth=authenticate(),cinemaAuth=authenticate('cinema'),musicAuth=authenticate('music');
  app.get('/healthz',(_,res)=>res.json({ok:true,discord:bot.client.isReady()}));
  app.get('/api/config',(_,res)=>res.set('Cache-Control','no-store').json({clientId:config.clientId,cinema:config.cinema,music:config.music,names:config.names||{cinema:'Jellyfin',music:'Navidrome'}}));
  app.post('/api/token',async(req,res)=>{
    if(!config.cinema)throw error('Activity désactivée.',404);
    if(totalAuth>=15||sessions.size>=200)throw error('Trop de connexions.',429);
    const {code,channelId,guildId:requestedGuild,instanceId}=req.body||{};
    const guildId=requestedGuild==null||requestedGuild===''?null:requestedGuild;
    if(typeof code!=='string'||code.length>500||!/^\d{17,20}$/.test(channelId||'')||(guildId!==null&&guildId!==config.guildId&&!discordUserId(guildId)))throw error('Ouvre l’Activity depuis le serveur vocal autorisé.',403);
    if(!validInstanceId(instanceId))throw error('Relance l’Activity pour obtenir un identifiant de séance.',400);
    totalAuth++;
    try {
      const exchange=await fetcher('https://discord.com/api/v10/oauth2/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:config.clientId,client_secret:config.secret,grant_type:'authorization_code',code}),signal:AbortSignal.timeout(12000),redirect:'error'});
      if(!exchange.ok)throw error('Autorisation Discord refusée. Relance l’Activity.',401);
      const data=await exchange.json();
      const who=await fetcher('https://discord.com/api/v10/users/@me',{headers:{Authorization:'Bearer '+data.access_token},signal:AbortSignal.timeout(12000),redirect:'error'});
      if(!who.ok)throw error('Identité Discord introuvable.',401);
      const user=await who.json();
      const admin=await bot.isAdmin?.(user.id)===true;
      const external=guildId===null||bot.inGuild?.(guildId)===false;
      if(external&&!externalAllowed({user:user.id,guildId,channel:channelId}))throw error('Ce salon Activity n’est pas autorisé. Demande à l’administrateur de l’autoriser.',403);
      if(!external&&!access.isExempt(user.id)&&guildId!==config.guildId&&!access.guildAllowed(guildId))throw error('Ouvre l’Activity depuis le serveur vocal autorisé.',403);
      let roleAllowed=true,context={guildId,roleIds:[]};
      if(!external){
        try{await bot.authorized(user.id,channelId);}catch(e){if(!admin||!bot.present(user.id,channelId))throw e;roleAllowed=false;}
        context=await bot.accessContext?.(user.id,channelId,{force:true})||context;
        if(context.guildId!==guildId)throw error('Salon vocal d’un autre serveur.',403);
      }
      const verified=await verifyActivityInstance({fetcher,config:{...config,guildId},instanceId,user:user.id,channel:channelId});
      // Slash and button launches carry a server-verified instance ID. Wait for the
      // callback if a guest authenticates while Discord is still returning it.
      await bot.activityLaunches?.wait(channelId);
      const hint=bot.activityLaunches?.get(instanceId,channelId);
      const preferred=hint&&(external?verified.users.includes(hint.user)&&externalAllowed({user:hint.user,guildId,channel:channelId})&&access.allowed(hint.user,'cinema',{guildId,channelId,external:true}):access.allowed(hint.user,'cinema',{...(bot.cachedAccessContext?.(hint.user,channelId)||{guildId,roleIds:[]}),channelId})&&bot.present(hint.user,channelId))?{user:hint.user,grace:HOST_GRACE}:null;
      const id=token(),now=clock();
      const session={user:user.id,channel:channelId,guildId,context:{guildId,roleIds:context.roleIds,channelId,external},roomKey:instanceId,expires:now+SESSION_TTL,lastSeen:now,checkedAt:now,adminCheckedAt:now,admin,roleAllowed,external,activityVerifiedAt:external?now:null,playback:null};
      if(external&&config.music)session.personalMusic=new PersonalMusic(id,audioTickets);
      sessions.set(id,session);
      if(capabilities(session).cinema)claim(session,preferred);
      const granted=capabilities(session);
      const initialTab=external&&hint?.user===session.user&&granted[hint.tab]===true&&['cinema','music','admin'].includes(hint.tab)?hint.tab:null;
      res.set('Cache-Control','no-store').json({access_token:data.access_token,session:id,access:granted,...(initialTab?{initialTab}:{})});
    } finally {totalAuth--;}
  });
  app.use('/api',(_,res,next)=>{res.set('Cache-Control','private, no-store');next();});
  app.get('/api/access',auth,async(req,res)=>{await refreshIdentity(req.session);res.json(capabilities(req.session));});
  async function adminOnly(req,res,next){
    const admin=await bot.isAdmin?.(req.session.user)===true;req.session.admin=admin;req.session.adminCheckedAt=clock();
    if(!admin)throw error('Administration réservée au compte propriétaire.',403);next();
  }
  const adminSnapshot=s=>({location:{guildId:s.guildId,channelId:s.channel,external:s.external},policy:access.snapshot(),members:bot.adminMembers?.()||[],guilds:bot.adminGuilds?.()||[],primaryGuildId:config.guildId,adminExempt:access.isExempt(config.adminUserId)});
  app.get('/api/admin',auth,adminOnly,(req,res)=>res.json(adminSnapshot(req.session)));
  app.get('/api/admin/messages',auth,adminOnly,(_req,res)=>{
    if(!dmScheduler)throw error('Messages programmés indisponibles.',503);
    res.json(dmScheduler.snapshot());
  });
  app.post('/api/admin/messages',auth,adminOnly,(req,res)=>{
    if(!dmScheduler)throw error('Messages programmés indisponibles.',503);
    res.json(dmScheduler.change(req.body));
  });
  app.post('/api/admin/policy',auth,adminOnly,async(req,res)=>{
    const input=req.body||{};
    if(input.revision!==access.data.revision)throw error('Les autorisations ont changé. Actualise le panneau.',409);
    if(input.action==='guild'&&input.allowed===true){
      if(!(bot.adminGuilds?.()||[]).some(g=>g.id===input.guildId))throw error('Invite d’abord le bot sur ce serveur.',400);
      await bot.registerGuild?.(input.guildId);
    }
    if(input.action==='role'&&!(bot.adminGuilds?.()||[]).some(g=>g.id===input.guildId&&g.roles.some(r=>r.id===input.roleId)))throw error('Rôle Discord introuvable.',400);
    if(input.action==='channelDefaults'&&!(bot.adminGuilds?.()||[]).some(g=>g.id===input.guildId))throw error('Serveur Discord introuvable.',400);
    if(input.action==='channel'&&!(bot.adminGuilds?.()||[]).some(g=>g.id===input.guildId&&g.channels?.some(c=>c.id===input.channelId&&c.kind===input.kind))){
      const stored=access.data.channels[input.guildId]?.rules[input.channelId];
      if(input.allowed!==null||!stored||stored.kind!==input.kind)throw error('Salon Discord introuvable dans ce serveur.',400);
    }
    if(input.action==='activityChannel'&&input.allowed===true){
      const s=req.session;
      // Only a verified admin in the actual Activity can grant this location, never a client-supplied arbitrary ID.
      if(!s.external||!access.isExempt(s.user)||input.guildId!==s.guildId||input.channelId!==s.channel)throw error('Ouvre l’Activity dans cet appel pour l’autoriser.',403);
    }
    access.update(req.session.user,input);
    for(const [id,s] of sessions){
      if(s.external&&!externalAllowed(s)){dropSession(id);continue;}
      if(input.action==='role'&&s.guildId===input.guildId&&!access.isExempt(s.user)){s.rolesDirty=true;s.roleEpoch=(s.roleEpoch||0)+1;s.checkedAt=-Infinity;}
      if(!access.allowed(s.user,'cinema',s.context)){
        tickets.revokeSession(id);s.playback=null;s.streamSequence=(s.streamSequence||0)+1;
        if(!activeInRoom(s.roomKey,s.user))rooms.release(s.roomKey,s.user);
      }
      if(!access.allowed(s.user,'music',s.context))s.personalMusic?.close();
      if(!access.allowed(s.user,'cinema',s.context)&&!access.allowed(s.user,'music',s.context))artwork.revokeSession(id);
    }
    bot.applyAccessPolicy?.();
    res.json(adminSnapshot(req.session));
  });

  app.get('/api/movies',cinemaAuth,async(req,res)=>{
    if(!config.cinema)throw error('Module désactivé.',404);
    res.json(await jellyfin.search(validQuery(req.query.q)));
  });
  app.get('/api/library',cinemaAuth,async(req,res)=>{
    if(!config.cinema)throw error('Module désactivé.',404);
    res.json(await library.list(req.query.type,validQuery(req.query.q),libraryOffset(req.query.offset),{genre:req.query.genre,sort:req.query.sort,issue:artFor(req)}));
  });
  app.get('/api/library/home',cinemaAuth,async(req,res)=>{
    if(!config.cinema)throw error('Module désactivé.',404);
    res.json(await library.home(artFor(req)));
  });
  app.get('/api/library/genres',cinemaAuth,async(req,res)=>{
    if(!config.cinema)throw error('Module désactivé.',404);
    res.json(await library.genres(req.query.type||'all'));
  });
  app.get('/api/library/saved',cinemaAuth,async(req,res)=>{
    if(!config.cinema)throw error('Module désactivé.',404);
    res.json(await library.saved(req.query.ids||'',artFor(req)));
  });
  app.get('/api/library/series/:series/seasons',cinemaAuth,async(req,res)=>{
    if(!config.cinema)throw error('Module désactivé.',404);
    res.json(await library.seasons(req.params.series));
  });
  app.get('/api/library/series/:series/seasons/:season/episodes',cinemaAuth,async(req,res)=>{
    if(!config.cinema)throw error('Module désactivé.',404);
    res.json(await library.episodes(req.params.series,req.params.season,libraryOffset(req.query.offset),artFor(req)));
  });
  app.get('/api/art/:ticket',async(req,res)=>{
    const entry=artwork.get(req.params.ticket);
    if(entry&&(entry.source==='music'?!config.music:!config.cinema))throw error('Module désactivé.',404);
    if(!entry)throw error('Image indisponible.',404);
    const scope=entry.source==='music'?'music':'cinema';
    await check(entry.session,scope);
    const image=await artwork.load(entry);
    await check(entry.session,scope);
    if(!artwork.get(req.params.ticket))throw error('Image indisponible.',404);
    res.set('Cache-Control','private, no-store').type(image.mime).send(image.bytes);
  });
  app.get('/api/room',cinemaAuth,(req,res)=>{
    const s=req.session;
    claim(s);
    res.json(rooms.snapshot(s.roomKey,s.user));
  });
  app.post('/api/room/select',cinemaAuth,async(req,res)=>{
    const s=req.session;
    claim(s);rooms.assertHost(s.roomKey,s.user);
    const item=jellyfin.item(await jellyfin.getItem(validateId(req.body?.id)));
    await check(req.sessionId,'cinema');rooms.select(s.roomKey,s.user,item);
    res.json(rooms.snapshot(s.roomKey,s.user));
  });
  app.post('/api/room/ready',cinemaAuth,(req,res)=>{
    const s=req.session;
    claim(s);rooms.ready(s.roomKey,s.user,req.body?.mediaVersion);
    res.json(rooms.snapshot(s.roomKey,s.user));
  });
  app.post('/api/room/control',cinemaAuth,(req,res)=>{
    const s=req.session;
    claim(s);rooms.control(s.roomKey,s.user,req.body?.action,req.body?.position);
    res.json(rooms.snapshot(s.roomKey,s.user));
  });
  app.get('/api/room/tracks',cinemaAuth,async(req,res)=>{
    const s=req.session,r=rooms.get(s.roomKey),version=r.mediaVersion;
    if(!r.item||version!==req.query.mediaVersion)throw error('Vidéo modifiée.',409);
    const tracks=await jellyfin.tracks(r.item.id);
    if(rooms.get(s.roomKey).mediaVersion!==version)throw error('Vidéo modifiée.',409);
    res.json(tracks);
  });
  app.post('/api/room/stream',cinemaAuth,async(req,res)=>{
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
      await check(req.sessionId,'cinema');
      if(rooms.get(s.roomKey).mediaVersion!==version||s.streamSequence!==sequence)throw error('Vidéo modifiée.',409);
      tickets.revokeSession(req.sessionId);
      const mediaToken=tickets.issue(req.sessionId,version,url);
      s.playback={version,key,ticket:mediaToken,transport,extension,directServed:false,nativeCopy:transport==='hls'&&requested?.nativeVideoOnly===true,nativeBlocked:false,rootUrl:url,deviceId:url.searchParams.get('DeviceId'),source,requested,diagnosticCache:null,diagnosticPending:null};
    }
    if(s.playback.nativeBlocked)throw error('Jellyfin a signalé un réencodage vidéo : lecture bloquée.',422);
    res.json({url:'./media/'+s.playback.ticket+'.'+s.playback.extension,transport:s.playback.transport,copyAudio:s.playback.requested?.copyAudio!==false});
  });
  app.get('/api/room/diagnostics',cinemaAuth,async(req,res)=>{
    const s=req.session,r=rooms.get(s.roomKey),p=s.playback;
    if(!p||r.mediaVersion!==req.query.mediaVersion||p.version!==r.mediaVersion||!tickets.get(p.ticket))throw error('Vidéo modifiée.',409);
    if(p.transport==='direct')return res.json({source:p.source,requested:p.requested,actual:p.directServed&&p.source?{...p.source,mode:'direct-play',fps:null,reasons:[]}:null,expectedReasons:[],transport:'Direct'});
    await probeNativePlayback(jellyfin,p,{maxAge:5000});
    if(s.playback!==p||rooms.get(s.roomKey).mediaVersion!==p.version)throw error('Vidéo modifiée.',409);
    res.json({source:p.source,requested:p.requested,actual:p.diagnosticCache?.actual??null,expectedReasons:expectedReasons(p.source,p.requested),transport:'HLS',nativeBlocked:p.nativeBlocked});
  });
  app.post('/api/room/subtitle',cinemaAuth,async(req,res)=>{
    const s=req.session,r=rooms.get(s.roomKey),version=r.mediaVersion;
    if(!r.item||version!==req.body?.mediaVersion)throw error('Vidéo modifiée.',409);
    const index=optionalTrack(req.body?.index);
    if(index===null)throw error('Sous-titre invalide.',400);
    const url=await jellyfin.subtitle(r.item.id,index);
    if(rooms.get(s.roomKey).mediaVersion!==version)throw error('Vidéo modifiée.',409);
    await check(req.sessionId,'cinema');
    const ticket=tickets.issue(req.sessionId,version,url);
    res.json({url:'./media/'+ticket+'.vtt'});
  });
  app.get('/api/media/:ticket',async(req,res)=>{
    req.params.ticket=req.params.ticket.replace(/\.(?:m3u8|vtt|mp4|webm|mkv)$/,'');
    await serveHls(req,res,{tickets,jellyfin,check:id=>check(id,'cinema'),rooms});
  });
  app.get('/api/audio/:ticket',async(req,res)=>servePersonalAudio(req,res,{tickets:audioTickets,check,navidrome}));
  app.get('/api/music/search',musicAuth,async(req,res)=>{
    if(!config.music)throw error('Module musique désactivé.',404);
    const query=validQuery(req.query.q);res.json(query?(await navidrome.search(query)).map(track=>musicLibrary.track(track,musicArt(req))).filter(Boolean):[]);
  });
  app.get('/api/music/library/home',musicAuth,async(req,res)=>{
    if(!config.music)throw error('Module musique désactivé.',404);
    res.json(await musicLibrary.home(musicArt(req)));
  });
  app.get('/api/music/library/genres',musicAuth,async(req,res)=>{
    if(!config.music)throw error('Module musique désactivé.',404);
    res.json(await musicLibrary.genres());
  });
  app.get('/api/music/library',musicAuth,async(req,res)=>{
    if(!config.music)throw error('Module musique désactivé.',404);
    res.json(await musicLibrary.list(req.query.type,{q:validQuery(req.query.q),offset:musicOffset(req.query.offset),genre:validQuery(req.query.genre),sort:req.query.sort,issue:musicArt(req)}));
  });
  app.get('/api/music/library/:kind/:id',musicAuth,async(req,res)=>{
    if(!config.music)throw error('Module musique désactivé.',404);
    res.json(await musicLibrary.details(req.params.kind,req.params.id,musicOffset(req.query.offset),musicArt(req)));
  });
  app.get('/api/music/state',musicAuth,(req,res)=>{
    if(!config.music)throw error('Module musique désactivé.',404);
    const personal=req.session.personalMusic;
    res.json({...musicLibrary.state(personal?personal.snapshot():bot.snapshot(req.session.channel,200),musicArt(req)),...(personal?personal.transport():{})});
  });
  app.post('/api/music/add',musicAuth,async(req,res)=>{
    if(!config.music)throw error('Module musique désactivé.',404);
    const mode=req.body?.mode??'append';if(!validMode(mode))throw error('Mode de lecture invalide.',400);
    const tracks=await musicLibrary.enqueue(req.body?.kind??'song',req.body?.id);
    if(req.body?.shuffle===true)shuffleTracks(tracks);
    await check(req.sessionId,'music');
    if(req.session.personalMusic)req.session.personalMusic.add(tracks,mode);
    else await bot.enqueue(req.session.user,req.session.channel,tracks,mode);res.json({ok:true,count:tracks.length});
  });
  app.post('/api/music/control',musicAuth,async(req,res)=>{
    if(!config.music)throw error('Module musique désactivé.',404);
    if(req.session.personalMusic)req.session.personalMusic.control(req.body?.action,{mode:req.body?.mode,queueId:req.body?.queueId,position:req.body?.position,playbackId:req.body?.playbackId});
    else await bot.control(req.session.user,req.session.channel,req.body?.action,{mode:req.body?.mode,queueId:req.body?.queueId});res.json({ok:true});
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
    for(const [id,s] of sessions)if(s.expires<=clock()||clock()-s.lastSeen>600000||(!s.external&&!bot.present(s.user,s.channel))||(s.external&&(!externalAllowed(s)||clock()-s.activityVerifiedAt>60000)))dropSession(id);
    rooms.sweep(new Set([...sessions.values()].map(s=>s.roomKey)));
    bot.activityLaunches?.sweep();tickets.sweep();artwork.sweep();
  },60000);timer.unref();
  return {app,rooms,tickets,close:()=>clearInterval(timer)};
}
