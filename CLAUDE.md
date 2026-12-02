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
- La « scripte » (1.7) : `websrc/annonces.js` (calcul pur des instants : décomptes avant/après chaque média, coup d'envoi,
  ralentis ; testé par `tools/test_annonces.mjs`) ; les annonces sont jouées par `ui.js` avec des balises audio, donc par la
  sortie son du PC de l'interface, **jamais** par CasparCG (rien à voir avec `voice_output`). Fichiers `web/annonces/*.mp3`
  + `annonces.json`, embarqués dans l'exécutable (fabriqués par `content/annonces/build_annonces.py`). Réglages
  `scripte`, `scripte_volume`, `scripte_replays` (`/api/scripte`). `report.go` : rapport zip pour l'assistance (`/api/report`).
- `content/` : fabrication des contenus (voix, musiques, clips). Voix et habillage générés avec Higgsfield
  dans `content/higgsfield/` (voir `SOURCES.md`). `build/medias/` : voix et clips livrés.
- `tools/test_interface.js` : essai de l'interface dans Chromium, simulateur lancé à côté (scripte, décompte, raccourcis,
  confirmations, réglages refusés, rapport) ; `tools/test_annonces.mjs` : calcul des annonces.
- `tools/bench.js` : banc de mesure du moteur 3D sur rendu logiciel ; `tools/benchfoot.js` : idem pour le
  football (simulateur lancé à côté).

## Commandes
- `npm install` puis `./build.sh` : construit `web/dist` et `build/RegieSim.exe` (+ `build/regiesim-linux`).
- `go test ./...` : tests de la logique (niveaux, note, migration des réglages). `node tools/test_annonces.mjs` : annonces
  de la scripte. Simulateur local lancé : `node tools/test_interface.js` (40 vérifications de l'interface).
- `./package.sh` : assemble `dist/RegieSim` et le zip à livrer.
- Essai local sans Windows : `REGIESIM_DIR=<dossier avec medias/> REGIESIM_NOBROWSER=1 build/regiesim-linux`,
  puis http://127.0.0.1:8090/ ; `cam.html?id=1&t=24&tier=3` affiche une caméra sans serveur.

## État (2 décembre 2026)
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
