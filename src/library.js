import {MediaError,validateId} from './media.js';
const safeInt=(value,max=1e7)=>Number.isSafeInteger(value)&&value>=0&&value<=max?value:null;
const sameId=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.replaceAll('-','').toLowerCase()===b.replaceAll('-','').toLowerCase();
const title=value=>typeof value==='string'?value.replace(/[\u0000-\u001f]/g,' ').slice(0,200):'Sans titre';
const available=item=>item&&!item.IsMissing&&item.LocationType!=='Virtual';
const limits={movies:36,series:36,episodes:50};
export function libraryOffset(value){if(value===undefined||value==='')return 0;const n=Number(value);if(!Number.isSafeInteger(n)||n<0||n>1000000||typeof value!=='string'&&!Number.isSafeInteger(value))throw new MediaError('Page invalide',400);return n;}
export function catalogItem(item){
  return {id:validateId(item.Id),type:item.Type,title:title(item.Name),year:safeInt(item.ProductionYear,3000),
    duration:Number.isFinite(item.RunTimeTicks)&&item.RunTimeTicks>0?item.RunTimeTicks/1e7:0,
    ...(item.Type==='Episode'?{number:safeInt(item.IndexNumber,100000),numberEnd:safeInt(item.IndexNumberEnd,100000),seasonNumber:safeInt(item.ParentIndexNumber,100000)}:{}),
    ...(item.Type==='Season'?{number:safeInt(item.IndexNumber,100000),count:safeInt(item.ChildCount)}:{})};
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
  async list(type,query,offset=0){
    if(!['movies','series'].includes(type))throw new MediaError('Catégorie invalide',400);
    const kind=type==='movies'?'Movie':'Series',limit=limits[type];
    const data=await this.get('Items',{Recursive:'true',IncludeItemTypes:kind,SearchTerm:query||'',StartIndex:String(offset),Limit:String(limit),SortBy:query?'SortName':'DateCreated',SortOrder:query?'Ascending':'Descending',Fields:'ProductionYear,RunTimeTicks'});
    const items=(Array.isArray(data.Items)?data.Items:[]).filter(i=>available(i)&&i.Type===kind).slice(0,limit).map(catalogItem);
    return page(items,data,offset,limit);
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
    return (Array.isArray(data.Items)?data.Items:[]).filter(i=>available(i)&&i.Type==='Season'&&(!i.SeriesId||sameId(i.SeriesId,seriesId))).slice(0,500).map(catalogItem).sort((a,b)=>(a.number??Infinity)-(b.number??Infinity)||a.title.localeCompare(b.title));
  }
  async episodes(seriesId,seasonId,offset=0){
    seriesId=validateId(seriesId);seasonId=validateId(seasonId);
    // Verify that the chosen season belongs to an accessible series before using a server-wide API key.
    const seasons=await this.seasons(seriesId);
    if(!seasons.some(s=>sameId(s.id,seasonId)))throw new MediaError('Saison indisponible',404);
    const limit=limits.episodes;
    const data=await this.get('Shows/'+seriesId+'/Episodes',{SeasonId:seasonId,IsMissing:'false',StartIndex:String(offset),Limit:String(limit),SortBy:'IndexNumber',Fields:'RunTimeTicks'});
    const items=(Array.isArray(data.Items)?data.Items:[]).filter(i=>available(i)&&i.Type==='Episode'&&(!i.SeriesId||sameId(i.SeriesId,seriesId))&&(!i.SeasonId||sameId(i.SeasonId,seasonId))).slice(0,limit).map(catalogItem);
    return page(items,data,offset,limit);
  }
}
