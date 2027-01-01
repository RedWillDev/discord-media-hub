import {readFile,mkdir,writeFile,rename} from 'node:fs/promises';
import {dirname} from 'node:path';
import {MessageFlags} from 'discord.js';
import {dashboardPayload,menuPrefix} from './dashboard.js';

const snowflake=id=>typeof id==='string'&&/^\d{17,20}$/.test(id);
const gone=error=>[10003,10008,50001].includes(Number(error?.code));
function containsSearch(components=[]){return components.some(c=>c.customId===menuPrefix+'search'||c.custom_id===menuPrefix+'search'||containsSearch(c.components||[]));}
export function isMusicDashboard(message,botId,guildId){
  return message?.author?.id===botId&&message.guildId===guildId&&!message.flags?.has(MessageFlags.Ephemeral)&&containsSearch(message.components);
}

// One public live panel per configured guild. Only Discord message IDs are saved.
export class LiveDashboard {
  constructor({config,nav,snapshot,canPublish=()=>true,path='data/dashboard.json'}) {
    this.config=config;this.nav=nav;this.snapshot=snapshot;this.canPublish=canPublish;this.path=path;
    this.message=null;this.last=null;this.coverKey=null;this.coverFile=null;this.attachment=null;
    this.busy=false;this.pending=false;this.closed=false;this.lastEdit=0;
  }
  async start(client){
    if(!this.config.music)return;
    try{
      const saved=JSON.parse(await readFile(this.path,'utf8'));
      if(saved.guildId===this.config.guildId&&snowflake(saved.channelId)&&snowflake(saved.messageId)){
        const channel=await client.channels.fetch(saved.channelId);
        const message=await channel?.messages?.fetch(saved.messageId);
        if(isMusicDashboard(message,client.user.id,this.config.guildId)&&!this.message)this.register(message,false);
      }
    }catch(error){if(error.code!=='ENOENT'&&!gone(error))console.warn('Panneau musical non restauré ; relance /dashboard si nécessaire.');}
    this.interval=setInterval(()=>this.request(),10000);this.interval.unref();
  }
  register(message,persist=true){
    if(this.closed||!message?.id)return;
    this.message=message;this.last=null;this.coverKey=null;this.coverFile=null;this.attachment=null;
    if(persist) {
      const ref={guildId:message.guildId,channelId:message.channelId,messageId:message.id};
      // Serialize writes so rapid installations cannot save an older panel last.
      this.write=(this.write||Promise.resolve()).then(async()=>{
        await mkdir(dirname(this.path),{recursive:true});
        await writeFile(this.path+'.tmp',JSON.stringify(ref),{mode:0o600});
        await rename(this.path+'.tmp',this.path);
      }).catch(()=>console.warn('Identifiant du panneau non sauvegardé ; le panneau reste actif.'));
    }
    this.request();
  }
  adopt(message,botId){if(!this.message&&isMusicDashboard(message,botId,this.config.guildId))this.register(message);}
  request(){
    if(!this.message||this.closed)return;
    this.pending=true;
    if(this.busy||this.timer)return;
    this.timer=setTimeout(()=>{this.timer=null;void this.refresh();},Math.max(500,2000-(Date.now()-this.lastEdit)));
    this.timer.unref();
  }
  async refresh(){
    if(!this.message||this.closed||this.busy)return;
    this.pending=false;this.busy=true;
    const message=this.message;
    try{
      const visible=()=>this.canPublish(message)?this.snapshot():{current:null,queue:[],queueCount:0,status:'idle'};
      let state=visible();
      const key=state.current?(state.current.coverArt||state.current.id):null;
      if(key!==this.coverKey){
        this.coverKey=key;this.coverFile=null;this.attachment=null;
        if(key) {
          let cover=null;try {cover=await this.nav.cover(state.current);}catch{}
          if(this.message!==message||this.closed)return;
          this.coverFile=cover;
          state=visible();
          if((state.current?(state.current.coverArt||state.current.id):null)!==key){this.pending=true;return;}
        }
      }
      const name=this.attachment?.name||this.coverFile?.name;
      const payload=dashboardPayload(this.config,state,name);
      const signature=JSON.stringify(payload.components.map(c=>c.toJSON()));
      if(signature===this.last)return;
      let updated;
      try {
        updated=await message.edit({...payload,attachments:this.attachment?[{id:this.attachment.id}]:[],...(this.coverFile&&!this.attachment?{files:[this.coverFile]}:{})});
      }catch(error){
        if(!name||![50013,50035,40005].includes(Number(error?.code)))throw error;
        // Missing Attach Files or rejected artwork must not prevent text updates.
        this.coverFile=null;this.attachment=null;
        updated=await message.edit({...dashboardPayload(this.config,state),attachments:[]});
      }
      if(this.message!==message||this.closed)return;
      this.message=updated||message;this.lastEdit=Date.now();
      this.attachment=name?updated?.attachments?.find(a=>a.name===name)||null:null;
      if(this.attachment)this.coverFile=null;
      this.last=JSON.stringify(dashboardPayload(this.config,state,this.attachment?.name||this.coverFile?.name).components.map(c=>c.toJSON()));
    }catch(error){
      if(this.message===message){if(gone(error)){this.message=null;this.last=null;}else {this.lastEdit=Date.now();console.warn('Impossible d’actualiser le panneau musical.');}}
    }finally{this.busy=false;if(this.pending)this.request();}
  }
  close(){this.closed=true;clearInterval(this.interval);clearTimeout(this.timer);}
}
