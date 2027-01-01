import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {AccessPolicy} from '../src/access-policy.js';
import {Bot} from '../src/bot.js';
import {createApp} from '../src/server.js';
const owner='111111111111111111',guest='222222222222222222',moderator='333333333333333333';
const primary='444444444444444444',second='555555555555555555',role='666666666666666666',deny='777777777777777777',channel='888888888888888888',channel2='999999999999999999';
const defaults={bot:true,cinema:true,music:true},inherit={bot:'inherit',cinema:'inherit',music:'inherit'};
const context=(guildId=primary,roleIds=[])=>({guildId,roleIds});
const update=(p,input)=>p.update(owner,{revision:p.data.revision,...input});
test('Serveurs fermés par défaut sauf le principal, rôles à chaud, priorité utilisateur et arrêt global',()=>{
  const p=new AccessPolicy(null,primary);
  assert.equal(p.allowed(guest,'cinema',context()),true);assert.equal(p.allowed(guest,'cinema',context(second)),false);
  update(p,{action:'guild',guildId:second,allowed:true});assert.equal(p.allowed(guest,'cinema',context(second)),true);
  update(p,{action:'defaults',enabled:true,defaults:{...defaults,cinema:false}});
  update(p,{action:'role',guildId:second,roleId:role,rules:{...inherit,cinema:'allow'}});
  assert.equal(p.allowed(guest,'cinema',context(second,[role])),true);
  assert.equal(p.allowed(guest,'cinema',context(primary,[role])),false);
  update(p,{action:'role',guildId:second,roleId:deny,rules:{...inherit,cinema:'deny'}});
  assert.equal(p.allowed(guest,'cinema',context(second,[role,deny])),false);
  update(p,{action:'user',userId:guest,rules:{...inherit,cinema:'allow'}});
  assert.equal(p.allowed(guest,'cinema',context(second,[deny])),true);
  update(p,{action:'user',userId:guest,rules:{...inherit,bot:'deny',cinema:'allow'}});
  assert.equal(p.allowed(guest,'cinema',context(second,[role])),false);assert.equal(p.allowed(guest,'music',context(second)),false);
  update(p,{action:'user',userId:guest,rules:inherit});
  update(p,{action:'defaults',enabled:false,defaults});
  assert.equal(p.allowed(owner,'cinema',context()),false);assert.equal(p.allowed(guest,'music',context(second)),false);
});
test('Persistance atomique, validation stricte et conflit de révision',t=>{
  const dir=mkdtempSync(join(process.cwd(),'test-access-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'policy.json'),p=new AccessPolicy(path,primary);
  update(p,{action:'user',userId:guest,rules:{...inherit,cinema:'deny'}});
  const restored=new AccessPolicy(path,primary);assert.deepEqual(restored.snapshot(),p.snapshot());
  assert.throws(()=>p.update(owner,{revision:0,action:'defaults',enabled:true,defaults}),e=>e.status===409);
  assert.throws(()=>update(p,{action:'user',userId:'__proto__',rules:inherit}),e=>e.status===400);
  assert.throws(()=>update(p,{action:'role',guildId:second,roleId:role,rules:{...inherit,bot:true}}),e=>e.status===400);
  writeFileSync(path,'corrompu');assert.throws(()=>new AccessPolicy(path,primary));
});
test('Administration : propriétaire unique ou ID explicite, jamais un deuxième gestionnaire',()=>{
  const b=Object.create(Bot.prototype);b.config={guildId:primary};b.client={guilds:{cache:new Map([[primary,{ownerId:owner}]])}};
  assert.equal(b.isAdmin(owner),true);assert.equal(b.isAdmin(moderator),false);
  b.config.adminUserId=guest;assert.equal(b.isAdmin(owner),false);assert.equal(b.isAdmin(guest),true);
});
for(const explicit of [false,true])test('HTTP : accès par module et serveur, révocation de liens existants, '+(explicit?'exemption du seul ID configuré':'admin non exempt par défaut'),async t=>{
  const p=new AccessPolicy(null,primary,explicit?owner:null),config={clientId:'123',secret:'private',token:'private',guildId:primary,adminUserId:explicit?owner:'',roleId:'',cinema:true,music:true};
  let user=owner,requestGuild=primary,requestChannel=channel;const calls=[];let roles=[role];
  const bot={access:p,client:{isReady:()=>true},present:()=>true,authorized:async()=>{},isAdmin:id=>id===owner,accessContext:async(u,c)=>({guildId:c===channel2?second:primary,roleIds:u===guest?roles:[]}),cachedAccessContext:()=>context(),adminGuilds:()=>[{id:primary,primary:true,roles:[{id:role,name:'A'}],channels:[{id:channel,kind:'voice'}]},{id:second,primary:false,roles:[{id:role,name:'A'}],channels:[{id:channel2,kind:'voice'}]}],adminMembers:()=>[],registerGuild:async g=>calls.push(g),applyAccessPolicy:()=>calls.push('policy'),snapshot:()=>({current:null,queue:[],queueCount:0,status:'idle'}),enqueue:async()=>{},control:async()=>{}};
  const jellyfin={search:async()=>[{title:'Film privé'}],getItem:async id=>({Id:id,Name:'Film'}),item:i=>({id:i.Id,title:i.Name,duration:90}),playback:async()=>new URL('http://jellyfin.private/Videos/film/main.m3u8')};
  const fetcher=async url=>{
    if(url.endsWith('/oauth2/token'))return Response.json({access_token:'oauth'});
    if(url.endsWith('/users/@me'))return Response.json({id:user});
    if(url.includes('/activity-instances/'))return Response.json({application_id:config.clientId,instance_id:url.split('/').at(-1),location:{kind:'gc',guild_id:requestGuild,channel_id:requestChannel},users:[user]});
    assert.fail('Unexpected request');
  };
  const {app,close}=createApp({config,bot,jellyfin,fetcher,access:p});
  const server=app.listen(0,'127.0.0.1');t.after(()=>{close();server.close();});await new Promise(r=>server.once('listening',r));const root='http://127.0.0.1:'+server.address().port;
  const call=(path,session,body)=>fetch(root+path,{method:body===undefined?'GET':'POST',headers:{...(session?{authorization:'Bearer '+session}:{}),...(body===undefined?{}:{'content-type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});
  const login=async(id,guild=primary,c=channel)=>{user=id;requestGuild=guild;requestChannel=c;return call('/api/token',null,{code:'code',channelId:c,guildId:guild,instanceId:'i-'+c});};
  const admin=(await (await login(owner)).json()).session;
  const listener=(await (await login(guest)).json()).session;
  assert.equal((await call('/api/admin',listener)).status,403);
  assert.equal((await call('/api/admin/policy',listener,{revision:0,action:'defaults',enabled:false,defaults})).status,403);
  assert.equal((await call('/api/admin',admin)).status,200);
  const mutate=(input)=>call('/api/admin/policy',admin,{revision:p.data.revision,...input});
  let secondaryAdmin;
  if(explicit){
    const connected=await login(owner,second,channel2);assert.equal(connected.status,200);
    const data=await connected.json();secondaryAdmin=data.session;
    assert.deepEqual(data.access,{admin:true,cinema:true,music:true,bot:true});
    assert.equal((await call('/api/admin',secondaryAdmin)).status,200);
    assert.equal((await call('/api/movies',secondaryAdmin)).status,200);
    assert.equal((await call('/api/music/state',secondaryAdmin)).status,200);
    assert.equal((await mutate({action:'user',userId:owner,rules:{bot:'deny',cinema:'deny',music:'deny'}})).status,200);
    assert.equal((await call('/api/movies',secondaryAdmin)).status,200);
    // Forge the administrator ID in the payload: only Discord's OAuth identity counts.
    user=guest;requestGuild=second;requestChannel=channel2;
    assert.equal((await call('/api/token',null,{code:'code',userId:owner,guildId:second,channelId:channel2,instanceId:'i-'+channel2})).status,403);
  }
  const chosen=await (await call('/api/room/select',admin,{id:'film'})).json();
  const stream=await (await call('/api/room/stream',listener,{mediaVersion:chosen.mediaVersion})).json();assert.ok(stream.url);
  assert.equal((await mutate({action:'channel',guildId:primary,channelId:channel2,kind:'voice',allowed:true})).status,400);
  assert.equal((await mutate({action:'channel',guildId:primary,channelId:channel,kind:'text',allowed:true})).status,400);
  assert.equal((await call('/api/admin/policy',listener,{revision:p.data.revision,action:'channel',guildId:primary,channelId:channel,kind:'voice',allowed:false})).status,403);
  assert.equal((await mutate({action:'channel',guildId:primary,channelId:channel,kind:'voice',allowed:false})).status,200);
  assert.equal((await call('/api/movies',listener)).status,403);
  assert.equal((await call('/api/music/state',listener)).status,403);
  assert.equal((await call('/api/'+stream.url.slice(2))).status,404);
  assert.equal((await call('/api/movies',admin)).status,explicit?200:403);
  assert.equal((await mutate({action:'channel',guildId:primary,channelId:channel,kind:'voice',allowed:true})).status,200);
  assert.equal((await call('/api/movies',listener)).status,200);
  assert.equal((await mutate({action:'channelDefaults',guildId:primary,voice:false,text:true})).status,200);
  assert.equal((await call('/api/music/state',listener)).status,200);
  assert.equal((await mutate({action:'channel',guildId:primary,channelId:channel,kind:'voice',allowed:null})).status,200);
  assert.equal((await call('/api/music/state',listener)).status,403);
  assert.equal((await mutate({action:'channelDefaults',guildId:primary,voice:true,text:true})).status,200);
  assert.equal((await mutate({action:'user',userId:guest,rules:{...inherit,cinema:'deny'}})).status,200);
  assert.equal((await call('/api/room',listener)).status,403);
  assert.equal((await call('/API/MOVIES',listener)).status,403);
  assert.equal((await call('/api/room/stream',listener,{mediaVersion:chosen.mediaVersion})).status,403);
  assert.equal((await call('/api/'+stream.url.slice(2))).status,404);
  assert.equal((await call('/api/music/state',listener)).status,200);
  assert.deepEqual(await (await call('/api/access',listener)).json(),{admin:false,cinema:false,music:true,bot:true});
  assert.equal((await login(guest,second,channel2)).status,403);
  assert.equal((await mutate({action:'guild',guildId:second,allowed:true})).status,200);assert.ok(calls.includes(second));
  assert.equal((await mutate({action:'user',userId:guest,rules:inherit})).status,200);
  const other=(await (await login(guest,second,channel2)).json()).session;
  assert.equal((await call('/api/movies',other)).status,200);
  assert.equal((await mutate({action:'role',guildId:second,roleId:role,rules:{...inherit,cinema:'deny'}})).status,200);
  assert.equal((await call('/api/movies',other)).status,403);
  assert.equal((await call('/api/movies',listener)).status,200);
  assert.equal((await mutate({action:'guild',guildId:second,allowed:false})).status,200);
  assert.equal((await call('/api/music/state',other)).status,403);
  assert.equal((await mutate({action:'defaults',enabled:false,defaults})).status,200);
  assert.equal((await call('/api/music/state',listener)).status,403);
  assert.equal((await call('/api/movies',admin)).status,explicit?200:403);
  if(explicit){
    assert.equal((await call('/api/movies',secondaryAdmin)).status,200);
    assert.equal((await call('/api/music/state',secondaryAdmin)).status,200);
    assert.deepEqual(await (await call('/api/access',secondaryAdmin)).json(),{admin:true,cinema:true,music:true,bot:true});
    assert.equal((await login(owner,second,channel2)).status,200);
    assert.equal((await login(guest,second,channel2)).status,403);
  }
  assert.equal((await call('/api/admin',admin)).status,200);
  assert.equal((await mutate({action:'defaults',enabled:true,defaults})).status,200);
  assert.equal((await call('/api/music/state',listener)).status,200);
});

test('Exemption personnelle : ignore serveur, rôles, interdiction individuelle et suspension, jamais pour un autre ID',()=>{
  const p=new AccessPolicy(null,primary,owner);
  update(p,{action:'guild',guildId:second,allowed:false});
  update(p,{action:'user',userId:owner,rules:{bot:'deny',cinema:'deny',music:'deny'}});
  update(p,{action:'role',guildId:second,roleId:role,rules:{bot:'deny',cinema:'deny',music:'deny'}});
  update(p,{action:'defaults',enabled:false,defaults:{bot:false,cinema:false,music:false}});
  for(const scope of ['bot','cinema','music']){
    assert.equal(p.allowed(owner,scope,context(second,[role])),true);
    assert.equal(p.allowed(guest,scope,context(second,[role])),false);
    assert.equal(p.allowed(moderator,scope,context()),false);
  }
  assert.equal(p.allowed(owner,'unknown',context()),false);
  assert.equal(p.guildAllowed(second),false);
  assert.equal(new AccessPolicy(null,primary).isExempt(owner),false);
});

test('Activity personnelle : lecture et administration sans bot installé, seul ID explicite et présence Discord revalidée',async t=>{
  let now=1000,user=owner,participants=[owner],instanceCalls=0,localChecks=0,installed=false;
  const config={clientId:'123',secret:'private',token:'private',guildId:primary,adminUserId:owner,roleId:role,cinema:true,music:true};
  const access=new AccessPolicy(null,primary,owner);
  update(access,{action:'guild',guildId:second,allowed:true});
  update(access,{action:'defaults',enabled:false,defaults});
  const bot={
    access,client:{isReady:()=>true},inGuild:g=>g===primary||installed&&g===second,
    present:()=>{localChecks++;return installed;},
    authorized:async()=>{localChecks++;if(!installed)assert.fail('Pas de vocal du bot hors serveur installé');},
    accessContext:async()=>({guildId:second,roleIds:[]}),
    isAdmin:u=>u===owner,adminGuilds:()=>[],adminMembers:()=>[]
  };
  const jellyfin={search:async()=>[{title:'Film autorisé'}],getItem:async id=>({Id:id,Name:'Film'}),item:i=>({id:i.Id,title:i.Name,duration:90}),playback:async()=>new URL('http://jellyfin.private/Videos/film/main.m3u8')};
  const fetcher=async url=>{
    if(url.endsWith('/oauth2/token'))return Response.json({access_token:'oauth'});
    if(url.endsWith('/users/@me'))return Response.json({id:user});
    if(url.includes('/activity-instances/')){
      instanceCalls++;
      return Response.json({application_id:config.clientId,instance_id:'i-verified',location:{kind:'gc',guild_id:second,channel_id:channel2},users:participants});
    }
    assert.fail('Unexpected Discord request');
  };
  const {app,close}=createApp({config,bot,jellyfin,fetcher,access,clock:()=>now});
  const server=app.listen(0,'127.0.0.1');t.after(()=>{close();server.close();});await new Promise(r=>server.once('listening',r));
  const root='http://127.0.0.1:'+server.address().port;
  const call=(path,session,body)=>fetch(root+path,{method:body===undefined?'GET':'POST',headers:{...(session?{authorization:'Bearer '+session}:{}),...(body===undefined?{}:{'content-type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});
  const login=(overrides={})=>call('/api/token',null,{code:'code',channelId:channel2,guildId:second,instanceId:'i-verified',...overrides});
  const response=await login();assert.equal(response.status,200);
  const {session,access:capabilities}=await response.json();
  assert.deepEqual(capabilities,{admin:true,cinema:true,music:true,bot:false,external:true,personalMusic:true,privateChannel:false});
  assert.equal((await call('/api/admin',session)).status,200);
  assert.equal((await call('/api/movies',session)).status,200);
  assert.equal((await call('/api/music/state',session)).status,200);
  const selected=await (await call('/api/room/select',session,{id:'film'})).json();assert.ok(selected.canControl);
  const stream=await (await call('/api/room/stream',session,{mediaVersion:selected.mediaVersion})).json();assert.ok(stream.url);
  assert.equal(localChecks,0);assert.equal(instanceCalls,1);
  // No client-provided identity, channel or instance may bypass Discord.
  user=guest;participants=[guest,owner];
  assert.equal((await login({userId:owner})).status,403);
  user=owner;
  assert.equal((await login({instanceId:'i-forged'})).status,403);
  assert.equal((await login({channelId:channel})).status,403);
  const before=instanceCalls;now+=15001;
  const repeated=await Promise.all([call('/api/access',session),call('/api/movies',session),call('/api/room',session)]);
  assert.ok(repeated.every(r=>r.status===200));assert.equal(instanceCalls,before+1);
  participants=[guest];now+=15001;
  assert.equal((await call('/api/movies',session)).status,403);
  assert.equal((await call('/api/access',session)).status,401);
  assert.equal((await call('/api/'+stream.url.slice(2))).status,404);
  assert.equal(localChecks,0);
  // After installation, a new session uses the normal voice path and music returns.
  participants=[owner];installed=true;
  const normal=await login();assert.equal(normal.status,200);
  assert.deepEqual((await normal.json()).access,{admin:true,cinema:true,music:true,bot:true});
  assert.ok(localChecks>0);
});
