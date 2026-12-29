export function containsTime(ranges,time,margin=0){
  if(!ranges||!Number.isFinite(time))return false;
  for(let i=0;i<ranges.length;i++)if(time>=ranges.start(i)&&time+margin<=ranges.end(i))return true;
  return false;
}
export function bufferAhead(video){
  const t=video.currentTime;
  for(let i=0;i<video.buffered.length;i++)if(t>=video.buffered.start(i)&&t<=video.buffered.end(i))return Math.max(0,video.buffered.end(i)-t);
  return 0;
}
// A deliberate user seek or initial join is different from ordinary clock drift.
// Never discard a playable buffer repeatedly just because the remote clock advances.
export function createPlaybackSync(video,{clock=()=>performance.now()}={}){
  let seekVersion=null,lastJump=-Infinity,jumps=0,drift=0,initialized=false,lastPlaying=false;
  function reset(){seekVersion=null;initialized=false;lastJump=-Infinity;jumps=0;drift=0;lastPlaying=false;rate(1);}
  function rate(value){if(video.playbackRate!==value)video.playbackRate=value;}
  function jump(target){try{video.currentTime=target;lastJump=clock();jumps++;rate(1);return true;}catch{return false;}}
  function update(state,{scrubbing=false}={}){
    if(video.readyState<1||scrubbing||!Number.isFinite(state.position))return;
    const target=Math.max(0,Math.min(state.position,Number.isFinite(video.duration)?video.duration:Infinity));
    drift=target-video.currentTime;
    const deliberate=!initialized||state.seekVersion!==seekVersion;
    if(deliberate){
      if(Math.abs(drift)>.45&&!jump(target))return;
      seekVersion=state.seekVersion;initialized=true;lastPlaying=state.playing;return;
    }
    const pausedNow=!state.playing&&lastPlaying;
    lastPlaying=state.playing;
    if(!state.playing){
      rate(1);
      if(pausedNow&&Math.abs(drift)>.8&&!video.seeking&&containsTime(video.buffered,target))jump(target);
      return;
    }
    if(video.seeking||video.readyState<3||video.paused){rate(1);return;}
    // Large buffered corrections are safe, but do not reset a starved decoder or start a new transcode.
    if(Math.abs(drift)>5&&clock()-lastJump>10000&&containsTime(video.buffered,target,.5)){jump(target);return;}
    if(bufferAhead(video)<2){rate(1);return;}
    rate(drift>1?1.04:drift< -1?.96:1);
  }
  return {reset,update,stats:()=>({jumps,drift})};
}
