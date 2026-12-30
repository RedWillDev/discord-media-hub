import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import postcss from 'postcss';

const read=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
const css=postcss.parse(read('web/redify.css'));
const html=read('web/index.html');
// These are intentionally only simple width/height media queries; no Discord client
// or device identity is needed to choose the compact layout.
function matches(query,width,height){
  return query.split(',').some(branch=>{
    const conditions=[...branch.matchAll(/\((min|max)-(width|height):\s*(\d+)px\)/g)];
    return conditions.length>0&&conditions.every(([,bound,dimension,value])=>{
      const size=dimension==='width'?width:height;
      return bound==='min'?size>=Number(value):size<=Number(value);
    });
  });
}
function rulesAt(width,height){
  const rules=[];css.walkRules(rule=>{
    if(rule.parent.type==='atrule'&&rule.parent.name==='media'&&matches(rule.parent.params,width,height))rules.push(rule);
  });return rules;
}
const ruleFor=(width,height,selector)=>rulesAt(width,height).filter(rule=>rule.selectors.includes(selector));
const property=(width,height,selector,prop)=>ruleFor(width,height,selector).flatMap(rule=>rule.nodes.filter(n=>n.type==='decl'&&n.prop===prop)).at(-1)?.value;
const music='body[data-module=music]';
test('la fenêtre Discord 320 × 180 utilise le mini-lecteur plein cadre sans défilement de la page',()=>{
  assert.equal(property(320,180,music,'overflow'),'hidden');
  assert.equal(property(320,180,music+' .shell','padding'),'0');
  for(const selector of ['.shell>header','.shell>footer','#app>.tabs','#music .rd-library'])assert.equal(property(320,180,music+' '+selector,'display'),'none');
  const dock=music+' #music .rd-dock';
  assert.equal(property(320,180,dock,'position'),'fixed');
  assert.equal(property(320,180,dock,'inset'),'0');
  assert.equal(property(320,180,dock,'height'),'100%');
  assert.equal(property(320,180,dock,'grid-template-areas'),'"track queue" "center center"');
  assert.equal(property(320,180,music+' #music .rd-dock-center','display'),'grid');
});
test('retour à la bibliothèque sur écran normal et téléphone vertical; le mode cinéma est isolé',()=>{
  for(const [w,h] of [[1280,720],[390,844],[800,600]]){
    assert.notEqual(property(w,h,music+' #music .rd-library','display'),'none');
    assert.notEqual(property(w,h,music+' .shell>header','display'),'none');
  }
  const compact=css.nodes.find(node=>node.type==='atrule'&&node.name==='media'&&node.params.includes('max-height:360px'));
  assert.ok(compact);compact.walkRules(rule=>{for(const selector of rule.selectors)assert.ok(selector.startsWith(music+' ')||selector===music,selector);});
  assert.equal(property(320,320,music+' #music .rd-dock-track','flex-direction'),'column');
});
test('file compacte : elle possède son propre cadre et seule sa liste défile',()=>{
  const panel=music+' #music #rdQueuePanel:not([hidden])';
  assert.equal(property(320,180,panel,'max-height'),'none');
  assert.equal(property(320,180,panel,'overflow'),'hidden');
  assert.equal(property(320,180,music+' #music #rdQueue','overflow-y'),'auto');
  assert.equal(property(320,180,music+' #music:has(#rdQueuePanel:not([hidden])) .rd-dock','display'),'none');
  assert.equal(property(320,180,music+' #music .rd-queue-mini-title','display'),'block');
  for(const id of ['rdDockArt','rdDockTitle','rdDockArtist','rdPlay','rdPrevious','rdSkip','rdShuffle','rdRepeat','rdStop','rdProgress','rdToggleQueue','rdCloseQueue','rdQueue','rdNotice'])assert.equal((html.match(new RegExp('id="'+id+'"','g'))||[]).length,1,id+' doit conserver un seul état/contrôle');
  assert.ok(html.indexOf('id="rdNotice"')>html.indexOf('class="rd-dock"'),'notification disponible lorsque le catalogue est masqué');
});
