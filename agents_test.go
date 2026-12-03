package main

import (
	"math"
	"strings"
	"testing"
	"time"
)

type fakeHooks struct {
	reloads map[int]int
	detail  int
	redraws int
	stops   int
	holds   int
	journal []string
	simple  []bool // appels à setPeople
}

func newTestAgents() (*Agents, *fakeHooks) {
	f := &fakeHooks{reloads: map[int]int{}}
	g := newAgents(agentHooks{
		reload: func(id int) { f.reloads[id]++ }, redraw: func() { f.redraws++ }, stopCam4: func() { f.stops++ },
		setDetail: func(n int) { f.detail = n }, setPeople: func(v bool) { f.simple = append(f.simple, v) }, holdTier: func(time.Duration) { f.holds++ }, note: func(s string) { f.journal = append(f.journal, s) },
	})
	return g, f
}

// match de football en cours, CasparCG prêt depuis longtemps, 4 pages saines
func healthy(now time.Time) obs {
	o := obs{Now: now, Foot: true, WantSc: "FOOT#1", SinceSelect: 100, Ready: true, ReadyFor: 100, Score: 9, Budget: 40, CPU: 40}
	for id := 1; id <= 4; id++ {
		o.Pages[id] = pageObs{Silent: 1, Sc: "FOOT#1", Eng: "foot", DT: 0, Cost: 8, Heap: 120, FPS: 25}
	}
	return o
}

func TestDeroulementReloadsSilentPage(t *testing.T) {
	g, f := newTestAgents()
	now := time.Now()
	for i := 0; i < 200; i++ { // 400 s
		o := healthy(now)
		o.Pages[2].Silent = 20 + float64(i)*2 // la CAM 2 ne répond plus du tout
		g.Tick(o)
		now = now.Add(2 * time.Second)
	}
	if f.reloads[2] != 3 {
		t.Fatalf("attendu 3 rechargements de la CAM 2 puis une alerte, obtenu %d", f.reloads[2])
	}
	if g.dero.Status != "alerte" {
		t.Fatalf("après 3 échecs, l'agent doit demander une intervention : %s", g.dero.Status)
	}
	if f.reloads[1]+f.reloads[3]+f.reloads[4] != 0 {
		t.Fatal("les caméras saines ne doivent pas être rechargées")
	}
	// l'agent a bien fait son travail : le superviseur ne doit pas le sanctionner lourdement
	if g.dero.Note < 8 {
		t.Fatalf("note du déroulement trop basse pour un agent qui a réagi : %.0f (%s)", g.dero.Note, g.dero.Why)
	}
}

func TestDeroulementResolvesAfterReload(t *testing.T) {
	g, f := newTestAgents()
	now := time.Now()
	for i := 0; i < 30; i++ {
		o := healthy(now)
		if i < 10 {
			o.Pages[3].Sc = "ETOILES#0" // la CAM 3 est restée sur le plateau
		}
		g.Tick(o)
		now = now.Add(2 * time.Second)
	}
	if f.reloads[3] != 1 || g.dero.Fixed != 1 || g.dero.Status != "ok" {
		t.Fatalf("rechargements %d, corrigés %d, état %s", f.reloads[3], g.dero.Fixed, g.dero.Status)
	}
}

func TestDeroulementRedrawsIncoherentMatch(t *testing.T) {
	g, f := newTestAgents()
	o := healthy(time.Now())
	o.MatchBad = []string{"score 1-0, mais 0-0 buts dans la chronologie"}
	g.Tick(o)
	if f.redraws != 1 {
		t.Fatal("un match incohérent doit être retiré au sort (hors émission)")
	}
	o.Playing, o.Now = true, o.Now.Add(30*time.Second)
	g.Tick(o)
	if f.redraws != 1 {
		t.Fatal("pas de nouveau tirage pendant l'exercice")
	}
}

