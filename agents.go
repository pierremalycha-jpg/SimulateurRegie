package main

import (
	"fmt"
	"math"
	"os"
	"runtime"
	"strings"
	"sync"
	"time"
)

// Les agents du football.
//
// Trois petits programmes tournent en permanence dans le simulateur, à côté du déroulé :
//
//   - l'agent « Déroulement » veille au bon déroulement du match : match tiré au sort cohérent, 4 pages caméra
//     vivantes, toutes sur le même match et à la même seconde ; il recharge une page qui décroche et
//     signale ce qu'il ne sait pas réparer ;
//   - l'agent « Ressources » veille à ce que le football ne soit pas trop gourmand : il mesure ce que coûte
//     chaque image, la note de fluidité et la charge du processeur, et allège le stade (niveau de détail)
//     avant que l'image ne saccade ; il vérifie aussi qu'aucune page de football ne tourne pour rien pendant
//     l'émission de plateau ;
//   - le « Superviseur » vérifie que les deux agents font leur travail : il refait ses propres constats sans
//     se fier à eux (pages muettes, fluidité, oscillations…) et leur donne une note sur 10, toutes les
//     10 secondes, moyennée sur les 5 dernières minutes.
//
// Leurs actions s'affichent dans l'interface (cadre « Agents ») et dans le Journal ; les notes sont consignées
// dans logs/agents.csv. La logique est séparée de la collecte des mesures (obs) pour être testée sans CasparCG.

type pageObs struct {
	Silent float64 // secondes depuis le dernier compte rendu de la page (-1 : jamais)
	Sc     string  // scénario et tirage affichés (« FOOT#3 »)
	Eng    string  // moteur : foot | plateau
	DT     float64 // écart (s) entre l'instant affiché et l'instant attendu ; NaN si inconnu
	Cost   float64 // temps de calcul moyen d'une image (ms)
	Heap   int     // mémoire de la page (Mo)
	FPS    int
	Late   int
}

func (p pageObs) alive() bool { return p.Silent >= 0 && p.Silent < 8 }

type obs struct {
	Now         time.Time
	Foot        bool
	WantSc      string
	SinceSelect float64 // secondes depuis le dernier changement de scénario ou de tirage
	Playing     bool
	Ready       bool    // CasparCG prêt
	ReadyFor    float64 // depuis combien de secondes
	Pages       [5]pageObs
	Score       float64 // note de fluidité (-1 : pas de mesure)
	Budget      float64 // durée d'une image calculée (ms)
	CPU         float64 // charge du processeur du PC (%) ; -1 inconnue
	Detail      int     // niveau de détail du stade
	MatchBad    []string
	MemMB       float64 // mémoire du simulateur lui-même
	// plateau : personnages affichés ("real" : avatars réalistes, "simple" : stylisés), réglage automatique ou non,
	// et image calculée sans carte graphique (rendu logiciel)
	People     string
	PeopleAuto bool
	Soft       bool
	Tier       int // niveau de rendu en cours (au-delà de 3 : la définition est déjà réduite)
}

// worstCost : coût d'image le plus élevé parmi les pages vivantes
func (o obs) worstCost() float64 {
	w := 0.0
	for id := 1; id <= 4; id++ {
		if o.Pages[id].alive() && o.Pages[id].Cost > w {
			w = o.Pages[id].Cost
		}
	}
	return w
}

type incident struct {
	since, lastTry time.Time
	tries          int
	escalated      bool
	what           string
}

type Agent struct {
	Name    string   `json:"name"`
	Role    string   `json:"role"`
	Status  string   `json:"status"` // veille | ok | attention | alerte
	Summary string   `json:"summary"`
	Note    float64  `json:"note"` // note du superviseur (-1 : pas encore notée)
	Why     string   `json:"why"`
	Actions []string `json:"actions"`
	Checks  int      `json:"checks"`
	Fixed   int      `json:"fixed"`

	lastRun   time.Time
	incidents map[string]*incident
	actions   []time.Time // instants des actions (pour repérer l'acharnement)
	out       *[]string   // messages pour le Journal, écrits une fois les verrous relâchés
	windows   []float64   // notes des fenêtres de 10 s (5 dernières minutes)
	reasons   []string
}

func (g *Agent) act(now time.Time, text string) {
	line := now.Format("15:04:05") + "  " + text
	g.Actions = append([]string{line}, g.Actions...)
	if len(g.Actions) > 8 {
		g.Actions = g.Actions[:8]
	}
	g.actions = append(g.actions, now)
	if g.out != nil {
		*g.out = append(*g.out, "[Agent "+g.Name+"] "+text)
	}
}

func (g *Agent) recentActions(now time.Time, d time.Duration) int {
	n := 0
	for _, t := range g.actions {
		if now.Sub(t) < d {
			n++
		}
	}
	return n
}

