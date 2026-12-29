// Attempt normal playback first, respect browser policies and preserve intentional mute choices.
export function createAutoPlayback({video,shouldPlay,onChange=()=>{},preferredMuted=false}) {
  let desiredMuted=Boolean(preferredMuted),autoMuted=false,blocked=false,pending=null,generation=0;
  video.muted=desiredMuted;
  const state=()=>({blocked,autoMuted,preferredMuted:desiredMuted});
  const notify=()=>onChange(state());
  function setMuted(value){desiredMuted=Boolean(value);autoMuted=false;video.muted=desiredMuted;notify();}
  function reset(){generation++;pending=null;blocked=false;autoMuted=false;video.muted=desiredMuted;notify();}
  function pause(){
    if(pending||!video.paused){generation++;pending=null;video.pause();}
  }
  function start({gesture=false}={}){
    if(!shouldPlay()||video.ended)return Promise.resolve(false);
    if(blocked&&!gesture)return Promise.resolve(false);
    if(pending&&!gesture)return pending;
    if(!video.paused&&!gesture)return Promise.resolve(true);
    if(gesture)blocked=false;
    const gen=++generation;
    const current=()=>gen===generation&&shouldPlay();
    const promise=(async()=>{
      try{await video.play();if(!current())return false;blocked=false;notify();return true;}
      catch(error){
        if(!current())return false;
        if(error?.name!=='NotAllowedError'){notify();return false;}
        if(!video.muted){
          autoMuted=!desiredMuted;video.muted=true;
          try{await video.play();if(!current())return false;blocked=false;notify();return true;}
          catch(second){if(!current())return false;if(second?.name!=='NotAllowedError'){notify();return false;}}
        }
        blocked=true;notify();return false;
      }
    })();
    pending=promise;
    void promise.finally(()=>{if(pending===promise)pending=null;});
    return promise;
  }
  // Called directly from a click/tap; never attempt to bypass the iframe permission policy.
  function restoreSound(){setMuted(false);return start({gesture:true});}
  return {state,start,pause,reset,setMuted,restoreSound};
}
