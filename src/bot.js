import {Client,GatewayIntentBits,SlashCommandBuilder,MessageFlags,PermissionsBitField,Events,ChannelType,ApplicationFlags} from 'discord.js';
import {joinVoiceChannel,createAudioPlayer,createAudioResource,AudioPlayerStatus,VoiceConnectionStatus,entersState,StreamType} from '@discordjs/voice';
import {spawn} from 'node:child_process';
import {Readable} from 'node:stream';
import {StartupError} from './startup.js';
import {ActivityLaunches} from './activity-launches.js';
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
function command(name,description,option) {
  const cmd=new SlashCommandBuilder().setName(name).setDescription(description);
  if(option)cmd.addStringOption(o=>o.setName('recherche').setDescription(option).setRequired(true).setMaxLength(120));
  return cmd.toJSON();
}
export class Bot {
  constructor(config,navidrome) {
    this.config=config;this.nav=navidrome;
    this.client=new Client({intents:[GatewayIntentBits.Guilds,GatewayIntentBits.GuildVoiceStates]});
    this.music=null;this.activityLaunches=new ActivityLaunches();
    this.liveDashboard=new LiveDashboard({config,nav:navidrome,snapshot:()=>this.snapshot(this.music?.channel)});
    this.client.on(Events.InteractionCreate,i=>this.interaction(i));
    this.client.on(Events.VoiceStateUpdate,(oldState,newState)=>{
      const m=this.music;
      if(!m || oldState.guild.id!==this.config.guildId) return;
      if(newState.id===this.client.user?.id && newState.channelId!==m.channel) this.stop();
      else if(oldState.channelId===m.channel && oldState.channel?.members.filter(x=>!x.user.bot).size===0) this.stop();
    });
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
    const cmds=[dashboardCommand()];
    if(this.config.cinema) cmds.push(command('cinema','Ouvrir '+(this.config.names?.cinema||'Jellyfin')+' dans le salon vocal'));
    if(this.config.music) cmds.push(command('play','Ajouter un morceau '+(this.config.names?.music||'Navidrome'),'Titre ou artiste'),command('album','Ajouter un album','Nom de l’album'),command('playlist','Ajouter une playlist','Nom de la playlist'),command('radio','Ajouter des titres aléatoires'),command('queue','Afficher la file musicale'),command('pause','Mettre en pause'),command('resume','Reprendre'),command('skip','Passer au morceau suivant'),command('stop','Arrêter et quitter le vocal'));
    this.startupStage='commandes slash';
    console.log('Serveur trouvé. Enregistrement des commandes…');
    await guild.commands.set(cmds);
    console.log('Bot connecté ; commandes enregistrées.');
    await this.liveDashboard.start(this.client);
    if(this.config.cinema)void this.checkActivitySettings();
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
    const guild=this.client.guilds.cache.get(this.config.guildId);
    if(!guild || !channel || guild.voiceStates.cache.get(user)?.channelId!==channel) throw fail('Rejoins le salon vocal du serveur configuré.',403);
    const voice=guild.channels.cache.get(channel);
    if(voice?.type!==ChannelType.GuildVoice) throw fail('Utilise un salon vocal classique.',403);
    return {guild,voice};
  }
  async authorized(user,channel) {
    const {guild,voice}=this.voiceMembership(user,channel);
    if(this.config.roleId) {
      const member=await guild.members.fetch({user,force:true});
      if(!member.roles.cache.has(this.config.roleId)) throw fail('Rôle Discord requis.',403);
    }
    return voice;
  }
  authorizeCinemaInteraction(i,channel) {
    // Interaction member roles and the Gateway voice-state cache are already supplied by Discord.
    // No HTTP, Jellyfin, or member fetch before the initial launch response (3 s deadline).
    this.voiceMembership(i.user.id,channel);
    if(this.config.roleId){
      const roles=i.member?.roles;
      if(!(Array.isArray(roles)?roles.includes(this.config.roleId):roles?.cache?.has(this.config.roleId)))throw fail('Rôle Discord requis.',403);
    }
  }
  async launchCinema(i,channel) {
    if(!this.config.cinema)throw fail('Le module cinéma est désactivé.',404);
    this.authorizeCinemaInteraction(i,channel);
    if(i.channelId!==channel)return i.reply({content:'Ouvre le chat de ton salon vocal <#'+channel+'> et lance **/cinema**. Tu peux aussi utiliser le lanceur d’Activités Discord.',flags:MessageFlags.Ephemeral,allowedMentions:{parse:[]}});
    if(i.memberPermissions&&!i.memberPermissions.has(PermissionsBitField.Flags.UseEmbeddedActivities))throw fail('Permission Utiliser les activités manquante dans ce salon vocal.',403);
    const finish=this.activityLaunches?.begin(channel,i.user.id);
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
    return this.client.guilds.cache.get(this.config.guildId)?.voiceStates.cache.get(user)?.channelId===channel;
  }
  voiceChannel(user) {
    return this.client.guilds.cache.get(this.config.guildId)?.voiceStates.cache.get(user)?.channelId;
  }
  snapshot(channel,limit=30) {
    const m=this.music;
    if(!m||m.channel!==channel)return {current:null,queue:[],status:'idle',position:0,queueCount:0};
    const state=m.player.state;
    return {current:m.current,queue:m.queue.slice(0,limit),queueCount:m.queue.length,status:m.current&&state.status==='idle'?'buffering':state.status,position:Math.max(0,(state.resource?.playbackDuration||0)/1000),channelId:m.channel};
  }
  async enqueue(user,channel,tracks) {
    const voice=await this.authorized(user,channel);
    if(!tracks.length)throw fail('Aucun résultat.');
    if(tracks.length>100) tracks=tracks.slice(0,100);
    if(this.music && this.music.channel!==channel)throw fail('Le bot est déjà utilisé dans un autre salon.');
    if(!this.music) {
      const perms=voice.permissionsFor(voice.guild.members.me);
      if(!perms?.has([PermissionsBitField.Flags.Connect,PermissionsBitField.Flags.Speak]))throw fail('Le bot a besoin des permissions Connexion et Parler.',403);
      const connection=joinVoiceChannel({channelId:channel,guildId:voice.guild.id,adapterCreator:voice.guild.voiceAdapterCreator,selfDeaf:true,selfMute:false});
      const player=createAudioPlayer();
      const m={channel,connection,player,queue:[],current:null,job:null,busy:false,closed:false};
      this.music=m;
      connection.subscribe(player);
      player.on('stateChange',()=>this.liveDashboard?.request());
      player.on(AudioPlayerStatus.Idle,()=>{if(m.current){this.cleanupJob(m);m.current=null;}void this.advance(m);});
      player.on('error',()=>{console.warn('Erreur de lecture audio.');this.cleanupJob(m);m.current=null;void this.advance(m);});
      connection.on('error',()=>{if(this.music===m)this.stop();});
      connection.on(VoiceConnectionStatus.Disconnected,()=>{if(this.music===m)this.stop();});
      try {await entersState(connection,VoiceConnectionStatus.Ready,20000);}
      catch {if(this.music===m)this.stop();throw fail('Impossible de rejoindre le vocal (vérifie permissions et réseau).',502);}
    }
    const m=this.music;
    if(!m || m.channel!==channel)throw fail('Connexion vocale interrompue.');
    if(m.queue.length+tracks.length>200)throw fail('File pleine (200 titres maximum).');
    m.queue.push(...tracks);
    void this.advance(m);
    this.liveDashboard?.request();
    return tracks.length;
  }
  cleanupJob(m) {
    if(!m.job)return;
    const job=m.job;m.job=null;job.abort.abort();job.ffmpeg?.kill('SIGKILL');job.input?.destroy();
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
      const error=()=>{if(m.job!==job)return;this.cleanupJob(m);m.current=null;m.player.stop(true);};
      ffmpeg.on('error',error);input.on('error',error);ffmpeg.stdin.on('error',()=>{});
      ffmpeg.on('exit',code=>{if(code && m.job===job)error();});
      input.pipe(ffmpeg.stdin);
      m.player.play(createAudioResource(ffmpeg.stdout,{inputType:StreamType.OggOpus}));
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
  async control(user,channel,action) {
    await this.authorized(user,channel);
    const m=this.music;
    if(!m || m.channel!==channel)throw fail('Le bot ne joue pas dans ton salon.');
    if(action==='stop')this.stop();
    else if(action==='pause')m.player.pause();
    else if(action==='resume')m.player.unpause();
    else if(action==='skip'){this.cleanupJob(m);m.current=null;m.player.stop(true);void this.advance(m);}
    else throw fail('Action inconnue.');
    this.liveDashboard?.request();
  }
  async postDashboard(i) {
    if(!i.memberPermissions?.has(PermissionsBitField.Flags.ManageGuild))throw fail('Seule une personne pouvant gérer le serveur peut installer ce menu.',403);
    if(!i.channel?.isSendable())throw fail('Choisis un salon textuel où le bot peut envoyer des messages.');
    await i.deferReply({flags:MessageFlags.Ephemeral});
    const message=await i.channel.send(dashboardPayload(this.config,this.snapshot(this.music?.channel)));
    if(this.config.music)this.liveDashboard?.register(message);
    await i.editReply({content:'Panneau installé. Tu peux épingler le message dans ce salon.',allowedMentions:{parse:[]}});
  }
  async menuInteraction(i,channel) {
    const action=i.customId.slice(menuPrefix.length);
    if(i.isButton()) {
      if(!menuActions.has(action))return;
      this.liveDashboard?.adopt(i.message,this.client.user?.id);
      if(action==='cinema')return this.launchCinema(i,channel);
      if(!this.config.music)throw fail('Le module musique est désactivé.',404);
      if(queryActions.has(action)) {
        if(!channel)throw fail('Rejoins un salon vocal avant de rechercher.',403);
        return i.showModal(searchModal(action));
      }
      await i.deferReply({flags:MessageFlags.Ephemeral});
      await this.authorized(i.user.id,channel);
      if(action==='queue')return i.editReply(queuePayload(this.snapshot(channel),this.config));
      if(action==='radio') {
        const n=await this.enqueue(i.user.id,channel,await this.nav.random());
        return i.editReply({content:n+' titre(s) aléatoire(s) ajouté(s).',allowedMentions:{parse:[]}});
      }
      await this.control(i.user.id,channel,action);
      return i.editReply({content:{pause:'Lecture en pause.',resume:'Lecture reprise.',skip:'Morceau suivant.',stop:'Lecture arrêtée.'}[action],allowedMentions:{parse:[]}});
    }
    if(!this.config.music)throw fail('Le module musique est désactivé.',404);
    if(i.isModalSubmit()&&action.startsWith('query:')) {
      const kind=action.slice(6);if(!queryActions.has(kind))return;
      await i.deferReply({flags:MessageFlags.Ephemeral});
      await this.authorized(i.user.id,channel);
      const query=i.fields.getTextInputValue('query').trim().slice(0,120);
      if(!query)throw fail('Saisis un titre, un artiste ou un nom.');
      if(kind==='search')return i.editReply(searchResultPayload(await this.nav.search(query),this.config.names?.music,this.config.dashboard?.musicColor));
      const tracks=kind==='album'?await this.nav.album(query):await this.nav.playlist(query);
      const n=await this.enqueue(i.user.id,channel,tracks);
      return i.editReply({content:n+' titre(s) ajouté(s).',allowedMentions:{parse:[]}});
    }
    if(i.isStringSelectMenu()&&action==='select') {
      await i.deferReply({flags:MessageFlags.Ephemeral});
      await this.authorized(i.user.id,channel);
      const values=[...new Set(i.values||[])];
      if(!values.length||values.length>5)throw fail('Sélectionne entre un et cinq morceaux.');
      const tracks=await Promise.all(values.map(id=>this.nav.song(id)));
      const n=await this.enqueue(i.user.id,channel,tracks);
      return i.editReply({content:n+' titre(s) ajouté(s).',allowedMentions:{parse:[]}});
    }
  }
  async interaction(i) {
    if(i.guildId!==this.config.guildId)return;
    const chat=i.isChatInputCommand();
    const menu=(i.isButton()||i.isModalSubmit()||i.isStringSelectMenu())&&i.customId?.startsWith(menuPrefix);
    if(!chat&&!menu)return;
    try {
      const channel=this.voiceChannel(i.user.id);
      if(menu)return await this.menuInteraction(i,channel);
      if(i.commandName==='dashboard')return await this.postDashboard(i);
      if(i.commandName==='cinema')return await this.launchCinema(i,channel);
      if(!this.config.music)return;
      await i.deferReply({flags:MessageFlags.Ephemeral});
      await this.authorized(i.user.id,channel);
      const query=i.options.getString('recherche')||'';
      if(['play','album','playlist','radio'].includes(i.commandName)) {
        const tracks=i.commandName==='play'?(await this.nav.search(query)).slice(0,1):i.commandName==='album'?await this.nav.album(query):i.commandName==='playlist'?await this.nav.playlist(query):await this.nav.random();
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
