import {activityFetcher,instanceId} from '../test-support/discord-activity.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {MusicLibrary,musicOffset} from '../src/music-library.js';
import {Navidrome} from '../src/media.js';
import {Artwork} from '../src/artwork.js';
import {createApp} from '../src/server.js';
import {createMusicExplorer,musicArtPath} from '../web/music-library.js';

const song={id:'s1',title:'Morceau',artist:'Artiste',album:'Album',albumId:'a1',artistId:'ar1',duration:185,track:3,discNumber:2,coverArt:'al-a1',path:'/private/audio.flac',url:'https://nav.private/secret'};
const song2={...song,id:'s2',title:'Deuxième'};
const album={id:'a1',name:'Album',artist:'Artiste',coverArt:'al-a1',songCount:2,year:2024,duration:350,song:[song,song2]};
const artist={id:'ar1',name:'Artiste',albumCount:1,coverArt:'ar-ar1',album:[album]};
const playlist={id:'p1',name:'Playlist',songCount:2,comment:'Sélection https://nav.private/secret',entry:[song,song2]};
const jpeg=Buffer.from([255,216,255,224,1,2,3,255,217]);
function fixture(){
  const calls=[];
  const nav=new Navidrome({url:'https://nav.private',apiKey:'SECRET'},async url=>{
    calls.push(url);assert.equal(url.searchParams.get('apiKey'),'SECRET');
    const endpoint=url.pathname.split('/').pop(),params=url.searchParams;
    if(endpoint==='getCoverArt')return new Response(jpeg,{headers:{'content-type':'image/jpeg','content-disposition':'attachment; filename="/private/audio.jpg"'}});
    const result={
      getAlbumList2:{albumList2:{album:Array.from({length:params.get('size')==='31'?31:2},(_,i)=>({...album,id:'a'+(i+1)}))}},
      getArtists:{artists:{index:[{name:'A',artist:[artist]}]}},
      getAlbum:{album},getArtist:{artist},getPlaylist:{playlist},getPlaylists:{playlists:{playlist:[playlist]}},
      getGenres:{genres:{genre:[{value:'Rock',albumCount:3,songCount:9}]}},
      getSong:{song:params.get('id')==='s2'?song2:song},getSongsByGenre:{songsByGenre:{song:[song]}},
      search3:{searchResult3:{song:[song,song2],album:[album],artist:[artist]}}
    }[endpoint];
    assert.ok(result,'unknown endpoint '+endpoint);
    return Response.json({'subsonic-response':{status:'ok',...result}});
  });
  return {nav,calls};
}
test('Accueil, catégories, genres, recherche et détails utilisent les endpoints Navidrome, sans URLs ni chemins privés',async()=>{
  const {nav,calls}=fixture(),lib=new MusicLibrary(nav),issue=()=> './art/'+'x'.repeat(32);
  const home=await lib.home(issue);
  assert.equal(home.newest[0].title,'Album');assert.equal(home.playlists[0].title,'Playlist');assert.equal(home.genres[0].name,'Rock');assert.equal(home.partial,false);
  assert.doesNotMatch(JSON.stringify(home),/https:|nav\.private|SECRET|\/private|al-a1/);
  const albums=await lib.list('albums',{genre:'Rock',offset:30,issue});assert.equal(albums.items.length,30);assert.equal(albums.hasMore,true);
  assert.equal(calls.at(-1).searchParams.get('genre'),'Rock');assert.equal(calls.at(-1).searchParams.get('type'),'byGenre');assert.equal(calls.at(-1).searchParams.get('offset'),'30');
  const people=await lib.list('artists',{issue});assert.equal(people.items[0].kind,'artist');
  const tracks=await lib.list('songs',{genre:'Rock',issue});assert.equal(tracks.items[0].title,'Morceau');assert.equal(calls.at(-1).pathname,'/rest/getSongsByGenre');
  const results=await lib.list('search',{q:'Playlist',issue});assert.equal(results.songs.length,2);assert.equal(results.playlists.length,1);assert.equal(results.artists.length,1);
  const detail=await lib.details('album','a1',0,issue);assert.equal(detail.total,2);assert.equal(detail.items[0].disc,2);assert.equal(detail.items[0].track,3);assert.equal(detail.items[0].duration,185);
  assert.equal((await lib.details('artist','ar1',0,issue)).items[0].kind,'album');
  assert.equal((await lib.details('playlist','p1',0,issue)).items.length,2);
  assert.deepEqual((await lib.enqueue('album','a1')).map(s=>s.id),['s1','s2']);
  assert.deepEqual((await lib.enqueue('playlist','p1')).map(s=>s.id),['s1','s2']);
  assert.equal((await lib.enqueue('song','s2'))[0].id,'s2');
  await assert.rejects(lib.raw('constructor','a1'),e=>e.status===400);
  await assert.rejects(lib.list('constructor'),e=>e.status===400);
  assert.throws(()=>musicOffset('-1'),e=>e.status===400);assert.throws(()=>musicOffset('99999'),e=>e.status===400);
});
test('Les grandes playlists ne sont jamais tronquées silencieusement et état de lecture filtré',async()=>{
  const lib=new MusicLibrary({json:async()=>({playlist:{...playlist,entry:Array(101).fill(song)}})});
  await assert.rejects(lib.enqueue('playlist','p1'),e=>e.status===400);
  const state=lib.state({current:song,queue:[song2],queueCount:1,position:23,status:'playing',channelId:'private',token:'SECRET'},()=> './art/'+'x'.repeat(32));
  assert.equal(state.position,23);assert.equal(state.current.title,'Morceau');assert.equal(state.queue.length,1);
  assert.doesNotMatch(JSON.stringify(state),/SECRET|private|coverArt|channelId|path/);
});
test('Pochettes Navidrome : références par session, cache commun, validation image et révocation',async()=>{
  const {nav,calls}=fixture(),art=new Artwork(null,{navidrome:nav});
  const first=art.issueMusic('a','al-a1'),second=art.issueMusic('b','al-a1');
  assert.notEqual(first,second);assert.equal(first,art.issueMusic('a','al-a1'));
  assert.equal(art.issueMusic('a','https://private'),null);
  const [a,b]=await Promise.all([art.load(art.get(first.slice(6))),art.load(art.get(second.slice(6)))]);
  assert.deepEqual(a.bytes,jpeg);assert.deepEqual(a,b);assert.equal(calls.length,1);assert.equal(calls[0].searchParams.get('size'),'320');
  art.revokeSession('a');assert.equal(art.get(first.slice(6)),null);
});
test('API Activity : catalogue, ajout par groupe et aléatoire, file complète et images protégés par le vocal',async t=>{
  const {nav}=fixture();let inVoice=true,queued=[],action,mode,options;
  const config={clientId:'123',secret:'private',guildId:'guild1',roleId:'',cinema:true,music:true},channel='123456789012345678';
  const bot={client:{isReady:()=>true},present:()=>inVoice,authorized:async()=>{},snapshot:(c,limit)=>{assert.equal(c,channel);assert.equal(limit,200);return {current:song,queue:[song2],queueCount:1,status:'playing',position:12};},enqueue:async(u,c,tracks,m)=>{assert.equal(u,'host');assert.equal(c,channel);queued=tracks;mode=m;},control:async(u,c,a,o)=>{action=a;options=o;}};
  const {app,close}=createApp({config,bot,navidrome:nav,fetcher:activityFetcher(config,channel,async url=>url.endsWith('oauth2/token')?Response.json({access_token:'oauth'}):Response.json({id:'host'}))});
  const server=app.listen(0,'127.0.0.1');t.after(()=>{close();server.close();});await new Promise(r=>server.once('listening',r));const root='http://127.0.0.1:'+server.address().port;
  const call=(path,body,session)=>fetch(root+path,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'content-type':'application/json'}),...(session?{authorization:'Bearer '+session}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  assert.equal((await call('/api/music/library/home')).status,401);
  const session=(await (await call('/api/token',{code:'code',channelId:channel,instanceId,guildId:config.guildId})).json()).session;
  const home=await (await call('/api/music/library/home',undefined,session)).json();
  assert.match(home.newest[0].art,/^\.\/art\/[A-Za-z0-9_-]{32}$/);
  const imagePath='/api/'+home.newest[0].art.slice(2);
  const image=await call(imagePath);assert.equal(image.status,200);assert.equal(image.headers.get('content-disposition'),null);assert.deepEqual(Buffer.from(await image.arrayBuffer()),jpeg);
  const state=await (await call('/api/music/state',undefined,session)).json();assert.equal(state.current.art,home.newest[0].art);assert.equal(state.position,12);
  assert.equal((await call('/api/music/add',{kind:'playlist',id:'p1',shuffle:true},session)).status,200);assert.deepEqual(queued.map(s=>s.id).sort(),['s1','s2']);assert.equal(mode,'append');
  assert.equal((await call('/api/music/add',{kind:'song',id:'s2',mode:'now'},session)).status,200);assert.equal(mode,'now');
  assert.equal((await call('/api/music/add',{kind:'song',id:'s2',mode:'invalid'},session)).status,400);
  assert.equal((await call('/api/music/control',{action:'queue_play',queueId:'a'.repeat(24)},session)).status,200);assert.equal(action,'queue_play');assert.equal(options.queueId,'a'.repeat(24));
  assert.equal((await call('/api/music/control',{action:'pause'},session)).status,200);assert.equal(action,'pause');
  inVoice=false;assert.equal((await call(imagePath)).status,403);assert.equal((await call('/api/music/library/home',undefined,session)).status,403);
  inVoice=true;await call('/api/logout',{},session);assert.equal((await call(imagePath)).status,404);
});
test('Interface : seuls les chemins opaques sont acceptés par le lecteur de pochettes',()=>{
  assert.equal(musicArtPath('https://nav.private/x','/.proxy/api'),null);
  assert.equal(musicArtPath('./art/'+'x'.repeat(32),'/.proxy/api'),'/.proxy/api/art/'+'x'.repeat(32));
  assert.equal(musicArtPath('./art/../../evil','/api'),null);
});
test('Interface : navigation album, recherche, sélection, dock et file sans reconstruction au changement de progression',async()=>{
  class Element{
    constructor(tag){this.tagName=tag;this.children=[];this.dataset={};this.handlers={};this.attributes={};this.className='';this.textContent='';this.value='';this.classList={toggle:(name,on)=>{this.className=this.className.replace(new RegExp('(^| )'+name+'(?= |$)','g'),'');if(on)this.className+=' '+name;}};}
    addEventListener(name,fn){this.handlers[name]=fn;}
    setAttribute(name,value){this.attributes[name]=value;}
    removeAttribute(name){delete this.attributes[name];}
    append(...items){items.forEach(c=>{c.parent=this;this.children.push(c);});}
    replaceChildren(...items){this.children=[];this.append(...items);}
    remove(){this.parent.children=this.parent.children.filter(c=>c!==this);}
    get firstChild(){return this.children[0];}
    querySelectorAll(){return this.children.flatMap(c=>[...(c.dataset.songId?[c]:[]),...c.querySelectorAll()]);}
    querySelector(selector){return this.children.map(c=>c.className.split(' ').includes(selector.slice(1))?c:c.querySelector(selector)).find(Boolean);}
    showModal(){this.open=true;}close(){this.open=false;}
    prepend(item){item.parent=this;this.children.unshift(item);}
    focus(){this.focused=true;}
    click(){this.handlers.click?.();}
  }
  const elements=new Map(),tabs=['home','albums','artists','playlists','songs'].map(type=>Object.assign(new Element('button'),{dataset:{rdView:type}}));
  const document={createElement:tag=>new Element(tag),createElementNS:(_,tag)=>new Element(tag),getElementById:id=>{if(!elements.has(id))elements.set(id,new Element('div'));return elements.get(id);},querySelectorAll:()=>tabs};
  const get=id=>document.getElementById(id),find=(root,match)=>match(root)?root:root.children.map(c=>find(c,match)).find(Boolean);
  const art='./art/'+'x'.repeat(32),a={kind:'album',id:'a1',title:'Album',artist:'Artiste',count:2,art},s={kind:'song',id:'s1',title:'Morceau',artist:'Artiste',album:'Album',duration:185,art};
  const calls=[],api=async(path,body)=>{calls.push({path,body});if(path.endsWith('/home'))return {newest:[a],discover:[],genres:[{name:'Rock'}],playlists:[]};if(path.includes('/album/a1'))return {item:a,items:[s],total:1,offset:0,limit:50,hasMore:false};if(path.includes('/music/add'))return {count:1};if(path.includes('type=search'))return {albums:[a],artists:[],songs:[s],playlists:[]};return {items:[a],offset:0,limit:30,hasMore:false};};
  const errors=[],ui=createMusicExplorer({document,api,assetPrefix:'/api',onError:e=>errors.push(e),refreshState:async()=>{}});
  const tick=()=>new Promise(r=>setImmediate(r));
  ui.setVisible(true);ui.start();await tick();
  assert.ok(find(get('rdContent'),e=>e.textContent==='Album'));
  find(get('rdContent'),e=>e.textContent==='Voir l’album').click();await tick();
  assert.ok(calls.at(-1).path.includes('/album/a1'));
  find(get('rdContent'),e=>e.tagName==='button'&&e.title==='Lire Morceau').click();await tick();
  assert.deepEqual(calls.at(-1).body,{kind:'song',id:'s1',mode:'now'});
  const queuedTrack={...s,queueId:'a'.repeat(24)};ui.updateState({current:s,queue:[queuedTrack],queueCount:1,status:'playing',position:10,repeat:'off'});
  const queue=get('rdQueue').children[0],dock=get('rdDockArt').children[0];
  ui.updateState({current:s,queue:[queuedTrack],queueCount:1,status:'playing',position:18,repeat:'off'});
  assert.equal(get('rdQueue').children[0],queue);assert.equal(get('rdDockArt').children[0],dock);assert.equal(get('rdProgress').value,18);assert.equal(get('rdDockTitle').textContent,'Morceau');
  assert.equal(get('rdPlay').children[0].tagName,'svg');assert.ok(find(get('rdContent'),e=>e.tagName==='button'&&e.title==='Mettre en pause Morceau'));
  find(get('rdContent'),e=>e.title==='Options pour Morceau').click();assert.equal(get('rdActions').open,true);
  find(get('rdActionList'),e=>e.textContent==='Écouter ensuite').parent.click();await tick();assert.deepEqual(calls.at(-1).body,{kind:'song',id:'s1',mode:'next'});
  get('rdRepeat').click();await tick();assert.deepEqual(calls.at(-1).body,{action:'repeat',mode:'all'});
  find(get('rdQueue'),e=>e.title==='Lire Morceau maintenant').click();await tick();assert.deepEqual(calls.at(-1).body,{action:'queue_play',queueId:queuedTrack.queueId});
  get('rdToggleQueue').click();assert.equal(get('rdQueuePanel').hidden,false);assert.equal(get('rdCloseQueue').focused,true);assert.match(get('rdToggleQueue').attributes['aria-label'],/1 titre/);get('rdQueuePanel').handlers.keydown({key:'Escape',preventDefault(){}});assert.equal(get('rdQueuePanel').hidden,true);assert.equal(get('rdToggleQueue').focused,true);get('rdPlay').click();await tick();assert.deepEqual(calls.at(-1).body,{action:'pause'});
  get('rdQuery').value='Morceau';get('rdSearch').handlers.submit({preventDefault(){}});await tick();assert.ok(calls.at(-1).path.includes('type=search'));assert.ok(find(get('rdContent'),e=>e.textContent==='Morceau'));assert.deepEqual(errors,[]);
});
