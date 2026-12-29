import {StartupError} from './startup.js';

export function readConfig(env = process.env) {
  const fail=message=>{throw new StartupError('configuration',message);};
  function required(key) {
    const value = env[key]?.trim();
    if (!value) fail('Variable manquante : '+key);
    return value;
  }
  function snowflake(key,optional=false) {
    const value=optional?(env[key]?.trim()||''):required(key);
    if(value&&!/^\d{17,20}$/.test(value))fail(key+' doit être un identifiant Discord numérique de 17 à 20 chiffres, entre guillemets dans Compose.');
    return value;
  }
  function url(key) {
    const raw=required(key);
    let value;
    try{value=new URL(raw);}catch{fail(key+' est invalide : indique une URL complète avec http:// ou https://.');}
    if (!['http:', 'https:'].includes(value.protocol) || value.username || value.password || value.search || value.hash) fail(key+' invalide : utilise une URL HTTP(S) sans identifiants, paramètres ni fragment.');
    return value.href.replace(/\/$/, '');
  }
  const cinema=env.ENABLE_CINEMA!=='false',music=env.ENABLE_MUSIC!=='false';
  const bitrate=Number(env.JELLYFIN_MAX_BITRATE||4000000);
  const port=Number(env.PORT||3000);
  if(!Number.isInteger(port)||port<1||port>65535)fail('PORT invalide.');
  if(!Number.isFinite(bitrate)||bitrate<500000||bitrate>20000000)fail('JELLYFIN_MAX_BITRATE doit être compris entre 500000 et 20000000.');
  if(!cinema&&!music)fail('Active au moins un module.');
  function displayName(key,fallback) {
    const value=(env[key]||'').trim().replace(/\s+/g,' ');
    let result='';for(const character of value||fallback){if(result.length+character.length>40)break;result+=character;}
    return result||fallback;
  }
  const names={cinema:displayName('JELLYFIN_NAME','Jellyfin'),music:displayName('NAVIDROME_NAME','Navidrome')};
  function accent(key,fallback) {
    const raw=env[key]?.trim();
    if(!raw)return fallback;
    if(!/^#?[0-9a-fA-F]{6}$/.test(raw))fail(key+' doit être une couleur hexadécimale à six chiffres, par exemple "#E5484D".');
    return Number.parseInt(raw.replace(/^#/,''),16);
  }
  const dashboard={title:displayName('DASHBOARD_NAME','Media Hub'),musicColor:accent('NAVIDROME_COLOR',0xC23868),cinemaColor:accent('JELLYFIN_COLOR',0xE5484D)};
  const token=required('DISCORD_TOKEN');
  const clientId=snowflake('DISCORD_CLIENT_ID');
  const guildId=snowflake('DISCORD_GUILD_ID');
  const secret=cinema?required('DISCORD_CLIENT_SECRET'):'';
  const roleId=snowflake('DISCORD_ALLOWED_ROLE_ID',true);
  let jellyfin=null;
  if(cinema){
    const apiKey=env.JELLYFIN_API_KEY?.trim()||'';
    const username=env.JELLYFIN_USER?.trim()||'';
    const userId=env.JELLYFIN_USER_ID?.trim()||'';
    if(apiKey&&!/^[a-zA-Z0-9._~-]{1,256}$/.test(apiKey))fail('JELLYFIN_API_KEY invalide. Copie la clé API sans guillemets internes ni espaces.');
    if(apiKey&&userId&&!/^(?:[a-fA-F0-9]{32}|[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12})$/.test(userId))fail('JELLYFIN_USER_ID doit être un identifiant Jellyfin valide.');
    // The server-wide API key has no user identity. Always scope playback to an explicitly chosen account.
    if(apiKey&&!username&&!userId)fail('Avec JELLYFIN_API_KEY, renseigne JELLYFIN_USER (nom du compte dédié, sans mot de passe) ou JELLYFIN_USER_ID.');
    jellyfin={url:url('JELLYFIN_URL'),maxBitrate:bitrate,apiKey,username:apiKey?username:required('JELLYFIN_USER'),password:apiKey?'':required('JELLYFIN_PASSWORD'),userId:apiKey?userId:''};
  }
  const navidrome=music?{url:url('NAVIDROME_URL'),apiKey:env.NAVIDROME_API_KEY?.trim(),username:env.NAVIDROME_USER?.trim(),password:env.NAVIDROME_PASSWORD}:null;
  if(navidrome&&!navidrome.apiKey&&(!navidrome.username||!navidrome.password))fail('Navidrome : renseigne NAVIDROME_API_KEY ou NAVIDROME_USER et NAVIDROME_PASSWORD.');
  return {token,clientId,guildId,secret,roleId,port,cinema,music,names,dashboard,jellyfin,navidrome};
}
