# Personnages réalistes du plateau — Microsoft Rocketbox (version 1.8)

Source : https://github.com/microsoft/Microsoft-Rocketbox (licence MIT, copie dans `web/avatars/LICENSE.txt`),
état du dépôt au 2 décembre 2026 : commit `0943055db6ec570bcef9f2c8b41c9e5467c808f9`.

| Personnage | Avatar Rocketbox | Fichiers repris |
|---|---|---|
| Claire Morel, présentatrice | `Assets/Avatars/Professions/Business_Female_02` | `Export/Business_Female_02_facial.fbx`, `Textures/f015_body_color.tga`, `f015_head_color.tga`, `f015_opacity_color.tga` (les lunettes ne sont pas reprises) |
| Marc Delmas, invité | `Assets/Avatars/Adults/Male_Adult_05` | `Export/Male_Adult_05_facial.fbx`, `Textures/m009_body_color.tga`, `m009_head_color.tga`, `m009_opacity_color.tga` |

Gardés ici : les deux FBX (`src/`). Les textures d'origine (TGA 2048x2048, 12 à 16 Mo chacune) ne sont pas dans le
dépôt : pour les refaire, cloner Rocketbox et lancer `node content/avatars/build_avatars.js <dossier du clone>`.
Sans dossier, seuls les maillages (`web/avatars/*.glb`) sont refaits.

Ce que fait `build_avatars.js` (three.js dans Chromium, FBXLoader puis GLTFExporter) :
- garde le maillage « hipoly » (8 420 et 7 836 triangles), fusionne les sommets identiques (25 000 -> 5 500) ;
- garde 8 formes du visage sur 175 : `aa`, `oh`, `ee`, `pp` (visèmes), `blink`, `smile`, `browUp`, `browDown` ;
- garde le squelette complet (80 os, mêmes noms pour les deux avatars) ;
- textures en 1024x1024 : corps et tête en JPEG, cheveux et cils en WebP avec transparence. La couleur des mèches
  est étalée dans les zones transparentes voisines (dans l'original elle y est noire, ce qui cerne les cheveux
  blonds au filtrage).

`inspect.js <fichier.fbx>` affiche la structure d'un avatar (maillages, os, formes) : utile pour en ajouter un autre.
La pose assise, le regard, les gestes et la bouche sont calculés par `websrc/avatar.js`.
