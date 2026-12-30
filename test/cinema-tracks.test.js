import {activityFetcher,instanceId} from '../test-support/discord-activity.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {Jellyfin} from '../src/media.js';
import {createApp} from '../src/server.js';
const item={Id:'abc',Name:'Démo',Type:'Movie',RunTimeTicks:1200000000,MediaSources:[{Id:'media',Path:'/private/video.mkv',DefaultAudioStreamIndex:1,MediaStreams:[{Index:0,Type:'Video',Codec:'h264'},{Index:1,Type:'Audio',Codec:'aac',Language:'fra',DisplayTitle:'Français AAC'},{Index:2,Type:'Audio',Codec:'ac3',Channels:6,Language:'eng',DisplayTitle:'Anglais AC3'},{Index:3,Type:'Subtitle',Language:'fra',IsTextSubtitleStream:true,Codec:'srt',DisplayTitle:'Français SRT',Path:'/secret/sub.srt'},{Index:4,Type:'Subtitle',Language:'eng',IsTextSubtitleStream:false,Codec:'pgssub',DisplayTitle:'English PGS'}]}]};
function jellyFixture(){const requests=[];let invalid=false;const jelly=new Jellyfin({url:'http://jellyfin.private:8096',username:'discord',password:'secret',maxBitrate:4000000},async(url,options)=>{
  requests.push({url,options});
  if(url.pathname.includes('Authenticate'))return Response.json({AccessToken:'SECRET',User:{Id:'userId'}});
  if(url.pathname.endsWith('Stream.vtt'))return new Response(invalid?'private error':'WEBVTT\n\nNOTE private http://jellyfin.private:8096\n\n00:00:00.000 --> 00:00:02.000\nTexte de test\n',{headers:{'content-type':'text/vtt'}});
  if(url.pathname.endsWith('.m3u8'))return new Response('#EXTM3U\nsegment.ts\n',{headers:{'content-type':'application/vnd.apple.mpegurl'}});
  if(url.pathname.endsWith('.ts'))return new Response('segment',{headers:{'content-type':'video/mp2t'}});
  return Response.json(item);
});return {jelly,requests,invalid:()=>{invalid=true;}};}
test('pistes Jellyfin filtrées, VTT texte et incrustation PGS, aucun chemin privé dans les options',async()=>{
  const {jelly}=jellyFixture();const tracks=await jelly.tracks(item.Id);
  assert.deepEqual(tracks.audio.map(t=>t.index),[1,2]);assert.equal(tracks.defaultAudio,1);
  assert.deepEqual(tracks.subtitles.map(t=>[t.index,t.method]),[[3,'text'],[4,'burn']]);assert.ok(!JSON.stringify(tracks).includes('/private'));assert.ok(!JSON.stringify(tracks).includes('/secret'));
  const sub=await jelly.subtitle(item.Id,3);assert.equal(sub.pathname,'/Videos/abc/media/Subtitles/3/0/Stream.vtt');assert.ok(!sub.href.includes('SECRET'));await assert.rejects(jelly.subtitle(item.Id,4),/indisponible/);
  const stream=await jelly.playback(item.Id,{audioIndex:2});assert.equal(stream.searchParams.get('AudioStreamIndex'),'2');assert.equal(stream.searchParams.get('SubtitleStreamIndex'),'-1');assert.equal(stream.searchParams.has('SubtitleMethod'),false);assert.equal(stream.searchParams.get('VideoCodec'),'copy');assert.equal(stream.searchParams.get('AudioCodec'),'copy');await assert.rejects(jelly.playback(item.Id,{audioIndex:2,burnSubtitleIndex:4}),e=>e.status===422);
  assert.equal((await jelly.playback(item.Id)).searchParams.get('AudioStreamIndex'),'1');await assert.rejects(jelly.playback(item.Id,{audioIndex:0}),/Piste audio/);await assert.rejects(jelly.playback(item.Id,{burnSubtitleIndex:3}),/Sous-titre/);
});
test('choix locaux par spectateur, VTT privé par ticket, vidéo inchangée pour le reste du salon',async t=>{
  const {jelly,requests,invalid}=jellyFixture();let identity='host',inVoice=true;
  const config={clientId:'123',secret:'private',guildId:'guild1',roleId:'',cinema:true,music:false};const channel='123456789012345678';
  const bot={client:{isReady:()=>true},present:()=>inVoice,authorized:async()=>{}};
  const {app,close}=createApp({config,bot,jellyfin:jelly,fetcher:activityFetcher(config,channel,async url=>url.endsWith('oauth2/token')?Response.json({access_token:'oauth'}):Response.json({id:identity}))});
  const server=app.listen(0,'127.0.0.1');t.after(()=>{close();server.close();});await new Promise(r=>server.once('listening',r));const root='http://127.0.0.1:'+server.address().port;
  const call=(path,body,session)=>fetch(root+path,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'content-type':'application/json'}),...(session?{authorization:'Bearer '+session}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  const login=async()=> (await (await call('/api/token',{code:'code',channelId:channel,instanceId,guildId:config.guildId})).json()).session;
  const host=await login();identity='guest';const guest=await login();
  const state=await (await call('/api/room/select',{id:'abc'},host)).json();const mediaVersion=state.mediaVersion;
  assert.equal((await call('/api/room/control',{action:'play'},guest)).status,403);
  assert.equal(state.autoplayPending,true);assert.equal(state.playing,false);
  assert.equal((await call('/api/room/ready',{mediaVersion},guest)).status,403);
  assert.equal((await call('/api/room/ready',{mediaVersion:'old'},host)).status,409);
  const ready=await (await call('/api/room/ready',{mediaVersion},host)).json();
  assert.equal(ready.playing,true);assert.equal(ready.autoplayPending,false);
  const joined=await (await call('/api/room',undefined,guest)).json();assert.equal(joined.playing,true);assert.equal(joined.mediaVersion,mediaVersion);

  const tracks=await (await call('/api/room/tracks?mediaVersion='+mediaVersion,undefined,guest)).json();assert.equal(tracks.subtitles.length,2);
  assert.equal((await call('/api/room/stream',{mediaVersion,audioIndex:'2'},guest)).status,400);
  const original=await (await call('/api/room/stream',{mediaVersion},host)).json();
  assert.equal((await call('/api/room/stream',{mediaVersion,audioIndex:2,burnSubtitleIndex:4},guest)).status,422);
  const personalized=await (await call('/api/room/stream',{mediaVersion,audioIndex:2,capabilities:{hlsVideo:['h264'],hlsAudio:['aac']}},guest)).json();assert.notEqual(personalized.url,original.url);assert.equal(personalized.copyAudio,false);assert.equal(original.copyAudio,true);
  const manifest=await call('/api/'+personalized.url.slice(2));assert.equal(manifest.status,200);assert.equal(requests.at(-1).url.searchParams.get('AudioStreamIndex'),'2');assert.equal(requests.at(-1).url.searchParams.get('SubtitleStreamIndex'),'-1');
  const playlist=await manifest.text();assert.ok(!playlist.includes('jellyfin.private'));const segment=playlist.split('\n').find(line=>line.startsWith('./'));assert.ok(segment);
  assert.equal((await call('/api/media/'+segment.slice(2))).status,200);
  const segmentRequest=requests.findLast(r=>r.url.pathname.endsWith('.ts')).url.searchParams;
  assert.equal(segmentRequest.get('VideoCodec'),'copy');assert.equal(segmentRequest.get('AudioCodec'),'aac');assert.equal(segmentRequest.get('AllowVideoStreamCopy'),'true');assert.equal(segmentRequest.get('AllowAudioStreamCopy'),'false');assert.equal(segmentRequest.get('AudioBitRate'),'256000');assert.equal(segmentRequest.get('MaxAudioChannels'),'2');assert.equal(segmentRequest.get('AudioStreamIndex'),'2');assert.equal(segmentRequest.has('VideoBitrate'),false);
  assert.equal((await call('/api/'+original.url.slice(2))).status,200);assert.equal(requests.at(-1).url.searchParams.get('AudioStreamIndex'),'1');
  assert.equal((await call('/api/room/subtitle',{mediaVersion,index:4},guest)).status,400);
  const sub=await (await call('/api/room/subtitle',{mediaVersion,index:3},guest)).json();assert.match(sub.url,/^\.\/media\/[A-Za-z0-9_-]{32}\.vtt$/);
  const vtt=await call('/api/'+sub.url.slice(2));assert.equal(vtt.status,200);assert.match(vtt.headers.get('content-type'),/text\/vtt/);const text=await vtt.text();assert.match(text,/Texte de test/);assert.ok(!text.includes('jellyfin.private'));assert.ok(!text.includes('SECRET'));
  const next=await (await call('/api/room',undefined,host)).json();assert.equal(next.mediaVersion,mediaVersion);
  invalid();assert.equal((await call('/api/'+sub.url.slice(2))).status,502);
  inVoice=false;assert.equal((await call('/api/'+sub.url.slice(2))).status,403);
});
