// Fixed capability vocabulary. Only a fixed audio encoder is permitted; never a video encoder.
const videos=new Set(['h264','hevc','av1','vp9','vp8']);
const audios=new Set(['aac','opus','vorbis','mp3','ac3','eac3','flac','alac','none']);
const containers=new Set(['mp4','webm','mkv']);
const hlsVideos=new Set(['h264','hevc','av1']);
const hlsAudios=new Set(['aac','ac3','eac3','mp3','opus','flac','alac']);
const unique=(values,allow)=>Array.isArray(values)?[...new Set(values.slice(0,100).filter(x=>typeof x==='string'&&allow(x)))].sort():[];
export function normalizeCapabilities(value){
  const validDirect=value=>{const [c,v,a,...rest]=value.split(':');return !rest.length&&containers.has(c)&&videos.has(v)&&audios.has(a);};
  return {direct:unique(value?.direct,validDirect),hlsVideo:unique(value?.hlsVideo,v=>hlsVideos.has(v)),hlsAudio:unique(value?.hlsAudio,a=>hlsAudios.has(a))};
}
export function normalizeStrategy(value){return value==='auto'||value===undefined||value===null?'auto':value==='audio'?'audio':'hls';}
const incompatible=message=>Object.assign(new Error(message),{status:422});
export function playbackPlan({source,streams,audioIndex,explicitAudio=false,burnSubtitles,capabilities,strategy='auto'}){
  if(burnSubtitles)throw incompatible('Sous-titre graphique indisponible : le mode natif interdit l’incrustation.');
  const caps=normalizeCapabilities(capabilities),v=streams.find(s=>s.Type==='Video'),audio=streams.filter(s=>s.Type==='Audio'),a=audio.find(s=>s.Index===audioIndex)||audio[0];
  const video=String(v?.Codec||'').toLowerCase(),sound=String(a?.Codec||'none').toLowerCase();
  const container=String(source.Container||'').toLowerCase().split(',')[0];
  const directContainer=container==='matroska'?'mkv':container;
  // Direct Play can retain the complete original file if its default audio is unambiguous.
  const nativeAudio=(!a||!a.IsExternal)&&(audio.length<=1||(!explicitAudio&&(a===audio[0]||a?.IsDefault===true)));
  const localFile=source.IsRemote!==true&&(!source.Protocol||source.Protocol==='File')&&!source.RequiresOpening&&!source.IsInfiniteStream;
  if(normalizeStrategy(strategy)==='auto'&&localFile&&source.SupportsDirectPlay!==false&&nativeAudio&&streams.filter(s=>s.Type==='Video').length===1&&caps.direct.includes(directContainer+':'+video+':'+sound)){
    return {transport:'direct',extension:directContainer,videoCodec:video,audioCodec:sound,copyVideo:true,copyAudio:true,maxBitrate:null};
  }
  // Old clients may not supply capabilities. Explicit video copy is still mandatory.
  // If the original video codec cannot be decoded, fail rather than convert it.
  if(source.SupportsDirectStream===false&&source.SupportsDirectPlay===false)throw incompatible('Ce fichier ne permet pas la lecture native ou le remux.');
  if(video&&caps.hlsVideo.length&&!caps.hlsVideo.includes(video))throw incompatible('Codec vidéo incompatible avec ce client Discord. Le transcodage vidéo est interdit.');
  const convertAudio=Boolean(a&&(normalizeStrategy(strategy)==='audio'||a.IsExternal||sound!=='none'&&(!hlsAudios.has(sound)||(caps.hlsAudio.length&&!caps.hlsAudio.includes(sound)))));
  const outputAudio=convertAudio?'aac':sound;
  return {transport:'hls',extension:'m3u8',videoCodec:video||null,audioCodec:outputAudio,copyVideo:true,copyAudio:!convertAudio,maxBitrate:null,
    audioBitrate:convertAudio?256000:null,maxAudioChannels:convertAudio?2:null,
    segmentContainer:video==='h264'&&!v?.Rotation&&['aac','mp3','none'].includes(outputAudio)?'ts':video?'mp4':'ts'};
}
// Explicit copy (not a preferred encoder and not merely AllowStreamCopy).
export const copyOptions=Object.freeze({VideoCodec:'copy',AudioCodec:'copy',EnableAutoStreamCopy:'true',AllowVideoStreamCopy:'true',AllowAudioStreamCopy:'true',EnableAdaptiveBitrateStreaming:'false',RequireAvc:'false',SubtitleStreamIndex:'-1',EnableSubtitlesInManifest:'false',BreakOnNonKeyFrames:'false'});
export const audioCompatibilityOptions=Object.freeze({...copyOptions,AudioCodec:'aac',AllowAudioStreamCopy:'false',AudioBitRate:'256000',MaxAudioChannels:'2'});
const optionsForRoot=root=>root.searchParams.get('AudioCodec')==='aac'?audioCompatibilityOptions:copyOptions;
const videoConversionKeys=new Set(['width','height','maxwidth','maxheight','videobitrate','framerate','maxframerate','maxvideobitdepth','maxrefframes','profile','level','subtitlecodec','deinterlace','requirenonanamorphic','streamoptions','requireavc','enableadaptivebitratestreaming']);
const audioConversionKeys=new Set(['audiobitrate','audiochannels','maxaudiochannels','transcodingmaxaudiochannels','audiosamplerate','maxaudiobitdepth']);
export function allowsNativeCopy(url,options=copyOptions){
  for(const [key,value] of url.searchParams){
    const lower=key.toLowerCase(),normalized=value.toLowerCase();
    if(lower==='videocodec'&&normalized!=='copy')return false;
    if(lower==='audiocodec'&&normalized!==options.AudioCodec)return false;
    if(['allowvideostreamcopy','enableautostreamcopy'].includes(lower)&&normalized!=='true')return false;
    if(lower==='allowaudiostreamcopy'&&normalized!==options.AllowAudioStreamCopy)return false;
    if(lower==='subtitlemethod'&&normalized==='encode')return false;
    if(lower==='subtitlestreamindex'&&value!=='-1')return false;
    if((videoConversionKeys.has(lower)||(options.AudioCodec==='copy'&&audioConversionKeys.has(lower)))&&value!==''&&normalized!=='false'&&normalized!=='0')return false;
    if(/^(?:h264|hevc|av1|vp9|aac|ac3|eac3)-/.test(lower))return false;
  }
  return true;
}
export function filterNativeManifest(text,base,root=base){
  const options=optionsForRoot(root);
  const lines=text.split(/\r?\n/),result=[];let variants=0,kept=0;
  for(let i=0;i<lines.length;i++){
    const line=lines[i];
    if(!/^#EXT-X-STREAM-INF:/i.test(line.trim())){result.push(line);continue;}
    variants++;
    let next=i+1;while(next<lines.length&&!lines[next].trim())next++;
    if(next>=lines.length||lines[next].trim().startsWith('#'))throw incompatible('Manifest natif incomplet.');
    if(allowsNativeCopy(new URL(lines[next].trim(),base),options)){result.push(line,lines[next]);kept++;}
    i=next;
  }
  if(variants&&!kept)throw incompatible('Jellyfin ne propose aucune variante avec la vidéo originale.');
  return result.join('\n');
}
const rootKeys=new Set(['userid','deviceid','mediasourceid','playsessionid','audiostreamindex','videostreamindex','segmentcontainer','segmentlength','minsegments','tag']);
const timingKeys=new Set(['runtimeticks','actualsegmentlengthticks','starttimeticks','copytimestamps','segmentlength','minsegments']);
export function pinNativeCopyUrl(target,root){
  const options=optionsForRoot(root);
  if(!allowsNativeCopy(target,options))throw incompatible('Conversion non autorisée : la vidéo doit rester originale.');
  const url=new URL(target),params=new URLSearchParams();
  for(const [key,value] of root.searchParams)if(rootKeys.has(key.toLowerCase()))params.set(key,value);
  for(const [key,value] of target.searchParams)if(timingKeys.has(key.toLowerCase())&&/^(?:\d{1,20}|true|false)$/i.test(value)&&![...params.keys()].some(k=>k.toLowerCase()===key.toLowerCase()))params.set(key,value);
  for(const [key,value] of Object.entries(options))params.set(key,value);
  url.search=params.toString();return url;
}
// Non-blocking, rate-limited safety check if the Jellyfin server exposes session reports.
export function probeNativePlayback(jellyfin,playback,{maxAge=10000}={}){
  if(!jellyfin.transcodingInfo||!playback)return Promise.resolve(null);
  if(playback.diagnosticPending)return playback.diagnosticPending;
  if(playback.diagnosticCache&&Date.now()-playback.diagnosticCache.time<maxAge)return Promise.resolve(playback.diagnosticCache.actual);
  playback.diagnosticPending=(async()=>{
    let actual=null;try{actual=await jellyfin.transcodingInfo(playback.deviceId);}catch{}
    playback.diagnosticCache={time:Date.now(),actual};
    if(playback.nativeCopy&&actual?.mode==='video-transcode')playback.nativeBlocked=true;
    return actual;
  })().finally(()=>{playback.diagnosticPending=null;});
  return playback.diagnosticPending;
}
