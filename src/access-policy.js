import {readFileSync,mkdirSync,writeFileSync,renameSync,unlinkSync} from 'node:fs';
import {dirname} from 'node:path';
import {randomBytes} from 'node:crypto';
export const scopes=['bot','cinema','music'];
export const discordUserId=id=>typeof id==='string'&&/^\d{17,20}$/.test(id);
const err=(message,status=400)=>Object.assign(new Error(message),{status});
const fresh=()=>({revision:0,enabled:true,defaults:{bot:true,cinema:true,music:true},users:{},guilds:{},roles:{},channels:{},activityChannels:{},updatedBy:null,updatedAt:null});
const rulesValid=rules=>rules&&typeof rules==='object'&&!Array.isArray(rules)&&Object.keys(rules).length===3&&scopes.every(s=>['inherit','allow','deny'].includes(rules[s]));
const defaultsValid=value=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===3&&scopes.every(s=>typeof value[s]==='boolean');
function validate(data){
  if(!data||!Number.isSafeInteger(data.revision)||data.revision<0||typeof data.enabled!=='boolean'||!defaultsValid(data.defaults)||!data.users||typeof data.users!=='object'||Array.isArray(data.users)||Object.keys(data.users).length>2000)throw err('Fichier des autorisations invalide.',500);
  for(const [id,rules] of Object.entries(data.users))if(!discordUserId(id)||!rulesValid(rules))throw err('Fichier des autorisations invalide.',500);
  const guilds=data.guilds??{},roles=data.roles??{};
  if(!guilds||typeof guilds!=='object'||Array.isArray(guilds)||Object.keys(guilds).length>100||!roles||typeof roles!=='object'||Array.isArray(roles)||Object.keys(roles).length>100)throw err('Fichier des autorisations invalide.',500);
  for(const [id,value] of Object.entries(guilds))if(!discordUserId(id)||typeof value!=='boolean')throw err('Serveur invalide.',500);
  let count=0;for(const [guildId,group] of Object.entries(roles)){
    if(!discordUserId(guildId)||!group||typeof group!=='object'||Array.isArray(group))throw err('Rôle invalide.',500);
    for(const [roleId,rules] of Object.entries(group)){if(!discordUserId(roleId)||!rulesValid(rules)||++count>2000)throw err('Rôle invalide.',500);}
  }
  const channels=data.channels??{},activityChannels=data.activityChannels??{};
  const record=value=>value&&typeof value==='object'&&!Array.isArray(value);
  if(!record(channels)||Object.keys(channels).length>100||!record(activityChannels)||Object.keys(activityChannels).length>200)throw err('Salons invalides.',500);
  let channelCount=0;
  for(const [guildId,group] of Object.entries(channels)){
    if(!discordUserId(guildId)||!record(group)||typeof group.voice!=='boolean'||typeof group.text!=='boolean'||!record(group.rules))throw err('Salons invalides.',500);
    for(const [id,rule] of Object.entries(group.rules))if(!discordUserId(id)||!record(rule)||!['text','voice'].includes(rule.kind)||typeof rule.allowed!=='boolean'||++channelCount>5000)throw err('Salon invalide.',500);
  }
  for(const [id,guildId] of Object.entries(activityChannels))if(!discordUserId(id)||guildId!==null&&!discordUserId(guildId))throw err('Activity privée invalide.',500);
  return {revision:data.revision,enabled:data.enabled,defaults:{...data.defaults},users:structuredClone(data.users),guilds:structuredClone(guilds),roles:structuredClone(roles),channels:structuredClone(channels),activityChannels:structuredClone(activityChannels),updatedBy:discordUserId(data.updatedBy)?data.updatedBy:null,updatedAt:Number.isFinite(data.updatedAt)?data.updatedAt:null};
}
export class AccessPolicy{
  constructor(path=null,primaryGuildId=null,adminUserId=null){
    this.path=path;this.primaryGuildId=primaryGuildId;this.adminUserId=discordUserId(adminUserId)?adminUserId:null;this.data=fresh();
    if(path){try{this.data=validate(JSON.parse(readFileSync(path,'utf8')));}catch(e){if(e.code!=='ENOENT')throw e;}}
  }
  snapshot(){return structuredClone(this.data);}
  isExempt(user){return !!this.adminUserId&&user===this.adminUserId;}
  guildAllowed(guildId){return Object.hasOwn(this.data.guilds,guildId)?this.data.guilds[guildId]:(this.primaryGuildId===null||guildId===this.primaryGuildId);}
  hasRoles(guildId){return Object.keys(this.data.roles[guildId]||{}).length>0;}
  channelAllowed(guildId,channelId,kind='voice'){
    const group=this.data.channels[guildId];
    if(!group)return true;
    const rule=group.rules[channelId];
    return rule?.kind===kind?rule.allowed:group[kind]===true;
  }
  // An Activity without an installed bot can only be shared at an explicitly
  // approved location. Never bypass known guild bans or unevaluable role rules.
  externalAllowed(user,guildId,channelId){
    if(this.isExempt(user))return true;
    return Object.hasOwn(this.data.activityChannels,channelId)&&this.data.activityChannels[channelId]===guildId&&
      (guildId===null||this.data.guilds[guildId]!==false&&!this.hasRoles(guildId)&&this.channelAllowed(guildId,channelId,'voice'));
  }
  allowed(user,scope='bot',{guildId=this.primaryGuildId,roleIds=[],channelId,channelKind='voice',external=false}={}){
    if(!scopes.includes(scope))return false;
    if(this.isExempt(user))return true;
    const {enabled,defaults,users,roles}=this.data;
    const resolve=s=>{
      const individual=users[user]?.[s];if(individual==='allow'||individual==='deny')return individual==='allow';
      const roleRules=[guildId,...roleIds].map(id=>roles[guildId]?.[id]?.[s]);
      if(roleRules.includes('deny'))return false;if(roleRules.includes('allow'))return true;
      return defaults[s];
    };
    return enabled&&(external?this.externalAllowed(user,guildId,channelId):this.guildAllowed(guildId)&&(channelId===undefined||this.channelAllowed(guildId,channelId,channelKind)))&&resolve('bot')&&(scope==='bot'||scopes.includes(scope)&&resolve(scope));
  }
  assert(user,scope='bot',context){if(!this.allowed(user,scope,context))throw err('Accès désactivé par l’administrateur.',403);}
  update(actor,input){
    if(!discordUserId(actor)||!input||typeof input!=='object')throw err('Modification invalide.');
    if(input.revision!==this.data.revision)throw err('Les autorisations ont changé. Actualise le panneau.',409);
    const next=this.snapshot();
    if(input.action==='defaults'){
      if(typeof input.enabled!=='boolean'||!defaultsValid(input.defaults))throw err('Autorisations invalides.');
      next.enabled=input.enabled;next.defaults={...input.defaults};
    }else if(input.action==='user'){
      if(!discordUserId(input.userId)||!rulesValid(input.rules))throw err('Identifiant Discord ou règles invalides.');
      if(scopes.every(s=>input.rules[s]==='inherit'))delete next.users[input.userId];
      else next.users[input.userId]={...input.rules};
    }else if(input.action==='guild'){
      if(!discordUserId(input.guildId)||typeof input.allowed!=='boolean')throw err('Serveur invalide.');
      next.guilds[input.guildId]=input.allowed;
    }else if(input.action==='channelDefaults'){
      if(!discordUserId(input.guildId)||typeof input.voice!=='boolean'||typeof input.text!=='boolean')throw err('Règles de salons invalides.');
      next.channels[input.guildId]={voice:input.voice,text:input.text,rules:next.channels[input.guildId]?.rules||{}};
    }else if(input.action==='channel'){
      if(!discordUserId(input.guildId)||!discordUserId(input.channelId)||!['text','voice'].includes(input.kind)||input.allowed!==null&&typeof input.allowed!=='boolean')throw err('Salon invalide.');
      const group=next.channels[input.guildId]??={voice:true,text:true,rules:{}};
      if(input.allowed===null)delete group.rules[input.channelId];
      else group.rules[input.channelId]={kind:input.kind,allowed:input.allowed};
    }else if(input.action==='activityChannel'){
      if(!discordUserId(input.channelId)||typeof input.allowed!=='boolean'||input.guildId!==null&&!discordUserId(input.guildId))throw err('Salon Activity invalide.');
      if(input.allowed)next.activityChannels[input.channelId]=input.guildId;
      else delete next.activityChannels[input.channelId];
    }else if(input.action==='role'){
      if(!discordUserId(input.guildId)||!discordUserId(input.roleId)||!rulesValid(input.rules))throw err('Rôle ou règles invalides.');
      next.roles[input.guildId]??={};
      if(scopes.every(s=>input.rules[s]==='inherit'))delete next.roles[input.guildId][input.roleId];
      else next.roles[input.guildId][input.roleId]={...input.rules};
      if(!Object.keys(next.roles[input.guildId]).length)delete next.roles[input.guildId];
    }else throw err('Action inconnue.');
    next.revision++;next.updatedBy=actor;next.updatedAt=Date.now();const validated=validate(next);
    if(this.path){
      mkdirSync(dirname(this.path),{recursive:true,mode:0o700});
      const tmp=this.path+'.'+randomBytes(8).toString('hex')+'.tmp';
      try{writeFileSync(tmp,JSON.stringify(validated,null,2)+'\n',{mode:0o600,flag:'wx'});renameSync(tmp,this.path);}
      finally{try{unlinkSync(tmp);}catch(e){if(e.code!=='ENOENT')throw e;}}
    }
    this.data=validated;return this.snapshot();
  }
}
