import {activityFetcher,instanceId} from '../test-support/discord-activity.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {Rooms,positionAt} from '../src/rooms.js';
import {Tickets,rewriteManifest} from '../src/hls.js';
import {Navidrome,Jellyfin} from '../src/media.js';
import {readConfig} from '../src/config.js';
import {startupDiagnostic} from '../src/startup.js';
import {createApp} from '../src/server.js';

test('mode musique seul : aucun secret OAuth2 ni serveur Jellyfin',()=>{
  const cfg=readConfig({ENABLE_CINEMA:'false',DISCORD_TOKEN:'fake',DISCORD_CLIENT_ID:'123456789012345678',DISCORD_GUILD_ID:'456789012345678901',NAVIDROME_URL:'http://navidrome:4533',NAVIDROME_USER:'discord',NAVIDROME_PASSWORD:'test'});
  assert.equal(cfg.cinema,false);assert.equal(cfg.secret,'');assert.equal(cfg.jellyfin,null);
});
test('synchronisation, pause et contrôle de l’hôte',()=>{
  let now=1000;const rs=new Rooms(()=>now);
  rs.claim('a','host',()=>false);rs.select('a','host',{id:'x',duration:60});
  assert.throws(()=>rs.control('a','other','play'),/organisateur/);
  rs.control('a','host','play');now+=5000;assert.equal(rs.snapshot('a','other').position,5);
  rs.control('a','host','pause');now+=3000;assert.equal(rs.snapshot('a','host').position,5);
  rs.control('a','host','seek',100);assert.equal(rs.snapshot('a','host').position,60);
  assert.throws(()=>rs.control('a','host','seek',NaN));
  rs.claim('a','guest',()=>false);assert.equal(rs.snapshot('a','guest').canControl,true);
  assert.equal(positionAt({item:{duration:6},position:3,playing:true,updatedAt:0},5000),6);
});
test('le manifest HLS est réécrit sans mot de passe ni accès externe',()=>{
  const base=new URL('http://jellyfin:8096/Videos/abc/master.m3u8?api_key=SECRET');
  const seen=[];
  const result=rewriteManifest('#EXTM3U\n#EXT-X-MAP:URI="init.mp4?api_key=SECRET"\nmain.m3u8?Token=SECRET\nsegment.ts\n',base,u=>{seen.push(u);return './opaque'+seen.length;});
  assert.match(result,/URI="\.\/opaque1"/);assert.match(result,/\.\/opaque3/);
  assert.ok(!result.includes('SECRET'));assert.ok(seen.every(u=>!u.href.includes('SECRET')));
  assert.throws(()=>rewriteManifest('https://outside.test/secret',base,()=>''),/externe/);
  assert.throws(()=>rewriteManifest('/Users/AuthenticateByName',base,()=>''),/inattendu/);
});
test('tickets réutilisables, révocables et expirables',()=>{
  let time=0;const ts=new Tickets({clock:()=>time,ttl:10});
  const url=new URL('http://jellyfin/Videos/x/main.m3u8');
  const id=ts.issue('a','v1',url);
  assert.equal(ts.issue('a','v1',url),id);assert.notEqual(ts.issue('b','v1',url),id);
  time=11;assert.equal(ts.get(id),null);
  const next=ts.issue('a','v2',url);ts.revokeSession('a');assert.equal(ts.get(next),null);
});
test('Navidrome utilise la clé API ou token salé, pas le mot de passe en URL',async()=>{
  let requested;
  const nav=new Navidrome({url:'http://navidrome:4533',username:'discord',password:'SECRET'},async url=>{
    requested=url;
    return Response.json({'subsonic-response':{status:'ok',searchResult3:{song:[{id:'xyz-123',title:'Test',artist:'Fixture'}]}}});
  });
  assert.equal((await nav.search('test'))[0].title,'Test');
  assert.equal(requested.pathname,'/rest/search3');assert.equal(requested.searchParams.get('query'),'test');
  assert.ok(requested.searchParams.has('t'));assert.ok(!requested.href.includes('SECRET'));
  const apiNav=new Navidrome({url:'http://navidrome:4533',apiKey:'key'});
  assert.equal(apiNav.endpoint('ping').searchParams.get('apiKey'),'key');
  assert.ok(!apiNav.endpoint('ping').searchParams.has('u'));
});
test('Jellyfin s’authentifie en privé et construit un flux HLS',async()=>{
  const calls=[];
  const jelly=new Jellyfin({url:'http://jellyfin:8096',username:'discord',password:'SECRET',maxBitrate:4000000},async(url,options)=>{
    calls.push([String(url),options]);
    if(url.pathname.includes('Authenticate'))return Response.json({AccessToken:'TOKEN',User:{Id:'userId'}});
    return Response.json({Id:'abc',Name:'Démo',Type:'Movie',MediaSources:[{Id:'abc',DefaultAudioStreamIndex:1}]});
  });
  const result=await jelly.playback('abc');
  assert.equal(result.pathname,'/Videos/abc/master.m3u8');
  assert.ok(!String(result).includes('TOKEN'));
  assert.equal(result.searchParams.get('VideoCodec'),'copy');
  assert.equal(calls[1][1].headers['X-Emby-Token'],'TOKEN');
});
test('HTTP intégration : accès non authentifié interdit, OAuth vérifié, HLS privé',async t=>{
  const config={clientId:'123',secret:'private',guildId:'guild1',roleId:'',cinema:true,music:false};
  const channel='123456789012345678';
  let present=true;
  const bot={client:{isReady:()=>true},present:(u,c)=>present&&u==='user1'&&c===channel,authorized:async(u,c)=>{if(!present||u!=='user1'||c!==channel)throw Object.assign(new Error('Interdit'),{status:403});}};
  const jellyfin={item:v=>({id:v.Id,title:v.Name,duration:90}),getItem:async id=>({Id:id,Name:'Film test'}),search:async()=>[],playback:async()=>new URL('http://jellyfin/Videos/abc/master.m3u8'),request:async url=>new Response(url.pathname.endsWith('.m3u8')?'#EXTM3U\nsegment.ts?api_key=SECRET\n':'sample segment',{headers:{'content-type':url.pathname.endsWith('.m3u8')?'application/vnd.apple.mpegurl':'video/mp2t'}})};
  const fetcher=async url=>url.endsWith('oauth2/token')?Response.json({access_token:'oauth'}):Response.json({id:'user1'});
  const {app,close}=createApp({config,bot,jellyfin,fetcher:activityFetcher(config,channel,fetcher)});
  const server=app.listen(0,'127.0.0.1');
  t.after(()=>{close();server.close();});
  await new Promise(resolve=>server.once('listening',resolve));
  const root='http://127.0.0.1:'+server.address().port;
  const call=(path,body,session)=>fetch(root+path,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'content-type':'application/json'}),...(session?{authorization:'Bearer '+session}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  assert.equal((await call('/api/room')).status,401);
  assert.equal((await call('/api/token',{code:'code',channelId:channel,instanceId,guildId:'other'})).status,403);
  const login=await call('/api/token',{code:'code',channelId:channel,instanceId,guildId:'guild1'});
  const session=(await login.json()).session;assert.ok(session);
  const selected=await call('/api/room/select',{id:'abc'},session);
  const room=await selected.json();assert.equal(room.item.title,'Film test');
  const stream=await (await call('/api/room/stream',{mediaVersion:room.mediaVersion},session)).json();
  const link='/api/'+stream.url.slice(2);
  const manifest=await (await call(link)).text();assert.ok(!manifest.includes('SECRET'));
  const segment=manifest.split('\n')[1];assert.match(segment,/^\.\/[A-Za-z0-9_-]+$/);
  assert.equal((await call('/api/media/'+segment.slice(2))).status,200);
  present=false;assert.equal((await call(link)).status,403);
});

