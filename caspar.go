package main

import (
	"bufio"
	"fmt"
	"log"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Canaux CasparCG : 1 = CAM 1, 2 = CAM 2, 3 = CAM 3, 4 = MÉDIA.
// Couches : 10 = image (page caméra ou clip), 12 = mire / identification du canal média,
// 20 = voix du plateau, 21 = 1 kHz de la mire.

type OutStatus struct {
	Feed    string `json:"feed"`
	Channel int    `json:"channel"`
	Device  int    `json:"device"`
	OK      bool   `json:"ok"`
	Refused bool   `json:"refused"` // la carte a explicitement refusé d'ouvrir cette sortie
	Msg     string `json:"msg"`
}

type job struct {
	cmd   string
	reply chan string
}

type Caspar struct {
	app *App
	mu  sync.Mutex

	state   string // absent | starting | ready | stopped | error | off (mode « sur cet écran »)
	message string
	version string
	exe     string
	outputs []OutStatus
	devices []string
	events  []string

	logName   string // journal CasparCG et position au moment du lancement en cours
	logOffset int

	cmd    *exec.Cmd
	exited chan struct{}
	conn   net.Conn
	rd     *bufio.Reader
	gen    int
	reqID  int

	speed    [4]float64 // vitesse mesurée de chaque canal, en %
	speedOK  [4]bool
	speedAt  [4]time.Time
	probeGen int
	q        chan job
	life     sync.Mutex // sérialise Start / Stop / Restart
}

func newCaspar(a *App) *Caspar {
	c := &Caspar{app: a, state: "starting", message: "Démarrage…", q: make(chan job, 256)}
	go c.worker()
	go c.probeLoop()
	return c
}

func (c *Caspar) note(format string, args ...any) {
	msg := fmt.Sprintf(format, args...)
	log.Println("[CasparCG] " + msg)
	c.mu.Lock()
	c.events = append(c.events, time.Now().Format("15:04:05")+"  "+msg)
	if len(c.events) > 200 {
		c.events = c.events[len(c.events)-200:]
	}
	c.mu.Unlock()
}

func (c *Caspar) set(state, msg string) {
	c.mu.Lock()
	c.state, c.message = state, msg
	c.mu.Unlock()
	c.note("%s", msg)
	c.app.broadcast()
}

func (c *Caspar) Snapshot() map[string]any {
	c.mu.Lock()
	defer c.mu.Unlock()
	return map[string]any{"state": c.state, "message": c.message, "version": c.version, "exe": c.exe,
		"outputs": append([]OutStatus{}, c.outputs...), "devices": append([]string{}, c.devices...)}
}

// Log : journal du simulateur + fin du journal de CasparCG.
func (c *Caspar) Log() []string {
	c.mu.Lock()
	out := append([]string{"=== RégieSim ==="}, c.events...)
	c.mu.Unlock()
	dir := c.app.path("logs")
	entries, _ := os.ReadDir(dir)
	var names []string
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), "caspar") && strings.HasSuffix(e.Name(), ".log") {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)
	if len(names) > 0 {
		b, err := os.ReadFile(filepath.Join(dir, names[len(names)-1]))
		if err == nil {
			lines := strings.Split(strings.ReplaceAll(string(b), "\r", ""), "\n")
			if len(lines) > 150 {
				lines = lines[len(lines)-150:]
			}
			out = append(out, "", "=== CasparCG ("+names[len(names)-1]+") ===")
			out = append(out, lines...)
		}
	}
	return out
}

