// Only UI state changes here: the media element, source and playback are never modified.
export function createCinemaOverlay({document,panel,video,controls,settingsButton,keepVisible=()=>false,delay=3000,schedule=setTimeout,cancel=clearTimeout}){
  let expanded=false,hidden=false,hovering=false,pressing=false,keyboard=false,settings=false,timer=null;
  const disposers=[];
  function listen(target,name,handler,options){
    target.addEventListener(name,handler,options);
    disposers.push(()=>target.removeEventListener(name,handler,options));
  }
  function stopTimer(){if(timer!==null){cancel(timer);timer=null;}}
  function setHidden(value){
    if(hidden===value)return;
    hidden=value;
    panel.classList.toggle('cinema-idle',value);
  }
  function pinned(){
    const focus=document.activeElement;
    return !expanded||video.paused||video.ended||video.seeking||video.readyState<3||
      hovering||pressing||settings||keepVisible()||
      (controls.contains(focus)&&(keyboard||focus?.matches?.(':focus-visible')));
  }
  function sync(){
    if(pinned()){stopTimer();setHidden(false);return;}
    if(!hidden&&timer===null)timer=schedule(()=>{
      timer=null;
      if(!pinned())setHidden(true);
    },delay);
  }
  function activity(){
    if(!expanded)return;
    setHidden(false);stopTimer();sync();
  }
  function setSettings(value){
    settings=value;
    panel.classList.toggle('cinema-settings-open',value);
    settingsButton.setAttribute('aria-expanded',String(value));
    activity();
  }
  function setExpanded(value){
    if(expanded===value)return;
    expanded=value;
    hovering=false;pressing=false;keyboard=false;
    stopTimer();setHidden(false);
    if(!value)setSettings(false);
    sync();
  }
  function onPointer(event){
    if(!expanded)return;
    keyboard=false;
    hovering=event.pointerType!=='touch'&&controls.contains(event.target)&&!hidden;
    if(event.type==='pointermove'&&event.buttons===0)pressing=false;
    if(event.type==='pointerdown'&&controls.contains(event.target))pressing=true;
    activity();
  }
  function release(){if(pressing){pressing=false;activity();}}
  listen(panel,'pointermove',onPointer,{passive:true});
  listen(panel,'pointerdown',onPointer,{passive:true});
  listen(panel,'pointerleave',()=>{hovering=false;activity();},{passive:true});
  listen(document,'pointerup',release,{passive:true});
  listen(document,'pointercancel',()=>{hovering=false;release();sync();},{passive:true});
  if(document.defaultView)listen(document.defaultView,'blur',()=>{hovering=false;pressing=false;sync();});
  // Capture before the browser moves focus on Tab, even when the controls were hidden.
  listen(document,'keydown',()=>{if(expanded){keyboard=true;activity();}},true);
  listen(panel,'focusin',()=>activity());
  listen(panel,'focusout',()=>{if(expanded)queueMicrotask(sync);});
  listen(settingsButton,'click',()=>{if(expanded)setSettings(!settings);});
  for(const name of ['playing','play','pause','ended','waiting','canplay','seeking','seeked','emptied','error'])listen(video,name,sync);
  return {setExpanded,sync,activity,dispose(){setExpanded(false);stopTimer();for(const dispose of disposers)dispose();}};
}
