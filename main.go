// RégieSim — simulateur de plateau TV pour l'entraînement à la réalisation.
// Un seul exécutable : serveur web local (interface + pages caméra), pilotage de CasparCG
// (sorties SDI DeckLink) et déroulé de l'émission (voix, médias).
package main

import (
	"embed"
	"encoding/json"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

//go:embed web
var webFS embed.FS

const version = "2.1"

// ---------- configuration ----------

type Output struct {
	Feed   string `json:"feed"`   // cam1, cam2, cam3, media
	Device int    `json:"device"` // numéro de périphérique DeckLink (1..4), 0 = désactivé
}

type Config struct {
	HTTPPort         int      `json:"http_port"`
	Listen           string   `json:"listen"` // 127.0.0.1 (ce PC seulement) ou 0.0.0.0 (réseau)
	AMCPPort         int      `json:"amcp_port"`
	CasparDir        string   `json:"casparcg_dir"`
	VideoMode        string   `json:"video_mode"`
	Outputs          []Output `json:"outputs"`
	EmbeddedAudio    bool     `json:"embedded_audio"`
	AudioOnCams      bool     `json:"audio_on_cameras"` // ancien réglage (jusqu'à la 1.2), remplacé par voice_output
	VoiceOutput      string   `json:"voice_output"`     // sortie des voix : media (tout le son sur SDI 4) | cams | cam1
	SystemAudio      bool     `json:"system_audio"`     // son sur la sortie audio Windows (canal caméra 1 + média)
	ScreenPreview    bool     `json:"screen_preview"`   // fenêtres d'aperçu CasparCG (test sans carte SDI)
	AudioLeadMs      int      `json:"audio_lead_ms"`    // avance du son (ms) pour caler le synchronisme labial
	OpenBrowser      bool     `json:"open_browser"`
	EnableGPU        bool     `json:"enable_gpu"`
	Quality          string   `json:"quality"`                 // auto | high | medium | low | minimal (rendu 3D des caméras)
	AutoTier         int      `json:"auto_tier"`               // niveau trouvé par le réglage automatique (0 = le plus beau)
	AutoSettled      bool     `json:"auto_settled"`            // un essai de remontée a déjà échoué : on n'en refait plus
	BufferDepth      int      `json:"buffer_depth"`            // tampon de sortie DeckLink, en images
	AngleBackend     string   `json:"angle_backend"`           // moteur graphique de CasparCG : "" (auto), d3d11, gl, d3d9
	FootMinutes      int      `json:"foot_minutes"`            // football : durée de jeu du match tiré au sort
	FootAutoDraw     bool     `json:"foot_new_match_on_reset"` // football : nouveau tirage à chaque remise à zéro
	FootHud          bool     `json:"foot_scorebug"`           // football : score et chrono incrustés sur les 4 caméras
	FootDetail       int      `json:"foot_detail"`             // football : niveau de détail du stade (agent « Ressources »)
	FootCommentary   bool     `json:"foot_commentary"`         // football : commentaires audio (voix Higgsfield)
	Scripte          bool     `json:"scripte"`                 // annonces vocales (décomptes) jouées par l'ordinateur, jamais dans le SDI
	ScripteVolume    int      `json:"scripte_volume"`          // volume des annonces, 0 à 100
	ScripteReplays   bool     `json:"scripte_replays"`         // football : la scripte annonce aussi les ralentis
	People           string   `json:"people"`                  // personnages du plateau : auto | real (avatars Rocketbox) | simple (stylisés)
	PeopleAutoSimple bool     `json:"people_auto_simple"`      // en « auto » : l'agent Ressources est revenu aux personnages stylisés (pour la séance en cours)
	Version          int      `json:"config_version"`          // sert à migrer les anciens fichiers config.json
}

const configVersion = 8

// migrateConfig met à niveau un config.json écrit par une version précédente.
func migrateConfig(c *Config) bool {
	if c.Version >= configVersion {
		return false
	}
	// v1 -> v2 : qualité automatique et tampon de sortie ; la carte n'est plus jamais reconfigurée.
	// v2 -> v3 : nouveau moteur 3D (décor précalculé), les niveaux de rendu ne sont plus les mêmes.
	// v3 -> v4 : tout le son (voix + médias) sur la sortie MÉDIA, pour la régie qui n'a qu'un désembarqueur.
	// v4 -> v5 : scénario football (durée du match, tirage, habillage) ; les réglages de qualité sont gardés.
	if c.Version < 2 {
		c.BufferDepth = 6
	}
	if c.Version < 3 {
		c.Quality, c.AutoTier, c.AutoSettled = "auto", defaultTier, false
	}
	if c.Version < 4 {
		c.VoiceOutput = "media"
	}
	if c.Version < 5 {
		c.FootMinutes, c.FootAutoDraw, c.FootHud = 8, true, true
	}
	// v5 -> v6 : commentaires du match ; le stade repart au détail 1 (définition un peu réduite), plus léger
	if c.Version < 6 {
		c.FootCommentary, c.FootDetail = true, 1
	}
	// v6 -> v7 : la « scripte » (annonces des décomptes sur l'ordinateur seulement) ; rien d'autre ne change
	if c.Version < 7 {
		c.Scripte, c.ScripteVolume, c.ScripteReplays = true, 80, true
	}
	// v7 -> v8 : personnages réalistes sur le plateau, sous la surveillance de l'agent Ressources
	if c.Version < 8 {
		c.People, c.PeopleAutoSimple = "auto", false
	}
	c.Version = configVersion
	return true
}

// migrationNotes : ce qui a changé pour l'utilisateur entre la version de son config.json et celle-ci.
func migrationNotes(old int, c Config) []string {
	var out []string
	if old < 4 {
		out = append(out, "tout le son (voix + médias) sort maintenant sur la sortie MÉDIA (SDI 4).")
	}
	if old < 5 {
		out = append(out, fmt.Sprintf("scénario football (match de %d min, nouveau tirage à chaque remise à zéro).", c.FootMinutes))
	}
	if old < 6 {
		out = append(out, "football : commentaires du match, stade allégé (niveau de détail 1).")
	}
	if old < 7 {
		out = append(out, "la « scripte » annonce les décomptes sur la sortie audio de l'ordinateur (jamais dans le SDI) ; elle se coupe d'un clic dans l'interface.")
	}
	if old < 8 {
		out = append(out, "personnages réalistes sur le plateau (réglage automatique : l'agent Ressources revient aux personnages simplifiés si le PC ne suit pas).")
	}
	return out
}

// validPeople : réglage des personnages du plateau.
func validPeople(v string) string {
	if v == "real" || v == "simple" {
		return v
	}
	return "auto"
}

// peopleLocked : personnages réellement affichés sur le plateau, "real" (avatars) ou "simple" (stylisés).
func (a *App) peopleLocked() string {
	switch a.cfg.People {
	case "real", "simple":
		return a.cfg.People
	}
	if a.cfg.PeopleAutoSimple {
		return "simple"
	}
	return "real"
}

// voiceChannels renvoie les canaux CasparCG qui jouent les voix du plateau.
func voiceChannels(c Config) []int {
	switch c.VoiceOutput {
	case "cams":
		return []int{1, 2, 3}
	case "cam1":
		return []int{1}
	}
	return []int{4} // « media » : voix et médias sur la même sortie (SDI 4)
}

func validVoiceOutput(v string) string {
	if v == "cams" || v == "cam1" {
		return v
	}
	return "media"
}

func defaultConfig() Config {
	return Config{
		HTTPPort: 8090, Listen: "127.0.0.1", AMCPPort: 5250, CasparDir: "", VideoMode: "1080i5000",
		// Sur une DeckLink Duo 2, les périphériques 1,2,3,4 correspondent aux connecteurs SDI 1,3,2,4.
		Outputs:       []Output{{"cam1", 1}, {"cam2", 3}, {"cam3", 2}, {"media", 4}},
		EmbeddedAudio: true, VoiceOutput: "media", SystemAudio: false, ScreenPreview: false,
		AudioLeadMs: 60, OpenBrowser: true, EnableGPU: true, Quality: "auto", AutoTier: defaultTier, BufferDepth: 6,
		FootMinutes: 8, FootAutoDraw: true, FootHud: true, FootCommentary: true, FootDetail: 1,
		Scripte: true, ScripteVolume: 80, ScripteReplays: true, People: "auto", Version: configVersion,
	}
}

// ---------- état partagé ----------

type Camera struct {
	ID    int     `json:"id"`
	Name  string  `json:"name"`
	Role  string  `json:"role"`
	X     float64 `json:"x"`
	Z     float64 `json:"z"`
	H     float64 `json:"h"`
	TX    float64 `json:"tx"`
	TZ    float64 `json:"tz"`
	TH    float64 `json:"th"`
	Focal float64 `json:"focal"`
}

type Layout struct {
	Set     string   `json:"set"` // décor auquel ce plan s'applique (pleincadre | horschamp)
	Cameras []Camera `json:"cameras"`
}

// Plan des caméras d'origine, propre à chaque décor. Hors Champ : la CAM 3 est au lieu du duplex ; ses
// coordonnées sont comptées depuis la correspondante (même repère que le plateau : x à droite, z vers la caméra).
func defaultLayout(set string) Layout {
	if set == "horschamp" {
		return Layout{Set: set, Cameras: []Camera{
			{1, "CAM 1", "Large", 0, 6.2, 1.55, 0, -0.4, 1.0, 12},
			{2, "CAM 2", "Serré", 1.3, 4.2, 1.3, 0, -0.05, 1.2, 38},
			{3, "CAM 3", "Duplex", 0.3, 3.0, 1.55, 0.35, 0, 1.42, 15},
		}}
	}
	return Layout{Set: "pleincadre", Cameras: []Camera{
		{1, "CAM 1", "Large", 0, 6.4, 1.45, 0, 0, 1.12, 12},
		{2, "CAM 2", "Champ", 2.6, 5.0, 1.35, -0.82, -0.05, 1.2, 52},
		{3, "CAM 3", "Contre-champ", -2.6, 5.0, 1.35, 0.82, -0.05, 1.2, 52},
	}}
}

// fichier du plan des caméras d'un décor (celui de Plein Cadre garde son nom d'avant la 2.1)
func layoutFile(set string) string {
	if set == "horschamp" {
		return "plateau_horschamp.json"
	}
	return "plateau.json"
}

type Overlay struct {
	Ident bool `json:"ident"`
	Bars  bool `json:"bars"`
	Test  bool `json:"test"` // couleurs de test produites par CasparCG (rouge, vert, bleu, jaune)
}

type App struct {
	mu      sync.Mutex
	dir     string // dossier de l'exécutable
	medias  string
	cfg     Config
	layouts map[string]Layout // plan des caméras de chaque décor
	overlay Overlay
	show    *Show
	caspar  *Caspar
	render  renderState
	vmix    bool
	agents  *Agents

	subMu sync.Mutex
	subs  map[chan []byte]struct{}
	quit  chan struct{}
}

func (a *App) path(parts ...string) string {
	return filepath.Join(append([]string{a.dir}, parts...)...)
}

func loadJSON(path string, v any) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	b = []byte(strings.TrimPrefix(string(b), "\ufeff"))
	return json.Unmarshal(b, v)
}