type agentHooks struct {
	reload    func(id int)          // recharger la page de la caméra id dans CasparCG
	redraw    func()                // tirer un nouveau match
	stopCam4  func()                // arrêter la page CAM 4 (hors football)
	setDetail func(n int)           // niveau de détail du stade
	setPeople func(simple bool)     // plateau : revenir aux personnages stylisés (réglage automatique)
	holdTier  func(d time.Duration) // demander au réglage automatique de la qualité d'attendre
	note      func(s string)        // écrire dans le Journal
}

type Agents struct {
	mu   sync.Mutex
	dero Agent
	res  Agent
	sup  struct {
		Summary string `json:"summary"`
		last    time.Time
	}
	hooks   agentHooks
	pending []func() // actions à mener une fois le verrou relâché
	msgs    []string

	lastSc     string
	scSince    time.Time
	readySince time.Time

	// agent Ressources
	highSince, lowSince, settle, lastDown time.Time
	stableFound                           bool
	uiPreview                             int
	peopleHigh                            time.Time // plateau : début de la charge élevée avec les personnages réalistes
	peopleDown                            time.Time // plateau : instant du retour aux personnages stylisés
	changes                               []time.Time
	dirs                                  []int // sens de chaque changement (+1 allège, -1 remet du détail)
}

func newAgents(h agentHooks) *Agents {
	g := &Agents{hooks: h, uiPreview: 100}
	g.dero = Agent{Name: "Déroulement", Role: "Veille au bon déroulement du match : match cohérent, 4 caméras vivantes, synchronisées sur le même instant.", Status: "veille", Note: -1, incidents: map[string]*incident{}}
	g.res = Agent{Name: "Ressources", Role: "Veille à ce que l'image reste fluide : simplifie les personnages du plateau ou allège le stade du football avant que l'image ne saccade.", Status: "veille", Note: -1, incidents: map[string]*incident{}}
	g.dero.out, g.res.out = &g.msgs, &g.msgs
	return g
}

// ---------- agent Déroulement ----------

func (g *Agents) stepDeroulement(o obs) {
	a := &g.dero
	a.lastRun = o.Now
	if !o.Foot {
		a.Status, a.Summary = "veille", "En veille : il surveille le match dès que le scénario Football est choisi."
		for k := range a.incidents {
			delete(a.incidents, k)
		}
		return
	}
	a.Checks++
	open := func(key, what string) *incident {
		in := a.incidents[key]
		if in == nil {
			in = &incident{since: o.Now, what: what}
			a.incidents[key] = in
		}
		in.what = what
		return in
	}
	resolve := func(key, text string) {
		if in := a.incidents[key]; in != nil {
			delete(a.incidents, key)
			if in.tries > 0 {
				a.Fixed++
				a.act(o.Now, text)
			}
		}
	}
	// 1) le match tiré au sort est-il cohérent ?
	if len(o.MatchBad) > 0 {
		in := open("match", "match incohérent : "+strings.Join(o.MatchBad, ", "))
		if !o.Playing && in.tries < 2 && o.Now.Sub(in.lastTry) > 10*time.Second {
			in.tries++
			in.lastTry = o.Now
			a.act(o.Now, "Match tiré au sort incohérent ("+strings.Join(o.MatchBad, ", ")+") : nouveau tirage.")
			g.later(func() { g.hooks.redraw() })
		}
	} else {
		resolve("match", "Le match tiré au sort est cohérent.")
	}
	// 2) les 4 pages caméra
	pagesWatched := o.Ready && o.ReadyFor > 25
	for id := 1; id <= 4; id++ {
		key := fmt.Sprintf("cam%d", id)
		if !pagesWatched {
			delete(a.incidents, key)
			continue
		}
		p := o.Pages[id]
		problem := ""
		switch {
		case id == 4 && o.SinceSelect < 20 && (p.Silent < 0 || p.Silent > 12):
			// la page CAM 4 vient d'être lancée avec le football : on lui laisse le temps de démarrer
		case p.Silent < 0 || p.Silent > 12:
			problem = fmt.Sprintf("la page de la CAM %d ne répond plus", id)
		case o.SinceSelect > 12 && p.Sc != o.WantSc:
			problem = fmt.Sprintf("la CAM %d n'affiche pas le match en cours (%s au lieu de %s)", id, orDash(p.Sc), o.WantSc)
		case !math.IsNaN(p.DT) && p.DT > 1.0:
			problem = fmt.Sprintf("la CAM %d est décalée de %.1f s", id, p.DT)
		}
		if problem == "" {
			resolve(key, fmt.Sprintf("CAM %d rétablie.", id))
			continue
		}
		in := open(key, problem)
		if in.escalated {
			continue
		}
		if in.tries >= 3 {
			in.escalated = true
			a.act(o.Now, fmt.Sprintf("Échec après 3 rechargements : %s. Vérifier CasparCG (Journal → Relancer CasparCG).", problem))
			continue
		}
		// un seul constat ne suffit pas (une page peut rendre compte juste avant une pause ou un saut)
		if o.Now.Sub(in.since) >= 3*time.Second && o.Now.Sub(in.lastTry) > 30*time.Second {
			in.tries++
			in.lastTry = o.Now
			a.act(o.Now, fmt.Sprintf("%s : rechargement de la page (essai %d/3).", capFirst(problem), in.tries))
			id := id
			g.later(func() { g.hooks.reload(id) })
		}
	}
	// bilan
	var open3, esc []string
	for _, in := range a.incidents {
		if in.escalated {
			esc = append(esc, in.what)
		} else {
			open3 = append(open3, in.what)
		}
	}
	switch {
	case len(esc) > 0:
		a.Status, a.Summary = "alerte", "À vérifier par l'enseignant : "+strings.Join(esc, " ; ")+"."
	case len(open3) > 0:
		a.Status, a.Summary = "attention", "En cours de correction : "+strings.Join(open3, " ; ")+"."
	case !o.Ready:
		a.Status, a.Summary = "ok", "Match cohérent. CasparCG n'est pas prêt (mode démonstration) : les pages des sorties SDI ne sont pas surveillées."
	case !pagesWatched:
		a.Status, a.Summary = "ok", "Match cohérent. CasparCG vient de démarrer : surveillance des 4 caméras dans quelques secondes."
	default:
		a.Status, a.Summary = "ok", "Match cohérent ; les 4 caméras sont vivantes, sur le même match et à la même seconde."
	}
}

