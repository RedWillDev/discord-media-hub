import './style.css';
import {DiscordSDK} from '@discord/embedded-app-sdk';
import Hls from 'hls.js';

const $=id=>document.getElementById(id);
const video=$('video');
const prefix=window.location.hostname.endsWith('.discordsays.com')?'/.proxy/api':'/api';
let session=null,sdk=null,hls=null,room=null,loaded=null,allowPlay=false,updating=false,seekInProgress=false,tab='cinema',stopped=false,polling=false;
function displayError(message){$('error').textContent=message;$('error').hidden=false;}
function clearError(){$('error').hidden=true;}
async function api(path,body) {
  const headers={};if(session)headers.Authorization='Bearer '+session;
  if(body!==undefined)headers['Content-Type']='application/json';
  const r=await fetch(prefix+path,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body)});
  const data=await r.json().catch(()=>({error:'Réponse du serveur invalide.'}));
  if(!r.ok){const e=new Error(data.error||'Erreur du serveur.');e.status=r.status;throw e;}return data;
}
function fmt(t){t=Math.floor(Math.max(0,Number(t)||0));return Math.floor(t/60)+':'+String(t%60).padStart(2,'0');}
function updateTime() {
  $('time').textContent=fmt(video.currentTime)+' / '+fmt(room?.item?.duration||video.duration);
  if(!seekInProgress)$('seek').value=String(video.currentTime||0);
}
function row(item,type,onClick,disabled=false) {
  const b=document.createElement('button');b.type='button';b.className='media-row';b.disabled=disabled;
  const icon=document.createElement('span');icon.className='tile-icon';icon.textContent=type==='movie'?'▶':'♫';
  const detail=document.createElement('span');detail.className='details';
  const title=document.createElement('strong');title.textContent=item.title;
  const sub=document.createElement('small');sub.textContent=type==='movie'?[item.year,item.duration?fmt(item.duration):null].filter(Boolean).join(' · '):[item.artist,item.album].filter(Boolean).join(' · ');
  detail.append(title,sub);const action=document.createElement('span');action.className='action';action.textContent=type==='movie'?'Choisir':'+ Ajouter';
  b.append(icon,detail,action);b.addEventListener('click',()=>act(onClick));return b;
}
async function act(fn){try{clearError();await fn();}catch(e){displayError(e.message);}}
async function searchMovies() {
  const items=await api('/movies?q='+encodeURIComponent($('movieQuery').value));
  $('movies').replaceChildren(...items.map(item=>row(item,'movie',async()=>{if(!room?.canControl)throw new Error('Seul l’organisateur peut choisir.');await api('/room/select',{id:item.id});await refreshRoom();},!room?.canControl)));
  if(!items.length)$('movies').textContent='Aucun résultat.';
}
async function searchSongs() {
  const items=await api('/music/search?q='+encodeURIComponent($('songQuery').value));
  $('songs').replaceChildren(...items.map(item=>row(item,'song',async()=>{await api('/music/add',{id:item.id});await refreshMusic();})));
  if(!items.length)$('songs').textContent='Aucun résultat.';
}
async function loadVideo(state) {
  if(hls){hls.destroy();hls=null;}
  video.pause();video.removeAttribute('src');video.load();
  if(!state.item){loaded=null;$('emptyVideo').hidden=false;return;}
  const {url}=await api('/room/stream',{mediaVersion:state.mediaVersion});
  if(typeof url!=='string'||!/^\.\/media\/[A-Za-z0-9_-]{32}\.m3u8$/.test(url))throw new Error('Référence de lecture invalide.');
  const source=prefix+url.slice(1);
  loaded=state.mediaVersion;$('emptyVideo').hidden=true;
  if(Hls.isSupported()){
    const player=new Hls({maxBufferLength:30,backBufferLength:30});
    hls=player;player.loadSource(source);player.attachMedia(video);
    player.on(Hls.Events.ERROR,(_,data)=>{if(data.fatal&&hls===player){loaded=null;player.destroy();hls=null;displayError('Lecture vidéo impossible. Réessaie ou contacte l’administrateur.');}});
  } else if(video.canPlayType('application/vnd.apple.mpegurl'))video.src=source;
  else throw new Error('Ce client Discord ne prend pas en charge HLS.');
}
async function sync(state) {
  if(!state.item||loaded!==state.mediaVersion||video.readyState<1)return;
  updating=true;
  try {
    if(!seekInProgress&&Math.abs(video.currentTime-state.position)>2.0)video.currentTime=state.position;
    if(state.playing&&allowPlay&&video.paused){
      try{await video.play();}catch{$('toggleVideo').textContent='Activer le lecteur';}
    }else if(!state.playing&&!video.paused)video.pause();
  }finally{updating=false;}
}
async function refreshRoom(){
  const old=room;const next=await api('/room');room=next;
  $('nowTitle').textContent=next.item?.title||'Aucune vidéo';
  $('hostLabel').textContent=next.canControl?'Tu organises cette séance.':'Lecture synchronisée avec l’organisateur.';
  $('playStatus').textContent=next.playing?'En lecture':'En pause';
  $('toggleVideo').disabled=!next.item;
  $('toggleVideo').textContent=!allowPlay?'Activer le lecteur':next.canControl?(next.playing?'Pause':'Lecture'):(next.playing?'Lecture activée':'En attente');
  $('seek').disabled=!next.item||!next.canControl;
  $('seek').max=String(next.item?.duration||1);
  $('fullscreen').disabled=!next.item;
  if(next.mediaVersion!==loaded && next.item)await loadVideo(next);
  await sync(next);updateTime();
  if(old&&old.canControl!==next.canControl)await searchMovies();
}
async function refreshMusic() {
  const state=await api('/music/state');
  $('currentSong').textContent=state.current?.title||'Silence pour l’instant';
  $('currentArtist').textContent=state.current?[state.current.artist,state.current.album].filter(Boolean).join(' — '):'Ajoute un morceau depuis la bibliothèque.';
  $('queueCount').textContent=String(state.queue.length);
  $('queue').replaceChildren(...state.queue.map(item=>{const el=document.createElement('li');el.textContent=item.title+' — '+item.artist;return el;}));
}
async function setTab(value){
  tab=value;$('cinema').hidden=value!=='cinema';$('music').hidden=value!=='music';
  for(const [id,v] of [['tabCinema','cinema'],['tabMusic','music']]){$(id).classList.toggle('active',value===v);$(id).setAttribute('aria-pressed',String(value===v));}
  if(value==='music')await refreshMusic();else await refreshRoom();
}
$('tabCinema').addEventListener('click',()=>act(()=>setTab('cinema')));
$('tabMusic').addEventListener('click',()=>act(()=>setTab('music')));
$('movieForm').addEventListener('submit',e=>{e.preventDefault();void act(searchMovies);});
$('songForm').addEventListener('submit',e=>{e.preventDefault();void act(searchSongs);});
$('toggleVideo').addEventListener('click',()=>act(async()=>{
  if(!room?.item)return;
  if(!allowPlay){allowPlay=true;if(room.canControl&&!room.playing)await api('/room/control',{action:'play'});try{await video.play();}catch{};await refreshRoom();return;}
  if(room.canControl){await api('/room/control',{action:room.playing?'pause':'play'});await refreshRoom();}
  else if(room.playing){await video.play();}
}));
$('seek').addEventListener('pointerdown',()=>{seekInProgress=true;});
$('seek').addEventListener('pointercancel',()=>{seekInProgress=false;});
$('seek').addEventListener('change',()=>act(async()=>{seekInProgress=false;await api('/room/control',{action:'seek',position:Number($('seek').value)});await refreshRoom();}));
$('volume').addEventListener('input',()=>video.volume=Number($('volume').value));
$('fullscreen').addEventListener('click',()=>act(async()=>{if(video.requestFullscreen)await video.requestFullscreen();else if(video.webkitEnterFullscreen)video.webkitEnterFullscreen();else throw new Error('Plein écran indisponible sur ce client.');}));
video.addEventListener('timeupdate',updateTime);
video.addEventListener('loadedmetadata',()=>{if(room)void sync(room);});
video.addEventListener('ended',()=>{if(room?.canControl&&room.playing)void api('/room/control',{action:'pause'}).catch(()=>{});});
for(const button of document.querySelectorAll('[data-music]'))button.addEventListener('click',()=>act(async()=>{await api('/music/control',{action:button.dataset.music});await refreshMusic();}));
async function init(){
  const config=await api('/config');
  $('cinemaServiceName').textContent=config.names?.cinema||'Jellyfin';
  $('musicServiceName').textContent=config.names?.music||'Navidrome';
  $('tabCinema').textContent=config.names?.cinema||'Cinéma';
  $('tabMusic').textContent=config.names?.music||'Musique';
  if(!config.cinema)throw new Error('Activity désactivée. Le bot musical reste disponible via /play.');
  if(!new URLSearchParams(location.search).has('frame_id'))throw new Error('Ouvre Media Hub via /cinema dans le chat de ton salon vocal Discord.');
  sdk=new DiscordSDK(config.clientId);await sdk.ready();
  const {code}=await sdk.commands.authorize({client_id:config.clientId,response_type:'code',state:'',prompt:'none',scope:['identify']});
  const auth=await api('/token',{code,channelId:sdk.channelId,guildId:sdk.guildId});
  session=auth.session;
  await sdk.commands.authenticate({access_token:auth.access_token});
  $('status').classList.add('ready');$('status').textContent='Connecté';
  $('loading').hidden=true;$('app').hidden=false;$('tabMusic').hidden=!config.music;
  await refreshRoom();await searchMovies();
  const timer=setInterval(async()=>{
    if(stopped||polling)return;polling=true;
    try{await refreshRoom();if(tab==='music'&&config.music)await refreshMusic();}
    catch(e){displayError(e.message);if([401,403].includes(e.status)){stopped=true;clearInterval(timer);video.pause();if(hls)hls.destroy();$('status').textContent='Déconnecté';$('status').classList.remove('ready');}}
    finally{polling=false;}
  },2000);
}
init().catch(e=>{displayError(e.message);$('loading').hidden=true;$('status').textContent='Non connecté';});
