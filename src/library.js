import {MediaError,validateId} from './media.js';
const safeInt=(value,max=1e7)=>Number.isSafeInteger(value)&&value>=0&&value<=max?value:null;
const sameId=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.replaceAll('-','').toLowerCase()===b.replaceAll('-','').toLowerCase();
const clean=(value,max=200)=>typeof value==='string'?value.replace(/[\u0000-\u001f]/g,' ').replace(/https?:\/\/\S+/gi,'').trim().slice(0,max):'';
const title=value=>clean(value)||'Sans titre';
const available=item=>item&&!item.IsMissing&&item.LocationType!=='Virtual';
const kinds={movies:'Movie',series:'Series',all:'Movie,Series'};
const sorts={recent:['DateCreated','Descending'],title:['SortName','Ascending'],rating:['CommunityRating','Descending'],year:['ProductionYear','Descending']};
const fields='Overview,Genres,Taglines,ChildCount';
const imageFields={EnableImages:'true',EnableImageTypes:'Primary,Backdrop,Thumb',ImageTypeLimit:'1'};
const tag=value=>typeof value==='string'&&/^[a-zA-Z0-9._-]{1,128}$/.test(value)?value:null;
export function libraryOffset(value){if(value===undefined||value==='')return 0;const n=Number(value);if(!Number.isSafeInteger(n)||n<0||n>1000000||typeof value!=='string'&&!Number.isSafeInteger(value))throw new MediaError('Page invalide',400);return n;}
export function catalogItem(item,issue){
  const id=validateId(item.Id),primary=tag(item.ImageTags?.Primary),backdrop=tag(item.BackdropImageTags?.[0]),thumb=tag(item.ImageTags?.Thumb);
  const episode=item.Type==='Episode';
  const art=issue?{
    poster:primary?issue(id,'Primary',episode?'episode':'poster',primary):null,
    backdrop:backdrop?issue(id,'Backdrop','backdrop',backdrop):thumb?issue(id,'Thumb','backdrop',thumb):null,
    thumbnail:episode?(primary?issue(id,'Primary','episode',primary):thumb?issue(id,'Thumb','episode',thumb):null):null
  }:{poster:null,backdrop:null,thumbnail:null};
  return {id,type:item.Type,title:title(item.Name),year:safeInt(item.ProductionYear,3000),
    duration:Number.isFinite(item.RunTimeTicks)&&item.RunTimeTicks>0?Math.min(item.RunTimeTicks/1e7,1e7):0,
    overview:clean(item.Overview,1400),tagline:clean(item.Taglines?.[0],160),rating:typeof item.CommunityRating==='number'&&Number.isFinite(item.CommunityRating)&&item.CommunityRating>=0&&item.CommunityRating<=10?Math.round(item.CommunityRating*10)/10:null,
    certification:clean(item.OfficialRating,30),genres:(Array.isArray(item.Genres)?item.Genres:[]).slice(0,12).map(g=>clean(g,60)).filter(Boolean),...art,
    ...(item.Type==='Episode'?{number:safeInt(item.IndexNumber,100000),numberEnd:safeInt(item.IndexNumberEnd,100000),seasonNumber:safeInt(item.ParentIndexNumber,100000)}:{}),
    ...(item.Type==='Season'||item.Type==='Series'?{number:safeInt(item.IndexNumber,100000),count:safeInt(item.ChildCount)}:{})};
}
function page(items,data,offset,limit){const total=safeInt(data?.TotalRecordCount);return {items,offset,limit,total,next:total!==null?offset+limit<total:items.length===limit};}
export class Library {
  constructor(jellyfin){this.jellyfin=jellyfin;}
  async get(path,params){
    await this.jellyfin.login();
    const url=this.jellyfin.base(path);
    url.search=new URLSearchParams({UserId:this.jellyfin.uid,EnableImages:'false',EnableUserData:'false',...params});
    return (await (await this.jellyfin.request(url)).json());
  }
  async list(type,query,offset=0,{genre,sort,limit=36,issue}={}){
    if(!Object.hasOwn(kinds,type))throw new MediaError('Catégorie invalide',400);
    if(sort!==undefined&&!Object.hasOwn(sorts,sort))throw new MediaError('Tri invalide',400);
    if(genre!==undefined&&genre!=='')genre=validateId(genre);
    const kind=kinds[type],ordering=sorts[sort|| (query?'title':'recent')];
    const data=await this.get('Items',{Recursive:'true',IncludeItemTypes:kind,SearchTerm:query||'',StartIndex:String(offset),Limit:String(limit),SortBy:ordering[0],SortOrder:ordering[1],Fields:fields,...imageFields,...(genre?{GenreIds:genre}:{})});
    const items=(Array.isArray(data.Items)?data.Items:[]).filter(i=>available(i)&&kind.split(',').includes(i.Type)).slice(0,limit).map(i=>catalogItem(i,issue));
    return page(items,data,offset,limit);
  }
  async genres(type='all'){
    if(!Object.hasOwn(kinds,type))throw new MediaError('Catégorie invalide',400);
    const data=await this.get('Genres',{IncludeItemTypes:kinds[type],SortBy:'SortName',SortOrder:'Ascending',Limit:'200'});
    return (Array.isArray(data.Items)?data.Items:[]).filter(i=>available(i)&&(!i.Type||i.Type==='Genre')&&typeof i.Id==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(i.Id)).slice(0,200).map(i=>({id:i.Id,name:title(i.Name)}));
  }
  async home(issue){
    const definitions=[{title:'Films récemment ajoutés',type:'movies',sort:'recent'},{title:'Séries récemment ajoutées',type:'series',sort:'recent'},{title:'Les mieux notés',type:'all',sort:'rating'}];
    const responses=await Promise.allSettled([...definitions.map(d=>this.list(d.type,'',0,{sort:d.sort,limit:12,issue})),this.genres()]);
    if(responses[0].status==='rejected'&&responses[1].status==='rejected')throw responses[0].reason;
    const sections=definitions.flatMap((d,i)=>{const items=responses[i].status==='fulfilled'?responses[i].value.items:[];const filtered=d.sort==='rating'?items.filter(item=>item.rating!==null&&item.rating>0):items;return filtered.length?[{...d,items:filtered}]:[];});
    const first=sections.flatMap(s=>s.items),featured=first.find(i=>i.backdrop)||first[0]||null;
    const genres=responses[3].status==='fulfilled'?responses[3].value:[];
    // Choose a couple of actual library genres from the contents already returned.
    // No invented categories or heavy metadata crawling.
    const popularity=new Map();for(const item of first)for(const genre of item.genres)popularity.set(genre,(popularity.get(genre)||0)+1);
    const highlights=genres.filter(g=>popularity.has(g.name)).sort((a,b)=>popularity.get(b.name)-popularity.get(a.name)).slice(0,2);
    const genreRows=await Promise.allSettled(highlights.map(g=>this.list('all','',0,{genre:g.id,sort:'recent',limit:12,issue})));
    for(let i=0;i<highlights.length;i++){const result=genreRows[i];if(result.status==='fulfilled'&&result.value.items.length)sections.push({title:highlights[i].name,type:'all',sort:'recent',genre:highlights[i].id,items:result.value.items});}
    return {featured,sections,genres};
  }
  async saved(ids,issue){
    if(typeof ids!=='string'||ids.length>6500)throw new MediaError('Liste invalide',400);
    const values=[...new Set(ids.split(',').filter(Boolean))].map(validateId);
    if(values.length>100)throw new MediaError('Liste trop longue',400);
    if(!values.length)return [];
    const data=await this.get('Items',{Recursive:'true',IncludeItemTypes:kinds.all,Ids:values.join(','),Limit:String(values.length),Fields:fields,...imageFields});
    const items=(Array.isArray(data.Items)?data.Items:[]).filter(i=>available(i)&&['Movie','Series'].includes(i.Type)&&values.some(id=>sameId(id,i.Id))).map(i=>catalogItem(i,issue));
    return values.map(id=>items.find(i=>sameId(i.id,id))).filter(Boolean);
  }
  async assertSeries(id){
    id=validateId(id);
    const data=await this.get('Items',{Recursive:'true',IncludeItemTypes:'Series',Ids:id,Limit:'1'});
    if(!Array.isArray(data.Items)||!data.Items.some(i=>available(i)&&i.Type==='Series'&&sameId(i.Id,id)))throw new MediaError('Série indisponible',404);
    return id;
  }
  async seasons(seriesId){
    seriesId=await this.assertSeries(seriesId);
    const data=await this.get('Shows/'+seriesId+'/Seasons',{IsMissing:'false',Fields:'ChildCount'});
    return (Array.isArray(data.Items)?data.Items:[]).filter(i=>available(i)&&i.Type==='Season'&&(!i.SeriesId||sameId(i.SeriesId,seriesId))).slice(0,500).map(i=>catalogItem(i)).sort((a,b)=>(a.number??Infinity)-(b.number??Infinity)||a.title.localeCompare(b.title));
  }
  async episodes(seriesId,seasonId,offset=0,issue){
    seriesId=validateId(seriesId);seasonId=validateId(seasonId);
    const seasons=await this.seasons(seriesId);
    if(!seasons.some(s=>sameId(s.id,seasonId)))throw new MediaError('Saison indisponible',404);
    const limit=50;
    const data=await this.get('Shows/'+seriesId+'/Episodes',{SeasonId:seasonId,IsMissing:'false',StartIndex:String(offset),Limit:String(limit),SortBy:'IndexNumber',Fields:'Overview',...imageFields});
    const items=(Array.isArray(data.Items)?data.Items:[]).filter(i=>available(i)&&i.Type==='Episode'&&(!i.SeriesId||sameId(i.SeriesId,seriesId))&&(!i.SeasonId||sameId(i.SeasonId,seasonId))).slice(0,limit).map(i=>catalogItem(i,issue));
    return page(items,data,offset,limit);
  }
}
