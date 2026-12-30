import test from 'node:test';
import assert from 'node:assert/strict';
import {musicQueue,addTracks,finishTrack,previousTrack,editQueue,queueId,shuffleTracks} from '../src/music-queue.js';
import {Bot} from '../src/bot.js';
const song=id=>({id,title:'Titre '+id,duration:150});
const start=m=>m.current=m.queue.shift()||null;
const ids=tracks=>tracks.map(x=>x.id);
test('Lecture immédiate, ensuite et ajout : conserve la file et identifie chaque occurrence',()=>{
  const m=musicQueue();addTracks(m,[song('a'),song('b')]);start(m);
  assert.equal(addTracks(m,[song('c'),song('d')],'now'),true);assert.deepEqual(ids(m.history),['a']);
  assert.deepEqual(ids(m.queue),['c','d','b']);start(m);
  assert.equal(addTracks(m,[song('e')],'next'),false);assert.equal(addTracks(m,[song('b')]),false);
  assert.deepEqual(ids(m.queue),['e','d','b','b']);assert.equal(new Set(m.queue.map(t=>t.queueId)).size,4);
  assert.ok(m.queue.every(t=>queueId(t.queueId)));
  assert.throws(()=>addTracks(m,[song('x')],'invalid'),e=>e.status===400);
});
test('File : ordre stable, suppression exacte d’un doublon, accès direct et conflits',()=>{
  const m=musicQueue();addTracks(m,[song('a'),song('a'),song('b'),song('c')]);const [first,second,b,c]=m.queue;
  editQueue(m,'queue_up',b.queueId);assert.deepEqual(m.queue.map(t=>t.queueId),[first,b,second,c].map(t=>t.queueId));
  editQueue(m,'queue_down',b.queueId);editQueue(m,'queue_remove',second.queueId);assert.deepEqual(m.queue.map(t=>t.queueId),[first,b,c].map(t=>t.queueId));
  assert.throws(()=>editQueue(m,'queue_remove',second.queueId),e=>e.status===409);
  assert.throws(()=>editQueue(m,'queue_play','../../secret'),e=>e.status===400);
  editQueue(m,'queue_next',c.queueId);start(m);assert.equal(m.current.id,'c');
  assert.equal(editQueue(m,'queue_play',b.queueId),true);assert.deepEqual(ids(m.queue),['b','a']);assert.deepEqual(ids(m.history),['c']);
  editQueue(m,'clear');assert.equal(m.queue.length,0);
});
test('Précédent reprend du début, historique et suite conservés',()=>{
  const m=musicQueue();addTracks(m,[song('a'),song('b'),song('c')]);start(m);finishTrack(m,{natural:true});start(m);
  assert.equal(previousTrack(m,8),true);start(m);assert.equal(m.current.id,'b');
  assert.equal(previousTrack(m,0),true);start(m);assert.equal(m.current.id,'a');assert.deepEqual(ids(m.queue),['b','c']);
  assert.equal(previousTrack(m,0),true);start(m);assert.equal(m.current.id,'a');
});
test('Répétition normale, saut manuel, erreur et mélange sans perte de titres',()=>{
  const m=musicQueue();addTracks(m,[song('a'),song('b'),song('c')]);start(m);m.repeat='one';
  finishTrack(m,{natural:true});start(m);assert.equal(m.current.id,'a');assert.equal(m.history.length,0);
  finishTrack(m);start(m);assert.equal(m.current.id,'b');assert.deepEqual(ids(m.history),['a']);
  m.repeat='all';finishTrack(m,{natural:true});start(m);assert.equal(m.current.id,'c');assert.deepEqual(ids(m.queue),['b']);
  finishTrack(m,{failed:true});start(m);assert.equal(m.current.id,'b');
  const tracks=[song('a'),song('b'),song('c')];shuffleTracks(tracks,()=>0);assert.deepEqual(ids(tracks),['b','c','a']);
});
test('Limite de file : aucune suppression partielle et historique limité',()=>{
  const m=musicQueue();addTracks(m,Array.from({length:200},(_,i)=>song(String(i))));assert.throws(()=>addTracks(m,[song('x')],'now'),e=>e.status===400);assert.equal(m.queue.length,200);
  start(m);for(let i=0;i<150;i++){finishTrack(m);start(m);}assert.equal(m.history.length,100);
});
test('Le bot annule le flux précédent, protège les commandes dans le vocal et reprend la file',async()=>{
  const b=Object.create(Bot.prototype);const calls=[];b.authorized=async(u,c)=>{if(u==='other')throw Object.assign(new Error('interdit'),{status:403});assert.equal(c,'voice');};
  const m={channel:'voice',...musicQueue(),player:{state:{status:'playing',resource:{playbackDuration:1000}},stop:()=>calls.push('stop')},connection:{},ready:Promise.resolve(),job:{abort:{abort:()=>calls.push('abort')},ffmpeg:{kill:()=>calls.push('kill')}},busy:false,closed:false};
  b.music=m;b.advance=state=>{assert.equal(state,m);if(!state.current)start(state);};addTracks(m,[song('a'),song('b')]);start(m);
  await b.enqueue('host','voice',[song('c')],'now');assert.equal(m.current.id,'c');assert.deepEqual(calls,['abort','kill','stop']);assert.deepEqual(ids(m.queue),['b']);
  await assert.rejects(b.control('other','voice','skip'),e=>e.status===403);assert.equal(m.current.id,'c');
  await b.control('host','voice','repeat',{mode:'all'});assert.equal(m.repeat,'all');await b.control('host','voice','skip');assert.equal(m.current.id,'b');assert.deepEqual(ids(m.queue),['c']);
  await assert.rejects(b.control('host','voice','repeat',{mode:'wrong'}),e=>e.status===400);
});