// ---------- agent Ressources ----------

func (g *Agents) stepRessources(o obs) {
	a := &g.res
	a.lastRun = o.Now
	// hors football : aucune page CAM 4 ne doit tourner pour rien
	if !o.Foot {
		g.uiPreview = 100
		if o.Pages[4].alive() && o.Ready && o.SinceSelect > 20 { // Select() vient peut-être de l'arrêter
			in := a.incidents["cam4"]
			if in == nil {
				in = &incident{since: o.Now, what: "la page CAM 4 du football tourne encore pendant le plateau"}
				a.incidents["cam4"] = in
			}
			if o.Now.Sub(in.lastTry) > 20*time.Second {
				in.tries++
				in.lastTry = o.Now
				a.act(o.Now, "La page CAM 4 du football tourne encore pendant l'émission de plateau : arrêt (elle coûte pour rien).")
				g.later(func() { g.hooks.stopCam4() })
			}
			a.Status, a.Summary = "attention", "Arrêt de la page CAM 4 inutile en cours."
			return
		}
		if in := a.incidents["cam4"]; in != nil {
			delete(a.incidents, "cam4")
			a.Fixed++
			a.act(o.Now, "Page CAM 4 arrêtée : le plateau tourne comme avant.")
		}
		g.stepPeople(o)
		return
	}
	a.Checks++
	cost, budget := o.worstCost(), o.Budget
	if budget <= 0 {
		budget = 40
	}
	// cadence la plus basse des 4 pages : l'agent agit dès 93 % de la cadence prévue, avant le réglage de la
	// qualité (qui baisse la définition sous 90 %)
	minFPS := 0
	for id := 1; id <= 4; id++ {
		if p := o.Pages[id]; p.alive() && p.FPS > 0 && (minFPS == 0 || p.FPS < minFPS) {
			minFPS = p.FPS
		}
	}
	slow := minFPS > 0 && float64(minFPS) < 0.93*1000/budget
	high := (o.Score >= 0 && o.Score < 8) || slow || (cost > 0 && cost > 0.6*budget) || o.CPU > 92
	// démarrage : les 4 pages du stade se chargent en même temps ; on laisse passer ce pic
	if o.SinceSelect < 15 || (o.Ready && o.ReadyFor < 25) {
		high = false
	}
	low := o.Score >= 9 && cost > 0 && cost < 0.25*budget && (o.CPU < 0 || o.CPU < 65)
	why := []string{}
	if o.Score >= 0 && o.Score < 8 {
		why = append(why, fmt.Sprintf("fluidité %.0f/10", o.Score))
	}
	if slow {
		why = append(why, fmt.Sprintf("%d images/s au lieu de %.0f", minFPS, 1000/budget))
	}
	if cost > 0.6*budget {
		why = append(why, fmt.Sprintf("%.0f ms de calcul (JavaScript) par image sur %.0f disponibles", cost, budget))
	}
	if o.CPU > 92 {
		why = append(why, fmt.Sprintf("processeur à %.0f %%", o.CPU))
	}
	if high {
		if g.highSince.IsZero() {
			g.highSince = o.Now
		}
	} else {
		g.highSince = time.Time{}
	}
	if low {
		if g.lowSince.IsZero() {
			g.lowSince = o.Now
		}
	} else {
		g.lowSince = time.Time{}
	}
	if high && o.Detail < 3 {
		// tant qu'il reste du détail à retirer, le réglage automatique de la qualité (définition) attend
		g.later(func() { g.hooks.holdTier(6 * time.Second) })
	}
	g.uiPreview = 100
	if high || o.Detail >= 2 {
		g.uiPreview = 200 // aperçus de l'interface moins fréquents : on laisse la carte graphique aux sorties SDI
	}
	if o.Now.After(g.settle) {
		switch {
		case high && o.Now.Sub(g.highSince) >= 4*time.Second && o.Detail < 3:
			n := o.Detail + 1
			if !g.lastDown.IsZero() && o.Now.Sub(g.lastDown) < 3*time.Minute && !g.stableFound {
				g.stableFound = true // on vient de remonter et cela ne tient pas : on ne remontera plus
				a.act(o.Now, fmt.Sprintf("Le niveau %d ne tenait pas : retour au niveau %d, gardé pour la séance.", o.Detail, n))
			} else {
				a.act(o.Now, fmt.Sprintf("Charge élevée (%s) : stade allégé, niveau de détail %d.", strings.Join(why, ", "), n))
			}
			g.later(func() { g.hooks.setDetail(n) })
			g.later(func() { g.hooks.holdTier(14 * time.Second) }) // le réglage de la qualité attend l'effet de l'allègement
			g.settle, g.highSince = o.Now.Add(8*time.Second), time.Time{}
			g.changes, g.dirs = append(g.changes, o.Now), append(g.dirs, 1)
		case low && o.Now.Sub(g.lowSince) >= 90*time.Second && o.Detail > 0 && !o.Playing && !g.stableFound:
			n := o.Detail - 1
			a.act(o.Now, fmt.Sprintf("Large marge (%.0f ms par image sur %.0f) : détail du stade rétabli, niveau %d.", cost, budget, n))
			g.later(func() { g.hooks.setDetail(n) })
			// la définition n'essaie pas de remonter en même temps : on saurait mal quel levier a échoué
			g.later(func() { g.hooks.holdTier(40 * time.Second) })
			g.settle, g.lowSince, g.lastDown = o.Now.Add(15*time.Second), time.Time{}, o.Now
			g.changes, g.dirs = append(g.changes, o.Now), append(g.dirs, -1)
		}
	}
	heap := 0
	for id := 1; id <= 4; id++ {
		if o.Pages[id].alive() && o.Pages[id].Heap > heap {
			heap = o.Pages[id].Heap
		}
	}
	det := []string{"complet", "allégé", "très allégé", "minimal"}[clampInt(o.Detail, 0, 3)]
	parts := []string{"Stade : détail " + det}
	if o.Score >= 0 {
		parts = append(parts, fmt.Sprintf("fluidité %.0f/10", o.Score))
	}
	if o.CPU >= 0 {
		parts = append(parts, fmt.Sprintf("processeur %.0f %%", o.CPU))
	}
	a.Summary = strings.Join(parts, " · ") + "."
	switch {
	case heap > 700:
		a.Status = "attention"
		a.Summary += fmt.Sprintf(" Mémoire d'une page caméra élevée (%d Mo) : relancer CasparCG entre deux exercices.", heap)
	case high && o.Detail >= 3:
		a.Status = "alerte"
		a.Summary += " Même au détail minimal, le PC peine : le réglage automatique de la qualité prend le relais (définition)."
	case high:
		a.Status = "attention"
	case o.Score < 0:
		a.Status = "ok"
		a.Summary = "Stade : détail " + det + ". Pas encore de mesure (les mesures viennent des pages jouées par CasparCG)."
	default:
		a.Status = "ok"
	}
}

