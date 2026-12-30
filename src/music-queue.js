import {randomBytes,randomInt} from 'node:crypto';

const MAX_QUEUE=200,MAX_HISTORY=100;
const error=(message,status=400)=>Object.assign(new Error(message),{status});
export const queueId=value=>typeof value==='string'&&/^[a-f0-9]{24}$/.test(value);
const entry=track=>({...track,queueId:randomBytes(12).toString('hex')});
export const validMode=mode=>['append','next','now'].includes(mode);
export const validRepeat=mode=>['off','all','one'].includes(mode);
export function musicQueue(){return {queue:[],history:[],current:null,repeat:'off'};}
export function shuffleTracks(tracks,random=randomInt){for(let i=tracks.length-1;i>0;i--){const j=random(i+1);[tracks[i],tracks[j]]=[tracks[j],tracks[i]];}return tracks;}
function remember(m,track){if(!track)return;m.history.push(track);if(m.history.length>MAX_HISTORY)m.history.shift();}
// Tracks have an opaque per-entry ID, so concurrent edits and duplicates cannot target the wrong title.
export function addTracks(m,tracks,mode='append'){
  if(!validMode(mode))throw error('Mode de lecture invalide.');
  if(!tracks.length)throw error('Aucun résultat.');
  if(m.queue.length+tracks.length>MAX_QUEUE)throw error('File pleine (200 titres maximum).');
  const entries=tracks.map(entry);
  if(mode==='append')m.queue.push(...entries);else m.queue.unshift(...entries);
  if(mode==='now'&&m.current){remember(m,m.current);return true;}
  return false;
}
// A natural finish honors repeat. Errors never repeat a broken stream indefinitely.
export function finishTrack(m,{natural=false,failed=false}={}){
  const track=m.current;if(!track)return;
  if(!failed){
    if(natural&&m.repeat==='one'){m.queue.unshift(track);return;}
    remember(m,track);
    if(m.repeat==='all'&&m.queue.length<MAX_QUEUE)m.queue.push(entry(track));
  }
}
export function previousTrack(m,position=0){
  const track=m.current;
  if(track&&(position>=3||!m.history.length)){
    // The restart uses its own slot; decline rather than dropping a queued title.
    if(m.queue.length>=MAX_QUEUE)throw error('File pleine : retire un titre avant de recommencer.');
    m.queue.unshift(track);return true;
  }
  if(!m.history.length)throw error('Aucun titre précédent.');
  if(m.queue.length+(track?2:1)>MAX_QUEUE)throw error('File pleine : retire un titre avant de revenir en arrière.');
  const prior=m.history.pop();if(track)m.queue.unshift(track);m.queue.unshift(prior);return !!track;
}
export function editQueue(m,action,id){
  if(action==='shuffle'){shuffleTracks(m.queue);return false;}
  if(action==='clear'){m.queue.length=0;return false;}
  if(!queueId(id))throw error('Identifiant de file invalide.');
  const index=m.queue.findIndex(track=>track.queueId===id);
  if(index<0)throw error('Ce titre a déjà quitté la file.',409);
  if(action==='queue_remove'){m.queue.splice(index,1);return false;}
  if(action==='queue_up'||action==='queue_down'){
    const next=index+(action==='queue_up'?-1:1);
    if(next>=0&&next<m.queue.length)[m.queue[index],m.queue[next]]=[m.queue[next],m.queue[index]];
    return false;
  }
  if(action==='queue_next'||action==='queue_play'){
    if(index>0)m.queue.unshift(m.queue.splice(index,1)[0]);
    if(action==='queue_play'&&m.current){remember(m,m.current);return true;}
    return false;
  }
  throw error('Action inconnue.');
}
