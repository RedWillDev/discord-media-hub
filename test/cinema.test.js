import test from 'node:test';
import assert from 'node:assert/strict';
import {ApplicationFlags,ChannelType,MessageFlags,PermissionsBitField} from 'discord.js';
import {Bot} from '../src/bot.js';
import {AccessPolicy} from '../src/access-policy.js';
import {ActivityLaunches} from '../src/activity-launches.js';
import {menuPrefix} from '../src/dashboard.js';
function fixture({voice=true,role=true,channel='voice',button=false,permissions=true,launchError,cinema=true}={}){
  const b=Object.create(Bot.prototype);const calls=[];
  b.activityLaunches=new ActivityLaunches();
  b.config={guildId:'guild',roleId:'allowed',cinema,music:true};
  const guild={id:'guild',channels:{cache:new Map([['voice',{type:ChannelType.GuildVoice}]])},voiceStates:{cache:new Map(voice?[['user',{channelId:'voice'}]]:[])},members:{fetch:async()=>{throw new Error('appel REST inattendu');}}};
  b.client={guilds:{cache:new Map([['guild',guild]])},user:{id:'bot'}};
  const i={guildId:'guild',channelId:channel,user:{id:'user'},member:{roles:role?['allowed']:[]},memberPermissions:new PermissionsBitField(permissions?PermissionsBitField.Flags.UseEmbeddedActivities:0n),customId:button?menuPrefix+'cinema':null,commandName:button?null:'cinema',isChatInputCommand:()=>!button,isButton:()=>button,isModalSubmit:()=>false,isStringSelectMenu:()=>false,async launchActivity(options){calls.push(['launch',options]);if(launchError)throw launchError;this.replied=true;return {interaction:{activityInstanceId:'i-fixture'}};},async reply(payload){calls.push(['reply',payload]);this.replied=true;},async deferReply(){throw new Error('ne pas différer la réponse de lancement');}};
  return {b,i,calls};
}
test('/cinema répond immédiatement avec le callback Activity sans requête REST de rôle',async()=>{
  const {b,i,calls}=fixture();const pending=b.interaction(i);
  assert.deepEqual(calls,[['launch',{withResponse:true}]]);await pending;assert.equal(b.activityLaunches.get('i-fixture','voice').user,'user');
});
test('le bouton cinéma dans le vocal utilise la même réponse native',async()=>{
  const {b,i,calls}=fixture({button:true});await b.interaction(i);assert.deepEqual(calls,[['launch',{withResponse:true}]]);
});
test('cinéma hors vocal, sans rôle ou sans permission : refuse en privé',async()=>{
  for(const [options,pattern] of [[{voice:false},/Rejoins/],[{role:false},/Rôle/],[{permissions:false},/Utiliser les activités/],[{channel:'text'},/chat de ton salon vocal/],[{cinema:false},/désactivé/]]){
    const {b,i,calls}=fixture(options);await b.interaction(i);
    assert.equal(calls[0][0],'reply');assert.equal(calls[0][1].flags,MessageFlags.Ephemeral);assert.match(calls[0][1].content,pattern);
  }
});
test('échec de lancement : message utile sans révéler le token ou les détails REST',async()=>{
  const {b,i,calls}=fixture({launchError:Object.assign(new Error('secret-sentinel'),{code:50039})});await b.interaction(i);
  assert.equal(calls.length,2);assert.equal(b.activityLaunches.get('i-fixture','voice'),null);assert.match(calls[1][1].content,/Enable Activities/);assert.ok(!calls[1][1].content.includes('secret-sentinel'));
  const late=fixture({launchError:{code:10062,message:'secret-sentinel'}});await late.b.interaction(late.i);assert.equal(late.calls.length,1);
});
test('les paramètres de l’application sont contrôlés au démarrage sans lancer de séance',async()=>{
  const {b}=fixture();b.client.application={fetch:async()=>({flags:{has:flag=>flag===ApplicationFlags.Embedded},interactionsEndpointURL:null})};
  await b.checkActivitySettings();assert.equal(b.activityEnabled,true);
});

test('ID administrateur : Activity et commandes sans rôle, sur les serveurs bloqués, avec suspension active',async()=>{
  const {b,i,calls}=fixture({role:false});
  const owner='111111111111111111',guest='222222222222222222',foreign='333333333333333333';
  b.config.adminUserId=owner;b.access=new AccessPolicy(null,'guild',owner);
  b.access.data.enabled=false;
  const guild=b.client.guilds.cache.get('guild');
  guild.voiceStates.cache.set(owner,{channelId:'voice'});
  i.user.id=owner;
  assert.equal(b.shouldRegisterGuild(foreign),true);
  assert.equal(b.commands().find(c=>c.name==='dashboard').default_member_permissions,null);
  assert.equal(await b.authorized(owner,'voice','music'),guild.channels.cache.get('voice'));
  await b.interaction(i);
  assert.equal(calls[0][0],'launch');
  // Foreign guild is NOT actually authorized in the access policy.
  b.client.guilds.cache.delete('guild');guild.id=foreign;b.client.guilds.cache.set(foreign,guild);i.guildId=foreign;
  assert.equal(b.access.guildAllowed(foreign),false);
  await b.interaction(i);
  assert.equal(calls[1][0],'launch');
  i.commandName='admin';await b.interaction(i);assert.equal(calls[2][0],'launch');
  i.commandName='cinema';i.user.id=guest;await b.interaction(i);assert.match(calls[3][1].content,/serveur n’est pas autorisé/);
  i.user.id=owner;i.replied=false;guild.voiceStates.cache.delete(owner);await b.interaction(i);assert.match(calls[4][1].content,/Rejoins/);
});
test('Une suspension conserve la musique pour le propriétaire présent, puis l’arrête après son départ',()=>{
  const {b}=fixture();const owner='111111111111111111';
  b.config.adminUserId=owner;b.access=new AccessPolicy(null,'guild',owner);b.access.data.enabled=false;
  const guild=b.client.guilds.cache.get('guild');guild.voiceStates.cache.set(owner,{channelId:'voice'});
  let stopped=0;b.stop=()=>{stopped++;};b.music={channel:'voice'};
  b.applyAccessPolicy();assert.equal(stopped,0);
  guild.voiceStates.cache.delete(owner);b.applyAccessPolicy();assert.equal(stopped,1);
});