func saveJSON(path string, v any) {
	b, _ := json.MarshalIndent(v, "", "  ")
	if err := os.WriteFile(path, b, 0o644); err != nil {
		log.Printf("Impossible d'écrire %s : %v", path, err)
	}
}

func (a *App) saveConfig() {
	a.mu.Lock()
	c := a.cfg
	c.Outputs = append([]Output{}, a.cfg.Outputs...)
	a.mu.Unlock()
	saveJSON(a.path("config.json"), c)
}

// duplicateDevice renvoie le numéro d'un périphérique DeckLink affecté à deux flux (0 s'il n'y en a pas).
func duplicateDevice(outs []Output) int {
	seen := map[int]bool{}
	for _, o := range outs {
		if o.Device > 0 && seen[o.Device] {
			return o.Device
		}
		seen[o.Device] = true
	}
	return 0
}

// stateJSON construit l'état complet diffusé à l'interface et aux pages caméra.
func (a *App) stateJSON() []byte {
	// état de l'émission et décor lus ensemble (avant de prendre a.mu : show a son propre verrou), pour que le plan
	// envoyé soit toujours celui du scénario annoncé
	show := a.show.Snapshot()
	set, _ := show["set"].(string)
	a.mu.Lock()
	fps := map[string]int{}
	for id, r := range a.render.reps {
		if time.Since(r.at) < 8*time.Second {
			fps[strconv.Itoa(id)] = r.fps
		}
	}
	st := map[string]any{
		"version":   version,
		"serverNow": time.Now().UnixMilli(),
		"layout":    a.layouts[set],
		"overlay":   a.overlay,
		"config":    a.cfg,
		"camfps":    fps,
		"vmix":      a.vmix,
		"render":    a.renderSnapshotLocked(),
	}
	a.mu.Unlock()
	st["show"] = show
	st["media"] = a.show.MediaSnapshot()
	st["scenarios"] = a.show.Scenarios()
	st["clips"] = a.show.Clips()
	st["caspar"] = a.caspar.Snapshot()
	st["perf"] = a.perf()
	st["foot"] = a.footState()
	if a.agents != nil {
		st["agents"] = a.agents.Snapshot()
	}
	b, _ := json.Marshal(st)
	return b
}

