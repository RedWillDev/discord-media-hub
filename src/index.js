import {readConfig} from './config.js';
import {Navidrome,Jellyfin} from './media.js';
import {Bot} from './bot.js';
import {createApp} from './server.js';
try {
  const config=readConfig();
  const navidrome=config.music?new Navidrome(config.navidrome):null;
  const jellyfin=config.cinema?new Jellyfin(config.jellyfin):null;
  const bot=new Bot(config,navidrome);
  await bot.start();
  const {app,close}=createApp({config,bot,jellyfin,navidrome});
  const server=app.listen(config.port,'0.0.0.0',()=>console.log('Media Hub prêt sur le port '+config.port));
  function shutDown(){close();bot.stop();bot.client.destroy();server.close(()=>process.exit(0));setTimeout(()=>process.exit(0),5000).unref();}
  process.on('SIGINT',shutDown);process.on('SIGTERM',shutDown);
} catch(e) {console.error('Démarrage impossible :',e?.message?.startsWith('Variable manquante')?e.message:'vérifie la configuration et la connexion Discord.');process.exit(1);}
