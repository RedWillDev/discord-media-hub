export function episodeLabel(item){
  const n=Number.isInteger(item.number)?String(item.number).padStart(2,'0'):'—';
  return 'E'+n+(Number.isInteger(item.numberEnd)&&item.numberEnd>item.number?'–'+String(item.numberEnd).padStart(2,'0'):'');
}
function duration(seconds){if(!(seconds>0))return '';const min=Math.max(1,Math.round(seconds/60));return min>=60?Math.floor(min/60)+' h'+(min%60?' '+String(min%60).padStart(2,'0'):''):min+' min';}
export const artPath=(value,prefix='/api')=>typeof value==='string'&&/^\.\/art\/[A-Za-z0-9_-]{32}$/.test(value)?prefix+value.slice(1):null;
export function createLibraryExplorer({document,api,canControl,onSelect,onError,assetPrefix='/api',storage=null}){
  const $=id=>document.getElementById(id);
  const el=(tag,cls,text)=>{const node=document.createElement(tag);if(cls)node.className=cls;if(text!==undefined)node.textContent=text;return node;};
  const button=(cls,text,click)=>{const b=el('button',cls,text);b.type='button';b.addEventListener('click',click);return b;};
  const titleFor={all:'Tous les titres',movies:'Films',series:'Séries'};
  const tabs={home:'catalogHome',movies:'catalogFilms',series:'catalogSeries',saved:'catalogSaved'};
  let view='home',category='all',search='',genre='',sort='recent',offset=0,limit=36,total=null,next=false,items=[],loading=false,generation=0;
  let homeData=null,detail=null,previous=null,seasons=[],selectedSeason=null,episodeItems=[],currentId=null,selecting=false,actions=[],storageKey='mediahub.watchlist.v1.local',saved=new Set(),visible=true,dirty=false;
  const genreCache=new Map();
  let homeRender=null,detailRender=null;
  function setIdentity(id){
    storageKey='mediahub.watchlist.v1.'+(/^[0-9]{17,20}$/.test(id||'')?id:'local');
    try{const values=JSON.parse(storage?.getItem(storageKey)||'[]');saved=new Set(Array.isArray(values)?values.filter(id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(id)).slice(0,100):[]);}catch{saved=new Set();}
  }
  setIdentity(null);
  function toggleSaved(item){
    if(saved.has(item.id))saved.delete(item.id);
    else {if(saved.size>=100){onError(new Error('Ta liste contient déjà 100 titres.'));return;}saved.add(item.id);}
    try{storage?.setItem(storageKey,JSON.stringify([...saved]));}catch{/* Still usable in this session. */}
    if(view==='saved'&&!saved.has(item.id)){items=items.filter(i=>i.id!==item.id);total=items.length;draw();}
    else syncActions();
  }
  function syncActions(){
    for(const action of actions){
      if(action.kind==='save'){
        const active=saved.has(action.item.id);action.button.setAttribute('aria-pressed',String(active));action.button.textContent=action.compact?(active?'✓':'+'):(active?'✓ Dans ma liste':'+ Ma liste');action.button.title=active?'Retirer de ma liste':'Ajouter à ma liste';action.button.setAttribute('aria-label',(active?'Retirer de ma liste : ':'Ajouter à ma liste : ')+action.item.title);
      }else if(action.kind==='play'){
        action.button.disabled=!canControl()||selecting;
        if(!action.compact){action.button.textContent=action.item.id===currentId?'▶ Relancer la séance':'▶ Lancer la séance';action.button.title=canControl()?'Lancer dans le salon vocal':'Seul l’organisateur peut lancer une vidéo';}
      }else if(action.kind==='card'){
        action.button.classList.toggle('is-playing',action.item.id===currentId);
        if(action.item.id===currentId)action.button.setAttribute('aria-current','true');else action.button.removeAttribute?.('aria-current');
      }else if(action.kind==='permission')action.node.hidden=canControl();
    }
  }
  async function select(item){
    if(!canControl()||selecting)return;
    selecting=true;syncActions();
    try{await onSelect(item);}catch(error){onError(error);}finally{selecting=false;syncActions();}
  }
  function saveButton(item,compact=false){
    const b=button(compact?'rf-save-icon':'rf-button rf-button-subtle','+',()=>toggleSaved(item));
    actions.push({kind:'save',item,button:b,compact});return b;
  }
  function playButton(item,compact=false){
    const b=button(compact?'rf-play-icon':'rf-button rf-button-primary',compact?'▶':'▶ Lancer la séance',()=>void select(item));
    b.setAttribute('aria-label','Lire '+item.title);b.title='Lancer la séance';actions.push({kind:'play',item,button:b,compact});return b;
  }
  function meta(item,{includeType=false}={}){
    return [includeType?(item.type==='Series'?'Série':'Film'):null,item.year,item.type==='Series'&&item.count?item.count+' saison'+(item.count===1?'':'s'):duration(item.duration),item.certification,item.rating>0?'★ '+item.rating.toLocaleString('fr-FR')+'/10':null].filter(Boolean).join('  ·  ');
  }
  function artwork(item,path,cls,priority='low'){
    const frame=el('div',cls),fallback=el('span','rf-art-fallback',item.title);
    frame.append(fallback);
    const url=artPath(path,assetPrefix);
    if(url){const img=el('img');img.alt='';img.loading=priority==='high'?'eager':'lazy';img.decoding='async';img.fetchPriority=priority;img.addEventListener('error',()=>img.remove());img.src=url;frame.append(img);}
    return frame;
  }
  function card(item){
    const article=el('article','rf-card');
    const b=button('rf-card-link','',()=>void openDetail(item));b.dataset.mediaId=item.id;b.setAttribute('aria-label','Voir '+item.title);
    const frame=artwork(item,item.poster,'rf-poster');
    const info=el('div','rf-card-info');info.append(el('strong','rf-card-title',item.title),el('span','rf-meta',meta(item,{includeType:true})));
    b.append(frame,info);article.append(b,saveButton(item,true));
    if(item.type==='Movie')article.append(playButton(item,true));
    actions.push({kind:'card',item,button:b});return article;
  }
  function episodeCard(item){
    const article=el('article','rf-episode-card');
    const visual=artwork(item,item.thumbnail||item.poster,'rf-episode-art');
    const number=el('span','rf-episode-index',episodeLabel(item));visual.append(number);
    const info=el('div','rf-episode-info');info.append(el('strong','rf-card-title',item.title),el('span','rf-meta',duration(item.duration)));
    if(item.overview)info.append(el('p','rf-episode-overview',item.overview));
    const b=button('rf-episode-link','',()=>void select(item));b.dataset.mediaId=item.id;b.setAttribute('aria-label','Lire '+episodeLabel(item)+' '+item.title);b.append(visual,info);
    actions.push({kind:'play',item,button:b,compact:true},{kind:'card',item,button:b});
    article.append(b);return article;
  }
  function hero(item,{featured=false}={}){
    const wrapper=el('article','rf-hero '+(featured?'rf-featured':'rf-detail-hero'));
    if(!item){wrapper.classList.toggle('rf-hero-empty',true);const inner=el('div','rf-hero-content');inner.append(el('h2','rf-hero-title','Le cinéma, ensemble'),el('p','rf-hero-overview','Ta bibliothèque est prête à être explorée.'));wrapper.append(inner);return wrapper;}
    if(artPath(item.backdrop||item.poster,assetPrefix)){
      const picture=artwork(item,item.backdrop||item.poster,'rf-hero-art'+(!item.backdrop?' rf-hero-poster':''),'high');
      wrapper.append(picture,el('div','rf-hero-scrim'));
    }else wrapper.classList.toggle('rf-hero-no-art',true);
    const content=el('div','rf-hero-content');
    if(featured)content.append(el('p','rf-featured-label','À découvrir'));
    content.append(el('h2','rf-hero-title',item.title));
    const details=meta(item,{includeType:true});if(details)content.append(el('p','rf-hero-meta',details));
    if(item.genres?.length)content.append(el('p','rf-hero-genres',item.genres.slice(0,4).join('  /  ')));
    if(item.tagline&&!featured)content.append(el('p','rf-tagline',item.tagline));
    if(item.overview)content.append(el('p','rf-hero-overview',item.overview));
    const buttons=el('div','rf-hero-actions');
    if(item.type==='Movie')buttons.append(playButton(item));
    if(featured)buttons.append(button('rf-button '+(item.type==='Series'?'rf-button-primary':'rf-button-subtle'),item.type==='Series'?'Découvrir la série':'Plus d’infos',()=>void openDetail(item)));
    buttons.append(saveButton(item));
    content.append(buttons);
    if(!featured&&item.type==='Movie'){
      const permission=el('p','rf-meta','L’organisateur choisit la vidéo à diffuser.');actions.push({kind:'permission',node:permission});content.append(permission);
    }
    wrapper.append(content);return wrapper;
  }
  function row(section){
    const block=el('section','rf-row'),heading=el('div','rf-row-heading'),h=el('h2','',section.title),nav=el('div','rf-row-nav'),rail=el('div','rf-rail');
    rail.setAttribute('aria-label',section.title);rail.tabIndex=0;
    const move=direction=>rail.scrollBy?.({left:direction*Math.max(160,(rail.clientWidth||600)*.85),behavior:'auto'});
    const prev=button('rf-arrow','‹',()=>move(-1)),more=button('rf-arrow','›',()=>move(1));prev.setAttribute('aria-label','Défiler vers la gauche');more.setAttribute('aria-label','Défiler vers la droite');
    nav.append(button('rf-see-all','Tout afficher ›',()=>void openCatalog(section.type,{sort:section.sort,genre:section.genre||''})));
    if(section.items.length>3){prev.disabled=true;nav.append(prev,more);rail.addEventListener('scroll',()=>{prev.disabled=rail.scrollLeft<=1;more.disabled=rail.scrollLeft+rail.clientWidth>=rail.scrollWidth-1;},{passive:true});}
    heading.append(h,nav);rail.append(...section.items.map(card));block.append(heading,rail);return block;
  }
  function empty(message){return el('div','rf-empty',message);}
  function skeleton(){
    const group=el('div','rf-skeleton-grid');for(let i=0;i<6;i++)group.append(el('div','rf-skeleton'));return group;
  }
  function drawHome(){
    $('homeView').setAttribute('aria-busy',String(loading));
    if(homeData&&homeRender?.data===homeData){actions.push(...homeRender.actions);return;}
    $('homeHero').replaceChildren();$('homeGenres').replaceChildren();$('homeRows').replaceChildren();
    if(loading&&!homeData){$('homeHero').append(el('div','rf-hero-placeholder'));$('homeRows').append(skeleton());return;}
    if(!homeData){$('homeRows').append(empty('La bibliothèque est momentanément indisponible.'),button('rf-button rf-button-subtle','Réessayer',()=>void openHome(true)));return;}
    $('homeHero').append(hero(homeData.featured,{featured:true}));
    if(homeData.genres?.length){
      const section=el('section','rf-genre-section');section.append(el('h2','','Explorer par genre'));
      const rail=el('div','rf-genre-rail');for(const g of homeData.genres.slice(0,16))rail.append(button('rf-genre',g.name,()=>void openCatalog('all',{genre:g.id})));
      section.append(rail);$('homeGenres').append(section);
    }
    const rows=(Array.isArray(homeData.sections)?homeData.sections:[]).filter(s=>Array.isArray(s.items)&&s.items.length);
    $('homeRows').append(...rows.map(row));
    if(!rows.length)$('homeRows').append(empty('Aucun film ou série n’est disponible dans les bibliothèques autorisées.'));
    homeRender={data:homeData,actions:[...actions]};
  }
  function countText(values=items){return loading?'Chargement…':total===null?values.length+' titre'+(values.length===1?'':'s'):total+' titre'+(total===1?'':'s');}
  function drawGenres(){
    const data=genreCache.get(category)||[],select=$('genreSelect');
    const all=el('option','','Tous les genres');all.value='';
    select.replaceChildren(all,...data.map(g=>{const o=el('option','',g.name);o.value=g.id;return o;}));
    if(genre&&!data.some(g=>g.id===genre)){const g=homeData?.genres?.find(g=>g.id===genre);if(g){const o=el('option','',g.name);o.value=g.id;select.append(o);}}
    select.value=genre;select.disabled=!data.length&&!genre;
  }
  function drawResults(){
    const savedView=view==='saved',genreName=(genreCache.get(category)||homeData?.genres||[]).find(g=>g.id===genre)?.name;
    $('catalogHeading').textContent=savedView?'Ma liste':search?'Résultats pour « '+search+' »':genreName?(category==='all'?genreName:titleFor[category]+' · '+genreName):titleFor[category];
    $('catalogCount').textContent=savedView?(loading?'Chargement…':items.length+' titre'+(items.length===1?'':'s')+' sur cet appareil'):countText();
    $('catalogFilters').hidden=savedView;$('sortSelect').value=sort;drawGenres();
    const grid=$('movies');grid.setAttribute('aria-busy',String(loading));grid.replaceChildren();
    if(loading){grid.append(skeleton());return;}
    if(!items.length){grid.append(empty(savedView?'Enregistre des films ou des séries avec le bouton + pour les retrouver ici.':'Aucun titre ne correspond à cette recherche.'));return;}
    grid.append(...items.map(card));
  }
  function drawDetail(){
    if(detailRender?.item===detail)actions.push(...detailRender.actions);
    else { $('detailHero').replaceChildren(hero(detail));detailRender={item:detail,actions:[...actions]}; }
    $('seriesNavigation').hidden=detail.type!=='Series';
    if(detail.type!=='Series')return;
    const select=$('seasonSelect');select.replaceChildren(...seasons.map(season=>{const o=el('option','',season.number===0?'Hors-série':season.title||'Saison '+season.number);o.value=season.id;return o;}));select.value=selectedSeason?.id||'';select.disabled=loading||!seasons.length;
    $('episodeCount').textContent=loading?'Chargement…':total===null?'':total+' épisode'+(total===1?'':'s');
    const grid=$('episodes');grid.setAttribute('aria-busy',String(loading));grid.replaceChildren();
    if(loading){grid.append(skeleton());return;}
    if(!episodeItems.length){grid.append(empty(seasons.length?'Aucun épisode disponible.':'Aucune saison disponible.'));return;}
    grid.append(...episodeItems.map(episodeCard));
  }
  function draw(){
    if(!visible){dirty=true;return;}
    dirty=false;
    actions=[];
    $('homeView').hidden=view!=='home';$('resultsView').hidden=!['catalog','saved'].includes(view);$('detailView').hidden=view!=='detail';
    const active=view==='home'?'home':view==='saved'?'saved':view==='detail'?(detail.type==='Series'?'series':'movies'):category;
    for(const [name,id] of Object.entries(tabs)){const isActive=active===name;$(id).classList.toggle('active',isActive);$(id).setAttribute('aria-pressed',String(isActive));}
    $('movieQuery').value=search;
    if(view==='home')drawHome();else if(view==='detail')drawDetail();else drawResults();
    const paging=view==='catalog'||(view==='detail'&&detail.type==='Series'&&selectedSeason);
    $('catalogPagination').hidden=!paging||!(offset>0||next);
    $('catalogPrevious').disabled=loading||offset===0;$('catalogNext').disabled=loading||!next;$('pageNumber').textContent='Page '+(Math.floor(offset/limit)+1);
    syncActions();
  }
  function resetPage(){offset=0;limit=36;total=null;next=false;items=[];episodeItems=[];}
  function route(){return {view,category,search,genre,sort,offset};}
  function top(){document.defaultView?.scrollTo?.({top:0,behavior:'auto'});}
  async function openHome(force=false){
    view='home';category='all';search='';genre='';sort='recent';detail=null;resetPage();
    const token=++generation;loading=!homeData||force;draw();top();
    if(!loading)return;
    try{const data=await api('/library/home');if(token!==generation)return;homeData=data;if(Array.isArray(data.genres))genreCache.set('all',data.genres);}
    catch(error){if(token===generation)onError(error);}
    finally{if(token===generation){loading=false;draw();}}
  }
  async function getGenres(type){
    if(genreCache.has(type))return genreCache.get(type);
    const data=await api('/library/genres?type='+encodeURIComponent(type));
    const genres=Array.isArray(data)?data:[];genreCache.set(type,genres);return genres;
  }
  async function fetchPage(){
    const token=++generation;loading=true;draw();
    const currentCategory=category,selected=selectedSeason,item=detail;
    if(view==='catalog')void getGenres(currentCategory).then(()=>{if(token!==generation)return;if(visible)drawGenres();else dirty=true;}).catch(()=>{});
    try{
      const path=view==='detail'?'/library/series/'+encodeURIComponent(item.id)+'/seasons/'+encodeURIComponent(selected.id)+'/episodes?offset='+offset:
        '/library?type='+category+'&q='+encodeURIComponent(search)+'&offset='+offset+'&sort='+sort+'&genre='+encodeURIComponent(genre);
      const data=await api(path);if(token!==generation)return;
      const found=Array.isArray(data.items)?data.items:[];if(view==='detail')episodeItems=found;else items=found;
      limit=data.limit||36;next=Boolean(data.next);total=Number.isInteger(data.total)?data.total:null;
    }catch(error){if(token===generation){items=[];episodeItems=[];next=false;total=null;onError(error);}}
    finally{if(token===generation){loading=false;draw();}}
  }
  function openCatalog(type,{q='',genre:genreId='',sort:order='recent',offset:pageOffset=0}={}){
    view='catalog';category=type;search=q;genre=genreId;sort=order;detail=null;resetPage();offset=pageOffset;top();return fetchPage();
  }
  async function openSaved(){
    view='saved';category='all';search='';genre='';detail=null;resetPage();const token=++generation;loading=saved.size>0;draw();top();
    if(!loading)return;
    try{const data=await api('/library/saved?ids='+encodeURIComponent([...saved].reverse().join(',')));if(token===generation)items=Array.isArray(data)?data:[];}
    catch(error){if(token===generation)onError(error);}
    finally{if(token===generation){loading=false;draw();}}
  }
  async function openDetail(item){
    previous=route();view='detail';detail=item;search='';seasons=[];selectedSeason=null;resetPage();const token=++generation;loading=item.type==='Series';draw();top();
    if(!loading)return;
    try{const data=await api('/library/series/'+encodeURIComponent(item.id)+'/seasons');if(token!==generation)return;seasons=Array.isArray(data)?data:[];selectedSeason=seasons.find(s=>s.number!==0)||seasons[0]||null;if(selectedSeason){await fetchPage();return;}}
    catch(error){if(token===generation)onError(error);}
    finally{if(token===generation){loading=false;draw();}}
  }
  for(const [name,id] of Object.entries(tabs))$(id).addEventListener('click',()=>{if(name==='home')void openHome();else if(name==='saved')void openSaved();else void openCatalog(name);});
  $('movieForm').addEventListener('submit',e=>{e.preventDefault();const q=$('movieQuery').value.trim();const type=view==='catalog'?category:'all';void openCatalog(type,{q,sort:q?'title':'recent'});});
  $('genreSelect').addEventListener('change',()=>{genre=$('genreSelect').value;offset=0;void fetchPage();});
  $('sortSelect').addEventListener('change',()=>{sort=$('sortSelect').value;offset=0;void fetchPage();});
  $('backDetail').addEventListener('click',()=>{const p=previous;if(p?.view==='catalog')void openCatalog(p.category,{q:p.search,genre:p.genre,sort:p.sort,offset:p.offset});else if(p?.view==='saved')void openSaved();else void openHome();});
  $('seasonSelect').addEventListener('change',()=>{const chosen=seasons.find(s=>s.id===$('seasonSelect').value);if(!chosen)return;selectedSeason=chosen;offset=0;next=false;total=null;void fetchPage();});
  $('catalogPrevious').addEventListener('click',()=>{if(loading||offset===0)return;offset=Math.max(0,offset-limit);void fetchPage();top();});
  $('catalogNext').addEventListener('click',()=>{if(loading||!next)return;offset+=limit;void fetchPage();top();});
  return {start:()=>openHome(),setIdentity,setVisible(value){visible=value;if(value&&dirty)draw();},refreshPermissions:syncActions,setCurrent(id){if(currentId===id)return;currentId=id;syncActions();}};
}