test('les erreurs de configuration identifient le paramètre sans exposer de secret',()=>{
  const base={ENABLE_CINEMA:'false',DISCORD_TOKEN:'SECRET',DISCORD_CLIENT_ID:'123456789012345678',DISCORD_GUILD_ID:'456789012345678901',NAVIDROME_URL:'http://navidrome:4533',NAVIDROME_USER:'discord',NAVIDROME_PASSWORD:'secret-password'};
  assert.throws(()=>readConfig({...base,DISCORD_GUILD_ID:'incorrect'}),/DISCORD_GUILD_ID/);
  assert.throws(()=>readConfig({...base,NAVIDROME_URL:'https://user:secret-password@example.com'}),e=>e.message.includes('NAVIDROME_URL')&&!e.message.includes('secret-password'));
  assert.throws(()=>readConfig({...base,NAVIDROME_PASSWORD:''}),/NAVIDROME_API_KEY/);
  assert.match(startupDiagnostic('connexion Discord',{code:'TokenInvalid',message:'SECRET'}),/DISCORD_TOKEN/);
  assert.ok(!startupDiagnostic('connexion Discord',{message:'SECRET',code:'unexpected_secret'}).includes('SECRET'));
  assert.match(startupDiagnostic('serveur Discord',{code:10004}),/DISCORD_GUILD_ID/);
});
test('noms personnalisés, valeurs par défaut et limite de longueur',()=>{
  const base={ENABLE_CINEMA:'false',DISCORD_TOKEN:'fake',DISCORD_CLIENT_ID:'123456789012345678',DISCORD_GUILD_ID:'456789012345678901',NAVIDROME_URL:'http://navidrome:4533',NAVIDROME_USER:'discord',NAVIDROME_PASSWORD:'test'};
  assert.deepEqual(readConfig(base).names,{music:'Navidrome',cinema:'Jellyfin'});
  assert.deepEqual(readConfig({...base,NAVIDROME_NAME:' Redify ',JELLYFIN_NAME:'RedFlix'}).names,{music:'Redify',cinema:'RedFlix'});
  assert.equal(readConfig({...base,NAVIDROME_NAME:'x'.repeat(60)}).names.music.length,40);
});

test('thème Discord facultatif avec couleurs personnalisées',()=>{
  const base={ENABLE_CINEMA:'false',DISCORD_TOKEN:'fake',DISCORD_CLIENT_ID:'123456789012345678',DISCORD_GUILD_ID:'456789012345678901',NAVIDROME_URL:'http://navidrome:4533',NAVIDROME_API_KEY:'fake'};
  assert.deepEqual(readConfig(base).dashboard,{title:'Media Hub',musicColor:0xC23868,cinemaColor:0xE5484D});
  assert.deepEqual(readConfig({...base,DASHBOARD_NAME:'Red Hub',NAVIDROME_COLOR:'#123456',JELLYFIN_COLOR:'654321'}).dashboard,{title:'Red Hub',musicColor:0x123456,cinemaColor:0x654321});
  assert.throws(()=>readConfig({...base,NAVIDROME_COLOR:'oops'}),/NAVIDROME_COLOR/);
});
