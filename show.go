package main

import (
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// ---------- scénario ----------

type Item struct {
	Type  string  `json:"type"` // line | media | image (image pleine de la caméra duplex, pour le sommaire)
	ID    string  `json:"id,omitempty"`
	Who   string  `json:"who,omitempty"`
	Look  string  `json:"look,omitempty"`
	Text  string  `json:"text,omitempty"`
	Env   string  `json:"env,omitempty"`
	Clip  string  `json:"clip,omitempty"`
	Title string  `json:"title,omitempty"`
	File  string  `json:"file,omitempty"` // image : nom du fichier (sans extension) dans le dossier du scénario
	Start float64 `json:"start"`
	Dur   float64 `json:"dur"`
}

type Section struct {
	Kind   string  `json:"kind"` // wait | media | plateau
	Title  string  `json:"title"`
	Source string  `json:"source"`
	Notes  string  `json:"notes"`
	Clip   string  `json:"clip,omitempty"`
	Start  float64 `json:"start"`
	Dur    float64 `json:"dur"`
}

type Scenario struct {
	ID       string          `json:"id"`
	Kind     string          `json:"kind,omitempty"` // "" : plateau ; "foot" : match de football
	Rev      int             `json:"rev,omitempty"`  // numéro du tirage (football)
	Foot     *Match          `json:"foot,omitempty"`
	Title    string          `json:"title"`
	Show     string          `json:"show"`
	People   json.RawMessage `json:"people"`
	Set      string          `json:"set,omitempty"`    // décor : "" (Plein Cadre) | "horschamp"
	Cams     json.RawMessage `json:"cams,omitempty"`   // noms et rôles des caméras propres à l'émission
	Duplex   json.RawMessage `json:"duplex,omitempty"` // correspondant en duplex (Hors Champ)
	Duration float64         `json:"duration"`
	Sections []Section       `json:"sections"`
	Items    []Item          `json:"items"`
}

type Clip struct {
	Name string  `json:"name"`
	File string  `json:"file"`
	Dur  float64 `json:"dur"`
}

type event struct {
	t     float64
	kind  string // line | media | cue | sound
	item  *Item
	clip  string
	layer int // sound : couche CasparCG
}

type MediaState struct {
	Clip   string  `json:"clip"`
	Status string  `json:"status"` // idle | cued | playing | paused
	Epoch0 int64   `json:"epoch0"` // instant (ms) où le clip était à 0 s (en lecture)
	Pos    float64 `json:"pos"`
	Dur    float64 `json:"dur"`
}

type Show struct {
	app *App
	mu  sync.Mutex

	scenarios map[string]*Scenario
	order     []string
	clips     []Clip
	cur       *Scenario
	events    []event
	next      int

	status string // idle | playing | paused
	t      float64
	epoch0 int64
	media  MediaState

	footRev  int // incrémenté à chaque nouveau tirage
	footSeed int64
	comm     []CommPhrase // phrases du commentaire (medias/COMMENTAIRE)
}

var videoExt = map[string]bool{".mp4": true, ".mov": true, ".mxf": true, ".mkv": true, ".webm": true, ".avi": true, ".mpg": true, ".ts": true}

func newShow(a *App) *Show {
	s := &Show{app: a, scenarios: map[string]*Scenario{}, status: "idle", media: MediaState{Status: "idle"}}
	s.footSeed = newSeed()
	s.comm = loadCommentary(a.medias)
	s.scan()
	if len(s.order) > 0 {
		s.cur = s.scenarios[s.order[0]]
		s.buildEvents()
	}
	return s
}

// scan relit les clips média et les scénarios présents dans le dossier « medias ».
func (s *Show) scan() {
	s.clips = nil
	fallback := map[string]float64{}
	loadJSON(filepath.Join(s.app.medias, "CLIPS", "clips.json"), &fallback)
	entries, _ := os.ReadDir(filepath.Join(s.app.medias, "CLIPS"))
	for _, e := range entries {
		ext := strings.ToLower(filepath.Ext(e.Name()))
		if e.IsDir() || !videoExt[ext] {
			continue
		}
		name := strings.TrimSuffix(e.Name(), filepath.Ext(e.Name()))
		d := mp4Duration(filepath.Join(s.app.medias, "CLIPS", e.Name()))
		if d <= 0 {
			d = fallback[strings.ToUpper(name)]
		}
		s.clips = append(s.clips, Clip{Name: name, File: "CLIPS/" + e.Name(), Dur: math.Round(d*100) / 100})
	}
	sort.Slice(s.clips, func(i, j int) bool { return s.clips[i].Name < s.clips[j].Name })

	oldFoot := s.scenarios[footID]
	s.scenarios = map[string]*Scenario{}
	s.order = nil
	dirs, _ := os.ReadDir(s.app.medias)
	for _, d := range dirs {
		if !d.IsDir() {
			continue
		}
		var sc Scenario
		if err := loadJSON(filepath.Join(s.app.medias, d.Name(), "scenario.json"), &sc); err != nil {
			continue
		}
		if sc.ID == "" {
			sc.ID = d.Name()
		}
		s.retime(&sc)
		s.checkFiles(&sc, filepath.Join(s.app.medias, d.Name()))
		s.scenarios[sc.ID] = &sc
		s.order = append(s.order, sc.ID)
	}
	sort.Strings(s.order)
	// le match de football ne dépend d'aucun fichier : il est tiré au sort ici
	// (relancer CasparCG ne change pas de match : on garde le tirage en cours)
	if oldFoot != nil && oldFoot.Foot != nil && int(oldFoot.Foot.Length/60) == s.app.footMinutes() {
		s.scenarios[footID] = oldFoot
	} else {
		s.scenarios[footID] = s.footScenario()
	}
	s.order = append(s.order, footID)
	log.Printf("Contenus : %d scénario(s), %d clip(s) média.", len(s.order), len(s.clips))
}

// checkFiles signale dans le Journal les images d'une émission qui manquent (sommaire, fond du duplex) : sans elles,
// la caméra du duplex montre la correspondante à la place de l'image, sans autre avertissement.
func (s *Show) checkFiles(sc *Scenario, dir string) {
	var miss []string
	seen := map[string]bool{}
	need := func(name string) {
		if name == "" || seen[name] {
			return
		}
		seen[name] = true
		if _, err := os.Stat(filepath.Join(dir, name)); err != nil {
			miss = append(miss, name)
		}
	}
	for _, it := range sc.Items {
		if it.Type == "image" {
			need(it.File + ".jpg")
		}
	}
	var dp struct {
		Background string `json:"background"`
	}
	if len(sc.Duplex) > 0 && json.Unmarshal(sc.Duplex, &dp) == nil {
		need(dp.Background)
	}
	if len(miss) > 0 && s.app.caspar != nil {
		s.app.caspar.note("ATTENTION : émission %s, image(s) absente(s) du dossier medias\\%s : %s. Recopier ce dossier depuis la clé USB.",
			sc.ID, filepath.Base(dir), strings.Join(miss, ", "))
	}
}

func (s *Show) clip(name string) *Clip {
	for i := range s.clips {
		if strings.EqualFold(s.clips[i].Name, name) {
			return &s.clips[i]
		}
	}
	return nil
}

// retime recale la chronologie sur la durée réelle des fichiers média
// (utile si l'enseignant remplace GENERIQUE / REPORTAGE / PUB par ses propres fichiers).
func (s *Show) retime(sc *Scenario) {
	type ch struct{ end, delta float64 }
	var changes []ch
	for i := range sc.Items {
		it := &sc.Items[i]
		if it.Type != "media" {
			continue
		}
		c := s.clip(it.Clip)
		if c == nil || c.Dur <= 0 || math.Abs(c.Dur-it.Dur) < 0.05 {
			continue
		}
		changes = append(changes, ch{it.Start + it.Dur, c.Dur - it.Dur})
		it.Dur = c.Dur
	}
	if len(changes) == 0 {
		return
	}
	shift := func(x float64) float64 {
		d := 0.0
		for _, c := range changes {
			if x >= c.end-0.001 {
				d += c.delta
			}
		}
		return math.Round((x+d)*1000) / 1000
	}
	total := 0.0
	for _, c := range changes {
		total += c.delta
	}
	// les débuts sont décalés d'après leur position d'origine
	for i := range sc.Items {
		sc.Items[i].Start = shift(sc.Items[i].Start)
	}
	for i := range sc.Sections {
		se := &sc.Sections[i]
		origEnd := se.Start + se.Dur
		se.Start = shift(se.Start)
		if se.Kind == "media" {
			if c := s.clip(se.Clip); c != nil && c.Dur > 0 {
				se.Dur = c.Dur
			}
		} else {
			se.Dur = math.Round((shift(origEnd)-se.Start)*1000) / 1000
		}
	}
	sc.Duration = math.Round((sc.Duration+total)*1000) / 1000
}

func (s *Show) buildEvents() {
	s.events = nil
	if s.cur == nil {
		return
	}
	if s.cur.Kind == "foot" {
		s.events = footSounds(s.cur.Foot, s.app.footCommentary())
		return
	}
	lead := float64(s.app.cfg.AudioLeadMs) / 1000
	var medias []*Item
	for i := range s.cur.Items {
		it := &s.cur.Items[i]
		switch it.Type {
		case "line":
			s.events = append(s.events, event{t: it.Start - lead, kind: "line", item: it})
		case "media":
			s.events = append(s.events, event{t: it.Start, kind: "media", item: it, clip: it.Clip})
			medias = append(medias, it)
		}
	}
	for i, m := range medias {
		if i+1 < len(medias) {
			s.events = append(s.events, event{t: m.Start + m.Dur + 2.0, kind: "cue", clip: medias[i+1].Clip})
		}
	}
	sort.SliceStable(s.events, func(i, j int) bool { return s.events[i].t < s.events[j].t })
}

// Rescan relit le dossier « medias » (nouveaux clips, scénarios) et recale la chronologie.
func (s *Show) Rescan() {
	s.mu.Lock()
	defer s.mu.Unlock()
	id := ""
	if s.cur != nil {
		id = s.cur.ID
	}
	s.scan()
	s.cur = s.scenarios[id]
	if s.cur == nil && len(s.order) > 0 {
		s.cur = s.scenarios[s.order[0]]
	}
	s.status, s.t = "idle", 0
	s.media = MediaState{Status: "idle"}
	s.buildEvents()
}

// Rebuild recalcule les déclenchements (après un changement de réglage).
func (s *Show) Rebuild() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.buildEvents()
	s.setNext()
}

