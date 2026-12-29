import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createCinemaOverlay} from '../web/cinema-overlay.js';

function fixture(){
  const tasks=new Map();let now=0,id=0,externalPin=false;
  const schedule=(fn,delay)=>{tasks.set(++id,{fn,at:now+delay});return id;};
  const cancel=id=>tasks.delete(id);
  function advance(ms){
    const end=now+ms;
    while(true){
      const task=[...tasks].sort((a,b)=>a[1].at-b[1].at)[0];
      if(!task||task[1].at>end)break;
      tasks.delete(task[0]);now=task[1].at;task[1].fn();
    }
    now=end;
  }
  function el(parent=null){
    const events=new Map(),classes=new Set();
    const e={parent,classes,
      classList:{toggle:(name,on)=>on?classes.add(name):classes.delete(name)},
      contains(node){for(let n=node;n;n=n.parent)if(n===e)return true;return false;},
      setAttribute(name,value){e[name]=value;},
      addEventListener(name,fn){if(!events.has(name))events.set(name,new Set());events.get(name).add(fn);},
      removeEventListener(name,fn){events.get(name)?.delete(fn);},
      emit(name,data={}){for(const fn of events.get(name)||[])fn({target:e,type:name,...data});}
    };return e;
  }
  const document=el(),panel=el(),controls=el(panel),settingsButton=el(controls),video=Object.assign(el(panel),{paused:false,ended:false,seeking:false,readyState:4});
  const overlay=createCinemaOverlay({document,panel,video,controls,settingsButton,keepVisible:()=>externalPin,schedule,cancel});
  return {document,panel,controls,settingsButton,video,overlay,advance,tasks,
    isHidden:()=>panel.classes.has('cinema-idle'),
    move:(target=video,pointerType='mouse')=>panel.emit('pointermove',{target,pointerType,buttons:0}),
    pin:value=>{externalPin=value;overlay.sync();}
  };
}
test('masquage après trois secondes, sans que les synchronisations périodiques repoussent le délai',()=>{
  const f=fixture();f.overlay.setExpanded(true);
  f.advance(2000);f.overlay.sync();f.advance(999);assert.equal(f.isHidden(),false);
  f.advance(1);assert.equal(f.isHidden(),true);assert.equal(f.tasks.size,0);
  f.move();assert.equal(f.isHidden(),false);
  f.advance(2999);f.move();f.advance(2999);assert.equal(f.isHidden(),false);
  f.advance(1);assert.equal(f.isHidden(),true);
});
test('souris sur les commandes, menu de pistes et diagnostic ne disparaissent pas en cours d’utilisation',()=>{
  const f=fixture();f.overlay.setExpanded(true);
  f.move(f.controls);f.advance(10000);assert.equal(f.isHidden(),false);
  f.move();f.advance(3000);assert.equal(f.isHidden(),true);
  f.settingsButton.emit('click');assert.equal(f.settingsButton['aria-expanded'],'true');
  f.advance(10000);assert.equal(f.isHidden(),false);
  f.settingsButton.emit('click');f.advance(3000);assert.equal(f.isHidden(),true);
  f.pin(true);assert.equal(f.isHidden(),false);f.advance(10000);assert.equal(f.isHidden(),false);
  f.pin(false);f.advance(3000);assert.equal(f.isHidden(),true);
});
test('pause, recherche et mise en mémoire tampon révèlent les contrôles sans toucher au média',()=>{
  const f=fixture();f.overlay.setExpanded(true);f.advance(3000);assert.equal(f.isHidden(),true);
  f.video.paused=true;f.video.emit('pause');f.advance(10000);assert.equal(f.isHidden(),false);
  f.video.paused=false;f.video.emit('playing');f.advance(3000);assert.equal(f.isHidden(),true);
  f.video.readyState=2;f.video.emit('waiting');f.advance(10000);assert.equal(f.isHidden(),false);
  f.video.readyState=4;f.video.emit('playing');f.advance(3000);assert.equal(f.isHidden(),true);
  f.video.seeking=true;f.video.emit('seeking');f.advance(10000);assert.equal(f.isHidden(),false);
  f.video.seeking=false;f.video.emit('seeked');f.advance(3000);assert.equal(f.isHidden(),true);
});
test('le clavier et le tactile révèlent le lecteur ; un glissement de curseur ne masque pas les commandes',async()=>{
  const f=fixture();f.overlay.setExpanded(true);f.advance(3000);
  f.document.emit('keydown',{key:'Tab'});assert.equal(f.isHidden(),false);
  f.document.activeElement=f.settingsButton;f.panel.emit('focusin');f.advance(10000);assert.equal(f.isHidden(),false);
  f.document.activeElement=f.video;f.panel.emit('focusout');await Promise.resolve();f.advance(3000);assert.equal(f.isHidden(),true);
  f.panel.emit('pointerdown',{target:f.video,pointerType:'touch'});f.advance(3000);assert.equal(f.isHidden(),true);
  f.panel.emit('pointerdown',{target:f.controls,pointerType:'touch'});f.advance(10000);assert.equal(f.isHidden(),false);
  f.document.emit('pointerup');f.advance(3000);assert.equal(f.isHidden(),true);
  f.overlay.setExpanded(false);assert.equal(f.isHidden(),false);assert.equal(f.tasks.size,0);
  f.overlay.dispose();assert.equal(f.tasks.size,0);
});
test('le mode immersif place la vidéo dans tout le cadre, et les commandes en position absolue',()=>{
  const css=readFileSync(new URL('../web/style.css',import.meta.url),'utf8');
  assert.match(css,/\.cinema-player\.cinema-immersive \.screen\{position:absolute;inset:0;width:100%;height:100%/);
  assert.match(css,/\.cinema-player\.cinema-immersive \.screen video\{[^}]*object-fit:contain/);
  assert.match(css,/\.cinema-player\.cinema-immersive \.player-info,\.cinema-player\.cinema-immersive \.cinema-controls\{position:absolute/);
  assert.match(css,/\.cinema-player\.cinema-immersive\.cinema-idle \.cinema-controls\{opacity:0;visibility:hidden;pointer-events:none/);
  assert.doesNotMatch(css,/\.cinema-player\.cinema-immersive[^\{]*\{[^}]*backdrop-filter:/);
});
