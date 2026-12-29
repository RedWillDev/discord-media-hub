export class StartupError extends Error {
  constructor(stage,message) { super(message);this.name='StartupError';this.stage=stage; }
}
const hints={
  TokenInvalid:'DISCORD_TOKEN est invalide. Copie le Bot Token (onglet Bot), pas le Client Secret.',
  TOKEN_INVALID:'DISCORD_TOKEN est invalide. Copie le Bot Token (onglet Bot).',
  40001:'Authentification Discord refusée. Vérifie DISCORD_TOKEN.',
  50001:'Accès manquant : invite le bot dans le bon serveur Discord et vérifie les permissions.',
  50013:'Permissions insuffisantes. Réinvite le bot avec bot et applications.commands.',
  10004:'Serveur Discord introuvable. Vérifie DISCORD_GUILD_ID et que le bot est bien invité.',
  ECONNREFUSED:'Connexion refusée. Vérifie la connectivité réseau du conteneur.',
  ENOTFOUND:'Nom de domaine introuvable. Vérifie le DNS du conteneur.',
  EAI_AGAIN:'Résolution DNS temporairement indisponible.',
  ETIMEDOUT:'Connexion expirée. Vérifie le réseau et le pare-feu.',
  ECONNRESET:'Connexion interrompue. Vérifie le réseau.',
  UND_ERR_CONNECT_TIMEOUT:'Connexion expirée. Vérifie le réseau.',
  EADDRINUSE:'Port HTTP déjà utilisé.'
};
export function startupDiagnostic(stage,error) {
  if(error instanceof StartupError)return '['+error.stage+'] '+error.message;
  const code=String(error?.code||error?.cause?.code||'');
  if(Object.hasOwn(hints,code))return '['+stage+'] '+hints[code]+' (code '+code+')';
  const status=Number(error?.status);
  if(status===401)return '['+stage+'] Discord refuse l’authentification (HTTP 401). Vérifie le Bot Token.';
  if(status===403)return '['+stage+'] Accès Discord refusé (HTTP 403). Vérifie l’invitation et les permissions du bot.';
  if(status===404)return '['+stage+'] Ressource Discord introuvable (HTTP 404). Vérifie les identifiants.';
  return '['+stage+'] Erreur inattendue'+(Number.isInteger(status)&&status>=400&&status<=599?' (HTTP '+status+')':'')+'. Vérifie la configuration et le réseau.';
}
