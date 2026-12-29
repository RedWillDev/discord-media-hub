import test from 'node:test';
import assert from 'node:assert/strict';
import {createCinemaDisplay} from '../web/cinema-display.js';
function fixture(enabled=true,deny=false){
  const listeners=new Map(),event=(name,data)=>listeners.get(name)?.(data);
  function element(){const classes=new Set();return {classes,inert:false,classList:{toggle:(name,on)=>on?classes.add(name):classes.delete(name)},setAttribute(name,value){this[name]=value;},focus(){this.focused=true;}};}
  const panel=element(),button=element(),background=[element(),element()];background[1].inert=true;
  const document={body:element(),fullscreenEnabled:enabled,fullscreenElement:null,addEventListener:(name,fn)=>listeners.set(name,fn),removeEventListener:name=>listeners.delete(name),exitFullscreen:async()=>{document.fullscreenElement=null;event('fullscreenchange');}};
  let requests=0;panel.requestFullscreen=async()=>{requests++;if(deny)throw new TypeError('Disallowed by permissions policy');document.fullscreenElement=panel;event('fullscreenchange');};
  const display=createCinemaDisplay({document,panel,button,background});return {document,panel,button,background,display,event,requests:()=>requests};
}
test('la permission fullscreen refusée active directement le théâtre et Échap revient au lecteur',async()=>{
  const f=fixture(false);assert.equal(f.button.textContent,'Agrandir');await f.display.toggle();
  assert.equal(f.requests(),0);assert.ok(f.panel.classes.has('cinema-theater'));assert.ok(f.panel.classes.has('cinema-immersive'));assert.equal(f.button['aria-pressed'],'true');assert.equal(f.background[0].inert,true);
  f.event('keydown',{key:'Escape',preventDefault(){}});assert.equal(f.display.isExpanded(),false);assert.equal(f.background[0].inert,false);assert.equal(f.background[1].inert,true);assert.ok(f.button.focused);assert.ok(!f.panel.classes.has('cinema-immersive'));
});
test('si requestFullscreen est rejeté, le lecteur est agrandi sans exception',async()=>{
  const f=fixture(true,true);await f.display.toggle();assert.equal(f.requests(),1);assert.ok(f.display.isExpanded());assert.ok(f.panel.classes.has('cinema-theater'));await f.display.toggle();assert.equal(f.display.isExpanded(),false);
});
test('plein écran natif possible sur les clients compatibles, puis réduction',async()=>{
  const f=fixture(true);await f.display.toggle();assert.equal(f.document.fullscreenElement,f.panel);assert.equal(f.button.textContent,'Réduire');assert.ok(!f.panel.classes.has('cinema-theater'));assert.ok(f.panel.classes.has('cinema-immersive'));assert.ok(f.document.body.classes.has('cinema-expanded'));await f.display.toggle();assert.equal(f.document.fullscreenElement,null);assert.equal(f.button.textContent,'Plein écran');assert.ok(!f.panel.classes.has('cinema-immersive'));assert.ok(!f.document.body.classes.has('cinema-expanded'));
});
