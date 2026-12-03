# RégieSim — sources

- `main.go`, `caspar.go`, `show.go`, `os_*.go` : le programme (Go, bibliothèque standard uniquement).
- `websrc/` : moteur 3D du plateau (`scene.js`), page caméra (`cam.js`), interface (`ui.js`) ; `web/` : pages et styles embarqués dans l'exécutable.
- `content/` : fabrication des contenus — `scenario_etoiles.json` (texte de l'émission), `gen_voices.py` (voix + chronologie),
  `gen_clips_audio.py` (musiques et mixage des clips), `clips.html` + `render_clips.js` (images des clips).
  Générique, générique de fin, pub et (depuis la 2.0) reportage : vidéos, musiques et voix générées avec Higgsfield dans
  `content/higgsfield/` (voir `content/higgsfield/SOURCES.md`), montés par `habillage.html` + `render_habillage.js`.
  `clips.html` + `render_clips.js` (anciens clips dessinés) ne servent plus pour les fichiers livrés.
- `build.sh` : `npm i` puis construit `build/RegieSim.exe` ; `package.sh` : assemble `dist/RegieSim` et le zip.

Voix (version 1.4) : générées avec Higgsfield (Eleven v4), une par réplique dans `content/higgsfield/voix/`
(voir `content/higgsfield/SOURCES.md`). `gen_voices.py` les met au format (48 kHz, -19 LUFS) et refait la chronologie ;
il ne lui faut que `numpy` et ffmpeg. Piper ne sert plus que si un fichier manque dans `voix/`.

Pour régénérer des voix Piper : `python -m venv content/.venv`, `pip install piper-tts numpy scipy`, télécharger dans `content/voices/`
les voix Piper `fr_FR-siwis-medium`, `fr_FR-tom-medium`, `fr_FR-upmc-medium`, `fr_FR-mls-medium` (huggingface.co/rhasspy/piper-voices).

Scripte (version 1.7) : annonces des décomptes, voix « Nora » (Eleven v4 via Higgsfield), une par phrase dans
`content/higgsfield/annonces/`, textes dans `content/annonces/phrases.json`. `python3 content/annonces/build_annonces.py`
les prépare dans `web/annonces/` (mp3 mono, -16 LUFS, décompte découpé chiffre par chiffre) : ce dossier est embarqué
dans l'exécutable. Calcul des instants : `websrc/annonces.js` (`node tools/test_annonces.mjs`).

Personnages réalistes (version 1.8) : avatars de la bibliothèque Microsoft Rocketbox (licence MIT), convertis par
`node content/avatars/build_avatars.js` en `web/avatars/` (voir `content/avatars/SOURCES.md`). Animation : `websrc/avatar.js`.
Garde-fous : `node tools/check_plateau.js` (simulateur lancé) et `node tools/test_repli.js`.
