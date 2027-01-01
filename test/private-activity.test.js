import test from 'node:test';
import assert from 'node:assert/strict';
import {AccessPolicy} from '../src/access-policy.js';
import {ActivityLaunches} from '../src/activity-launches.js';
import {Bot} from '../src/bot.js';
import {createApp} from '../src/server.js';
import {PersonalMusic} from '../src/personal-music.js';
import {createPersonalAudio,personalAudioUrl} from '../web/personal-audio.js';

const owner='111111111111111111',guest='222222222222222222',guild='333333333333333333',channel='444444444444444444';
const song=id=>({id,title:'Test '+id,artist:'Test',duration:30});
test('File personnelle : isolation, révocation, compatibilité, répétition et événements périmés',()=>{
  const tickets=new Map(),a=new PersonalMusic('a',tickets),b=new PersonalMusic('b',tickets);
  a.add([song('one'),song('two')],'now');b.add([song('other')],'now');
  const first=a.ticket;assert.equal(a.current.id,'one');assert.equal(b.current.id,'other');
  a.control('failed',{playbackId:first});assert.equal(a.format,'mp3');assert.notEqual(a.ticket,first);assert.ok(!tickets.has(first));
  a.control('ended',{playbackId:first});assert.equal(a.current.id,'one');
  a.control('repeat',{mode:'one'});a.control('ended',{playbackId:a.ticket});assert.equal(a.current.id,'one');
  a.control('repeat',{mode:'off'});a.control('skip');assert.equal(a.current.id,'two');
  a.control('previous',{position:1});assert.equal(a.current.id,'one');
  a.control('failed',{playbackId:a.ticket});a.control('failed',{playbackId:a.ticket});
  assert.equal(a.status,'paused');assert.equal(a.transport().failed,true);
  a.control('resume');assert.equal(a.format,'mp3');assert.ok(a.ticket);
  a.control('stop');assert.equal(a.current,null);assert.equal(tickets.size,1);
  b.close();assert.equal(tickets.size,0);
});
test('Commandes privées : installation utilisateur, propriétaire explicite, onglet demandé',async()=>{
  const b=Object.create(Bot.prototype);b.config={adminUserId:owner,cinema:true,music:true};b.activityLaunches=new ActivityLaunches();
  assert.deepEqual(b.privateCommands().map(c=>c.name),['cinema','admin','redify']);
  for(const c of b.privateCommands()){assert.deepEqual(c.integration_types,[1]);assert.deepEqual(c.contexts,[1,2]);}
  let launched=0,denied=0;
  const i={commandName:'redify',channelId:channel,user:{id:guest},reply:async()=>{denied++;},launchActivity:async()=>{launched++;return {resource:{activityInstance:{id:'instance'}}};}};
  await b.privateInteraction(i);assert.equal(denied,1);assert.equal(launched,0);
  await b.privateInteraction({...i,user:{id:owner}});assert.equal(launched,1);assert.equal(b.activityLaunches.get('instance',channel).tab,'music');
  b.access=new AccessPolicy(null,guild,owner);
  b.access.update(owner,{action:'activityChannel',channelId:channel,guildId:null,allowed:true,revision:0});
  await b.privateInteraction(i);assert.equal(launched,2);
  await b.privateInteraction({...i,commandName:'admin'});assert.equal(denied,2);
  await b.privateInteraction({...i,channelId:'555555555555555555'});assert.equal(denied,3);
});
test('MP : vérification Discord, administration et lecture audio protégée sans vocal',async t=>{
  let user=owner,users=[owner,guest],kind='pc',now=1000;
  const config={clientId:'123',secret:'private',token:'private',guildId:guild,adminUserId:owner,cinema:true,music:true};
  const access=new AccessPolicy(null,guild,owner),activityLaunches=new ActivityLaunches(()=>now);
  activityLaunches.begin(channel,owner,'music')('instance');
  const bot={access,activityLaunches,client:{isReady:()=>true},isAdmin:id=>id===owner,inGuild:()=>true,present:()=>assert.fail('Pas de vocal en MP'),authorized:()=>assert.fail('Pas de contrôle vocal en MP'),adminGuilds:()=>[],adminMembers:()=>[],enqueue:()=>assert.fail('Pas de bot audio'),snapshot:()=>assert.fail('Pas de file vocale')};
  const navidrome={song:async id=>song(id),personalStream:async(id,{format,range})=>{
    assert.equal(id,'first');assert.ok(['raw','mp3'].includes(format));
    return new Response(new Uint8Array(range?[2,3]:[1,2,3,4]),{status:range?206:200,headers:{'content-type':'audio/mpeg','content-length':range?'2':'4','accept-ranges':'bytes',...(range?{'content-range':'bytes 1-2/4'}:{})}});
  }};
  const jellyfin={search:async()=>[{title:'Film autorisé'}],getItem:async id=>({Id:id,Name:'Film autorisé'}),item:i=>({id:i.Id,title:i.Name,duration:90}),playback:async()=>new URL('http://jellyfin.private/Videos/film/main.m3u8')};
  const fetcher=async url=>{
    if(url.endsWith('/oauth2/token'))return Response.json({access_token:'oauth'});
    if(url.endsWith('/users/@me'))return Response.json({id:user});
    if(url.includes('/activity-instances/'))return Response.json({application_id:config.clientId,instance_id:'instance',location:{kind,channel_id:channel},users});
    assert.fail('Unexpected Discord request');
  };
  const {app,close}=createApp({config,bot,navidrome,jellyfin,fetcher,access,clock:()=>now});
  const server=app.listen(0,'127.0.0.1');t.after(()=>{close();server.close();});await new Promise(r=>server.once('listening',r));
  const root='http://127.0.0.1:'+server.address().port;
  const call=(path,session,body,headers={})=>fetch(root+path,{method:body===undefined?'GET':'POST',headers:{...headers,...(session?{authorization:'Bearer '+session}:{}),...(body===undefined?{}:{'content-type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});
  const login=(extra={})=>call('/api/token',null,{code:'code',channelId:channel,guildId:null,instanceId:'instance',...extra});
  user=guest;assert.equal((await login({userId:owner})).status,403);user=owner;
  kind='gc';assert.equal((await login()).status,403);kind='pc';
  assert.equal((await login({instanceId:'forged'})).status,403);
  const auth=await login();assert.equal(auth.status,200);const {session,access:cap,initialTab}=await auth.json();
  assert.deepEqual(cap,{admin:true,cinema:true,music:true,bot:false,external:true,personalMusic:true,privateChannel:true});
  assert.equal(initialTab,'music');assert.equal((await call('/api/admin',session)).status,200);assert.equal((await call('/api/movies',session)).status,200);
  assert.equal((await call('/api/music/add',session,{kind:'song',id:'first',mode:'now'})).status,200);
  const state=async(s=session)=>(await call('/api/music/state',s)).json();
  const first=await state();assert.equal(first.current.id,'first');assert.equal(first.format,'raw');
  const path='/api/'+first.stream.slice(2);let audio=await call(path);assert.equal(audio.status,200);assert.deepEqual([...new Uint8Array(await audio.arrayBuffer())],[1,2,3,4]);
  audio=await call(path,null,undefined,{Range:'bytes=1-2'});assert.equal(audio.status,206);assert.equal(audio.headers.get('content-range'),'bytes 1-2/4');await audio.arrayBuffer();
  assert.equal((await call(path,null,undefined,{Range:'bytes=0-1,2-3'})).status,416);
  const separate=(await (await login()).json()).session;assert.equal((await state(separate)).current,null);
  await call('/api/music/control',session,{action:'failed',playbackId:first.playbackId});
  assert.equal((await call(path)).status,404);
  const second=await state();assert.equal(second.format,'mp3');assert.notEqual(second.playbackId,first.playbackId);
  await call('/api/music/control',session,{action:'ended',playbackId:first.playbackId});assert.equal((await state()).current.id,'first');
  const grant=(id=channel,allowed=true)=>call('/api/admin/policy',session,{action:'activityChannel',channelId:id,guildId:null,allowed,revision:access.data.revision});
  assert.equal((await grant('555555555555555555')).status,403);
  assert.equal((await grant()).status,200);
  user=guest;
  assert.equal((await login({channelId:'555555555555555555'})).status,403);
  const guestAuth=await login();assert.equal(guestAuth.status,200);const friend=await guestAuth.json();
  assert.equal(friend.access.admin,false);assert.equal(friend.access.cinema,true);assert.equal(friend.access.music,true);
  assert.equal((await call('/api/admin',friend.session)).status,403);
  assert.equal((await call('/api/movies',friend.session)).status,200);
  const selected=await (await call('/api/room/select',session,{id:'film'})).json();assert.ok(selected.canControl);
  const joined=await (await call('/api/room',friend.session)).json();assert.equal(joined.item.id,'film');assert.equal(joined.canControl,false);
  const filmStream=await (await call('/api/room/stream',friend.session,{mediaVersion:selected.mediaVersion})).json();assert.ok(filmStream.url);
  assert.equal((await call('/api/music/add',friend.session,{kind:'song',id:'first'})).status,200);
  const guestStream=(await state(friend.session)).stream;assert.ok(guestStream);
  assert.equal((await grant(channel,false)).status,200);
  assert.equal((await call('/api/'+guestStream.slice(2))).status,404);
  assert.equal((await call('/api/'+filmStream.url.slice(2))).status,404);
  assert.equal((await call('/api/movies',friend.session)).status,401);
  assert.equal((await login()).status,403);
  assert.equal((await call('/api/movies',session)).status,200);
  user=owner;users=[guest];now+=15001;
  assert.equal((await call('/api/'+second.stream.slice(2))).status,403);
  assert.equal((await call('/api/'+second.stream.slice(2))).status,404);
  assert.equal((await call('/api/access',session)).status,401);
});
test('Lecteur intégré : références relatives, autoplay, déplacement et fin de titre',async()=>{
  class Audio extends EventTarget{
    constructor(){super();this.currentTime=0;this.duration=30;this.paused=true;this.readyState=4;this.seekable={length:1};this.volume=1;this.blocked=true;}
    async play(){if(this.blocked)throw Object.assign(new Error(),{name:'NotAllowedError'});this.paused=false;}
    pause(){this.paused=true;}load(){this.currentTime=0;}removeAttribute(){this.src='';}
  }
  const audio=new Audio(),events=[];let view;
  const player=createPersonalAudio({audio,assetPrefix:'/.proxy/api',onState:s=>view=s,onEvent:async(...a)=>events.push(a)});
  const key='a'.repeat(32);assert.equal(personalAudioUrl('https://private.example/audio','/.proxy/api'),null);
  player.apply({personal:true,stream:'./audio/'+key,playbackId:key,current:song('test'),status:'playing'});
  await new Promise(r=>setImmediate(r));assert.equal(view.status,'autopaused');assert.equal(audio.src,'/.proxy/api/audio/'+key);
  audio.blocked=false;player.resumeGesture();await new Promise(r=>setImmediate(r));assert.equal(view.status,'playing');
  player.seek(12);player.volume(.5);assert.equal(view.position,12);assert.equal(audio.volume,.5);
  audio.dispatchEvent(new Event('ended'));assert.deepEqual(events,[['ended',key]]);
  player.clear();assert.equal(audio.src,'');assert.equal(audio.paused,true);
});
