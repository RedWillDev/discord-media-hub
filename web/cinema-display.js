// A real fullscreen request is optional: Discord controls its outer iframe's permissions.
export function createCinemaDisplay({document,panel,button,background=[],onChange=()=>{}}) {
  let theater=false,pending=false;
  const saved=new Map();
  const nativeActive=()=>document.fullscreenElement===panel;
  const nativeAvailable=()=>document.fullscreenEnabled!==false&&typeof panel.requestFullscreen==='function'&&typeof document.exitFullscreen==='function';
  function update(){
    const expanded=theater||nativeActive();
    panel.classList.toggle('cinema-immersive',expanded);
    document.body.classList.toggle('cinema-expanded',expanded);
    button.textContent=expanded?'Réduire':nativeAvailable()?'Plein écran':'Agrandir';
    button.title=expanded?'Revenir au lecteur normal (Échap)':'Agrandir le lecteur vidéo';
    button.setAttribute('aria-pressed',String(expanded));
    onChange(expanded);
  }
  function setTheater(value){
    if(theater===value)return;
    theater=value;
    panel.classList.toggle('cinema-theater',value);
    for(const element of background.filter(Boolean)){
      if(value){saved.set(element,element.inert);element.inert=true;}
      else if(saved.has(element)){element.inert=saved.get(element);saved.delete(element);}
    }
    update();
  }
  async function exit(){
    if(theater)setTheater(false);
    if(nativeActive()){try{await document.exitFullscreen();}catch{}update();}
  }
  async function toggle(){
    if(pending)return;
    pending=true;
    try{
      if(theater||nativeActive()){await exit();return;}
      if(nativeAvailable()){
        try{await panel.requestFullscreen();if(nativeActive())return;}catch{/* Discord can reject without affecting playback. */}
      }
      setTheater(true);
    }finally{pending=false;update();}
  }
  const keydown=event=>{if(event.key==='Escape'&&theater){event.preventDefault();setTheater(false);button.focus?.();}};
  document.addEventListener('keydown',keydown);
  document.addEventListener('fullscreenchange',update);
  update();
  return {toggle,exit,isExpanded:()=>theater||nativeActive(),dispose(){void exit();document.removeEventListener('keydown',keydown);document.removeEventListener('fullscreenchange',update);}};
}