func (a *App) broadcast() {
	b := a.stateJSON()
	a.subMu.Lock()
	for ch := range a.subs {
		select {
		case ch <- b:
		default: // abonné lent : on saute, il recevra l'état suivant
		}
	}
	a.subMu.Unlock()
}

// ---------- HTTP ----------

func (a *App) routes() http.Handler {
	mux := http.NewServeMux()
	sub, _ := fs.Sub(webFS, "web")
	static := http.FileServer(http.FS(sub))
	mux.Handle("/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		static.ServeHTTP(w, r)
	}))
	mux.Handle("/medias/", http.StripPrefix("/medias/", http.FileServer(http.Dir(a.medias))))

	mux.HandleFunc("/api/events", func(w http.ResponseWriter, r *http.Request) {
		fl, ok := w.(http.Flusher)
		if !ok {
			http.Error(w, "flux non pris en charge", 500)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-store")
		ch := make(chan []byte, 8)
		a.subMu.Lock()
		a.subs[ch] = struct{}{}
		a.subMu.Unlock()
		defer func() { a.subMu.Lock(); delete(a.subs, ch); a.subMu.Unlock() }()
		send := func(b []byte) bool {
			if _, err := fmt.Fprintf(w, "data: %s\n\n", b); err != nil {
				return false
			}
			fl.Flush()
			return true
		}
		if !send(a.stateJSON()) {
			return
		}
		for {
			select {
			case b := <-ch:
				if !send(b) {
					return
				}
			case <-r.Context().Done():
				return
			case <-a.quit:
				return
			}
		}
	})
	mux.HandleFunc("/api/state", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Write(a.stateJSON())
	})
	mux.HandleFunc("/api/scenario", func(w http.ResponseWriter, r *http.Request) {
		sc := a.show.Scenario(r.URL.Query().Get("id"))
		if sc == nil {
			http.Error(w, "scénario introuvable", 404)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		json.NewEncoder(w).Encode(sc)
	})
	post := func(path string, h func(body map[string]any) error) {
		mux.HandleFunc(path, func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodPost {
				http.Error(w, "POST attendu", 405)
				return
			}
			body := map[string]any{}
			json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&body)
			if err := h(body); err != nil {
				http.Error(w, err.Error(), 400)
				return
			}
			a.broadcast()
			w.Header().Set("Content-Type", "application/json")
			w.Write([]byte("{}"))
		})
	}
	post("/api/layout", func(b map[string]any) error {
		raw, _ := json.Marshal(b)
		var l Layout
		if err := json.Unmarshal(raw, &l); err != nil || len(l.Cameras) != 3 {
			return fmt.Errorf("plan de plateau invalide")
		}
		// le plan envoyé dit à quel décor il s'applique (une interface en retard ne doit pas écraser l'autre décor)
		if l.Set == "" {
			l.Set = a.show.CurrentSet()
		}
		l.Set = setName(l.Set)
		for i := range l.Cameras {
			c := &l.Cameras[i]
			c.ID = i + 1
			c.X, c.Z = clamp(c.X, -6.2, 6.2), clamp(c.Z, -3.5, 7.8)
			c.H, c.TH = clamp(c.H, 0.4, 3.2), clamp(c.TH, 0, 3)
			c.TX, c.TZ = clamp(c.TX, -6.2, 6.2), clamp(c.TZ, -4, 7.8)
			c.Focal = clamp(c.Focal, 8, 160)
		}
		a.mu.Lock()
		a.layouts[l.Set] = l
		a.mu.Unlock()
		saveJSON(a.path(layoutFile(l.Set)), l)
		return nil
	})
	post("/api/layout/reset", func(b map[string]any) error {
		set := a.show.CurrentSet()
		l := defaultLayout(set)
		a.mu.Lock()
		a.layouts[set] = l
		a.mu.Unlock()
		saveJSON(a.path(layoutFile(set)), l)
		return nil
	})
	post("/api/show", func(b map[string]any) error {
		act, _ := b["action"].(string)
		switch act {
		case "play":
			a.show.Play()
		case "pause":
			a.show.Pause()
		case "stop":
			a.show.Stop()
		case "seek":
			t, _ := b["t"].(float64)
			a.show.Seek(t)
		case "scenario":
			id, _ := b["id"].(string)
			if err := a.show.Select(id); err != nil {
				return err
			}
			a.mu.Lock()
			ov := a.overlay
			a.mu.Unlock()
			a.caspar.ApplyOverlay(ov) // l'étiquette de la sortie 4 change (MÉDIA / CAM 4)
		default:
			return fmt.Errorf("action inconnue")
		}
		return nil
	})
	post("/api/media", func(b map[string]any) error {
		act, _ := b["action"].(string)
		clip, _ := b["clip"].(string)
		return a.show.ManualMedia(act, clip)
	})
	post("/api/foot", func(b map[string]any) error {
		redraw := false
		a.mu.Lock()
		if v, ok := b["minutes"].(float64); ok && int(clamp(v, 3, 20)) != a.cfg.FootMinutes {
			a.cfg.FootMinutes = int(clamp(v, 3, 20))
			redraw = true
		}
		if v, ok := b["autodraw"].(bool); ok {
			a.cfg.FootAutoDraw = v
		}
		if v, ok := b["hud"].(bool); ok {
			a.cfg.FootHud = v
		}
		comm, setComm := b["commentary"].(bool)
		if setComm {
			a.cfg.FootCommentary = comm
		}
		a.mu.Unlock()
		if setComm {
			a.show.Rebuild() // ajoute ou retire les commentaires de la chronologie
		}
		a.saveConfig()
		if act, _ := b["action"].(string); act == "new" || redraw {
			a.show.NewMatch()
		}
		return nil
	})
	// la scripte : annonces jouées par le navigateur de l'interface (rien n'est envoyé à CasparCG)
	post("/api/scripte", func(b map[string]any) error {
		a.mu.Lock()
		if v, ok := b["on"].(bool); ok {
			a.cfg.Scripte = v
		}
		if v, ok := b["volume"].(float64); ok {
			a.cfg.ScripteVolume = int(clamp(v, 0, 100))
		}
		if v, ok := b["replays"].(bool); ok {
			a.cfg.ScripteReplays = v
		}
		a.mu.Unlock()
		a.saveConfig()
		return nil
	})
	post("/api/overlay", func(b map[string]any) error {
		a.mu.Lock()
		if v, ok := b["ident"].(bool); ok {
			a.overlay.Ident = v
		}
		if v, ok := b["bars"].(bool); ok {
			a.overlay.Bars = v
		}
		if v, ok := b["test"].(bool); ok {
			a.overlay.Test = v
		}
		ov := a.overlay
		a.mu.Unlock()
		a.caspar.ApplyOverlay(ov)
		return nil
	})
	post("/api/config", func(b map[string]any) error {
		raw, _ := json.Marshal(b)
		a.mu.Lock()
		c := a.cfg
		c.Outputs = append([]Output{}, a.cfg.Outputs...) // copie : des réglages refusés ne doivent rien changer en mémoire
		if err := json.Unmarshal(raw, &c); err != nil {
			a.mu.Unlock()
			return fmt.Errorf("réglages invalides")
		}
		if len(c.Outputs) != 4 {
			c.Outputs = a.cfg.Outputs
		}
		if d := duplicateDevice(c.Outputs); d > 0 {
			a.mu.Unlock()
			return fmt.Errorf("deux flux sont affectés au même connecteur (DeckLink %d) : chaque flux doit avoir le sien", d)
		}
		c.HTTPPort, c.Listen = a.cfg.HTTPPort, a.cfg.Listen // modifiables seulement dans config.json
		c.Version = configVersion
		c.BufferDepth = int(clamp(float64(c.BufferDepth), 2, 25))
		c.VoiceOutput = validVoiceOutput(c.VoiceOutput)
		c.ScripteVolume = int(clamp(float64(c.ScripteVolume), 0, 100))
		c.People, c.PeopleAutoSimple = validPeople(c.People), false // enregistrer redonne leur chance aux personnages réalistes
		c.AutoTier, c.AutoSettled = defaultTier, false              // enregistrer les réglages relance le calibrage automatique de la qualité
		a.cfg = c
		a.render = newRenderState()
		a.mu.Unlock()
		a.saveConfig()
		a.show.Rebuild()
		return nil
	})
	post("/api/caspar", func(b map[string]any) error {
		act, _ := b["action"].(string)
		switch act {
		case "restart":
			go a.caspar.Restart()
		case "stop":
			go a.caspar.Stop()
		case "diag":
			a.caspar.Do("DIAG") // ouvre la fenêtre de diagnostic de CasparCG (images en retard, perdues…)
		default:
			return fmt.Errorf("action inconnue")
		}
		return nil
	})
	mux.HandleFunc("/api/camfps", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		id, _ := strconv.Atoi(q.Get("id"))
		fps, _ := strconv.Atoi(q.Get("fps"))
		tier, _ := strconv.Atoi(q.Get("tier"))
		long, _ := strconv.Atoi(q.Get("long"))
		playing := a.show.Snapshot()["status"] == "playing"
		ct, _ := strconv.ParseFloat(q.Get("t"), 64)
		cost, _ := strconv.ParseFloat(q.Get("cost"), 64)
		heap, _ := strconv.Atoi(q.Get("heap"))
		a.camMeta(id, q.Get("sc"), q.Get("eng"), ct, cost, heap)
		if a.camReport(id, fps, tier, long, q.Get("gpu"), playing) {
			a.saveConfig()
			a.broadcast()
		}
		w.Write([]byte("{}"))
	})
	mux.HandleFunc("/api/log", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Write([]byte(strings.Join(a.caspar.Log(), "\n")))
	})
	mux.HandleFunc("/api/report", a.serveReport)
	mux.HandleFunc("/api/quit", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("{}"))
		go func() { time.Sleep(200 * time.Millisecond); a.shutdown() }()
	})
	return mux
}

