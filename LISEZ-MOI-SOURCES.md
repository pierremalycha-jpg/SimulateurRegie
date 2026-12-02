# RégieSim — sources

- `main.go`, `caspar.go`, `show.go`, `os_*.go` : le programme (Go, bibliothèque standard uniquement).
- `websrc/` : moteur 3D du plateau (`scene.js`), page caméra (`cam.js`), interface (`ui.js`) ; `web/` : pages et styles embarqués dans l'exécutable.
- `content/` : fabrication des contenus — `scenario_etoiles.json` (texte de l'émission), `gen_voices.py` (voix Piper + chronologie),
  `gen_clips_audio.py` (musiques et mixage des clips), `clips.html` + `render_clips.js` (images des clips).
- `build.sh` : `npm i` puis construit `build/RegieSim.exe` ; `package.sh` : assemble `dist/RegieSim` et le zip.

Pour régénérer les voix : `python -m venv content/.venv`, `pip install piper-tts numpy scipy`, télécharger dans `content/voices/`
les voix Piper `fr_FR-siwis-medium`, `fr_FR-tom-medium`, `fr_FR-upmc-medium`, `fr_FR-mls-medium` (huggingface.co/rhasspy/piper-voices).
