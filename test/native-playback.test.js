import {activityFetcher,instanceId} from '../test-support/discord-activity.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {playbackPlan,normalizeCapabilities,filterNativeManifest,pinNativeCopyUrl,copyOptions,audioCompatibilityOptions,probeNativePlayback} from '../src/native-playback.js';
import {detectCapabilities,nextPlaybackStrategy} from '../web/client-capabilities.js';
import {Jellyfin} from '../src/media.js';
import {createApp} from '../src/server.js';
const source={Id:'source',Container:'mp4',Protocol:'File',SupportsDirectPlay:true,Bitrate:30000000};
const streams=[{Index:0,Type:'Video',Codec:'hevc',Width:3840,Height:2160,BitRate:28000000,AverageFrameRate:24},{Index:1,Type:'Audio',Codec:'aac',Channels:2}];
const caps={direct:['mp4:hevc:aac'],hlsVideo:['h264','hevc'],hlsAudio:['aac']};
function plan(extra={}){return playbackPlan({source,streams,audioIndex:1,burnSubtitles:false,capabilities:caps,maxBitrate:4000000,...extra});}
test('fichier 4K compatible : Direct Play au débit original, sans conversion',()=>{
  const direct=plan();assert.equal(direct.transport,'direct');assert.equal(direct.extension,'mp4');assert.equal(direct.maxBitrate,null);
  assert.equal(plan({source:{...source,IsRemote:true}}).transport,'hls');
  assert.equal(plan({streams:[...streams,{Index:2,Type:'Audio',Codec:'aac'}],audioIndex:2,explicitAudio:true}).transport,'hls');
  assert.throws(()=>plan({burnSubtitles:true}),e=>e.status===422);
});
test('MKV HEVC : remux ou audio AAC seulement, refus du codec vidéo incompatible',()=>{
  let result=plan({source:{...source,Container:'mkv'}});assert.equal(result.transport,'hls');assert.equal(result.videoCodec,'hevc');assert.equal(result.copyVideo,true);assert.equal(result.copyAudio,true);assert.equal(result.maxBitrate,null);assert.equal(result.segmentContainer,'mp4');
  for(const incompatible of ['dts','truehd','ac3','eac3']){
    const audioOnly=plan({source:{...source,Container:'mkv'},streams:[streams[0],{...streams[1],Codec:incompatible,Channels:8}]});
    assert.equal(audioOnly.transport,'hls');assert.equal(audioOnly.videoCodec,'hevc');assert.equal(audioOnly.copyVideo,true);assert.equal(audioOnly.copyAudio,false);assert.equal(audioOnly.audioCodec,'aac');assert.equal(audioOnly.audioBitrate,256000);assert.equal(audioOnly.maxAudioChannels,2);assert.equal(audioOnly.maxBitrate,null);
  }
  assert.equal(plan({source:{...source,Container:'mkv'},streams:[streams[0],{...streams[1],Codec:'ac3'}],capabilities:{...caps,hlsAudio:['aac','ac3']}}).copyAudio,true);
  assert.equal(plan({source:{...source,Container:'mkv'},streams:[streams[0],{...streams[1],Codec:'flac'}],capabilities:{...caps,hlsAudio:['aac','flac']}}).copyAudio,true);
  assert.equal(plan({strategy:'audio'}).copyAudio,false);assert.equal(plan({strategy:'audio'}).copyVideo,true);
  assert.equal(plan({strategy:'audio',streams:[streams[0]]}).copyAudio,true);
  assert.throws(()=>plan({capabilities:{hlsVideo:['h264'],hlsAudio:['aac']}}),e=>e.status===422);
  assert.equal(plan({strategy:'compatible'}).copyVideo,true);assert.equal(plan({strategy:'compatible'}).copyAudio,true);
  assert.deepEqual(normalizeCapabilities({direct:['http://private','mp4:h264:aac','mp4:h264:aac'],hlsVideo:['h264','anything'],hlsAudio:['aac']}).direct,['mp4:h264:aac']);
});
test('les capacités sont testées localement, pas supposées',()=>{
  const video={canPlayType:mime=>mime.includes('video/mp4')&&mime.includes('avc1')&&mime.includes('mp4a.40.2')?'probably':''};
  const detected=detectCapabilities(video,{mse:{isTypeSupported:mime=>mime.includes('avc1')||mime.includes('mp4a.40.2')},nativeHls:false});
  assert.ok(detected.direct.includes('mp4:h264:aac'));assert.ok(!detected.direct.includes('mp4:hevc:aac'));assert.deepEqual(detected.hlsVideo,['h264']);assert.deepEqual(detected.hlsAudio,['aac']);
});
function fixture(){
  const item={Id:'movie',Type:'Movie',Name:'Démo 4K',RunTimeTicks:1000000000,MediaSources:[{...source,DefaultAudioStreamIndex:1,MediaStreams:streams}]};
  const requests=[];
  const jelly=new Jellyfin({url:'http://jellyfin.private:8096',username:'discord',password:'secret',maxBitrate:4000000},async(url,options)=>{
    requests.push({url,options});
    if(url.pathname.includes('Authenticate'))return Response.json({AccessToken:'SECRET',User:{Id:'uid'}});
    if(url.pathname.endsWith('/stream')){
      const bytes=Buffer.from('0123456789');const range=options.headers.Range;
      const result=range?bytes.subarray(2,5):bytes;
      return new Response(options.method==='HEAD'?null:result,{status:range?206:200,headers:{'content-type':'video/mp4','accept-ranges':'bytes','content-length':String(result.length),...(range?{'content-range':'bytes 2-4/10'}:{}),'content-disposition':'attachment; filename="/private/source.mp4"'}});
    }
    if(url.pathname.endsWith('.m3u8'))return new Response('#EXTM3U\n#EXTINF:4,\nsegment.ts\n',{headers:{'content-type':'application/vnd.apple.mpegurl'}});
    return Response.json(item);
  });
  return {jelly,requests};
}
test('URLs Jellyfin : fichier statique ou uniquement copy/copy, jamais de paramètres de conversion',async()=>{
  const {jelly}=fixture();const original=await jelly.preparePlayback('movie',{capabilities:caps});
  assert.equal(original.url.pathname,'/Videos/movie/stream');assert.equal(original.url.searchParams.get('Static'),'true');
  assert.equal(original.url.searchParams.has('VideoBitrate'),false);assert.equal(original.url.searchParams.has('Width'),false);
  const hls=await jelly.preparePlayback('movie',{capabilities:caps,strategy:'hls'});
  assert.equal(hls.url.searchParams.get('VideoCodec'),'copy');assert.equal(hls.url.searchParams.get('AllowVideoStreamCopy'),'true');
  assert.equal(hls.url.searchParams.has('VideoBitrate'),false);assert.equal(hls.url.searchParams.has('MaxHeight'),false);
  const compatible=await jelly.preparePlayback('movie',{capabilities:caps,strategy:'compatible'});
  assert.equal(compatible.url.searchParams.get('VideoCodec'),'copy');assert.equal(compatible.url.searchParams.get('AudioCodec'),'copy');assert.equal(compatible.url.searchParams.has('Width'),false);assert.equal(compatible.url.searchParams.has('Height'),false);assert.equal(compatible.url.searchParams.has('VideoBitrate'),false);
  assert.equal(compatible.url.searchParams.has('MaxWidth'),false);assert.equal(compatible.url.searchParams.has('MaxHeight'),false);
  const converted=await jelly.preparePlayback('movie',{capabilities:caps,strategy:'audio'});
  for(const [key,value] of Object.entries(audioCompatibilityOptions))assert.equal(converted.url.searchParams.get(key),value);
  assert.equal(converted.requested.copyVideo,true);assert.equal(converted.requested.copyAudio,false);
  for(const key of ['Width','Height','MaxWidth','MaxHeight','VideoBitrate','Framerate','Profile','Level'])assert.equal(converted.url.searchParams.has(key),false);
});
test('proxy direct natif : Range 206, HEAD, confidentialité, changement et contrôle d’accès',async t=>{
  const {jelly,requests}=fixture();let inVoice=true;
  const config={clientId:'123',secret:'private',guildId:'guild1',roleId:'',cinema:true,music:false},channel='123456789012345678';
  const {app,close}=createApp({config,bot:{client:{isReady:()=>true},present:()=>inVoice,authorized:async()=>{}},jellyfin:jelly,fetcher:activityFetcher(config,channel,async url=>url.endsWith('oauth2/token')?Response.json({access_token:'oauth'}):Response.json({id:'host'}))});
  const server=app.listen(0,'127.0.0.1');t.after(()=>{close();server.close();});await new Promise(r=>server.once('listening',r));const root='http://127.0.0.1:'+server.address().port;
  const call=(path,body,session,extra={})=>fetch(root+path,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'content-type':'application/json'}),...(session?{authorization:'Bearer '+session}:{})},body:body===undefined?undefined:JSON.stringify(body),...extra});
  const session=(await (await call('/api/token',{code:'code',channelId:channel,instanceId,guildId:config.guildId})).json()).session;
  const {mediaVersion}=await (await call('/api/room/select',{id:'movie'},session)).json();
  const stream=await (await call('/api/room/stream',{mediaVersion,capabilities:caps},session)).json();assert.equal(stream.transport,'direct');assert.match(stream.url,/^\.\/media\/[A-Za-z0-9_-]{32}\.mp4$/);assert.ok(!JSON.stringify(stream).includes('jellyfin.private'));
  const path='/api/'+stream.url.slice(2),res=await call(path,undefined,undefined,{headers:{Range:'bytes=2-4'}});
  assert.equal(res.status,206);assert.equal(res.headers.get('content-range'),'bytes 2-4/10');assert.equal(res.headers.get('content-type'),'video/mp4');assert.equal(res.headers.get('content-disposition'),null);assert.equal(await res.text(),'234');
  assert.equal(requests.at(-1).options.headers.Range,'bytes=2-4');
  const head=await call(path,undefined,undefined,{method:'HEAD'});assert.equal(head.status,200);assert.equal(head.headers.get('content-length'),'10');
  assert.equal((await call(path,undefined,undefined,{headers:{Range:'bytes=0-1,4-5'}})).status,416);
  const debug=await (await call('/api/room/diagnostics?mediaVersion='+mediaVersion,undefined,session)).json();assert.equal(debug.actual.mode,'direct-play');assert.equal(debug.source.height,2160);
  const fallback=await (await call('/api/room/stream',{mediaVersion,capabilities:caps,strategy:'hls'},session)).json();assert.equal(fallback.transport,'hls');assert.equal((await call(path)).status,404);
  inVoice=false;assert.equal((await call('/api/'+fallback.url.slice(2))).status,403);
});
test('les variantes HLS de conversion sont retirées et les segments restent épinglés en copie',()=>{
  const base=new URL('http://jellyfin.private/Videos/movie/master.m3u8?DeviceId=device&MediaSourceId=source&AudioStreamIndex=3&SegmentContainer=mp4&VideoCodec=copy&AudioCodec=copy');
  const manifest='#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=20000000\nmain.m3u8?VideoCodec=copy&AudioCodec=copy\n#EXT-X-STREAM-INF:BANDWIDTH=4000000\nmain.m3u8?VideoCodec=h264&AllowVideoStreamCopy=false\n';
  const filtered=filterNativeManifest(manifest,base);assert.match(filtered,/20000000/);assert.ok(!filtered.includes('4000000'));assert.ok(!filtered.includes('h264'));
  assert.throws(()=>filterNativeManifest('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nmain.m3u8?AudioCodec=aac',base),e=>e.status===422);
  const target=pinNativeCopyUrl(new URL('hls1/main/0.mp4?runtimeTicks=123&actualSegmentLengthTicks=456&DeviceId=other&api_key=SECRET',base),base);
  for(const [key,value] of Object.entries(copyOptions))assert.equal(target.searchParams.get(key),value);
  assert.equal(target.searchParams.get('DeviceId'),'device');assert.equal(target.searchParams.get('AudioStreamIndex'),'3');assert.equal(target.searchParams.get('runtimeTicks'),'123');assert.ok(!target.href.includes('SECRET'));
  assert.throws(()=>pinNativeCopyUrl(new URL('main.m3u8?MaxHeight=720',base),base),e=>e.status===422);
  assert.throws(()=>pinNativeCopyUrl(new URL('main.m3u8?SubtitleMethod=Encode',base),base),e=>e.status===422);
});
test('AAC fixe dans chaque variante et segment, toute conversion vidéo reste interdite',()=>{
  const base=new URL('http://jellyfin.private/Videos/movie/master.m3u8?DeviceId=device&MediaSourceId=source&AudioStreamIndex=3&SegmentContainer=mp4&VideoCodec=copy&AudioCodec=aac');
  const playlist=['#EXTM3U','#EXT-X-STREAM-INF:BANDWIDTH=20000000','main.m3u8?VideoCodec=copy&AudioCodec=aac&AllowAudioStreamCopy=false','#EXT-X-STREAM-INF:BANDWIDTH=4000000','main.m3u8?VideoCodec=h264&AudioCodec=aac','#EXT-X-STREAM-INF:BANDWIDTH=3000000','main.m3u8?VideoCodec=copy&AudioCodec=aac&Width=1280','#EXT-X-STREAM-INF:BANDWIDTH=2000000','main.m3u8?VideoCodec=copy&AudioCodec=mp3'].join('\n');
  const filtered=filterNativeManifest(playlist,base);assert.match(filtered,/20000000/);assert.doesNotMatch(filtered,/4000000|3000000|BANDWIDTH=2000000\b/);
  const segment=pinNativeCopyUrl(new URL('hls1/main/0.mp4?runtimeTicks=123&AudioBitRate=999999&AudioChannels=8&api_key=SECRET',base),base);
  for(const [key,value] of Object.entries(audioCompatibilityOptions))assert.equal(segment.searchParams.get(key),value);
  assert.equal(segment.searchParams.has('AudioChannels'),false);assert.equal(segment.searchParams.get('AudioStreamIndex'),'3');assert.equal(segment.searchParams.get('runtimeTicks'),'123');assert.ok(!segment.href.includes('SECRET'));
  for(const query of ['VideoCodec=h264','AllowVideoStreamCopy=false','Height=720','VideoBitrate=4000000','Framerate=30','SubtitleMethod=Encode','SubtitleStreamIndex=2','AudioCodec=mp3','RequireAvc=true','EnableAdaptiveBitrateStreaming=true']){
    assert.throws(()=>pinNativeCopyUrl(new URL('main.m3u8?'+query,base),base),e=>e.status===422);
  }
});
test('le repli audio est borné et ne se déclenche pas sur une simple erreur réseau',()=>{
  assert.equal(nextPlaybackStrategy({transport:'direct',strategy:'auto',copyAudio:true}),'hls');
  assert.equal(nextPlaybackStrategy({transport:'hls',strategy:'hls',copyAudio:true,decodeFailure:true}),'audio');
  assert.equal(nextPlaybackStrategy({transport:'hls',strategy:'auto',copyAudio:false,decodeFailure:true}),null);
  assert.equal(nextPlaybackStrategy({transport:'hls',strategy:'audio',copyAudio:true,decodeFailure:true}),null);
  assert.equal(nextPlaybackStrategy({transport:'hls',strategy:'hls',copyAudio:true,decodeFailure:false}),null);
});
test('un rapport audio seul est autorisé, un encodage vidéo bloque le flux même sans Debug',async()=>{
  let calls=0;const playback={nativeCopy:true,deviceId:'device',nativeBlocked:false};
  let mode='audio-transcode';const jellyfin={transcodingInfo:async()=>{calls++;return {mode};}};
  await probeNativePlayback(jellyfin,playback);assert.equal(playback.nativeBlocked,false);
  await probeNativePlayback(jellyfin,playback);assert.equal(calls,1);
  mode='video-transcode';await probeNativePlayback(jellyfin,playback,{maxAge:0});assert.equal(playback.nativeBlocked,true);assert.equal(calls,2);
});
