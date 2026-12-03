# RégieSim — contexte du projet

Simulateur de plateau TV pour des étudiants en BTS audiovisuel : 3 caméras virtuelles (large, champ,
contre-champ) et un flux média (générique, reportage, pub) sortent sur 4 sorties SDI pour s'entraîner à la
réalisation au mélangeur. Voix de synthèse françaises, émission fournie : « Plein Cadre ».
Depuis la 1.5 : scénario **Football** (match fictif tiré au sort, 4 caméras : large, serré, ralentis, bord
terrain/banc ; score + chrono incrustés sur les 4 sorties car vMix ne fait plus le FILL/KEY) et 3 agents
d'exécution (Déroulement, Ressources, Superviseur qui les note sur 10).

## L'utilisateur et sa régie
- L'utilisateur est enseignant, pas développeur. Lui répondre en français, pas à pas ; il rapporte les
  problèmes depuis la régie (photos du « Journal », fichier `logs\performance.csv`).
- PC cible : le PC vMix de la régie, sous Windows, **sans Internet** (tout arrive par clé USB).
- Carte Blackmagic **DeckLink Duo 2** : DeckLink Duo (1) = SDI 1, (2) = SDI 3, (3) = SDI 2, (4) = SDI 4.
  Ces affectations ne sont pas modifiables chez lui. Sorties vers un **mélangeur matériel externe**, en **1080i50**.
