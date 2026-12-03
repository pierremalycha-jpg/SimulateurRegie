# Médias générés avec Higgsfield (2 décembre 2026)

Ces fichiers servent à fabriquer `GENERIQUE.mp4`, `GENERIQUE_FIN.mp4`, `PUB.mp4` et, depuis la 2.0 (3 décembre 2026),
`REPORTAGE.mp4` (voir la section « Reportage » plus bas).
Ils sont gardés ici parce qu'une nouvelle génération ne redonnerait pas les mêmes images.

Montage : `node content/render_habillage.js build/medias/CLIPS [CLIP …]` (≈ 1 min 15 par clip de 50 s). Le script ajoute l'habillage
(`content/habillage.html` : titres, crédits, cartons « PUBLICITÉ », signature de la marque), mixe le son
(voix off baissant la musique, niveau -19 LUFS comme les autres clips) et garde les durées de la version 1.2
(12 s, 11 s, 16,71 s) : la chronologie de l'émission ne bouge pas.

Attention : `content/render_clips.js` (ancien rendu dessiné) réécrit les mêmes fichiers ; il ne sert plus pour aucun clip livré.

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

## Voix de l'émission (version 1.4) — Eleven v4 via Higgsfield

Toutes les répliques du plateau et du reportage, dans `voix/` (un mp3 44,1 kHz par réplique, tel que téléchargé).
`content/gen_voices.py` les prend à la place de Piper : coupe des silences, niveau -19 LUFS sur le fichier stéréo final,
crêtes arrondies au-dessus de -6 dBFS (jamais plus de -2 dBFS), 48 kHz, enveloppe pour le mouvement des lèvres.

| Rôle | Voix Higgsfield (préréglage) | Fichiers |
|---|---|---|
| Claire Morel, présentatrice | « Celine » `57ccb351-84d7-54ba-afd4-26b566ca6023` | `L001` `L002` `L003` `L005` `L007` `L009` `L011` `L012` `L014` `L016` `L018` `L019` `L020` `L022` `L024` |
| Marc Delmas, invité | « Marcus » `6f98d3dd-324f-4845-8c28-c1d1647a06cd` | `L004` `L006` `L008` `L010` `L013` `L015` `L017` `L021` `L023` |
| Voix off du reportage | « Callum » `858499d9-fef5-40e1-bc29-b4dc661dc283` | `REPORTAGE_R1` … `REPORTAGE_R4` |
| Bénévole interviewée | « Ines » `023ebf5e-1970-40d8-825c-a5ef6a1dd4ff` | `REPORTAGE_ITW` |
| Pub Thé Boréal (inchangée) | « Elodie » | `../vo_P1.mp3` … `vo_P3.mp3` |

Modèle `elevenlabs_v4`, réglages par défaut, un appel par réplique avec le texte exact de `scenario_etoiles.json`
(≈ 0,3 à 0,9 crédit la réplique). Aucune voix Higgsfield n'est d'origine française : ces quatre-là ont été choisies
parmi 12 essais sur la même phrase (meilleure reconnaissance par Whisper « medium » en français, voix bien distinctes).