func clamp(v, lo, hi float64) float64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

var shutdownOnce sync.Once

func (a *App) shutdown() {
	shutdownOnce.Do(func() {
		log.Println("Arrêt du simulateur…")
		close(a.quit)
		a.caspar.Stop()
		os.Exit(0)
	})
}

func main() {
	log.SetFlags(log.Ltime)
	exe, _ := os.Executable()
	dir := filepath.Dir(exe)
	if d := os.Getenv("REGIESIM_DIR"); d != "" {
		dir = d
	}
	a := &App{dir: dir, cfg: defaultConfig(), render: newRenderState(),
		subs: map[chan []byte]struct{}{}, quit: make(chan struct{})}
	a.medias = a.path("medias")
	if err := loadJSON(a.path("config.json"), &a.cfg); err != nil {
		if !os.IsNotExist(err) {
			log.Printf("config.json illisible (%v) : réglages par défaut utilisés.", err)
		}
		a.saveConfig()
	}
	// un fichier écrit par la version 1.0 n'a pas de numéro de version (la valeur par défaut ne doit pas le masquer)
	var raw map[string]any
	if loadJSON(a.path("config.json"), &raw) == nil {
		if _, ok := raw["config_version"]; !ok {
			a.cfg.Version = 0
		}
	}
	oldVersion := a.cfg.Version
	if migrateConfig(&a.cfg) {
		for _, m := range migrationNotes(oldVersion, a.cfg) {
			log.Printf("Réglages mis à niveau : %s", m)
		}
		a.saveConfig()
	}
	// Le repli vers les personnages simplifiés ne vaut que pour une séance : à chaque lancement, les personnages
	// réalistes ont de nouveau leur chance (un à-coup passager, un retour du football… ne doit pas les faire
	// perdre pour toujours). Sur un PC vraiment trop juste, l'agent les retire de nouveau dans la première minute.
	a.cfg.PeopleAutoSimple = false
	if len(a.cfg.Outputs) != 4 || duplicateDevice(a.cfg.Outputs) > 0 {
		log.Printf("Affectation des sorties incohérente dans config.json : retour au réglage d'origine (CAM 1, 2, 3, MÉDIA sur SDI 1, 2, 3, 4).")
		a.cfg.Outputs = defaultConfig().Outputs
		a.saveConfig()
	}
	a.layouts = map[string]Layout{}
	for _, set := range []string{"pleincadre", "horschamp"} {
		a.layouts[set] = defaultLayout(set)
		var l Layout
		if loadJSON(a.path(layoutFile(set)), &l) == nil && len(l.Cameras) == 3 {
			l.Set = set
			a.layouts[set] = l
		}
	}

	fmt.Println("==============================================================")
	fmt.Println("  RégieSim " + version + " — simulateur de plateau pour la réalisation")
	fmt.Println("==============================================================")
	if _, err := os.Stat(a.medias); err != nil {
		log.Printf("ATTENTION : dossier « medias » introuvable à côté du programme (%s).", a.medias)
	}
	ensureSystemMedia(a.medias)
	ensureFootMedia(a.medias)

	a.caspar = newCaspar(a)
	a.show = newShow(a)

	if a.cfg.Listen == "" {
		a.cfg.Listen = "127.0.0.1"
	}
	ln, err := net.Listen("tcp", fmt.Sprintf("%s:%d", a.cfg.Listen, a.cfg.HTTPPort))
	if err != nil {
		log.Printf("Le port %d est déjà utilisé : RégieSim est peut-être déjà lancé.", a.cfg.HTTPPort)
		openBrowser(fmt.Sprintf("http://127.0.0.1:%d/", a.cfg.HTTPPort))
		time.Sleep(4 * time.Second)
		os.Exit(1)
	}
	url := fmt.Sprintf("http://127.0.0.1:%d/", a.cfg.HTTPPort)
	log.Printf("Interface : %s  (adresse à rouvrir dans Edge si la fenêtre a été fermée)", url)
	log.Printf("Pour arrêter : bouton « Quitter » de l'interface, ou fermer cette fenêtre.")
	go http.Serve(ln, a.routes())

	// rafraîchissement périodique (horloge, état vMix, images/s des caméras)
	go func() {
		n := 0
		for {
			select {
			case <-a.quit:
				return
			case <-time.After(2 * time.Second):
			}
			if n%4 == 0 {
				v := processRunning("vMix64.exe") || processRunning("vMix.exe")
				a.mu.Lock()
				a.vmix = v
				a.mu.Unlock()
			}
			n++
			a.broadcast()
		}
	}()

	go a.caspar.Start()
	go a.show.run()
	go a.perfLoop()
	a.startAgents()
	if a.cfg.OpenBrowser && os.Getenv("REGIESIM_NOBROWSER") == "" {
		openBrowser(url)
	}

	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
	select {
	case <-sig:
	case <-a.quit:
	}
	a.shutdown()
}
