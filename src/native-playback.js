// The browser reports only a constrained set of format capabilities, never URLs or arbitrary codec settings.
const videos=new Set(['h264','hevc','av1','vp9','vp8']);
const audios=new Set(['aac','opus','vorbis','mp3','ac3','eac3','none']);
const containers=new Set(['mp4','webm','mkv']);
const hlsVideos=new Set(['h264','hevc','av1']);
const hlsAudios=new Set(['aac','ac3','eac3','mp3','opus']);
const unique=(values,allow)=>Array.isArray(values)?[...new Set(values.slice(0,100).filter(x=>typeof x==='string'&&allow(x)))].sort():[];
export function normalizeCapabilities(value){
  const validDirect=value=>{const [c,v,a,...rest]=value.split(':');return !rest.length&&containers.has(c)&&videos.has(v)&&audios.has(a);};
  return {direct:unique(value?.direct,validDirect),hlsVideo:unique(value?.hlsVideo,v=>hlsVideos.has(v)),hlsAudio:unique(value?.hlsAudio,a=>hlsAudios.has(a))};
}
export function normalizeStrategy(value){return ['auto','hls','compatible'].includes(value)?value:'auto';}
export function playbackPlan({source,streams,audioIndex,burnSubtitles,capabilities,strategy='auto',maxBitrate}){
  const caps=normalizeCapabilities(capabilities),v=streams.find(s=>s.Type==='Video'),audio=streams.filter(s=>s.Type==='Audio'),a=audio.find(s=>s.Index===audioIndex)||audio[0];
  const video=String(v?.Codec||'').toLowerCase(),sound=String(a?.Codec||'none').toLowerCase();
  const container=String(source.Container||'').toLowerCase().split(',')[0];
  const directContainer=container==='matroska'?'mkv':container;
  const singleAudio=audio.length<=1&&(!a||!a.IsExternal);
  const localFile=source.IsRemote!==true&&(!source.Protocol||source.Protocol==='File')&&!source.RequiresOpening&&!source.IsInfiniteStream;
  if(strategy==='auto'&&localFile&&source.SupportsDirectPlay!==false&&!burnSubtitles&&singleAudio&&streams.filter(s=>s.Type==='Video').length===1&&caps.direct.includes(directContainer+':'+video+':'+sound)){
    return {transport:'direct',extension:directContainer,videoCodec:video,audioCodec:sound,copyVideo:true,copyAudio:true,maxBitrate:null};
  }
  // Prefer the original encoding. A fallback only constrains codec/bitrate, never dimensions or framerate.
  const compat=strategy==='compatible';
  const videoSupported=caps.hlsVideo.includes(video),audioSupported=caps.hlsAudio.includes(sound);
  const copyVideo=!compat&&!burnSubtitles&&(videoSupported||(!caps.hlsVideo.length&&video==='h264'));
  const copyAudio=!compat&&(audioSupported||(!caps.hlsAudio.length&&sound==='aac'));
  const videoCodec=copyVideo?video:'h264',audioCodec=copyAudio?sound:'aac';
  return {transport:'hls',extension:'m3u8',videoCodec,audioCodec,copyVideo,copyAudio,maxBitrate:copyVideo?null:(maxBitrate||4000000),segmentContainer:compat||videoCodec==='h264'&&['aac','mp3'].includes(audioCodec)?'ts':'mp4'};
}