// ---------- lecture pour l'interface ----------

func (s *Show) Snapshot() map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	id, dur := "", 0.0
	if s.cur != nil {
		id, dur = s.cur.ID, s.cur.Duration
	}
	kind, rev := "", 0
	if s.cur != nil {
		kind, rev = s.cur.Kind, s.cur.Rev
	}
	set := "pleincadre" // décor du plateau (lu sous le même verrou que le scénario, voir stateJSON)
	if s.cur != nil && s.cur.Kind != "foot" {
		set = setName(s.cur.Set)
	}
	return map[string]any{"scenario": id, "status": s.status, "t": s.t, "epoch0": s.epoch0, "duration": dur, "kind": kind, "rev": rev, "set": set}
}

func (s *Show) MediaSnapshot() MediaState { s.mu.Lock(); defer s.mu.Unlock(); return s.media }

func (s *Show) Scenarios() []map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []map[string]any{}
	for _, id := range s.order {
		sc := s.scenarios[id]
		out = append(out, map[string]any{"id": sc.ID, "title": sc.Title, "duration": sc.Duration, "kind": sc.Kind})
	}
	return out
}

func (s *Show) Clips() []Clip {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]Clip{}, s.clips...)
}

func (s *Show) Scenario(id string) *Scenario {
	s.mu.Lock()
	defer s.mu.Unlock()
	if id == "" && s.cur != nil {
		return s.cur
	}
	return s.scenarios[id]
}

