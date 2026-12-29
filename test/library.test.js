import test from 'node:test';
import assert from 'node:assert/strict';
import {Library,libraryOffset} from '../src/library.js';
import {episodeLabel} from '../web/library.js';
import {Jellyfin} from '../src/media.js';
const series={Id:'show',Type:'Series',Name:'Série de test',ProductionYear:2020,Path:'/private/show'};
const seasons=[{Id:'sp',Type:'Season',Name:'Spécial',IndexNumber:0,SeriesId:'show'},{Id:'s2',Type:'Season',Name:'Saison 2',IndexNumber:2,SeriesId:'show'},{Id:'s1',Type:'Season',Name:'Saison 1',IndexNumber:1,SeriesId:'show'},{Id:'bad',Type:'Season',Name:'Autre',SeriesId:'other'}];
function fixture(){const calls=[];const jelly=new Jellyfin({url:'http://jellyfin.private:8096',apiKey:'private-key',username:'discord'},async(url)=>{
  calls.push(url);
  if(url.pathname.endsWith('/Users'))return Response.json([{Id:'uid',Name:'discord'}]);
  if(url.pathname.endsWith('/Items')){
    if(url.searchParams.get('Ids'))return Response.json({Items:url.searchParams.get('Ids')==='show'?[series]:[]});
    return Response.json({TotalRecordCount:50,Items:url.searchParams.get('IncludeItemTypes')==='Series'?[series]:[{Id:'film',Type:'Movie',Name:'Film',RunTimeTicks:600000000,Path:'/private/film'}]});
  }
  if(url.pathname.endsWith('/Seasons'))return Response.json({Items:seasons});
  if(url.pathname.endsWith('/Episodes'))return Response.json({TotalRecordCount:1,Items:[{Id:'ep',Name:'Épisode',Type:'Episode',SeriesId:'show',SeasonId:'s1',IndexNumber:3,ParentIndexNumber:1,Path:'/private/episode',RunTimeTicks:1200000000},{Id:'nope',Name:'Autre',Type:'Episode',SeriesId:'other'}]});
  throw Error('unexpected path');
});return {library:new Library(jelly),calls};}
test('catalogue paginé séparé Films / Séries avec compte utilisateur et champs filtrés',async()=>{
  const {library,calls}=fixture();const movie=await library.list('movies','Film');
  assert.equal(movie.items[0].type,'Movie');assert.equal(movie.next,true);assert.equal(movie.total,50);
  const shows=await library.list('series','',36);assert.equal(shows.items[0].title,'Série de test');assert.equal(shows.next,false);
  assert.equal(calls.at(-1).searchParams.get('StartIndex'),'36');assert.equal(calls.at(-1).searchParams.get('UserId'),'uid');
  assert.ok(!JSON.stringify(shows).includes('/private'));assert.throws(()=>libraryOffset('-2'));assert.equal(libraryOffset('36'),36);
});
test('saisons ordonnées, épisodes numérotés et rejet des saisons hors série',async()=>{
  const {library,calls}=fixture();const seasonList=await library.seasons('show');assert.deepEqual(seasonList.map(s=>s.id),['sp','s1','s2']);
  const episodes=await library.episodes('show','s1');assert.equal(episodes.items.length,1);assert.equal(episodeLabel(episodes.items[0]),'E03');assert.equal(episodes.items[0].duration,120);
  assert.ok(!JSON.stringify(episodes).includes('/private'));assert.equal(calls.at(-1).searchParams.get('SeasonId'),'s1');
  await assert.rejects(library.episodes('show','bad'),e=>e.status===404);
  await assert.rejects(library.seasons('unknown'),e=>e.status===404);
  assert.equal(episodeLabel({number:5,numberEnd:6}),'E05–06');
});

test('navigation UI : Films, Séries, saison, épisode, invités en lecture seule',async()=>{
  const {createLibraryExplorer}=await import('../web/library.js');
  const elements=new Map(),calls=[],selected=[];let host=true;
  class Element{
    constructor(tag){this.tagName=tag;this.children=[];this.handlers={};this.attributes={};this.classList={toggle(){}};this.value='';}
    append(...items){this.children.push(...items);}
    replaceChildren(...items){this.children=items;}
    setAttribute(key,value){this.attributes[key]=value;}
    addEventListener(name,fn){this.handlers[name]=fn;}
    click(){if(!this.disabled)this.handlers.click?.();}
  }
  const doc={createElement:tag=>{const el=new Element(tag);el.dataset={};return el;},getElementById:id=>{if(!elements.has(id))elements.set(id,new Element(id));return elements.get(id);}};
  const api=async path=>{calls.push(path);if(path.includes('/episodes'))return {items:[{...catalogEpisode,id:'ep'}],limit:50,total:1,next:false};if(path.includes('/seasons'))return seasons.slice(0,3).map(s=>({id:s.Id,title:s.Name,number:s.IndexNumber}));if(path.includes('type=series'))return {items:[{id:'show',title:'Série de test',type:'Series'}],limit:36,total:1};return {items:[{id:'film',title:'Film',type:'Movie'}],limit:36,total:1};};
  const catalogEpisode={type:'Episode',title:'Épisode de test',number:3,duration:120};
  const ui=createLibraryExplorer({document:doc,api,canControl:()=>host,onSelect:item=>selected.push(item.id),onError:error=>{throw error;}});
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  await ui.start();assert.equal(elements.get('catalogFilms').attributes['aria-pressed'],'true');assert.equal(elements.get('movies').children[0].dataset.mediaId,'film');
  elements.get('catalogSeries').click();await tick();assert.equal(elements.get('movies').children[0].dataset.mediaId,'show');elements.get('movies').children[0].click();await tick();
  assert.equal(elements.get('seriesName').textContent,'Série de test');assert.equal(elements.get('seasonSelect').value,'s2');assert.match(calls.at(-1),/seasons\/s2\/episodes/);
  elements.get('seasonSelect').value='s1';elements.get('seasonSelect').handlers.change();await tick();assert.match(calls.at(-1),/seasons\/s1\/episodes/);
  elements.get('movies').children[0].click();assert.deepEqual(selected,['ep']);host=false;ui.refreshPermissions();assert.equal(elements.get('movies').children[0].disabled,true);
  elements.get('backSeries').click();await tick();assert.equal(elements.get('movies').children[0].disabled,false);
});