Contrôle : transcription de chaque fichier final par Whisper ; 560 mots sur 570 identiques au texte, les écarts restants
sont des nombres écrits en chiffres et des homophones (« l'a pointée » / « la pointait », « cette semaine » / « sept semaines »).
`L018` a été reprise : la voix disait « On nous la date » sur trois prises ; le texte devient « Notez bien la date. ».

Pour changer une réplique : la régénérer avec la même voix, la ranger sous le même nom dans `voix/`, puis
```
cd content
python gen_voices.py scenario_etoiles.json ../build/medias clips REPORTAGE   # si la réplique est dans le reportage
python gen_clips_audio.py && cp work/clips.json ../build/medias/CLIPS/       # puis :
node render_clips.js ../build/medias/CLIPS REPORTAGE
python gen_voices.py scenario_etoiles.json ../build/medias plateau           # voix du plateau + chronologie
```
(sans fichier dans `voix/`, la réplique est refaite avec Piper.) Attention : `gen_clips_audio.py` réécrit aussi
`work/GENERIQUE.wav` et `work/PUB.wav` (anciens sons dessinés, plus utilisés pour les clips livrés).

## Commentaires du football (version 1.6) — Eleven v4 via Higgsfield

57 phrases dans `commentaire/` (un mp3 par phrase, tel que téléchargé), texte et type d'action dans
`content/commentaire/phrases.json`. `python3 content/commentaire/build_commentaire.py` les prépare pour CasparCG
(`build/medias/COMMENTAIRE/*.wav`, silences coupés, -17 LUFS, et `commentaire.json` avec les durées, lu par le simulateur).

| Rôle | Voix Higgsfield (préréglage) | Phrases |
|---|---|---|
| Commentateur (actions) | « Andre » `f1e8226e-2248-4d5f-b43c-0a79e9949dbf` | entrée, coup d'envoi, buts, arrêts, occasions, fautes, cartons, penalty, corners, hors-jeu, remplacements, fin |
| Consultant | « Julian » `95429266-c0ac-4137-a209-63b8812b0f23` | alignement, ralentis, résultat, phrases d'ambiance |

Modèle `elevenlabs_v4`, réglages par défaut (≈ 0,3 à 0,9 crédit la phrase, ≈ 30 crédits en tout avec les essais).
« Andre » a été choisi parmi 5 voix masculines sur la même phrase (seule voix dont Whisper « small » reconnaît « But ! »).
Le cri « BUUUT ! » était souvent compris « Bot » ou « Butte » : les phrases de but sont écrites « Buuuuut ! »,
« Il y a but ! » ou « Et c'est le but ! ». Contrôle par Whisper de chaque phrase : les écarts restants sont l'accent
(« Cue de sifflet », « corneur ») et les noms d'équipes écrits en minuscules.

## Reportage « Les veilleurs de la nuit » (version 2.0, 3 décembre 2026)

Avant la 2.0, le reportage était dessiné par programme (`clips.html`) ; seules ses voix venaient de Higgsfield.
Il est maintenant fait de 5 plans vidéo Higgsfield, montés par `render_habillage.js` (clip `REPORTAGE`) avec l'habillage
de `habillage.html` (titre, synthé de l'interviewée, carton « Extinction de l'éclairage public… », signature, fondus).
Durée (50,72 s), coupes et instants des voix inchangés : la chronologie de l'émission ne bouge pas.

Plans : modèle MAGI-2 (Sand AI), 1080p 25 i/s, sans son, 16:9, 2,5 crédits la seconde.

| Fichier | Durée | Utilisé | Consigne (résumé) |
|---|---|---|---|
| `rep_montagne.mp4` | 11,28 s | 0 → 10,16 s | Vol de drone vers un petit observatoire à coupole sur un sommet enneigé, Voie lactée, croissant de lune, lueur d'une ville dans la vallée. |
| `rep_coupole.mp4` | 8,08 s | 0 → 7,68 s | La fente de la coupole s'ouvre sur un télescope éclairé en rouge ; au premier plan, visiteurs et bénévoles avec lampes frontales rouges. |
| `rep_itw.mp4` | 13,2 s | 0 → 12,16 s | Interview de nuit : femme d'une quarantaine d'années, parka verte, micro du journaliste en bas à gauche, lunette sur trépied derrière. **Lèvres synchronisées** (Sync Lipsync 3, `sync_so`) sur `voix/REPORTAGE_ITW.mp3`, qui commence à 0,48 s dans le plan. |
| `rep_vallee.mp4` | 13,2 s | 0 → 12,48 s | Accéléré : une vallée éclairée en orange s'éteint quartier par quartier (≈ 4,5 à 7 s dans le plan) et la Voie lactée apparaît. |
| `rep_ciel.mp4` | 9,04 s | 0 → 8,24 s | Silhouettes de trois personnes et d'une lunette sur une colline, étoiles filantes, lente montée vers la Voie lactée. |

Le plan d'interview d'origine (avant synchronisation) est le travail Higgsfield `c3d0aa69-67c7-40ca-adf2-e8928fbb5771`.

Son :
- `music_reportage.mp3` : ElevenLabs Music v2.5, 52 s, instrumental (piano, nappes, cordes douces, célesta), baissée sous la voix ;
  elle finit d'elle-même à 50,7 s.
- Voix : `voix/REPORTAGE_R1` … `R4` inchangées (« Callum », 1.4). `voix/REPORTAGE_ITW.mp3` a été **régénérée** le 3 décembre 2026
  (même voix « Ines » `023ebf5e-1970-40d8-825c-a5ef6a1dd4ff`, même texte, Eleven v4) : la synchronisation des lèvres devait
  partir d'un son déjà chez Higgsfield. Elle dure 11,19 s une fois préparée (11,06 s pour l'ancienne prise).
- Mixage : voix aux instants 1,30 / 10,579 / 18,32 / 30,504 / 43,17 s, ensemble à -19 LUFS (musique seule ≈ -25 LUFS).

Coût : ≈ 135 crédits (plans) + 40 (synchronisation) + musique et voix.

Pour refaire le reportage après un changement de réplique :
```
cd content
python gen_voices.py scenario_etoiles.json ../build/medias clips REPORTAGE
cd .. && node content/render_habillage.js build/medias/CLIPS REPORTAGE
```
Si la réplique de l'interview change, il faut refaire la synchronisation des lèvres de `rep_itw.mp4` (sinon la bouche ne suit plus).

## Annonces de la scripte (version 1.7) — Eleven v4 via Higgsfield

34 prises dans `annonces/` (un mp3 par phrase, tel que téléchargé), textes dans `content/annonces/phrases.json`.
`python3 content/annonces/build_annonces.py` en fait les 39 fichiers de `web/annonces/` (mono 44,1 kHz, 96 kbit/s,
silences coupés, un seul niveau : -16 LUFS, crête ≤ -1,5 dBTP) et `annonces.json` (durées et textes). La prise `count`
(« Cinq. Quatre. Trois. Deux. Un. Top ! ») est découpée en `n5` … `n1`, `top` d'après les silences, avec le même gain
pour les six. Ces fichiers sont embarqués dans l'exécutable et joués par le navigateur de l'interface (jamais par CasparCG).

| Rôle | Voix Higgsfield (préréglage) | Phrases |
|---|---|---|
| Scripte | « Nora » `d081b915-6623-4a44-bacf-80d0f1c90a03` | « Générique / Reportage / Publicité / Média dans une minute, trente secondes, dix secondes », « Fin du … dans … », décompte, fin de l'émission, coup d'envoi, ralentis, fin du match, phrase d'essai |

Modèle `elevenlabs_v4`, réglages par défaut (0,23 crédit la phrase ; ≈ 12 crédits en tout avec les essais et les reprises).
« Nora » a été choisie parmi 9 voix féminines sur « Fin du reportage dans trente secondes. » : elle est bien comprise par
Whisper et ne sert nulle part ailleurs dans l'émission (la scripte ne doit pas être confondue avec une voix du programme).
Contrôle par Whisper « medium » : six phrases ont été reprises (« Fin » compris « Fond » sur trois prises ; « Coup
d'envoi » compris « Cue d'envoi », devenu « Le coup d'envoi … » ; « Fin du ralenti » devenu « Le ralenti se termine. »).
Écart restant : « Ralenti prêt » est transcrit « Ralentis près » (homophones).