// ---------- commandes ----------

func nowMs() int64 { return time.Now().UnixMilli() }

// CurrentSet : décor de l'émission choisie ("pleincadre" ou "horschamp"). Le football garde le plan du plateau
// Plein Cadre (il ne s'en sert pas).
func (s *Show) CurrentSet() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cur != nil && s.cur.Kind != "foot" {
		return setName(s.cur.Set)
	}
	return "pleincadre"
}

func setName(set string) string {
	if set == "horschamp" {
		return set
	}
	return "pleincadre"
}

func (s *Show) isFoot() bool { return s.cur != nil && s.cur.Kind == "foot" }

func (s *Show) voiceChannels() []int { return voiceChannels(s.app.cfg) }

// footChannels : canaux qui reçoivent les sons du stade, selon le même réglage que les voix. « media » (d'origine,
// un seul désembarqueur sur SDI 4) : la sortie 4, qui est la CAM 4 pendant le match ; « cams » : les 4 caméras.
func (s *Show) footChannels() []int {
	switch s.app.cfg.VoiceOutput {
	case "cams":
		return []int{1, 2, 3, 4}
	case "cam1":
		return []int{1}
	}
	return []int{4}
}

// stopVoices coupe les voix (ou l'ambiance et les sons du stade) sur tous les canaux
// (le réglage a pu changer pendant l'émission).
func (s *Show) stopVoices() {
	for _, c := range []int{1, 2, 3, 4} {
		s.app.caspar.Do(fmt.Sprintf("STOP %d-20", c))
		if s.isFoot() {
			s.app.caspar.Do(fmt.Sprintf("STOP %d-22", c))
			s.app.caspar.Do(fmt.Sprintf("STOP %d-23", c))
			s.app.caspar.Do(fmt.Sprintf("STOP %d-24", c))
		}
	}
}

