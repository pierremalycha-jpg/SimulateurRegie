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

## Émission « Hors Champ » (version 2.1) — tout via Higgsfield, le 3 décembre 2026

Fichiers dans `horschamp/` (images, plans vidéo, musiques) et `voix/HC_*.mp3` (voix). Les six clips `HC_*.mp4`
(1920x1080, 25 i/s, h264 + AAC 48 kHz, -19 LUFS) sont montés par `content/render_habillage.js` avec la page
`content/habillage_horschamp.html` (identité bleu marine / orange, titre qui « sort du cadre »). Lieux, personnes,
bateau et marques (« Amarre », « Vent d'Ouest », le port de Kerlann) sont **inventés**.

### Images — GPT Image 2.6 (2K, 16:9)

| Fichier | Travail Higgsfield | Qualité | Sert à |
|---|---|---|---|
| `gen_cote.jpg` | `ecf3ee8f-b401-4cdc-b821-dea68445f9e9` | low | générique (puis animé, voir plus bas) |
| `r1_plantation.jpg` | `49bea1a0-1696-4b84-8fb6-0b7bd11531e2` | low | reportage 1 + image `SOM1` du sommaire |
| `r1_mains.jpg` | `4c20d30b-a9c6-4dec-9d4a-866f6cb1695c` | medium | reportage 1 (plan fixe animé par la page) |
| `r1_ganivelles.jpg` | `60929178-854b-4e55-abd7-629b0f209281` | medium | reportage 1 (plan fixe animé par la page) |
| `r1_itw.jpg` | `7b33c0a1-1511-4f19-96e5-dde3418a5f47` | low | reportage 1, interview |
| `r2_atelier.jpg` | `cee214df-d45c-4f33-8c7e-b541860aea42` | low | reportage 2 + image `SOM2` du sommaire |
| `r2_mains.jpg` | `396665af-415d-4f55-9aff-f913e6b442f4` | medium | reportage 2 (plan fixe animé par la page) |
| `r2_itw.jpg` | `f6349322-4ee9-4fe5-a6ec-ccb0701df47c` | low | reportage 2, interview |
| `r2_quai.jpg` | `53625169-4e60-4e19-b661-8f13d98a06cb` | medium | reportage 2 (plan fixe animé par la page) |
| `som3_fete.jpg` | `56840bee-025c-4765-900d-2660095d9869` | medium | image `SOM3` du sommaire |
| `duplex_fond.jpg` | `798b1ac1-7c37-4088-8e30-f5c2f33bc380` | medium | fond du duplex (port, derrière Léa, CAM 3) |
| `pub1.jpg` | `bf862745-3809-4767-90d0-2778274bfdb1` | low | publicité « Amarre » |
| `pub2.jpg` | `0edf4744-dbc2-49a0-b9a8-594e2da93490` | medium | publicité « Vent d'Ouest » |
| `fin_phare.jpg` | `00270408-13a0-4259-aca1-b5d5a568d5f8` | medium | générique de fin |

`build/medias/HORSCHAMP/SOM1.jpg`, `SOM2.jpg`, `SOM3.jpg` (1920x1080) sont tirées de `r1_plantation`, `r2_atelier`
et `som3_fete` ; `duplex_fond.jpg` y est copiée telle quelle (2688x1520).

### Plans vidéo — Grok Imagine Video 1.5 Lite (720p, 6 s, à partir des images ci-dessus)

| Fichier | Travail Higgsfield |
|---|---|
| `v_gen_cote.mp4` | `5beb8acf-c8ae-4ff3-aefc-4026fa334375` |
| `v_r1_plantation.mp4` | `57fb9f43-e954-44f6-90fa-e0d694cccbe2` |
| `v_r1_itw.mp4` | `3095c8c7-a655-48e1-b1a5-994793481a0c` |
| `v_r2_atelier.mp4` | `58bb902d-91f7-47de-8d8f-b72f7dc092d3` |
| `v_r2_itw.mp4` | `93fe3e28-2a34-454f-afcf-26dcd9aee671` |
| `v_pub1.mp4` | `d76149b5-1d08-4ea0-9fc3-3101ea1053e2` |

Les autres plans des reportages sont les images fixes, avec un lent mouvement de cadre (« Ken Burns ») dessiné par
la page. Les interviews **ne sont pas synchronisées aux lèvres** (plans de personnes qui écoutent / parlent peu,
la voix est posée par-dessus) : c'est volontaire, pour le coût (la synchronisation du reportage de la 2.0 a coûté 40 crédits).

### Musiques — ElevenLabs Music v2.5 (instrumentales)

| Fichier | Travail Higgsfield | Sert à |
|---|---|---|
| `music_theme.mp3` | `5d936c21-6720-4bef-9526-264b78919374` | générique de début (0-12 s) et de fin (18-30 s) |
| `music_rep1.mp3` | `73a8311c-8cbe-4d37-aa1d-afd90cea980e` | reportage 1, sous la voix |
| `music_rep2.mp3` | `e683ea3b-446e-4e5e-95d7-95f9aaa3f14a` | reportage 2, sous la voix |
| `music_pub1.mp3` | `c5a13316-6d36-4ec4-9c5e-71bb2645a4ac` | publicité 1 |
| `music_pub2.mp3` | `cd10d3a5-506e-4de7-809b-0b8ca3347b3c` | publicité 2 |

### Voix — Eleven v4 (préréglages Higgsfield)

| Rôle | Voix | Fichiers |
|---|---|---|
| Julien Arnaud, présentateur | « Harrison » `573e5163-59b3-4926-aab1-951ef2985f81` | 16 répliques du plateau (`HC_L…`) |
| Léa Morvan, correspondante en duplex | « Chloe » `e9cfbbf0-4476-46be-b396-596eb774b165` | 5 répliques (`HC_L…`) |
| Reportage 1, commentaire | « Imogen » `3811e986-0891-47cf-a1f5-78a1d62a547a` | `HC_REPORTAGE_1_R1` … `R3` |
| Reportage 1, bénévole interviewée | « Luna » `375a3398-e3b4-4f91-845d-42181e352899` | `HC_REPORTAGE_1_ITW` |
| Reportage 2, commentaire | « Orion » `ed69c516-92d2-4b30-a967-617737a342e5` | `HC_REPORTAGE_2_R1` … `R3` |
| Reportage 2, charpentier interviewé | « Gideon » `1ad38ba4-9cc4-4f2f-9fde-b0fefdf67ae5` | `HC_REPORTAGE_2_ITW` |
| Publicité « Amarre » | « Caspian » `ef70cc83-3015-4bad-9359-0ea968c43ec0` | `HC_PUB_1_P1`, `P2` |
| Publicité « Vent d'Ouest » | « Vesper » `c3204739-4084-41a3-9dc5-c805b307ec18` | `HC_PUB_2_P1`, `P2` |

Les textes sont dans `content/scenario_horschamp.json`. Aucune de ces voix ne sert dans « Plein Cadre », le football
ou la scripte.

Coût total (relevé des transactions) : ≈ 100 crédits — images 21,5 ; plans vidéo 36 ; musiques 19,8 ; voix 23,2
(essais de voix compris). Reste sur le compte après coup : 13,51 crédits.

Pour refaire :
```
cd content
python gen_voices.py scenario_horschamp.json ../build/medias plateau
python gen_voices.py scenario_horschamp.json ../build/medias clips HC_REPORTAGE_1 HC_REPORTAGE_2 HC_PUB_1 HC_PUB_2
cd .. && node content/render_habillage.js build/medias/CLIPS HC_GENERIQUE HC_GENERIQUE_FIN HC_PUB_1 HC_PUB_2 HC_REPORTAGE_1 HC_REPORTAGE_2
```
(`plateau` refait aussi `build/medias/HORSCHAMP/scenario.json`, chronologie et images du sommaire comprises.)
