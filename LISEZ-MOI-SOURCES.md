# RégieSim — sources

- `main.go`, `caspar.go`, `show.go`, `os_*.go` : le programme (Go, bibliothèque standard uniquement).
- `websrc/` : moteur 3D du plateau (`scene.js`), page caméra (`cam.js`), interface (`ui.js`) ; `web/` : pages et styles embarqués dans l'exécutable.
- `content/` : fabrication des contenus — `scenario_etoiles.json` (texte de l'émission), `gen_voices.py` (voix + chronologie),
  `gen_clips_audio.py` (musiques et mixage des clips), `clips.html` + `render_clips.js` (images des clips).
  Générique, générique de fin, pub et (depuis la 1.7) reportage : vidéos, musiques et voix générées avec Higgsfield dans
  `content/higgsfield/` (voir `content/higgsfield/SOURCES.md`), montés par `habillage.html` + `render_habillage.js`.
  `clips.html` + `render_clips.js` (anciens clips dessinés) ne servent plus pour les fichiers livrés.
- `build.sh` : `npm i` puis construit `build/RegieSim.exe` ; `package.sh` : assemble `dist/RegieSim` et le zip.

Voix (version 1.4) : générées avec Higgsfield (Eleven v4), une par réplique dans `content/higgsfield/voix/`
(voir `content/higgsfield/SOURCES.md`). `gen_voices.py` les met au format (48 kHz, -19 LUFS) et refait la chronologie ;
il ne lui faut que `numpy` et ffmpeg. Piper ne sert plus que si un fichier manque dans `voix/`.

Pour régénérer des voix Piper : `python -m venv content/.venv`, `pip install piper-tts numpy scipy`, télécharger dans `content/voices/`
les voix Piper `fr_FR-siwis-medium`, `fr_FR-tom-medium`, `fr_FR-upmc-medium`, `fr_FR-mls-medium` (huggingface.co/rhasspy/piper-voices).
