import test from 'node:test';
import assert from 'node:assert/strict';
import {createAutoPlayback} from '../web/autoplay.js';

const blocked=()=>Object.assign(new Error('Autoplay refused'),{name:'NotAllowedError'});
function fixture({policy=()=>true,preferredMuted=false}={}){
  let playing=true;const attempts=[];
  const video={muted:false,paused:true,ended:false,
    async play(){attempts.push(this.muted);if(!policy(this.muted,attempts.length))throw blocked();this.paused=false;},
    pause(){this.paused=true;}
  };
  const auto=createAutoPlayback({video,shouldPlay:()=>playing,preferredMuted});
  return {auto,video,attempts,stop:()=>{playing=false;auto.pause();},resume:()=>{playing=true;}};
}
test('lecture automatique avec son si le client l’autorise',async()=>{
  const {auto,video,attempts}=fixture();assert.equal(await auto.start(),true);
  assert.deepEqual(attempts,[false]);assert.equal(video.paused,false);assert.deepEqual(auto.state(),{blocked:false,autoMuted:false,preferredMuted:false});
});
test('refus de lecture sonore : essai muet automatique, son rétabli au clic',async()=>{
  const {auto,video,attempts}=fixture({policy:(muted,n)=>muted||n>2});
  assert.equal(await auto.start(),true);assert.deepEqual(attempts,[false,true]);
  assert.equal(video.paused,false);assert.equal(auto.state().autoMuted,true);assert.equal(auto.state().preferredMuted,false);
  assert.equal(await auto.restoreSound(),true);assert.equal(video.muted,false);assert.equal(auto.state().autoMuted,false);
});
test('refus même en muet : attend un vrai clic au lieu de répéter les tentatives',async()=>{
  const {auto,video,attempts}=fixture({policy:(_,n)=>n>2});
  assert.equal(await auto.start(),false);assert.equal(auto.state().blocked,true);
  for(let i=0;i<3;i++)assert.equal(await auto.start(),false);
  assert.deepEqual(attempts,[false,true]);
  assert.equal(await auto.restoreSound(),true);assert.equal(video.muted,false);assert.equal(auto.state().blocked,false);
});
test('pause synchronisée, reprise et préférence muet préservée entre deux vidéos',async()=>{
  const {auto,video,attempts,stop,resume}=fixture({preferredMuted:true});
  assert.equal(await auto.start(),true);assert.deepEqual(attempts,[true]);stop();assert.equal(video.paused,true);
  assert.equal(await auto.start(),false);auto.reset();resume();assert.equal(await auto.start(),true);
  assert.deepEqual(attempts,[true,true]);assert.equal(auto.state().autoMuted,false);assert.equal(auto.state().preferredMuted,true);
});
test('ancienne tentative refusée après changement de vidéo ne modifie pas le nouveau lecteur',async()=>{
  let reject;const attempts=[];const video={muted:false,paused:true,ended:false,play(){attempts.push(this.muted);return new Promise((_,no)=>{reject=no;});},pause(){this.paused=true;}};
  const auto=createAutoPlayback({video,shouldPlay:()=>true});
  const old=auto.start();auto.pause();auto.reset();reject(blocked());assert.equal(await old,false);
  assert.deepEqual(attempts,[false]);assert.equal(video.muted,false);assert.equal(auto.state().blocked,false);
});
