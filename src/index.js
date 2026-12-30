import {readConfig} from './config.js';
import {Navidrome,Jellyfin} from './media.js';
import {Bot} from './bot.js';
import {createApp} from './server.js';
import {startupDiagnostic} from './startup.js';
import {AccessPolicy} from './access-policy.js';
let bot;
let stage='configuration';
try {
  const config=readConfig();
  const navidrome=config.music?new Navidrome(config.navidrome):null;
  const jellyfin=config.cinema?new Jellyfin(config.jellyfin):null;
  stage='autorisations';
  const access=new AccessPolicy('data/access-policy.json',config.guildId,config.adminUserId);
  stage='connexion Discord';
  bot=new Bot(config,navidrome,access);
  await bot.start();
  stage='serveur HTTP';
  const {app,close}=createApp({config,bot,jellyfin,navidrome,access});
  const server=app.listen(config.port,'0.0.0.0',()=>console.log('Media Hub prêt sur le port '+config.port));
  server.on('error',error=>{console.error('Démarrage impossible :',startupDiagnostic('serveur HTTP',error));process.exit(1);});
  function shutDown(){close();bot.liveDashboard.close();bot.stop();bot.client.destroy();server.close(()=>process.exit(0));setTimeout(()=>process.exit(0),5000).unref();}
  process.on('SIGINT',shutDown);process.on('SIGTERM',shutDown);
} catch(error) {
  console.error('Démarrage impossible :',startupDiagnostic(stage==='connexion Discord'?(bot?.startupStage||stage):stage,error));
  bot?.client.destroy();process.exit(1);
}
