package main

import (
	"fmt"
	"log"
	"strings"
	"time"
)

// Réglage automatique du rendu 3D.
//
// Le décor est précalculé par chaque page caméra ; seuls les personnages sont calculés à chaque image.
// Chaque page jouée par CasparCG indique toutes les 2 secondes combien d'images elle produit réellement
// et quelle part est arrivée en retard. Si le PC ne tient pas la cadence, le simulateur passe au niveau
// suivant, pour les 3 caméras à la fois (elles doivent garder le même aspect d'un plan à l'autre).
//
// Niveaux (les mêmes que dans websrc/cam.js) :
//
//	0  1080p, 50 i/s, contours lissés     3  1080p, 25 i/s
//	1  1080p, 50 i/s                      4  720p, 25 i/s
//	2  1080p, 25 i/s, contours lissés     5  540p, 25 i/s
//
// Le réglage automatique part du niveau 3 : 25 images/s parfaitement régulières (chaque image est répétée
// sur les deux trames, comme une caméra 25p), sans lissage. Si le PC ne suit pas, il descend ; s'il tient
// largement, il essaie une fois le niveau 2 (contours lissés), hors émission. Les niveaux à 50 images/s
// ne se choisissent qu'à la main, dans les Réglages.
const (
	maxTier     = 5
	defaultTier = 3 // niveau de départ du réglage automatique
	bestAuto    = 2 // meilleur niveau que le réglage automatique peut atteindre
)

// tierDiv : 2 pour les niveaux qui ne calculent qu'une image sur deux.
func tierDiv(t int) int {
	if t >= 2 {
		return 2
	}
	return 1
}

type camRep struct {
	fps, tier, long int // long = pourcentage d'images arrivées en retard
	at              time.Time
	// renseignés par la page (agents) : scénario chargé, moteur, instant affiché, coût d'une image, mémoire
	sc, eng string
	t, cost float64
	want    float64 // instant de l'émission attendu au moment du compte rendu
	heap    int
	metaAt  time.Time
}