func TestRessourcesLightensThenStays(t *testing.T) {
	g, f := newTestAgents()
	now := time.Now()
	tick := func(cost, score float64, playing bool) {
		o := healthy(now)
		o.Detail, o.Playing, o.Score = f.detail, playing, score
		for id := 1; id <= 4; id++ {
			o.Pages[id].Cost = cost
		}
		g.Tick(o)
		now = now.Add(2 * time.Second)
	}
	for i := 0; i < 3; i++ {
		tick(30, 9, true) // 30 ms sur 40 : trop près de la limite
	}
	if f.detail != 1 || f.holds < 1 {
		t.Fatalf("au bout de 6 s de charge élevée : détail 1 attendu (obtenu %d), réglage de la qualité mis en attente (%d)", f.detail, f.holds)
	}
	for i := 0; i < 3; i++ {
		tick(30, 9, true) // pendant la période d'observation, rien ne bouge
	}
	if f.detail != 1 {
		t.Fatalf("pas de nouveau changement pendant la stabilisation (détail %d)", f.detail)
	}
	for i := 0; i < 60; i++ {
		tick(6, 9, true) // large marge, mais l'exercice est en cours : on ne touche à rien
	}
	if f.detail != 1 {
		t.Fatal("le détail ne doit pas remonter pendant l'exercice")
	}
	for i := 0; i < 60; i++ {
		tick(6, 9, false)
	}
	if f.detail != 0 {
		t.Fatalf("hors exercice et avec une large marge, le détail doit remonter (obtenu %d)", f.detail)
	}
	// la remontée ne tient pas (le niveau 0 coûte trop, le niveau 1 tient) : on redescend et on n'essaie plus
	for i := 0; i < 15; i++ {
		c := 15.0
		if f.detail == 0 {
			c = 30
		}
		tick(c, 9, false)
	}
	if f.detail != 1 || !g.stableFound {
		t.Fatalf("retour au niveau 1 attendu et gardé (détail %d, stable %v) %v", f.detail, g.stableFound, f.journal)
	}
	for i := 0; i < 80; i++ {
		tick(6, 9, false)
	}
	if f.detail != 1 {
		t.Fatal("niveau stable trouvé : plus de remontée pendant la séance")
	}
}

func TestRessourcesStopsStrayCam4OnPlateau(t *testing.T) {
	g, f := newTestAgents()
	now := time.Now()
	o := healthy(now)
	o.Foot, o.WantSc = false, ""
	g.Tick(o)
	if f.stops != 1 {
		t.Fatal("une page CAM 4 qui tourne pendant le plateau doit être arrêtée")
	}
	o.Pages[4].Silent, o.Now = 30, now.Add(4*time.Second)
	g.Tick(o)
	if g.res.Fixed != 1 || g.res.Status != "veille" { // (les pages affichent encore le football : rien à mesurer)
		t.Fatalf("après l'arrêt : corrigé %d, état %s", g.res.Fixed, g.res.Status)
	}
}

// Le superviseur constate par lui-même : un agent qui ne réagit pas est sanctionné.
func TestSupervisorCatchesLazyAgents(t *testing.T) {
	g, _ := newTestAgents()
	now := time.Now()
	for i := 0; i < 20; i++ {
		o := healthy(now)
		o.Pages[1].DT = 3        // CAM 1 décalée de 3 s…
		o.Score, o.Detail = 5, 0 // … et image saccadée
		g.mu.Lock()
		g.dero.lastRun, g.res.lastRun = now, now // les agents « tournent » mais ne font rien
		g.supervise(o)
		g.mu.Unlock()
		now = now.Add(10 * time.Second)
	}
	if g.dero.Note > 7 || g.res.Note > 6 {
		t.Fatalf("agents inactifs trop bien notés : déroulement %.0f, ressources %.0f", g.dero.Note, g.res.Note)
	}
	if g.dero.Why == "" || g.res.Why == "" {
		t.Fatal("le superviseur doit dire pourquoi il retire des points")
	}
}

func TestSupervisorGivesTenWhenAllIsWell(t *testing.T) {
	g, _ := newTestAgents()
	now := time.Now()
	for i := 0; i < 40; i++ {
		g.Tick(healthy(now))
		now = now.Add(2 * time.Second)
	}
	if g.dero.Note != 10 || g.res.Note != 10 {
		t.Fatalf("notes attendues 10/10, obtenues %.0f et %.0f", g.dero.Note, g.res.Note)
	}
	if math.IsNaN(g.dero.Note) {
		t.Fatal("note invalide")
	}
}

func TestSupervisorDetectsStoppedAgent(t *testing.T) {
	g, _ := newTestAgents()
	now := time.Now()
	g.Tick(healthy(now))
	g.mu.Lock()
	g.supervise(healthy(now.Add(30 * time.Second))) // plus aucun pas d'agent depuis 30 s
	g.mu.Unlock()
	if g.dero.Note > 6 {
		t.Fatalf("un agent arrêté doit être sanctionné (note %.0f)", g.dero.Note)
	}
}

