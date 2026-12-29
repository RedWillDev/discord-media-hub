// A small, paged catalog with two top-level categories and one series detail view.
export function episodeLabel(item){
  const n=Number.isInteger(item.number)?String(item.number).padStart(2,'0'):'—';
  return 'E'+n+(Number.isInteger(item.numberEnd)&&item.numberEnd>item.number?'–'+String(item.numberEnd).padStart(2,'0'):'');
}
function duration(seconds){return seconds>0?Math.max(1,Math.round(seconds/60))+' min':'';}
export function createLibraryExplorer({document,api,canControl,onSelect,onError}){
  const $=id=>document.getElementById(id);
  let type='movies',selectedSeries=null,seasons=[],selectedSeason=null,offset=0,limit=36,hasNext=false,total=null,generation=0,items=[],loading=false,currentId=null;
  const queries={movies:'',series:''},catalogOffsets={movies:0,series:0};
  const list=$('movies'),form=$('movieForm'),query=$('movieQuery'),seasonSelect=$('seasonSelect');
  function el(tag,cls,text){const node=document.createElement(tag);if(cls)node.className=cls;if(text!==undefined)node.textContent=text;return node;}
  function busy(value){loading=value;list.setAttribute('aria-busy',String(value));$('catalogPrevious').disabled=value||offset===0;$('catalogNext').disabled=value||!hasNext;seasonSelect.disabled=value||!seasons.length;}
  function layout(){
    $('catalogFilms').setAttribute('aria-pressed',String(type==='movies'));$('catalogSeries').setAttribute('aria-pressed',String(type==='series'));
    $('catalogFilms').classList.toggle('active',type==='movies');$('catalogSeries').classList.toggle('active',type==='series');
    form.hidden=Boolean(selectedSeries);$('seriesNavigation').hidden=!selectedSeries;
    if(selectedSeries){$('seriesName').textContent=selectedSeries.title;}
    query.placeholder=type==='movies'?'Rechercher un film…':'Rechercher une série…';
    query.setAttribute('aria-label',type==='movies'?'Rechercher un film':'Rechercher une série');
    $('catalogCount').textContent=loading?'Chargement…':total===null?(items.length?offset+1+'–'+(offset+items.length):''):(total===0?'0 résultat':(offset+1)+'–'+Math.min(offset+limit,total)+' sur '+total);
    $('catalogPagination').hidden=!(hasNext||offset>0);
    $('catalogPrevious').disabled=loading||offset===0;$('catalogNext').disabled=loading||!hasNext;
  }
  function draw(){
    list.replaceChildren();
    if(loading){list.append(el('p','catalog-empty','Chargement…'));layout();return;}
    if(!items.length){list.append(el('p','catalog-empty',selectedSeries?(seasons.length?'Aucun épisode disponible.':'Aucune saison disponible.'):'Aucun résultat.'));layout();return;}
    for(const item of items){
      const series=item.type==='Series',episode=item.type==='Episode',button=el('button','media-row library-row');
      button.type='button';button.disabled=!series&&!canControl();button.dataset.mediaId=item.id;
      const active=!series&&item.id===currentId;button.classList.toggle('is-playing',active);
      if(active)button.setAttribute('aria-current','true');
      const badge=el('span','tile-icon '+(episode?'episode-number':''),episode?episodeLabel(item):series?'▤':'▶');
      const detail=el('span','details'),name=el('strong','',item.title);
      detail.append(name,el('small','',[item.year,duration(item.duration)].filter(Boolean).join(' · ')));
      const action=el('span','action',series?'Ouvrir ›':active?'En cours':canControl()?'▶ Lire':'');
      button.append(badge,detail,action);
      button.addEventListener('click',()=>{if(series){void openSeries(item);}else if(canControl()){void Promise.resolve(onSelect(item)).catch(onError);}});
      list.append(button);
    }
    layout();
  }
  async function fetchPage(){
    if(!selectedSeries)catalogOffsets[type]=offset;
    const token=++generation;busy(true);draw();
    try{
      const path=selectedSeries?'/library/series/'+encodeURIComponent(selectedSeries.id)+'/seasons/'+encodeURIComponent(selectedSeason.id)+'/episodes?offset='+offset:
        '/library?type='+type+'&q='+encodeURIComponent(queries[type])+'&offset='+offset;
      const page=await api(path);
      if(token!==generation)return;
      items=Array.isArray(page.items)?page.items:[];limit=page.limit||36;hasNext=Boolean(page.next);total=Number.isInteger(page.total)?page.total:null;
    }catch(error){if(token===generation){items=[];hasNext=false;total=null;onError(error);}}
    finally{if(token===generation){busy(false);draw();}}
  }
  function fillSeasons(){
    seasonSelect.replaceChildren(...seasons.map(season=>{const option=el('option','',season.number===0?'Hors-série':season.title||'Saison '+season.number);option.value=season.id;return option;}));
    if(selectedSeason)seasonSelect.value=selectedSeason.id;
  }
  async function openSeries(item){
    selectedSeries=item;selectedSeason=null;seasons=[];items=[];offset=0;total=null;hasNext=false;
    const token=++generation;fillSeasons();busy(true);draw();
    try{
      const data=await api('/library/series/'+encodeURIComponent(item.id)+'/seasons');
      if(token!==generation)return;
      seasons=Array.isArray(data)?data:[];selectedSeason=seasons.find(s=>s.number!==0)||seasons[0]||null;fillSeasons();
      if(selectedSeason){await fetchPage();return;}
    }catch(error){if(token===generation)onError(error);}
    finally{if(token===generation){busy(false);draw();}}
  }
  function top(category){
    type=category;selectedSeries=null;selectedSeason=null;seasons=[];offset=catalogOffsets[type];hasNext=false;total=null;items=[];query.value=queries[type];return fetchPage();
  }
  $('catalogFilms').addEventListener('click',()=>{if(type!=='movies'||selectedSeries)void top('movies');});
  $('catalogSeries').addEventListener('click',()=>{if(type!=='series'||selectedSeries)void top('series');});
  $('backSeries').addEventListener('click',()=>void top('series'));
  form.addEventListener('submit',e=>{e.preventDefault();queries[type]=query.value.trim();offset=0;void fetchPage();});
  seasonSelect.addEventListener('change',()=>{const chosen=seasons.find(s=>s.id===seasonSelect.value);if(!chosen)return;selectedSeason=chosen;offset=0;hasNext=false;total=null;void fetchPage();});
  $('catalogPrevious').addEventListener('click',()=>{if(loading||offset===0)return;offset=Math.max(0,offset-limit);void fetchPage();});
  $('catalogNext').addEventListener('click',()=>{if(loading||!hasNext)return;offset+=limit;void fetchPage();});
  return {start:()=>top('movies'),refreshPermissions(){if(!loading)draw();},setCurrent(id){if(currentId===id)return;currentId=id;if(!loading)draw();}};
}
