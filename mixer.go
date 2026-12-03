package main

// Mode « Sur cet écran » (sans équipement) : pas de CasparCG ni de carte SDI, les 4 sources sont
// affichées dans l'interface et un mélangeur logiciel (touches 1 à 4 du clavier) choisit ce qui part
// à l'antenne. Ce fichier tient l'état de ce mélangeur : sortie ANTENNE (programme), sortie
// PRÉPARATION (preview), fondu en cours, et la liste des commutations (bande de montage + journal CSV).

import (
	"fmt"
	"os"
	"path/filepath"
	"time"
)

const (
	modeSDI   = "sdi"   // sorties SDI DeckLink vers un mélangeur externe (CasparCG)
	modeLocal = "local" // tout sur cet écran, mélangeur au clavier
)

// validOutputMode : "" (pas encore choisi, premier lancement) est gardé tel quel ; le serveur le traite comme « sdi ».
func validOutputMode(m string) string {
	if m == modeLocal || m == modeSDI {
		return m
	}
	return ""
}

func (c Config) local() bool { return c.OutputMode == modeLocal }

// MixCut : une commutation, à l'instant t de l'émission (secondes).
type MixCut struct {
	T    float64 `json:"t"`
	Src  int     `json:"src"`
	Kind string  `json:"kind"` // cut | fondu
}

type Mixer struct {
	PGM      int      `json:"pgm"`       // source à l'antenne (1 à 4)
	PVW      int      `json:"pvw"`       // source en préparation
	FadeFrom int      `json:"fade_from"` // fondu en cours : source qui s'efface (0 = aucun)
	FadeAt   int64    `json:"fade_at"`   // début du fondu (heure du serveur, ms)
	FadeMs   int      `json:"fade_ms"`   // durée du fondu en cours
	Since    int64    `json:"since"`     // heure (ms) de la dernière commutation
	Cuts     []MixCut `json:"cuts"`      // bande de montage de l'émission en cours
}

func newMixer() Mixer {
	return Mixer{PGM: 1, PVW: 2, Since: time.Now().UnixMilli(), Cuts: []MixCut{{0, 1, "cut"}}}
}

func validFade(ms int) int { return int(clamp(float64(ms), 200, 3000)) }

// endFade termine le fondu en cours s'il est fini (ou tout de suite si force).
func (m *Mixer) endFade(now int64, force bool) {
	if m.FadeFrom != 0 && (force || now >= m.FadeAt+int64(m.FadeMs)) {
		m.FadeFrom = 0
	}
}

// record ajoute la commutation à la bande de montage. Avant le lancement, seule compte la source de départ ;
// après un retour en arrière dans l'émission, ce qui suivait l'instant repris est effacé.
func (m *Mixer) record(t float64, active bool, kind string) {
	if !active {
		m.Cuts = []MixCut{{0, m.PGM, kind}}
		return
	}
	k := len(m.Cuts)
	for k > 0 && m.Cuts[k-1].T >= t-0.001 {
		k--
	}
	m.Cuts = append(m.Cuts[:k], MixCut{t, m.PGM, kind})
	if len(m.Cuts) > 2000 {
		m.Cuts = m.Cuts[len(m.Cuts)-2000:]
	}
}

// Apply exécute une commande du mélangeur. t : instant de l'émission, active : émission lancée (lecture ou pause).
// Renvoie true si la source à l'antenne a changé.
func (m *Mixer) Apply(act string, src int, fadeMs int, now int64, t float64, active bool) (bool, error) {
	if (act == "pgm" || act == "pvw") && (src < 1 || src > 4) {
		return false, fmt.Errorf("source inconnue")
	}
	m.endFade(now, true) // toute nouvelle commande termine le fondu en cours
	switch act {
	case "pgm": // commutation directe (touches 1 à 4) : la préparation ne bouge pas
		if src == m.PGM {
			return false, nil
		}
		m.PGM = src
	case "pvw":
		m.PVW = src
		return false, nil
	case "cut": // CUT : préparation et antenne s'échangent
		if m.PVW == m.PGM {
			return false, nil
		}
		m.PGM, m.PVW = m.PVW, m.PGM
	case "fondu": // AUTO : fondu enchaîné de l'antenne vers la préparation, puis échange
		if m.PVW == m.PGM {
			return false, nil
		}
		m.FadeFrom, m.FadeAt, m.FadeMs = m.PGM, now, validFade(fadeMs)
		m.PGM, m.PVW = m.PVW, m.PGM
	default:
		return false, fmt.Errorf("action inconnue")
	}
	m.Since = now
	kind := "cut"
	if act == "fondu" {
		kind = "fondu"
	}
	m.record(t, active, kind)
	return true, nil
}

// Reset : remise à zéro de l'émission (ou autre émission) : la bande de montage repart de la source à l'antenne.
func (m *Mixer) Reset() {
	m.endFade(0, true)
	m.Cuts = []MixCut{{0, m.PGM, "cut"}}
}

// ---------- côté application ----------

// showClock renvoie l'instant de l'émission et si elle est lancée.
func (a *App) showClock() (float64, bool, string) {
	sh := a.show.Snapshot()
	st, _ := sh["status"].(string)
	t, _ := sh["t"].(float64)
	if st == "playing" {
		if e0, ok := sh["epoch0"].(int64); ok {
			t = float64(time.Now().UnixMilli()-e0) / 1000
		}
	}
	id, _ := sh["scenario"].(string)
	return t, st == "playing" || st == "paused", id
}

var sourceNames = map[int]string{1: "CAM 1", 2: "CAM 2", 3: "CAM 3", 4: "MÉDIA"}

func (a *App) mixAction(act string, src, fadeMs int) error {
	t, active, scen := a.showClock()
	foot := a.show.IsFoot()
	now := time.Now().UnixMilli()
	a.mu.Lock()
	if fadeMs <= 0 {
		fadeMs = a.cfg.FadeMs
	}
	changed, err := a.mixer.Apply(act, src, fadeMs, now, t, active)
	pgm, kind := a.mixer.PGM, act
	a.mu.Unlock()
	if err != nil || !changed || !active {
		return err
	}
	name := sourceNames[pgm]
	if foot && pgm == 4 {
		name = "CAM 4"
	}
	if kind != "fondu" {
		kind = "cut"
	}
	a.logCut(scen, t, name, kind)
	return nil
}

func (a *App) mixReset() {
	a.mu.Lock()
	a.mixer.Reset()
	a.mu.Unlock()
}

// logCut : journal des commutations (logs\realisation.csv), lisible dans Excel, pour revoir le travail d'un élève.
func (a *App) logCut(scen string, t float64, src, kind string) {
	dir := a.path("logs")
	os.MkdirAll(dir, 0o755)
	p := filepath.Join(dir, "realisation.csv")
	_, err := os.Stat(p)
	f, ferr := os.OpenFile(p, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if ferr != nil {
		return
	}
	defer f.Close()
	if os.IsNotExist(err) {
		f.WriteString("\xef\xbb\xbfdate;heure;emission;temps;source;transition\r\n")
	}
	now := time.Now()
	ts := int(t)
	fmt.Fprintf(f, "%s;%s;%s;%02d:%02d.%d;%s;%s\r\n", now.Format("2006-01-02"), now.Format("15:04:05"), scen,
		ts/60, ts%60, int((t-float64(ts))*10), src, kind)
}