// Un compte rendu isolé (juste avant une pause ou un saut) ne doit pas faire recharger une page à l'antenne.
func TestDeroulementIgnoresSingleGlitch(t *testing.T) {
	g, f := newTestAgents()
	now := time.Now()
	for i := 0; i < 10; i++ {
		o := healthy(now)
		if i == 3 {
			o.Pages[1].DT = 300
		}
		g.Tick(o)
		now = now.Add(2 * time.Second)
	}
	if f.reloads[1] != 0 {
		t.Fatalf("rechargement injustifié de la CAM 1 (%d)", f.reloads[1])
	}
}

// 22 images/s sur 25, régulières : l'agent allège avant que la définition ne baisse ; mais pas au démarrage.
func TestRessourcesReactsToSlightlyLowFPS(t *testing.T) {
	g, f := newTestAgents()
	now := time.Now()
	for i := 0; i < 6; i++ {
		o := healthy(now)
		o.SinceSelect = float64(i * 2) // le football vient d'être choisi : pic de chargement toléré
		o.CPU = 97
		g.Tick(o)
		now = now.Add(2 * time.Second)
	}
	if f.detail != 0 {
		t.Fatal("pas d'allègement pendant le chargement du stade")
	}
	for i := 0; i < 4; i++ {
		o := healthy(now)
		o.Score = 8
		for id := 1; id <= 4; id++ {
			o.Pages[id].FPS = 22
		}
		g.Tick(o)
		now = now.Add(2 * time.Second)
	}
	if f.detail != 1 {
		t.Fatalf("22 images/s sur 25 : le stade doit être allégé (détail %d)", f.detail)
	}
}

// La descente normale 0→1→2→3 n'est pas une oscillation.
func TestSupervisorAcceptsMonotonicDescent(t *testing.T) {
	g, _ := newTestAgents()
	now := time.Now()
	g.changes = []time.Time{now, now.Add(10 * time.Second), now.Add(20 * time.Second), now.Add(30 * time.Second)}
	g.dirs = []int{1, 1, 1, 1}
	g.mu.Lock()
	g.dero.lastRun, g.res.lastRun = now.Add(40*time.Second), now.Add(40*time.Second)
	g.supervise(healthy(now.Add(40 * time.Second)))
	g.mu.Unlock()
	if g.res.Note != 10 {
		t.Fatalf("descente régulière sanctionnée : %.0f (%s)", g.res.Note, g.res.Why)
	}
}

// plateau en cours, 3 pages saines, personnages réalistes en réglage automatique
func plateau(now time.Time) obs {
	o := obs{Now: now, SinceSelect: 500, Ready: true, ReadyFor: 100, Score: 10, Budget: 40, CPU: 30, People: "real", PeopleAuto: true}
	for id := 1; id <= 3; id++ {
		o.Pages[id] = pageObs{Silent: 1, Sc: "ETOILES#0", Eng: "plateau", DT: 0, Cost: 0.4, Heap: 60, FPS: 25}
	}
	o.Pages[4] = pageObs{Silent: -1, DT: math.NaN()}
	return o
}

func TestPeopleStayRealisticWhenFluid(t *testing.T) {
	g, f := newTestAgents()
	now := time.Now()
	for i := 0; i < 60; i++ { // 2 minutes sans histoire
		o := plateau(now.Add(time.Duration(i) * 2 * time.Second))
		g.Tick(o)
	}
	if len(f.simple) != 0 || g.res.Status != "ok" {
		t.Fatalf("PC à l'aise : les personnages réalistes doivent rester (appels %v, état %s)", f.simple, g.res.Status)
	}
	if g.res.Note != 10 {
		t.Fatalf("note du superviseur : %.0f (%s)", g.res.Note, g.res.Why)
	}
}