// startAmbience lance la rumeur du stade en boucle (football).
func (s *Show) startAmbience() {
	if !s.isFoot() {
		return
	}
	for _, c := range s.footChannels() {
		s.app.caspar.Do(fmt.Sprintf(`PLAY %d-20 "FOOT/FOULE" LOOP`, c))
	}
}

func clipPath(c *Clip) string { return strings.TrimSuffix(c.File, filepath.Ext(c.File)) }

func (s *Show) playMedia(name string) {
	c := s.clip(name)
	if c == nil {
		log.Printf("Média « %s » introuvable dans medias/CLIPS.", name)
		s.media = MediaState{Clip: name, Status: "idle"}
		return
	}
	s.app.caspar.Do(fmt.Sprintf(`PLAY 4-10 "%s"`, clipPath(c)))
	s.media = MediaState{Clip: c.Name, Status: "playing", Epoch0: nowMs(), Dur: c.Dur}
}

func (s *Show) cueMedia(name string) {
	c := s.clip(name)
	if c == nil {
		return
	}
	s.app.caspar.Do(fmt.Sprintf(`LOAD 4-10 "%s"`, clipPath(c)))
	s.media = MediaState{Clip: c.Name, Status: "cued", Dur: c.Dur}
}

// cueUpcoming cale sur le canal média le premier clip prévu à partir de l'instant t.
func (s *Show) cueUpcoming(t float64) {
	if s.cur == nil {
		return
	}
	for i := range s.cur.Items {
		it := &s.cur.Items[i]
		if it.Type == "media" && it.Start >= t-0.001 {
			s.cueMedia(it.Clip)
			return
		}
	}
}

func (s *Show) itemAt(t float64, typ string) *Item {
	if s.cur == nil {
		return nil
	}
	for i := range s.cur.Items {
		it := &s.cur.Items[i]
		if it.Type == typ && t > it.Start+0.02 && t < it.Start+it.Dur {
			return it
		}
	}
	return nil
}

func (s *Show) setNext() {
	s.next = len(s.events)
	for i, e := range s.events {
		if e.t >= s.t-0.001 {
			s.next = i
			break
		}
	}
}