- Il copie son propre **CasparCG Server 2.5.1** dans `RegieSim\casparcg\` : c'est le moteur de sortie SDI.

## Architecture
- `main.go`, `caspar.go`, `show.go`, `render.go`, `perf.go`, `os_*.go` : un exécutable Go (bibliothèque
  standard seulement) qui sert l'interface web, pilote CasparCG en AMCP et déroule l'émission.
  - `caspar.go` : écrit `regiesim.config` (sorties DeckLink déclarées dans le XML avec leur tampon), lance
    CasparCG, vérifie les sorties. La carte n'est **jamais** reconfigurée (pas de duplex).
  - `show.go` : chronologie (voix `PLAY n-20`, médias sur le canal 4), pause/reprise/saut.
  - `render.go` : niveaux de rendu 0-5 et réglage automatique ; `perf.go` : note de fluidité 0-10 et
    mesure de la vitesse des canaux CasparCG (son muet en boucle sur la couche 5).
- `websrc/scene.js` : moteur 3D (three.js). Le décor est précalculé une fois par caméra (image + profondeur),
  seuls les personnages sont dessinés à chaque image, dans la zone de l'écran où ils se trouvent.
  `websrc/cam.js` : page jouée par CasparCG (une par sortie). `websrc/ui.js` + `web/index.html` : interface.
- Football : `foot.go` (simulation du match à 10 Hz, graine aléatoire, ralentis, programme CAM 4, `Check()`),
  `footshow.go` (scénario « FOOT » intégré, sons du stade fabriqués dans `medias/FOOT`, `/api/foot`),
  `websrc/stadium.js` (stade + 4 caméras automatiques + habillage ; tout est fonction du temps de l'émission,
  un ralenti = lecture d'un instant passé). Pendant le football, le canal 4 joue `cam.html?id=4` au lieu du
  lecteur média. `agents.go` : agents Déroulement / Ressources (niveau de détail `foot_detail` 0-3) /
  Superviseur, notes dans `logs/agents.csv`. `.claude/agents/` : les mêmes rôles pour les relectures de code.
- Personnages réalistes du plateau (1.8) : `websrc/avatar.js` (avatars Microsoft Rocketbox, licence MIT : pose assise,
  regard, cinématique inverse des bras, formes de la bouche ; même signature `animate` que `Person` dans `scene.js`).
  `Studio.setPeopleStyle('real'|'simple')` bascule entre avatars et personnages stylisés ; les jambes des avatars ne
  bougent jamais (elles ne sont dessinées qu'avec l'image complète qui suit un précalcul). Fichiers `web/avatars/`
  (2 GLB + textures, 3,4 Mo, embarqués), fabriqués par `content/avatars/build_avatars.js` (voir `SOURCES.md`).
  Réglage `people` (auto | real | simple) et repli `people_auto_simple` (remis à zéro à chaque lancement) : l'agent
  Ressources (`stepPeople` dans `agents.go`) revient aux stylisés si l'image saccade, si le rendu est logiciel ou si la
  définition est déjà réduite ; tant qu'il peut agir, il fait attendre le réglage de la définition (`holdTier`), démarrage
  compris. Ni chargés par la CAM 4 ou une page démarrée pendant le football, ni gardés sur la carte graphique pendant un match.
- La « scripte » (1.7) : `websrc/annonces.js` (calcul pur des instants : décomptes avant/après chaque média, coup d'envoi,
  ralentis ; testé par `tools/test_annonces.mjs`) ; les annonces sont jouées par `ui.js` avec des balises audio, donc par la
  sortie son du PC de l'interface, **jamais** par CasparCG (rien à voir avec `voice_output`). Fichiers `web/annonces/*.mp3`
  + `annonces.json`, embarqués dans l'exécutable (fabriqués par `content/annonces/build_annonces.py`). Réglages
  `scripte`, `scripte_volume`, `scripte_replays` (`/api/scripte`). `report.go` : rapport zip pour l'assistance (`/api/report`).
- Émission « Hors Champ » (2.1, `medias/HORSCHAMP`, clips `CLIPS/HC_*.mp4`) : 2e décor dans la même scène three.js.
  `SETS` / `setOf` / `THEMES` (`scene.js`) décrivent les décors ; le scénario porte `set`, `cams`, `duplex`. Le duplex
  (Léa debout au micro devant une photo du port) est loin dans la scène, à `DUPLEX_AT` (0, 80) ; les positions de la
  CAM 3 sont relatives à la correspondante (`Studio.place`). Plan de feu par décor : `plateau.json` (Plein Cadre) et
  `plateau_horschamp.json`, `Layout.Set`, `App.layouts` ; `/api/layout` n'accepte que le décor courant. Le décor change
  en reconstruisant le `Studio` (`useSet` dans `cam.js` et `ui.js`). Images pleines du sommaire : éléments `image`
  du scénario (`file`, `start`, `dur`), dessinées par la CAM 3 (`stillMat`) ; `buildEvents` les ignore.
  `content/scenario_horschamp.json`, `content/habillage_horschamp.html` ; voix et images : `content/higgsfield/SOURCES.md`.
- `content/` : fabrication des contenus (voix, musiques, clips). Voix et habillage générés avec Higgsfield
  dans `content/higgsfield/` (voir `SOURCES.md`) ; depuis la 2.0, tous les clips (génériques, pub, reportage) sont des vidéos
  Higgsfield montées par `content/render_habillage.js` + `habillage.html` (`render_clips.js` ne sert plus). `build/medias/` : voix et clips livrés.
- `tools/test_interface.js` : essai de l'interface dans Chromium, simulateur lancé à côté (scripte, décompte, raccourcis,
  confirmations, réglages refusés, rapport) ; `tools/test_annonces.mjs` : calcul des annonces.
- `tools/check_plateau.js` : garde-fou du rendu du plateau (poids, géométrie, processeur, image exacte, coût en rendu
  logiciel des deux styles de personnages, durée du précalcul du décor) ; `tools/faux_caspar.js` + `tools/test_repli.js` : faux CasparCG (pages jouées
  dans Chromium) et essai de bout en bout du repli automatique des personnages. Agent de relecture associé :
  `.claude/agents/plateau-graphisme.md`.
- `tools/bench.js` : banc de mesure du moteur 3D sur rendu logiciel ; `tools/benchfoot.js` : idem pour le
  football (simulateur lancé à côté).

## Commandes
- `npm install` puis `./build.sh` : construit `web/dist` et `build/RegieSim.exe` (+ `build/regiesim-linux`).
- `go test ./...` : tests de la logique (niveaux, note, migration des réglages). `node tools/test_annonces.mjs` : annonces
  de la scripte. Simulateur local lancé : `node tools/test_interface.js` (51 vérifications de l'interface, Hors Champ compris) et
  `node tools/check_plateau.js` (garde-fou du rendu). `node tools/test_repli.js` : repli des personnages (lance son propre simulateur).
- `./package.sh` : assemble `dist/RegieSim` et le zip à livrer.
- Essai local sans Windows : `REGIESIM_DIR=<dossier avec medias/> REGIESIM_NOBROWSER=1 build/regiesim-linux`,
  puis http://127.0.0.1:8090/ ; `cam.html?id=1&t=24&tier=3` affiche une caméra sans serveur.

## État (3 décembre 2026)
- Version 2.1 (demande de l'utilisateur : nouveau scénario dans l'esprit de « Plein Cadre » mais avec une autre identité,
  plan large, plan serré, flux média avec 2 reportages + génériques + 2 pubs, et un plan duplex présent du début à la fin,
  avec au début des images pleines qui défilent sur le texte du présentateur pour un sommaire incrusté en DVE par les
  élèves) : émission « Hors Champ — Gens de mer », 4 min 29 s. CAM 1 large, CAM 2 serré (Julien Arnaud), CAM 3 duplex
  (Léa Morvan, port de Kerlann, images SOM1-3 pendant le sommaire), sortie 4 MÉDIA. Avatars Rocketbox `Business_Male_02`
  et `Female_Adult_04` ; voix, images, plans et musiques Higgsfield (≈ 100 crédits, 13,51 restants). Pas de nouveau
  réglage (configVersion 8 inchangé) ; nouveau fichier `plateau_horschamp.json`. `check_plateau` contrôle le poids
  par émission (5000 Ko) et le total embarqué (8000 Ko). Limites : interviews des reportages non synchronisées aux
  lèvres, plans fixes animés (Ken Burns) dans les reportages, changement d'émission plus lent dans l'interface en rendu logiciel.
  Vérifié ici : tests Go, annonces, test_interface 51/51, check_plateau (image exacte, coût des avatars) sur les deux
  émissions, test_repli, clips (format, -19 LUFS). **Jamais vu dans CasparCG, au mélangeur en 1080i50 ni en régie**
  (demander si le sommaire en DVE fonctionne et la note de fluidité).
  Relecture `plateau-graphisme` du 3 décembre : rien de grave, Plein Cadre identique au pixel près à la 2.0 ; corrigé :
  quai pavé + photo du port prolongée en miroir (plus de vide en plan très large), images du sommaire envoyées à la carte
  dès leur arrivée (`initTexture`) et affichées aussi en pause, alerte dans le Journal si une image manque (`checkFiles`),
  images et fond chargés par la seule page de la CAM 3 (`opts.cam`), pas de reflets du plateau dans le précalcul du duplex,
  matériaux libérés au changement de décor, décor lu dans le même instantané que le scénario (`Snapshot()["set"]`).
  Non corrigé : un changement d'émission fige la sortie ≈ 3 s sur le banc logiciel (compilation des shaders), lumières de
  contour bleu/violet de Plein Cadre aussi sur Hors Champ, `web/avatars` = 6,2 Mo (4 avatars, 2 chargés par émission).
  Retour de l'utilisateur après essai du zip 2.1 : « ça fonctionne nickel » (sans détails sur le sommaire en DVE ni la note
  de fluidité).
- Version 2.0 : reportage « Les veilleurs de la nuit » refait avec Higgsfield (5 plans MAGI-2, interview aux lèvres
  synchronisées par `sync_so`, musique ElevenLabs Music), même durée 50,72 s et mêmes instants de voix ; réplique
  `REPORTAGE_ITW` régénérée (même voix « Ines »). Mise à jour en régie : remplacer `medias\CLIPS\REPORTAGE.mp4`.
  Pas de nouveau réglage (configVersion 8 inchangé). Écrite en parallèle des 1.7-1.9 (branche à part, puis fusion) :
  d'abord numérotée 1.7, renumérotée 2.0. Vérifié ici : fichier, niveaux, calage voix/lèvres ; pas lu dans CasparCG.
- Version 1.9 (l'utilisateur a dit « oui pour le décor » après la 1.8) : décor du plateau enrichi dans `buildSet`
  (`scene.js`) — sol et praticable réfléchissants (`mirror` : `Reflector` de three.js en couche additive), halos
  (`BLOOM`, passes dans `Studio.bake`), faisceaux (`beamMat`), bureau verni au titre rétroéclairé, écran, plantes,
  taches d'ombre et de lueur (`decal`). Tout est dans le précalcul : coût par image identique à la 1.8, image exacte ;
  précalcul soigné 0,6 -> 1,2 s sur le banc logiciel ; la version rapide (`draft`) n'a ni reflets, ni halos, ni lueurs
  (`this.soft`). Listes `reflectors` / `noDepth` / `soft` à tenir à jour si l'on ajoute un objet transparent au décor
  (sinon il entre dans la profondeur et masque les personnages). Pas de nouveau réglage (configVersion 8 inchangé).
  Relecture `plateau-graphisme` du 3 décembre : coût par image identique à la 1.8 (mêmes appels WebGL), rien de grave ;
  corrigé ensuite : reflets rendus à part dans `Studio.bake` (`renderReflet`), à demi-définition, puis floutés (ils faisaient
  de fines bandes), autres caméras visibles dans les reflets (`viewKey` en tient compte), feuilles des plantes fondues en un
  maillage, fuite au retour du football (`envRT`). Non corrigé : le précalcul soigné reste ~2 fois plus long qu'en 1.8
  (4 rendus du décor au lieu de 2 ; ≈ 0,4 s en 960x540 sur le banc, la correction des reflets n'y change rien), les
  personnages n'ont ni reflet ni faisceau sur eux (ils ne sont pas dans le précalcul).
  **Jamais vu en régie**, ni au mélangeur en 1080i50 (scintillement possible des filets lumineux).
- Version 1.8 (demande de l'utilisateur : « personnages plus réalistes, par exemple Rocketbox de Microsoft, sans alourdir
  ni faire ramer comme avant ; ajoute un agent qui le vérifie » ; il trouvait l'image « un peu simple et un peu brute ») :
  Claire = `Business_Female_02`, Marc = `Male_Adult_05`. Mesures sur le banc logiciel : processeur 0,19 ms/image avec
  les avatars ; rendu logiciel 1,6 à 1,8 fois le coût des stylisés (35 ms contre 22 en plan serré, budget 40) ; image exacte
  au pixel près en redessin partiel. Garde-fous : agent Ressources étendu au plateau (noté par le superviseur),
  `tools/check_plateau.js`, `tools/test_repli.js`, agent de relecture `plateau-graphisme` (sa première relecture a trouvé 8
  défauts, tous corrigés : ordre définition/personnages au démarrage, repli après le football ou sur processeur chargé,
  faux CasparCG orphelin, avatar hors champ dessiné…). configVersion 8.
  **Jamais vu sur le PC de la régie** : demander la note de fluidité et si l'agent a simplifié les personnages.
  Le décor n'a pas été retouché (piste suivante si l'image paraît encore « brute » : il est précalculé, donc gratuit).
  Attention : ne jamais écrire de texte contenant des accents graves dans un « heredoc » non protégé (`<<EOF`) : le
  shell exécute ce qu'ils contiennent (c'est arrivé ici, sans dégât).
- Version 1.7 (demande de l'utilisateur : « une voix qui sort uniquement de l'ordinateur, pas sur la sortie MÉDIA, pour annoncer
  les timings, les décomptes ») : la scripte (voix « Nora », Eleven v4 via Higgsfield, 39 fichiers, ≈ 12 crédits essais compris)
  et une passe de confort sur l'interface : grand décompte coloré, temps restant, raccourcis (Espace, ← →, 1-4, S, E, J, ?),
  confirmations en cours d'émission, messages d'erreur (toasts), réglages regroupés, volets repliables, rapport zip.
  Corrigé au passage : l'écran restait sur le football si l'on changeait d'émission juste après une remise à zéro (réponse
  en retard dans `loadScenario`). configVersion 7. Le rendu envoyé en SDI n'est pas touché (`cam.js` identique à la 1.6).
  Vérifié ici dans Chromium ; **pas entendu sur le PC de la régie** (sortie audio Windows, volume) : demander un retour.
- Version 1.6 (football) : entrée des joueurs (66 s avant le coup d'envoi), ralentis sans volet (image figée
  1 s au début et à la fin, la transition est faite au mélangeur), commentaires (57 phrases Eleven v4 via Higgsfield,
  voix « Andre » et « Julian », `content/commentaire/`, `medias/COMMENTAIRE`, couche 24, `footcomment.go`),
  stade allégé : niveau de détail 1 par défaut et définition de travail réduite avec le détail (1 : 1536x864).
  Retour de la régie avant la 1.6 : « le football rame un peu » (sans mesures). configVersion 6.
- Version 1.5 (football + agents) écrite et vérifiée ici seulement : tests Go, faux CasparCG (Node) jouant les
  pages dans Chromium en rendu logiciel. Sur ce banc, une image du stade coûte ~5 fois celle du plateau ; le
  football n'a jamais tourné sur le PC de la régie. Les sons du stade suivent `voice_output` (sortie 4 par défaut).
  configVersion 5 (football).
- Version 1.4 : toutes les voix (plateau + reportage) générées avec Higgsfield / Eleven v4 (Celine, Marcus, Callum,
  Ines), à -19 LUFS ; émission 275 s. Génériques et pub déjà refaits avec Higgsfield juste avant.
  Mise à jour en régie : remplacer aussi `medias\ETOILES` et `medias\CLIPS`. Pas de nouveau réglage (configVersion inchangé).
- Version 1.3 : tout le son (voix + médias) sur la sortie MÉDIA (SDI 4), réglage `voice_output`
  (`media` par défaut, `cams`, `cam1`). Demandé par l'utilisateur : il n'a qu'**un seul désembarqueur**,
  branché sur SDI 4 ; en 1.2 il entendait les médias mais pas les voix (alors sur les caméras).
- **Jamais confirmée sur le vrai matériel** : rien ne peut être testé ici sous Windows,
  avec CasparCG ou avec une DeckLink ; tout est vérifié contre un faux CasparCG et un rendu logiciel.
- Retours de la régie : 1.0 = même source sur 2 sorties + saccades ; 1.1 = « ça rame encore » (sans mesures).
  La cause du doublon n'est pas prouvée. Si l'image saccade encore, demander `logs\performance.csv`.
- Toujours dire clairement ce qui est vérifié ici et ce qui ne l'est pas.

## Conventions
- Interface, messages, commentaires de code et mode d'emploi (`LISEZ-MOI.txt`) en français.
- Tout doit fonctionner hors ligne ; ne rien proposer qui exige Internet sur le PC de la régie.
- À chaque version : mettre à jour `version` dans `main.go`, `LISEZ-MOI.txt`, et migrer `config.json`
  (`configVersion` / `migrateConfig`).