func TestPeopleSimplifiedWhenSlow(t *testing.T) {
	g, f := newTestAgents()
	now := time.Now()
	o := plateau(now)
	o.Score, o.Pages[2].FPS = 6, 19
	g.Tick(o) // début de la charge : on attend 4 s, et la définition patiente
	if len(f.simple) != 0 || f.holds == 0 {
		t.Fatalf("pas de décision sur une seule mesure (appels %v), et le réglage de la définition doit attendre (%d)", f.simple, f.holds)
	}
	o.Now = now.Add(2 * time.Second)
	g.Tick(o)
	o.Now = now.Add(4 * time.Second)
	g.Tick(o)
	if len(f.simple) != 1 || !f.simple[0] {
		t.Fatalf("après 4 s de charge élevée : retour aux personnages simplifiés attendu (appels %v)", f.simple)
	}
	// une fois simplifiés, l'agent n'insiste pas et ne revient pas en arrière de lui-même
	o.People = "simple"
	for i := 3; i < 40; i++ {
		o.Now = now.Add(time.Duration(i) * 2 * time.Second)
		if i > 8 {
			o.Score, o.Pages[2].FPS = 10, 25
		}
		g.Tick(o)
	}
	if len(f.simple) != 1 {
		t.Fatalf("un seul changement attendu, pas d'allers-retours : %v", f.simple)
	}
}

func TestPeopleNotTouchedWhenChosenByHand(t *testing.T) {
	g, f := newTestAgents()
	now := time.Now()
	for i := 0; i < 10; i++ {
		o := plateau(now.Add(time.Duration(i) * 2 * time.Second))
		o.PeopleAuto, o.Score, o.Pages[1].FPS = false, 5, 15 // « Réalistes » imposé dans les Réglages
		g.Tick(o)
	}
	if len(f.simple) != 0 {
		t.Fatalf("un choix fait à la main n'est jamais modifié par l'agent : %v", f.simple)
	}
}

func TestPeopleSimplifiedOnSoftwareRendering(t *testing.T) {
	g, f := newTestAgents()
	now := time.Now()
	o := plateau(now)
	o.Soft = true
	g.Tick(o)
	if len(f.simple) != 1 || !f.simple[0] {
		t.Fatalf("rendu logiciel : personnages simplifiés d'emblée (appels %v)", f.simple)
	}
}

func TestPeopleStartupPeakIgnored(t *testing.T) {
	g, f := newTestAgents()
	now := time.Now()
	for i := 0; i < 8; i++ { // CasparCG vient de démarrer : pages en cours de chargement
		o := plateau(now.Add(time.Duration(i) * 2 * time.Second))
		o.ReadyFor, o.Score, o.Pages[1].FPS = float64(4+2*i), 4, 10
		g.Tick(o)
	}
	if len(f.simple) != 0 {
		t.Fatalf("le pic du démarrage ne doit pas faire simplifier les personnages : %v", f.simple)
	}
}

func TestSupervisorCatchesIdleOnPlateau(t *testing.T) {
	g, _ := newTestAgents()
	now := time.Now()
	g.hooks.setPeople = func(bool) {}
	// agent rendu inopérant : on simule un constat sans réaction en trafiquant son état
	for i := 0; i < 12; i++ {
		o := plateau(now.Add(time.Duration(i) * 2 * time.Second))
		o.Score = 5
		g.mu.Lock()
		g.res.lastRun = o.Now
		g.supervise(o)
		g.mu.Unlock()
	}
	if g.res.Note > 7 {
		t.Fatalf("image saccadée avec les personnages réalistes et agent inactif : note %.0f", g.res.Note)
	}
}

func TestMigrationToV8(t *testing.T) {
	c := defaultConfig()
	c.Version, c.People, c.PeopleAutoSimple, c.Quality, c.Scripte = 7, "", true, "low", false
	if !migrateConfig(&c) || c.People != "auto" || c.PeopleAutoSimple || c.Quality != "low" || c.Scripte {
		t.Fatalf("migration vers la v8 : %+v", c)
	}
	a := &App{cfg: c}
	if a.peopleLocked() != "real" {
		t.Fatal("réglage automatique : personnages réalistes au départ")
	}
	a.cfg.PeopleAutoSimple = true
	if a.peopleLocked() != "simple" {
		t.Fatal("réglage automatique après repli : personnages simplifiés")
	}
	a.cfg.People = "real"
	if a.peopleLocked() != "real" {
		t.Fatal("choix manuel « réalistes » : il l'emporte sur le repli automatique")
	}
	if !softGPU("ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device)") || softGPU("ANGLE (NVIDIA GeForce GTX 1660)") {
		t.Fatal("détection du rendu logiciel")
	}
}

