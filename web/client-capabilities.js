// These are capability probes, not guarantees. A real decode error triggers the next transport.
const videoCodecs={h264:['avc1.640034','avc1.640028','avc1.42E01E'],hevc:['hvc1.2.4.L153.B0','hev1.2.4.L153.B0','hvc1.1.6.L120.B0'],av1:['av01.0.12M.10','av01.0.08M.08'],vp9:['vp09.00.51.08','vp9'],vp8:['vp8']};
const audioCodecs={aac:['mp4a.40.2'],opus:['opus'],vorbis:['vorbis'],mp3:['mp3','mp4a.6B'],ac3:['ac-3'],eac3:['ec-3'],flac:['flac','fLaC'],alac:['alac'],none:['']};
const containers={mp4:'video/mp4',webm:'video/webm',mkv:'video/x-matroska'};
function mime(type,v,a){const codecs=[v,a].filter(Boolean).join(', ');return type+(codecs?'; codecs="'+codecs+'"':'');}
export function detectCapabilities(video,{mse=globalThis.MediaSource,nativeHls=Boolean(video.canPlayType('application/vnd.apple.mpegurl'))}={}){
  const direct=[],hlsVideo=[],hlsAudio=[];
  const native=type=>{try{return Boolean(video.canPlayType(type));}catch{return false;}};
  const source=type=>{try{return Boolean(mse?.isTypeSupported(type))||(nativeHls&&native(type));}catch{return false;}};
  for(const [container,type] of Object.entries(containers)){
    for(const [v,vc] of Object.entries(videoCodecs))for(const [a,ac] of Object.entries(audioCodecs)){
      // Only standard combinations. Matroska may be supported by certain desktop clients.
      if(container==='webm'&&(!['vp8','vp9','av1'].includes(v)||!['opus','vorbis','none'].includes(a)))continue;
      if(container==='mp4'&&(!['h264','hevc','av1','vp9'].includes(v)||a==='vorbis'))continue;
      if(vc.some(vs=>ac.some(as=>native(mime(type,vs,as)))))direct.push(container+':'+v+':'+a);
    }
  }
  for(const v of ['h264','hevc','av1'])if(videoCodecs[v].some(c=>source(mime('video/mp4',c,''))))hlsVideo.push(v);
  for(const a of ['aac','ac3','eac3','mp3','opus','flac','alac'])if(audioCodecs[a].some(c=>source(mime('audio/mp4','',c))))hlsAudio.push(a);
  return {direct,hlsVideo,hlsAudio};
}
// A bounded fallback ladder. Network failures never request an audio encoder.
export function nextPlaybackStrategy({transport,strategy,copyAudio,decodeFailure}){
  if(transport==='direct')return 'hls';
  return transport==='hls'&&strategy!=='audio'&&copyAudio&&decodeFailure?'audio':null;
}
