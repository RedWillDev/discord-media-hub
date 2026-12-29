// Fixed fields and labels only: never forward a Jellyfin session or arbitrary upstream strings.
const codecs=new Set(['h264','hevc','av1','vp8','vp9','mpeg2video','mpeg4','vc1','aac','ac3','eac3','dts','truehd','flac','opus','mp3','vorbis','pcm_s16le','pcm_s24le','alac','wma','copy']);
const containers=new Set(['mkv','matroska','mp4','mov','avi','webm','ts','mpegts','m2ts','mpeg','fmp4']);
const accel=new Set(['none','qsv','vaapi','nvenc','amf','videotoolbox','rkmpp','v4l2m2m']);
const reasons=new Set(['ContainerNotSupported','VideoCodecNotSupported','AudioCodecNotSupported','SubtitleCodecNotSupported','AudioChannelsNotSupported','VideoBitrateNotSupported','AudioBitrateNotSupported','ContainerBitrateExceedsLimit','VideoResolutionNotSupported','VideoFramerateNotSupported','VideoLevelNotSupported','VideoProfileNotSupported','AudioProfileNotSupported','AudioSampleRateNotSupported','VideoBitDepthNotSupported','VideoRangeTypeNotSupported','VideoCodecTagNotSupported','AudioBitDepthNotSupported','DirectPlayError','SubtitleBurnIn','VideoInterlacedNotSupported','RefFramesNotSupported','AnamorphicVideoNotSupported','SecondaryAudioNotSupported','AudioIsExternal','UnknownVideoStreamInfo','UnknownAudioStreamInfo']);
const enumValue=(value,allowed)=>typeof value==='string'&&allowed.has(value.toLowerCase())?value.toLowerCase():null;
const num=(value,max=1e9)=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=max?value:null;
export function describeSource(source,streams,audioIndex){
  const v=streams.find(s=>s.Type==='Video'),a=streams.find(s=>s.Type==='Audio'&&s.Index===audioIndex)||streams.find(s=>s.Type==='Audio');
  return {container:enumValue(typeof source.Container==='string'?source.Container.split(',')[0]:source.Container,containers),videoCodec:enumValue(v?.Codec,codecs),audioCodec:enumValue(a?.Codec,codecs),
    width:num(v?.Width,16384),height:num(v?.Height,16384),fps:num(v?.AverageFrameRate??v?.RealFrameRate,300),
    bitrate:num(source.Bitrate),videoBitrate:num(v?.BitRate),audioChannels:num(a?.Channels,64)};
}
export function sanitizeTranscoding(info){
  if(!info||typeof info!=='object'||typeof info.IsVideoDirect!=='boolean'||typeof info.IsAudioDirect!=='boolean')return null;
  return {mode:!info.IsVideoDirect?'video-transcode':!info.IsAudioDirect?'audio-transcode':'remux',
    videoCodec:enumValue(info.VideoCodec,codecs),audioCodec:enumValue(info.AudioCodec,codecs),container:enumValue(info.Container,containers),
    width:num(info.Width,16384),height:num(info.Height,16384),bitrate:num(info.Bitrate),fps:num(info.Framerate,100000),
    completion:num(info.CompletionPercentage,100),audioChannels:num(info.AudioChannels,64),hardwareSetting:enumValue(info.HardwareAccelerationType,accel),
    reasons:Array.isArray(info.TranscodeReasons)?[...new Set(info.TranscodeReasons.filter(r=>reasons.has(r)))].slice(0,20):[]};
}
export function expectedReasons(source,request){
  if(!source||!request)return [];
  return [
    ...(source.videoCodec&&source.videoCodec!==(request.videoCodec||'h264')?['VideoCodecNotSupported']:[]),
    ...(source.audioCodec&&source.audioCodec!==(request.audioCodec||'aac')?['AudioCodecNotSupported']:[]),
    ...((request.maxWidth>0&&source.width>request.maxWidth)||(request.maxHeight>0&&source.height>request.maxHeight)?['VideoResolutionNotSupported']:[]),
    ...(request.maxBitrate>0&&source.videoBitrate>request.maxBitrate?['VideoBitrateNotSupported']:[]),
    ...(request.copyAudio!==true&&source.audioChannels>2?['AudioChannelsNotSupported']:[]),
    ...(request.burnSubtitles?['SubtitleBurnIn']:[])
  ];
}