// stepPeople : l'agent Ressources pendant l'émission de plateau. Les personnages réalistes (avatars Rocketbox)
// ne doivent rien coûter à la fluidité : en réglage automatique, si l'image saccade ou si CasparCG calcule sans
// carte graphique, il revient aux personnages stylisés AVANT que le réglage de la qualité ne baisse la définition.
// Il ne les remet pas de lui-même (pas d'allers-retours) : « Réglages → Enregistrer » leur redonne leur chance.
func (g *Agents) stepPeople(o obs) {
	a := &g.res
	who := "simplifiés"
	if o.People == "real" {
		who = "réalistes"
	}
	alive := false
	minFPS := 0
	for id := 1; id <= 3; id++ {
		// (une page qui affiche encore le football, juste après un retour au plateau, ne compte pas)
		if p := o.Pages[id]; p.alive() && p.Eng != "foot" {
			alive = true
			if p.FPS > 0 && (minFPS == 0 || p.FPS < minFPS) {
				minFPS = p.FPS
			}
		}
	}
	if !o.Ready || !alive {
		g.peopleHigh = time.Time{}
		a.Status, a.Summary = "veille", "Plateau : personnages "+who+". En veille : les mesures viennent des pages jouées par CasparCG."
		return
	}
	a.Checks++
	cost, budget := o.worstCost(), o.Budget
	if budget <= 0 {
		budget = 40
	}
	slow := minFPS > 0 && float64(minFPS) < 0.93*1000/budget
	// Seule l'image compte ici : un processeur chargé par autre chose n'est pas une raison de retirer les
	// personnages réalistes (ils ne lui demandent presque rien).
	high := (o.Score >= 0 && o.Score < 8) || slow || (cost > 0 && cost > 0.6*budget)
	// démarrage, ou retour du football : les pages se chargent, on laisse passer ce pic
	starting := o.ReadyFor < 25 || o.SinceSelect < 25
	if starting {
		high = false
	}
	why := []string{}
	if o.Score >= 0 && o.Score < 8 {
		why = append(why, fmt.Sprintf("fluidité %.0f/10", o.Score))
	}
	if slow {
		why = append(why, fmt.Sprintf("%d images/s au lieu de %.0f", minFPS, 1000/budget))
	}
	if cost > 0.6*budget {
		why = append(why, fmt.Sprintf("%.0f ms de calcul par image sur %.0f disponibles", cost, budget))
	}
	lever := o.People == "real" && o.PeopleAuto // il reste un allègement possible avant de toucher à la définition
	simplify := func(text string) {
		a.act(o.Now, text)
		g.later(func() { g.hooks.setPeople(true) })
		g.later(func() { g.hooks.holdTier(14 * time.Second) })
		g.settle, g.peopleHigh, g.peopleDown = o.Now.Add(8*time.Second), time.Time{}, o.Now
		lever = false
	}
	// Tant que les personnages réalistes peuvent encore être retirés, le réglage de la qualité ne doit pas baisser
	// la définition avant l'agent : pendant le démarrage aussi, il attend (sinon il agirait le premier).
	if lever && starting {
		g.later(func() { g.hooks.holdTier(6 * time.Second) })
	}
	if lever && o.Now.After(g.settle) {
		switch {
		case o.Soft && o.ReadyFor >= 8:
			simplify("CasparCG calcule l'image sans carte graphique : personnages simplifiés (les personnages réalistes y coûtent presque le double).")
		case o.Tier > defaultTier && o.ReadyFor >= 8:
			// définition déjà réduite (PC trop juste, niveau trouvé lors d'une séance précédente ou choisi à la main)
			simplify("La définition de l'image est déjà réduite sur ce PC : personnages simplifiés.")
		case high:
			if g.peopleHigh.IsZero() {
				g.peopleHigh = o.Now
			}
			g.later(func() { g.hooks.holdTier(6 * time.Second) }) // la définition attend : on simplifie d'abord les personnages
			if o.Now.Sub(g.peopleHigh) >= 4*time.Second {
				simplify(fmt.Sprintf("Image saccadée (%s) : personnages simplifiés, plus légers à dessiner.", strings.Join(why, ", ")))
			}
		default:
			g.peopleHigh = time.Time{}
		}
	} else if !lever {
		g.peopleHigh = time.Time{}
	}
	parts := []string{"Plateau : personnages " + who}
	if o.Score >= 0 {
		parts = append(parts, fmt.Sprintf("fluidité %.0f/10", o.Score))
	}
	if cost > 0 {
		parts = append(parts, fmt.Sprintf("%.1f ms de calcul par image sur %.0f", cost, budget))
	}
	if o.CPU >= 0 {
		parts = append(parts, fmt.Sprintf("processeur %.0f %%", o.CPU))
	}
	a.Summary = strings.Join(parts, " · ") + "."
	switch {
	case high && lever:
		a.Status = "attention"
	case high && o.People == "real":
		a.Status = "attention"
		a.Summary += " Le PC peine avec les personnages réalistes, imposés dans les Réglages : choisir « Automatique » pour que l'agent puisse les simplifier."
	case high:
		a.Status = "attention"
		a.Summary += " Le PC peine même avec les personnages simplifiés : le réglage automatique de la qualité prend le relais (définition)."
	default:
		a.Status = "ok"
	}
	if o.People == "simple" && o.PeopleAuto {
		a.Summary += " Personnages simplifiés par l'agent pour cette séance : les réalistes seront réessayés au prochain lancement (ou par « Réglages » → « Enregistrer »)."
	}
}

