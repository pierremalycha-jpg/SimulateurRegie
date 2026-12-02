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
printf '\xef\xbb\xbfCopier ici le dossier de CasparCG Server 2.5.1 (celui qui contient casparcg.exe).\r\nVoir LISEZ-MOI.txt, point 2.\r\n' > "dist/RegieSim/casparcg/COPIER ICI CASPARCG.txt"
(cd dist && rm -f RegieSim-1.6.zip && zip -q -r RegieSim-1.6.zip RegieSim)
ls -la dist dist/RegieSim; du -sh dist/RegieSim dist/RegieSim-1.6.zip
