package main

import (
	"fmt"
	"log"
	"math"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Surveillance de la fluidité.
//
// Deux mesures indépendantes sont combinées en une note de 0 à 10 :
//  1. les images réellement calculées chaque seconde par les 3 pages caméra, et la part arrivée en retard
//     (mesurées dans les pages jouées par CasparCG) ;
//  2. la vitesse des 4 canaux de CasparCG : un son muet tourne en boucle sur une couche cachée de chaque
//     canal, et l'on compare son avancement à l'horloge du PC. Un canal qui n'avance pas à 100 % ne
//     nourrit plus la carte SDI à temps : l'image saccade au mélangeur, quoi que fassent les pages.
// La note est affichée dans l'interface et consignée toutes les 10 secondes dans logs/performance.csv.

type Perf struct {
	Score   float64   `json:"score"` // -1 : pas de mesure
	Verdict string    `json:"verdict"`
	Detail  string    `json:"detail"`
	Target  int       `json:"target"`
	FPS     []int     `json:"fps"`
	Late    int       `json:"late"`
	Speed   []float64 `json:"speed"` // vitesse des canaux CasparCG en %, -1 si inconnue
}

func (a *App) perf() Perf {
	speed := a.caspar.Speeds()
	ncam := 3
	if a.show != nil && a.show.IsFoot() {
		ncam = 4 // football : la sortie 4 est une caméra 3D de plus
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	cur := a.tierLocked()
	div := tierDiv(cur)
	p := Perf{Score: -1, Target: a.expectedFPS() / div, Speed: speed, Verdict: "pas de mesure", Detail: "Les mesures apparaissent quand CasparCG joue les caméras."}
	now := time.Now()
	min, n := 1000, 0
	for id := 1; id <= ncam; id++ {
		c, ok := a.render.reps[id]
		if !ok || now.Sub(c.at) > 6*time.Second || c.tier != cur {
			continue
		}
		n++
		p.FPS = append(p.FPS, c.fps)
		if c.fps < min {
			min = c.fps
		}
		if c.long > p.Late {
			p.Late = c.long
		}
	}
	minSpeed := 100.0
	for _, s := range speed {
		if s >= 0 && s < minSpeed {
			minSpeed = s
		}
	}
	if n == 0 {
		return p
	}
	ratio := math.Min(1, float64(min)/float64(p.Target))
	s := 10*ratio*ratio - math.Min(4, float64(p.Late)*0.2)
	var why []string
	if ratio < 0.96 || p.Late > 2 {
		why = append(why, fmt.Sprintf("le calcul des images ne suit pas (%d images/s pour %d attendues, %d %% en retard)", min, p.Target, p.Late))
	}
	if p.Late > 2 {
		s = math.Min(s, 7) // des images arrivent en retard : ce n'est plus « régulier »
	}
	// Mesurée sur 30 secondes, la vitesse d'un canal sain est de 100 % à 0,3 % près : en dessous de 99,5 %,
	// le canal perd des images (une image perdue par seconde donne 96 %).
	if minSpeed < 99.5 {
		k := minSpeed / 100
		s = math.Min(s, math.Min(7, 10*math.Pow(k, 8)))
		why = append(why, fmt.Sprintf("un canal de CasparCG ne tourne qu'à %.1f %% de la vitesse normale (il perd des images)", minSpeed))
	}
	if div == 2 {
		s = math.Min(s, 9) // régulier, mais 25 images/s au lieu de 50
	}
	p.Score = math.Round(math.Max(0, math.Min(10, s)))
	switch {
	case p.Score >= 9 && div == 2:
		p.Verdict = "fluide (25 images par seconde, régulières)"
	case p.Score >= 9:
		p.Verdict = "fluide (50 images par seconde)"
	case p.Score >= 7 && len(why) == 0:
		p.Verdict = "fluide"
	case p.Score >= 7:
		p.Verdict = "légers à-coups"
	case p.Score >= 4:
		p.Verdict = "saccadé"
	default:
		p.Verdict = "très saccadé"
	}
	p.Detail = strings.Join(why, " ; ")
	if p.Detail == "" {
		p.Detail = fmt.Sprintf("Les %d caméras et les canaux de CasparCG tiennent la cadence.", ncam) + " (La note ne voit pas ce qui se passe après CasparCG : pour les images perdues à la sortie de la carte, ouvrir Journal → Diagnostic CasparCG.)"
	}
	return p
}

// perfLoop consigne la note toutes les 10 secondes et signale dans la fenêtre noire les changements nets.
func (a *App) perfLoop() {
	last := -2.0
	for {
		select {
		case <-a.quit:
			return
		case <-time.After(10 * time.Second):
		}
		p := a.perf()
		if p.Score < 0 {
			continue
		}
		a.mu.Lock()
		tier, gpu, detail, people := a.tierLocked(), a.render.gpu, a.cfg.FootDetail, a.peopleLocked()
		a.mu.Unlock()
		sh := a.show.Snapshot()
		path := a.path("logs", "performance.csv")
		// un fichier écrit par la version 1.2 n'a pas les colonnes du football : on le met de côté
		if b, err := os.ReadFile(path); err == nil {
			switch head := strings.SplitN(string(b), "\n", 2)[0]; {
			case !strings.Contains(head, "scenario"):
				os.Rename(path, a.path("logs", "performance_v1.2.csv"))
			case !strings.Contains(head, "personnages"): // la 1.8 ajoute une colonne : l'ancien fichier est mis de côté
				os.Rename(path, a.path("logs", "performance_v1.7.csv"))
			}
		}
		_, err := os.Stat(path)
		f, e2 := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
		if e2 == nil {
			if err != nil {
				fmt.Fprintln(f, "heure;note;verdict;niveau;attendu;cam1;cam2;cam3;retard_pct;canal1_pct;canal2_pct;canal3_pct;canal4_pct;emission;carte_graphique;scenario;cam4;detail_stade;personnages")
			}
			cell := func(v []int, i int) string {
				if i < len(v) && v[i] >= 0 {
					return strconv.Itoa(v[i])
				}
				return ""
			}
			spd := func(i int) string {
				if i < len(p.Speed) && p.Speed[i] >= 0 {
					return strconv.FormatFloat(p.Speed[i], 'f', 1, 64)
				}
				return ""
			}
			det := ""
			if sh["kind"] == "foot" {
				det = strconv.Itoa(detail)
			}
			who := "" // personnages du plateau : réalistes ou simplifiés (sans objet pendant le football)
			if sh["kind"] != "foot" {
				who = map[string]string{"real": "réalistes", "simple": "simplifiés"}[people]
			}
			fmt.Fprintf(f, "%s;%.0f;%s;%d;%d;%s;%s;%s;%d;%s;%s;%s;%s;%v;%s;%v;%s;%s;%s\n", time.Now().Format("2006-01-02 15:04:05"), p.Score, p.Verdict, tier, p.Target,
				cell(p.FPS, 0), cell(p.FPS, 1), cell(p.FPS, 2), p.Late, spd(0), spd(1), spd(2), spd(3), sh["status"], strings.ReplaceAll(gpu, ";", ","), sh["scenario"], cell(p.FPS, 3), det, who)
			f.Close()
		}
		if math.Abs(p.Score-last) >= 2 || (last < 0) {
			log.Printf("Fluidité : %.0f/10 — %s. %s", p.Score, p.Verdict, p.Detail)
			last = p.Score
		}
	}
}

// ---------- vitesse des canaux CasparCG ----------

const silenceSecs = 20.0

var reLayerTime = regexp.MustCompile(`(?s)<layer_5>.*?<time>([0-9.eE+-]+)</time>`)

type speedSample struct {
	at    time.Time
	media float64
}

// Speeds renvoie la vitesse de chaque canal en % (-1 si inconnue).
func (c *Caspar) Speeds() []float64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]float64, 4)
	for i := range out {
		out[i] = -1
		if c.state == "ready" && c.speedOK[i] && time.Since(c.speedAt[i]) < 12*time.Second {
			out[i] = c.speed[i]
		}
	}
	return out
}