// findExe cherche casparcg.exe : dossier indiqué dans les réglages, puis sous-dossiers du simulateur.
func (c *Caspar) findExe() string {
	names := []string{"casparcg.exe", "casparcg"}
	check := func(dir string) string {
		for _, n := range names {
			p := filepath.Join(dir, n)
			if st, err := os.Stat(p); err == nil && !st.IsDir() {
				return p
			}
		}
		return ""
	}
	if d := strings.TrimSpace(c.app.cfg.CasparDir); d != "" {
		if !filepath.IsAbs(d) {
			d = c.app.path(d)
		}
		if strings.HasSuffix(strings.ToLower(d), ".exe") {
			d = filepath.Dir(d)
		}
		if p := check(d); p != "" {
			return p
		}
	}
	var found string
	var walk func(dir string, depth int)
	walk = func(dir string, depth int) {
		if found != "" || depth > 3 {
			return
		}
		if p := check(dir); p != "" {
			found = p
			return
		}
		entries, _ := os.ReadDir(dir)
		for _, e := range entries {
			n := strings.ToLower(e.Name())
			if e.IsDir() && n != "medias" && n != "logs" && !strings.HasPrefix(n, ".") {
				walk(filepath.Join(dir, e.Name()), depth+1)
			}
		}
	}
	walk(c.app.dir, 0)
	return found
}

