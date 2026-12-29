import test from 'node:test';
import assert from 'node:assert/strict';
import {PermissionsBitField,MessageFlags} from 'discord.js';
import {dashboardCommand,dashboardPayload,searchModal,searchResultPayload,queueText,menuPrefix} from '../src/dashboard.js';
import {Bot} from '../src/bot.js';
test('menu Discord respecte les limites des composants et les modules activés',()=>{
  const all=dashboardPayload({music:true,cinema:true});
  assert.equal(all.components.length,3);
  assert.deepEqual(all.components.map(r=>r.toJSON().components.length),[4,5,1]);
  assert.ok(all.components.flatMap(r=>r.toJSON().components).every(b=>b.custom_id.startsWith(menuPrefix)));
  assert.equal(dashboardPayload({music:false,cinema:true}).components.length,1);
  assert.equal(dashboardPayload({music:true,cinema:false}).components.length,2);
  assert.equal(dashboardCommand().default_member_permissions,PermissionsBitField.Flags.ManageGuild.toString());
});
test('recherche et sélection bornées, sans doublons',()=>{
  assert.equal(searchModal('search').toJSON().custom_id,menuPrefix+'query:search');
  const tracks=Array.from({length:25},(_,i)=>({id:String(i),title:'x'.repeat(150),artist:'Artiste'}));
  const result=searchResultPayload([...tracks,tracks[0]]);
  const select=result.components[0].toJSON().components[0];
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
  b.authorized=async()=>{};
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
  const allowed=interaction('chat',null,{commandName:'dashboard',memberPermissions:{has:()=>true}});await b.interaction(allowed);
  assert.equal(allowed.messages[0][1].components.length,3);
  const cinema=interaction('button',menuPrefix+'cinema');await b.interaction(cinema);
  assert.match(cinema.messages[0][1].content,/\/cinema/);
});
test('noms personnalisés dans le menu et les résultats',()=>{
  const payload=dashboardPayload({music:true,cinema:true,names:{music:'Redify',cinema:'RedFlix'}});
  assert.match(payload.content,/Redify/);assert.match(payload.content,/RedFlix/);
  assert.equal(payload.components[2].toJSON().components[0].label,'Ouvrir RedFlix');
  assert.match(searchResultPayload([{id:'test1',title:'Title'}],'Redify').content,/Redify/);
});