func clampInt(v, a, b int) int {
	if v < a {
		return a
	}
	if v > b {
		return b
	}
	return v
}

func orDash(s string) string {
	if s == "" {
		return "rien"
	}
	return s
}

func capFirst(s string) string {
	if s == "" {
		return s
	}
	r := []rune(s)
	return strings.ToUpper(string(r[0])) + string(r[1:])
}

// ---------- superviseur ----------

// supervise : toutes les 10 s, constate par lui-même et note chaque agent sur la fenêtre écoulée.
func (g *Agents) supervise(o obs) {
	if o.Now.Sub(g.sup.last) < 10*time.Second {
		return
	}
	g.sup.last = o.Now
	grade := func(a *Agent, s float64, why []string, graded bool) {
		if !graded {
			return
		}
		a.windows = append(a.windows, math.Max(0, math.Min(10, s)))
		if len(a.windows) > 30 {
			a.windows = a.windows[len(a.windows)-30:]
		}
		a.reasons = append(a.reasons, why...)
		if len(a.reasons) > 30 {
			a.reasons = a.reasons[len(a.reasons)-30:]
		}
		sum := 0.0
		for _, w := range a.windows {
			sum += w
		}
		prev := a.Note
		a.Note = math.Round(sum / float64(len(a.windows)))
		a.Why = ""
		if len(why) > 0 {
			a.Why = strings.Join(why, " ; ")
		} else if a.Note >= 10 {
			a.Why = "Rien à redire sur les 5 dernières minutes."
		} else if len(a.reasons) > 0 {
			a.Why = "Effet d'un manquement récent : " + a.reasons[len(a.reasons)-1]
		}
		if prev >= 0 && math.Abs(prev-a.Note) >= 2 {
			g.msgs = append(g.msgs, fmt.Sprintf("[Superviseur] Note de l'agent %s : %.0f/10. %s", a.Name, a.Note, a.Why))
		}
	}

	// --- Déroulement : le superviseur refait les constats sur les pages ---
	d := &g.dero
	s, why, graded := 10.0, []string{}, false
	if o.Foot {
		graded = true
		if o.Now.Sub(d.lastRun) > 6*time.Second {
			s, why = 2, append(why, "l'agent ne tourne plus")
		} else {
			if len(o.MatchBad) > 0 && d.incidents["match"] == nil {
				s -= 4
				why = append(why, "match incohérent non signalé")
			}
			if o.Ready && o.ReadyFor > 25 {
				for id := 1; id <= 4; id++ {
					p := o.Pages[id]
					bad := ((p.Silent < 0 || p.Silent > 14) && (id != 4 || o.SinceSelect > 22)) || (o.SinceSelect > 14 && p.Sc != o.WantSc) || (!math.IsNaN(p.DT) && p.DT > 1.2)
					in := d.incidents[fmt.Sprintf("cam%d", id)]
					if bad && in == nil {
						s -= 3
						why = append(why, fmt.Sprintf("CAM %d en défaut sans réaction", id))
					}
					if in != nil && !in.escalated && o.Now.Sub(in.since) > 100*time.Second {
						s--
						why = append(why, fmt.Sprintf("CAM %d en défaut depuis plus de 100 s", id))
					}
				}
			}
			if n := d.recentActions(o.Now, 5*time.Minute); n > 8 {
				s -= 2
				why = append(why, fmt.Sprintf("%d interventions en 5 min (acharnement)", n))
			}
		}
	}
	grade(d, s, why, graded)

	// --- Ressources ---
	r := &g.res
	s, why, graded = 10.0, []string{}, true
	if o.Now.Sub(r.lastRun) > 6*time.Second {
		s, why = 2, append(why, "l'agent ne tourne plus")
	} else if !o.Foot {
		if o.Ready && o.Pages[4].alive() && o.SinceSelect > 25 && r.incidents["cam4"] == nil {
			s -= 4
			why = append(why, "page CAM 4 qui tourne pour rien pendant le plateau, non repérée")
		}
		// personnages réalistes en réglage automatique : une image saccadée doit faire revenir aux personnages stylisés
		reacting := o.Now.Before(g.settle) || (!g.peopleHigh.IsZero() && o.Now.Sub(g.peopleHigh) < 8*time.Second)
		if o.People == "real" && o.PeopleAuto && o.Score >= 0 && o.Score < 7 && o.ReadyFor > 40 && o.SinceSelect > 40 && !reacting {
			s -= 4
			why = append(why, fmt.Sprintf("fluidité à %.0f/10 avec les personnages réalistes, sans retour aux personnages simplifiés", o.Score))
		}
		// l'ordre compte : la définition ne doit pas baisser tant que les personnages réalistes sont encore là
		if o.People == "real" && o.PeopleAuto && o.Tier > defaultTier && o.ReadyFor > 12 && !reacting {
			s -= 4
			why = append(why, "définition réduite alors que les personnages réalistes n'ont pas été simplifiés d'abord")
		}
		graded = o.Ready && (o.Score >= 0 || (o.Pages[4].alive() && o.SinceSelect > 25)) // sans mesure : rien à noter
	} else {
		cost := o.worstCost()
		reacting := o.Now.Before(g.settle) || (!g.highSince.IsZero() && o.Now.Sub(g.highSince) < 8*time.Second)
		switch {
		case o.Score >= 0 && o.Score < 7 && o.Detail < 3 && !reacting:
			s -= 4
			why = append(why, fmt.Sprintf("fluidité à %.0f/10 sans allègement du stade", o.Score))
		case o.Score >= 0 && o.Score < 8:
			s--
			why = append(why, fmt.Sprintf("fluidité à %.0f/10", o.Score))
		}
		if o.Detail > 0 && cost > 0 && cost < 0.2*o.Budget && (o.CPU < 0 || o.CPU < 50) && !o.Playing && !g.stableFound && o.Now.Sub(g.lowSince) > 3*time.Minute && !g.lowSince.IsZero() {
			s--
			why = append(why, "stade allégé alors que le PC a beaucoup de marge")
		}
		// une descente 0→1→2→3 est normale ; ce qui est sanctionné, ce sont les allers-retours
		n, prev := 0, 0
		for i, t := range g.changes {
			if o.Now.Sub(t) < 5*time.Minute && prev != 0 && g.dirs[i] != prev {
				n++
			}
			prev = g.dirs[i]
		}
		if n > 1 {
			s -= 2
			why = append(why, fmt.Sprintf("%d allers-retours du niveau de détail en 5 min (le réglage oscille)", n))
		}
	}
	grade(r, s, why, graded)

	note := func(a *Agent) string {
		if a.Note < 0 {
			return a.Name + " : pas encore notée"
		}
		return fmt.Sprintf("%s %.0f/10", a.Name, a.Note)
	}
	g.sup.Summary = "Notes du superviseur (5 dernières minutes) : " + note(d) + " · " + note(r) + "."
}

