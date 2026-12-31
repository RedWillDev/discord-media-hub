import {icon,setIcon} from './icons.js';
const labels={home:'Accueil',albums:'Albums',artists:'Artistes',playlists:'Playlists',songs:'Titres',search:'Recherche'};
const path='/music/library';
const fmt=value=>{let t=Math.floor(Math.max(0,Number(value)||0));return Math.floor(t/60)+':'+String(t%60).padStart(2,'0');};
export function musicArtPath(value,prefix){
  return typeof value==='string'&&/^\.\/art\/[A-Za-z0-9_-]{32}$/.test(value)?prefix+value.slice(1):null;
}
export function createMusicExplorer({document,api,assetPrefix,onError,refreshState,scrollTop=()=>{}}){
  const $=id=>document.getElementById(id);
  const el=(tag,cls,text)=>{const node=document.createElement(tag);if(cls)node.className=cls;if(text!==undefined)node.textContent=text;return node;};
  const btn=(text,cls,action)=>{const b=el('button',cls,text);b.type='button';b.addEventListener('click',action);return b;};
  const content=$('rdContent');
  const iconButton=(name,label,cls,action)=>{const b=btn('',cls,action);setIcon(document,b,name,label);return b;};
  const actionButton=(name,label,cls,action)=>{const b=btn('',cls,action);b.append(icon(document,name),el('span','',label));return b;};
  let view={type:'home'},trail=[],generation=0,started=false,visible=false,genres=[],state={current:null,queue:[],status:'idle',queueCount:0,position:0,repeat:'off',hasPrevious:false},currentKey,queueKey,queueOpen=false,busy=false,noticeTimer;
  const setText=(node,value)=>{if(node.textContent!==value)node.textContent=value;};
  function art(item,shape=''){
    const shell=el('span','rd-art '+shape),fallback=el('span','rd-art-fallback');fallback.setAttribute('aria-hidden','true');fallback.append(icon(document,item?.kind==='artist'?'person':item?.kind==='album'?'disc':'music'));shell.append(fallback);
    const url=musicArtPath(item?.art,assetPrefix);
    if(url){const img=el('img');img.alt='';img.loading='lazy';img.decoding='async';img.addEventListener('error',()=>img.remove(),{once:true});img.src=url;shell.append(img);}
    return shell;
  }
  function notify(message){
    clearTimeout(noticeTimer);$('rdNotice').textContent=message;$('rdNotice').hidden=false;
    noticeTimer=setTimeout(()=>{$('rdNotice').hidden=true;},5000);
  }
  async function add(item,button,mode='append',shuffle=false){
    if(busy||button?.disabled)return;
    busy=true;updateState(state);if(button)button.disabled=true;
    try{
      const data=await api('/music/add',{kind:item.kind,id:item.id,mode,...(shuffle?{shuffle:true}:{})});
      notify(mode==='now'?'Lecture lancée.':mode==='next'?'Ajouté juste après le morceau en cours.':data.count===1?'Titre ajouté à la file.':data.count+' titres ajoutés à la file.');
      await refreshState(true);
    }catch(e){notify(e.message||'Impossible de lancer la lecture.');onError(e);}
    finally{busy=false;if(button)button.disabled=false;updateState(state);}
  }
  function play(item,button){
    if(item.kind==='song'&&state.current?.id===item.id){
      if(state.status==='playing')return command('pause');
      if(['paused','autopaused'].includes(state.status))return command('resume');
      if(state.status==='buffering')return;
    }
    return add(item,button,'now');
  }
  function menu(title,actions){
    const dialog=$('rdActions');$('rdActionTitle').textContent=title;
    $('rdActionList').replaceChildren(...actions.map(([glyph,label,action])=>actionButton(glyph,label,'rd-menu-action',()=>{dialog.close();void action();})));
    if(!dialog.open)dialog.showModal();
  }
  function itemMenu(item){
    menu(item.title,[['nextQueue','Écouter ensuite',()=>add(item,null,'next')],['addQueue','Ajouter à la file',()=>add(item,null,'append')],...(item.kind!=='song'?[['shuffle','Lire en aléatoire',()=>add(item,null,'now',true)]]:[])]);
  }
  function detail(item){go({type:'detail',item,offset:0},true);}
  function card(item){
    const card=el('article','rd-card'),open=btn('', 'rd-card-open',()=>detail(item));
    const info=el('span','rd-card-info');
    info.append(el('strong','rd-card-title',item.title),el('span','rd-card-meta',item.kind==='artist'?item.count+' albums':item.kind==='playlist'?item.count+' titres':[item.artist,item.year].filter(Boolean).join(' · ')||'Album'));
    open.append(art(item,item.kind==='artist'?'rd-round':''),info);
    open.setAttribute('aria-label','Voir '+item.title);
    card.append(open);
    if(item.kind!=='artist'){
      const b=iconButton('play','Lire '+item.title,'rd-card-add',()=>play(item,b)),more=iconButton('more','Options pour '+item.title,'rd-card-more',()=>itemMenu(item));card.append(b,more);
    }
    return card;
  }
  function section(title,items,type,{rail=false,more=null}={}){
    const node=el('section','rd-section'),head=el('div','rd-section-head');head.append(el('h2','',title));
    const grid=el('div',rail?'rd-rail':'rd-card-grid'),nav=el('div','rd-row-nav');
    if(more)nav.append(btn('Tout afficher ›','rd-link',()=>go(more)));
    if(rail){
      grid.setAttribute('aria-label',title);grid.tabIndex=0;
      if(items.length>3){
        const move=direction=>grid.scrollBy?.({left:direction*Math.max(160,(grid.clientWidth||600)*.85),behavior:'auto'});
        const prev=iconButton('left','Défiler vers la gauche','rd-arrow',()=>move(-1)),next=iconButton('right','Défiler vers la droite','rd-arrow',()=>move(1));
        prev.setAttribute('aria-label','Défiler vers la gauche');next.setAttribute('aria-label','Défiler vers la droite');prev.disabled=true;
        grid.addEventListener('scroll',()=>{prev.disabled=grid.scrollLeft<=1;next.disabled=grid.scrollLeft+grid.clientWidth>=grid.scrollWidth-1;},{passive:true});
        nav.append(prev,next);
      }
    }
    if(more||rail&&items.length>3)head.append(nav);
    items.forEach(item=>grid.append(card(item)));node.append(head,items.length?grid:el('p','rd-empty','Aucun résultat.'));return node;
  }
  function trackRows(items,{offset=0,numbered=false}={}){
    const list=el('div','rd-tracks');
    if(!items.length){list.append(el('p','rd-empty','Aucun titre.'));return list;}
    const header=el('div','rd-track-row rd-track-header');header.append(el('span','','#'),el('span','','Titre'),el('span','rd-track-album','Album'),el('span','','Durée'),el('span','',''));list.append(header);
    items.forEach((item,i)=>{
      const row=el('div','rd-track-row');row.dataset.songId=item.id;
      const identity=el('div','rd-track-identity'),copy=el('div','rd-track-copy');
      copy.append(el('strong','',item.title),el('span','',item.artist||'Artiste inconnu'));identity.append(art(item),copy);
      const playButton=iconButton('play','Lire '+item.title,'rd-track-add',()=>play(item,playButton));playButton.dataset.songTitle=item.title;
      const actions=el('div','rd-track-actions');actions.append(playButton,iconButton('more','Options pour '+item.title,'rd-track-more',()=>itemMenu(item)));
      row.append(el('span','rd-track-nr',String(numbered&&item.track?item.disc>1?item.disc+'.'+item.track:item.track:offset+i+1)),identity,el('span','rd-track-album',item.album),el('span','rd-track-time',fmt(item.duration)),actions);list.append(row);
    });
    return list;
  }
  function markPlaying(){for(const row of content.querySelectorAll('[data-song-id]')){
    const active=row.dataset.songId===state.current?.id;row.classList.toggle('rd-is-playing',active);
    const button=row.querySelector?.('.rd-track-add');if(!button)continue;
    const playing=active&&state.status==='playing';
    setIcon(document,button,playing?'pause':'play',playing?'Mettre en pause '+button.dataset.songTitle:active&&['paused','autopaused'].includes(state.status)?'Reprendre '+button.dataset.songTitle:'Lire '+button.dataset.songTitle);
    button.disabled=busy||active&&state.status==='buffering';
  }}
  function pagination(data){
    const box=el('div','rd-pagination');
    const prev=btn('‹ Précédent','rd-button rd-subtle',()=>go({...view,offset:Math.max(0,data.offset-data.limit)},false,false));prev.disabled=data.offset===0;
    const next=btn('Suivant ›','rd-button rd-subtle',()=>go({...view,offset:data.offset+data.limit},false,false));next.disabled=!data.hasMore;
    box.append(prev,el('span','rd-muted','Page '+(Math.floor(data.offset/data.limit)+1)),next);return box;
  }
  function filterBar(){
    const filters=el('div','rd-filters');
    if(['albums','songs'].includes(view.type)&&!view.q){
      const label=el('label','','Genre'),select=el('select');let choices=[{name:'Tous les genres',value:''},...genres.map(g=>({name:g.name,value:g.name}))];
      if(view.genre&&!choices.some(c=>c.value===view.genre))choices.push({name:view.genre,value:view.genre});
      for(const choice of choices){const option=el('option','',choice.name);option.value=choice.value;select.append(option);}
      select.value=view.genre||'';select.addEventListener('change',()=>go({...view,genre:select.value,offset:0},false,false));label.append(select);filters.append(label);
      if(view.type==='albums'&&!view.genre){const sortLabel=el('label','','Tri'),sort=el('select');for(const [value,name] of [['newest','Derniers ajouts'],['alphabeticalByName','Titre A–Z'],['alphabeticalByArtist','Artiste A–Z'],['recent','Écoutés récemment'],['frequent','Les plus écoutés']]){const opt=el('option','',name);opt.value=value;sort.append(opt);}sort.value=view.sort||'newest';sort.addEventListener('change',()=>go({...view,sort:sort.value,offset:0},false,false));sortLabel.append(sort);filters.append(sortLabel);}
    }
    return filters;
  }
  function home(data){
    genres=data.genres||[];
    const nodes=[],feature=data.newest[0]||data.discover[0];
    const hero=el('div','rd-hero'),copy=el('div','rd-hero-copy');copy.append(el('p','rd-kicker','À DÉCOUVRIR'),el('h2','',feature?.title||'Ta musique, ensemble'),el('p','rd-hero-description',feature?[feature.artist,feature.year,feature.count+' titres'].filter(Boolean).join(' · '):(state.personal?'Choisis un titre pour lancer la lecture personnelle.':'Choisis un titre pour lancer la musique dans le vocal.')));
    if(feature){const actions=el('div','rd-hero-actions'),play=actionButton('play','Lire l’album','rd-button rd-primary',()=>add(feature,play,'now'));actions.append(play,btn('Voir l’album','rd-button rd-subtle',()=>detail(feature)));copy.append(actions);hero.append(copy,art(feature,'rd-hero-art'));}else hero.append(copy);
    nodes.push(hero);
    if(data.partial)nodes.push(el('p','rd-muted','Certaines sections sont temporairement indisponibles.'));
    if(data.newest.length)nodes.push(section('Derniers ajouts',data.newest,'albums',{rail:true,more:{type:'albums',sort:'newest'}}));
    if(genres.length){const genresSection=el('section','rd-section'),grid=el('div','rd-genres');genresSection.append(el('h2','','Explorer par genre'));genres.slice(0,16).forEach(g=>grid.append(btn(g.name,'rd-genre',()=>go({type:'albums',genre:g.name,offset:0}))));genresSection.append(grid);nodes.push(genresSection);}
    if(data.discover.length)nodes.push(section('Redécouvrir la bibliothèque',data.discover,'albums',{rail:true,more:{type:'albums',sort:'alphabeticalByName'}}));
    if(data.playlists.length)nodes.push(section('Playlists',data.playlists,'playlists',{rail:true,more:{type:'playlists'}}));
    content.replaceChildren(...nodes);
  }
  function search(data){
    const parts=[el('h2','rd-page-title','Résultats pour « '+view.q+' »')];
    const groups=[['Artistes','artists',data.artists],['Albums','albums',data.albums],['Playlists','playlists',data.playlists]];
    for(const [title,type,items] of groups)if(items.length)parts.push(section(title,items,type,{rail:true,more:{type,q:view.q,offset:0}}));
    if(data.songs.length){const head=el('div','rd-section-head');head.append(el('h2','','Titres'),btn('Tous les titres ›','rd-link',()=>go({type:'songs',q:view.q,offset:0})));parts.push(head,trackRows(data.songs));}
    if(parts.length===1)parts.push(el('p','rd-empty','Aucun résultat. Essaie une autre recherche.'));
    content.replaceChildren(...parts);
  }
  function catalog(data){
    const head=el('div','rd-catalog-heading');head.append(el('h2','rd-page-title',labels[view.type]+(view.q?' · '+view.q:view.genre?' · '+view.genre:'')),filterBar());
    const body=view.type==='songs'?trackRows(data.items,{offset:data.offset}):section('',data.items,view.type);
    if(view.type!=='songs')body.firstChild.remove();
    content.replaceChildren(head,body,pagination(data));
  }
  function showDetail(data){
    const item=data.item,header=el('div','rd-detail-hero'),info=el('div','rd-detail-info');
    const meta=[item.artist,item.year,item.genre,data.total+(item.kind==='artist'?' albums':' titres'),item.duration?Math.round(item.duration/60)+' min':''].filter(Boolean).join(' · ');
    info.append(el('p','rd-kicker',{album:'ALBUM',artist:'ARTISTE',playlist:'PLAYLIST'}[item.kind]),el('h2','',item.title),el('p','rd-muted',meta));if(item.description)info.append(el('p','rd-muted',item.description));
    if(item.kind!=='artist'){
      const actions=el('div','rd-hero-actions'),play=actionButton('play','Tout lire','rd-button rd-primary',()=>add(item,play,'now')),shuffle=actionButton('shuffle','Lire en aléatoire','rd-button rd-subtle',()=>add(item,shuffle,'now',true)),more=iconButton('more','Options pour '+item.title,'rd-icon',()=>itemMenu(item));
      play.disabled=shuffle.disabled=more.disabled=data.total===0||data.total>100;actions.append(play,shuffle,more);info.append(actions);
      if(data.total>100)info.append(el('p','rd-muted','Plus de 100 titres : lance ou ajoute les titres individuellement.'));
    }
    header.append(art(item,item.kind==='artist'?'rd-round':''),info);
    const body=item.kind==='artist'?section('Albums',data.items,'albums'):trackRows(data.items,{offset:data.offset,numbered:item.kind==='album'});
    content.replaceChildren(btn('‹ Retour','rd-link rd-back',()=>{const previous=trail.pop()||{type:'home'};go(previous,false,false);}),header,body,pagination(data));
  }
  async function load(){
    const run=++generation,selected=view;content.setAttribute('aria-busy','true');content.replaceChildren(el('p','rd-loading','Chargement de la bibliothèque…'));
    try{
      let data;
      if(selected.type==='home')data=await api(path+'/home');
      else if(selected.type==='detail')data=await api(path+'/'+encodeURIComponent(selected.item.kind)+'/'+encodeURIComponent(selected.item.id)+'?offset='+(selected.offset||0));
      else{
        const query=new URLSearchParams({type:selected.type,q:selected.q||'',offset:String(selected.offset||0),genre:selected.genre||'',sort:selected.sort||'newest'});
        data=await api(path+'?'+query);
      }
      if(run!==generation)return;
      if(selected.type==='home')home(data);else if(selected.type==='search')search(data);else if(selected.type==='detail')showDetail(data);else catalog(data);
      markPlaying();
    }catch(error){if(run===generation){content.replaceChildren(el('p','rd-empty','Impossible de charger cette section.'),btn('Réessayer','rd-button rd-subtle',()=>load()));onError(error);}}
    finally{if(run===generation)content.setAttribute('aria-busy','false');}
  }
  function go(next,push=false,reset=true){
    if(push)trail.push(view);else if(reset)trail=[];
    view={offset:0,...next};
    for(const button of document.querySelectorAll('[data-rd-view]')){const active=button.dataset.rdView===view.type;button.classList.toggle('active',active);if(active)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');}
    $('rdQuery').value=view.q||'';if(visible)scrollTop();void load();
  }
  function toggleQueue(open){queueOpen=open;$('rdQueuePanel').hidden=!open;$('rdToggleQueue').setAttribute('aria-expanded',String(open));(open?$('rdCloseQueue'):$('rdToggleQueue')).focus?.({preventScroll:true});}
  function queueMenu(item,i){
    menu(item.title,[['play','Lire maintenant',()=>command('queue_play',{queueId:item.queueId})],...(i>0?[['nextQueue','Écouter ensuite',()=>command('queue_next',{queueId:item.queueId})],['up','Monter dans la file',()=>command('queue_up',{queueId:item.queueId})]]:[]),...(i<state.queue.length-1?[['down','Descendre dans la file',()=>command('queue_down',{queueId:item.queueId})]]:[]),['trash','Retirer de la file',()=>command('queue_remove',{queueId:item.queueId})]]);
  }
  function updateState(next){
    state=next;
    const key=JSON.stringify(next.current);
    if(key!==currentKey){
      currentKey=key;const item=next.current;
      $('rdDockArt').replaceChildren(art(item));$('rdNowArt').replaceChildren(art(item));
      for(const name of ['rdDockTitle','rdNowTitle'])setText($(name),item?.title||'Aucun titre');
      setText($('rdDockArtist'),item?.artist||(next.personal?'Écoute personnelle':'Musique dans le vocal'));$('rdDockTitle').title=item?.title||'';$('rdDockArtist').title=item?.artist||'';setText($('rdNowArtist'),item?[item.artist,item.album].filter(Boolean).join(' · '):'Choisis un morceau depuis la bibliothèque.');
    }
    markPlaying();
    const nextQueue=JSON.stringify(next.queue);
    if(nextQueue!==queueKey){
      queueKey=nextQueue;
      $('rdQueue').replaceChildren(...next.queue.map((item,i)=>{
        const li=el('li','rd-queue-item'),copy=el('div','rd-track-copy');copy.append(el('strong','',item.title),el('span','',item.artist));
        const actions=el('div','rd-queue-actions');
        const b=iconButton('play','Lire '+item.title+' maintenant','rd-queue-play',()=>command('queue_play',{queueId:item.queueId})),more=iconButton('more','Options pour '+item.title,'rd-track-more',()=>queueMenu(item,i));
        b.disabled=more.disabled=!item.queueId;actions.append(b,more);
        li.append(art(item),copy,el('span','rd-muted',fmt(item.duration)),actions);return li;
      }));
      if(!next.queue.length)$('rdQueue').append(el('li','rd-empty','La file est vide.'));
    }
    setText($('rdQueueCount'),next.queueCount+' titre'+(next.queueCount===1?'':'s'));setText($('rdDockCount'),String(next.queueCount));$('rdToggleQueue').setAttribute('aria-label','File d’attente : '+next.queueCount+' titre'+(next.queueCount===1?'':'s'));
    const duration=next.current?.duration||0,time=duration?Math.min(next.position,duration):next.position;
    $('rdProgress').max=duration||1;$('rdProgress').value=duration?time:0;setText($('rdElapsed'),fmt(time));setText($('rdDuration'),fmt(duration));
    const paused=['paused','autopaused'].includes(next.status),playing=next.status==='playing',repeat=next.repeat||'off';
    setText($('rdStatus'),playing?(next.personal?'Lecture privée':'Dans le vocal'):next.failed?'Audio indisponible':paused?'En pause':next.status==='buffering'?'Préparation…':'En attente');
    if($('rdQueueKicker'))setText($('rdQueueKicker'),next.personal?'LECTURE PRIVÉE':'SALON VOCAL');
    $('rdDock')?.setAttribute('aria-label',next.personal?'Lecteur personnel':'Lecteur du salon vocal');
    if($('rdPersonalSeek')){
      $('rdProgress').hidden=!!next.personal;$('rdPersonalSeek').hidden=!next.personal;
      $('rdPersonalSeek').max=duration||1;$('rdPersonalSeek').value=duration?time:0;$('rdPersonalSeek').disabled=!next.seekable;
    }
    if($('rdPersonalVolumeWrap'))$('rdPersonalVolumeWrap').hidden=!next.personal;
    setIcon(document,$('rdStop'),'stop',next.personal?'Arrêter la lecture':'Arrêter et quitter le vocal');
    setIcon(document,$('rdPlay'),playing?'pause':'play',playing?'Pause':'Reprendre');
    setIcon(document,$('rdRepeat'),repeat==='one'?'repeatOne':'repeat',repeat==='one'?'Répétition : titre':repeat==='all'?'Répétition : file':'Répétition désactivée');
    $('rdRepeat').setAttribute('aria-pressed',String(repeat!=='off'));
    $('rdPlay').disabled=busy||!next.current||!['playing','paused','autopaused'].includes(next.status);
    $('rdPrevious').disabled=busy||(!next.current&&!next.hasPrevious);
    $('rdSkip').disabled=busy||!next.current;$('rdStop').disabled=busy||(!next.current&&!next.queueCount&&!next.hasPrevious);
    $('rdRepeat').disabled=busy||!next.current&&!next.queueCount&&!next.hasPrevious;
    $('rdShuffle').disabled=busy||next.queueCount<2;
    $('rdClear').disabled=busy||!next.queueCount;
  }
  async function command(action,options={}){
    if(busy)return;busy=true;updateState(state);
    try{await api('/music/control',{action,...options});await refreshState(true);}catch(e){notify(e.message||'Commande impossible.');onError(e);}
    finally{busy=false;updateState(state);}
  }
  for(const button of document.querySelectorAll('[data-rd-view]'))button.addEventListener('click',()=>go({type:button.dataset.rdView}));
  $('rdSearch').addEventListener('submit',e=>{e.preventDefault();const q=$('rdQuery').value.trim();go(q?{type:'search',q}:{type:'home'});});
  $('rdToggleQueue').addEventListener('click',()=>toggleQueue(!queueOpen));$('rdCloseQueue').addEventListener('click',()=>toggleQueue(false));
  $('rdQueuePanel').addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();toggleQueue(false);}});
  $('rdPlay').addEventListener('click',()=>command(['paused','autopaused'].includes(state.status)?'resume':'pause'));$('rdSkip').addEventListener('click',()=>command('skip'));$('rdStop').addEventListener('click',()=>command('stop'));
  $('rdPrevious').addEventListener('click',()=>command('previous'));$('rdShuffle').addEventListener('click',()=>command('shuffle'));
  $('rdRepeat').addEventListener('click',()=>command('repeat',{mode:({off:'all',all:'one',one:'off'})[state.repeat||'off']}));
  $('rdClear').addEventListener('click',()=>menu('Vider la file d’attente ?',[['trash','Vider les titres à venir',()=>command('clear')]]));
  $('rdActionClose').addEventListener('click',()=>$('rdActions').close());
  for(const [id,glyph,label] of [['rdStop','stop','Arrêter et quitter le vocal'],['rdPrevious','previous','Précédent / recommencer le titre'],['rdPlay','play','Lecture'],['rdSkip','next','Titre suivant'],['rdShuffle','shuffle','Mélanger la file'],['rdRepeat','repeat','Répétition désactivée'],['rdCloseQueue','close','Fermer la file'],['rdClear','trash','Vider la file'],['rdActionClose','close','Fermer les options']])setIcon(document,$(id),glyph,label);
  $('rdToggleQueue').prepend?.(icon(document,'queue'));
  return {start(){if(!started){started=true;go({type:'home'});}},setVisible(value){visible=value;},updateState};
}
