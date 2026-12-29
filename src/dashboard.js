import {ActionRowBuilder,ButtonBuilder,ButtonStyle,ModalBuilder,TextInputBuilder,TextInputStyle,StringSelectMenuBuilder,SlashCommandBuilder,PermissionsBitField,escapeMarkdown} from 'discord.js';

export const menuPrefix='mediahub:v1:';
export const menuActions=new Set(['search','album','playlist','radio','queue','pause','resume','skip','stop','cinema']);
export const queryActions=new Set(['search','album','playlist']);
const id=action=>menuPrefix+action;
const clean=(value,max=100)=>Array.from(String(value||'').trim()).slice(0,max).join('');
const button=(action,label,emoji,style=ButtonStyle.Secondary)=>new ButtonBuilder().setCustomId(id(action)).setLabel(label).setEmoji(emoji).setStyle(style);
export function dashboardCommand() {
  return new SlashCommandBuilder().setName('dashboard').setDescription('Installer le menu Media Hub dans ce salon').setDefaultMemberPermissions(PermissionsBitField.Flags.ManageGuild).toJSON();
}
export function dashboardPayload(config) {
  const musicName=config.names?.music||'Navidrome',cinemaName=config.names?.cinema||'Jellyfin';
  const sections=['# Media Hub','Rejoins un salon vocal, puis utilise les boutons ci-dessous.'];
  const components=[];
  if(config.music) {
    sections.push('**🎵 Musique · '+escapeMarkdown(musicName)+'** — recherche, albums, playlists et contrôles.');
    components.push(new ActionRowBuilder().addComponents(
      button('search','Rechercher','🔎',ButtonStyle.Primary),button('album','Album','💿'),button('playlist','Playlist','📋'),button('radio','Aléatoire','🔀')
    ),new ActionRowBuilder().addComponents(
      button('queue','File d’attente','🎵'),button('pause','Pause','⏸️'),button('resume','Reprendre','▶️'),button('skip','Suivant','⏭️'),button('stop','Arrêter','⏹️',ButtonStyle.Danger)
    ));
  }
  if(config.cinema) {
    sections.push('**🎬 Cinéma · '+escapeMarkdown(cinemaName)+'** — ouvre la séance depuis le chat du vocal.');
    components.push(new ActionRowBuilder().addComponents(button('cinema','Ouvrir '+cinemaName,'🎬',ButtonStyle.Primary)));
  }
  sections.push('Les résultats de recherche et les informations de file sont visibles uniquement par toi.');
  return {content:sections.join('\n\n'),components,allowedMentions:{parse:[]}};
}
export function searchModal(action) {
  if(!queryActions.has(action))throw new Error('Action de recherche inconnue');
  const label={search:'Titre ou artiste',album:'Nom de l’album',playlist:'Nom de la playlist'}[action];
  const modal=new ModalBuilder().setCustomId(id('query:'+action)).setTitle({search:'Rechercher de la musique',album:'Ajouter un album',playlist:'Ajouter une playlist'}[action]);
  const input=new TextInputBuilder().setCustomId('query').setLabel(label).setStyle(TextInputStyle.Short).setRequired(true).setMinLength(1).setMaxLength(120);
  return modal.addComponents(new ActionRowBuilder().addComponents(input));
}
export function searchResultPayload(tracks,serviceName='Navidrome') {
  const unique=[...new Map(tracks.map(track=>[track.id,track])).values()].filter(track=>typeof track.id==='string'&&track.id.length>0&&track.id.length<=100).slice(0,20);
  if(!unique.length)return {content:'Aucun morceau trouvé.',components:[],allowedMentions:{parse:[]}};
  const options=unique.map(track=>{
    const description=clean([track.artist,track.album].filter(Boolean).join(' · '));
    return {label:clean(track.title)||'Sans titre',value:track.id,...(description?{description}:{})};
  });
  const select=new StringSelectMenuBuilder().setCustomId(id('select')).setPlaceholder('Sélectionne les morceaux à ajouter').setMinValues(1).setMaxValues(Math.min(5,options.length)).addOptions(options);
  return {content:'**Résultats '+escapeMarkdown(serviceName)+'**\nChoisis jusqu’à cinq titres pour les ajouter au vocal.',components:[new ActionRowBuilder().addComponents(select)],allowedMentions:{parse:[]}};
}
export function queueText(state) {
  const status={playing:'Lecture',paused:'Pause',autopaused:'Pause',buffering:'Chargement',idle:'En attente'}[state.status]||'En attente';
  const lines=[state.current?'**'+status+' :** '+state.current.title+' — '+state.current.artist:'Aucune lecture.',state.queue.length?'**File d’attente** ('+state.queue.length+' titres affichables)':'File d’attente vide.',...state.queue.slice(0,15).map((t,index)=>(index+1)+'. '+t.title+' — '+t.artist)];
  return lines.join('\n').slice(0,1850);
}