func fwd(p string) string { return strings.ReplaceAll(p, `\`, "/") }

func xmlEsc(s string) string {
	return strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;").Replace(s)
}

func (c *Caspar) writeConfig(dir string) error {
	cfg := c.app.cfg
	depth := cfg.BufferDepth
	if depth < 2 {
		depth = 6
	}
	var b strings.Builder
	b.WriteString("<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<!-- Fichier généré par RégieSim : ne pas modifier, il est réécrit à chaque lancement. -->\n<configuration>\n  <paths>\n")
	fmt.Fprintf(&b, "    <media-path>%s/</media-path>\n", xmlEsc(fwd(c.app.medias)))
	fmt.Fprintf(&b, "    <log-path>%s/</log-path>\n", xmlEsc(fwd(c.app.path("logs"))))
	fmt.Fprintf(&b, "    <data-path>%s/</data-path>\n", xmlEsc(fwd(c.app.path("logs", "data"))))
	fmt.Fprintf(&b, "    <template-path>%s/</template-path>\n", xmlEsc(fwd(c.app.medias)))
	b.WriteString("  </paths>\n  <lock-clear-phrase>secret</lock-clear-phrase>\n  <log-level>info</log-level>\n")
	fmt.Fprintf(&b, "  <html>\n    <enable-gpu>%v</enable-gpu>\n", cfg.EnableGPU)
	if ab := strings.TrimSpace(cfg.AngleBackend); ab == "d3d11" || ab == "gl" || ab == "d3d9" {
		fmt.Fprintf(&b, "    <angle-backend>%s</angle-backend>\n", ab)
	}
	b.WriteString("  </html>\n  <channels>\n")
	for i := 1; i <= 4; i++ {
		fmt.Fprintf(&b, "    <channel>\n      <video-mode>%s</video-mode>\n      <consumers>\n", xmlEsc(cfg.VideoMode))
		// Sortie SDI. La carte n'est jamais reconfigurée (pas de réglage « duplex ») : chaque
		// périphérique DeckLink sort sur son propre connecteur, tel que réglé dans Desktop Video Setup.
		// Le tampon (buffer-depth) ne peut se régler qu'ici, pas par commande AMCP.
		if dev := cfg.Outputs[i-1].Device; dev > 0 {
			fmt.Fprintf(&b, "        <decklink>\n          <device>%d</device>\n          <embedded-audio>%v</embedded-audio>\n          <latency>normal</latency>\n          <keyer>disabled</keyer>\n          <buffer-depth>%d</buffer-depth>\n        </decklink>\n", dev, cfg.EmbeddedAudio, depth)
		}
		if cfg.SystemAudio && (i == 4 || (i == 1 && cfg.VoiceOutput != "media")) {
			b.WriteString("        <system-audio />\n")
		}
		b.WriteString("      </consumers>\n    </channel>\n")
	}
	fmt.Fprintf(&b, "  </channels>\n  <controllers>\n    <tcp>\n      <port>%d</port>\n      <protocol>AMCP</protocol>\n    </tcp>\n  </controllers>\n", cfg.AMCPPort)
	b.WriteString("  <amcp>\n    <media-server>\n      <host>localhost</host>\n      <port>8000</port>\n    </media-server>\n  </amcp>\n</configuration>\n")
	return os.WriteFile(filepath.Join(dir, "regiesim.config"), []byte(b.String()), 0o644)
}

// newestLog renvoie le nom et le contenu du journal CasparCG le plus récent.
func (c *Caspar) newestLog() (string, []byte) {
	dir := c.app.path("logs")
	entries, _ := os.ReadDir(dir)
	var names []string
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), "caspar") && strings.HasSuffix(e.Name(), ".log") {
			names = append(names, e.Name())
		}
	}
	if len(names) == 0 {
		return "", nil
	}
	sort.Strings(names)
	b, _ := os.ReadFile(filepath.Join(dir, names[len(names)-1]))
	return names[len(names)-1], b
}

// sessionLog : lignes écrites par CasparCG depuis le lancement en cours.
func (c *Caspar) sessionLog() []string {
	name, b := c.newestLog()
	c.mu.Lock()
	mn, mo := c.logName, c.logOffset
	c.mu.Unlock()
	if name == mn && mo <= len(b) {
		b = b[mo:]
	}
	return strings.Split(strings.ReplaceAll(string(b), "\r", ""), "\n")
}

var reDevice = regexp.MustCompile(`- (.+) \[(\d+)\] \((-?\d+)\)\s*$`)

// readDevices relit dans le journal la liste « Decklink devices found » affichée par CasparCG au démarrage.
func (c *Caspar) readDevices() []string {
	var devs []string
	for _, l := range c.sessionLog() {
		if m := reDevice.FindStringSubmatch(l); m != nil {
			devs = append(devs, fmt.Sprintf("DeckLink %s : %s", m[2], strings.TrimSpace(m[1])))
		}
	}
	return devs
}

// lastError : dernière erreur du journal CasparCG concernant la DeckLink (pour l'afficher à l'enseignant).
// On préfère la ligne qui porte le message lui-même à une ligne de pile d'appels.
func (c *Caspar) lastError() string {
	lines := c.sessionLog()
	pick := -1
	for i := len(lines) - 1; i >= 0 && i >= len(lines)-400; i-- {
		l := strings.ToLower(lines[i])
		if !strings.Contains(l, "error") || !strings.Contains(l, "decklink") {
			continue
		}
		if pick < 0 {
			pick = i
		}
		if strings.Contains(l, "msg_info") || strings.Contains(l, "could not") || strings.Contains(l, "failed") || strings.Contains(l, "not found") {
			pick = i
			break
		}
	}
	if pick < 0 {
		return ""
	}
	t := strings.TrimSpace(lines[pick])
	if k := strings.LastIndex(t, "]"); k >= 0 && k+1 < len(t) {
		t = strings.TrimSpace(t[k+1:])
	}
	if len(t) > 180 {
		t = t[:180] + "…"
	}
	return t
}

func (c *Caspar) addr() string { return "127.0.0.1:" + strconv.Itoa(c.app.cfg.AMCPPort) }

// killStale arrête une instance de CasparCG restée ouverte sur le port AMCP.
func (c *Caspar) killStale() {
	conn, err := net.DialTimeout("tcp", c.addr(), 400*time.Millisecond)
	if err != nil {
		return
	}
	c.note("Un CasparCG tournait déjà sur le port %d : arrêt demandé.", c.app.cfg.AMCPPort)
	conn.Write([]byte("KILL\r\n"))
	conn.Close()
	for i := 0; i < 30; i++ {
		time.Sleep(300 * time.Millisecond)
		k, err := net.DialTimeout("tcp", c.addr(), 300*time.Millisecond)
		if err != nil {
			time.Sleep(700 * time.Millisecond)
			return
		}
		k.Close()
	}
}

func (c *Caspar) Start() {
	c.life.Lock()
	defer c.life.Unlock()
	c.start()
}

func (c *Caspar) start() {
	c.mu.Lock()
	c.gen++
	gen := c.gen
	c.outputs = nil
	c.version = ""
	c.mu.Unlock()

	c.app.mu.Lock()
	local := c.app.cfg.local()
	c.app.mu.Unlock()
	if local {
		c.set("off", "Mode « Sur cet écran » : CasparCG n'est pas lancé, aucune sortie SDI. Les 4 sources s'affichent dans l'interface ; touches 1 à 4 pour passer une source à l'antenne.")
		return
	}
	exe := c.findExe()
	c.mu.Lock()
	c.exe = exe
	c.mu.Unlock()
	if exe == "" {
		c.set("absent", "CasparCG introuvable : copier le dossier de CasparCG Server (celui qui contient casparcg.exe) dans le dossier « casparcg » à côté de RegieSim.exe, puis « Journal » → « Relancer CasparCG ». Sans équipement, choisir « Sortie : Sur cet écran » en haut de l'interface.")
		return
	}
	c.set("starting", "Lancement de CasparCG ("+exe+")…")
	c.killStale()
	ln, lb := c.newestLog()
	c.mu.Lock()
	c.logName, c.logOffset, c.devices = ln, len(lb), nil
	c.mu.Unlock()
	os.MkdirAll(c.app.path("logs", "data"), 0o755)
	dir := filepath.Dir(exe)
	if err := c.writeConfig(dir); err != nil {
		c.set("error", "Impossible d'écrire la configuration dans le dossier de CasparCG ("+err.Error()+"). Placer CasparCG dans un dossier où l'on peut écrire (Bureau, Documents).")
		return
	}
	cmd := exec.Command(exe, "regiesim.config")
	cmd.Dir = dir
	prepareChild(cmd)
	if err := cmd.Start(); err != nil {
		c.set("error", "CasparCG n'a pas pu démarrer : "+err.Error())
		return
	}
	attachChild(cmd)
	exited := make(chan struct{})
	c.mu.Lock()
	c.cmd, c.exited = cmd, exited
	c.mu.Unlock()
	go func() {
		cmd.Wait()
		close(exited)
		c.mu.Lock()
		same := c.gen == gen
		if same {
			if c.conn != nil {
				c.conn.Close()
				c.conn = nil
			}
			c.cmd = nil
		}
		c.mu.Unlock()
		if same {
			c.set("error", "CasparCG s'est arrêté. Consulter le journal (bouton « Journal »), puis cliquer sur « Relancer ».")
		}
	}()

	// connexion AMCP (CasparCG met quelques secondes à démarrer)
	var conn net.Conn
	deadline := time.Now().Add(75 * time.Second)
	for time.Now().Before(deadline) {
		select {
		case <-exited:
			return
		default:
		}
		k, err := net.DialTimeout("tcp", c.addr(), 500*time.Millisecond)
		if err == nil {
			conn = k
			break
		}
		time.Sleep(500 * time.Millisecond)
	}
	if conn == nil {
		c.set("error", "CasparCG ne répond pas sur le port "+strconv.Itoa(c.app.cfg.AMCPPort)+".")
		return
	}
	c.mu.Lock()
	if c.gen != gen {
		c.mu.Unlock()
		conn.Close()
		return
	}
	c.conn, c.rd = conn, bufio.NewReader(conn)
	c.mu.Unlock()
	c.setup(gen)
}

func (c *Caspar) setup(gen int) {
	cfg := c.app.cfg
	if r := c.Ask("VERSION"); r != "" {
		lines := strings.Split(r, "\n")
		c.mu.Lock()
		c.version = strings.TrimSpace(lines[len(lines)-1])
		c.mu.Unlock()
		c.note("Version : %s", c.version)
	}
	devs := c.readDevices()
	c.mu.Lock()
	c.devices = devs
	c.mu.Unlock()
	if len(devs) > 0 {
		c.note("Périphériques vus par CasparCG : %s", strings.Join(devs, " ; "))
	}
	// 1) pages caméra (la qualité du rendu est pilotée en direct par le simulateur)
	c.app.renderRestart()
	base := fmt.Sprintf("http://127.0.0.1:%d", cfg.HTTPPort)
	for i := 1; i <= 3; i++ {
		c.Ask(fmt.Sprintf(`PLAY %d-10 [HTML] "%s/cam.html?id=%d&src=caspar"`, i, base, i))
	}
	// son muet en boucle sur une couche cachée : il sert de chronomètre pour mesurer la vitesse de chaque canal
	for i := 1; i <= 4; i++ {
		c.Ask(fmt.Sprintf(`PLAY %d-5 "SYSTEM/SILENCE" LOOP`, i))
	}
	if cfg.ScreenPreview {
		for i := 1; i <= 4; i++ {
			c.Ask(fmt.Sprintf("ADD %d SCREEN", i))
		}
	}
	// 2) sorties SDI : elles sont déclarées dans la configuration (avec leur tampon) et ouvertes par
	//    CasparCG à son démarrage ; on vérifie ici, canal par canal, qu'elles sont bien actives.
	outs := make([]OutStatus, 4)
	for i, o := range cfg.Outputs {
		outs[i] = OutStatus{Feed: o.Feed, Channel: i + 1, Device: o.Device, Msg: "vérification…"}
		if o.Device <= 0 {
			outs[i].Msg = "désactivée"
		}
	}
	publish := func() {
		c.mu.Lock()
		c.outputs = append([]OutStatus{}, outs...)
		c.mu.Unlock()
		c.app.broadcast()
	}
	publish()
	for i := range outs {
		if outs[i].Device <= 0 {
			continue
		}
		state := "" // active | absente | inconnue
		for try := 0; try < 4 && state != "active"; try++ {
			if try > 0 {
				time.Sleep(500 * time.Millisecond)
			}
			info := c.Ask(fmt.Sprintf("INFO %d", i+1))
			switch {
			case strings.Contains(strings.ToLower(info), "decklink"):
				state = "active"
			case strings.HasPrefix(info, "201"):
				state = "absente"
			default:
				state = "inconnue"
			}
		}
		switch state {
		case "active":
			outs[i].OK, outs[i].Msg = true, "active"
		case "inconnue":
			outs[i].Msg = "état inconnu : CasparCG n'a pas répondu à la vérification"
		default:
			// La sortie n'a pas pu s'ouvrir au démarrage (carte encore occupée, par exemple juste après
			// la fermeture de vMix) : 3 nouveaux essais, espacés de 2 secondes.
			add := fmt.Sprintf("ADD %d DECKLINK %d%s DISABLED_KEY", i+1, outs[i].Device, map[bool]string{true: " EMBEDDED_AUDIO", false: ""}[cfg.EmbeddedAudio])
			for try := 0; try < 3 && !outs[i].OK; try++ {
				if try > 0 {
					outs[i].Msg = fmt.Sprintf("nouvel essai %d/3…", try+1)
					publish()
					time.Sleep(2 * time.Second)
				}
				if strings.HasPrefix(c.Ask(add), "202") {
					outs[i].OK, outs[i].Msg = true, "active (ouverte après un nouvel essai, tampon standard)"
				}
			}
			if !outs[i].OK {
				outs[i].Refused = true
				outs[i].Msg = "refusée par la carte"
				if e := c.lastError(); e != "" {
					outs[i].Msg += " — " + e
				}
			}
		}
		publish()
		if c.generation() != gen {
			return
		}
	}
	nok, want := 0, 0
	for _, o := range outs {
		if o.Device > 0 {
			want++
		}
		if o.OK {
			nok++
		}
	}
	c.app.mu.Lock()
	ov := c.app.overlay
	c.app.mu.Unlock()
	c.ApplyOverlay(ov)
	c.app.show.OnCasparReady()
	switch {
	case nok == want && want == 4:
		c.set("ready", fmt.Sprintf("CasparCG prêt : 4 sorties SDI actives en %s, tampon de %d images. En cas de doute sur le câblage, cocher « Test des sorties ».", cfg.VideoMode, cfg.BufferDepth))
	case cfg.ScreenPreview:
		c.set("ready", fmt.Sprintf("CasparCG prêt : %d sortie(s) SDI active(s) sur 4, aperçu en fenêtres.", nok))
	case pairMode(outs) != "":
		c.set("ready", pairMode(outs))
	case len(devs) > 0 && len(devs) < 4:
		c.set("ready", fmt.Sprintf("CasparCG ne voit que %d périphérique(s) DeckLink au lieu de 4. Quitter RégieSim, ouvrir Desktop Video Setup et vérifier que les 4 « DeckLink Duo (1) à (4) » sont présents avec un connecteur chacun.", len(devs)))
	default:
		c.set("ready", fmt.Sprintf("CasparCG tourne, mais seulement %d sortie(s) SDI sur %d sont actives. Vérifier que vMix est fermé et l'affectation des sorties (Réglages) ; le détail est dans le Journal.", nok, want))
	}
}

// pairMode reconnaît la signature d'une DeckLink Duo 2 dont les connecteurs sont regroupés par paires :
// le périphérique 1 (ou 2) s'ouvre, son partenaire 3 (ou 4) est refusé, et la même image sort alors sur
// les deux connecteurs de la paire.
func pairMode(outs []OutStatus) string {
	ok := map[int]bool{}
	bad := map[int]bool{}
	for _, o := range outs {
		if o.Device > 0 {
			ok[o.Device], bad[o.Device] = o.OK, o.Refused
		}
	}
	var pairs []string
	if ok[1] && bad[3] {
		pairs = append(pairs, "« DeckLink Duo (1) » est réglé sur la paire « SDI 1 & SDI 2 »")
	}
	if ok[2] && bad[4] {
		pairs = append(pairs, "« DeckLink Duo (2) » est réglé sur la paire « SDI 3 & SDI 4 »")
	}
	if len(pairs) == 0 {
		return ""
	}
	return "La carte semble regrouper ses connecteurs par paires (" + strings.Join(pairs, " ; ") + ") : la même image sort alors sur deux connecteurs. Cliquer « Quitter » (la carte doit être libre), ouvrir Desktop Video Setup, et choisir pour ce périphérique un seul connecteur dans « Connector Mapping » (« SDI 1 », « SDI 3 »), puis relancer RégieSim."
}

func (c *Caspar) generation() int { c.mu.Lock(); defer c.mu.Unlock(); return c.gen }

func (c *Caspar) Stop() {
	c.life.Lock()
	defer c.life.Unlock()
	c.stop()
	c.set("stopped", "CasparCG arrêté.")
}

func (c *Caspar) stop() {
	c.mu.Lock()
	c.gen++
	conn, cmd, exited := c.conn, c.cmd, c.exited
	c.conn, c.cmd = nil, nil
	c.outputs = nil
	c.mu.Unlock()
	if conn != nil {
		conn.SetWriteDeadline(time.Now().Add(time.Second))
		conn.Write([]byte("KILL\r\n"))
		time.Sleep(300 * time.Millisecond)
		conn.Close()
	}
	if cmd != nil && cmd.Process != nil && exited != nil {
		select {
		case <-exited:
		case <-time.After(5 * time.Second):
			cmd.Process.Kill()
			select {
			case <-exited:
			case <-time.After(2 * time.Second):
			}
		}
	}
}

// Reload : arrêt puis relance, sans relire les scénarios (changement de mode en cours d'émission).
func (c *Caspar) Reload() {
	c.life.Lock()
	defer c.life.Unlock()
	c.stop()
	time.Sleep(300 * time.Millisecond)
	c.start()
}

func (c *Caspar) Restart() {
	c.life.Lock()
	defer c.life.Unlock()
	c.stop()
	time.Sleep(500 * time.Millisecond)
	c.app.show.Rescan()
	c.start()
}

// ApplyOverlay : mire de barres + 1 kHz et identification des sources.
// Les pages caméra affichent elles-mêmes barres / identification ; ici on gère le canal média et le son.
func (c *Caspar) ApplyOverlay(ov Overlay) {
	base := fmt.Sprintf("http://127.0.0.1:%d", c.app.cfg.HTTPPort)
	if ov.Bars || ov.Ident {
		label := "M%C3%89DIA"
		if c.app.show != nil && c.app.show.IsFoot() {
			label = "CAM%204%20%E2%80%94%20Bord%20terrain" // pendant le football, la sortie 4 est une caméra
		}
		c.Do(fmt.Sprintf(`PLAY 4-12 [HTML] "%s/slate.html?bars=%d&label=%s"`, base, b2i(ov.Bars), label))
	} else {
		c.Do("STOP 4-12")
	}
	// Test des sorties : une couleur unie par canal, produite par CasparCG lui-même (sans page web ni 3D).
	colors := []string{"#FFD00000", "#FF00B000", "#FF0030D0", "#FFE0C000"} // rouge, vert, bleu, jaune
	for i := 1; i <= 4; i++ {
		if ov.Bars {
			c.Do(fmt.Sprintf(`PLAY %d-21 "SYSTEM/TONE1K" LOOP`, i))
		} else {
			c.Do(fmt.Sprintf("STOP %d-21", i))
		}
		if ov.Test {
			c.Do(fmt.Sprintf("PLAY %d-30 %s", i, colors[i-1]))
		} else {
			c.Do(fmt.Sprintf("STOP %d-30", i))
		}
	}
}

func b2i(b bool) int {
	if b {
		return 1
	}
	return 0
}

// Do envoie une commande AMCP sans attendre la réponse (file d'attente ordonnée).
func (c *Caspar) Do(cmd string) {
	select {
	case c.q <- job{cmd: cmd}:
	default:
		log.Println("[CasparCG] file de commandes pleine, commande ignorée : " + cmd)
	}
}

// Ask envoie une commande et renvoie la réponse ("" si CasparCG n'est pas connecté).
func (c *Caspar) Ask(cmd string) string {
	r := make(chan string, 1)
	c.q <- job{cmd: cmd, reply: r}
	return <-r
}

func (c *Caspar) worker() {
	for j := range c.q {
		resp := c.exchange(j.cmd)
		if j.reply != nil {
			j.reply <- resp
		}
	}
}

// exchange envoie une commande AMCP et lit sa réponse. Chaque commande porte un numéro de requête
// (REQ n ... -> RES n ...) : une réponse arrivée en retard ne peut donc pas être attribuée à une autre commande.
func (c *Caspar) exchange(cmd string) string {
	c.mu.Lock()
	conn, rd := c.conn, c.rd
	c.reqID++
	id := strconv.Itoa(c.reqID)
	c.mu.Unlock()
	if conn == nil {
		return ""
	}
	conn.SetDeadline(time.Now().Add(20 * time.Second))
	if _, err := conn.Write([]byte("REQ " + id + " " + cmd + "\r\n")); err != nil {
		return ""
	}
	prefix, line := "RES "+id+" ", ""
	for {
		l, err := rd.ReadString('\n')
		if err != nil {
			return ""
		}
		l = strings.TrimRight(l, "\r\n")
		if strings.HasPrefix(l, prefix) {
			line = l[len(prefix):]
			break
		}
		// autre chose : fin d'une réponse précédente, on l'ignore
	}
	out := line
	switch {
	case strings.HasPrefix(line, "201") && strings.HasPrefix(strings.ToUpper(cmd), "INFO "):
		// INFO <canal> renvoie un document XML sur plusieurs lignes, terminé par </channel>
		conn.SetDeadline(time.Now().Add(4 * time.Second))
		for {
			l2, err := rd.ReadString('\n')
			out += "\n" + strings.TrimRight(l2, "\r\n")
			if err != nil || strings.Contains(l2, "</channel>") {
				break
			}
		}
	case strings.HasPrefix(line, "201"):
		l2, _ := rd.ReadString('\n')
		out += "\n" + strings.TrimRight(l2, "\r\n")
	case strings.HasPrefix(line, "200"):
		for {
			l2, err := rd.ReadString('\n')
			l2 = strings.TrimRight(l2, "\r\n")
			if err != nil || l2 == "" {
				break
			}
			out += "\n" + l2
		}
	}
	if !strings.HasPrefix(line, "2") {
		c.note("Commande refusée : %s → %s", cmd, line)
	}
	return out
}
