import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {resolve} from 'node:path';
import {Collection,MessageFlagsBitField,MessageFlags} from 'discord.js';
import {LiveDashboard,isMusicDashboard} from '../src/live-dashboard.js';
import {dashboardPayload} from '../src/dashboard.js';
import {Navidrome} from '../src/media.js';
const config={music:true,cinema:true,guildId:'123456789012345678'};
const track={id:'song',title:'Test',artist:'Fixture',duration:120,coverArt:'cover-1'};
const idle={current:null,status:'idle',position:0,queue:[]};
function fixture(){
  const edits=[];const message={id:'223456789012345678',channelId:'323456789012345678',guildId:config.guildId,author:{id:'bot'},flags:new MessageFlagsBitField(MessageFlags.IsComponentsV2),components:dashboardPayload(config).components.map(c=>c.toJSON()),attachments:new Collection(),async edit(payload){
    edits.push(payload);const files=payload.files||[];
    if(files.length)this.attachments=new Collection([['cover-id',{id:'cover-id',name:files[0].name}]]);
    else if(!payload.attachments?.length)this.attachments=new Collection();
    return this;
  }};return {edits,message};
}
test('actualise le même message, conserve la pochette sans la renvoyer et la retire à l’arrêt',async()=>{
  let state={current:track,queue:[],status:'playing',position:10};let covers=0;
  const {edits,message}=fixture();const live=new LiveDashboard({config,nav:{cover:async()=>{covers++;return {name:'redify-cover.jpg',attachment:Buffer.from('fake')};}},snapshot:()=>state});
  try{
    live.register(message,false);await live.refresh();
    assert.equal(edits.length,1);assert.equal(edits[0].files.length,1);
    state={...state,position:20};await live.refresh();
    assert.equal(edits.length,2);assert.equal(edits[1].files,undefined);assert.deepEqual(edits[1].attachments,[{id:'cover-id'}]);assert.equal(covers,1);
    state={...state,status:'paused'};await live.refresh();assert.equal(edits.length,3);assert.equal(edits[2].files,undefined);assert.equal(live.attachment.id,'cover-id');
    await live.refresh();assert.equal(edits.length,3);
    state=idle;await live.refresh();assert.equal(edits.length,4);assert.deepEqual(edits[3].attachments,[]);assert.ok(JSON.stringify(edits[3]).includes('Aucun morceau en cours'));
  }finally{live.close();}
});
test('panneau restaurable, adoption limitée aux messages publics du bot',async()=>{
  const {message}=fixture();const dir=await mkdtemp(resolve('test/.live-test-'));let state=idle;
  const path=resolve(dir,'state.json');const live=new LiveDashboard({config,nav:{},snapshot:()=>state,path});
  const restored=new LiveDashboard({config,nav:{},snapshot:()=>state,path});
  try{
    assert.equal(isMusicDashboard(message,'bot',config.guildId),true);
    assert.equal(isMusicDashboard({...message,flags:new MessageFlagsBitField(MessageFlags.Ephemeral)},'bot',config.guildId),false);
    assert.equal(isMusicDashboard({...message,author:{id:'other'}},'bot',config.guildId),false);
    live.register(message);await live.write;assert.equal(JSON.parse(await readFile(path,'utf8')).messageId,message.id);
    await restored.start({user:{id:'bot'},channels:{fetch:async()=>({messages:{fetch:async()=>message}})}});
    assert.equal(restored.message.id,message.id);
  }finally{live.close();restored.close();await rm(dir,{recursive:true,force:true});}
});
test('une pochette inaccessible ou non autorisée ne bloque pas la mise à jour textuelle',async()=>{
  const {message,edits}=fixture();const base=message.edit;message.edit=async function(payload){if(payload.files)throw Object.assign(new Error('Attach Files absent'),{code:50013});return base.call(this,payload);};
  const live=new LiveDashboard({config,nav:{cover:async()=>({name:'redify-cover.jpg',attachment:Buffer.from('fake')})},snapshot:()=>({current:track,status:'playing',position:15,queue:[]})});
  try{live.register(message,false);await live.refresh();assert.equal(edits.length,1);assert.equal(edits[0].files,undefined);assert.ok(JSON.stringify(edits[0]).includes('Test'));}finally{live.close();}
});
test('Navidrome fournit une petite image via authentification privée, jamais son URL dans Discord',async()=>{
  let url;const nav=new Navidrome({url:'http://navidrome:4533',apiKey:'SECRET'},async u=>{url=u;return new Response(Buffer.from([0xff,0xd8,0xff,0xd9]),{headers:{'content-type':'image/jpeg'}});});
  const cover=await nav.cover(track);assert.equal(url.pathname,'/rest/getCoverArt');assert.equal(url.searchParams.get('id'),'cover-1');assert.equal(url.searchParams.get('size'),'320');assert.equal(cover.name,'redify-cover.jpg');assert.ok(!JSON.stringify(cover).includes('SECRET'));
  const invalid=new Navidrome({url:'http://navidrome:4533',apiKey:'SECRET'},async()=>new Response('not image',{headers:{'content-type':'image/jpeg'}}));assert.equal(await invalid.cover(track),null);
  const large=new Navidrome({url:'http://navidrome:4533',apiKey:'SECRET'},async()=>new Response(new Uint8Array(1024*1024+1),{headers:{'content-type':'image/png'}}));assert.equal(await large.cover(track),null);
});

test('Le panneau public retire le titre et la pochette si le salon est bloqué à chaud',async()=>{
  let authorized=true;
  const {message,edits}=fixture();const live=new LiveDashboard({config,nav:{cover:async()=>({name:'cover.jpg',attachment:Buffer.from('test')})},snapshot:()=>({current:track,status:'playing',position:5,queue:[]}),canPublish:()=>authorized});
  try{live.register(message,false);await live.refresh();assert.ok(edits[0].files);authorized=false;await live.refresh();assert.deepEqual(edits[1].attachments,[]);assert.ok(JSON.stringify(edits[1]).includes('Aucun morceau en cours'));authorized=true;await live.refresh();assert.ok(edits[2].files);}
  finally{live.close();}
});