func (s *Show) Play() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cur == nil || s.status == "playing" {
		return
	}
	if s.t >= s.cur.Duration-0.1 {
		s.t = 0
	}
	if m := s.itemAt(s.t, "media"); m != nil && s.media.Status == "paused" {
		s.app.caspar.Do("RESUME 4-10")
		s.media.Status = "playing"
		s.media.Epoch0 = nowMs() - int64(s.media.Pos*1000)
		s.next = len(s.events)
		for i, e := range s.events {
			if e.t > s.t {
				s.next = i
				break
			}
		}
	} else {
		if s.media.Status != "cued" {
			s.cueUpcoming(s.t)
		}
		s.setNext()
	}
	s.epoch0 = nowMs() - int64(s.t*1000)
	s.status = "playing"
	s.startAmbience()
}

func (s *Show) Pause() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.status != "playing" {
		return
	}
	s.t = float64(nowMs()-s.epoch0) / 1000
	s.status = "paused"
	if s.isFoot() {
		s.stopVoices()
	} else if m := s.itemAt(s.t, "media"); m != nil && s.media.Status == "playing" {
		s.app.caspar.Do("PAUSE 4-10")
		s.media.Status = "paused"
		s.media.Pos = s.t - m.Start
	} else if l := s.itemAt(s.t, "line"); l != nil {
		s.stopVoices()
		s.t = math.Max(0, l.Start-0.3) // la réplique interrompue sera rejouée depuis son début
	}
}

func (s *Show) Stop() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.status = "idle"
	s.t = 0
	s.stopVoices()
	if s.isFoot() && s.app.footAutoDraw() {
		s.redrawLocked() // nouveau match : les élèves ne peuvent pas prévoir les actions
	}
	s.cueUpcoming(0)
}

func (s *Show) Seek(t float64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cur == nil {
		return
	}
	// petite marge avant le point demandé, pour ne pas manquer la réplique ou le média qui y commence
	s.t = math.Max(0, math.Min(t, s.cur.Duration)-0.2)
	s.stopVoices()
	s.cueUpcoming(s.t)
	s.setNext()
	if s.status == "playing" {
		s.epoch0 = nowMs() - int64(s.t*1000)
		s.startAmbience()
	} else {
		s.status = "paused"
	}
}

func (s *Show) Select(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	sc, ok := s.scenarios[id]
	if !ok {
		return fmt.Errorf("scénario inconnu")
	}
	s.stopVoices()
	wasFoot := s.isFoot()
	if sc.Kind == "foot" && !wasFoot && s.app.footAutoDraw() {
		s.footSeed = newSeed() // retour au football : un match que personne n'a vu
		sc = s.footScenario()
		s.scenarios[footID] = sc
	}
	s.cur = sc
	s.status, s.t = "idle", 0
	s.buildEvents()
	switch {
	case s.isFoot():
		s.app.caspar.Do("STOP 4-10")
		s.media = MediaState{Status: "idle"}
		s.loadCam4()
	case wasFoot:
		s.app.caspar.Do("STOP 4-10") // la page de la CAM 4 ne doit plus tourner : elle coûterait pour rien
		s.media = MediaState{Status: "idle"}
	}
	s.cueUpcoming(0)
	return nil
}

// loadCam4 : pendant le football, le canal 4 joue la page de la CAM 4 au lieu du lecteur média.
func (s *Show) loadCam4() {
	s.app.caspar.Do(fmt.Sprintf(`PLAY 4-10 [HTML] "http://127.0.0.1:%d/cam.html?id=4&src=caspar"`, s.app.cfg.HTTPPort))
}

// IsFoot : le scénario en cours est-il le football ?
func (s *Show) IsFoot() bool { s.mu.Lock(); defer s.mu.Unlock(); return s.isFoot() }

// ReloadCam4 recharge la page de la CAM 4 (agent de déroulement).
func (s *Show) ReloadCam4() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.isFoot() {
		s.loadCam4()
	}
}

