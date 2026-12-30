import test from 'node:test';
import assert from 'node:assert/strict';
import {Library,libraryOffset} from '../src/library.js';
import {episodeLabel} from '../web/library.js';
import {Jellyfin} from '../src/media.js';
const series={Id:'show',Type:'Series',Name:'Série de test',ProductionYear:2020,Path:'/private/show',ImageTags:{Primary:'showtag'},BackdropImageTags:['showback'],Genres:['Action'],Overview:'Une série.',CommunityRating:8.5,ChildCount:2};
const film={Id:'film',Type:'Movie',Name:'Film',RunTimeTicks:600000000,Path:'/private/film',Overview:'Synopsis https://jellyfin.private/sensitive',Genres:['Action','Drame'],CommunityRating:7.3,ImageTags:{Primary:'filmtag'},BackdropImageTags:['filmback']};
const seasons=[{Id:'sp',Type:'Season',Name:'Spécial',IndexNumber:0,SeriesId:'show'},{Id:'s2',Type:'Season',Name:'Saison 2',IndexNumber:2,SeriesId:'show'},{Id:'s1',Type:'Season',Name:'Saison 1',IndexNumber:1,SeriesId:'show'},{Id:'bad',Type:'Season',Name:'Autre',SeriesId:'other'}];
function fixture(){const calls=[];const jelly=new Jellyfin({url:'http://jellyfin.private:8096',apiKey:'private-key',username:'discord'},async(url)=>{
  calls.push(url);
  if(url.pathname.endsWith('/Users'))return Response.json([{Id:'uid',Name:'discord'}]);
  if(url.pathname.endsWith('/Items')){
    if(url.searchParams.get('Ids'))return Response.json({Items:[series,film].filter(i=>url.searchParams.get('Ids').split(',').includes(i.Id))});
    return Response.json({TotalRecordCount:50,Items:url.searchParams.get('IncludeItemTypes')==='Series'?[series]:[film]});
  }
  if(url.pathname.endsWith('/Genres'))return Response.json({Items:[{Id:'action',Type:'Genre',Name:'Action'},{Id:'drame',Type:'Genre',Name:'Drame'}]});
  if(url.pathname.endsWith('/Seasons'))return Response.json({Items:seasons});
  if(url.pathname.endsWith('/Episodes'))return Response.json({TotalRecordCount:1,Items:[{Id:'ep',Name:'Épisode',Type:'Episode',SeriesId:'show',SeasonId:'s1',IndexNumber:3,ParentIndexNumber:1,Path:'/private/episode',RunTimeTicks:1200000000},{Id:'nope',Name:'Autre',Type:'Episode',SeriesId:'other'}]});
  throw Error('unexpected path');
});return {library:new Library(jelly),calls};}
test('catalogue paginé séparé Films / Séries avec compte utilisateur et champs filtrés',async()=>{
  const {library,calls}=fixture();const movie=await library.list('movies','Film');
  assert.equal(movie.items[0].type,'Movie');assert.equal(movie.next,true);assert.equal(movie.total,50);
  const shows=await library.list('series','',36);assert.equal(shows.items[0].title,'Série de test');assert.equal(shows.next,false);
  assert.equal(calls.at(-1).searchParams.get('StartIndex'),'36');assert.equal(calls.at(-1).searchParams.get('UserId'),'uid');
  assert.ok(!JSON.stringify(shows).includes('/private'));assert.equal(shows.items[0].rating,8.5);assert.throws(()=>libraryOffset('-2'));assert.equal(libraryOffset('36'),36);
});
test('saisons ordonnées, épisodes numérotés et rejet des saisons hors série',async()=>{
  const {library,calls}=fixture();const seasonList=await library.seasons('show');assert.deepEqual(seasonList.map(s=>s.id),['sp','s1','s2']);
  const episodes=await library.episodes('show','s1');assert.equal(episodes.items.length,1);assert.equal(episodeLabel(episodes.items[0]),'E03');assert.equal(episodes.items[0].duration,120);
  assert.ok(!JSON.stringify(episodes).includes('/private'));assert.equal(calls.at(-1).searchParams.get('SeasonId'),'s1');
  await assert.rejects(library.episodes('show','bad'),e=>e.status===404);
  await assert.rejects(library.seasons('unknown'),e=>e.status===404);
  assert.equal(episodeLabel({number:5,numberEnd:6}),'E05–06');
});

test('accueil, genre, tri, liste personnelle et métadonnées privées filtrées',async()=>{
  const {library,calls}=fixture();const issue=(id,type,variant,tag)=> './art/'+('x'.repeat(31)+ (variant==='poster'?'p':'b'));
  const home=await library.home(issue);assert.ok(home.featured.backdrop);assert.ok(home.sections.length>=3);assert.ok(home.sections.some(s=>s.genre==='action'&&s.title==='Action'));assert.deepEqual(home.genres.map(g=>g.id),['action','drame']);
  const page=await library.list('movies','Film',0,{genre:'action',sort:'rating',issue});
  const params=calls.at(-1).searchParams;assert.equal(params.get('GenreIds'),'action');assert.equal(params.get('SortBy'),'CommunityRating');assert.equal(params.get('EnableImages'),'true');assert.equal(page.items[0].overview,'Synopsis');assert.ok(page.items[0].poster);
  assert.doesNotMatch(JSON.stringify(page),/filmtag|filmback|jellyfin.private|\/private/);
  const saved=await library.saved('film,show,forbidden',issue);assert.deepEqual(saved.map(i=>i.id),['film','show']);
  await assert.rejects(library.list('all','',0,{sort:'random'}),e=>e.status===400);
});

