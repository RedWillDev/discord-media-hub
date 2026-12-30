import {icon} from './icons.js';
import {createDmPanel} from './dm-panel.js';
const scopes=['bot','cinema','music'],inherit=()=>({bot:'inherit',cinema:'inherit',music:'inherit'}),validId=id=>/^\d{17,20}$/.test(id);
export function createAdminPanel({document,api,onChanged=async()=>{}}){
  const $=id=>document.getElementById(id);
  const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
  const button=(label,fn,cls='ad-button')=>{const b=el('button',cls,label);b.type='button';b.addEventListener('click',fn);return b;};
  const options=(values,current)=>{const select=el('select');for(const [value,name] of values){const o=el('option','',name);o.value=value;select.append(o);}select.value=current;return select;};
  let data=null,busy=false,selectedGuild=null,selectedUser='',query='';
  const names={bot:'Bot',cinema:'Cinéma',music:'Musique'};
  const notice=(message,failed=false)=>{$('adNotice').hidden=false;$('adNotice').textContent=message;$('adNotice').dataset.error=String(failed);};
  let section='access';
  const dm=createDmPanel({document,api,notice,getMembers:()=>data?.members||[]});
  async function load(){
    if(section==='messages')return dm.load();
    if(busy)return;busy=true;$('adRefresh').disabled=true;
    try{data=await api('/admin');render();$('adNotice').hidden=true;}
    catch(e){notice(e.message||'Administration indisponible.',true);}finally{busy=false;$('adRefresh').disabled=false;}
  }
  async function save(change){
    if(busy||!data)return;busy=true;$('adRefresh').disabled=true;
    try{data=await api('/admin/policy',{...change,revision:data.policy.revision});render();notice('Autorisations enregistrées.');await onChanged();}
    catch(e){notice(e.message||'Modification impossible.',true);if(e.status===409){try{data=await api('/admin');render();}catch{}}}
    finally{busy=false;$('adRefresh').disabled=false;}
  }
  function rulesEditor(initial,onSave){
    const row=el('div','ad-rules'),controls={};
    for(const scope of scopes){
      const label=el('label','',names[scope]);const select=options([['inherit','Hériter'],['allow','Autoriser'],['deny','Bloquer']],initial?.[scope]||'inherit');controls[scope]=select;label.append(select);row.append(label);
    }
    const actions=el('div','ad-rule-actions');actions.append(button('Enregistrer',()=>onSave(Object.fromEntries(scopes.map(s=>[s,controls[s].value]))),'ad-button ad-primary'),button('Réinitialiser',()=>onSave(inherit())));row.append(actions);return row;
  }
  function renderGlobal(){
    const area=$('adGlobal'),{enabled,defaults}=data.policy;
    const emergency=el('label','ad-toggle'),checkbox=el('input');checkbox.type='checkbox';checkbox.checked=enabled;
    const text=el('span','');text.append(el('strong','','Bot actif'),el('small','',data.adminExempt?'Désactive-le pour bloquer immédiatement tous les accès sauf ton compte.':'Désactive-le pour bloquer immédiatement les accès aux médias.'));emergency.append(checkbox,text);
    const fields=el('div','ad-rules'),controls={};
    for(const scope of scopes){const label=el('label','',names[scope]+' par défaut'),select=options([['true','Autoriser'],['false','Bloquer']],String(defaults[scope]));controls[scope]=select;label.append(select);fields.append(label);}
    area.replaceChildren(emergency,fields,button('Appliquer les règles globales',()=>save({action:'defaults',enabled:checkbox.checked,defaults:Object.fromEntries(scopes.map(s=>[s,controls[s].value==='true']))}),'ad-button ad-primary'));
    $('adGlobalStatus').textContent=enabled?'Actif':'Suspendu';$('adGlobalStatus').dataset.enabled=String(enabled);
  }
  function renderGuilds(){
    const box=$('adGuilds');const guilds=data.guilds||[];
    if(!guilds.some(g=>g.id===selectedGuild))selectedGuild=guilds.find(g=>g.primary)?.id||guilds[0]?.id;
    const list=el('div','ad-guild-list');
    for(const guild of guilds){
      const active=data.policy.guilds?.[guild.id]??guild.primary;const row=el('div','ad-guild-row');
      const info=el('div','ad-guild-name');info.append(el('strong','',guild.name),el('small','',guild.primary?'Serveur principal':guild.id));
      const badge=el('span','ad-state',active?'Autorisé':'Bloqué');badge.dataset.enabled=String(active);
      row.append(info,badge,button(selectedGuild===guild.id?'Rôles sélectionnés':'Gérer les rôles',()=>{selectedGuild=guild.id;renderGuilds();}),button(active?'Bloquer':'Autoriser',()=>save({action:'guild',guildId:guild.id,allowed:!active}),active?'ad-button ad-danger':'ad-button ad-primary'));list.append(row);
    }
    if(!guilds.length)list.append(el('p','ad-muted','Aucun serveur disponible.'));
    box.replaceChildren(list);
    const roleBox=$('adRoles'),guild=guilds.find(g=>g.id===selectedGuild);
    if(!guild){roleBox.replaceChildren(el('p','ad-muted','Sélectionne un serveur.'));return;}
    const configured=data.policy.roles?.[guild.id]||{},choices=guild.roles||[];
    const heading=el('h3','',guild.name),roleSelect=options(choices.map(r=>[r.id,r.name]),choices.find(r=>configured[r.id])?.id||choices[0]?.id);
    const editor=el('div','ad-entity');
    const draw=()=>{const role=choices.find(r=>r.id===roleSelect.value);editor.replaceChildren();if(role)editor.append(rulesEditor(configured[role.id],rules=>save({action:'role',guildId:guild.id,roleId:role.id,rules})));};
    roleSelect.setAttribute('aria-label','Rôle Discord');roleSelect.addEventListener('change',draw);draw();
    const listRules=el('div','ad-existing');for(const [id,rules] of Object.entries(configured)){const role=choices.find(r=>r.id===id);listRules.append(button((role?.name||id)+' · '+scopes.map(s=>names[s]+': '+({allow:'autorisé',deny:'bloqué',inherit:'défaut'})[rules[s]]).join(' / '),()=>{roleSelect.value=id;draw();}));}
    roleBox.replaceChildren(heading,roleSelect,editor,listRules);
  }
  function renderUsers(){
    const root=$('adUsers'),users=data.policy.users||{},members=new Map((data.members||[]).map(u=>[u.id,u]));
    for(const id of Object.keys(users))if(!members.has(id))members.set(id,{id,name:'Utilisateur Discord'});
    if(validId(selectedUser)&&!members.has(selectedUser))members.set(selectedUser,{id:selectedUser,name:'Utilisateur Discord'});
    const filter=query.toLocaleLowerCase(),list=el('div','ad-member-list');
    for(const user of [...members.values()].filter(u=>!filter||u.name.toLocaleLowerCase().includes(filter)||u.id.includes(filter)).slice(0,200)){
      const row=button(' ',()=>{selectedUser=user.id;renderUsers();},'ad-member');row.replaceChildren(el('strong','',user.name),el('small','',user.id),el('span','ad-muted',users[user.id]?'Personnalisé':'Par défaut'));row.setAttribute('aria-pressed',String(selectedUser===user.id));list.append(row);
    }
    if(!list.children.length)list.append(el('p','ad-muted','Aucun membre trouvé. Tu peux saisir son identifiant Discord.'));
    root.replaceChildren(list);
    const editor=$('adUserEditor'),member=members.get(selectedUser);
    if(member){const title=el('div','ad-user-title');title.append(el('h3','',member.name),el('small','ad-muted',member.id));editor.replaceChildren(title,rulesEditor(users[member.id],rules=>save({action:'user',userId:member.id,rules})));}
    else editor.replaceChildren(el('p','ad-muted','Sélectionne un membre ou saisis son identifiant.'));
  }
  function render(){renderGlobal();renderGuilds();renderUsers();}
  function setSection(value){
    section=value;
    $('adAccessSections').hidden=value!=='access';$('adMessagesSection').hidden=value!=='messages';
    $('adAccessTab').setAttribute('aria-pressed',String(value==='access'));$('adMessagesTab').setAttribute('aria-pressed',String(value==='messages'));
    $('adNotice').hidden=true;void load();
  }
  $('adAccessTab').addEventListener('click',()=>setSection('access'));
  $('adMessagesTab').addEventListener('click',()=>setSection('messages'));
  $('adMessagesTab').prepend(icon(document,'message-circle'));
  $('adRefresh').addEventListener('click',()=>void load());
  $('adMemberSearch').addEventListener('input',()=>{query=$('adMemberSearch').value.trim();if(data)renderUsers();});
  $('adAddUser').addEventListener('submit',e=>{e.preventDefault();const id=$('adUserId').value.trim();if(!validId(id)){notice('Copie un identifiant utilisateur Discord valide.',true);return;}selectedUser=id;query='';$('adMemberSearch').value='';$('adUserId').value='';if(data)renderUsers();});
  $('adRefresh').prepend(icon(document,'repeat'));
  setInterval(()=>{if(section==='messages'&&!$('admin').hidden)void dm.load({silent:true});},15000);
  return {load};
}
