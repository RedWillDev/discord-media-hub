import {Client,GatewayIntentBits,SlashCommandBuilder,MessageFlags,PermissionsBitField,Events,ChannelType,ApplicationFlags,ApplicationIntegrationType,InteractionContextType,ActionRowBuilder,ButtonBuilder,ButtonStyle} from 'discord.js';
import {joinVoiceChannel,createAudioPlayer,createAudioResource,AudioPlayerStatus,VoiceConnectionStatus,entersState,StreamType} from '@discordjs/voice';
import {spawn} from 'node:child_process';
import {Readable} from 'node:stream';
import {StartupError} from './startup.js';
import {ActivityLaunches} from './activity-launches.js';
import {discordUserId} from './access-policy.js';
import {musicQueue,addTracks,finishTrack,previousTrack,editQueue,validRepeat} from './music-queue.js';
import {LiveDashboard} from './live-dashboard.js';
import {dashboardCommand,dashboardPayload,menuPrefix,menuActions,queryActions,searchModal,searchResultPayload,queueText,queuePayload} from './dashboard.js';

function fail(message,status=400) {return Object.assign(new Error(message),{status});}
function discordErrorCode(error) {
  const code=String(error?.code||'');
  return /^\d{4,6}$/.test(code)?code:'inconnu';
}
function cinemaFailure(error,activityEnabled) {
  const code=discordErrorCode(error);
  if(code==='10062')return 'Discord a expiré la commande. Réessaie depuis le chat du vocal.';
  if(code==='50013'||code==='50001')return 'Discord refuse l’accès. Autorise Utiliser les activités dans le salon vocal.';
  if(activityEnabled===false||code==='50039')return 'Activity indisponible. Active Enable Activities dans le portail développeur Discord, puis vérifie URL Mappings.';
  if(code==='40060')return 'Cette interaction a déjà reçu une réponse. Vérifie qu’un seul conteneur utilise ce Bot Token.';
  return 'Discord a refusé le lancement. Vérifie Enable Activities, le mapping HTTPS et les droits du salon. Code Discord : '+code+'.';
}
const channelKind=channel=>channel?.type===ChannelType.GuildVoice?'voice':[ChannelType.GuildText,ChannelType.GuildAnnouncement,ChannelType.GuildForum,ChannelType.GuildMedia].includes(channel?.type)?'text':null;
function command(name,description,option) {
  const cmd=new SlashCommandBuilder().setName(name).setDescription(description);
  if(option)cmd.addStringOption(o=>o.setName('recherche').setDescription(option).setRequired(true).setMaxLength(120));
  return cmd.toJSON();
}
export class Bot {
  constructor(config,navidrome,access=null) {
    this.config=config;this.nav=navidrome;this.access=access;
    this.client=new Client({intents:[GatewayIntentBits.Guilds,GatewayIntentBits.GuildVoiceStates]});
    this.music=null;this.activityLaunches=new ActivityLaunches();
    this.liveDashboard=new LiveDashboard({config,nav:navidrome,snapshot:()=>this.snapshot(this.music?.connection?.joinConfig?.guildId===config.guildId&&(!this.access||this.access.guildAllowed(config.guildId)&&this.access.channelAllowed(config.guildId,this.music.channel,'voice'))?this.music.channel:undefined),canPublish:message=>!this.access||this.access.data.enabled&&this.access.guildAllowed(message.guildId)&&this.access.channelAllowed(message.guildId,this.commandContext(message).channelId,this.commandContext(message).channelKind)});
    this.client.on(Events.InteractionCreate,i=>this.interaction(i));
    this.client.on(Events.VoiceStateUpdate,(oldState,newState)=>{
      const m=this.music;
      if(!m || oldState.guild.id!==m.connection.joinConfig.guildId) return;
      if(newState.id===this.client.user?.id && newState.channelId!==m.channel) this.stop();
      else if(oldState.channelId===m.channel && oldState.channel?.members.filter(x=>!x.user.bot).size===0) this.stop();
      else if(oldState.channelId===m.channel && newState.channelId!==m.channel)this.applyAccessPolicy();
    });
    this.client.on(Events.GuildCreate,g=>{if(this.shouldRegisterGuild(g.id))void this.registerGuild(g.id).catch(()=>console.warn('Commandes Discord non enregistrées.'));});
    this.client.on(Events.Error,()=>console.error('Erreur Gateway Discord.'));
  }
  async start() {
    this.startupStage='connexion Discord';
    console.log('Connexion à Discord…');
    await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.client.off(Events.ClientReady,ready);reject(new StartupError('connexion Discord','Connexion non établie après 60 secondes. Vérifie le réseau du conteneur et le Bot Token.'));},60000);
      const ready=()=>{clearTimeout(timer);resolve();};
      this.client.once(Events.ClientReady,ready);
      this.client.login(this.config.token).catch(error=>{clearTimeout(timer);this.client.off(Events.ClientReady,ready);reject(error);});
    });
    if(this.client.user.id!==this.config.clientId) throw new StartupError('application Discord','DISCORD_CLIENT_ID ne correspond pas au bot connecté. Copie Application ID depuis General Information de la même application que le Bot Token.');
    this.startupStage='serveur Discord';
    console.log('Bot authentifié. Vérification du serveur…');
    if(!this.client.guilds.cache.has(this.config.guildId))throw new StartupError('serveur Discord','DISCORD_GUILD_ID ne correspond à aucun serveur du bot. Copie l’identifiant du serveur (clic droit → Copier l’identifiant) et vérifie que le bot a été invité.');
    const guild=await this.client.guilds.fetch(this.config.guildId);
    this.startupStage='commandes slash';
    console.log('Serveur trouvé. Enregistrement des commandes…');
    await this.registerGuild(guild.id);
    for(const other of this.client.guilds.cache.values())if(other.id!==guild.id&&this.shouldRegisterGuild(other.id))await this.registerGuild(other.id).catch(()=>console.warn('Commandes non enregistrées sur un serveur autorisé.'));
    if(this.config.cinema&&discordUserId(this.config.adminUserId))await this.registerPrivateCommands().catch(()=>console.warn('Commandes privées indisponibles : active User Install dans le portail Discord.'));
    console.log('Bot connecté ; commandes enregistrées.');
    await this.liveDashboard.start(this.client);
    if(this.config.cinema)void this.checkActivitySettings();
  }
  commands(){
    const cmds=[dashboardCommand({adminOverride:discordUserId(this.config.adminUserId)})];
    if(this.config.cinema) cmds.push(command('cinema','Ouvrir '+(this.config.names?.cinema||'Jellyfin')+' dans le salon vocal'),new SlashCommandBuilder().setName('admin').setDescription('Ouvrir le panneau des autorisations').toJSON());
    if(this.config.music) cmds.push(command('play','Ajouter un morceau '+(this.config.names?.music||'Navidrome'),'Titre ou artiste'),command('album','Ajouter un album','Nom de l’album'),command('playlist','Ajouter une playlist','Nom de la playlist'),command('radio','Ajouter des titres aléatoires'),command('queue','Afficher la file musicale'),command('pause','Mettre en pause'),command('resume','Reprendre'),command('skip','Passer au morceau suivant'),command('stop','Arrêter et quitter le vocal'));
    return cmds;
  }
  privateCommands(){
    return [['cinema','Ouvrir Media Hub en privé'],['admin','Ouvrir le panneau privé'],['redify','Ouvrir le lecteur musical personnel']].filter(([name])=>name!=='redify'||this.config.music).map(([name,description])=>new SlashCommandBuilder().setName(name).setDescription(description).setIntegrationTypes(ApplicationIntegrationType.UserInstall).setContexts(InteractionContextType.BotDM,InteractionContextType.PrivateChannel).toJSON());
  }
  async registerPrivateCommands(){
    // Individual upserts preserve Discord's default global Activity entry point.
    for(const cmd of this.privateCommands())await this.client.application.commands.create(cmd);
  }
  async privateInteraction(i){
    if(!['cinema','admin','redify'].includes(i.commandName))return;
    if(!this.isExempt(i.user.id)&&(i.commandName==='admin'||!this.access?.allowed(i.user.id,i.commandName==='redify'?'music':'cinema',{guildId:null,channelId:i.channelId,external:true})))return i.reply({content:'Cet appel privé n’est pas autorisé pour ce module.',flags:MessageFlags.Ephemeral});
    if(!this.config.cinema||i.commandName==='redify'&&!this.config.music)return i.reply({content:'Module désactivé.',flags:MessageFlags.Ephemeral});
    const finish=this.activityLaunches?.begin(i.channelId,i.user.id,i.commandName==='redify'?'music':i.commandName);let instanceId;
    try{const response=await i.launchActivity({withResponse:true});instanceId=response?.resource?.activityInstance?.id||response?.interaction?.activityInstanceId;}
    catch(e){if(!['10062','40060'].includes(discordErrorCode(e)))try{await i.reply({content:cinemaFailure(e,this.activityEnabled),flags:MessageFlags.Ephemeral});}catch{}}
    finally{finish?.(instanceId);}
  }
  isExempt(user){return discordUserId(this.config.adminUserId)&&user===this.config.adminUserId;}
  shouldRegisterGuild(id){return id===this.config.guildId||discordUserId(this.config.adminUserId)||!!this.access?.guildAllowed(id);}
  async registerGuild(id){
    const guild=this.client.guilds.cache.get(id);if(!guild)throw fail('Invite d’abord le bot sur ce serveur.',400);
    await guild.commands.set(this.commands());
  }
  inGuild(guildId){return this.client.guilds.cache.has(guildId);}
  guildForChannel(channel){
    const direct=this.client.channels?.cache?.get(channel)?.guild;
    if(direct)return direct;
    return [...this.client.guilds.cache.values()].find(g=>g.channels?.cache?.has(channel));
  }
  async accessContext(user,channel,{force=false}={}){
    const {guild}=this.voiceMembership(user,channel);
    if(this.isExempt(user))return {guildId:guild.id,roleIds:[],channelId:channel};
    let member=guild.members.cache.get(user)||guild.voiceStates.cache.get(user)?.member;
    if(force||this.access?.hasRoles(guild.id)||this.config.roleId&&guild.id===this.config.guildId)member=await guild.members.fetch({user,force:true});
    return {guildId:guild.id,roleIds:member?[...member.roles.cache.keys()]:[],channelId:channel,member};
  }
  cachedAccessContext(user,channel){
    const guild=this.guildForChannel(channel),member=guild?.members?.cache?.get(user)||guild?.voiceStates?.cache?.get(user)?.member;
    return {guildId:guild?.id,roleIds:member?[...member.roles.cache.keys()]:[],channelId:channel};
  }
  adminGuilds(){return [...this.client.guilds.cache.values()].slice(0,100).map(g=>({id:g.id,name:g.name.slice(0,100),primary:g.id===this.config.guildId,roles:[...g.roles.cache.values()].filter(r=>!r.managed).sort((a,b)=>b.position-a.position).slice(0,250).map(r=>({id:r.id,name:r.name.slice(0,100)})),channels:[...g.channels.cache.values()].filter(c=>channelKind(c)).sort((a,b)=>(a.rawPosition??0)-(b.rawPosition??0)).map(c=>({id:c.id,name:c.name.slice(0,100),kind:channelKind(c),category:c.parent?.name?.slice(0,100)||''}))}));}
  commandContext(i){
    const channel=i.channel||this.client.channels?.cache?.get(i.channelId);
    // Threads inherit the rules of their parent text/forum channel.
    const parent=channel?.isThread?.()?channel.parentId:null;
    return {guildId:i.guildId,roleIds:Array.isArray(i.member?.roles)?i.member.roles:[...(i.member?.roles?.cache?.keys()||[])],channelId:parent||i.channelId,channelKind:channel?.type===ChannelType.GuildVoice?'voice':'text'};
  }
  async checkActivitySettings() {
    try {
      const app=await this.client.application.fetch();
      this.activityEnabled=app.flags?.has(ApplicationFlags.Embedded);
      if(this.activityEnabled===false)console.warn('[Cinéma] Activity non activée dans le portail développeur Discord (Enable Activities).');
      else if(this.activityEnabled===true)console.log('[Cinéma] Activity activée dans Discord. Vérifie aussi le mapping HTTPS.');
      if(app.interactionsEndpointURL)console.warn('[Discord] Interactions Endpoint URL renseignée ; laisse ce champ vide pour recevoir les commandes via le Gateway du bot.');
    }catch(error){console.warn('[Cinéma] Impossible de vérifier les paramètres de l’application Discord (code '+discordErrorCode(error)+').');}
  }
  voiceMembership(user,channel) {
    const guild=this.guildForChannel(channel);
    if(!guild || !channel || guild.voiceStates.cache.get(user)?.channelId!==channel) throw fail('Rejoins un salon vocal accessible au bot.',403);
    const voice=guild.channels.cache.get(channel);
    if(voice?.type!==ChannelType.GuildVoice) throw fail('Utilise un salon vocal classique.',403);
    return {guild,voice};
  }
  async authorized(user,channel,scope=null) {
    const {guild,voice}=this.voiceMembership(user,channel);
    const context=await this.accessContext(user,channel);
    if(!this.isExempt(user)&&this.config.roleId&&guild.id===this.config.guildId&&!context.roleIds.includes(this.config.roleId))throw fail('Rôle Discord requis.',403);
    if(scope)this.access?.assert(user,scope,context);
    return voice;
  }
  isAdmin(user) {
    const owner=this.client.guilds.cache.get(this.config.guildId)?.ownerId;
    return !!user&&user===(this.config.adminUserId||owner);
  }
  adminMembers() {
    return [...this.client.guilds.cache.values()].filter(g=>g.id===this.config.guildId||this.access?.guildAllowed(g.id)).flatMap(g=>[...g.voiceStates.cache.values()].filter(s=>s.channelId&&s.member&&!s.member.user.bot).map(s=>({id:s.id,name:String(s.member.displayName||s.member.user.username||s.id).slice(0,80)}))).slice(0,200);
  }
  applyAccessPolicy() {
    this.liveDashboard?.request();
    const m=this.music;if(!m||!this.access)return;
    const guild=this.guildForChannel(m.channel),members=guild?.channels.cache.get(m.channel)?.members;
    if(guild?.voiceStates.cache.get(this.config.adminUserId)?.channelId===m.channel&&this.isExempt(this.config.adminUserId))return;
    if(!this.access.data.enabled||!this.access.guildAllowed(guild?.id)||!this.access.channelAllowed(guild?.id,m.channel,'voice')||members&&!members.some(member=>!member.user.bot&&this.access.allowed(member.id,'music',{guildId:guild.id,roleIds:[...member.roles.cache.keys()],channelId:m.channel})))this.stop();
  }
  authorizeCinemaInteraction(i,channel,adminOnly=false) {
    // Interaction member roles and the Gateway voice-state cache are already supplied by Discord.
    // No HTTP, Jellyfin, or member fetch before the initial launch response (3 s deadline).
    const {guild}=this.voiceMembership(i.user.id,channel);
    const roleIds=Array.isArray(i.member?.roles)?i.member.roles:[...(i.member?.roles?.cache?.keys()||[])];const context={guildId:guild.id,roleIds,channelId:channel};
    if(adminOnly){
      if((guild.id!==this.config.guildId&&!this.isExempt(i.user.id))||!this.isAdmin(i.user.id))throw fail('Administration réservée au compte propriétaire.',403);
      return;
    }
    if(this.access&&!this.access.allowed(i.user.id,'cinema',context)&&!(this.config.music&&this.access.allowed(i.user.id,'music',context)))throw fail('Accès désactivé par l’administrateur.',403);
    if(!this.isExempt(i.user.id)&&this.config.roleId&&guild.id===this.config.guildId){
      const roles=i.member?.roles;
      if(!(Array.isArray(roles)?roles.includes(this.config.roleId):roles?.cache?.has(this.config.roleId)))throw fail('Rôle Discord requis.',403);
    }
  }
  async launchCinema(i,channel,adminOnly=false) {
    if(!this.config.cinema)throw fail('Le module cinéma est désactivé.',404);
    this.authorizeCinemaInteraction(i,channel,adminOnly);
    if(i.channelId!==channel)return i.reply({content:'Ouvre le chat de ton salon vocal <#'+channel+'> et lance **/cinema**. Tu peux aussi utiliser le lanceur d’Activités Discord.',flags:MessageFlags.Ephemeral,allowedMentions:{parse:[]}});
    if(i.memberPermissions&&!i.memberPermissions.has(PermissionsBitField.Flags.UseEmbeddedActivities))throw fail('Permission Utiliser les activités manquante dans ce salon vocal.',403);
    const finish=adminOnly?null:this.activityLaunches?.begin(channel,i.user.id);
    let instanceId;
    try {
      const response=await i.launchActivity({withResponse:true});
      instanceId=response?.resource?.activityInstance?.id||response?.interaction?.activityInstanceId;
      console.log('[Cinéma] Discord a accepté le lancement de l’Activity.');
    }catch(error){
      const diagnosis=cinemaFailure(error,this.activityEnabled);
      console.warn('[Cinéma] '+diagnosis+' (code '+discordErrorCode(error)+').');
      if(['10062','40060'].includes(discordErrorCode(error)))return; // Expired or already acknowledged: a second callback cannot succeed.
      throw fail(diagnosis,400);
    }finally{finish?.(instanceId);}
  }
  present(user,channel) {
    return this.guildForChannel(channel)?.voiceStates.cache.get(user)?.channelId===channel;
  }
  voiceChannel(user,guildId=this.config.guildId) {
    return this.client.guilds.cache.get(guildId)?.voiceStates.cache.get(user)?.channelId;
  }
  snapshot(channel,limit=30) {
    const m=this.music;
    if(!m||m.channel!==channel)return {current:null,queue:[],status:'idle',position:0,queueCount:0,repeat:'off',hasPrevious:false};
    const state=m.player.state;
    return {current:m.current,queue:m.queue.slice(0,limit),queueCount:m.queue.length,status:m.current&&state.status==='idle'?'buffering':state.status,position:Math.max(0,(state.resource?.playbackDuration||0)/1000),channelId:m.channel,repeat:m.repeat||'off',hasPrevious:!!m.history?.length};
  }
  async enqueue(user,channel,tracks,mode='append') {
    const voice=await this.authorized(user,channel,'music');
    if(!tracks.length)throw fail('Aucun résultat.');
    if(tracks.length>100) tracks=tracks.slice(0,100);
    if(this.music && this.music.channel!==channel)throw fail('Le bot est déjà utilisé dans un autre salon.');
    if(!this.music) {
      const perms=voice.permissionsFor(voice.guild.members.me);
      if(!perms?.has([PermissionsBitField.Flags.Connect,PermissionsBitField.Flags.Speak]))throw fail('Le bot a besoin des permissions Connexion et Parler.',403);
      const connection=joinVoiceChannel({channelId:channel,guildId:voice.guild.id,adapterCreator:voice.guild.voiceAdapterCreator,selfDeaf:true,selfMute:false});
      const player=createAudioPlayer();
      const m={channel,connection,player,...musicQueue(),job:null,busy:false,closed:false};
      this.music=m;
      connection.subscribe(player);
      player.on('stateChange',()=>this.liveDashboard?.request());
      player.on(AudioPlayerStatus.Idle,oldState=>{if(m.current){finishTrack(m,{natural:true,failed:!(oldState.resource?.playbackDuration>0)});this.cleanupJob(m);m.current=null;}void this.advance(m);});
      player.on('error',error=>{if(!m.job||error.resource!==m.job.resource)return;console.warn('Erreur de lecture audio.');this.interruptTrack(m);});
      connection.on('error',()=>{if(this.music===m)this.stop();});
      connection.on(VoiceConnectionStatus.Disconnected,()=>{if(this.music===m)this.stop();});
      m.ready=entersState(connection,VoiceConnectionStatus.Ready,20000);
    }
    const m=this.music;
    if(!m || m.channel!==channel)throw fail('Connexion vocale interrompue.');
    try{await m.ready;}catch{if(this.music===m)this.stop();throw fail('Impossible de rejoindre le vocal (vérifie permissions et réseau).',502);}
    if(this.music!==m||m.closed)throw fail('Connexion vocale interrompue.');
    this.access?.assert(user,'music',this.cachedAccessContext(user,channel));
    if(addTracks(m,tracks,mode))this.interruptTrack(m);else void this.advance(m);
    this.liveDashboard?.request();
    return tracks.length;
  }
  cleanupJob(m) {
    if(!m.job)return;
    const job=m.job;m.job=null;job.abort.abort();job.ffmpeg?.kill('SIGKILL');job.input?.destroy();
  }
  interruptTrack(m) {
    // Clear the current track before stop emits Idle: a deliberate switch is not a natural EOF.
    m.current=null;this.cleanupJob(m);m.player.stop(true);void this.advance(m);
  }
  async advance(m) {
    if(this.music!==m||m.closed||m.busy||m.current||!m.queue.length)return;
    m.busy=true;
    const track=m.queue.shift();m.current=track;this.liveDashboard?.request();
    const abort=new AbortController();const job={abort};m.job=job;
    try {
      const timeout=setTimeout(()=>abort.abort(),20000);
      let started;
      try { started=await this.nav.stream(track.id,abort.signal); } finally { clearTimeout(timeout); }
      if(m.closed||m.job!==job){await started.body?.cancel();return;}
      if(!started.body)throw new Error('Flux vide');
      const ffmpeg=spawn('ffmpeg',['-hide_banner','-loglevel','error','-i','pipe:0','-vn','-ac','2','-ar','48000','-c:a','libopus','-b:a','96k','-f','ogg','pipe:1'],{stdio:['pipe','pipe','ignore']});
      job.ffmpeg=ffmpeg;
      const input=Readable.fromWeb(started.body);job.input=input;
      const error=()=>{if(m.job!==job)return;this.interruptTrack(m);};
      ffmpeg.on('error',error);input.on('error',error);ffmpeg.stdin.on('error',()=>{});
      ffmpeg.on('exit',code=>{if(code && m.job===job)error();});
      input.pipe(ffmpeg.stdin);
      job.resource=createAudioResource(ffmpeg.stdout,{inputType:StreamType.OggOpus});m.player.play(job.resource);
    } catch {if(m.job===job){this.cleanupJob(m);m.current=null;console.warn('Morceau indisponible.');}}
    finally {m.busy=false;if(!m.current)void this.advance(m);this.liveDashboard?.request();}
  }
  stop() {
    const m=this.music;if(!m)return;
    this.music=null;m.closed=true;this.cleanupJob(m);m.current=null;m.queue=[];
    m.player.stop(true);
    if(m.connection.state.status!==VoiceConnectionStatus.Destroyed)m.connection.destroy();
    this.liveDashboard?.request();
  }
  async control(user,channel,action,options={}) {
    await this.authorized(user,channel,'music');
    this.access?.assert(user,'music',this.cachedAccessContext(user,channel));
    const m=this.music;
    if(!m || m.channel!==channel)throw fail('Le bot ne joue pas dans ton salon.');
    if(action==='stop')this.stop();
    else if(action==='pause')m.player.pause();
    else if(action==='resume')m.player.unpause();
    else if(action==='skip'){finishTrack(m);this.interruptTrack(m);}
    else if(action==='previous'){if(previousTrack(m,this.snapshot(channel).position))this.interruptTrack(m);else void this.advance(m);}
    else if(action==='repeat'){if(!validRepeat(options.mode))throw fail('Mode de répétition invalide.');m.repeat=options.mode;}
    else if(['shuffle','clear','queue_play','queue_next','queue_remove','queue_up','queue_down'].includes(action)){if(editQueue(m,action,options.queueId))this.interruptTrack(m);else void this.advance(m);}
    else throw fail('Action inconnue.');
    this.liveDashboard?.request();
  }
  async postDashboard(i) {
    if(i.guildId!==this.config.guildId&&!this.isExempt(i.user.id)&&!this.access?.guildAllowed(i.guildId))throw fail('Ce serveur n’est pas autorisé.',403);
    if(this.access&&!this.isAdmin(i.user.id))this.access.assert(i.user.id,'bot',this.commandContext(i));
    if(!this.isExempt(i.user.id)&&!i.memberPermissions?.has(PermissionsBitField.Flags.ManageGuild))throw fail('Seule une personne pouvant gérer le serveur peut installer ce menu.',403);
    if(!i.channel?.isSendable())throw fail('Choisis un salon textuel où le bot peut envoyer des messages.');
    await i.deferReply({flags:MessageFlags.Ephemeral});
    if(this.access&&!this.isExempt(i.user.id)&&!this.access.channelAllowed(i.guildId,this.commandContext(i).channelId,this.commandContext(i).channelKind))throw fail('Ce salon n’est pas autorisé pour le bot.',403);
    const message=await i.channel.send(dashboardPayload(this.config,this.snapshot(i.guildId===this.config.guildId&&this.music?.connection?.joinConfig?.guildId===i.guildId&&(!this.access||this.access.data.enabled&&this.access.guildAllowed(i.guildId)&&this.access.channelAllowed(i.guildId,this.music.channel,'voice')&&this.access.channelAllowed(i.guildId,this.commandContext(i).channelId,this.commandContext(i).channelKind))?this.music.channel:undefined)));
    if(this.config.music&&i.guildId===this.config.guildId)this.liveDashboard?.register(message);
    await i.editReply({content:'Panneau installé. Tu peux épingler le message dans ce salon.',allowedMentions:{parse:[]}});
  }
  async menuInteraction(i,channel) {
    const action=i.customId.slice(menuPrefix.length);
    if(i.isButton()) {
      if(!menuActions.has(action))return;
      if(action==='cinema')return this.launchCinema(i,channel);
      this.access?.assert(i.user.id,'music',this.commandContext(i));
      if(!this.config.music)throw fail('Le module musique est désactivé.',404);
      if(i.guildId===this.config.guildId)this.liveDashboard?.adopt(i.message,this.client.user?.id);
      if(queryActions.has(action)) {
        if(!channel)throw fail('Rejoins un salon vocal avant de rechercher.',403);
        this.access?.assert(i.user.id,'music',this.cachedAccessContext(i.user.id,channel));
        return i.showModal(searchModal(action));
      }
      await i.deferReply({flags:MessageFlags.Ephemeral});
      await this.authorized(i.user.id,channel,'music');
      this.access?.assert(i.user.id,'music',this.commandContext(i));
      if(action==='queue')return i.editReply(queuePayload(this.snapshot(channel),this.config));
      if(action==='radio') {
        const tracks=await this.nav.random();
        this.access?.assert(i.user.id,'music',this.commandContext(i));
        const n=await this.enqueue(i.user.id,channel,tracks);
        return i.editReply({content:n+' titre(s) aléatoire(s) ajouté(s).',allowedMentions:{parse:[]}});
      }
      await this.control(i.user.id,channel,action);
      return i.editReply({content:{pause:'Lecture en pause.',resume:'Lecture reprise.',skip:'Morceau suivant.',stop:'Lecture arrêtée.'}[action],allowedMentions:{parse:[]}});
    }
    this.access?.assert(i.user.id,'music',this.commandContext(i));
    if(!this.config.music)throw fail('Le module musique est désactivé.',404);
    if(i.isModalSubmit()&&action.startsWith('query:')) {
      const kind=action.slice(6);if(!queryActions.has(kind))return;
      await i.deferReply({flags:MessageFlags.Ephemeral});
      await this.authorized(i.user.id,channel,'music');
      const query=i.fields.getTextInputValue('query').trim().slice(0,120);
      if(!query)throw fail('Saisis un titre, un artiste ou un nom.');
      if(kind==='search'){const tracks=await this.nav.search(query);this.access?.assert(i.user.id,'music',this.commandContext(i));this.access?.assert(i.user.id,'music',this.cachedAccessContext(i.user.id,channel));return i.editReply(searchResultPayload(tracks,this.config.names?.music,this.config.dashboard?.musicColor));}
      const tracks=kind==='album'?await this.nav.album(query):await this.nav.playlist(query);
      this.access?.assert(i.user.id,'music',this.commandContext(i));
      const n=await this.enqueue(i.user.id,channel,tracks);
      return i.editReply({content:n+' titre(s) ajouté(s).',allowedMentions:{parse:[]}});
    }
    if(i.isStringSelectMenu()&&action==='select') {
      await i.deferReply({flags:MessageFlags.Ephemeral});
      await this.authorized(i.user.id,channel,'music');
      const values=[...new Set(i.values||[])];
      if(!values.length||values.length>5)throw fail('Sélectionne entre un et cinq morceaux.');
      const tracks=await Promise.all(values.map(id=>this.nav.song(id)));
      this.access?.assert(i.user.id,'music',this.commandContext(i));
      const n=await this.enqueue(i.user.id,channel,tracks);
      return i.editReply({content:n+' titre(s) ajouté(s).',allowedMentions:{parse:[]}});
    }
  }
  async sendScheduledDm(recipientId,message,nonce){
    const user=await this.client.users.fetch(recipientId);
    if(user.bot)throw fail('Le destinataire doit être un utilisateur.',400);
    const stop=new ButtonBuilder().setCustomId('mediahub:scheduled-dm:stop').setLabel('Arrêter les messages programmés').setStyle(ButtonStyle.Secondary);
    await user.send({content:message,nonce,enforceNonce:true,allowedMentions:{parse:[]},components:[new ActionRowBuilder().addComponents(stop)]});
  }
  async dmPreference(i){
    const blocked=i.customId==='mediahub:scheduled-dm:stop';
    try{
      if(!this.dmScheduler)throw fail('Messages programmés indisponibles.',503);
      this.dmScheduler.setOptOut(i.user.id,blocked);
      const components=blocked?[new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('mediahub:scheduled-dm:allow').setLabel('Autoriser à nouveau').setStyle(ButtonStyle.Secondary))]:[];
      await i.reply({content:blocked?'Tu ne recevras plus de messages programmés de ce bot.':'Les futurs messages programmés sont autorisés. Les anciennes programmations restent en pause.',components,allowedMentions:{parse:[]}});
    }catch{try{await i.reply({content:'Impossible de modifier tes préférences. Réessaie plus tard.',allowedMentions:{parse:[]}});}catch{}}
  }
  async interaction(i) {
    if(!i.guildId&&i.isButton()&&i.message?.author?.id===this.client.user?.id&&['mediahub:scheduled-dm:stop','mediahub:scheduled-dm:allow'].includes(i.customId))return this.dmPreference(i);
    if(!i.guildId&&i.isChatInputCommand())return this.privateInteraction(i);
    if(!i.guildId||(i.guildId!==this.config.guildId&&!this.access?.guildAllowed(i.guildId)&&!this.isExempt(i.user.id))){if(i.guildId&&i.isChatInputCommand())try{await i.reply({content:'Ce serveur n’est pas autorisé.',flags:MessageFlags.Ephemeral});}catch{}return;}
    const chat=i.isChatInputCommand();
    const menu=(i.isButton()||i.isModalSubmit()||i.isStringSelectMenu())&&i.customId?.startsWith(menuPrefix);
    if(!chat&&!menu)return;
    try {
      const channel=this.voiceChannel(i.user.id,i.guildId);
      if(this.access&&!this.isExempt(i.user.id)&&!(chat&&i.commandName==='admin'&&this.isAdmin(i.user.id))){
        const context=this.commandContext(i);
        if(!this.access.channelAllowed(i.guildId,context.channelId,context.channelKind))throw fail('Ce salon n’est pas autorisé pour le bot.',403);
        if(channel&&(menu||chat&&i.commandName!=='dashboard')&&!this.access.channelAllowed(i.guildId,channel,'voice'))throw fail('Ce salon vocal n’est pas autorisé.',403);
      }
      if(menu)return await this.menuInteraction(i,channel);
      if(i.commandName==='dashboard')return await this.postDashboard(i);
      if(i.commandName==='admin')return await this.launchCinema(i,channel,true);
      if(i.commandName==='cinema')return await this.launchCinema(i,channel);
      if(!this.config.music)return;
      this.access?.assert(i.user.id,'music',this.commandContext(i));
      await i.deferReply({flags:MessageFlags.Ephemeral});
      await this.authorized(i.user.id,channel,'music');
      this.access?.assert(i.user.id,'music',this.commandContext(i));
      const query=i.options.getString('recherche')||'';
      if(['play','album','playlist','radio'].includes(i.commandName)) {
        const tracks=i.commandName==='play'?(await this.nav.search(query)).slice(0,1):i.commandName==='album'?await this.nav.album(query):i.commandName==='playlist'?await this.nav.playlist(query):await this.nav.random();
        this.access?.assert(i.user.id,'music',this.commandContext(i));
        const n=await this.enqueue(i.user.id,channel,tracks);
        await i.editReply({content:n+' titre(s) ajouté(s).',allowedMentions:{parse:[]}});
      } else if (i.commandName==='queue') {
        await i.editReply({content:queueText(this.snapshot(channel)),allowedMentions:{parse:[]}});
      } else {
        await this.control(i.user.id,channel,i.commandName);await i.editReply('Commande effectuée.');
      }
    } catch(e) {
      const content=e.status&&e.status<500?e.message:'Erreur de service. Vérifie les journaux du conteneur.';
      if(!e.status||e.status>=500)console.warn('[Discord] Erreur de traitement d’interaction (code '+discordErrorCode(e)+').');
      try {if(i.deferred||i.replied)await i.editReply(content);else await i.reply({content,flags:MessageFlags.Ephemeral});}catch(error){console.warn('[Discord] Réponse à l’interaction impossible (code '+discordErrorCode(error)+').');}
    }
  }
}