// probeLoop interroge CasparCG toutes les 3 secondes et mesure l'avancement du son muet de chaque canal.
func (c *Caspar) probeLoop() {
	var hist [4][]speedSample
	for {
		select {
		case <-c.app.quit:
			return
		case <-time.After(3 * time.Second):
		}
		c.mu.Lock()
		ready, gen := c.state == "ready", c.gen
		c.mu.Unlock()
		if !ready || gen != c.probeGen {
			hist = [4][]speedSample{}
			c.probeGen = gen
			if !ready {
				continue
			}
		}
		for ch := 0; ch < 4; ch++ {
			r := c.Ask(fmt.Sprintf("INFO %d", ch+1))
			at := time.Now()
			m := reLayerTime.FindStringSubmatch(r)
			if m == nil {
				continue
			}
			media, err := strconv.ParseFloat(m[1], 64)
			if err != nil {
				continue
			}
			// On mesure sur une fenêtre de 30 secondes (11 relevés) : l'incertitude d'un relevé (une image,
			// 40 ms) ne pèse alors que 0,15 %. Le son tourne en boucle : on cumule les avancées relevé après relevé.
			h := append(hist[ch], speedSample{at, media})
			if len(h) > 11 {
				h = h[len(h)-11:]
			}
			hist[ch] = h
			if len(h) < 8 {
				continue
			}
			adv := 0.0
			for k := 1; k < len(h); k++ {
				adv += math.Mod(h[k].media-h[k-1].media+2*silenceSecs, silenceSecs)
			}
			wall := h[len(h)-1].at.Sub(h[0].at).Seconds()
			if wall < 20 { // en dessous, l'incertitude dépasse le seuil d'alerte
				continue
			}
			c.mu.Lock()
			c.speed[ch], c.speedOK[ch], c.speedAt[ch] = math.Round(1000*adv/wall)/10, true, at
			c.mu.Unlock()
		}
	}
}