// camMeta enregistre ce que la page caméra id affiche et ce que cela lui coûte.
func (a *App) camMeta(id int, sc, eng string, t, cost float64, heap int) {
	if id < 1 || id > 4 {
		return
	}
	// instant que l'émission avait au moment même du compte rendu (et non plus tard : pause, saut…)
	sh := a.show.Snapshot()
	now := time.Now()
	want, _ := sh["t"].(float64)
	if sh["status"] == "playing" {
		e0, _ := sh["epoch0"].(int64)
		want = float64(now.UnixMilli()-e0) / 1000
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	r := a.render.meta[id]
	r.sc, r.eng, r.t, r.cost, r.heap, r.metaAt, r.want = sc, eng, t, cost, heap, now, want
	a.render.meta[id] = r
}

type renderState struct {
	reps     map[int]camRep
	meta     map[int]camRep // dernières informations détaillées de chaque page (agents)
	gpu      string
	settle   time.Time // pas de décision avant cette heure (démarrage, changement de niveau)
	lowSince time.Time
	okSince  time.Time
	fpsAt    map[int]int // cadence mesurée à chaque niveau essayé depuis le lancement
	best     int         // meilleure cadence observée (ramenée à la cadence pleine)
	frozen   bool
	upTried  bool // un essai de remontée a déjà eu lieu depuis le lancement
	tryFrom  int  // niveau de départ de l'essai de remontée en cours (-1 = aucun)
	note     string
}

func newRenderState() renderState {
	return renderState{reps: map[int]camRep{}, meta: map[int]camRep{}, fpsAt: map[int]int{}, settle: time.Now().Add(20 * time.Second), tryFrom: -1}
}

// renderRestart : CasparCG (re)démarre, on repart de zéro avec une période de stabilisation
// (chargement des pages, compilation des shaders).
func (a *App) renderRestart() {
	a.mu.Lock()
	gpu := a.render.gpu
	a.render = newRenderState()
	a.render.gpu = gpu
	a.mu.Unlock()
}

// expectedFPS : cadence attendue des pages caméra selon le format vidéo des canaux.
func (a *App) expectedFPS() int {
	if strings.Contains(a.cfg.VideoMode, "2500") {
		return 25
	}
	return 50
}

func (a *App) tierLocked() int {
	switch a.cfg.Quality {
	case "high":
		return 0
	case "medium":
		return 1
	case "low":
		return 3
	case "minimal":
		return 5
	}
	if a.cfg.AutoTier < bestAuto || a.cfg.AutoTier > maxTier {
		return defaultTier
	}
	return a.cfg.AutoTier
}

func (a *App) renderSnapshotLocked() map[string]any {
	return map[string]any{"tier": a.tierLocked(), "auto": a.cfg.Quality == "auto" || a.cfg.Quality == "",
		"fps": a.expectedFPS(), "gpu": a.render.gpu, "frozen": a.render.frozen, "note": a.render.note,
		"people": a.peopleLocked(), "people_auto": validPeople(a.cfg.People) == "auto", "people_fallback": validPeople(a.cfg.People) == "auto" && a.cfg.PeopleAutoSimple}
}

// camReport enregistre la mesure d'une page caméra. Renvoie true si le niveau de qualité a changé.
// showPlaying : l'émission est en cours (on évite alors les essais de remontée).
func (a *App) camReport(id, fps, tier, long int, gpu string, showPlaying bool) bool {
	if id < 1 || id > 4 {
		return false
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	r := &a.render
	now := time.Now()
	r.reps[id] = camRep{fps: fps, tier: tier, long: long, at: now}
	if gpu != "" && gpu != r.gpu {
		r.gpu = gpu
		log.Printf("Rendu 3D des caméras : %s", gpu)
	}
	auto := a.cfg.Quality == "auto" || a.cfg.Quality == ""
	cur := a.tierLocked()
	if !auto || r.frozen {
		return false
	}
	// l'émission démarre pendant un essai de remontée : on revient tout de suite au niveau sûr
	if r.tryFrom >= 0 && showPlaying {
		back := r.tryFrom
		r.tryFrom = -1
		a.cfg.AutoTier = back
		r.settle, r.lowSince, r.okSince = now.Add(8*time.Second), time.Time{}, time.Time{}
		r.note = fmt.Sprintf("L'émission démarre : essai interrompu, retour au niveau %d.", back)
		log.Println("Qualité automatique — " + r.note)
		return true
	}
	if now.Before(r.settle) || tier != cur {
		return false
	}
	min, maxLong, n := 1000, 0, 0
	for _, c := range r.reps {
		if c.tier == cur && now.Sub(c.at) < 5*time.Second {
			n++
			if c.fps < min {
				min = c.fps
			}
			if c.long > maxLong {
				maxLong = c.long
			}
		}
	}
	if n == 0 {
		return false
	}
	// Cadence insuffisante si : plus de 2 % d'images en retard, ou moins de 90 % de la cadence attendue,
	// ou nettement moins que la meilleure cadence déjà observée (certains PC plafonnent à 48 ou 49 de
	// façon parfaitement régulière : ce n'est pas une raison d'alléger).
	div := tierDiv(cur)
	exp := a.expectedFPS()
	bad := maxLong > 2 || float64(min*div) < 0.9*float64(exp) || (r.best > 0 && float64(min*div) < 0.95*float64(r.best))
	if !bad && min*div > r.best {
		r.best = min * div
	}
	set := func(t int, pause time.Duration, note string) bool {
		a.cfg.AutoTier = t
		r.settle, r.lowSince, r.okSince = now.Add(pause), time.Time{}, time.Time{}
		r.note = note
		log.Println("Qualité automatique — " + note)
		return true
	}

	if !bad {
		r.lowSince = time.Time{}
		r.fpsAt[cur] = min
		if r.okSince.IsZero() {
			r.okSince = now
		}
		if r.tryFrom >= 0 && now.Sub(r.okSince) > 30*time.Second {
			r.tryFrom = -1
			r.note = fmt.Sprintf("Le niveau %d tient la cadence : il est conservé.", cur)
			log.Println("Qualité automatique — " + r.note)
			return true
		}
		// Un niveau mémorisé un mauvais jour ne doit pas rester pour toujours : une fois par lancement,
		// hors émission, on réessaie le niveau au-dessus.
		if cur > bestAuto && !r.upTried && !a.cfg.AutoSettled && r.tryFrom < 0 && !showPlaying && now.Sub(r.okSince) > 90*time.Second {
			r.upTried, r.tryFrom = true, cur
			return set(cur-1, 8*time.Second, fmt.Sprintf("Cadence stable : essai du niveau %d (meilleure image).", cur-1))
		}
		return false
	}

	r.okSince = time.Time{}
	what := fmt.Sprintf("%d images/s, %d %% en retard au niveau %d", min, maxLong, cur)
	if r.tryFrom >= 0 { // l'essai de remontée ne tient pas : retour immédiat, et on ne réessaiera plus
		back := r.tryFrom
		r.tryFrom = -1
		a.cfg.AutoSettled = true
		return set(back, 8*time.Second, "Essai non concluant ("+what+") : retour au niveau "+fmt.Sprint(back)+".")
	}
	if r.lowSince.IsZero() {
		r.lowSince = now
	}
	if now.Sub(r.lowSince) < 6*time.Second { // il faut 6 s de cadence insuffisante pour agir
		return false
	}
	r.fpsAt[cur] = min
	switch {
	case cur < maxTier:
		return set(cur+1, 8*time.Second, "Cadence insuffisante ("+what+") : passage au niveau "+fmt.Sprint(cur+1)+".")
	default:
		r.frozen = true
		r.note = "Même au rendu le plus léger, la cadence reste insuffisante (" + what + ") : la carte graphique n'est pas utilisée par CasparCG, ou la limite est ailleurs (voir le diagnostic CasparCG)."
		log.Println("Qualité automatique — " + r.note)
		return true
	}
}

// softGPU : CasparCG calcule l'image sans carte graphique (rendu logiciel) ?
func softGPU(gpu string) bool {
	g := strings.ToLower(gpu)
	for _, k := range []string{"swiftshader", "llvmpipe", "basic render", "software"} {
		if strings.Contains(g, k) {
			return true
		}
	}
	return false
}
