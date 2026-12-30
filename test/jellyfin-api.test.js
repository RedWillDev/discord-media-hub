import {activityFetcher,instanceId} from '../test-support/discord-activity.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readConfig} from '../src/config.js';
import {Jellyfin} from '../src/media.js';
import {rewriteManifest} from '../src/hls.js';
const base={ENABLE_MUSIC:'false',DISCORD_TOKEN:'fake',DISCORD_CLIENT_ID:'123456789012345678',DISCORD_GUILD_ID:'456789012345678901',DISCORD_CLIENT_SECRET:'fake',JELLYFIN_URL:'http://jellyfin:8096/jellyfin'};
const uid='12345678123412341234123456789abc';
const item={Id:'aaaabbbbccccddddeeeeffff00001111',Type:'Movie',Name:'Démo',Path:'/private/movies/demo.mkv',Overview:'https://jellyfin.local/private',MediaSources:[{Id:'media',DefaultAudioStreamIndex:1}]};
const key='secret-key';
test('la clé Jellyfin remplace le mot de passe, mais exige un compte explicite',()=>{
  const cfg=readConfig({...base,JELLYFIN_API_KEY:key,JELLYFIN_USER:'discord'}).jellyfin;
  assert.equal(cfg.apiKey,key);assert.equal(cfg.password,'');assert.equal(cfg.username,'discord');
  assert.equal(readConfig({...base,JELLYFIN_API_KEY:key,JELLYFIN_USER_ID:uid}).jellyfin.userId,uid);
  assert.throws(()=>readConfig({...base,JELLYFIN_API_KEY:key}),/JELLYFIN_USER/);
  assert.throws(()=>readConfig({...base,JELLYFIN_API_KEY:'secret-sentinel\nkey',JELLYFIN_USER:'discord'}),e=>e.message.includes('JELLYFIN_API_KEY')&&!e.message.includes('secret-sentinel'));
  assert.throws(()=>readConfig({...base,JELLYFIN_API_KEY:key,JELLYFIN_USER_ID:'abc'}),/JELLYFIN_USER_ID/);
  assert.equal(readConfig({...base,JELLYFIN_USER:'discord',JELLYFIN_PASSWORD:'pw'}).jellyfin.password,'pw');
});
test('API key : résolution du compte, recherche filtrée et flux sans secret dans les URL',async()=>{
  const calls=[];const config=readConfig({...base,JELLYFIN_USER:'discord',JELLYFIN_API_KEY:key}).jellyfin;
  const jelly=new Jellyfin(config,async(url,options)=>{
    calls.push({url,options});
    if(url.pathname.endsWith('/Users'))return Response.json([{Id:'a'.repeat(32),Name:'admin'},{Id:uid,Name:'Discord',Policy:{IsDisabled:false,EnableMediaPlayback:true}}]);
    if(url.pathname.endsWith('/Items'))return Response.json({Items:url.searchParams.has('Ids')&&url.searchParams.get('Ids')!==item.Id?[]:[item]});
    return Response.json(item);
  });
  const movies=await jelly.search('Demo');assert.equal(movies[0].title,'Démo');assert.ok(!JSON.stringify(movies).includes('jellyfin.local'));assert.ok(!JSON.stringify(movies).includes('/private/'));
  const playback=await jelly.playback(item.Id);assert.equal(playback.searchParams.get('UserId'),uid);assert.ok(!playback.href.includes(key));
  assert.equal(calls.filter(c=>c.url.pathname.endsWith('/Users')).length,1);
  assert.ok(calls.slice(1).every(c=>c.url.searchParams.get('UserId')===uid));
  assert.ok(calls.every(c=>c.options.headers['X-Emby-Token']===key&&c.options.redirect==='error'&&!c.url.href.includes(key)&&!c.options.body));
  assert.ok(!calls.some(c=>c.url.pathname.includes('Authenticate')));
  const count=calls.length;await assert.rejects(jelly.playback('f'.repeat(32)),e=>e.status===404);assert.equal(calls.length,count+1);
  await assert.rejects(jelly.request(new URL('https://external.test/Items')),/externe/);assert.equal(calls.length,count+1);
});
test('API key : identifiant explicite, compte désactivé refusé et pas de repli par mot de passe après un 401',async()=>{
  const calls=[];const cfg=readConfig({...base,JELLYFIN_API_KEY:key,JELLYFIN_USER_ID:uid}).jellyfin;
  const jelly=new Jellyfin(cfg,async(url)=>{calls.push(url.pathname);if(url.pathname.endsWith('/Users/'+uid))return Response.json({Id:uid,Policy:{EnableMediaPlayback:true}});return new Response(null,{status:401});});
  await assert.rejects(jelly.search(''),/401/);assert.deepEqual(calls,['/jellyfin/Users/'+uid,'/jellyfin/Items']);
  const disabled=new Jellyfin(cfg,async()=>Response.json({Id:uid,Policy:{IsDisabled:true}}));await assert.rejects(disabled.search(''),/ne peut pas lire/);
});
test('filtre les adresses, les commentaires et les credentials des manifests, sans exposer de lien upstream',()=>{
  const base=new URL('http://jellyfin.internal/jellyfin/Videos/'+item.Id+'/master.m3u8');const seen=[];
  const manifest='#EXTM3U\n# private https://jellyfin.internal\n#EXT-X-SESSION-DATA:DATA-ID="url",VALUE="https://jellyfin.internal"\n#EXTINF:5,https://jellyfin.internal/title\nsegment.ts?access_token=secret-key&api_key=secret-key&MediaSourceId=media\n#EXT-X-MAP:URI="init.mp4?X-Emby-Authorization=secret-key"';
  const rewritten=rewriteManifest(manifest,base,u=>{seen.push(u);return './opaque'+seen.length;});
  assert.match(rewritten,/#EXTINF:5,\n\.\/opaque1/);assert.match(rewritten,/URI="\.\/opaque2"/);assert.ok(!rewritten.includes('jellyfin.internal'));assert.ok(!rewritten.includes(key));assert.ok(seen.every(u=>!u.href.includes(key)));assert.equal(seen[0].searchParams.get('MediaSourceId'),'media');
  assert.throws(()=>rewriteManifest('#EXTM3U\n#EXT-X-KEY:URI=https://external.test/key',base,()=>''),/HLS/);
  assert.throws(()=>rewriteManifest('foo%2F..%2F..%2FUsers',base,()=>''),/HLS/);
});

test('intégration HTTP : seules les infos utiles et les références opaques quittent le backend',async t=>{
  const {createApp}=await import('../src/server.js');
  const config=readConfig({...base,JELLYFIN_API_KEY:key,JELLYFIN_USER_ID:uid});
  const channel='123456789012345678';let inVoice=true,unexpected=false;
  const bot={client:{isReady:()=>true},present:()=>inVoice,authorized:async()=>{if(!inVoice)throw Object.assign(new Error('Interdit'),{status:403});}};
  const upstream=[];
  const jellyfin=new Jellyfin(config.jellyfin,async(url,options)=>{
    upstream.push(url.pathname);assert.equal(options.headers['X-Emby-Token'],key);
    if(url.pathname.includes('/Users/'))return Response.json({Id:uid,Name:'Discord'});
    if(url.pathname.endsWith('/Items'))return Response.json({Items:[item]});
    if(url.pathname.includes('/Items/'))return Response.json(item);
    if(url.pathname.endsWith('.m3u8'))return new Response('#EXTM3U\n# private http://jellyfin:8096\n#EXTINF:4,title\nsegment.ts?api_key='+key+'\n',{headers:{'content-type':'application/vnd.apple.mpegurl'}});
    return unexpected?Response.json({upstream:'http://jellyfin:8096',token:key}):new Response('segment',{headers:{'content-type':'video/mp2t'}});
  });
  const fetcher=async url=>url.endsWith('oauth2/token')?Response.json({access_token:'oauth'}):Response.json({id:'listener'});
  const {app,close}=createApp({config,bot,jellyfin,fetcher:activityFetcher(config,channel,fetcher)});
  const server=app.listen(0,'127.0.0.1');t.after(()=>{close();server.close();});await new Promise(r=>server.once('listening',r));
  const root='http://127.0.0.1:'+server.address().port;
  const call=(path,body,session)=>fetch(root+path,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'content-type':'application/json'}),...(session?{authorization:'Bearer '+session}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  const safe=async response=>{const output=await response.text();for(const secret of [key,'http://jellyfin:8096','/private/movies','jellyfin.local'])assert.ok(!output.includes(secret),secret);return output;};
  const cfg=await call('/api/config');assert.equal(cfg.headers.get('x-robots-tag'),'noindex, nofollow, noarchive');await safe(cfg);
  assert.equal((await call('/api/movies')).status,401);
  const session=JSON.parse(await safe(await call('/api/token',{code:'code',channelId:channel,instanceId,guildId:config.guildId}))).session;
  await safe(await call('/api/movies',undefined,session));
  const room=JSON.parse(await safe(await call('/api/room/select',{id:item.Id},session)));
  const {url}=JSON.parse(await safe(await call('/api/room/stream',{mediaVersion:room.mediaVersion},session)));assert.match(url,/^\.\/media\/[A-Za-z0-9_-]{32}\.m3u8$/);
  const manifest=await safe(await call('/api/'+url.slice(2)));const segment=manifest.split('\n').find(line=>line.startsWith('./'));assert.ok(segment);
  assert.equal((await call('/api/media/'+segment.slice(2))).status,200);
  unexpected=true;const bad=await call('/api/media/'+segment.slice(2));assert.equal(bad.status,502);await safe(bad);
  inVoice=false;assert.equal((await call('/api/media/'+segment.slice(2))).status,403);
});
