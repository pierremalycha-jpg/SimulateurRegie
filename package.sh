#!/bin/bash
# Assemble le dossier à copier sur le PC de la régie, puis en fait une archive zip.
set -e
cd "$(dirname "$0")"
./build.sh >/dev/null
rm -rf dist && mkdir -p dist/RegieSim/casparcg
cp build/RegieSim.exe dist/RegieSim/
cp -r build/medias dist/RegieSim/medias
rm -rf dist/RegieSim/medias/SYSTEM dist/RegieSim/medias/FOOT
# fichiers texte lisibles dans le Bloc-notes de Windows (UTF-8 avec BOM, fins de ligne CRLF)
printf '\xef\xbb\xbf' > dist/RegieSim/LISEZ-MOI.txt && sed 's/$/\r/' LISEZ-MOI.txt >> dist/RegieSim/LISEZ-MOI.txt
cp web/avatars/LICENSE.txt dist/RegieSim/LICENCE-Rocketbox.txt  # licence MIT des personnages réalistes (à garder avec le programme)
cp web/menu/inter-LICENCE.txt dist/RegieSim/LICENCE-Inter.txt  # licence OFL de la police du menu
printf '\xef\xbb\xbfCopier ici le dossier de CasparCG Server 2.5.1 (celui qui contient casparcg.exe).\r\nVoir LISEZ-MOI.txt, point 2.\r\n' > "dist/RegieSim/casparcg/COPIER ICI CASPARCG.txt"
# le nom du zip suit le numéro de version de main.go
V=$(sed -n 's/^const version = "\(.*\)"$/\1/p' main.go)
(cd dist && rm -f RegieSim-*.zip && zip -q -r "RegieSim-$V.zip" RegieSim)
# petit zip de mise à jour : les fichiers à remplacer sur le PC de la régie depuis la 1.6 (la 2.0 n'ajoute au dossier
# « medias » que le nouveau reportage)
(cd dist && zip -q "RegieSim-$V-mise-a-jour.zip" RegieSim/RegieSim.exe RegieSim/LISEZ-MOI.txt RegieSim/LICENCE-Rocketbox.txt RegieSim/LICENCE-Inter.txt \
  RegieSim/medias/CLIPS/REPORTAGE.mp4)
ls -la dist dist/RegieSim; du -sh dist/RegieSim dist/RegieSim-"$V"*.zip
