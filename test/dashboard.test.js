import test from 'node:test';
import assert from 'node:assert/strict';
import {PermissionsBitField,MessageFlags} from 'discord.js';
import {dashboardCommand,dashboardPayload,searchModal,searchResultPayload,queueText,queuePayload,menuPrefix} from '../src/dashboard.js';
import {Bot} from '../src/bot.js';
test('menu Discord respecte les limites des composants et les modules activés',()=>{
  const all=dashboardPayload({music:true,cinema:true});
  assert.equal(all.flags,MessageFlags.IsComponentsV2);
  assert.equal(all.content,undefined);
  const json=all.components.map(c=>c.toJSON());
  assert.deepEqual(json.map(c=>c.type),[10,17,17,10]);
  assert.equal(json[1].accent_color,0xC23868);
  assert.equal(json[2].accent_color,0xE5484D);
  const flatten=components=>components.flatMap(c=>[c,...flatten(c.components||[]),...(c.accessory?[c.accessory]:[])]);
  const allComponents=flatten(json);
  assert.ok(allComponents.length<=40);
  const buttons=allComponents.filter(c=>c.type===2);
  assert.equal(buttons.length,10);
  assert.ok(buttons.every(b=>b.custom_id.startsWith(menuPrefix)));
  assert.equal(new Set(buttons.map(b=>b.custom_id)).size,buttons.length);
  assert.equal(dashboardPayload({music:false,cinema:true}).components.length,3);
  assert.equal(dashboardPayload({music:true,cinema:false}).components.length,3);
  assert.equal(dashboardCommand().default_member_permissions,PermissionsBitField.Flags.ManageGuild.toString());
});
test('recherche et sélection bornées, sans doublons',()=>{
  assert.equal(searchModal('search').toJSON().custom_id,menuPrefix+'query:search');
  const tracks=Array.from({length:25},(_,i)=>({id:String(i),title:'x'.repeat(150),artist:'Artiste'}));
  const result=searchResultPayload([...tracks,tracks[0]]);
  const select=result.components[0].toJSON().components[1].components[0];
  assert.equal(result.flags,MessageFlags.IsComponentsV2);
  assert.equal(select.options.length,20);
  assert.equal(select.max_values,5);
  assert.ok(select.options.every(o=>o.label.length<=100));
  assert.equal(searchResultPayload([]).components.length,0);
  assert.match(queueText({current:{title:'Test',artist:'Fixture'},queue:[],status:'playing'}),/Test/);
});
function mockBot(){
  const b=Object.create(Bot.prototype);
  b.config={guildId:'guild',music:true,cinema:true};
  b.voiceChannel=()=> 'voice';
  b.client={user:{id:'bot'}};
  b.authorized=async()=>{};
  b.authorizeCinemaInteraction=()=>{};
  b.nav={search:async()=>[{id:'test1',title:'Title'}],song:async id=>({id,title:'Track'})};
  b.enqueue=async(u,c,tracks)=>tracks.length;
  return b;
}
function interaction(type,customId,extra={}){
  const messages=[];
  return {guildId:'guild',user:{id:'user'},channelId:'text',customId,messages,isChatInputCommand:()=>type==='chat',isButton:()=>type==='button',isModalSubmit:()=>type==='modal',isStringSelectMenu:()=>type==='select',
    async deferReply(payload){messages.push(['defer',payload]);this.deferred=true;},
    async reply(payload){messages.push(['reply',payload]);this.replied=true;},
    async editReply(payload){messages.push(['edit',payload]);},
    async showModal(payload){messages.push(['modal',payload]);},
    ...extra};
}
test('dashboard modal + sélection vérifient le vocal et répondent en privé',async()=>{
  const b=mockBot();const open=interaction('button',menuPrefix+'search');await b.interaction(open);
  assert.equal(open.messages[0][0],'modal');
  let auth=0;b.authorized=async()=>{auth++;};
  const search=interaction('modal',menuPrefix+'query:search',{fields:{getTextInputValue:()=> 'Test'}});await b.interaction(search);
  assert.equal(search.messages[0][1].flags,MessageFlags.Ephemeral);
  assert.equal(search.messages[1][1].components.length,1);
  const select=interaction('select',menuPrefix+'select',{values:['test1']});await b.interaction(select);
  assert.match(select.messages[1][1].content,/1 titre/);
  assert.equal(auth,2);
  const foreign=interaction('button',menuPrefix+'search',{guildId:'other'});await b.interaction(foreign);assert.equal(foreign.messages.length,0);
});
test('installation réservée aux gestionnaires, cinéma redirige vers le chat vocal',async()=>{
  const b=mockBot();
  const disallowed=interaction('chat',null,{commandName:'dashboard',memberPermissions:{has:()=>false}});await b.interaction(disallowed);
  assert.equal(disallowed.messages[0][1].flags,MessageFlags.Ephemeral);
  let posted;const allowed=interaction('chat',null,{commandName:'dashboard',memberPermissions:{has:()=>true},channel:{isSendable:()=>true,send:async payload=>{posted=payload;return {id:'message'};}}});await b.interaction(allowed);
  assert.equal(posted.components.length,4);
  assert.equal(posted.flags,MessageFlags.IsComponentsV2);
  assert.equal(allowed.messages[0][1].flags,MessageFlags.Ephemeral);
  const cinema=interaction('button',menuPrefix+'cinema');await b.interaction(cinema);
  assert.match(cinema.messages[0][1].content,/\/cinema/);
});
test('noms personnalisés dans le menu et les résultats',()=>{
  const payload=dashboardPayload({music:true,cinema:true,names:{music:'Redify',cinema:'RedFlix'}});
  const json=JSON.stringify(payload.components.map(c=>c.toJSON()));
  assert.match(json,/Redify/);assert.match(json,/RedFlix/);
  assert.equal(payload.components[2].toJSON().components[0].accessory.label,'Ouvrir');
  assert.match(JSON.stringify(searchResultPayload([{id:'test1',title:'Title'}],'Redify').components[0].toJSON()),/Redify/);
});

