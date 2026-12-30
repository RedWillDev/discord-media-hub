import test from 'node:test';
import assert from 'node:assert/strict';
import {ActivityLaunches,verifyActivityInstance} from '../src/activity-launches.js';
import {Rooms} from '../src/rooms.js';
import {createApp} from '../src/server.js';
import {videoDimensions} from '../web/video-metrics.js';
import {readFileSync} from 'node:fs';

const channel='123456789012345678',config={clientId:'123',guildId:'guild1',token:'BOT_PRIVATE',secret:'private',roleId:'',cinema:true,music:false};
const id='i-instance-gc-guild1-'+channel;
const other='i-other-gc-guild1-'+channel;
const instance=(identifier,users=['host','guest'])=>({application_id:config.clientId,instance_id:identifier,launch_id:'1',location:{kind:'gc',guild_id:config.guildId,channel_id:channel},users});

test('la réponse de lancement Discord désigne le premier lanceur, liée à une instance précise',async()=>{
  let now=100;const tracker=new ActivityLaunches(()=>now);
  const a=tracker.begin(channel,'host');const b=tracker.begin(channel,'guest');
  const pending=tracker.wait(channel);b(id);a(id);await pending;
  assert.equal(tracker.get(id,channel).user,'host');
  now++;tracker.begin(channel,'other')(id);
  assert.equal(tracker.get(id,channel).user,'host');
  assert.equal(tracker.get(id,'another-channel'),null);
  assert.equal(tracker.get(other,channel),null);
  now+=120001;assert.equal(tracker.get(id,channel),null);
});
test('réservation du lanceur pendant sa connexion, transfert quand il ferme son Activity',()=>{
  let now=0;const rs=new Rooms(()=>now),active=new Set(['guest']);
  const claim=(user,preferred)=>rs.claim(id,user,u=>active.has(u),preferred);
  claim('guest',{user:'host',grace:30000});assert.equal(rs.snapshot(id,'guest').canControl,false);
  assert.equal(rs.snapshot(id,'guest').waitingForHost,true);
  now=10000;claim('guest');assert.equal(rs.snapshot(id,'guest').host,'host');
  active.add('host');claim('host');assert.equal(rs.snapshot(id,'host').canControl,true);
  assert.equal(rs.snapshot(id,'host').waitingForHost,false);
  active.delete('host');claim('guest');assert.equal(rs.snapshot(id,'guest').canControl,true);
  rs.claim(other,'third',()=>true);assert.equal(rs.snapshot(other,'third').item,null);
  assert.equal(rs.snapshot(other,'third').canControl,true);
  const r2=new Rooms(()=>now);r2.claim(id,'guest',()=>false,{user:'host',grace:30000});now+=30001;r2.claim(id,'guest',()=>false);assert.equal(r2.snapshot(id,'guest').host,'guest');
});
test('Discord vérifie l’application, le canal et le membre connecté sans exposer le jeton',async()=>{
  const base={config,instanceId:id,user:'guest',channel};
  let url,headers;
  await verifyActivityInstance({...base,fetcher:async(u,o)=>{url=u;headers=o.headers;return Response.json(instance(id));}});
  assert.equal(headers.Authorization,'Bot BOT_PRIVATE');assert.ok(url.endsWith('/'+id));
  for(const payload of [{...instance(id),users:['host']},{...instance(id),instance_id:other},{...instance(id),application_id:'wrong'},{...instance(id),location:{kind:'gc',channel_id:'wrong',guild_id:config.guildId}}]){
    await assert.rejects(verifyActivityInstance({...base,fetcher:async()=>Response.json(payload)}),e=>e.status===403);
  }
  let calls=0;await verifyActivityInstance({...base,fetcher:async()=>Response.json(instance(id,++calls===1?['host']:['host','guest']))});assert.equal(calls,2);
  await assert.rejects(verifyActivityInstance({...base,instanceId:'../../forged',fetcher:async()=>assert.fail('never fetch')}),e=>e.status===400);
});
test('HTTP : /cinema garde le contrôle même si un invité arrive avant, puis cède le contrôle à la fermeture ; nouvelle instance = séance distincte',async t=>{
  let now=0,identity='guest';
  const launch=new ActivityLaunches(()=>now);launch.begin(channel,'host')(id);
  const bot={activityLaunches:launch,client:{isReady:()=>true},present:()=>true,authorized:async()=>{}};
  const jellyfin={item:v=>({id:v.Id,title:v.Name,duration:90}),getItem:async identifier=>({Id:identifier,Name:'Film test'})};
  const fetcher=async url=>{
    if(url.endsWith('oauth2/token'))return Response.json({access_token:'oauth'});
    if(url.endsWith('/users/@me'))return Response.json({id:identity});
    if(url.includes('/activity-instances/'))return Response.json(instance(url.split('/').at(-1)));
    assert.fail('unexpected Discord request');
  };
  const {app,close}=createApp({config,bot,jellyfin,fetcher,clock:()=>now});
  const server=app.listen(0,'127.0.0.1');t.after(()=>{close();server.close();});await new Promise(r=>server.once('listening',r));
  const root='http://127.0.0.1:'+server.address().port;
  const call=(path,body,session)=>fetch(root+path,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'content-type':'application/json'}),...(session?{authorization:'Bearer '+session}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  const login=async(instanceId=id)=>{const r=await call('/api/token',{code:'code',channelId:channel,guildId:config.guildId,instanceId});assert.equal(r.status,200);return (await r.json()).session;};
  const guest=await login();
  let room=await (await call('/api/room',undefined,guest)).json();assert.equal(room.host,'host');assert.equal(room.canControl,false);assert.equal(room.waitingForHost,true);
  assert.equal((await call('/api/room/select',{id:'film'},guest)).status,403);
  identity='host';const host=await login();room=await (await call('/api/room',undefined,host)).json();assert.equal(room.canControl,true);
  assert.equal((await call('/api/room/select',{id:'film'},host)).status,200);
  // A repeated /cinema by a guest cannot steal the running session.
  launch.begin(channel,'guest')(id);
  assert.equal((await (await call('/api/room',undefined,guest)).json()).canControl,false);
  await call('/api/logout',{},host);room=await (await call('/api/room',undefined,guest)).json();assert.equal(room.canControl,true);assert.equal(room.item.id,'film');
  identity='host';const newSession=await login(other);room=await (await call('/api/room',undefined,newSession)).json();assert.equal(room.canControl,true);assert.equal(room.item,null);
  assert.equal((await (await call('/api/room',undefined,guest)).json()).item.id,'film');
  // Expiry fallback if Discord closes the iframe without a logout request.
  identity='guest';const otherGuest=await login(other);now+=46000;
  assert.equal((await (await call('/api/room',undefined,otherGuest)).json()).canControl,true);
  assert.equal((await call('/api/room/select',{id:'film'},newSession)).status,403);
});
test('la résolution native et le format sont affichés, y compris les films scope 1920 × 800',()=>{
  assert.deepEqual(videoDimensions(1920,800),{label:'1920 × 800',aspect:'1920 / 800',ratio:'2.40:1'});
  assert.equal(videoDimensions(3840,1600).label,'3840 × 1600');
  assert.equal(videoDimensions(0,800),null);
  const css=readFileSync(new URL('../web/style.css',import.meta.url),'utf8'),redflix=readFileSync(new URL('../web/redflix.css',import.meta.url),'utf8');
  assert.match(css,/\.screen\{[^}]*width:100%;[^}]*aspect-ratio:var\(--video-aspect,16\/9\)/);
  assert.match(redflix,/\.cinema-player:not\(\.cinema-immersive\) \.screen\{width:100%;max-width:100%;max-height:none/);
  assert.match(css,/\.screen video\{[^}]*object-fit:contain;object-position:center/);
});
