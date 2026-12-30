import {activityFetcher,instanceId} from '../test-support/discord-activity.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createPlaybackSync} from '../web/playback-sync.js';
import {createPlayerDiagnostics,diagnosticRows} from '../web/player-diagnostics.js';
import {describeSource,sanitizeTranscoding,expectedReasons} from '../src/playback-diagnostics.js';
import {Jellyfin} from '../src/media.js';
import {createApp} from '../src/server.js';
const range=(start,end)=>({length:1,start:()=>start,end:()=>end});
function videoFixture(){let current=0;const seeks=[],listeners=new Map();const video={get currentTime(){return current;},set currentTime(v){seeks.push(v);current=v;},duration:1000,readyState:4,paused:false,seeking:false,playbackRate:1,buffered:range(0,40),videoWidth:1280,videoHeight:720,addEventListener(name,fn){listeners.set(name,fn);},getVideoPlaybackQuality(){return this.quality||{totalVideoFrames:0,droppedVideoFrames:0};}};
return {video,seeks,advance:v=>{current=v;},emit:name=>listeners.get(name)?.()};}
test('la synchronisation ne déclenche pas de sauts pendant le buffering ; un seek volontaire reste immédiat',()=>{
  let now=0;const {video,seeks,advance}=videoFixture(),sync=createPlaybackSync(video,{clock:()=>now});
  sync.update({playing:true,position:0,seekVersion:0});
  advance(5);video.readyState=2;video.buffered=range(0,5);
  for(let i=1;i<=5;i++){now+=2000;sync.update({playing:true,position:5+i*2,seekVersion:0});}
  assert.deepEqual(seeks,[]);assert.equal(video.playbackRate,1);
  sync.update({playing:true,position:80,seekVersion:1});assert.deepEqual(seeks,[80]);
  video.readyState=4;video.buffered=range(80,100);advance(82);
  sync.update({playing:true,position:84,seekVersion:1});assert.equal(video.playbackRate,1.04);
  sync.update({playing:true,position:82,seekVersion:1});assert.equal(video.playbackRate,1);
});
test('recalage important seulement dans un tampon disponible et avec délai',()=>{
  let now=0;const {video,seeks,advance}=videoFixture(),sync=createPlaybackSync(video,{clock:()=>now});
  sync.update({playing:true,position:0,seekVersion:0});advance(3);
  sync.update({playing:true,position:10,seekVersion:0});assert.deepEqual(seeks,[10]);
  advance(11);now=2000;sync.update({playing:true,position:20,seekVersion:0});assert.deepEqual(seeks,[10]);
  now=15000;sync.update({playing:true,position:50,seekVersion:0});assert.deepEqual(seeks,[10]);
  sync.update({playing:true,position:20,seekVersion:0});assert.deepEqual(seeks,[10,20]);
});
test('diagnostic local : tampon, images perdues, interruptions et segment, sans URL',()=>{
  let now=0;const {video,emit,advance}=videoFixture(),diag=createPlayerDiagnostics(video,{clock:()=>now});
  advance(10);emit('waiting');now=2300;emit('playing');
  video.quality={totalVideoFrames:120,droppedVideoFrames:3};
  diag.fragment({frag:{stats:{loading:{start:0,end:500},loaded:125000},url:'http://private/secret'}});
  diag.error({type:'networkError',details:'http://private/secret'});
  const data=diag.snapshot();assert.equal(data.buffer,30);assert.equal(data.dropped,3);assert.equal(data.stallSeconds,2.3);assert.equal(data.lastFragment.bitrate,2000000);
  const rows=diagnosticRows({video,local:data,remote:null,hls:null,sync:{drift:0,jumps:0},room:{}});
  assert.equal(rows[0][1],'Non confirmé par Jellyfin');assert.ok(!JSON.stringify(rows).includes('private'));
});
test('champs Jellyfin en liste blanche : distinction remux / audio / vidéo',()=>{
  const base={IsVideoDirect:true,IsAudioDirect:true,VideoCodec:'h264',AudioCodec:'aac',HardwareAccelerationType:'qsv',Framerate:50,TranscodeReasons:['SubtitleCodecNotSupported','http://secret'],Path:'/secret'};
  assert.equal(sanitizeTranscoding(base).mode,'remux');
  assert.equal(sanitizeTranscoding({...base,IsAudioDirect:false}).mode,'audio-transcode');
  assert.equal(sanitizeTranscoding({...base,IsVideoDirect:false}).mode,'video-transcode');
  assert.equal(sanitizeTranscoding({}),null);
  const out=sanitizeTranscoding({...base,VideoCodec:'http://private'});
  assert.equal(out.videoCodec,null);assert.deepEqual(out.reasons,['SubtitleCodecNotSupported']);assert.ok(!JSON.stringify(out).includes('secret'));
  const src=describeSource({Container:'mkv',Bitrate:8000000},[{Type:'Video',Codec:'hevc',Width:1920,Height:1080,AverageFrameRate:24,BitRate:6000000},{Type:'Audio',Index:1,Codec:'ac3',Channels:6}],1);
  assert.deepEqual(expectedReasons(src,{maxWidth:1280,maxHeight:720,maxBitrate:4000000,burnSubtitles:true}),['VideoCodecNotSupported','AudioCodecNotSupported','VideoResolutionNotSupported','VideoBitrateNotSupported','AudioChannelsNotSupported','SubtitleBurnIn']);
});
test('API diagnostic : seulement le flux authentifié, DeviceId propre et données filtrées',async t=>{
  const item={Id:'film',Type:'Movie',Name:'Démo',RunTimeTicks:1000000000,MediaSources:[{Id:'media',Container:'mkv',Bitrate:6000000,MediaStreams:[{Index:0,Type:'Video',Codec:'hevc',Width:1920,Height:1080,AverageFrameRate:24},{Index:1,Type:'Audio',Codec:'aac',Channels:2}]}]};
  let identity='host',inVoice=true,device=null,probes=0,mode='match';
  const jelly=new Jellyfin({url:'http://jellyfin.private:8096',username:'discord',password:'secret',maxBitrate:4000000},async(url,options)=>{
    if(url.pathname.includes('Authenticate'))return Response.json({AccessToken:'SECRET',User:{Id:'uid'}});
    if(url.pathname.endsWith('.m3u8')){device=url.searchParams.get('DeviceId');assert.ok(options.headers.Authorization.includes('DeviceId="'+device+'"'));return new Response('#EXTM3U\n#EXTINF:4,\nsegment.ts\n',{headers:{'content-type':'application/vnd.apple.mpegurl'}});}
    if(url.pathname.endsWith('/Sessions')){probes++;const id=url.searchParams.get('deviceId');assert.equal(id,device);const entry={DeviceId:id,RemoteEndPoint:'http://jellyfin.private',TranscodingInfo:mode==='audio'?{IsVideoDirect:true,IsAudioDirect:false,Width:1920,Height:1080,VideoCodec:'hevc',AudioCodec:'aac',AudioChannels:2,TranscodeReasons:['AudioCodecNotSupported']}:{IsVideoDirect:false,IsAudioDirect:true,Width:1280,Height:720,VideoCodec:'h264',AudioCodec:'aac',Framerate:42,TranscodeReasons:['VideoCodecNotSupported','secret']}};return Response.json([{...entry,DeviceId:'different'},...(mode==='no-match'?[]:[entry])]);}
    return Response.json(item);
  });
  const config={clientId:'123',secret:'private',guildId:'guild1',roleId:'',cinema:true,music:false},channel='123456789012345678';
  const {app,close}=createApp({config,bot:{client:{isReady:()=>true},present:()=>inVoice,authorized:async()=>{}},jellyfin:jelly,fetcher:activityFetcher(config,channel,async url=>url.endsWith('oauth2/token')?Response.json({access_token:'oauth'}):Response.json({id:identity}))});
  const server=app.listen(0,'127.0.0.1');t.after(()=>{close();server.close();});await new Promise(r=>server.once('listening',r));const root='http://127.0.0.1:'+server.address().port;
  const call=(path,body,session)=>fetch(root+path,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'content-type':'application/json'}),...(session?{authorization:'Bearer '+session}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  const login=async()=> (await (await call('/api/token',{code:'code',channelId:channel,instanceId,guildId:config.guildId})).json()).session;
  const host=await login();identity='guest';const guest=await login();
  const state=await (await call('/api/room/select',{id:'film'},host)).json();const mediaVersion=state.mediaVersion;
  const path='/api/room/diagnostics?mediaVersion='+mediaVersion;
  assert.equal((await call(path)).status,401);assert.equal((await call(path,undefined,guest)).status,409);
  const {url}=await (await call('/api/room/stream',{mediaVersion},host)).json();await call('/api/'+url.slice(2));
  const result=await (await call(path,undefined,host)).json();assert.equal(result.actual.mode,'video-transcode');assert.equal(result.actual.fps,42);assert.equal(result.nativeBlocked,true);assert.equal((await call('/api/room/stream',{mediaVersion},host)).status,422);assert.equal(result.source.videoCodec,'hevc');
  const serialized=JSON.stringify(result);for(const privateValue of [device,'jellyfin.private','SECRET','secret'])assert.ok(!serialized.includes(privateValue));
  await call(path,undefined,host);assert.equal(probes,1);
  assert.equal((await call(path.replace(mediaVersion,'old'),undefined,host)).status,409);
  mode='no-match';const stream=await (await call('/api/room/stream',{mediaVersion},guest)).json();const old=device;
  await call('/api/'+stream.url.slice(2));assert.notEqual(device,old);
  const guestData=await (await call(path,undefined,guest)).json();assert.equal(guestData.actual,null);
  mode='audio';const audioOnly=await (await call('/api/room/stream',{mediaVersion,strategy:'audio'},guest)).json();assert.equal(audioOnly.copyAudio,false);
  assert.equal((await call('/api/'+audioOnly.url.slice(2))).status,200);
  const audioData=await (await call(path,undefined,guest)).json();assert.equal(audioData.actual.mode,'audio-transcode');assert.equal(audioData.nativeBlocked,false);assert.equal(audioData.requested.copyVideo,true);assert.equal(audioData.requested.audioBitrate,256000);assert.equal(audioData.actual.height,1080);
  assert.equal((await call('/api/room/stream',{mediaVersion,strategy:'audio'},guest)).status,200);
  assert.equal((await call('/api/room/stream',{mediaVersion},host)).status,422);
  inVoice=false;assert.equal((await call(path,undefined,host)).status,403);
});
