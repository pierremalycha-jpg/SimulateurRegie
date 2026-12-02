# Médias générés avec Higgsfield (2 décembre 2026)

Ces fichiers servent à fabriquer `GENERIQUE.mp4`, `GENERIQUE_FIN.mp4` et `PUB.mp4` (le `REPORTAGE` n'a pas changé).
Ils sont gardés ici parce qu'une nouvelle génération ne redonnerait pas les mêmes images.

Montage : `node content/render_habillage.js build/medias/CLIPS` (≈ 1 min 15). Le script ajoute l'habillage
(`content/habillage.html` : titres, crédits, cartons « PUBLICITÉ », signature de la marque), mixe le son
(voix off baissant la musique, niveau -19 LUFS comme les autres clips) et garde les durées de la version 1.2
(12 s, 11 s, 16,71 s) : la chronologie de l'émission ne bouge pas.

Attention : `content/render_clips.js` (ancien rendu dessiné) réécrit les mêmes fichiers ; ne le relancer que pour le REPORTAGE
(`node content/render_clips.js build/medias/CLIPS REPORTAGE`).

## Vidéos — modèle MAGI-2 (Sand AI), 1080p 25 i/s, sans son, 16:9 (30 à 33 crédits chacune)

| Fichier | Durée | Consigne (résumé) |
|---|---|---|
| `bg_generique.mp4` | 12 s | Vol dans une nébuleuse bleu-violet ; des traits cyan dessinent un cadre de visée au centre, que la caméra approche. Sans texte. |
| `bg_generique_fin.mp4` | 11 s | Recul aérien lent depuis la coupole d'un observatoire au sommet d'une montagne, sous la Voie lactée (rappel du reportage). |
| `bg_pub.mp4` | 13 s | Spot « Thé Boréal » en 3 plans : cueillette à la main au lever du jour, feuilles qui s'ouvrent dans une théière en verre, tasse fumante devant une fenêtre et une aurore boréale. Sans étiquette ni texte. |

Le texte n'est jamais demandé à l'IA (lettres déformées, accents faux) : tous les textes sont posés par `habillage.html`.

## Sons — ElevenLabs via Higgsfield

| Fichier | Modèle | Contenu |
|---|---|---|
| `music_generique.mp3` | ElevenLabs Music v2.5, 12 s | Thème d'ouverture électro-orchestral ; on saute la 1re seconde (presque muette) pour que l'impact tombe avec le titre. |
| `music_fin.mp3` | ElevenLabs Music v2.5, 11 s | Même univers, plus calme, se termine en fondu. |
| `music_pub.mp3` | ElevenLabs Music v2.5, 13 s | Piano, cordes douces, célesta. |
| `jingle_pub.mp3` | ElevenLabs Music v2.5 | Virgule « PUBLICITÉ » (on n'en garde que 2 s, en début et en fin de page). |
| `vo_P1.mp3` … `vo_P3.mp3` | Eleven v4, voix « Elodie » | « Thé Boréal. Cueilli à la main, infusé avec patience. » / « Une tasse… et le temps s'arrête. » / « Thé Boréal. Le goût du calme. » |

## Minutage de la PUB (16,71 s)

- 0 → 2 s : carton PUBLICITÉ ; 14,71 → 16,71 s : carton PUBLICITÉ.
- Spot 2 → 14,71 s : plans de `bg_pub.mp4` 0,39→4,24 / 4,24→8,16 / 8,16→13,10 (coupes à 5,85 s et 9,77 s du clip).
- Voix : P1 à 3,30 s (« infusé » tombe sur la théière), P2 à 8,80 s (la tasse apparaît dans la pause « Une tasse… »), P3 à 11,75 s
  avec le nom de la marque, signature « Le goût du calme. » à 13,38 s.
