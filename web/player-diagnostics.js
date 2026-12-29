import {bufferAhead} from './playback-sync.js';
const number=(n,d=0)=>Number.isFinite(n)?Number(n).toFixed(d):'—';
const mbps=n=>Number.isFinite(n)&&n>0?number(n/1e6,2)+' Mbit/s':'—';
const size=(w,h)=>w>0&&h>0?w+' × '+h:'—';
const codec=c=>typeof c==='string'&&/^[a-zA-Z0-9._-]{1,32}$/.test(c)?c.toUpperCase():'—';
const labels={'direct-play':'Direct Play — fichier original, sans conversion',remux:'Remux HLS — vidéo et audio copiés','audio-transcode':'Transcodage audio — vidéo copiée','video-transcode':'Transcodage vidéo'};
const reasonLabels={ContainerNotSupported:'Conteneur incompatible',VideoCodecNotSupported:'Codec vidéo incompatible',AudioCodecNotSupported:'Codec audio incompatible',VideoResolutionNotSupported:'Résolution supérieure à la limite',VideoBitrateNotSupported:'Débit vidéo trop élevé',ContainerBitrateExceedsLimit:'Débit du fichier trop élevé',AudioChannelsNotSupported:'Canaux audio incompatibles',SubtitleBurnIn:'Sous-titres incrustés',SubtitleCodecNotSupported:'Codec de sous-titres incompatible'};
const reasonText=values=>values?.length?values.map(v=>reasonLabels[v]||v).join(' · '):'—';
export function createPlayerDiagnostics(video,{clock=()=>performance.now()}={}){
  let stalls=0,stallStart=null,stallMs=0,lastFragment=null,errors=0,lastError=null,initialFrames=null;
  function frames(){
    const q=video.getVideoPlaybackQuality?.();
    const total=q?.totalVideoFrames??video.webkitDecodedFrameCount,dropped=q?.droppedVideoFrames??video.webkitDroppedFrameCount;
    if(!Number.isFinite(total)||!Number.isFinite(dropped))return null;
    return {total,dropped};
  }
  function finishStall(){if(stallStart!==null){stallMs+=Math.max(0,clock()-stallStart);stallStart=null;}}
  function reset(){stalls=0;stallStart=null;stallMs=0;lastFragment=null;errors=0;lastError=null;initialFrames=frames();}
  video.addEventListener('waiting',()=>{if(!video.paused&&!video.seeking&&stallStart===null){stalls++;stallStart=clock();}});
  for(const name of ['playing','pause','seeking','ended','emptied'])video.addEventListener(name,finishStall);
  function fragment(data){
    const stats=data?.frag?.stats??data?.stats,elapsed=stats?.loading?.end-stats?.loading?.start;
    if(Number.isFinite(elapsed)&&elapsed>0&&Number.isFinite(stats?.loaded)&&stats.loaded>0)lastFragment={elapsed,bitrate:stats.loaded*8000/elapsed};
  }
  function error(data){errors++;lastError=data?.fatal?'Erreur HLS fatale':data?.type==='networkError'?'Erreur réseau HLS':data?.type==='mediaError'?'Erreur média HLS':'Erreur HLS';}
  function snapshot(){
    const q=frames(),baseline=initialFrames;
    const total=q?Math.max(0,q.total-(baseline&&q.total>=baseline.total?baseline.total:0)):null;
    const dropped=q?Math.max(0,q.dropped-(baseline&&q.dropped>=baseline.dropped?baseline.dropped:0)):null;
    return {stalls,stallSeconds:(stallMs+(stallStart===null?0:Math.max(0,clock()-stallStart)))/1000,total,dropped,buffer:bufferAhead(video),lastFragment,errors,lastError};
  }
  reset();return {reset,fragment,error,snapshot};
}
export function diagnosticRows({video,local,remote,hls,transport,sync,room}){
  const src=remote?.source,actual=remote?.actual,requested=remote?.requested,level=hls?.levels?.[hls.currentLevel];
  // A different delivered codec or resolution is evidence of conversion, not proof of copy
  // when the values happen to be equal. Client-side evidence stays separate from Jellyfin's report.
  const deliveredVideo=typeof level?.videoCodec==='string'?level.videoCodec.toLowerCase():'';
  const deliveredAudio=typeof level?.audioCodec==='string'?level.audioCodec.toLowerCase():'';
  const hlsVideo=deliveredVideo.startsWith('avc')?'h264':/^(hev|hvc)/.test(deliveredVideo)?'hevc':deliveredVideo.startsWith('av01')?'av1':null;
  const hlsAudio=deliveredAudio.startsWith('mp4a.40')?'aac':deliveredAudio.startsWith('ac-3')?'ac3':deliveredAudio.startsWith('ec-3')?'eac3':null;
  const videoChanged=Boolean(src?.videoCodec&&hlsVideo&&src.videoCodec!==hlsVideo)||Boolean(src?.width&&src?.height&&video.videoWidth&&video.videoHeight&&(src.width!==video.videoWidth||src.height!==video.videoHeight));
  const audioChanged=Boolean(src?.audioCodec&&hlsAudio&&src.audioCodec!==hlsAudio);
  const observed=videoChanged?'Conversion vidéo probable (codec ou taille différents)':audioChanged?'Conversion audio probable (codec différent)':requested?.burnSubtitles?'Incrustation demandée : transcodage vidéo attendu':'Pas de conclusion avec les seules données client';
  const mode=actual?labels[actual.mode]:transport==='direct'?'Lecture directe demandée':'Non confirmé par Jellyfin';
  const notAvailable='—';
  return [
    ['Traitement Jellyfin',remote?.nativeBlocked?'Réencodage vidéo détecté — flux bloqué':mode||notAvailable],
    ['Politique de lecture','Vidéo originale obligatoire · audio adaptable'],
    ['Audio demandé',requested?(requested.copyAudio?'Piste originale':'AAC · '+(requested.audioBitrate?Math.round(requested.audioBitrate/1000)+' kbit/s':'débit compatible')+' · '+(requested.maxAudioChannels||2)+' canaux max'):notAvailable],
    ...(!actual?[['Observation du flux',observed]]:[]),
    ['Source',src?[codec(src.videoCodec),codec(src.audioCodec),size(src.width,src.height),number(src.fps,2)+' i/s',mbps(src.bitrate)].join(' · '):notAvailable],
    ['Flux reçu', [size(video.videoWidth,video.videoHeight),codec(actual?.videoCodec||level?.videoCodec),codec(actual?.audioCodec||level?.audioCodec),mbps(actual?.bitrate||level?.bitrate)].join(' · ')],
    ['Limite demandée',requested?(requested.maxWidth&&requested.maxHeight?size(requested.maxWidth,requested.maxHeight):'Résolution originale')+' · '+(requested.maxBitrate?mbps(requested.maxBitrate)+' vidéo (conversion)':'Débit original'):notAvailable],
    ['Motifs confirmés',actual?reasonText(actual.reasons):notAvailable],
    ['Causes possibles (source)',reasonText(remote?.expectedReasons)],
    ['Vitesse encodage',actual?.fps!=null?number(actual.fps,1)+' i/s'+(src?.fps>0?' · '+number(actual.fps/src.fps,2)+'× temps réel':''):notAvailable],
    ['Accélération configurée',actual?.hardwareSetting?actual.hardwareSetting.toUpperCase()+' (réglage serveur)':notAvailable],
    ['Lecteur',transport==='direct'?'HTML5 · fichier original':hls?'HLS.js · MSE':'HLS natif'],
    ['Tampon vidéo',number(local.buffer,1)+' s'],
    ['Images perdues',local.dropped===null?notAvailable:local.dropped+' / '+local.total+(local.total>0?' ('+number(local.dropped/local.total*100,1)+' %)':'')],
    ['Coupures (buffering)',local.stalls+' · '+number(local.stallSeconds,1)+' s'],
    ['Débit estimé HLS',mbps(hls?.bandwidthEstimate)],
    ['Dernier segment',local.lastFragment?number(local.lastFragment.elapsed)+' ms · '+mbps(local.lastFragment.bitrate):notAvailable],
    ['Synchronisation',room?number(sync.drift,2)+' s · '+sync.jumps+' recalages · '+number(video.playbackRate,2)+'×':notAvailable],
    ['Erreurs HLS',local.errors?local.errors+' · '+local.lastError:'0']
  ];
}