test('panneau coloré et lecteur avec vrais titres et commandes',()=>{
  const config={music:true,cinema:true,names:{music:'Redify',cinema:'RedFlix'},dashboard:{title:'Red Hub',musicColor:0x123456,cinemaColor:0x654321}};
  const parts=dashboardPayload(config).components.map(c=>c.toJSON());
  assert.match(parts[0].content,/Red Hub/);
  assert.equal(parts[1].accent_color,0x123456);
  assert.equal(parts[2].accent_color,0x654321);
  const payload=queuePayload({status:'playing',current:{title:'Current',artist:'Artist'},queue:[{title:'Next',artist:'Artist'}]},config);
  assert.equal(payload.flags,MessageFlags.IsComponentsV2);
  const json=JSON.stringify(payload.components[0].toJSON());
  assert.match(json,/Current/);assert.match(json,/Next/);assert.match(json,/mediahub:v1:pause/);
});


test('lecteur public : progression, pause, pochette et prochain morceau',()=>{
  const state={current:{id:'test',title:'Titre test',artist:'Artiste test',album:'Album test',duration:240},position:65,status:'playing',channelId:'123456789012345678',queue:[{title:'Suivant'}],queueCount:8};
  const config={music:true,cinema:true};
  const components=dashboardPayload(config,state,'redify-cover.jpg').components.map(c=>c.toJSON());
  const serialized=JSON.stringify(components);
  for(const label of ['Titre test','Artiste test','Album test','1:05 / 4:00','En lecture','Suivant','8 titre','attachment://redify-cover.jpg','<#123456789012345678>'])assert.ok(serialized.includes(label),label);
  const flattened=components.flatMap(function flatten(c){return [c,...(c.components||[]).flatMap(flatten),...(c.accessory?[c.accessory]:[])];});
  assert.ok(flattened.length<=40);
  assert.ok(JSON.stringify(dashboardPayload(config,{...state,status:'paused'})).includes('En pause'));
  assert.ok(JSON.stringify(dashboardPayload(config,{...state,current:null,queue:[],status:'idle'})).includes('Aucun morceau en cours'));
});
test('snapshot utilise le temps de lecture réel de la ressource et non une horloge murale',()=>{
  const b=mockBot();b.music={channel:'voice',current:{title:'Test'},queue:[{title:'Next'}],player:{state:{status:'paused',resource:{playbackDuration:45000}}}};
  assert.equal(b.snapshot('voice').position,45);assert.equal(b.snapshot('voice').queueCount,1);
  assert.equal(b.snapshot('other').current,null);
});