test('navigation UI : accueil, filtres, fiches, saisons, liste et permissions',async()=>{
  const {createLibraryExplorer,artPath}=await import('../web/library.js');
  const elements=new Map(),calls=[],selected=[],stored=new Map();let host=true;
  class Element{
    constructor(tag){this.tagName=tag;this.children=[];this.handlers={};this.attributes={};this.classes=new Set();this.classList={toggle:(name,on)=>on?this.classes.add(name):this.classes.delete(name)};this.value='';this.dataset={};}
    append(...items){this.children.push(...items);}
    replaceChildren(...items){this.children=items;}
    setAttribute(key,value){this.attributes[key]=value;}
    removeAttribute(key){delete this.attributes[key];}
    addEventListener(name,fn){this.handlers[name]=fn;}
    click(){if(!this.disabled)this.handlers.click?.();}
  }
  const doc={createElement:tag=>new Element(tag),getElementById:id=>{if(!elements.has(id))elements.set(id,new Element(id));return elements.get(id);}};
  const find=(root,predicate)=>{if(predicate(root))return root;for(const c of root.children){const found=find(c,predicate);if(found)return found;}return null;};
  const get=id=>doc.getElementById(id);
  const movie={id:'film',title:'Film',type:'Movie',poster:'./art/'+'x'.repeat(32),genres:['Action'],overview:'Synopsis'};
  const show={id:'show',title:'Série de test',type:'Series',genres:['Action']};
  const genres=[{id:'action',name:'Action'}],catalogEpisode={id:'ep',type:'Episode',title:'Épisode de test',number:3,duration:120};
  const api=async path=>{calls.push(path);if(path==='/library/home')return {featured:movie,genres,sections:[{title:'Films',type:'movies',sort:'recent',items:[movie]}]};if(path.includes('/genres'))return genres;if(path.includes('/saved'))return [movie];if(path.includes('/episodes'))return {items:[catalogEpisode],limit:50,total:1,next:false};if(path.includes('/seasons'))return seasons.slice(0,3).map(s=>({id:s.Id,title:s.Name,number:s.IndexNumber}));if(path.includes('type=series'))return {items:[show],limit:36,total:1};return {items:[movie],limit:36,total:1};};
  const ui=createLibraryExplorer({document:doc,api,storage:{getItem:k=>stored.get(k),setItem:(k,v)=>stored.set(k,v)},canControl:()=>host,onSelect:item=>selected.push(item.id),onError:error=>{throw error;}});
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  ui.setVisible(false);await ui.start();assert.equal(get('homeHero').children.length,0);
  ui.setVisible(true);assert.equal(get('catalogHome').attributes['aria-pressed'],'true');assert.ok(find(get('homeHero'),e=>e.textContent==='Film'));
  assert.equal(artPath('https://jellyfin.private/secret'),null);assert.equal(artPath(movie.poster,'/.proxy/api'),'/.proxy/api/art/'+'x'.repeat(32));
  find(get('homeGenres'),e=>e.tagName==='button'&&e.textContent==='Action').click();await tick();assert.ok(calls.some(p=>p.includes('genre=action')));
  get('catalogFilms').click();await tick();assert.equal(get('catalogFilms').attributes['aria-pressed'],'true');
  get('sortSelect').value='rating';get('sortSelect').handlers.change();await tick();assert.ok(calls.some(p=>p.includes('sort=rating')));
  find(get('movies'),e=>e.dataset?.mediaId==='film').click();assert.equal(get('detailView').hidden,false);assert.ok(find(get('detailHero'),e=>e.textContent==='Synopsis'));
  find(get('detailHero'),e=>e.tagName==='button'&&e.textContent==='+ Ma liste').click();assert.ok([...stored.values()].some(v=>v.includes('film')));
  get('catalogSaved').click();await tick();assert.ok(calls.some(p=>p.includes('/library/saved?ids=film')));
  get('catalogSeries').click();await tick();find(get('movies'),e=>e.dataset?.mediaId==='show').click();await tick();
  assert.equal(get('seasonSelect').value,'s2');assert.match(calls.at(-1),/seasons\/s2\/episodes/);
  get('seasonSelect').value='s1';get('seasonSelect').handlers.change();await tick();assert.match(calls.at(-1),/seasons\/s1\/episodes/);
  const ep=find(get('episodes'),e=>e.dataset?.mediaId==='ep');ep.click();await tick();assert.deepEqual(selected,['ep']);
  host=false;ui.refreshPermissions();assert.equal(ep.disabled,true);
  get('backDetail').click();await tick();assert.equal(find(get('movies'),e=>e.dataset?.mediaId==='show').disabled,undefined);
});
