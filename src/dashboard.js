import {
  ActionRowBuilder,ButtonBuilder,ButtonStyle,ModalBuilder,TextInputBuilder,TextInputStyle,
  StringSelectMenuBuilder,SlashCommandBuilder,PermissionsBitField,escapeMarkdown,
  ContainerBuilder,TextDisplayBuilder,SectionBuilder,SeparatorBuilder,SeparatorSpacingSize,MessageFlags,ThumbnailBuilder
} from 'discord.js';

export const menuPrefix='mediahub:v1:';
export const menuActions=new Set(['search','album','playlist','radio','queue','pause','resume','skip','stop','cinema']);
export const queryActions=new Set(['search','album','playlist']);
const id=action=>menuPrefix+action;
const clean=(value,max=100)=>{
  let result='';
  for(const char of String(value||'').trim()){
    if(result.length+char.length>max)break;
    result+=char;
  }
  return result;
};
const button=(action,label,emoji,style=ButtonStyle.Secondary)=>new ButtonBuilder().setCustomId(id(action)).setLabel(label).setEmoji(emoji).setStyle(style);
const text=content=>new TextDisplayBuilder().setContent(content);
const separator=()=>new SeparatorBuilder().setDivider(true).setSpacing(SeparatorSpacingSize.Small);
const row=(...buttons)=>new ActionRowBuilder().addComponents(...buttons);
const color=(value,fallback)=>Number.isInteger(value)&&value>=0&&value<=0xffffff?value:fallback;
const musicColor=config=>color(config?.dashboard?.musicColor,0xC23868);
const cinemaColor=config=>color(config?.dashboard?.cinemaColor,0xE5484D);
const layout=components=>({flags:MessageFlags.IsComponentsV2,components,allowedMentions:{parse:[]}});
const musicControls=()=>row(
  button('pause','Pause','⏸️'),
  button('resume','Reprendre','▶️',ButtonStyle.Success),
  button('skip','Suivant','⏭️'),
  button('stop','Arrêter','⏹️',ButtonStyle.Danger)
);