func (g *Agents) later(f func()) { g.pending = append(g.pending, f) }

// Tick : un pas des agents (toutes les 2 secondes). Les actions (recharger une page, alléger le stade…)
// sont menées une fois le verrou relâché, car elles rediffusent l'état, qui contient celui des agents.
func (g *Agents) Tick(o obs) {
	g.mu.Lock()
	if o.WantSc != g.lastSc {
		g.lastSc, g.scSince = o.WantSc, o.Now
	}
	g.stepDeroulement(o)
	g.stepRessources(o)
	g.supervise(o)
	todo, msgs := g.pending, g.msgs
	g.pending, g.msgs = nil, nil
	g.mu.Unlock()
	for _, m := range msgs {
		if g.hooks.note != nil {
			g.hooks.note(m)
		}
	}
	for _, f := range todo {
		f()
	}
}

func (g *Agents) Snapshot() map[string]any {
	g.mu.Lock()
	defer g.mu.Unlock()
	cp := func(a Agent) Agent { a.Actions = append([]string{}, a.Actions...); return a }
	return map[string]any{"dero": cp(g.dero), "res": cp(g.res), "sup": g.sup.Summary, "ui_preview_ms": g.uiPreview}
}

// ---------- branchement sur le simulateur ----------

func (a *App) startAgents() {
	a.agents = newAgents(agentHooks{
		reload: func(id int) {
			if id == 4 {
				a.show.ReloadCam4()
				return
			}
			a.caspar.Do(fmt.Sprintf(`PLAY %d-10 [HTML] "http://127.0.0.1:%d/cam.html?id=%d&src=caspar"`, id, a.cfg.HTTPPort, id))
		},
		redraw:   func() { a.show.NewMatch(); a.broadcast() },
		note:     func(s string) { a.caspar.note("%s", s) },
		stopCam4: func() { a.show.StopStrayCam4() },
		setDetail: func(n int) {
			a.mu.Lock()
			a.cfg.FootDetail = clampInt(n, 0, 3)
			a.mu.Unlock()
			a.saveConfig()
			a.broadcast()
		},
		setPeople: func(simple bool) {
			a.mu.Lock()
			a.cfg.PeopleAutoSimple = simple
			a.mu.Unlock()
			a.saveConfig()
			a.broadcast()
		},
		holdTier: func(d time.Duration) {
			a.mu.Lock()
			if s := time.Now().Add(d); a.render.settle.Before(s) {
				a.render.settle = s
			}
			a.mu.Unlock()
		},
	})
	go func() {
		var prevIdle, prevTotal uint64
		var checkedRev string
		var bad []string
		n := 0
		for {
			select {
			case <-a.quit:
				return
			case <-time.After(2 * time.Second):
			}
			o := a.observe(&prevIdle, &prevTotal)
			if m := a.show.FootMatch(); m != nil && o.WantSc != checkedRev {
				checkedRev, bad = o.WantSc, m.Check() // une seule vérification complète par tirage
			}
			if o.Foot {
				o.MatchBad = bad
			}
			a.agents.Tick(o)
			if n++; n%5 == 0 && (o.Foot || o.Ready) { // (depuis la 1.8 : aussi pendant le plateau, quand CasparCG tourne)
				a.logAgents(o)
			}
		}
	}()
}