// StopStrayCam4 arrête une page CAM 4 restée sur le canal 4 hors football (agent « Ressources »)
// et remet le lecteur média en état.
func (s *Show) StopStrayCam4() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.isFoot() {
		return
	}
	s.app.caspar.Do("STOP 4-10")
	s.media = MediaState{Status: "idle"}
	if s.status != "playing" {
		s.cueUpcoming(s.t)
	}
}

// NewMatch tire un nouveau match (bouton « Nouveau match »).
func (s *Show) NewMatch() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.redrawLocked()
	if s.isFoot() {
		s.status, s.t = "idle", 0
		s.stopVoices()
	}
}

func (s *Show) redrawLocked() {
	s.footSeed = newSeed()
	sc := s.footScenario()
	s.scenarios[footID] = sc
	if s.isFoot() {
		s.cur = sc
		s.buildEvents()
		s.setNext()
	}
}

// FootMatch : le match en cours (nil hors football).
func (s *Show) FootMatch() *Match {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.isFoot() {
		return nil
	}
	return s.cur.Foot
}

// ManualMedia : commandes manuelles du lecteur média (hors déroulé automatique).
func (s *Show) ManualMedia(action, clip string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.isFoot() {
		return fmt.Errorf("pendant le football, la sortie 4 est la CAM 4 : le lecteur média est désactivé")
	}
	switch action {
	case "play":
		if s.clip(clip) == nil {
			return fmt.Errorf("clip introuvable")
		}
		s.playMedia(clip)
	case "cue":
		if s.clip(clip) == nil {
			return fmt.Errorf("clip introuvable")
		}
		s.cueMedia(clip)
	case "stop":
		s.app.caspar.Do("STOP 4-10")
		s.media = MediaState{Status: "idle"}
	default:
		return fmt.Errorf("action inconnue")
	}
	return nil
}

// OnCasparReady : CasparCG vient de (re)démarrer, on recale le lecteur média.
func (s *Show) OnCasparReady() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.isFoot() {
		s.loadCam4()
		if s.status == "playing" {
			s.startAmbience()
		}
		return
	}
	if s.status != "playing" {
		s.cueUpcoming(s.t)
	}
}

// run : boucle du déroulé (déclenche voix et médias au bon moment).
func (s *Show) run() {
	tick := time.NewTicker(5 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-s.app.quit:
			return
		case <-tick.C:
		}
		changed := false
		s.mu.Lock()
		if s.status == "playing" && s.cur != nil {
			t := float64(nowMs()-s.epoch0) / 1000
			for s.next < len(s.events) && s.events[s.next].t <= t {
				e := s.events[s.next]
				s.next++
				switch e.kind {
				case "line":
					for _, c := range s.voiceChannels() {
						s.app.caspar.Do(fmt.Sprintf(`PLAY %d-20 "%s/%s"`, c, s.cur.ID, e.item.ID))
					}
				case "media":
					s.playMedia(e.clip)
					changed = true
				case "cue":
					s.cueMedia(e.clip)
					changed = true
				case "sound":
					// sons du stade (sifflet, clameur) : on ne rattrape pas un son en retard de plus d'une seconde
					if t-e.t < 1 {
						for _, c := range s.footChannels() {
							s.app.caspar.Do(fmt.Sprintf(`PLAY %d-%d "%s"`, c, e.layer, e.clip))
						}
					}
				}
			}
			if t >= s.cur.Duration {
				s.status, s.t = "idle", 0
				if s.isFoot() {
					s.stopVoices()
					if s.app.footAutoDraw() {
						s.redrawLocked() // match fini : le suivant sera différent
					}
				}
				changed = true
			}
		}
		// fin naturelle d'un clip lancé (auto ou manuel)
		if s.media.Status == "playing" && s.media.Dur > 0 && float64(nowMs()-s.media.Epoch0)/1000 > s.media.Dur+0.2 {
			s.media.Status = "idle"
			changed = true
		}
		s.mu.Unlock()
		if changed {
			s.app.broadcast()
		}
	}
}

// ---------- outils fichiers ----------

