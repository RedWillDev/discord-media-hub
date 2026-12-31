// The audio element only accepts opaque relative references returned by our
// authenticated API. A user-installed Activity never joins a Discord call.
export function personalAudioUrl(value,prefix){
  return typeof value==='string'&&/^\.\/audio\/[A-Za-z0-9_-]{32}$/.test(value)?prefix+value.slice(1):null;
}
export function createPersonalAudio({audio,assetPrefix,onState,onEvent,onError=()=>{}}){
  let state=null,key=null,blocked=false,pending=false,playPromise=null,generation=0;
  const report=()=>{
    if(!state)return;
    const time=Number.isFinite(audio.currentTime)?Math.max(0,audio.currentTime):0;
    const duration=Number.isFinite(audio.duration)&&audio.duration>0?audio.duration:state.current?.duration||0;
    const desired=state.status;
    const status=!state.current?'idle':blocked?'autopaused':desired==='paused'?'paused':audio.paused||audio.readyState<2?'buffering':'playing';
    onState({...state,personal:true,current:state.current?{...state.current,duration}:null,position:key?time:0,status,seekable:!!key&&audio.seekable?.length>0});
  };
  function unload(){
    generation++;key=null;playPromise=null;blocked=false;pending=false;
    audio.pause();audio.removeAttribute('src');audio.load();
  }
  async function play(){
    if(!key||playPromise||pending)return;
    const gen=generation;
    try{
      const p=Promise.resolve(audio.play());playPromise=p;await p;
      if(gen===generation)blocked=false;
    }catch(error){
      if(gen!==generation)return;
      if(error?.name==='NotAllowedError'){blocked=true;report();}
      else if(error?.name!=='AbortError'&&!pending)void event('failed');
    }finally{if(gen===generation){playPromise=null;report();}}
  }
  async function event(action){
    if(!key||pending)return;
    const id=key,gen=generation;pending=true;
    try{await onEvent(action,id);}
    catch(e){if(gen===generation){blocked=true;onError(e);report();}}
    finally{if(gen===generation)pending=false;}
  }
  for(const name of ['timeupdate','durationchange','playing','pause','waiting','canplay','loadedmetadata','progress'])audio.addEventListener(name,report);
  audio.addEventListener('ended',()=>void event('ended'));
  audio.addEventListener('error',()=>{if(key&&audio.error)void event('failed');});
  return {
    apply(next){
      if(!next?.personal){this.clear();return;}
      const previousStatus=state?.status;
      state=next;
      const url=personalAudioUrl(next.stream,assetPrefix);
      if(!url||!next.playbackId){
        if(key)unload();
        report();return;
      }
      if(key!==next.playbackId){
        unload();key=next.playbackId;audio.src=url;audio.load();
        if(next.status==='playing')void play();
      }else if(next.status==='paused'){audio.pause();blocked=false;}
      else if(next.status==='playing'&&previousStatus==='paused'){blocked=false;void play();}
      else if(next.status==='playing'&&!blocked&&!pending&&audio.paused&&!audio.ended)void play();
      report();
    },
    resumeGesture(){blocked=false;if(key)void play();},
    pauseGesture(){audio.pause();},
    seek(position){if(key&&Number.isFinite(position)&&audio.seekable?.length){try{audio.currentTime=Math.max(0,position);}catch{}}report();},
    volume(value){if(Number.isFinite(value))audio.volume=Math.max(0,Math.min(1,value));},
    position(){return Number.isFinite(audio.currentTime)?audio.currentTime:0;},
    hasTrack(){return !!state?.current;},
    clear(){state=null;if(key)unload();}
  };
}