// observe rassemble les mesures dont les agents ont besoin.
func (a *App) observe(prevIdle, prevTotal *uint64) obs {
	now := time.Now()
	sh := a.show.Snapshot()
	foot := sh["kind"] == "foot"
	o := obs{Now: now, Foot: foot, Playing: sh["status"] == "playing", Score: -1, CPU: -1}
	if foot {
		o.WantSc = fmt.Sprintf("%s#%d", footID, sh["rev"])
	}
	cs := a.caspar.Snapshot()
	o.Ready = cs["state"] == "ready"
	g := a.agents
	g.mu.Lock()
	if o.Ready {
		if g.readySince.IsZero() {
			g.readySince = now
		}
		o.ReadyFor = now.Sub(g.readySince).Seconds()
	} else {
		g.readySince = time.Time{}
	}
	if o.WantSc != g.lastSc {
		o.SinceSelect = 0
	} else {
		o.SinceSelect = now.Sub(g.scSince).Seconds()
	}
	g.mu.Unlock()
	p := a.perf()
	o.Score = p.Score
	a.mu.Lock()
	o.Detail = a.cfg.FootDetail
	o.People, o.PeopleAuto = a.peopleLocked(), validPeople(a.cfg.People) == "auto"
	o.Soft = softGPU(a.render.gpu)
	o.Tier = a.tierLocked()
	o.Budget = 1000 / float64(a.expectedFPS()) * float64(tierDiv(a.tierLocked()))
	for id := 1; id <= 4; id++ {
		r, ok := a.render.reps[id]
		pg := pageObs{Silent: -1, DT: math.NaN()}
		if ok {
			pg.Silent, pg.FPS, pg.Late = now.Sub(r.at).Seconds(), r.fps, r.long
		}
		if m, ok := a.render.meta[id]; ok && now.Sub(m.metaAt) < 10*time.Second {
			pg.Sc, pg.Eng, pg.Cost, pg.Heap = m.sc, m.eng, m.cost, m.heap
			// la page indique l'instant de sa dernière image : on tolère une image de retard
			pg.DT = math.Abs(m.t - m.want)
			if pg.DT < 0.15 {
				pg.DT = 0
			}
		}
		o.Pages[id] = pg
	}
	a.mu.Unlock()
	if idle, total, ok := cpuTimes(); ok {
		if *prevTotal > 0 && total > *prevTotal {
			o.CPU = 100 * (1 - float64(idle-*prevIdle)/float64(total-*prevTotal))
		}
		*prevIdle, *prevTotal = idle, total
	}
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	o.MemMB = float64(ms.Sys) / 1048576
	return o
}

