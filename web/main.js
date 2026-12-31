import './design-system.css';
import './style.css';
import './redflix.css';
import './redify.css';
import './admin.css';
import {DiscordSDK} from '@discord/embedded-app-sdk';
import Hls from 'hls.js';
import {createCinemaDisplay} from './cinema-display.js';
import {createCinemaOverlay} from './cinema-overlay.js';
import {createAutoPlayback} from './autoplay.js';
import {createPlaybackSync} from './playback-sync.js';
import {createPlayerDiagnostics,diagnosticRows} from './player-diagnostics.js';
import {detectCapabilities,nextPlaybackStrategy} from './client-capabilities.js';
import {createLibraryExplorer} from './library.js';
import {createMusicExplorer} from './music-library.js';
import {createPersonalAudio} from './personal-audio.js';
import {videoDimensions} from './video-metrics.js';
import {icon,setIcon,setIconLabel} from './icons.js';
import {createAdminPanel} from './admin.js';

const $=id=>document.getElementById(id);
const video=$('video');
function updateVideoDimensions(){
  const dimensions=videoDimensions(video.videoWidth,video.videoHeight),badge=$('videoQuality');
  if(!dimensions){badge.hidden=true;badge.textContent='';$('screen').style.removeProperty('--video-aspect');return;}
  badge.textContent=dimensions.label;badge.title='Dimensions réellement décodées · format '+dimensions.ratio;badge.hidden=false;
  $('screen').style.setProperty('--video-aspect',dimensions.aspect);
}
function resetVideoDimensions(){$('videoQuality').hidden=true;$('videoQuality').textContent='';$('screen').style.removeProperty('--video-aspect');}
const capabilities=detectCapabilities(video);
const overlay=createCinemaOverlay({document,panel:$('cinemaPlayer'),video,controls:document.querySelector('.cinema-controls'),settingsButton:$('playerSettings'),keepVisible:()=>!$('debugPanel').hidden||!$('cinemaError').hidden});
const display=createCinemaDisplay({document,panel:$('cinemaPlayer'),button:$('fullscreen'),background:[document.querySelector('header'),document.querySelector('.tabs'),$('catalogView'),document.querySelector('.rf-watch-nav'),document.querySelector('footer'),$('music')],onChange:overlay.setExpanded});
const prefix=window.location.hostname.endsWith('.discordsays.com')?'/.proxy/api':'/api';
let session=null,sdk=null,hls=null,room=null,loaded=null,seekInProgress=false,tab='cinema',stopped=false,polling=false;
let readyRequest=null;
let currentTransport=null,currentStrategy=null,currentCopyAudio=true,fallbackChoice=null,directTimeout=null;
const synchronizer=createPlaybackSync(video),diagnostics=createPlayerDiagnostics(video);
let debugRemote=null,debugTimer=null,debugFetching=null,debugRows=[],debugFetchedAt=0,failedStream=null;
let trackVersion=null,trackOptions={audio:[],subtitles:[],defaultAudio:null},tracksReady=false,audioIndex=null,subtitleIndex=null,loadedKey=null,videoLoading=null,videoGeneration=0,subtitleGeneration=0;
function readPlayerPreferences(){try{const p=JSON.parse(localStorage.getItem('mediahub.player.v1')||'{}');return {volume:Number.isFinite(p.volume)?Math.max(0,Math.min(1,p.volume)):1,muted:p.muted===true};}catch{return {volume:1,muted:false};}}
const preferences=readPlayerPreferences();
video.volume=preferences.volume;$('volume').value=String(preferences.volume);
const autoplay=createAutoPlayback({video,preferredMuted:preferences.muted,shouldPlay:()=>Boolean(!stopped&&room?.playing&&loaded===room?.mediaVersion),onChange:()=>{updateMute();renderPlayback();}});
function savePreferences(){try{localStorage.setItem('mediahub.player.v1',JSON.stringify({volume:video.volume,muted:autoplay.state().preferredMuted}));}catch{/* Storage may be disabled in an Activity. */}}
function renderPlayback(){
  const state=room,local=autoplay.state(),item=Boolean(state?.item),starting=Boolean(state?.autoplayPending),playing=Boolean(state?.playing);
  setText($('playStatus'),!item?'En attente':starting?'Préparation…':playing?'En lecture':'En pause');
  $('playStatus').classList.toggle('playing',item&&playing);$('playStatus').classList.toggle('preparing',item&&starting);
  $('toggleVideo').disabled=!item||(!state.canControl&&!(playing&&local.blocked));
  const controlLabel=!item?'Lecture':playing&&local.blocked?'Lire':state.canControl?(playing?'Pause':starting?'Démarrer':'Lecture'):playing?'Lecture en cours':starting?'Préparation…':'En pause';
  setIconLabel(document,$('toggleVideo'),item&&!state.canControl&&!local.blocked?null:playing&&!local.blocked?'pause':'play',controlLabel);
  if(item&&failedStream?.key===streamKey(state)&&failedStream.retryAt===Infinity&&loaded!==state.mediaVersion&&state.canControl){$('toggleVideo').disabled=true;setIconLabel(document,$('toggleVideo'),null,'Incompatible');setText($('playStatus'),'Flux incompatible');}
  const show=item&&playing&&(local.blocked||local.autoMuted);
  $('autoplayNotice').hidden=!show;
  if(show){$('autoplayText').textContent=local.blocked?'Ton client demande une interaction pour démarrer la vidéo.':'Lecture automatique en muet. Active le son si tu le souhaites.';$('autoplayAction').textContent=local.blocked?'Lancer la lecture':'Activer le son';}
  overlay.sync();
}
function displayError(message){$('error').textContent=message;$('error').hidden=false;$('cinemaError').textContent=message;$('cinemaError').hidden=false;overlay.sync();}
function clearError(){$('error').hidden=true;$('cinemaError').hidden=true;overlay.sync();}
async function api(path,body) {
  const headers={};if(session)headers.Authorization='Bearer '+session;
  if(body!==undefined)headers['Content-Type']='application/json';
  const r=await fetch(prefix+path,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body)});
  const data=await r.json().catch(()=>({error:'Réponse du serveur invalide.'}));
  if(!r.ok){const e=new Error(data.error||'Erreur du serveur.');e.status=r.status;throw e;}return data;
}
function fmt(t){t=Math.floor(Math.max(0,Number(t)||0));return Math.floor(t/60)+':'+String(t%60).padStart(2,'0');}
function setText(el,text){if(el.textContent!==text)el.textContent=text;}
function updateTime() {
  setText($('elapsed'),fmt(video.currentTime));setText($('duration'),fmt(room?.item?.duration||video.duration));
  if(!seekInProgress){const next=String(Math.floor(video.currentTime||0));if($('seek').value!==next)$('seek').value=next;}
}
function renderDebug(){
  if($('debugPanel').hidden)return;
  debugRows=diagnosticRows({video,local:diagnostics.snapshot(),remote:debugRemote,hls,transport:currentTransport,sync:synchronizer.stats(),room});
  const list=$('debugValues');
  if(list.children.length!==debugRows.length*2){list.replaceChildren(...debugRows.flatMap(([label])=>{const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;return [dt,dd];}));}
  debugRows.forEach(([,value],i)=>setText(list.children[i*2+1],value));
}
async function refreshDebug(){
  if($('debugPanel').hidden||stopped||!room?.item)return;
  renderDebug();if(loaded!==room.mediaVersion)return;
  if(debugFetching||Date.now()-debugFetchedAt<5000)return;
  const key=loadedKey,version=room.mediaVersion;debugFetchedAt=Date.now();
  const request=api('/room/diagnostics?mediaVersion='+encodeURIComponent(version));debugFetching=request;
  try{const data=await request;if(loadedKey===key&&room?.mediaVersion===version){debugRemote=data;renderDebug();}}
  catch{if(loadedKey===key){debugRemote=null;renderDebug();}}
  finally{if(debugFetching===request)debugFetching=null;}
}
function toggleDebug(open){
  $('debugPanel').hidden=!open;$('debugToggle').setAttribute('aria-expanded',String(open));
  overlay.sync();
  if(debugTimer){clearInterval(debugTimer);debugTimer=null;}
  if(open){debugFetchedAt=0;void refreshDebug();debugTimer=setInterval(()=>void refreshDebug(),1500);}
}
async function act(fn){try{clearError();await fn();}catch(e){displayError(e.message);}}
let libraryStarted=false,catalogScroll=0,appNames={cinema:'Jellyfin',music:'Navidrome'};
let catalogStorage=null;try{catalogStorage=localStorage;}catch{}
const library=createLibraryExplorer({document,api,assetPrefix:prefix,storage:catalogStorage,canControl:()=>Boolean(room?.canControl),onSelect:async item=>{clearError();if(!room?.canControl)throw new Error('Seul l’organisateur peut choisir.');await api('/room/select',{id:item.id});await refreshRoom();},onError:e=>displayError(e.message)});
function ensureCatalog(){if(!libraryStarted){libraryStarted=true;void library.start().catch(e=>displayError(e.message));}}
function showWatch(value){
  if(value&&!$('catalogView').hidden&&tab==='cinema')catalogScroll=window.scrollY||0;
  $('watchView').hidden=!value;$('catalogView').hidden=value;
  library.setVisible(!value&&tab==='cinema');
  if(!value){void display.exit();toggleDebug(false);if(tab==='cinema')ensureCatalog();}
  if(tab==='cinema')window.scrollTo({top:value?0:catalogScroll,behavior:'auto'});
}
$('backToCatalog').addEventListener('click',()=>showWatch(false));
$('returnToWatch').addEventListener('click',()=>{if(room?.item)showWatch(true);});
function notice(message=''){$('trackNotice').textContent=message;$('trackNotice').hidden=!message;}
function mediaPath(url,extension){
  const pattern=extension==='vtt'?/^\.\/media\/[A-Za-z0-9_-]{32}\.vtt$/:extension==='direct'?/^\.\/media\/[A-Za-z0-9_-]{32}\.(?:mp4|webm|mkv)$/:/^\.\/media\/[A-Za-z0-9_-]{32}\.m3u8$/;
  if(typeof url!=='string'||!pattern.test(url))throw new Error('Référence de lecture invalide.');
  return prefix+url.slice(1);
}
function trackChoice(){return {audioIndex,burnSubtitleIndex:null};}
function option(value,label){const el=document.createElement('option');el.value=value===null?'':String(value);el.textContent=label;return el;}
function renderTracks(){
  const defaultTrack=trackOptions.audio.find(t=>t.index===trackOptions.defaultAudio);
  $('audioTrack').replaceChildren(option(null,defaultTrack?'Par défaut · '+defaultTrack.label:'Piste d’origine'),...trackOptions.audio.map(t=>option(t.index,t.label)));
  $('subtitleTrack').replaceChildren(option(null,'Désactivés'),...trackOptions.subtitles.map(t=>{const el=option(t.index,t.label+(t.method==='burn'?' (incompatible : incrustation)':'')+(t.forced?' · forcés':''));el.disabled=t.method!=='text';return el;}));
  $('audioTrack').value=audioIndex===null?'':String(audioIndex);$('subtitleTrack').value=subtitleIndex===null?'':String(subtitleIndex);
  updateTrackControls();
}
function updateTrackControls(){
  const unavailable=!room?.item||!tracksReady||Boolean(videoLoading);
  $('audioTrack').disabled=unavailable||!trackOptions.audio.length;
  $('subtitleTrack').disabled=unavailable||!trackOptions.subtitles.some(t=>t.method==='text');
}
function clearSubtitle(){
  subtitleGeneration++;
  for(const el of video.querySelectorAll('track[data-mediahub]')){if(el.track)el.track.mode='disabled';el.remove();}
}
async function prepareTracks(state){
  if(trackVersion===state.mediaVersion)return;
  trackVersion=state.mediaVersion;audioIndex=null;subtitleIndex=null;tracksReady=false;
  trackOptions={audio:[],subtitles:[],defaultAudio:null};clearSubtitle();renderTracks();notice();
  if(!state.item)return;
  try{
    const data=await api('/room/tracks?mediaVersion='+encodeURIComponent(state.mediaVersion));
    if(trackVersion!==state.mediaVersion)return;
    trackOptions={audio:Array.isArray(data.audio)?data.audio:[],subtitles:Array.isArray(data.subtitles)?data.subtitles:[],defaultAudio:data.defaultAudio??null};tracksReady=true;renderTracks();
  }catch(e){if(trackVersion===state.mediaVersion)notice('Pistes audio et sous-titres indisponibles pour cette vidéo.');}
}
async function applySubtitle(state){
  clearSubtitle();
  const selected=trackOptions.subtitles.find(t=>t.index===subtitleIndex);
  if(!selected||selected.method!=='text'||loaded!==state.mediaVersion)return;
  const generation=subtitleGeneration;notice('Chargement des sous-titres…');
  try{
    const {url}=await api('/room/subtitle',{mediaVersion:state.mediaVersion,index:selected.index});
    if(generation!==subtitleGeneration||room?.mediaVersion!==state.mediaVersion)return;
    const track=document.createElement('track');track.dataset.mediahub='true';track.kind='subtitles';track.label=selected.label;track.srclang=selected.language||'und';track.src=mediaPath(url,'vtt');track.default=true;
    track.addEventListener('load',()=>{if(generation===subtitleGeneration)notice();});
    track.addEventListener('error',()=>{if(generation===subtitleGeneration)notice('Impossible de charger ce sous-titre. Essaie une autre piste.');});
    video.append(track);track.track.mode='showing';
  }catch(e){if(generation===subtitleGeneration)notice('Impossible de charger ce sous-titre. Essaie une autre piste.');}
}
function streamKey(state){const c=trackChoice();return JSON.stringify([state.mediaVersion,c.audioIndex,c.burnSubtitleIndex]);}
function stopDirectTimer(){if(directTimeout){clearTimeout(directTimeout);directTimeout=null;}}
function streamFailed(key,transport,strategy,{retryable=false,decodeFailure=false}={}){
  if(loadedKey!==key||!room?.item||streamKey(room)!==key)return;
  const next=nextPlaybackStrategy({transport,strategy,copyAudio:currentCopyAudio,decodeFailure:decodeFailure&&!retryable});
  stopDirectTimer();
  loaded=null;loadedKey=null;currentTransport=null;autoplay.pause();
  video.removeAttribute('src');video.load();
  if(next){
    fallbackChoice={key,strategy:next};failedStream=null;
    notice(next==='audio'?'Tentative avec audio AAC compatible, vidéo originale…':'Lecture directe indisponible : tentative HLS avec vidéo originale…');
    setTimeout(()=>{if(!stopped&&room?.item&&streamKey(room)===key)void act(()=>loadVideo(room));},0);
  }else{
    failedStream={key,retryAt:retryable?Date.now()+10000:Infinity};
    displayError(retryable?'Erreur réseau. Nouvelle tentative avec vidéo originale.':'Impossible de lire ce flux avec la vidéo originale. Aucun réencodage vidéo ne sera tenté.');
    renderPlayback();
  }
}
async function loadVideo(state) {
  if(!state.item)return;
  const choice=trackChoice(),key=streamKey(state);
  if(loadedKey===key&&loaded===state.mediaVersion)return;
  if(failedStream?.key===key&&Date.now()<failedStream.retryAt)return;
  if(videoLoading?.key===key)return videoLoading.promise;
  if(fallbackChoice?.key!==key)fallbackChoice=null;
  const strategy=fallbackChoice?.strategy||'auto',gen=++videoGeneration;
  const promise=(async()=>{
    let result;try{result=await api('/room/stream',{mediaVersion:state.mediaVersion,...choice,capabilities,strategy});}catch(e){if(gen!==videoGeneration||room?.mediaVersion!==state.mediaVersion)return;if(e.status===422){failedStream={key,retryAt:Infinity};renderPlayback();}throw e;}
    if(gen!==videoGeneration||room?.mediaVersion!==state.mediaVersion)return;
    const transport=result.transport==='direct'?'direct':'hls',source=mediaPath(result.url,transport==='direct'?'direct':'m3u8');
    stopDirectTimer();currentTransport=null;currentStrategy=null;clearSubtitle();
    if(hls){hls.destroy();hls=null;}
    autoplay.pause();autoplay.reset();video.removeAttribute('src');video.load();
    synchronizer.reset();diagnostics.reset();debugRemote=null;debugFetchedAt=0;debugFetching=null;
    loaded=state.mediaVersion;loadedKey=key;currentTransport=transport;currentStrategy=strategy;currentCopyAudio=result.copyAudio!==false;$('emptyVideo').hidden=true;resetVideoDimensions();
    if(transport==='direct'){
      video.src=source;
      directTimeout=setTimeout(()=>{if(videoGeneration===gen&&video.readyState<1)streamFailed(key,transport,strategy);},20000);
    }else if(Hls.isSupported()){
      const player=new Hls({maxBufferLength:45,maxMaxBufferLength:60,backBufferLength:20});
      hls=player;let mediaRecovery=false;
      player.on(Hls.Events.FRAG_LOADED,(_,data)=>{if(hls===player)diagnostics.fragment(data);});
      player.on(Hls.Events.ERROR,(_,data)=>{if(hls!==player)return;diagnostics.error(data);if(data.fatal){
        const codecFailure=data.details===Hls.ErrorDetails.MANIFEST_INCOMPATIBLE_CODECS_ERROR;
        const mediaFailure=data.type===Hls.ErrorTypes.MEDIA_ERROR||data.type===Hls.ErrorTypes.MUX_ERROR||codecFailure;
        if(data.type===Hls.ErrorTypes.MEDIA_ERROR&&!codecFailure&&!mediaRecovery){mediaRecovery=true;try{player.recoverMediaError();return;}catch{}}
        player.destroy();hls=null;
        streamFailed(key,transport,strategy,{decodeFailure:mediaFailure,retryable:data.type===Hls.ErrorTypes.NETWORK_ERROR&&(!data.response?.code||data.response.code>=500)});
      }});
      player.loadSource(source);player.attachMedia(video);
    }else if(video.canPlayType('application/vnd.apple.mpegurl'))video.src=source;
    else{loaded=null;loadedKey=null;failedStream={key,retryAt:Infinity};const e=new Error('Ce client Discord ne prend pas en charge le flux natif.');e.status=422;throw e;}
    void applySubtitle(state);
  })();
  videoLoading={key,promise};updateTrackControls();
  try{await promise;}finally{if(videoLoading?.promise===promise){videoLoading=null;updateTrackControls();}}
}
async function markHostReady(state){
  if(!state.autoplayPending||!state.canControl||loaded!==state.mediaVersion||video.readyState<2||readyRequest===state.mediaVersion)return;
  const version=state.mediaVersion;readyRequest=version;
  try{
    const next=await api('/room/ready',{mediaVersion:version});
    if(stopped||room?.mediaVersion!==version||next.revision<room.revision)return;
    room=next;renderPlayback();sync(next);
  }catch(e){if(e.status!==409&&e.status!==403&&room?.mediaVersion===version)displayError('Impossible de démarrer la séance automatiquement. Réessaie avec Lecture.');}
  finally{if(readyRequest===version)readyRequest=null;}
}
function sync(state) {
  if(stopped||!state?.item||loaded!==state.mediaVersion||room?.mediaVersion!==state.mediaVersion)return;
  if(state.revision<room.revision)state=room;
  synchronizer.update(state,{scrubbing:seekInProgress});
  if(state.autoplayPending){autoplay.pause();void markHostReady(state);return;}
  if(state.playing){if(video.readyState>=1)void autoplay.start();}
  else autoplay.pause();
}
async function refreshRoom(){
  const old=room;const next=await api('/room');if(room&&next.revision<room.revision)return;room=next;
  $('catalogRole').hidden=false;
  $('catalogRole').dataset.owner=String(next.canControl);
  setText($('catalogRole'),next.canControl?'Tu organises la séance.':next.waitingForHost?'L’organisateur rejoint l’Activity…':'Spectateur · seul l’organisateur peut lancer un film.');
  $('sessionBanner').hidden=!next.item;
  setText($('sessionTitle'),next.item?.title||'');
  setText($('sessionStatus'),next.autoplayPending?'Préparation de la séance':next.playing?'Séance en cours':'Séance en pause');
  if(next.item&&old?.mediaVersion!==next.mediaVersion)showWatch(true);
  else if(!next.item&&!$('watchView').hidden)showWatch(false);
  if(loaded!==next.mediaVersion){
    autoplay.pause();
    if(loaded!==null){stopDirectTimer();currentTransport=null;loaded=null;loadedKey=null;videoGeneration++;clearSubtitle();if(hls){hls.destroy();hls=null;}video.removeAttribute('src');video.load();$('emptyVideo').hidden=false;}
  }
  setText($('nowTitle'),next.item?.title||'Aucune vidéo');
  setText($('hostLabel'),next.canControl?'Tu organises cette séance.':'Lecture synchronisée avec l’organisateur.');
  renderPlayback();
  $('seek').disabled=!next.item||!next.canControl;
  $('seek').max=String(next.item?.duration||1);
  $('fullscreen').disabled=!next.item&&!display.isExpanded();
  $('debugToggle').disabled=!next.item;if(!next.item)toggleDebug(false);
  $('back10').disabled=$('forward10').disabled=!next.item||!next.canControl;
  void prepareTracks(next);updateTrackControls();
  if(next.item){try{await loadVideo(next);}catch(e){if(e.status===422)displayError(e.message);else throw e;}}else {stopDirectTimer();currentTransport=null;loaded=null;loadedKey=null;videoGeneration++;clearSubtitle();autoplay.pause();if(hls){hls.destroy();hls=null;}video.removeAttribute('src');$('emptyVideo').hidden=false;void display.exit();}
  sync(room);updateTime();
  if(old&&old.canControl!==next.canControl)library.refreshPermissions();
  library.setCurrent(next.item?.id||null);
}
const personalAudio=createPersonalAudio({audio:$('rdPersonalAudio'),assetPrefix:prefix,onState:state=>music.updateState(state),onEvent:async(action,playbackId)=>{
  await api('/music/control',{action,playbackId});await refreshMusic(true);
},onError:e=>displayError(e.message)});
async function musicApi(path,body){
  if(permissions.personalMusic&&path==='/music/control'&&body){
    if(body.action==='resume')personalAudio.resumeGesture();
    if(body.action==='pause'||body.action==='stop')personalAudio.pauseGesture();
    if(body.action==='previous')body={...body,position:personalAudio.position()};
  }
  return api(path,body);
}
$('rdPersonalSeek').addEventListener('input',()=>personalAudio.seek(Number($('rdPersonalSeek').value)));
$('rdPersonalVolume').addEventListener('input',()=>personalAudio.volume(Number($('rdPersonalVolume').value)));
const music=createMusicExplorer({document,api:musicApi,assetPrefix:prefix,onError:e=>displayError(e.message),refreshState:refreshMusic,scrollTop:()=>window.scrollTo({top:0,behavior:'auto'})});
let musicRequest=null;
async function refreshMusic(force=false) {
  if(force&&musicRequest)await musicRequest.catch(()=>{});
  if(!musicRequest)musicRequest=api('/music/state').then(state=>{if(state.personal)personalAudio.apply(state);else{personalAudio.clear();music.updateState(state);}}).finally(()=>{musicRequest=null;});
  return musicRequest;
}
let permissions={cinema:true,music:true,admin:false};
const admin=createAdminPanel({document,api,onChanged:async()=>applyAccess(await api('/access'))});
async function setTab(value){
  if(value!=='locked'&&!permissions[value])return;
  if(value!=='cinema'){void display.exit();toggleDebug(false);}
  tab=value;document.body.dataset.module=value==='music'?'music':'cinema';
  $('cinema').hidden=value!=='cinema';$('music').hidden=value!=='music';$('admin').hidden=value!=='admin';$('accessDenied').hidden=value!=='locked';
  library.setVisible(value==='cinema'&&!$('catalogView').hidden);
  if(value==='cinema'&&!$('catalogView').hidden)ensureCatalog();
  const heading=value==='admin'?'Administration':value==='locked'?'Media Hub':appNames[value];
  document.querySelector('.brand-icon').replaceChildren(icon(document,value==='music'?'music':'play'));setText($('brandName'),heading);setText($('brandSubtitle'),value==='cinema'?'Cinéma partagé':value==='music'?(permissions.personalMusic?'Écoute personnelle':'Musique partagée'):value==='admin'?'Autorisations':'Accès');
  for(const [id,v] of [['tabCinema','cinema'],['tabMusic','music'],['tabAdmin','admin']]){$(id).classList.toggle('active',value===v);$(id).setAttribute('aria-pressed',String(value===v));}
  music.setVisible(value==='music');document.title=heading+' · Media Hub';
  if(value==='music'){music.start();await refreshMusic();}else if(value==='cinema')await refreshRoom();else if(value==='admin')await admin.load();
}
function clearCinemaAccess(){
  stopDirectTimer();toggleDebug(false);void display.exit();autoplay.pause();videoGeneration++;room=null;loaded=null;loadedKey=null;currentTransport=null;clearSubtitle();if(hls){hls.destroy();hls=null;}video.removeAttribute('src');video.load();
}
async function applyAccess(next,initial=false,initialTab=null){
  const old=permissions;permissions=next;
  for(const [id,key] of [['tabCinema','cinema'],['tabMusic','music'],['tabAdmin','admin']])$(id).hidden=!permissions[key];
  if(old.cinema&&!next.cinema)clearCinemaAccess();
  if(old.music&&!next.music||old.personalMusic&&!next.personalMusic)personalAudio.clear();
  const preferred=initial&&['cinema','music','admin'].includes(initialTab)&&permissions[initialTab]?initialTab:permissions.cinema?'cinema':permissions.music?'music':permissions.admin?'admin':'locked';
  if(initial||(!permissions[tab]&&tab!==preferred))await setTab(preferred);
}
$('tabCinema').addEventListener('click',()=>act(()=>setTab('cinema')));
$('tabMusic').addEventListener('click',()=>act(()=>setTab('music')));
$('tabAdmin').addEventListener('click',()=>act(()=>setTab('admin')));
$('toggleVideo').addEventListener('click',()=>act(async()=>{
  if(!room?.item)return;
  if(room.playing&&autoplay.state().blocked){await autoplay.start({gesture:true});return;}
  if(room.canControl){await api('/room/control',{action:room.playing?'pause':'play'});await refreshRoom();}
}));
$('autoplayAction').addEventListener('click',()=>act(async()=>{
  if(!room?.playing)return;
  if(autoplay.state().autoMuted){const play=autoplay.restoreSound();savePreferences();await play;}
  else await autoplay.start({gesture:true});
}));
$('seek').addEventListener('pointerdown',()=>{seekInProgress=true;});
$('seek').addEventListener('pointercancel',()=>{seekInProgress=false;});
$('seek').addEventListener('change',()=>act(async()=>{seekInProgress=false;await api('/room/control',{action:'seek',position:Number($('seek').value)});await refreshRoom();}));
function updateMute(){const muted=video.muted||video.volume===0;setIcon(document,$('mute'),muted?'mute':'volume',muted?'Rétablir le son':'Couper le son');$('mute').setAttribute('aria-pressed',String(muted));$('mute').setAttribute('aria-label',muted?'Rétablir le son':'Couper le son');$('mute').title=muted?'Rétablir le son':'Couper le son';}
$('volume').addEventListener('input',()=>{video.volume=Number($('volume').value);autoplay.setMuted(false);savePreferences();if(room?.playing)void autoplay.start({gesture:true});});
$('mute').addEventListener('click',()=>{if(video.volume===0){video.volume=.5;$('volume').value='.5';autoplay.setMuted(false);}else autoplay.setMuted(!video.muted);savePreferences();if(room?.playing)void autoplay.start({gesture:true});});
video.addEventListener('volumechange',updateMute);updateMute();
setIconLabel(document,$('back10'),'backTen','10');setIconLabel(document,$('forward10'),'forwardTen','10');document.querySelector('.brand-icon').replaceChildren(icon(document,'play'));document.querySelector('.play-icon').replaceChildren(icon(document,'play'));
$('debugToggle').addEventListener('click',()=>toggleDebug($('debugPanel').hidden));
$('copyDebug').addEventListener('click',()=>act(async()=>{renderDebug();const report=debugRows.map(([label,value])=>label+': '+value).join('\n');try{await navigator.clipboard.writeText(report);setText($('debugStatus'),'Diagnostic copié (sans URL ni secret).');}catch{setText($('debugStatus'),'Copie indisponible : sélectionne les valeurs du diagnostic.');}}));
$('fullscreen').addEventListener('click',()=>act(()=>display.toggle()));
for(const [id,delta] of [['back10',-10],['forward10',10]])$(id).addEventListener('click',()=>act(async()=>{if(!room?.canControl||!room.item)return;await api('/room/control',{action:'seek',position:Math.max(0,Math.min(room.item.duration||Infinity,(video.currentTime||0)+delta))});await refreshRoom();}));
$('audioTrack').addEventListener('change',()=>act(async()=>{if(!room?.item)return;const previous=audioIndex;audioIndex=$('audioTrack').value===''?null:Number($('audioTrack').value);notice('Changement de piste audio…');try{await loadVideo(room);if(subtitleIndex===null)notice();}catch(e){audioIndex=previous;renderTracks();notice('Impossible de changer la piste audio.');throw e;}}));
$('subtitleTrack').addEventListener('change',()=>act(async()=>{if(!room?.item)return;const previousChoice=subtitleIndex,newChoice=$('subtitleTrack').value===''?null:Number($('subtitleTrack').value);if(newChoice!==null&&!trackOptions.subtitles.some(t=>t.index===newChoice&&t.method==='text')){renderTracks();throw new Error('Les sous-titres graphiques imposeraient un réencodage vidéo.');}subtitleIndex=newChoice;notice();try{await applySubtitle(room);}catch(e){subtitleIndex=previousChoice;renderTracks();throw e;}}));
video.addEventListener('timeupdate',updateTime);
video.addEventListener('error',()=>{if(currentTransport&&(currentTransport==='direct'||!hls)&&loadedKey)streamFailed(loadedKey,currentTransport,currentStrategy,{decodeFailure:[3,4].includes(video.error?.code),retryable:video.error?.code===2});});
video.addEventListener('loadedmetadata',()=>{stopDirectTimer();updateVideoDimensions();if(room)sync(room);});
video.addEventListener('canplay',()=>{if(fallbackChoice?.key===loadedKey&&!subtitleIndex)notice();if(failedStream?.key===loadedKey){failedStream=null;if($('error').textContent==='Erreur réseau. Nouvelle tentative avec vidéo originale.')clearError();}if(room)sync(room);});
video.addEventListener('resize',updateVideoDimensions);
video.addEventListener('emptied',resetVideoDimensions);
video.addEventListener('ended',()=>{if(room?.canControl&&room.playing)void api('/room/control',{action:'pause'}).catch(()=>{});});
async function init(){
  const config=await api('/config');
  appNames={cinema:config.names?.cinema||'Jellyfin',music:config.names?.music||'Navidrome'};
  setText($('brandName'),appNames.cinema);document.body.dataset.module='cinema';document.title=appNames.cinema+' · Media Hub';
  $('tabCinema').textContent=config.names?.cinema||'Cinéma';
  $('tabMusic').textContent=config.names?.music||'Musique';
  if(!config.cinema)throw new Error('Activity désactivée. Le bot musical reste disponible via /play.');
  if(!new URLSearchParams(location.search).has('frame_id'))throw new Error('Ouvre Media Hub via /cinema dans le chat de ton salon vocal Discord.');
  sdk=new DiscordSDK(config.clientId);await sdk.ready();
  const {code}=await sdk.commands.authorize({client_id:config.clientId,response_type:'code',state:'',prompt:'none',scope:['identify']});
  const auth=await api('/token',{code,channelId:sdk.channelId,guildId:sdk.guildId,instanceId:sdk.instanceId});
  session=auth.session;
  const identity=await sdk.commands.authenticate({access_token:auth.access_token});
  library.setIdentity(identity?.user?.id);
  $('status').classList.add('ready');$('status').textContent=auth.access?.external?'Connecté · sans bot':'Connecté';
  if(auth.access?.external)$('status').title='Mode personnel : écoute dans l’Activity, sans diffusion dans le vocal.';
  $('loading').hidden=true;$('app').hidden=false;
  await applyAccess(auth.access||await api('/access'),true,auth.initialTab);
  const timer=setInterval(async()=>{
    if(stopped||polling)return;polling=true;
    try{await applyAccess(await api('/access'));if(permissions.cinema)await refreshRoom();if(permissions.music&&(tab==='music'||permissions.personalMusic&&personalAudio.hasTrack()))await refreshMusic();}
    catch(e){if(e.status===403){try{await applyAccess(await api('/access'));return;}catch{}}displayError(e.message);if([401,403].includes(e.status)){stopped=true;personalAudio.clear();clearInterval(timer);stopDirectTimer();toggleDebug(false);void display.exit();autoplay.pause();if(hls)hls.destroy();$('status').textContent='Déconnecté';$('status').classList.remove('ready');}}
    finally{polling=false;}
  },2000);
}
window.addEventListener('pagehide',event=>{
  if(event.persisted||!session)return;
  personalAudio.clear();
  void fetch(prefix+'/logout',{method:'POST',headers:{Authorization:'Bearer '+session,'Content-Type':'application/json'},body:'{}',keepalive:true}).catch(()=>{});
});
init().catch(e=>{displayError(e.message);$('loading').hidden=true;$('status').textContent='Non connecté';});
