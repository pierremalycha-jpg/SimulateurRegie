#!/bin/bash
# Construit les pages web puis l'exécutable Windows (et une version Linux pour les tests).
set -e
cd "$(dirname "$0")"
npx esbuild websrc/cam.js websrc/ui.js --bundle --minify --format=iife --target=chrome100 --outdir=web/dist --log-level=warning
GOOS=windows GOARCH=amd64 go build -trimpath -ldflags "-s -w" -o build/RegieSim.exe .
go build -o build/regiesim-linux .
ls -la build/RegieSim.exe web/dist
