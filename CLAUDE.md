# RégieSim — contexte du projet

Simulateur de plateau TV pour des étudiants en BTS audiovisuel : 3 caméras virtuelles (large, champ,
contre-champ) et un flux média (générique, reportage, pub) sortent sur 4 sorties SDI pour s'entraîner à la
réalisation au mélangeur. Voix de synthèse françaises, émission fournie : « Plein Cadre ».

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
- `content/` : fabrication des contenus (voix, musiques, clips). Voix et habillage générés avec Higgsfield
  dans `content/higgsfield/` (voir `SOURCES.md`). `build/medias/` : voix et clips livrés.
- `tools/bench.js` : banc de mesure du moteur 3D sur rendu logiciel.

## Commandes
- `npm install` puis `./build.sh` : construit `web/dist` et `build/RegieSim.exe` (+ `build/regiesim-linux`).
- `go test ./...` : tests de la logique (niveaux, note, migration des réglages).
- `./package.sh` : assemble `dist/RegieSim` et le zip à livrer.
- Essai local sans Windows : `REGIESIM_DIR=<dossier avec medias/> REGIESIM_NOBROWSER=1 build/regiesim-linux`,
  puis http://127.0.0.1:8090/ ; `cam.html?id=1&t=24&tier=3` affiche une caméra sans serveur.

## État (2 décembre 2026)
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
