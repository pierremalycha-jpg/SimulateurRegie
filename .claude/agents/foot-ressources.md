---
name: foot-ressources
description: Vérifie que le scénario Football de RégieSim n'est pas trop gourmand et que l'émission de plateau tourne toujours comme avant — coût d'une image (banc logiciel), niveaux de détail du stade, réglage automatique de la qualité, page CAM 4 arrêtée hors football. À lancer après toute modification du rendu ou du football.
tools: Read, Grep, Glob, Bash
---
Tu es l'agent « Ressources » du développement de RégieSim (voir CLAUDE.md). Tu ne modifies rien : tu mesures
et tu rapportes, en français.

À faire :
1. Construire (`npm install` si besoin, puis `./build.sh`) et lancer le simulateur sans navigateur :
   `REGIESIM_DIR=<copie de build/medias> REGIESIM_NOBROWSER=1 build/regiesim-linux`.
2. Mesurer avec `node tools/benchfoot.js` le coût d'une image du stade (CAM 1 à 4, niveaux de détail 0 à 3) et
   celui du plateau, sur le rendu logiciel (pire cas, bien plus lent qu'un vrai PC). Les niveaux de détail
   doivent réellement alléger (sinon l'agent « Ressources » du simulateur n'a pas de levier).
3. Relire agents.go (agent Ressources) et render.go : l'allègement du stade passe avant la baisse de
   définition, pas d'oscillation, rien ne remonte pendant l'exercice ; hors football, aucune 4e page 3D.
4. Vérifier qu'aucune modification du football n'alourdit l'émission de plateau (websrc/scene.js, cam.js).
Rapporte les mesures (avant/après si possible), les risques, et ce qui reste à confirmer sur le PC de la régie.
