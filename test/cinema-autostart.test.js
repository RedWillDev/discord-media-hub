import test from 'node:test';
import assert from 'node:assert/strict';
import {Rooms} from '../src/rooms.js';

test('la sélection attend les premières images de l’hôte, puis démarre à zéro pour tous',()=>{
  let now=1000;const rs=new Rooms(()=>now);rs.claim('channel','host',()=>true);
  const {mediaVersion}=rs.select('channel','host',{id:'episode',duration:60});
  assert.equal(rs.snapshot('channel','host').autoplayPending,true);
  now+=20000;assert.equal(rs.snapshot('channel','guest').position,0);assert.equal(rs.snapshot('channel','guest').playing,false);
  assert.throws(()=>rs.ready('channel','guest',mediaVersion),/organisateur/);
  assert.throws(()=>rs.ready('channel','host','obsolete'),/Vidéo modifiée/);
  rs.ready('channel','host',mediaVersion);assert.equal(rs.snapshot('channel','guest').playing,true);assert.equal(rs.snapshot('channel','guest').position,0);
  now+=5000;rs.ready('channel','host',mediaVersion);assert.equal(rs.snapshot('channel','guest').position,5);
});
test('nouvelle sélection, annulation et fin de film ne peuvent pas relancer une ancienne séance',()=>{
  let now=0;const rs=new Rooms(()=>now);rs.claim('channel','host',()=>true);
  const old=rs.select('channel','host',{id:'first',duration:10}).mediaVersion;
  const next=rs.select('channel','host',{id:'second',duration:10}).mediaVersion;
  assert.throws(()=>rs.ready('channel','host',old),/Vidéo modifiée/);
  rs.control('channel','host','pause');rs.ready('channel','host',next);
  assert.equal(rs.snapshot('channel','guest').playing,false);
  rs.control('channel','host','play');now+=12000;
  assert.equal(rs.snapshot('channel','guest').playing,false);assert.equal(rs.snapshot('channel','guest').position,10);
  rs.control('channel','host','play');assert.equal(rs.snapshot('channel','guest').position,0);assert.equal(rs.snapshot('channel','guest').playing,true);
});
