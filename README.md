# Discord Media Hub

Bot vocal Navidrome et Activity Discord pour regarder ensemble les vidéos Jellyfin auxquelles vous êtes autorisés à accéder. Pas de self-bot. Un seul conteneur, compatible avec SWAG ; interface en français.

**Version 0.3.9 — autorisations à chaud des serveurs, salons et appels privés.** Les tests locaux vérifient les API simulées et la compilation de l'interface. La lecture réelle, le proxy Discord, la lecture native et la connexion vocale DAVE doivent être validés sur ton installation. La vidéo est un lecteur Activity, pas un partage d'écran Go Live.

## Installation rapide avec l’image Docker (sans compilation)

L’image privée est publiée sur GitHub Container Registry (GHCR) pour Linux AMD64 et ARM64. Les tags sont `0.3.9` (version conseillée) et `latest`.

Depuis les [releases GitHub](https://github.com/RedWillDev/discord-media-hub/releases), récupère `compose.yaml`, `env.example` et, pour le cinéma, le fichier SWAG. Place les fichiers dans un dossier de ton serveur, copie `env.example` vers `.env` et configure les variables comme indiqué plus bas.

Pour télécharger l’image privée, crée un [token GitHub classique](https://github.com/settings/tokens/new) avec la permission minimale `read:packages`. Connecte-toi à GHCR depuis ton serveur ; saisis le token lorsqu’il te demande un mot de passe :

```bash
docker login ghcr.io -u RedWillDev
cp env.example .env
chmod 600 .env
nano .env
docker compose pull
docker compose up -d
docker compose logs -f discord-media-hub
```

Ne partage jamais le token GitHub, les secrets Discord ni les identifiants des serveurs média. Les identifiants média sont configurés sur ton serveur, pas dans l’image.

Si tu as cloné ce dépôt plutôt que téléchargé les assets, utilise `docker compose -f compose.release.yaml up -d` (et `docker compose -f compose.release.yaml pull`). Le fichier `compose.yaml` du dépôt conserve le mode de compilation local. Pour mettre à jour une image versionnée, change le tag dans `compose.yaml` ou la variable `MEDIA_HUB_IMAGE`, puis relance `docker compose pull && docker compose up -d`.

## 1. Créer l'application Discord

1. Ouvre <https://discord.com/developers/applications>, puis **New Application**. Nom : Media Hub.
2. Onglet **Bot** : crée/récupère le token et garde-le uniquement sur ton serveur. Aucun intent privilégié nécessaire.
3. **General Information** : copie l'Application ID.
4. **OAuth2** : récupère le Client Secret. Il est nécessaire pour le cinéma, pas pour un bot musique seul.
5. **Installation** : autorise Guild Install, avec les scopes `bot` et `applications.commands`. Permissions : View Channels, Connect, Speak, Send Messages, Read Message History (pour retrouver le panneau), Attach Files (pour les pochettes, facultatif). Ne donne pas Administrator. Utilise le lien d'installation pour ajouter le bot au serveur de ton choix.
6. Active le mode développeur de Discord (Paramètres utilisateur → Avancé), puis copie l'identifiant de ton serveur. Recommandé : crée un rôle « Media Hub », attribue-le aux utilisateurs autorisés, puis copie l'identifiant du rôle.
7. Dans OAuth2 → Redirects, ajoute `https://127.0.0.1` (URL de redirection fictive pour l’Embedded App SDK). Si tu veux le cinéma, active les **Activities** dans les paramètres de l'application (Enable Activities). Dans **URL Mappings**, associe le préfixe `/` à `discord-media-hub.ton-domaine.fr` (sans `https://`). Pour les premiers tests, utilise les paramètres de développement/test de l'Activity et invite tes testeurs selon les restrictions du portail.

## 2. Préparer tes serveurs média

- Jellyfin : crée un utilisateur non administrateur `discord`, avec accès uniquement aux bibliothèques prévues et permission de lire, avec transcodage audio autorisé, transcodage vidéo désactivé et remux autorisé. Le mot de passe reste dans `.env`. Si tu utilises une clé API à la place du mot de passe, suis le paragraphe ci-dessous.
- Navidrome : crée un compte non administrateur à accès limité, puis utilise sa clé API si ton serveur la propose, sinon son identifiant et son mot de passe. Ne réutilise pas ton compte administrateur.
- Utilise uniquement des contenus dont tu as l'autorisation de diffusion.

### Jellyfin : authentification facultative par clé API

Dans le tableau de bord administrateur Jellyfin, ouvre **Clés API**, crée une clé `Discord Media Hub` et garde-la uniquement sur le serveur. Dans ton Compose ou `.env`, configure :

```yaml
environment:
  JELLYFIN_URL: "http://jellyfin:8096"
  JELLYFIN_API_KEY: "ta_cle_api"
  JELLYFIN_USER: "discord"
```

La clé remplace `JELLYFIN_PASSWORD`, mais **le nom du compte dédié reste nécessaire** pour limiter les recherches et les lectures à son catalogue. Tu peux aussi renseigner `JELLYFIN_USER_ID` (identifiant du compte) à la place de `JELLYFIN_USER`. L'ID explicite prend la priorité sur le nom ; aucune sélection automatique d'un administrateur ni utilisation sans compte n'est effectuée. La clé API prend la priorité sur l'authentification par mot de passe. Sans clé, l'ancien mode fonctionne comme avant.

Une clé API Jellyfin est une autorisation à portée serveur, pas un jeton de compte limité. Elle est envoyée uniquement dans les en-têtes HTTP vers Jellyfin et jamais au navigateur. Le bot vérifie que les films demandés apparaissent dans le catalogue du compte choisi. Pour la sécurité maximale, préfère néanmoins le compte non administrateur avec mot de passe, car les permissions du compte sont alors imposées par Jellyfin indépendamment du bot. Ne communique jamais ta clé dans Discord ou dans un lien ; révoque-la dans Jellyfin si elle est compromise.

## 3. Installer le conteneur Docker

Depuis le serveur maison (Docker et Docker Compose installés) :

```bash
git clone https://github.com/RedWillDev/discord-media-hub.git
cd discord-media-hub
cp .env.example .env
chmod 600 .env
nano .env
```

Si le dépôt est privé, utilise ta méthode GitHub habituelle (SSH ou authentification HTTPS). Ne mets jamais le token du bot dans le dépôt.

Vérifie le réseau de SWAG et des serveurs média :

```bash
docker network ls
docker inspect swag --format '{{json .NetworkSettings.Networks}}'
docker inspect jellyfin --format '{{json .NetworkSettings.Networks}}'
docker inspect navidrome --format '{{json .NetworkSettings.Networks}}'
```

Renseigne le nom de réseau partagé dans `MEDIA_NETWORK`, ainsi que les variables Discord et les identifiants des services dans `.env`. Les URLs internes proposées sont des exemples : adapte les noms des conteneurs. Si les services n'ont pas de réseau commun, ajoute le nouveau conteneur à leurs réseaux Docker dans Compose, ou utilise leurs URLs HTTPS existantes. Ne publie pas de nouveaux ports directement.

```bash
docker compose up -d --build
docker compose logs -f discord-media-hub
```

Attends « Bot connecté ; commandes enregistrées » et « Media Hub prêt sur le port 3000 ».

## Personnaliser les noms

Les variables suivantes sont optionnelles et modifient uniquement le nom affiché dans le menu Discord, le lecteur Activity et les descriptions de commandes :

```yaml
environment:
  JELLYFIN_NAME: "RedFlix"
  NAVIDROME_NAME: "Redify"
```

Sans ces variables, les noms d'origine Jellyfin et Navidrome s'affichent. Relance le conteneur après modification et exécute à nouveau `/dashboard` pour poster le panneau avec les nouveaux noms. Tu peux supprimer l'ancien panneau depuis Discord.

## Apparence du panneau Discord

Le panneau utilise les composants Discord V2 : cartes à accents colorés, boutons regroupés, résultats de recherche et file d’attente en cartes privées. Tu peux conserver le thème par défaut ou personnaliser ces valeurs :

```yaml
environment:
  DASHBOARD_NAME: "Red Hub"
  NAVIDROME_COLOR: "#C23868"
  JELLYFIN_COLOR: "#E5484D"
```

Le nom et les couleurs sont facultatifs. Après modification, redéploie le conteneur et relance `/dashboard` pour poster le nouveau design. Aucun droit Embed Links supplémentaire n'est requis pour les composants V2.

## Installer le menu dans Discord

Crée un salon textuel (par exemple **#media-hub**), puis lance **`/dashboard`** avec un compte qui peut gérer le serveur. Le bot poste un panneau permanent avec recherche de titres (jusqu'à cinq à la fois), ajout d'albums et playlists, aléatoire, file d'attente et contrôles. Le lecteur public affiche automatiquement le titre, l’artiste, l’album, la pochette si disponible, le salon vocal, le temps écoulé, la durée et le prochain titre. La progression se rafraîchit toutes les dix secondes environ ; les changements de lecture sont actualisés plus rapidement. Les résultats et la file détaillée restent privés. Réserve le salon textuel aux personnes autorisées à voir tes médias. Tu peux épingler le message. Une nouvelle exécution de `/dashboard` crée un nouveau panneau qui devient le seul panneau actualisé automatiquement. Le volume `dashboard-data:/app/data` des fichiers Compose conserve son identifiant entre redéploiements. Sans ce volume, clique sur un bouton du panneau après recréation du conteneur pour le réactiver, ou relance `/dashboard`. Le bot doit pouvoir lire l’historique pour restaurer le panneau et joindre des fichiers pour afficher les pochettes.

Le bouton Cinéma indique le chat du salon vocal où lancer `/cinema`. Le partage du lecteur vidéo via l'Activity nécessite toujours sa configuration HTTPS. Les permissions et le rôle optionnel configurés sur le bot restent appliqués aux actions du menu.

## 4. Tester Navidrome (sans SWAG)

Rejoins un salon vocal du serveur configuré. Teste :

- `/play recherche:nom du morceau`
- `/album recherche:nom de l'album`
- `/playlist recherche:nom de la playlist`
- `/radio`, `/queue`, `/pause`, `/resume`, `/skip`, `/stop`

Le son est transmis en Opus via le bot officiel. Le bot n'utilise aucun domaine public pour Navidrome. Le bot fonctionne dans un seul vocal à la fois sur le serveur autorisé. Les commandes de contrôle sont accessibles uniquement aux membres autorisés du même vocal.

Mode musique uniquement : dans `.env`, mets `ENABLE_CINEMA=false`. Tu peux laisser vides le Client Secret, les identifiants Jellyfin et ignorer la section suivante.

## 5. Activer le cinéma via SWAG

1. Ajoute le sous-domaine DNS `discord-media-hub.ton-domaine.fr` pointant sur l'adresse publique où SWAG est accessible. Vérifie que le certificat de SWAG couvre le sous-domaine.
2. Copie `swag/discord-media-hub.subdomain.conf` dans le dossier hôte correspondant à `/config/nginx/proxy-confs/` de SWAG. Si tu as utilisé un autre sous-domaine, modifie `server_name` et le mapping Discord. Ne modifie pas les autres virtual hosts.
3. Vérifie puis recharge SWAG :

```bash
docker exec swag nginx -t
docker exec swag nginx -s reload
```

4. Vérifie `https://discord-media-hub.ton-domaine.fr/healthz` : la réponse doit ressembler à `{"ok":true,"discord":true}`. L'adresse racine hors Discord explique comment ouvrir l'Activity. Elle ne donne accès à aucun média sans session Discord.
5. Rejoins un vocal, ouvre le chat associé et lance `/cinema`. Sinon, sélectionne l'Activity Media Hub dans le lanceur d'Activités. Les autres personnes autorisées rejoignent l'Activity.
6. Choisis un film ou un épisode : la séance démarre automatiquement dès que le lecteur de l’organisateur dispose des premières images. Les spectateurs rejoignent la lecture synchronisée sans bouton d’activation. Si Discord bloque la lecture avec le son, le lecteur essaie automatiquement en muet et propose « Activer le son ». Si même la lecture muette est bloquée, un clic reste nécessaire dans ce client. Le volume et ton choix de couper le son sont mémorisés localement. La personne qui lance une nouvelle Activity avec `/cinema` (ou le bouton Cinéma du panneau) devient l’organisateur, même si un invité termine sa connexion avant elle. Le rôle lui est réservé pendant 30 secondes si nécessaire. Une Activity déjà ouverte conserve son organisateur. Avec le lanceur natif Discord, l’API ne renvoie pas l’identité du créateur : le premier participant authentifié et vérifié devient organisateur. Seul l’organisateur contrôle la sélection, la lecture et les déplacements. Si celui-ci ferme l’Activity, quitte le vocal ou ne répond plus pendant 45 secondes, un autre participant peut prendre la main. Chaque instance Discord a sa propre séance.

Le backend sert le fichier original (Direct Play avec requêtes HTTP Range) ou les manifests et segments HLS via des références temporaires relatives au proxy de l’Activity ; aucune clé d'accès, aucun chemin de fichier ni URL originale Jellyfin n'est envoyé volontairement au navigateur. Les commentaires et métadonnées HLS superflus sont filtrés, ainsi que les références hors de la vidéo choisie. Le dashboard Discord ne publie pas de lien externe. L'Activity nécessite cependant une adresse HTTPS accessible par Discord : son domaine et les URL temporaires du proxy peuvent être découverts. Utilise un domaine dédié au Media Hub et une adresse Jellyfin interne si tu souhaites garder ton domaine Jellyfin privé. Ce mécanisme n'est pas un DRM et ne garantit pas qu'un spectateur autorisé ne pourra jamais examiner ou partager ses requêtes de lecture. Le contrôle vérifie que l'utilisateur reste dans le vocal autorisé. Limite de 200 sessions actives ; les sessions, files d'attente et séances sont en mémoire et réinitialisées lors du redémarrage du conteneur.

### Lecteur cinéma : audio, sous-titres et agrandissement

Le lecteur propose un mode agrandi (plein écran natif lorsque le client l'autorise, sinon agrandissement dans le cadre Discord), une barre de progression, des sauts de dix secondes pour l'organisateur, le volume local et les pistes audio/sous-titres propres à chaque spectateur. Échap permet de quitter le mode agrandi. Pour utiliser tout l'écran lorsque Discord bloque l'API plein écran, agrandis d'abord l'Activity avec les contrôles du client Discord s'ils sont disponibles. En mode normal, le cadre utilise toute la largeur du lecteur et adopte le format réel de la vidéo dès que ses dimensions sont connues. En mode agrandi, l’image occupe tout le cadre disponible en conservant ses proportions, sans découpage. Les commandes et le titre sont superposés sur des dégradés translucides, puis se masquent avec le curseur après trois secondes d’inactivité pendant la lecture. Bouge la souris, touche l’image ou utilise le clavier pour les faire réapparaître. Elles restent accessibles en pause, pendant une manipulation, si un menu ou le diagnostic est ouvert ou en cas d’erreur. Le bouton « Audio / ST » ouvre les pistes sans réduire la taille de l’image. Ce mode utilise seulement HTML/CSS/JavaScript : la source, le débit et les codecs ne changent pas.

Les sous-titres texte sont convertis en WebVTT par Jellyfin et transmis via des références opaques, sans recharger la vidéo. Les pistes graphiques (PGS, VobSub…) sont désactivées : leur incrustation nécessiterait un réencodage vidéo. Choisir une piste audio recharge le flux individuel ; la lecture se resynchronise sur l’organisateur. La piste d’origine est copiée si possible. Sinon, seule la piste audio est convertie en AAC, jusqu’à 256 kbit/s et deux canaux. Le choix reste individuel et la vidéo n’est jamais réencodée. Aucun domaine ou identifiant Jellyfin n'est ajouté au navigateur.

### Direction artistique Studio

Les deux bibliothèques forment une même famille visuelle. RedFlix (« Projection ») utilise un graphite froid, un accent vermillon et de grandes images de films ; Redify (« Écoute ») associe un charbon chaud, un accent cuivre et des pochettes carrées. La forme des contenus est propre au média, mais la navigation, la recherche, les contrôles, les cartes, les filtres, les états d'erreur, les tailles et les espacements sont partagés dans `web/design-system.css`. Le lecteur vidéo utilise le même accent que RedFlix, y compris dans le mode agrandi, sans modifier la vidéo elle-même.

La police **DM Sans**, distribuée sous SIL Open Font License 1.1, est intégrée localement (deux fichiers, régulier et gras, environ 112 Ko au total). Elle ne nécessite pas de connexion à un fournisseur de polices. La licence accompagne les fichiers distribués dans `DM-Sans-OFL.txt`. Échelle commune : 12 px pour les métadonnées, 13 px pour les actions, 14 px pour les titres de cartes et le texte courant, titres de sections et de pages fluides. Les composants interactifs ont des états d'activation, de désactivation et de focus visibles, et les catalogues s'adaptent à la largeur de l'Activity. Les styles restent indépendants des flux et du transcodage.

### Catalogue immersif RedFlix

Le nom et la marque suivent `JELLYFIN_NAME` (par exemple RedFlix). L’Activity ouvre un accueil cinéma avec une sélection de la bibliothèque, des affiches, les derniers films et séries ajoutés, les mieux notés et des rangées de genres réels. Les onglets **Films**, **Séries** et **Ma liste**, la recherche, les filtres par genre et le tri (date d’ajout, titre, note, année) utilisent le compte Jellyfin configuré. Les fiches affichent le synopsis, l’année, la durée, la classification et la note lorsque Jellyfin dispose de ces métadonnées. Ouvre une série pour consulter ses saisons et les miniatures et descriptions de ses épisodes.

Seul l’organisateur peut lancer un film ou un épisode ; les autres participants peuvent consulter le catalogue. Une nouvelle sélection ouvre automatiquement la vue séance. Le bouton Catalogue permet de continuer à parcourir les titres sans modifier la séance, et Revenir à la séance retrouve le lecteur. **Ma liste** est personnelle et conservée sur l’appareil si le stockage local de Discord est disponible ; elle n’est pas synchronisée avec les favoris Jellyfin ou avec les autres appareils.

Les affiches et fonds proviennent exclusivement du serveur Jellyfin configuré. Les images sont demandées en tailles limitées (affiches jusqu’à 320 × 480, épisodes 424 × 240, fonds 1440 × 810), chargées progressivement, et mises en cache en mémoire côté serveur (32 Mio maximum). Si Jellyfin ne possède pas d’affiche, le titre s’affiche à sa place. Aucun fournisseur d’images externe, aucune URL ni clé Jellyfin n'est exposée dans l’interface ; les références d’images sont opaques, temporaires et vérifiées à chaque demande contre la session et le vocal. Aucun changement de format, de résolution ou de débit vidéo n'est causé par cette refonte du catalogue.

### Bibliothèque musicale Redify

Dans l'Activity, sélectionne l'onglet configuré par `NAVIDROME_NAME` (par exemple Redify). L'accueil présente les albums récemment ajoutés, une sélection aléatoire, les genres disponibles et les playlists. Les onglets Albums, Artistes, Playlists et Titres proposent la recherche, la pagination et, selon la catégorie, des filtres et tris. Ouvre une fiche pour consulter ses titres ou les albums d'un artiste. Le bouton Lecture lance immédiatement le morceau, l’album ou la playlist (100 titres maximum) sans effacer les titres déjà en attente. Le menu Options permet d’écouter ensuite ou d’ajouter à la file ; un album ou une playlist peut aussi être lancé en ordre aléatoire. La file partagée peut contenir 200 titres au maximum.

Le lecteur permanent montre le morceau en cours, la pochette, la durée, la progression et les contrôles pause/reprise, précédent (ou recommencer après trois secondes), suivant, mélange de la file, répétition du titre ou de la file et arrêt. La file détaillée permet de lancer un titre immédiatement, de le déplacer, de le retirer ou de vider la file. Les icônes sont vectorielles locales, sans service externe. En serveur où le bot est installé, le son reste lu dans le vocal par le bot Discord, pas dans le navigateur : tous les membres du vocal entendent la même lecture. En Activity personnelle, le lecteur est intégré à l’interface et seul le compte qui le lance entend le son. Le volume se règle dans Discord côté utilisateur ; la barre de progression est informative, sans déplacement dans un morceau. Lorsque Discord réduit l’Activity, Redify détecte la taille réelle de l’iframe et passe automatiquement en mini-lecteur : pochette, titre, artiste, contrôles et progression occupent tout le cadre, sans défilement de la page. La file d’attente dispose de sa propre vue compacte. Agrandis l’Activity pour retrouver le catalogue et la navigation. RedFlix et l’administration ne changent pas de disposition. Les playlists affichées sont celles auxquelles le compte Navidrome configuré a accès. Aucun changement de configuration n'est nécessaire pour une Activity déjà en fonctionnement. Le mode bot musical sans Activity reste disponible.

Les pochettes sont chargées depuis Navidrome via les mêmes références temporaires privées que le catalogue vidéo (320 px, cache serveur borné). Les URL, clés et chemins de fichiers du serveur musical restent côté serveur. Les mises à jour de la progression ne reconstruisent pas la bibliothèque ; en mode vocal, l’interface ne lance aucun flux audio supplémentaire.

### Administration privée des accès

Dans le vocal du serveur principal, lance `/admin`, puis ouvre l’onglet **Administration**. Seul le propriétaire du serveur défini par `DISCORD_GUILD_ID` peut y accéder par défaut. Pour réserver strictement le panneau à ton compte, même si le propriétaire du serveur change, renseigne `DISCORD_ADMIN_USER_ID` avec ton **identifiant utilisateur Discord** (pas l’identifiant de l’application). Aucun autre administrateur Discord n’a accès au panneau. Le panneau reste disponible pour ce compte même si le bot ou les modules sont suspendus. Le compte désigné explicitement par `DISCORD_ADMIN_USER_ID` bénéficie aussi d'une exemption personnelle des règles d’accès : commandes, RedFlix et Redify, dans tous les serveurs où le bot est installé, même bloqués. Aucun rôle n'est requis par Media Hub pour ce compte. Sans ID explicite, le propriétaire du serveur principal conserve l'administration mais pas cette exemption.

**Activity personnelle sans invitation du bot :** le compte explicitement défini dans `DISCORD_ADMIN_USER_ID` peut ouvrir RedFlix, RediFy et le panneau d’administration dans un MP, un groupe privé ou un serveur où le bot n’est pas installé. Dans Administration → Salon actuel → Autoriser cet appel, il peut ensuite autoriser les participants vérifiés de ce salon à utiliser les médias, mais jamais l’administration. Le bot doit rester connecté à son serveur principal. L’identité OAuth et la présence dans l’instance exacte de l’Activity sont vérifiées auprès de l’API Discord, puis revalidées toutes les 15 secondes lors de l’utilisation. Les autres salons restent refusés par défaut. Les règles globales et individuelles restent actives ; dans un serveur sans bot, un refus de serveur ou des règles de rôle impossibles à vérifier bloquent aussi les invités. Aucun accès aux commandes vocales du bot n’est accordé en mode personnel.

Pour activer les commandes privées :

1. Dans le portail Discord → Installation, active **User Install** et ajoute le scope `applications.commands` pour ce mode.
2. Installe l’application sur ton compte via le lien d’installation (Ajouter à mes applications).
3. Redémarre le conteneur avec cette version. Dans un MP ou un groupe privé, utilise `/cinema`, `/admin` ou `/redify`, ou ouvre l’Activity depuis le menu des applications.

RediFy joue directement dans l’Activity avec une file indépendante par session, lecture du fichier audio original, puis tentative MP3 si le navigateur ne peut pas le lire (selon les capacités de Navidrome). Les contrôles incluent pause, reprise, précédent, suivant, répétition, mélange, volume et déplacement dans le morceau si le flux le permet. Si Discord bloque la lecture automatique, clique sur Lecture. Les flux sont servis via des liens opaques temporaires, révoqués au changement de titre et à la fermeture de session ; l’URL et les identifiants Navidrome restent côté serveur. Les personnes dans l’appel privé n’entendent pas automatiquement cette musique. Si tu rejoins un vocal où le bot est installé, une nouvelle Activity utilise le mode vocal partagé habituel.

- **Global** : suspendre toutes les utilisations (sauf le compte défini par `DISCORD_ADMIN_USER_ID`) ou modifier les autorisations par défaut pour le bot, le cinéma et la musique.
- **Serveurs** : les nouveaux serveurs sont refusés par défaut. Invite le bot sur un serveur, puis autorise-le dans le panneau ; les commandes s’enregistrent à chaud. Désactiver un serveur bloque ses commandes et flux pour les autres utilisateurs sans redémarrage. Si l'ID administrateur est renseigné, les commandes sont enregistrées dans tous les serveurs où le bot est installé ; leur visibilité ne vaut pas autorisation. L'administrateur ou un gestionnaire autorisé peut poster un menu statique avec `/dashboard` dans les autres serveurs autorisés ; seul le panneau du serveur principal est actualisé en direct. Le bot conserve une seule connexion vocale musicale simultanée.
- **Salons** : sélectionne un serveur dans Administration, puis définis séparément les règles par défaut des salons vocaux et textuels. Chaque salon peut hériter, être autorisé ou bloqué. Le mode « Uniquement les salons autorisés » permet une liste blanche. Les fils héritent des règles de leur salon parent. Les commandes musicales vérifient le salon de commande et le vocal ; les Activities vérifient le vocal. Le compte administrateur explicite reste exempt. Bloquer un vocal retire les accès médias des invités et coupe la lecture du bot s’il n’y a pas d’administrateur exempt présent. Le panneau musical cesse de publier les informations de lecture depuis ou vers un salon bloqué.
- **Appels privés** : dans l'Activity du MP, du groupe ou du salon sans bot, choisis Administration → Salon actuel → Autoriser cet appel. L’autorisation concerne uniquement ce salon exact, pas tous les MP ni tout le serveur externe, et persiste jusqu’à révocation. Les participants peuvent regarder ensemble via la même instance Discord ; la musique reste personnelle. Révoque les appels depuis Administration → Appels privés et Activities sans bot. Aucun autre utilisateur ne peut modifier ces règles.
- **Important : accès Discord à l'Activity** : si Discord affiche « Ce serveur n’a pas accès à l’activité demandée », cela se produit avant l’application. Une Activity non vérifiée est réservée aux développeurs et testeurs et aux serveurs de moins de 25 membres. Dans le [portail Discord](https://discord.com/developers/applications), ajoute ton ami dans **App Testers** ; il doit accepter l’invitation par e-mail, puis activer le mode test de l’application avec l’Application ID si nécessaire (Paramètres utilisateur → Avancé → Application Test Mode). Voir la [documentation Discord](https://support-dev.discord.com/hc/en-us/articles/21204493235991-How-Can-Users-Discover-and-Play-My-Activity). Le panneau Media Hub ne peut pas modifier la vérification ou la liste des testeurs Discord.
- **Rôles** : sélectionne un serveur et un rôle ; définis pour chacun des trois accès Hériter, Autoriser ou Bloquer. Le refus d’un rôle prime sur l’autorisation d’un autre rôle.
- **Utilisateurs** : choisis un membre en vocal ou colle l’identifiant d’un utilisateur Discord. Une règle individuelle explicite prime sur les règles de rôle et les valeurs par défaut. Bloquer le bot bloque les deux modules. Une autorisation individuelle ordinaire ne contourne jamais un serveur bloqué ni la suspension globale ; seule l'exemption liée à l'ID administrateur le permet.
- Les règles sont enregistrées dans `/app/data/access-policy.json` (volume Docker existant, à conserver). Les modifications du panneau sont appliquées aux API, commandes et tickets médias sans redémarrage ; les changements de rôles Discord eux-mêmes sont revalidés au plus tard au prochain cycle de 30 secondes. La lecture déjà mise en tampon ou téléchargée ne peut pas être effacée à distance.
- Si `DISCORD_ALLOWED_ROLE_ID` est configuré, il reste une condition supplémentaire sur le serveur principal pour tous les comptes sauf l'administrateur explicitement désigné. Retire cette variable si tu veux gérer toutes les autorisations de rôle uniquement depuis le panneau. Le son reste diffusé dans le salon vocal : il n’est pas possible de masquer le son à un membre individuel présent dans ce vocal. Pour cela, utilise les permissions des salons Discord. L'exemption ne contourne pas les permissions Discord, l'appartenance au vocal, les modules désactivés dans la configuration, les limites de lecture simultanée ni les droits de l'organisateur de la séance.

### Messages privés programmés

Dans l'Activity, ouvre **Administration → Messages programmés**. Indique l’identifiant utilisateur Discord du destinataire (mode développeur Discord → clic droit → Copier l’identifiant), le texte (2 000 caractères maximum), la date et l'heure locale, puis choisis Une seule fois, Tous les jours ou Toutes les semaines. Le destinataire doit avoir accepté ces messages. Une programmation correspond à un seul utilisateur ; plusieurs programmations sont possibles (30 actives au total, 3 par destinataire). Les messages sont envoyés par le bot, jamais par un compte utilisateur.

Le fuseau horaire du navigateur est enregistré avec chaque programmation. Les répétitions gardent l'heure locale lors des changements d'heure : une heure inexistante est sautée, une heure doublée est utilisée une seule fois. La liste affiche les prochains créneaux et le dernier résultat. Tu peux modifier, mettre en pause, reprendre, supprimer ou suspendre tous les envois. Cette suspension est indépendante des autorisations des médias.

Le conteneur doit être démarré et connecté à Discord à l'heure prévue ; les programmations restent dans `/app/data/dm-schedules.json` sur le volume existant. Si le bot redémarre dans les cinq minutes après l'heure prévue, il peut rattraper l'envoi ; au-delà, le créneau est marqué Manqué (la répétition continue au prochain créneau sans rattrapage en masse). Un échec ou un envoi interrompu dont le résultat est inconnu met la programmation en pause, sans nouvelle tentative automatique. Discord peut refuser l'envoi si les MP sont fermés ou si le bot n'a pas accès au destinataire. Le destinataire peut arrêter les messages programmés via le bouton dans le MP ; l'administrateur ne peut pas contourner ce refus. Aucun changement de Compose n'est nécessaire si le volume de données est conservé.

### Fluidité et diagnostic (Debug)

Le badge du lecteur indique les dimensions intrinsèques de la vidéo décodée, par exemple 1920 × 800 pour un film au format cinéma 2,40:1. Une hauteur de 800 pixels n’est pas à elle seule une preuve de réduction de qualité : compare la source et le flux dans le Debug. Le bouton **Debug** affiche les codecs, la résolution source/sortie, le débit demandé, le traitement signalé par Jellyfin (remux, transcodage audio ou vidéo), les motifs, la vitesse d'encodage, le tampon disponible, les coupures, les images perdues, les segments HLS et les recalages. Le rapport est copiable sans URL, clé ni identifiant de session. Le serveur interroge uniquement l'identifiant de lecture propre au spectateur ; si Jellyfin ne fournit pas de rapport de transcodage, le statut reste « Non confirmé », et les causes possibles sont distinguées des motifs confirmés. L'accélération indiquée correspond au réglage Jellyfin, pas à une preuve d'utilisation effective du GPU. Une vérification légère et espacée reste active même lorsque le panneau est fermé : si Jellyfin signale un encodage vidéo, le proxy bloque les requêtes suivantes. Le transcodage audio seul est autorisé et indiqué dans le diagnostic. Pour interdire aussi un éventuel démarrage de l’encodeur vidéo sur le serveur Jellyfin lui-même, désactive la permission de transcodage vidéo du compte dédié, mais autorise le transcodage audio et le remux.

Le lecteur privilégie la fluidité et la qualité originale : aucun flou graphique ni superposition permanente sur la vidéo, un tampon HLS cible de 45 secondes et des recalages sans sauts répétés lorsque le tampon manque. Pour toutes les résolutions, la vidéo est native : fichier original via HTTP Range lorsque le client le prend en charge, sinon remux HLS en copie vidéo et audio. Si la piste sonore ne peut pas être lue (codec non pris en charge ou erreur de décodage après le remux), seul l'audio est converti en AAC, 256 kbit/s et deux canaux maximum. Il s’agit du Direct Stream de Jellyfin, sans réencodage vidéo. Aucune mise à l’échelle, réduction du débit vidéo, modification des images/s ou conversion HDR/SDR n’est demandée ; les sous-titres nécessitant une incrustation restent indisponibles. Si le codec vidéo est incompatible, la lecture est refusée plutôt que convertie. L’ancienne variable `JELLYFIN_MAX_BITRATE` est ignorée et peut être supprimée. Le débit vidéo original peut être élevé ; le décodage dépend des capacités du client Discord, de la machine et du réseau. Si le tampon est stable mais les images perdues augmentent, examine le décodage/affichage du client. Si le tampon se vide, examine le réseau. Un fichier lu directement peut être récupéré par un spectateur autorisé : les références opaques ne constituent pas une protection DRM.

### Dépannage : « L’application ne répond plus » ou « Échec de l’interaction » après /cinema

- Vérifie que le bot est en ligne et que les journaux affichent « Bot connecté ; commandes enregistrées ».
- Dans le portail développeur Discord, sur la **même application que le Bot Token**, active **Activities → Enable Activities**, puis dans **URL Mappings** configure `/` vers le domaine HTTPS du Media Hub (sans `https://`). Ne renseigne pas **Interactions Endpoint URL** : le bot utilise le Gateway Discord pour recevoir les commandes.
- Vérifie que le membre dispose de la permission **Utiliser les activités** dans le salon vocal, et lance `/cinema` dans le chat de ce salon. Pour isoler le problème, essaie aussi de lancer l’Activity via le lanceur d’Activités Discord.
- Si le lancement est refusé, le conteneur journalise un diagnostic `[Cinéma]` avec le code Discord sans afficher de token ni d’URL privée. Le code `10062` indique que l’interaction a expiré ; `40060` indique une interaction déjà reconnue (vérifie qu’un seul conteneur utilise ce Bot Token). Le message « Discord a accepté le lancement de l’Activity » confirme seulement que Discord a accepté le callback : si la fenêtre ne charge pas, vérifie le mapping HTTPS et le proxy.

## Débit et limites

- Jellyfin sert un flux par spectateur. Le débit vidéo original n'est pas limité ; par exemple, une source à 30 Mbit/s et cinq spectateurs peuvent nécessiter environ 150 Mbit/s de débit montant, hors overhead.
- Le Media Hub ne demande aucun réencodage vidéo. Il peut convertir l’audio seul en AAC si nécessaire. Pour renforcer la garantie concernant la vidéo, désactive le transcodage vidéo du compte Jellyfin et laisse le transcodage audio et le remux autorisés.
- L'Activity utilise HTTP (lecture directe ou HLS) et une synchronisation par interrogation toutes les deux secondes, pas du WebRTC.
- Pas de SyncPlay natif, de synchronisation des favoris entre appareils, de persistance des séances inter-redémarrage ni de capture d'écran Discord.
- Vérifie les conditions Discord et les droits des médias avant d'ouvrir l'accès à d'autres personnes.
- Si le client Discord ne charge pas la vidéo ou bloque le flux, vérifie les URL mappings, les règles SWAG et les capacités du client. Ne désactive pas la sécurité du navigateur. Les politiques du proxy Discord peuvent évoluer.

## Mise à jour

```bash
git pull
docker compose up -d --build
```

## Développement

Node.js 24.17+ et FFmpeg (avec libopus). Le Dockerfile les installe.

```bash
npm ci
npm run check
```

Documentation : [Discord Activities](https://docs.discord.com/developers/activities/overview), [Discord Voice](https://docs.discord.com/developers/topics/voice-connections), [Navidrome API](https://www.navidrome.org/docs/developers/subsonic-api/), [Jellyfin](https://jellyfin.org/docs/), [SWAG](https://docs.linuxserver.io/general/swag/).
