import {icon} from './icons.js';
const validId=id=>/^\d{17,20}$/.test(id);
const labels={once:'Une seule fois',daily:'Tous les jours',weekly:'Toutes les semaines'};
const states={active:'Programmé',paused:'En pause',completed:'Terminé',sending:'En cours'};
const results={sent:'Envoyé',failed:'Échec',missed:'Manqué',unknown:'Non confirmé'};
const localInput=timestamp=>{
  const d=new Date(timestamp),pad=v=>String(v).padStart(2,'0');
  return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())+'T'+pad(d.getHours())+':'+pad(d.getMinutes());
};
const dateLabel=(timestamp,zone)=>new Intl.DateTimeFormat('fr-FR',{dateStyle:'medium',timeStyle:'short',timeZone:zone}).format(new Date(timestamp));
export function createDmPanel({document,api,notice,getMembers=()=>[]}){
  const $=id=>document.getElementById(id);
  const el=(tag,cls,value)=>{const node=document.createElement(tag);if(cls)node.className=cls;if(value!==undefined)node.textContent=value;return node;};
  const action=(label,fn,cls='ad-button')=>{const b=el('button',cls,label);b.type='button';b.addEventListener('click',fn);return b;};
  const timezone=Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC';
  let data=null,busy=false,editing=null;
  $('dmTimezone').textContent='Fuseau local : '+timezone;
  $('dmWhen').value=localInput(Math.ceil((Date.now()+5*60000)/60000)*60000);
  $('dmMessage').addEventListener('input',()=>{$('dmLength').textContent=$('dmMessage').value.length.toLocaleString('fr-FR')+' / 2 000 caractères';});
  function reset(){
    editing=null;$('dmForm').reset();$('dmWhen').value=localInput(Math.ceil((Date.now()+5*60000)/60000)*60000);
    $('dmFormTitle').textContent='Nouveau message';$('dmSave').textContent='Programmer';$('dmLength').textContent='0 / 2 000 caractères';$('dmCancel').hidden=true;
  }
  function fill(job){
    editing={id:job.id,revision:job.revision};
    $('dmRecipient').value=job.recipientId;$('dmMessage').value=job.message;$('dmRepeat').value=job.repeat;$('dmConsent').checked=false;
    $('dmWhen').value=localInput(Math.max(job.nextAt,Math.ceil((Date.now()+60000)/60000)*60000));
    $('dmFormTitle').textContent='Modifier le message';$('dmSave').textContent='Enregistrer';$('dmCancel').hidden=false;
    $('dmLength').textContent=job.message.length.toLocaleString('fr-FR')+' / 2 000 caractères';$('dmRecipient').focus();
  }
  function render(){
    const members=getMembers(),memberMap=new Map(members.map(m=>[m.id,m.name]));
    $('dmMembers').replaceChildren(...members.map(m=>{const o=el('option');o.value=m.id;o.label=m.name;return o;}));
    const jobs=[...data.jobs].sort((a,b)=>(a.state==='completed')-(b.state==='completed')||a.nextAt-b.nextAt);
    const count=jobs.filter(j=>['active','sending'].includes(j.state)).length;
    $('dmCount').textContent=count+' actif'+(count===1?'':'s')+' · '+jobs.length+' au total';
    $('dmStatus').textContent=data.enabled?'Actifs':'Suspendus';$('dmStatus').dataset.enabled=String(data.enabled);
    $('dmToggle').textContent=data.enabled?'Tout suspendre':'Réactiver les envois';
    const nodes=[];
    for(const job of jobs){
      const row=el('article','ad-dm-job'),top=el('div','ad-dm-job-top'),who=el('div','ad-dm-who'),badge=el('span','ad-state',states[job.state]);
      badge.dataset.enabled=String(job.state==='active'||job.state==='sending');
      who.append(el('strong','',memberMap.get(job.recipientId)||'Utilisateur Discord'),el('small','',job.recipientId));
      top.append(who,badge);
      const schedule=el('div','ad-dm-meta');
      schedule.append(icon(document,'calendar'),el('span','', (job.state==='active'||job.state==='sending'?'Prochain envoi : ':'Créneau : ')+dateLabel(job.nextAt,job.timeZone)+' · '+job.timeZone),el('span','ad-muted',labels[job.repeat]));
      row.append(top,el('p','ad-dm-message',job.message),schedule);
      if(job.last){
        const result=el('div','ad-dm-result');result.dataset.result=job.last.status;
        result.append(el('strong','',results[job.last.status]+' · '+dateLabel(job.last.at,job.timeZone)),el('small','',job.last.detail));row.append(result);
      }
      if(data.optOut.includes(job.recipientId))row.append(el('small','ad-dm-optout','Le destinataire a désactivé les messages programmés.'));
      const buttons=el('div','ad-rule-actions');
      if(job.state!=='sending'){
        const modify=action('Modifier',()=>fill(job));buttons.append(modify);
        if(job.state==='active')buttons.append(action('Pause',()=>void change({action:'pause',id:job.id,revision:job.revision})));
        if(job.state==='paused'&&job.nextAt>data.now&&!data.optOut.includes(job.recipientId))buttons.append(action('Reprendre',()=>void change({action:'resume',id:job.id,revision:job.revision})));
        buttons.append(action('Supprimer',()=>void change({action:'delete',id:job.id,revision:job.revision}),'ad-button ad-danger'));
      }
      row.append(buttons);nodes.push(row);
    }
    $('dmJobs').replaceChildren(...(nodes.length?nodes:[el('p','ad-muted','Aucun message programmé. Crée ton premier rappel avec le formulaire.')]));
  }
  function controls(){ $('dmSave').disabled=busy||!data;$('dmToggle').disabled=busy||!data;$('adRefresh').disabled=busy; }
  async function load({silent=false}={}){
    if(busy)return;busy=true;controls();
    try{data=await api('/admin/messages');render();if(!silent)$('adNotice').hidden=true;}
    catch(e){if(!silent)notice(e.message||'Messages programmés indisponibles.',true);}
    finally{busy=false;controls();}
  }
  async function change(input){
    if(busy||!data)return;busy=true;controls();
    try{
      data=await api('/admin/messages',input);
      if(['create','edit'].includes(input.action)||input.action==='delete'&&editing?.id===input.id)reset();
      render();notice(['create','edit'].includes(input.action)?'Message programmé.':'Programmations mises à jour.');
    }catch(e){notice(e.message||'Modification impossible.',true);if(e.status===409){try{data=await api('/admin/messages');render();}catch{}}}
    finally{busy=false;controls();}
  }
  $('dmCancel').addEventListener('click',reset);
  $('dmToggle').addEventListener('click',()=>void change({action:'enabled',enabled:!data.enabled,revision:data.revision}));
  $('dmForm').addEventListener('submit',e=>{
    e.preventDefault();const recipientId=$('dmRecipient').value.trim(),message=$('dmMessage').value,nextAt=new Date($('dmWhen').value).getTime(),consent=$('dmConsent').checked;
    if(!validId(recipientId)||!message.trim()||message.length>2000||!Number.isFinite(nextAt)||localInput(nextAt)!==$('dmWhen').value||nextAt<=Date.now()||!consent){notice('Vérifie le destinataire, le texte, la date future et son accord.',true);return;}
    void change({action:editing?'edit':'create',...editing,recipientId,message,nextAt,repeat:$('dmRepeat').value,timeZone:timezone,consent});
  });
  return {load};
}