// logAgents : une ligne toutes les 10 secondes pendant le football, dans logs/agents.csv.
func (a *App) logAgents(o obs) {
	path := a.path("logs", "agents.csv")
	_, err := os.Stat(path)
	os.MkdirAll(a.path("logs"), 0o755)
	f, e2 := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if e2 != nil {
		return
	}
	defer f.Close()
	if err != nil {
		fmt.Fprintln(f, "heure;match;note_deroulement;etat_deroulement;note_ressources;etat_ressources;detail_stade;fluidite;cout_image_ms;processeur_pct;emission;resume_deroulement;resume_ressources")
	}
	g := a.agents
	g.mu.Lock()
	d, r := g.dero, g.res
	g.mu.Unlock()
	clean := func(s string) string { return strings.ReplaceAll(s, ";", ",") }
	cpu := ""
	if o.CPU >= 0 {
		cpu = fmt.Sprintf("%.0f", o.CPU)
	}
	fmt.Fprintf(f, "%s;%s;%.0f;%s;%.0f;%s;%d;%.0f;%.1f;%s;%v;%s;%s\n", o.Now.Format("2006-01-02 15:04:05"), o.WantSc, d.Note, d.Status, r.Note, r.Status,
		o.Detail, o.Score, o.worstCost(), cpu, o.Playing, clean(d.Summary), clean(r.Summary))
}