// mp4Duration lit la durée d'un fichier MP4/MOV (atome moov/mvhd). Renvoie 0 si inconnue.
func mp4Duration(path string) float64 {
	f, err := os.Open(path)
	if err != nil {
		return 0
	}
	defer f.Close()
	var find func(end int64, want string) (int64, int64)
	find = func(end int64, want string) (int64, int64) {
		hdr := make([]byte, 16)
		for {
			pos, _ := f.Seek(0, io.SeekCurrent)
			if end > 0 && pos+8 > end {
				return -1, 0
			}
			if _, err := io.ReadFull(f, hdr[:8]); err != nil {
				return -1, 0
			}
			size := int64(binary.BigEndian.Uint32(hdr[:4]))
			typ := string(hdr[4:8])
			hl := int64(8)
			if size == 1 {
				if _, err := io.ReadFull(f, hdr[8:16]); err != nil {
					return -1, 0
				}
				size = int64(binary.BigEndian.Uint64(hdr[8:16]))
				hl = 16
			}
			if typ == want {
				return pos + hl, pos + size
			}
			if size < hl {
				return -1, 0
			}
			if _, err := f.Seek(pos+size, io.SeekStart); err != nil {
				return -1, 0
			}
		}
	}
	st, _ := f.Stat()
	start, end := find(st.Size(), "moov")
	if start < 0 {
		return 0
	}
	f.Seek(start, io.SeekStart)
	ms, _ := find(end, "mvhd")
	if ms < 0 {
		return 0
	}
	f.Seek(ms, io.SeekStart)
	b := make([]byte, 32)
	if _, err := io.ReadFull(f, b); err != nil {
		return 0
	}
	if b[0] == 1 {
		ts := binary.BigEndian.Uint32(b[20:24])
		d := binary.BigEndian.Uint64(b[24:32])
		if ts == 0 {
			return 0
		}
		return float64(d) / float64(ts)
	}
	ts := binary.BigEndian.Uint32(b[12:16])
	d := binary.BigEndian.Uint32(b[16:20])
	if ts == 0 {
		return 0
	}
	return float64(d) / float64(ts)
}

// ensureSystemMedia crée la mire sonore 1 kHz (-18 dBFS) utilisée avec la mire de barres.
func ensureSystemMedia(medias string) {
	dir := filepath.Join(medias, "SYSTEM")
	if os.MkdirAll(dir, 0o755) != nil {
		return
	}
	writeWav(filepath.Join(dir, "TONE1K.wav"), 10, 32767*math.Pow(10, -18.0/20))
	// son muet de 20 s : chronomètre de la surveillance des canaux (voir perf.go)
	writeWav(filepath.Join(dir, "SILENCE.wav"), silenceSecs, 0)
}

// writeWav écrit un fichier WAV 48 kHz stéréo contenant un 1 kHz d'amplitude donnée (0 = silence).
func writeWav(p string, secs float64, amp float64) {
	if _, err := os.Stat(p); err == nil {
		return
	}
	const sr = 48000
	n := int(sr * secs)
	data := make([]byte, n*4)
	for i := 0; i < n && amp != 0; i++ {
		v := int16(amp * math.Sin(2*math.Pi*1000*float64(i)/sr))
		binary.LittleEndian.PutUint16(data[i*4:], uint16(v))
		binary.LittleEndian.PutUint16(data[i*4+2:], uint16(v))
	}
	h := make([]byte, 44)
	copy(h[0:], "RIFF")
	binary.LittleEndian.PutUint32(h[4:], uint32(36+len(data)))
	copy(h[8:], "WAVEfmt ")
	binary.LittleEndian.PutUint32(h[16:], 16)
	binary.LittleEndian.PutUint16(h[20:], 1)
	binary.LittleEndian.PutUint16(h[22:], 2)
	binary.LittleEndian.PutUint32(h[24:], sr)
	binary.LittleEndian.PutUint32(h[28:], sr*4)
	binary.LittleEndian.PutUint16(h[32:], 4)
	binary.LittleEndian.PutUint16(h[34:], 16)
	copy(h[36:], "data")
	binary.LittleEndian.PutUint32(h[40:], uint32(len(data)))
	os.WriteFile(p, append(h, data...), 0o644)
}
