import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import postcss from 'postcss';

const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const system=read('web/design-system.css'),cinema=read('web/redflix.css'),music=read('web/redify.css'),player=read('web/style.css');
const root=postcss.parse(system);
function rule(selector){
  let found;
  root.walkRules(r=>{if(r.selector===selector&&!found)found=r;});
  assert.ok(found,'rule '+selector);return found;
}
const declarations=r=>Object.fromEntries(r.nodes.filter(n=>n.type==='decl').map(n=>[n.prop,n.value]));
const tokens=declarations(rule(':root'));
function luminance(hex){
  assert.match(hex,/^#[a-f0-9]{6}$/i);
  const c=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
  return c[0]*.2126+c[1]*.7152+c[2]*.0722;
}
function contrast(a,b){const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);}

test('Studio : une seule police locale, avec ses deux graisses et sa licence redistribuée',()=>{
  let fonts=0;
  root.walkAtRules('font-face',r=>{
    const d=declarations(r);
    assert.equal(d['font-family'],'"DM Sans"');
    assert.match(d.src,/^url\("\.\/fonts\/dm-sans-(regular|bold)\.ttf"\) format\("truetype"\)$/);
    assert.equal(d['font-display'],'swap');
    fonts++;
  });
  assert.equal(fonts,2);
  for(const name of ['regular','bold']){
    const font=readFileSync(new URL('../web/fonts/dm-sans-'+name+'.ttf',import.meta.url));
    assert.deepEqual([...font.subarray(0,4)],[0,1,0,0]);
    assert.ok(font.length<70_000);
  }
  assert.match(read('web/public/DM-Sans-OFL.txt'),/SIL OPEN FONT LICENSE/);
  assert.doesNotMatch(system+cinema+music+player,/url\(\s*['"]?https?:/i);
});
test('Studio : deux accents distincts et contrastés, typographie et composants communs',()=>{
  const red=declarations(rule('body[data-module=cinema]')),amber=declarations(rule('body[data-module=music]'));
  assert.notEqual(red['--accent'],amber['--accent']);
  for(const theme of [red,amber]){
    const p={...tokens,...theme};
    const pairs=[['--text','--bg'],['--text','--surface'],['--muted','--surface'],['--subtle','--surface'],['--accent-text','--accent-soft'],['--accent','--accent-ink']];
    for(const [a,b] of pairs)assert.ok(contrast(p[a],p[b])>=4.5,a+' on '+b+' '+contrast(p[a],p[b]));
    for(const k of Object.keys(theme))assert.ok(!k.startsWith('--text-')&&!k.startsWith('--space-')&&!k.startsWith('--font-'),'theme must not override typography/spacing');
  }
  for(const selector of [
    ':is(.rf-nav, .rd-nav)',
    ':is(.rf-search, .rd-search)',
    ':is(.rf-card-info, .rd-card-info)',
    ':is(.rf-card-title, .rd-card-title)',
    ':is(.rf-grid, .rd-card-grid)',
    ':is(.rf-rail, .rd-rail)',
    ':is(.rf-genre, .rd-genre)',
    ':is(.rf-button, .rd-button, .primary, .secondary, .icon-control, .rf-back, .rd-back)'
  ])assert.ok(rule(selector));
  assert.equal(declarations(rule(':is(.rf-card-title, .rd-card-title)'))['font-size'],'var(--text-base)');
  assert.equal(declarations(rule(':is(.rf-card-info, .rd-card-info)')).height,'var(--card-caption)');
});
test('Studio : les styles spécifiques préservent les formes des médias et le mode immersif',()=>{
  assert.match(cinema,/\.rf-poster\{aspect-ratio:2\/3\}/);
  assert.match(music,/\.rd-art\{aspect-ratio:1\}/);
  assert.match(music,/\.rd-round\{border-radius:50%\}/);
  assert.match(player,/\.cinema-player\.cinema-immersive \.screen video\{[^}]*object-fit:contain/);
  assert.doesNotMatch(player,/\.screen video\s*\{[^}]*\b(?:filter|transform|backdrop-filter)\s*:/);
  assert.match(player,/\.cinema-player\.cinema-immersive #seek\{[^}]*accent-color:var\(--accent\)/);
  assert.match(music,/\.rd-progress progress::-webkit-progress-value\{background:var\(--accent\)\}/);
  const html=read('web/index.html');
  assert.equal((html.match(/class="mh-search-icon"/g)||[]).length,2);
  assert.match(read('web/main.js'),/import '\.\/design-system\.css';/);
});