export function dashboardCommand({adminOverride=false}={}) {
  const cmd=new SlashCommandBuilder().setName('dashboard').setDescription('Installer le menu Media Hub dans ce salon');
  cmd.setDefaultMemberPermissions(adminOverride?null:PermissionsBitField.Flags.ManageGuild);
  return cmd.toJSON();
}
export function dashboardPayload(config,state={current:null,queue:[],status:'idle'},coverName) {
  const title=escapeMarkdown(config.dashboard?.title||'Media Hub');
  const musicName=escapeMarkdown(config.names?.music||'Navidrome');
  const cinemaName=config.names?.cinema||'Jellyfin';
  const components=[text('# '+title+'\nRejoins un salon vocal pour écouter de la musique ou organiser une séance de cinéma.')];

  if(config.music) {
    const music=new ContainerBuilder().setAccentColor(musicColor(config))
      .addTextDisplayComponents(text('## 🎧 '+musicName+'\nParcours ta bibliothèque musicale et crée ta file d’attente.'))
      .addActionRowComponents(row(
        button('search','Rechercher un titre','🔎',ButtonStyle.Primary),
        button('album','Albums','💿'),
        button('playlist','Playlists','📋'),
        button('radio','Aléatoire','🔀')
      ))
      .addSeparatorComponents(separator())
      .addTextDisplayComponents(text('### En cours de lecture'));
    const playing=nowPlayingText(state);
    if(state.current&&coverName)music.addSectionComponents(new SectionBuilder()
      .addTextDisplayComponents(text(playing))
      .setThumbnailAccessory(new ThumbnailBuilder().setURL('attachment://'+coverName).setDescription('Pochette du morceau')));
    else music.addTextDisplayComponents(text(playing));
    const next=state.queue?.[0];
    music.addSectionComponents(new SectionBuilder()
        .addTextDisplayComponents(text(next?'**À suivre** · '+trackLabel(next)+'\n-# '+(state.queueCount??state.queue.length)+' titre(s) en attente.':'-# Aucun titre en attente.'))
        .setButtonAccessory(button('queue','File d’attente','🎵')))
      .addActionRowComponents(musicControls());
    components.push(music);
  }
  if(config.cinema) {
    const cinema=new ContainerBuilder().setAccentColor(cinemaColor(config))
      .addSectionComponents(new SectionBuilder()
        .addTextDisplayComponents(text('## 🎬 '+escapeMarkdown(cinemaName)+'\nRetrouve tes films et séries dans une séance synchronisée.'))
        .setButtonAccessory(button('cinema','Ouvrir','🍿',ButtonStyle.Primary)))
      .addTextDisplayComponents(text('-# Lance la séance depuis le chat du salon vocal.'));
    components.push(cinema);
  }
  if(config.music)components.push(text('-# La lecture en cours est visible dans ce salon. Les recherches et la file détaillée restent privées.'));
  else components.push(text('-# Rejoins un salon vocal pour lancer une séance.'));
  return layout(components);
}
export function searchModal(action) {
  if(!queryActions.has(action))throw new Error('Action de recherche inconnue');
  const label={search:'Titre ou artiste',album:'Nom de l’album',playlist:'Nom de la playlist'}[action];
  const modal=new ModalBuilder().setCustomId(id('query:'+action)).setTitle({search:'Rechercher de la musique',album:'Ajouter un album',playlist:'Ajouter une playlist'}[action]);
  const input=new TextInputBuilder().setCustomId('query').setLabel(label).setStyle(TextInputStyle.Short).setRequired(true).setMinLength(1).setMaxLength(120);
  return modal.addComponents(new ActionRowBuilder().addComponents(input));
}
export function searchResultPayload(tracks,serviceName='Navidrome',accent=0xC23868) {
  const unique=[...new Map(tracks.map(track=>[track.id,track])).values()].filter(track=>typeof track.id==='string'&&track.id.length>0&&track.id.length<=100).slice(0,20);
  if(!unique.length)return {content:'Aucun morceau trouvé.',components:[],allowedMentions:{parse:[]}};
  const options=unique.map(track=>{
    const description=clean([track.artist,track.album].filter(Boolean).join(' · '));
    return {label:clean(track.title)||'Sans titre',value:track.id,...(description?{description}:{})};
  });
  const select=new StringSelectMenuBuilder().setCustomId(id('select')).setPlaceholder('Sélectionne les morceaux à ajouter').setMinValues(1).setMaxValues(Math.min(5,options.length)).addOptions(options);
  return layout([new ContainerBuilder().setAccentColor(color(accent,0xC23868))
    .addTextDisplayComponents(text('## 🔎 '+escapeMarkdown(serviceName)+' · Résultats\n'+unique.length+' titre'+(unique.length>1?'s':'')+' disponible'+(unique.length>1?'s':'')+'. Choisis jusqu’à cinq morceaux.'))
    .addActionRowComponents(row(select))]);
}
const statusName=state=>({playing:'En lecture',paused:'En pause',autopaused:'En pause',buffering:'Chargement',idle:'En attente'}[state.status]||'En attente');
const trackLabel=t=>[escapeMarkdown(clean(t.title,100)||'Sans titre'),escapeMarkdown(clean(t.artist,80))].filter(Boolean).join(' — ');
const seconds=value=>Number.isFinite(value)?Math.max(0,Math.floor(value)):0;
const time=value=>{const s=seconds(value),h=Math.floor(s/3600),m=Math.floor(s/60)%60;return (h?h+':'+String(m).padStart(2,'0'):m)+':'+String(s%60).padStart(2,'0');};
export function nowPlayingText(state) {
  const t=state.current;
  if(!t)return '**⚪ En attente**\nAucun morceau en cours. Rechercher un titre pour commencer.';
  const duration=seconds(t.duration),position=duration?Math.min(seconds(state.position),duration):seconds(state.position);
  const filled=duration?Math.floor(position/duration*12):0;
  const bar=duration?'`'+'━'.repeat(filled)+'─'.repeat(12-filled)+'`  '+time(position)+' / '+time(duration):'Temps écoulé : '+time(position);
  const status=({playing:'🟢 En lecture',paused:'⏸️ En pause',autopaused:'⏸️ En pause',buffering:'⏳ Chargement'})[state.status]||'⏳ Chargement';
  const location=state.channelId&&/^\d{17,20}$/.test(state.channelId)?' · <#'+state.channelId+'>':'';
  return '**'+escapeMarkdown(clean(t.title,100)||'Sans titre')+'**\n'+[t.artist,t.album].map(v=>escapeMarkdown(clean(v,80))).filter(Boolean).join(' · ')+'\n'+status+location+'\n'+bar;
}
export function queuePayload(state,config={}) {
  const serviceName=escapeMarkdown(config.names?.music||'Navidrome');
  const card=new ContainerBuilder().setAccentColor(musicColor(config))
    .addTextDisplayComponents(text('## 🎧 '+serviceName+' · Lecteur\n'+nowPlayingText(state)))
    .addSeparatorComponents(separator())
    .addTextDisplayComponents(text('### File d’attente\n'+(state.queue.length?state.queue.slice(0,10).map((t,index)=>(index+1)+'. '+trackLabel(t)).join('\n')+(state.queue.length>10?'\n-# Et '+(state.queue.length-10)+' autre(s).':''):'Pas de titre en attente.')));
  if(state.current)card.addActionRowComponents(musicControls());
  return layout([card]);
}
export function queueText(state) {
  const lines=[state.current?'**'+statusName(state)+' :** '+trackLabel(state.current):'Aucune lecture.',state.queue.length?'**File d’attente** ('+state.queue.length+' titres affichables)':'File d’attente vide.',...state.queue.slice(0,15).map((t,index)=>(index+1)+'. '+trackLabel(t))];
  return lines.join('\n').slice(0,1850);
}
