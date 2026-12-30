import {readFileSync,mkdirSync,writeFileSync,renameSync,unlinkSync} from 'node:fs';
import {dirname} from 'node:path';
import {randomBytes} from 'node:crypto';
import {discordUserId} from './access-policy.js';

const err=(message,status=400)=>Object.assign(new Error(message),{status});
const repeats=['once','daily','weekly'],states=['active','paused','completed','sending'];
const statuses=['sent','failed','missed','unknown'];
const MAX_JOBS=50,MAX_ACTIVE=30,MAX_PER_USER=3,MAX_OPT_OUT=2000;
const GRACE=5*60_000,DAY=86400_000;
const empty=()=>({enabled:true,revision:0,jobs:[],optOut:[]});
const idValid=id=>typeof id==='string'&&/^[a-f0-9]{24}$/.test(id);
const saneTime=t=>Number.isSafeInteger(t)&&t>=0&&t<=8640000000000000;
const zoneValid=zone=>typeof zone==='string'&&zone.length<=100&&(()=>{try{new Intl.DateTimeFormat('fr-FR',{timeZone:zone});return true;}catch{return false;}})();
const textValid=value=>typeof value==='string'&&value.trim().length>0&&value.length<=2000;
const formatter=zone=>new Intl.DateTimeFormat('en-CA',{timeZone:zone,calendar:'gregory',numberingSystem:'latn',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
function localParts(timestamp,zone){
  const parts=Object.fromEntries(formatter(zone).formatToParts(new Date(timestamp)).filter(p=>p.type!=='literal').map(p=>[p.type,+p.value]));
  return parts;
}
const localEpoch=p=>Date.UTC(p.year,p.month-1,p.day,p.hour||0,p.minute||0,p.second||0);
function sameWall(a,b){return ['year','month','day','hour','minute'].every(k=>a[k]===b[k]);}
// Find the actual UTC instant of a local wall-clock minute, including DST folds.
// A skipped wall-clock time has no candidate and is omitted rather than shifted.
function wallTime(parts,zone){
  const target=localEpoch(parts),offsets=new Set();
  for(const delta of [-DAY,0,DAY]){
    const sample=target+delta;offsets.add(localEpoch(localParts(sample,zone))-sample);
  }
  return [...offsets].map(offset=>target-offset).filter(t=>sameWall(localParts(t,zone),parts)).sort((a,b)=>a-b)[0]??null;
}
export function nextOccurrence(job,after){
  if(job.repeat==='once')return null;
  const anchor=localParts(job.nextAt,job.timeZone),now=localParts(after,job.timeZone);
  const day=Date.UTC(now.year,now.month-1,now.day),weekday=new Date(Date.UTC(anchor.year,anchor.month-1,anchor.day)).getUTCDay();
  for(let n=0;n<16;n++){
    const date=new Date(day+n*DAY);
    if(job.repeat==='weekly'&&date.getUTCDay()!==weekday)continue;
    const candidate=wallTime({year:date.getUTCFullYear(),month:date.getUTCMonth()+1,day:date.getUTCDate(),hour:anchor.hour,minute:anchor.minute},job.timeZone);
    if(candidate!==null&&candidate>after)return candidate;
  }
  throw err('Impossible de calculer la prochaine occurrence.');
}
function validate(data){
  if(!data||typeof data.enabled!=='boolean'||!Number.isSafeInteger(data.revision)||data.revision<0||!Array.isArray(data.jobs)||data.jobs.length>MAX_JOBS||!Array.isArray(data.optOut)||data.optOut.length>MAX_OPT_OUT||data.optOut.some(id=>!discordUserId(id)))throw err('Fichier des messages programmés invalide.',500);
  const ids=new Set();
  for(const j of data.jobs){
    if(!idValid(j.id)||ids.has(j.id)||!discordUserId(j.recipientId)||!textValid(j.message)||!repeats.includes(j.repeat)||!zoneValid(j.timeZone)||!saneTime(j.nextAt)||!states.includes(j.state)||!Number.isSafeInteger(j.revision)||j.revision<0||!saneTime(j.createdAt)||j.last&&(!statuses.includes(j.last.status)||!saneTime(j.last.at)||!saneTime(j.last.scheduledAt)||typeof j.last.detail!=='string'||j.last.detail.length>150))throw err('Message programmé invalide.',500);
    ids.add(j.id);
  }
  return data;
}
function failureDetail(error){
  if(Number(error?.code)===50007)return 'Discord refuse les MP pour ce destinataire.';
  if(Number(error?.code)===10013)return 'Utilisateur Discord introuvable.';
  return 'Envoi non confirmé par Discord. Vérifie avant de reprogrammer.';
}
export class DmScheduler{
  constructor({path=null,send,ready=()=>true,clock=Date.now}={}){
    this.path=path;this.send=send;this.ready=ready;this.clock=clock;this.data=empty();this.timer=null;this.busy=false;this.lastDispatch=-Infinity;
    if(path){try{this.data=validate(JSON.parse(readFileSync(path,'utf8')));}catch(e){if(e.code!=='ENOENT')throw e;}}
    // An interruption between the Discord send and disk commit is ambiguous.
    // Never automatically replay such a send.
    if(this.data.jobs.some(j=>j.state==='sending')){
      const next=structuredClone(this.data);
      for(const j of next.jobs)if(j.state==='sending'){j.state='paused';j.revision++;j.last={status:'unknown',at:clock(),scheduledAt:j.nextAt,detail:'Envoi interrompu : résultat inconnu. Vérifie les MP avant de relancer.'};}
      this.commit(next);
    }
  }
  commit(next){
    next.revision=this.data.revision+1;validate(next);
    if(this.path){
      mkdirSync(dirname(this.path),{recursive:true,mode:0o700});
      const tmp=this.path+'.'+randomBytes(8).toString('hex')+'.tmp';
      try{writeFileSync(tmp,JSON.stringify(next,null,2)+'\n',{mode:0o600,flag:'wx'});renameSync(tmp,this.path);}
      finally{try{unlinkSync(tmp);}catch(e){if(e.code!=='ENOENT')throw e;}}
    }
    this.data=next;
  }
  snapshot(){return structuredClone({enabled:this.data.enabled,revision:this.data.revision,jobs:this.data.jobs,optOut:this.data.optOut,now:this.clock()});}
  limits(next,job){
    if(next.optOut.includes(job.recipientId))throw err('Ce destinataire a désactivé les messages programmés.',403);
    const others=next.jobs.filter(j=>j.id!==job.id&&['active','sending'].includes(j.state));
    if(others.length>=MAX_ACTIVE||others.filter(j=>j.recipientId===job.recipientId).length>=MAX_PER_USER)throw err('Limite de messages actifs atteinte (30 au total, 3 par destinataire).',409);
  }
  change(input){
    if(!input||typeof input!=='object')throw err('Modification invalide.');
    const next=structuredClone(this.data),now=this.clock();
    if(input.action==='enabled'){
      if(typeof input.enabled!=='boolean')throw err('État invalide.');
      if(input.revision!==next.revision)throw err('La liste a changé. Actualise-la.',409);
      next.enabled=input.enabled;
    }else if(input.action==='create'||input.action==='edit'){
      const {recipientId,message,repeat,timeZone,nextAt,consent}=input;
      if(!discordUserId(recipientId)||!textValid(message)||!repeats.includes(repeat)||!zoneValid(timeZone)||!saneTime(nextAt)||nextAt<now+1000||nextAt>now+366*DAY||nextAt%60000!==0||consent!==true)throw err('Vérifie le destinataire, le message, la date future et son accord.');
      const previous=input.action==='edit'?this.getJob(next,input):null;
      if(previous?.state==='sending')throw err('Envoi en cours.',409);
      if(!previous&&next.jobs.length>=MAX_JOBS)throw err('Supprime des anciennes programmations (50 maximum).',409);
      const job={id:previous?.id||randomBytes(12).toString('hex'),recipientId,message,repeat,timeZone,nextAt,state:'active',revision:(previous?.revision??-1)+1,createdAt:previous?.createdAt??now,last:previous?.last??null};
      this.limits(next,job);
      if(previous)next.jobs[next.jobs.findIndex(j=>j.id===previous.id)]=job;else next.jobs.push(job);
    }else{
      const job=this.getJob(next,input);
      if(job.state==='sending')throw err('Envoi en cours.',409);
      if(input.action==='delete')next.jobs=next.jobs.filter(j=>j.id!==job.id);
      else if(input.action==='pause'&&job.state==='active'){job.state='paused';job.revision++;}
      else if(input.action==='resume'&&job.state==='paused'){
        if(job.nextAt<=now)throw err('Choisis une nouvelle date future avec Modifier avant de reprendre.');
        this.limits(next,job);job.state='active';job.revision++;
      }else throw err('Action inconnue ou indisponible.');
    }
    this.commit(next);return this.snapshot();
  }
  getJob(data,input){
    const job=data.jobs.find(j=>j.id===input.id);
    if(!job)throw err('Programmation introuvable.',404);
    if(input.revision!==job.revision)throw err('La programmation a changé. Actualise-la.',409);
    return job;
  }
  setOptOut(user,blocked){
    if(!discordUserId(user)||typeof blocked!=='boolean')throw err('Utilisateur invalide.');
    const next=structuredClone(this.data);
    if(blocked){
      if(!next.optOut.includes(user)){
        if(next.optOut.length>=MAX_OPT_OUT)throw err('Liste indisponible.',503);
        next.optOut.push(user);
      }
      for(const job of next.jobs)if(job.recipientId===user&&job.state==='active'){job.state='paused';job.revision++;}
    }else next.optOut=next.optOut.filter(id=>id!==user);
    this.commit(next);
  }
  async tick(){
    if(this.busy||!this.data.enabled||!this.ready()||this.clock()-this.lastDispatch<5000)return;
    const now=this.clock(),due=this.data.jobs.filter(j=>j.state==='active'&&j.nextAt<=now).sort((a,b)=>a.nextAt-b.nextAt)[0];
    if(!due)return;this.busy=true;
    try{
      const next=structuredClone(this.data),job=next.jobs.find(j=>j.id===due.id);
      if(next.optOut.includes(job.recipientId)){job.state='paused';job.revision++;this.commit(next);return;}
      if(now-job.nextAt>GRACE){
        job.last={status:'missed',at:now,scheduledAt:job.nextAt,detail:'Créneau dépassé pendant l’arrêt ou la suspension.'};
        const future=nextOccurrence(job,now);job.nextAt=future??job.nextAt;job.state=future===null?'completed':'active';job.revision++;this.commit(next);return;
      }
      job.state='sending';job.revision++;this.commit(next);
      this.lastDispatch=now;
      let status='sent',detail='Envoyé par Discord.';
      try{await this.send(job.recipientId,job.message,randomBytes(12).toString('hex'));}catch(e){status='failed';detail=failureDetail(e);}
      const result=structuredClone(this.data),current=result.jobs.find(j=>j.id===job.id);
      current.last={status,at:this.clock(),scheduledAt:job.nextAt,detail};
      const future=nextOccurrence(current,this.clock());
      current.nextAt=future??current.nextAt;current.state=status==='failed'||result.optOut.includes(current.recipientId)?'paused':future===null?'completed':'active';current.revision++;
      this.commit(result);
    }finally{this.busy=false;}
  }
  start(){if(this.timer)return;this.timer=setInterval(()=>void this.tick().catch(()=>console.warn('Messages programmés : traitement interrompu.')),1000);this.timer.unref?.();}
  close(){clearInterval(this.timer);this.timer=null;}
}
