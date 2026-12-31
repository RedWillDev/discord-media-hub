// The interaction callback is trusted server-side evidence, unlike a client-supplied host ID.
export const validInstanceId=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,200}$/.test(value);
export const HOST_GRACE=30_000;
const LAUNCH_TTL=120_000;
export class ActivityLaunches {
  constructor(clock=Date.now){this.clock=clock;this.hints=new Map();this.pending=new Map();this.sequence=0;}
  sweep(){
    for(const [id,hint] of this.hints)if(this.clock()-hint.at>LAUNCH_TTL)this.hints.delete(id);
  }
  begin(channel,user,tab=null){
    this.sweep();const at=this.clock(),order=++this.sequence;let resolve;
    const promise=new Promise(r=>{resolve=r;});
    const pending=this.pending.get(channel)||new Set();this.pending.set(channel,pending);pending.add(promise);
    return instanceId=>{
      // Multiple /cinema calls may join the same existing Activity. Never overwrite the first.
      if(validInstanceId(instanceId)){
        const old=this.hints.get(instanceId);
        if(!old||order<old.order){while(this.hints.size>=500&&!old)this.hints.delete(this.hints.keys().next().value);this.hints.set(instanceId,{channel,user,at,order,...(['cinema','music','admin'].includes(tab)?{tab}:{})});}
      }
      pending.delete(promise);if(!pending.size)this.pending.delete(channel);resolve();
    };
  }
  get(instanceId,channel){
    this.sweep();const hint=this.hints.get(instanceId);
    return hint?.channel===channel?hint:null;
  }
  async wait(channel){
    const pending=this.pending.get(channel);if(!pending?.size)return;
    let timer;
    try{await Promise.race([Promise.all([...pending]),new Promise(resolve=>{timer=setTimeout(resolve,3000);})]);}
    finally{clearTimeout(timer);}
  }
}
export async function verifyActivityInstance({fetcher,config,instanceId,user,channel,retries=true}){
  if(!validInstanceId(instanceId))throw Object.assign(new Error('Relance l’Activity : identifiant de séance manquant ou invalide.'),{status:400});
  const url='https://discord.com/api/v10/applications/'+encodeURIComponent(config.clientId)+'/activity-instances/'+encodeURIComponent(instanceId);
  // Discord may still be registering a participant while the iframe is starting.
  const attempts=retries?3:1;
  for(let attempt=0;attempt<attempts;attempt++){
    if(attempt)await new Promise(resolve=>setTimeout(resolve,attempt*300));
    let response;
    try{response=await fetcher(url,{headers:{Authorization:'Bot '+config.token},signal:AbortSignal.timeout(6000),redirect:'error'});}
    catch{throw Object.assign(new Error('Vérification Discord indisponible.'),{status:502});}
    if(response.status===404&&attempt+1<attempts)continue;
    if(response.status===404||response.status===403)throw Object.assign(new Error('Discord ne reconnaît pas cette Activity. Relance-la dans Discord.'),{status:403});
    if(!response.ok)throw Object.assign(new Error('Vérification Discord indisponible.'),{status:502});
    const data=await response.json();
    if(data.application_id!==config.clientId||data.instance_id!==instanceId||data.location?.kind!==(config.guildId===null?'pc':'gc')||data.location.channel_id!==channel||(config.guildId===null?data.location.guild_id!=null:data.location.guild_id!==config.guildId)||!Array.isArray(data.users))throw Object.assign(new Error('Tu dois être connecté à cette Activity dans le salon autorisé.'),{status:403});
    if(data.users.includes(user))return data;
  }
  throw Object.assign(new Error('Tu dois être connecté à cette Activity dans le salon autorisé.'),{status:403});
}
