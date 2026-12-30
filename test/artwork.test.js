import {activityFetcher,instanceId} from '../test-support/discord-activity.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {Artwork} from '../src/artwork.js';
import {Jellyfin} from '../src/media.js';
import {createApp} from '../src/server.js';
const jpeg=Buffer.from([255,216,255,224,1,2,3,255,217]);
test('tickets images opaques, durée de vie, limites et cache partagé après autorisation',async()=>{
  let now=0,calls=0;
  const jellyfin={base:path=>new URL('http://jellyfin.private/'+path),request:async url=>{calls++;assert.match(url.pathname,/\/Items\/film\/Images\/Primary/);assert.equal(url.searchParams.get('maxWidth'),'320');return new Response(jpeg,{headers:{'content-type':'image/jpeg'}});}};
  const art=new Artwork(jellyfin,{clock:()=>now,maxTickets:4,maxPerSession:2});
  const a=art.issue('s1','film','Primary','poster','tag'),b=art.issue('s2','film','Primary','poster','tag');
  assert.match(a,/^\.\/art\/[A-Za-z0-9_-]{32}$/);assert.notEqual(a,b);assert.equal(art.issue('s1','film','Primary','poster','tag'),a);
  const entry=art.get(a.slice(6));assert.equal(entry.session,'s1');
  const [first,second]=await Promise.all([art.load(entry),art.load(art.get(b.slice(6)))]);assert.equal(calls,1);assert.deepEqual(first.bytes,second.bytes);assert.equal(first.mime,'image/jpeg');
  art.issue('s1','other','Primary','poster','tag');art.issue('s1','third','Primary','poster','tag');assert.equal(art.get(a.slice(6)),null);
  art.revokeSession('s2');assert.equal(art.get(b.slice(6)),null);
  now=9*3600e3;art.sweep();assert.equal(art.tickets.size,0);assert.equal(art.cacheBytes,0);
});
test('refus des SVG, images de taille excessive et références arbitraires',async()=>{
  let mime='image/svg+xml',bytes=Buffer.from('<svg></svg>'),length=0;
  const art=new Artwork({base:path=>new URL('http://jellyfin.private/'+path),request:async()=>new Response(bytes,{headers:{'content-type':mime,...(length?{'content-length':String(length)}:{})}})});
  assert.equal(art.issue('s','film','Primary','poster',null),null);
  assert.equal(art.issue('s','film','External','poster','tag'),null);
  assert.equal(art.get('https://jellyfin.private'),null);
  const entry=art.get(art.issue('s','film','Primary','poster','tag').slice(6));
  await assert.rejects(art.load(entry),e=>e.status===404);
  mime='image/jpeg';bytes=jpeg;length=3*1024*1024;await assert.rejects(art.load(entry),e=>e.status===404);
});
test('intégration catalogue : seul un membre du vocal reçoit les affiches sans clé ni domaine Jellyfin',async t=>{
  let inVoice=true,imageCalls=0,identity='host';
  const movie={Id:'film',Type:'Movie',Name:'Démo',Path:'/private/movie.mkv',ImageTags:{Primary:'tag1'},BackdropImageTags:['tag2'],Overview:'Description',Genres:['Action']};
  const jellyfin=new Jellyfin({url:'http://jellyfin.private:8096',username:'discord',password:'secret'},async(url,options)=>{
    if(url.pathname.endsWith('/AuthenticateByName'))return Response.json({AccessToken:'SECRET',User:{Id:'uid'}});
    if(url.pathname.endsWith('/Items')){assert.equal(url.searchParams.get('UserId'),'uid');return Response.json({Items:[movie],TotalRecordCount:1});}
    if(url.pathname.includes('/Images/')){imageCalls++;assert.equal(options.headers['X-Emby-Token'],'SECRET');return new Response(jpeg,{headers:{'content-type':'image/jpeg','content-disposition':'attachment; filename="/private/movie.jpg"'}});}
    throw Error('unexpected path');
  });
  const config={clientId:'123',secret:'private',guildId:'guild1',roleId:'',cinema:true,music:false},channel='123456789012345678';
  const {app,close}=createApp({config,bot:{client:{isReady:()=>true},present:()=>inVoice,authorized:async()=>{}},jellyfin,fetcher:activityFetcher(config,channel,async url=>url.endsWith('oauth2/token')?Response.json({access_token:'oauth'}):Response.json({id:identity}))});
  const server=app.listen(0,'127.0.0.1');t.after(()=>{close();server.close();});await new Promise(r=>server.once('listening',r));const root='http://127.0.0.1:'+server.address().port;
  const call=(path,body,session)=>fetch(root+path,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'content-type':'application/json'}),...(session?{authorization:'Bearer '+session}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  assert.equal((await call('/api/library?type=movies')).status,401);
  const session=(await (await call('/api/token',{code:'code',channelId:channel,instanceId,guildId:config.guildId})).json()).session;
  const data=await (await call('/api/library?type=movies',undefined,session)).json();
  assert.doesNotMatch(JSON.stringify(data),/jellyfin.private|SECRET|\/private|tag1|tag2/);
  assert.match(data.items[0].poster,/^\.\/art\/[A-Za-z0-9_-]{32}$/);
  const path='/api/'+data.items[0].poster.slice(2);
  const image=await call(path);assert.equal(image.status,200);assert.equal(image.headers.get('content-type'),'image/jpeg');assert.equal(image.headers.get('content-disposition'),null);assert.equal(image.headers.get('cache-control'),'private, no-store');assert.deepEqual(Buffer.from(await image.arrayBuffer()),jpeg);
  assert.equal((await call(path)).status,200);assert.equal(imageCalls,1);
  inVoice=false;assert.equal((await call(path)).status,403);inVoice=true;
  await call('/api/logout',{},session);assert.equal((await call(path)).status,404);
});