// Au démarrage, tant que les personnages réalistes peuvent encore être retirés, le réglage de la définition attend :
// c'est l'agent qui agit le premier, jamais l'inverse.
func TestPeopleHoldDefinitionDuringStartup(t *testing.T) {
	g, f := newTestAgents()
	now := time.Now()
	for i := 0; i < 16; i++ { // de 2 s à 32 s après « prêt », PC qui peine dès le lancement
		o := plateau(now.Add(time.Duration(i) * 2 * time.Second))
		o.ReadyFor, o.Score, o.Pages[1].FPS = float64(2+2*i), 4, 12
		before := f.holds
		g.Tick(o)
		if len(f.simple) == 0 && f.holds == before {
			t.Fatalf("à %.0f s : le réglage de la définition doit attendre tant que les personnages sont réalistes", o.ReadyFor)
		}
	}
	if len(f.simple) != 1 {
		t.Fatalf("PC qui peine dès le lancement : personnages simplifiés une fois le démarrage passé (appels %v)", f.simple)
	}
}

func TestPeopleKeptWhenOnlyTheProcessorIsBusy(t *testing.T) {
	g, f := newTestAgents()
	now := time.Now()
	for i := 0; i < 20; i++ {
		o := plateau(now.Add(time.Duration(i) * 2 * time.Second))
		o.CPU = 97 // un autre logiciel occupe le processeur, mais l'image est fluide
		g.Tick(o)
	}
	if len(f.simple) != 0 {
		t.Fatalf("image fluide : un processeur chargé par autre chose ne fait pas retirer les personnages réalistes (%v)", f.simple)
	}
}

func TestPeopleKeptJustAfterFootball(t *testing.T) {
	g, f := newTestAgents()
	now := time.Now()
	for i := 0; i < 10; i++ { // 20 s après le retour au plateau : pages en rechargement, cadence basse
		o := plateau(now.Add(time.Duration(i) * 2 * time.Second))
		o.SinceSelect, o.Score, o.Pages[1].FPS, o.Pages[2].FPS = float64(2*i), 5, 16, 22
		g.Tick(o)
	}
	if len(f.simple) != 0 {
		t.Fatalf("retour du football : le pic de rechargement ne fait pas perdre les personnages réalistes (%v)", f.simple)
	}
	// une page qui affiche encore le stade ne compte pas dans les mesures du plateau
	o := plateau(now.Add(40 * time.Second))
	for id := 1; id <= 3; id++ {
		o.Pages[id].Eng, o.Pages[id].FPS = "foot", 10
	}
	g.Tick(o)
	if len(f.simple) != 0 || g.res.Status != "veille" {
		t.Fatalf("pages encore sur le football : rien à mesurer (appels %v, état %s)", f.simple, g.res.Status)
	}
}

func TestPeopleSimplifiedWhenDefinitionAlreadyReduced(t *testing.T) {
	g, f := newTestAgents()
	now := time.Now()
	o := plateau(now)
	o.Tier = 4 // 720p : niveau trouvé lors d'une séance précédente sur un PC trop juste
	g.Tick(o)
	if len(f.simple) != 1 || !f.simple[0] {
		t.Fatalf("définition déjà réduite : personnages simplifiés sans attendre que l'image saccade (%v)", f.simple)
	}
}

func TestSupervisorCatchesDefinitionLoweredFirst(t *testing.T) {
	g, _ := newTestAgents()
	now := time.Now()
	for i := 0; i < 6; i++ {
		o := plateau(now.Add(time.Duration(i) * 10 * time.Second))
		o.Tier = 4
		g.mu.Lock()
		g.res.lastRun = o.Now
		g.supervise(o) // l'agent, lui, n'a rien fait
		g.mu.Unlock()
	}
	if g.res.Note > 6 {
		t.Fatalf("définition réduite avec les personnages réalistes encore là : note %.0f", g.res.Note)
	}
}

func TestPeopleImposedRealisticMessage(t *testing.T) {
	g, _ := newTestAgents()
	now := time.Now()
	var o obs
	for i := 0; i < 5; i++ {
		o = plateau(now.Add(time.Duration(i) * 2 * time.Second))
		o.PeopleAuto, o.Score, o.Pages[1].FPS = false, 5, 15
		g.Tick(o)
	}
	if !strings.Contains(g.res.Summary, "imposés dans les Réglages") || strings.Contains(g.res.Summary, "même avec les personnages simplifiés") {
		t.Fatalf("message quand « Réalistes » est imposé : %s", g.res.Summary)
	}
}
