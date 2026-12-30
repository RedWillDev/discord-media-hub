import {MediaError,validateId} from './media.js';
import {queueId,validRepeat} from './music-queue.js';

const array=value=>Array.isArray(value)?value:[];
const label=(value,max=180)=>String(value??'').replace(/https?:\/\/\S+/gi,'').replace(/[\r\n\x00-\x1f]+/g,' ').trim().slice(0,max);
const number=value=>Number.isFinite(Number(value))?Math.max(0,Number(value)):0;
const id=value=>typeof value==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(value)?value:null;
const cover=value=>typeof value==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(value)?value:null;
const PAGE=30,DETAIL=50;
export function musicOffset(value){
  if(value===undefined||value==='')return 0;
  if(typeof value!=='string'||!/^\d{1,5}$/.test(value)||Number(value)>30000)throw new MediaError('Page invalide.',400);
  return Number(value);
}
const page=(items,offset,limit,map)=>({items:items.slice(0,limit).map(map).filter(Boolean),offset,hasMore:items.length>limit&&offset+limit<=30000,limit});
const localPage=(items,offset,limit,map)=>page(items.slice(offset,offset+limit+1),offset,limit,map);
export class MusicLibrary {
  constructor(nav){this.nav=nav;}
  track(s,issue=()=>null){
    if(!id(s?.id))return null;
    return {kind:'song',id:s.id,title:label(s.title)||'Sans titre',artist:label(s.artist),album:label(s.album),albumId:id(s.albumId),artistId:id(s.artistId),duration:number(s.duration),track:number(s.track),disc:number(s.discNumber),art:issue(cover(s.coverArt)||s.id)};
  }
  entity(s,kind,issue){
    if(!id(s?.id))return null;
    return {kind,id:s.id,title:label(s.name||s.title)||'Sans titre',artist:label(s.artist),artistId:id(s.artistId),year:number(s.year)||null,genre:label(s.genre),description:kind==='playlist'?label(s.comment,500):'',duration:number(s.duration),count:number(kind==='artist'?s.albumCount:s.songCount),art:issue(cover(s.coverArt)||s.id)};
  }
  async albums(type,offset,limit,issue,genre){
    const data=await this.nav.json('getAlbumList2',{type,size:String(limit+1),offset:String(offset),...(genre?{genre}:{})});
    return page(array(data.albumList2?.album),offset,limit,s=>this.entity(s,'album',issue));
  }
  async genres(){
    const data=await this.nav.json('getGenres');
    return array(data.genres?.genre).filter(g=>typeof g?.value==='string'&&g.value.trim()&&g.value.length<=100).map(g=>({name:label(g.value,100),albums:number(g.albumCount),songs:number(g.songCount)})).filter(g=>g.name).sort((a,b)=>b.songs-a.songs).slice(0,250);
  }
  async home(issue){
    const tasks=await Promise.allSettled([this.albums('newest',0,12,issue),this.albums('random',0,12,issue),this.list('playlists',{issue}),this.genres()]);
    if(tasks.slice(0,2).every(t=>t.status==='rejected'))throw new MediaError('Bibliothèque musicale indisponible.');
    const values=tasks.map(t=>t.status==='fulfilled'?t.value:null);
    return {newest:values[0]?.items||[],discover:values[1]?.items||[],playlists:values[2]?.items.slice(0,12)||[],genres:values[3]||[],partial:tasks.some(t=>t.status==='rejected')};
  }
  async list(type,{q='',offset=0,genre='',sort='newest',issue=()=>null}={}){
    q=label(q,120);genre=label(genre,100);
    if(type==='search'){
      if(!q)return {albums:[],artists:[],songs:[],playlists:[]};
      const data=await this.nav.json('search3',{query:q,albumCount:'12',artistCount:'12',songCount:'30'});
      const r=data.searchResult3||{};
      const playlists=await this.list('playlists',{q,issue}).catch(()=>({items:[]}));
      return {albums:array(r.album).slice(0,12).map(s=>this.entity(s,'album',issue)).filter(Boolean),artists:array(r.artist).slice(0,12).map(s=>this.entity(s,'artist',issue)).filter(Boolean),songs:array(r.song).slice(0,30).map(s=>this.track(s,issue)).filter(Boolean),playlists:playlists.items.slice(0,12)};
    }
    if(type==='playlists'){
      const data=await this.nav.json('getPlaylists');
      const list=array(data.playlists?.playlist).filter(s=>!q||label(s.name).toLocaleLowerCase().includes(q.toLocaleLowerCase())).sort((a,b)=>label(a.name).localeCompare(label(b.name)));
      return localPage(list,offset,PAGE,s=>this.entity(s,'playlist',issue));
    }
    if(type==='albums'&&!q)return this.albums(genre?'byGenre':(['newest','alphabeticalByName','alphabeticalByArtist','recent','frequent'].includes(sort)?sort:'newest'),offset,PAGE,issue,genre);
    if(type==='artists'&&!q){
      const data=await this.nav.json('getArtists');
      return localPage(array(data.artists?.index).flatMap(i=>array(i.artist)),offset,PAGE,s=>this.entity(s,'artist',issue));
    }
    if(type==='songs'&&genre&&!q){
      const data=await this.nav.json('getSongsByGenre',{genre,count:String(PAGE+1),offset:String(offset)});
      return page(array(data.songsByGenre?.song),offset,PAGE,s=>this.track(s,issue));
    }
    const key=Object.hasOwn({albums:1,artists:1,songs:1},type)?{albums:'album',artists:'artist',songs:'song'}[type]:null;
    if(!key)throw new MediaError('Catégorie inconnue.',400);
    const data=await this.nav.json('search3',{query:q,albumCount:'0',artistCount:'0',songCount:'0',[key+'Count']:String(PAGE+1),[key+'Offset']:String(offset)});
    return page(array(data.searchResult3?.[key]),offset,PAGE,s=>key==='song'?this.track(s,issue):this.entity(s,key,issue));
  }
  async raw(kind,identifier){
    validateId(identifier);
    const endpoint=Object.hasOwn({album:1,artist:1,playlist:1},kind)?{album:'getAlbum',artist:'getArtist',playlist:'getPlaylist'}[kind]:null;
    if(!endpoint)throw new MediaError('Catégorie inconnue.',400);
    const item=(await this.nav.json(endpoint,{id:identifier}))[kind];
    if(!item||item.id!==identifier)throw new MediaError('Contenu indisponible.',404);
    return item;
  }
  async details(kind,identifier,offset,issue){
    const item=await this.raw(kind,identifier);
    const entries=array(kind==='artist'?item.album:kind==='album'?item.song:item.entry);
    return {item:this.entity(item,kind,issue),total:entries.length,...localPage(entries,offset,DETAIL,s=>kind==='artist'?this.entity(s,'album',issue):this.track(s,issue))};
  }
  async enqueue(kind,identifier){
    if(kind==='song')return [await this.nav.song(validateId(identifier))];
    if(!['album','playlist'].includes(kind))throw new MediaError('Catégorie inconnue.',400);
    const item=await this.raw(kind,identifier),songs=array(kind==='album'?item.song:item.entry);
    if(songs.length>100)throw new MediaError('Plus de 100 titres : ajoute les morceaux individuellement.',400);
    if(!songs.length)throw new MediaError('Aucun titre.',400);
    return songs.map(s=>this.nav.track(s));
  }
  state(snapshot,issue){
    return {current:this.track(snapshot.current,issue),queue:array(snapshot.queue).slice(0,200).flatMap(s=>{const track=this.track(s,issue);return track?[{...track,queueId:queueId(s.queueId)?s.queueId:null}]:[];}),repeat:validRepeat(snapshot.repeat)?snapshot.repeat:'off',hasPrevious:snapshot.hasPrevious===true,queueCount:number(snapshot.queueCount),position:number(snapshot.position),status:['playing','paused','autopaused','buffering'].includes(snapshot.status)?snapshot.status:'idle'};
  }
}
