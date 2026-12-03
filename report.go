package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"
)

// Rapport pour l'assistance : un seul fichier zip à copier sur la clé USB, à la place des photos du Journal.
// Il contient le journal affiché dans l'interface, les réglages, l'état du simulateur et les fichiers de mesures.

const reportMaxFile = 4 << 20 // on ne garde que la fin des très gros fichiers

// tail renvoie la fin d'un fichier (coupée au début d'une ligne), précédée d'une note si le début a été retiré.
func tail(b []byte, max int) []byte {
	if len(b) <= max {
		return b
	}
	b = b[len(b)-max:]
	if i := bytes.IndexByte(b, '\n'); i >= 0 {
		b = b[i+1:]
	}
	return append([]byte("[début du fichier retiré : seule la fin est jointe]\n"), b...)
}

// reportFiles : fichiers du dossier logs joints au rapport (mesures, notes des agents, dernier journal de CasparCG).
func reportFiles(logs string) []string {
	entries, _ := os.ReadDir(logs)
	var out, caspar []string
	for _, e := range entries {
		n := e.Name()
		switch {
		case e.IsDir():
		case strings.HasSuffix(n, ".csv"):
			out = append(out, n)
		case strings.HasPrefix(n, "caspar") && strings.HasSuffix(n, ".log"):
			caspar = append(caspar, n)
		}
	}
	sort.Strings(caspar)
	if len(caspar) > 0 {
		out = append(out, caspar[len(caspar)-1])
	}
	sort.Strings(out)
	return out
}

// buildReport fabrique le zip du rapport.
func (a *App) buildReport(now time.Time) ([]byte, error) {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	add := func(name string, b []byte) error {
		w, err := zw.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Deflate, Modified: now})
		if err != nil {
			return err
		}
		_, err = w.Write(b)
		return err
	}
	// texte lisible dans le Bloc-notes de Windows : UTF-8 avec BOM, fins de ligne CRLF
	text := func(lines []string) []byte {
		return append([]byte("\xef\xbb\xbf"), []byte(strings.Join(lines, "\r\n")+"\r\n")...)
	}
	sh := a.show.Snapshot()
	pos, _ := sh["t"].(float64)
	if e0, ok := sh["epoch0"].(int64); ok && sh["status"] == "playing" {
		pos = float64(now.UnixMilli()-e0) / 1000 // en lecture, « t » est l'instant de la dernière pause
	}
	head := []string{
		"RégieSim " + version + " — rapport du " + now.Format("02/01/2006 à 15:04:05"),
		fmt.Sprintf("Système : %s/%s — dossier : %s", runtime.GOOS, runtime.GOARCH, a.dir),
		fmt.Sprintf("Émission : %v (%v, à %.0f s)", sh["scenario"], sh["status"], pos),
		"",
		"Ce dossier contient : journal.txt (le « Journal » de l'interface), etat.json (réglages et état complet),",
		"et les fichiers du dossier logs (performance.csv, agents.csv, dernier journal de CasparCG).",
		"",
	}
	if err := add("LISEZ-MOI.txt", text(head)); err != nil {
		return nil, err
	}
	if err := add("journal.txt", text(a.caspar.Log())); err != nil {
		return nil, err
	}
	var st any
	json.Unmarshal(a.stateJSON(), &st)
	pretty, _ := json.MarshalIndent(st, "", "  ")
	if err := add("etat.json", pretty); err != nil {
		return nil, err
	}
	logs := a.path("logs")
	for _, n := range reportFiles(logs) {
		b, err := os.ReadFile(filepath.Join(logs, n))
		if err != nil {
			continue
		}
		if err := add("logs/"+n, tail(b, reportMaxFile)); err != nil {
			return nil, err
		}
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func (a *App) serveReport(w http.ResponseWriter, r *http.Request) {
	now := time.Now()
	b, err := a.buildReport(now)
	if err != nil {
		http.Error(w, "rapport impossible : "+err.Error(), 500)
		return
	}
	name := "RegieSim-rapport-" + now.Format("2006-01-02-1504") + ".zip"
	// une copie dans logs\ : on la retrouve même si le navigateur range le téléchargement ailleurs
	os.MkdirAll(a.path("logs"), 0o755)
	if os.WriteFile(a.path("logs", "dernier-rapport.zip"), b, 0o644) == nil {
		w.Header().Set("X-Rapport-Copie", "1") // l'interface n'annonce la copie que si elle existe
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", `attachment; filename="`+name+`"`)
	w.Header().Set("Cache-Control", "no-store")
	w.Write(b)
}
