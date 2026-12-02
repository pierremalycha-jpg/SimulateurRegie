package main

import (
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"math"
	"math/rand"
	"sort"
)

// Football : un match fictif est « tiré au sort » (graine aléatoire), simulé une fois ici, puis rejoué à
// l'identique par les 4 pages caméra et par l'interface : chaque page lit la même chronologie et calcule
// l'image de l'instant voulu. Le match n'est donc jamais le même d'un tirage à l'autre (buts, fautes,
// cartons, corners, hors-jeu, remplacements, penalty…), mais les 4 caméras montrent toujours la même action.
//
// Repère (mètres) : x le long du terrain (-52,5 à 52,5, but de gauche à but de droite vu des caméras),
// z en travers (-34 ligne de touche opposée, +34 ligne de touche côté caméras et bancs).
// L'équipe à domicile (0) attaque vers +x, l'équipe extérieure (1) vers -x.

const (
	pitchHL  = 52.5  // demi-longueur
	pitchHW  = 34.0  // demi-largeur
	goalHW   = 3.66  // demi-largeur du but
	goalH    = 2.44  // hauteur de la transversale
	boxDepth = 16.5  // surface de réparation
	boxHW    = 20.16 // demi-largeur de la surface
	simDT    = 0.1   // pas de simulation et d'échantillonnage (10 par seconde)
	footPre  = 66.0  // avant-match (s) : entrée des joueurs, alignement, puis coup d'envoi à t = 66 s
	walkOut  = 4.0   // les arbitres sortent du tunnel
	lineupT  = 37.0  // tout le monde est aligné face aux caméras
	disperse = 48.0  // fin de l'alignement : chacun rejoint sa place pour le coup d'envoi
	tunnelZ  = 40.5  // sortie du tunnel (côté tribune principale, au milieu)
	footPost = 10.0  // après le coup de sifflet final
	footID   = "FOOT"
	trackHid = -32768 // valeur sentinelle : personne hors champ (sur le banc)
)

// Indices des personnes suivies (pistes)
const (
	pRef    = 22 // arbitre
	pARNear = 23 // assistant côté caméras (moitié gauche)
	pARFar  = 24 // assistant côté opposé (moitié droite)
	pCoachH = 25
	pCoachA = 26
	pSubH   = 27 // remplaçant qui entrera (domicile)
	pSubA   = 28
	nTracks = 29
)

type FootTeam struct {
	Name   string `json:"name"`
	Short  string `json:"short"`
	Shirt  string `json:"shirt"`
	Shorts string `json:"shorts"`
	Socks  string `json:"socks"`
	Coach  string `json:"coach"`
}

type FootPerson struct {
	Team   int    `json:"team"` // 0 domicile, 1 extérieur, 2 arbitres
	Role   string `json:"role"` // gk def mid fwd ref ar coach sub
	Num    int    `json:"num"`
	Name   string `json:"name"`
	Shirt  string `json:"shirt"`
	Shorts string `json:"shorts"`
	Socks  string `json:"socks"`
	Sleeve string `json:"sleeve"` // avant-bras (peau, ou veste pour les entraîneurs)
	Legs   string `json:"legs"`   // cuisses (peau, ou pantalon)
	Skin   string `json:"skin"`
	Hair   string `json:"hair"`
	HairK  int    `json:"hairk"` // 0 court, 1 ras, 2 volumineux
}

// BallSeg : ballon en vol (passe, tir, centre, dégagement) entre deux instants ; calcul exact entre deux
// échantillons. En dehors des vols, la position du ballon est donnée par la piste échantillonnée.
type BallSeg struct {
	T0   float64 `json:"t0"`
	T1   float64 `json:"t1"`
	X0   float64 `json:"x0"`
	Z0   float64 `json:"z0"`
	X1   float64 `json:"x1"`
	Z1   float64 `json:"z1"`
	H0   float64 `json:"h0"`
	H1   float64 `json:"h1"`
	Peak float64 `json:"pk"` // flèche de la trajectoire
	Ease float64 `json:"e"`  // ralentissement (0 : vitesse constante, jusqu'à 1 : ballon qui freine)
}

// Act : geste particulier d'une personne (frappe, plongeon, célébration, carton…).
type Act struct {
	T   float64 `json:"t"`
	D   float64 `json:"d"`
	Who int     `json:"w"`
	K   string  `json:"k"`
	Dir float64 `json:"dir,omitempty"`
}

type FootEvent struct {
	T       float64 `json:"t"`
	K       string  `json:"k"` // kickoff goal shot save wide foul yellow penalty corner offside sub end throw goalkick
	Team    int     `json:"team"`
	Who     int     `json:"who"`
	Who2    int     `json:"who2"`
	X       float64 `json:"x"`
	Z       float64 `json:"z"`
	Text    string  `json:"text"`
	Restart float64 `json:"restart,omitempty"` // reprise du jeu après l'arrêt
	Big     bool    `json:"big,omitempty"`     // action marquante (affichée dans le fil du match)
}

// Replay : ralenti joué sur la CAM 3, de l'instant (temps d'émission) Start pendant Dur secondes ;
// il montre l'action de Src0 à Src0 + Dur*Rate.
type Replay struct {
	Start float64 `json:"start"`
	Dur   float64 `json:"dur"`
	Hold0 float64 `json:"hold0"` // image figée au début (le temps de l'enchaînement au mélangeur)
	Hold1 float64 `json:"hold1"` // image figée à la fin
	Src0  float64 `json:"src0"`
	Rate  float64 `json:"rate"`
	K     string  `json:"k"`     // goal | foul | chance | offside
	Angle string  `json:"angle"` // goal (derrière le but) | side (bord terrain)
	Side  float64 `json:"side"`  // but concerné : -1 gauche, +1 droite
	Who   int     `json:"who"`
	Title string  `json:"title"`
}

// Cue : ce que cadre la CAM 4 (bord terrain / banc) à partir de l'instant T.
type Cue struct {
	T    float64 `json:"t"`
	Who  int     `json:"who"`         // personne suivie (-1 : point fixe)
	X    float64 `json:"x,omitempty"` // point fixe
	Z    float64 `json:"z,omitempty"`
	FH   float64 `json:"fh"` // hauteur de cadre visée (m)
	What string  `json:"what"`
}

type Seat struct {
	Team int     `json:"team"`
	X    float64 `json:"x"`
	Z    float64 `json:"z"`
	P    int     `json:"p"` // apparence (indice dans BenchLook)
}

type Match struct {
	Seed    int64        `json:"seed"`
	Pre     float64      `json:"pre"`
	LineupT float64      `json:"lineup"`   // début de l'alignement face aux caméras
	Disp    float64      `json:"disperse"` // fin de l'alignement
	Length  float64      `json:"length"`
	End     float64      `json:"end"` // coup de sifflet final (temps d'émission)
	Dur     float64      `json:"dur"`
	Hz      int          `json:"hz"`
	Frames  int          `json:"frames"`
	Teams   [2]FootTeam  `json:"teams"`
	People  []FootPerson `json:"people"`
	Bench   []Seat       `json:"bench"`
	Looks   []FootPerson `json:"looks"`  // apparence des remplaçants assis
	Tracks  string       `json:"tracks"` // base64 : int16 LE, x et z en cm, image par image, personne par personne
	BallTr  string       `json:"balltr"` // base64 : int16 LE, x, z, hauteur en cm
	Flights []BallSeg    `json:"flights"`
	Acts    []Act        `json:"acts"`
	Events  []FootEvent  `json:"events"`
	Replays []Replay     `json:"replays"`
	Cam4    []Cue        `json:"cam4"`
	Calls   []Call       `json:"calls"` // commentaires (vide si le dossier medias/COMMENTAIRE manque)
	Score   [2]int       `json:"score"`
	Tries   int          `json:"tries"`

	trX, trZ [][]float64 // pistes en mètres (pour les vérifications côté serveur)
	ballX    []float64
	ballZ    []float64
	ballY    []float64
}

var footTeams = [2]FootTeam{
	{Name: "Olympique Plein Cadre", Short: "OPC", Shirt: "#1f4fb5", Shorts: "#f2f2f2", Socks: "#1f4fb5", Coach: "R. Vasseur"},
	{Name: "AS Contre-Champ", Short: "ACC", Shirt: "#ee6a1c", Shorts: "#2a2a2a", Socks: "#ee6a1c", Coach: "M. Ferrand"},
}

var footNames = []string{"Martin", "Leroy", "Moreau", "Girard", "Bonnet", "Dupuis", "Lambert", "Fontaine", "Rousseau", "Vincent",
	"Muller", "Lefèvre", "Faure", "André", "Mercier", "Blanc", "Guérin", "Boyer", "Garnier", "Chevalier", "François", "Legrand",
	"Gauthier", "Garcia", "Perrin", "Robin", "Clément", "Morin", "Nicolas", "Henry", "Roussel", "Mathieu", "Gautier", "Masson",
	"Marchand", "Duval", "Denis", "Dumont", "Marie", "Lemaire", "Noël", "Meyer", "Dufour", "Meunier", "Brun", "Blanchard",
	"Giraud", "Joly", "Rivière", "Lucas", "Brunet", "Gaillard", "Barbier", "Arnaud", "Martinez", "Gérard", "Roche", "Renard",
	"Schmitt", "Roy", "Leroux", "Colin", "Vidal", "Caron", "Picard", "Roger", "Fabre", "Aubert", "Lemoine", "Renaud", "Dumas",
	"Lacroix", "Olivier", "Philippe", "Bourgeois", "Pierre", "Benoît", "Rey", "Leclerc", "Payet", "Rolland", "Leclercq",
	"Guillaume", "Lecomte", "Lopez", "Jean", "Dupuy", "Guillot", "Hubert", "Berger", "Carpentier", "Sanchez", "Diallo", "Traoré",
	"Camara", "Koné", "Mendy", "Sissoko", "Benali", "Haddad", "Nguyen", "Da Silva", "Ferreira", "Costa"}

var skinTones = []string{"#f1c9a5", "#e8b48e", "#d9a07a", "#c68a5f", "#a86f48", "#8d5a3b", "#6e4329", "#53321f"}
var hairTones = []string{"#1c1512", "#2b1d14", "#3f2a1b", "#5a3b22", "#7a5634", "#b08a55", "#d2b37a", "#8a3b1c"}

// formation 4-4-2 (repère de l'équipe : attaque vers +x, but à -52,5) : positions de jeu
var shape442 = [11][2]float64{
	{-50, 0},
	{-36, 24}, {-38, 9}, {-38, -9}, {-36, -24},
	{-21, 24}, {-22, 8}, {-22, -8}, {-21, -24},
	{-7, 8}, {-6, -7},
}

// positions au coup d'envoi (chaque équipe dans sa moitié)
var kickoff442 = [11][2]float64{
	{-50, 0},
	{-34, 22}, {-36, 8}, {-36, -8}, {-34, -22},
	{-17, 22}, {-18, 7}, {-18, -7}, {-17, -22},
	{-3, 9}, {-3, -9},
}

var roleOf = [11]string{"gk", "def", "def", "def", "def", "mid", "mid", "mid", "mid", "fwd", "fwd"}

// ---------- vecteurs ----------

type vec struct{ X, Z float64 }

func (a vec) add(b vec) vec      { return vec{a.X + b.X, a.Z + b.Z} }
func (a vec) sub(b vec) vec      { return vec{a.X - b.X, a.Z - b.Z} }
func (a vec) mul(k float64) vec  { return vec{a.X * k, a.Z * k} }
func (a vec) len() float64       { return math.Hypot(a.X, a.Z) }
func (a vec) dist(b vec) float64 { return math.Hypot(a.X-b.X, a.Z-b.Z) }
func (a vec) norm() vec {
	l := a.len()
	if l < 1e-9 {
		return vec{}
	}
	return vec{a.X / l, a.Z / l}
}
func lerpV(a, b vec, u float64) vec { return vec{a.X + (b.X-a.X)*u, a.Z + (b.Z-a.Z)*u} }

// distance d'un point p au segment [a, b], et position relative (0..1) du point le plus proche
func segDist(p, a, b vec) (float64, float64) {
	ab := b.sub(a)
	l2 := ab.X*ab.X + ab.Z*ab.Z
	if l2 < 1e-9 {
		return p.dist(a), 0
	}
	u := clamp(((p.X-a.X)*ab.X+(p.Z-a.Z)*ab.Z)/l2, 0, 1)
	return p.dist(lerpV(a, b, u)), u
}

// easeFlight : avancement d'un ballon qui ralentit (k = 0 : vitesse constante)
func easeFlight(u, k float64) float64 { return u * (2 - k*u) / (2 - k) }

func (f *BallSeg) at(t float64) (vec, float64) {
	u := 1.0
	if f.T1 > f.T0 {
		u = clamp((t-f.T0)/(f.T1-f.T0), 0, 1)
	}
	e := easeFlight(u, f.Ease)
	p := vec{f.X0 + (f.X1-f.X0)*e, f.Z0 + (f.Z1-f.Z0)*e}
	return p, f.H0 + (f.H1-f.H0)*u + 4*f.Peak*u*(1-u)
}

// ---------- génération ----------

// footParams : réglages du tirage selon la durée du match
type footParams struct {
	goalsMin, goalsMax, shotsMin, foulsMin, stopsMin int
}

func paramsFor(length float64) footParams {
	min := length / 60
	return footParams{
		goalsMin: 1, goalsMax: 1 + int(math.Ceil(min/4)),
		shotsMin: 2 + int(min/2.5), foulsMin: 1 + int(min/5), stopsMin: 2 + int(min/1.5),
	}
}

// GenerateMatch tire un match de length secondes de jeu. Plusieurs simulations sont essayées (de façon
// reproductible à partir de la graine) jusqu'à obtenir un match « exploitable » : assez de buts, de tirs,
// de fautes et d'arrêts de jeu pour l'exercice, sans tomber dans la fête foraine.
func GenerateMatch(seed int64, length float64) *Match {
	length = clamp(length, 120, 1200)
	p := paramsFor(length)
	var best *Match
	bestScore := -1e9
	for try := 0; try < 40; try++ {
		m := simulate(seed*7919+int64(try)*104729, length, try)
		m.Seed, m.Tries = seed, try+1
		sc := m.quality(p)
		if sc > bestScore {
			best, bestScore = m, sc
		}
		if sc >= 0 {
			break
		}
	}
	best.finish()
	return best
}

// quality : 0 ou plus si le match respecte toutes les contraintes, négatif sinon (plus c'est bas, pire c'est).
func (m *Match) quality(p footParams) float64 {
	goals, shots, fouls, stops := 0, 0, 0, 0
	for _, e := range m.Events {
		switch e.K {
		case "goal":
			goals++
		case "shot", "goalshot", "wide", "blocked":
			shots++
		case "foul", "penalty":
			fouls++
		}
		if e.Restart > 0 {
			stops++
		}
	}
	s := 0.0
	if goals < p.goalsMin {
		s -= float64(p.goalsMin-goals) * 10
	}
	if goals > p.goalsMax {
		s -= float64(goals-p.goalsMax) * 10
	}
	if shots < p.shotsMin {
		s -= float64(p.shotsMin - shots)
	}
	if fouls < p.foulsMin {
		s -= float64(p.foulsMin - fouls)
	}
	if stops < p.stopsMin {
		s -= float64(p.stopsMin - stops)
	}
	return s
}

// ---------- simulation ----------

type stopState struct {
	kind   string
	team   int // équipe qui reprend le jeu
	spot   vec
	taker  int
	until  float64 // pas de reprise avant cet instant
	ballAt float64 // le ballon réapparaît (posé) à cet instant
	then   func()
	ev     []int   // événements dont on notera l'heure de reprise
	sub    bool    // un remplacement a lieu pendant cet arrêt
	hideAt float64 // le ballon disparaît (ramassé hors du terrain) à cet instant (0 : jamais)
}

type sim struct {
	r   *rand.Rand
	m   *Match
	t   float64
	end float64

	pos, vel []vec
	tgt      []vec
	spd      []float64
	hidden   []bool
	lineup   [2][11]int // personne qui tient chaque poste
	noise    [][2]float64

	ball   vec
	ballY  float64
	fl     *BallSeg
	onLand func()
	owner  int // joueur qui conduit le ballon (-1)
	holder int // gardien qui tient le ballon (-1)
	poss   int // équipe en possession
	recv   int // joueur qui doit recevoir le ballon en vol (-1)
	recvAt vec
	loose  bool
	looseP vec

	decideAt  float64
	pressT    float64
	phase     string // pre | play | stop | end
	st        *stopState
	celebrate struct {
		on     bool
		team   int
		scorer int
		until  float64
	}
	subAt    [2]float64 // instant à partir duquel le remplacement peut avoir lieu (0 : déjà fait)
	subOut   [2]int     // joueur remplacé en cours de sortie (-1)
	subPhase [2]int     // 0 rien, 1 en cours, 2 fait
	leaving  []bool
	intens   float64 // agressivité offensive de ce tirage
	koTeam   int     // équipe qui donne le coup d'envoi
	frames   int
	trX, trZ [][]float64
	bX, bZ   []float64
	bY       []float64
}

func teamOf(i int) int {
	switch {
	case i < 11:
		return 0
	case i < 22:
		return 1
	case i == pCoachH || i == pSubH:
		return 0
	case i == pCoachA || i == pSubA:
		return 1
	}
	return 2
}

func dirOf(team int) float64 {
	if team == 0 {
		return 1
	}
	return -1
}

var debugHook func(s *sim)

func simulate(seed int64, length float64, try int) *Match {
	r := rand.New(rand.NewSource(seed))
	m := &Match{Pre: footPre, LineupT: lineupT, Disp: disperse, Length: length, Hz: int(math.Round(1 / simDT)), Teams: footTeams}
	m.End = m.Pre + length
	m.Dur = m.End + footPost
	s := &sim{r: r, m: m, end: m.End, owner: -1, holder: -1, recv: -1, phase: "pre", poss: -1}
	s.intens = 0.85 + r.Float64()*0.35 + float64(try%5)*0.04
	s.koTeam = r.Intn(2)
	s.people()
	n := nTracks
	s.pos, s.vel, s.tgt, s.spd = make([]vec, n), make([]vec, n), make([]vec, n), make([]float64, n)
	s.hidden, s.leaving = make([]bool, n), make([]bool, n)
	s.noise = make([][2]float64, n)
	for i := range s.noise {
		s.noise[i] = [2]float64{r.Float64() * 6.28, r.Float64() * 6.28}
	}
	for k := 0; k < 2; k++ {
		for j := 0; j < 11; j++ {
			s.lineup[k][j] = k*11 + j
		}
		s.subOut[k] = -1
		s.subAt[k] = m.Pre + length*(0.4+r.Float64()*0.4)
	}
	if length < 300 { // match court : un seul remplacement, au hasard
		s.subAt[r.Intn(2)] = 1e9
	}
	// placement initial : joueurs et arbitres dans le tunnel (invisibles), entraîneurs et remplaçant dehors
	s.kickoffTargets(s.koTeam)
	for i := 0; i < n; i++ {
		s.pos[i] = s.tgt[i]
		if i <= pARFar {
			s.pos[i] = vec{0, tunnelZ + 1}
			s.hidden[i] = true
		}
	}
	s.ball = vec{0, 10}
	s.ballY = -1
	// marge : le coup de sifflet final attend la fin d'un arrêt de jeu en cours
	s.frames = int(math.Ceil((m.Dur+45)/simDT)) + 1
	s.trX, s.trZ = make([][]float64, n), make([][]float64, n)
	for i := range s.trX {
		s.trX[i] = make([]float64, s.frames)
		s.trZ[i] = make([]float64, s.frames)
	}
	s.bX, s.bZ, s.bY = make([]float64, s.frames), make([]float64, s.frames), make([]float64, s.frames)
	for k := 0; k < s.frames; k++ {
		s.t = float64(k) * simDT
		s.step()
		if debugHook != nil {
			debugHook(s)
		}
		s.record(k)
	}
	m.Frames = s.frames
	m.trX, m.trZ, m.ballX, m.ballZ, m.ballY = s.trX, s.trZ, s.bX, s.bZ, s.bY
	sort.SliceStable(m.Events, func(i, j int) bool { return m.Events[i].T < m.Events[j].T })
	sort.SliceStable(m.Acts, func(i, j int) bool { return m.Acts[i].T < m.Acts[j].T })
	return m
}

// people : composition des équipes, arbitres, entraîneurs, remplaçants
func (s *sim) people() {
	r := s.r
	used := map[string]bool{}
	name := func() string {
		for {
			n := footNames[r.Intn(len(footNames))]
			if !used[n] {
				used[n] = true
				return string("ABCDEFGHIJKLMNOPRSTVY"[r.Intn(21)]) + ". " + n
			}
		}
	}
	look := func(p *FootPerson) {
		p.Skin = skinTones[r.Intn(len(skinTones))]
		p.Hair = hairTones[r.Intn(len(hairTones))]
		p.HairK = r.Intn(3)
		p.Sleeve, p.Legs = p.Skin, p.Skin
	}
	gk := [2][3]string{{"#2bb673", "#1d1d1d", "#2bb673"}, {"#7d3cff", "#7d3cff", "#1d1d1d"}}
	s.m.People = make([]FootPerson, nTracks)
	for k := 0; k < 2; k++ {
		tm := footTeams[k]
		nums := r.Perm(20)
		for j := 0; j < 11; j++ {
			p := &s.m.People[k*11+j]
			p.Team, p.Role, p.Name = k, roleOf[j], name()
			if j == 0 {
				p.Num = 1
				p.Shirt, p.Shorts, p.Socks = gk[k][0], gk[k][1], gk[k][2]
			} else {
				p.Num = 2 + nums[j]
				p.Shirt, p.Shorts, p.Socks = tm.Shirt, tm.Shorts, tm.Socks
			}
			look(p)
		}
		sub := &s.m.People[pSubH+k]
		sub.Team, sub.Role, sub.Name, sub.Num = k, "sub", name(), 22+r.Intn(10)
		sub.Shirt, sub.Shorts, sub.Socks = tm.Shirt, tm.Shorts, tm.Socks
		look(sub)
		coach := &s.m.People[pCoachH+k]
		coach.Team, coach.Role, coach.Name = k, "coach", tm.Coach
		look(coach)
		coach.Shirt, coach.Shorts, coach.Socks, coach.Sleeve, coach.Legs = []string{"#20242c", "#3a3f4a"}[k], "#1b1e24", "#111111", []string{"#20242c", "#3a3f4a"}[k], "#1b1e24"
		// banc : 5 remplaçants assis (en survêtement aux couleurs du club)
		for b := 0; b < 5; b++ {
			lp := FootPerson{Team: k, Role: "bench", Shirt: tm.Shirt, Shorts: "#1b1e24", Socks: "#1b1e24"}
			look(&lp)
			lp.Sleeve, lp.Legs = tm.Shirt, "#1b1e24"
			s.m.Looks = append(s.m.Looks, lp)
			s.m.Bench = append(s.m.Bench, Seat{Team: k, X: -dirOf(k)*10 + float64(b-2)*0.75, Z: 38.6, P: len(s.m.Looks) - 1})
		}
	}
	ref := [3]string{"#151515", "#151515", "#151515"}
	for i, role := range map[int]string{pRef: "ref", pARNear: "ar", pARFar: "ar"} {
		p := &s.m.People[i]
		p.Team, p.Role, p.Name = 2, role, name()
		p.Shirt, p.Shorts, p.Socks = ref[0], ref[1], ref[2]
		look(p)
	}
	s.m.People[pRef].Shirt = "#e3f23a" // maillot jaune fluo : se distingue des deux équipes
	s.m.People[pARNear].Shirt, s.m.People[pARFar].Shirt = "#e3f23a", "#e3f23a"
}

func (s *sim) ev(k string, team, who, who2 int, p vec, text string, big bool) int {
	s.m.Events = append(s.m.Events, FootEvent{T: round2(s.t), K: k, Team: team, Who: who, Who2: who2, X: round2(p.X), Z: round2(p.Z), Text: text, Big: big})
	return len(s.m.Events) - 1
}

func (s *sim) act(who int, k string, t, d, dir float64) {
	s.m.Acts = append(s.m.Acts, Act{T: round2(t), D: round2(d), Who: who, K: k, Dir: round2(dir)})
}

func round2(v float64) float64 { return math.Round(v*100) / 100 }

func (s *sim) pname(i int) string {
	p := s.m.People[i]
	return fmt.Sprintf("n° %d %s (%s)", p.Num, p.Name, footTeams[teamOf(i)].Short)
}

// ---------- boucle ----------

func (s *sim) step() {
	if s.fl != nil && s.t >= s.fl.T1-1e-9 {
		land := s.onLand
		s.fl, s.onLand = nil, nil
		if land != nil {
			land()
		}
	}
	switch s.phase {
	case "pre":
		s.preMatch()
		if s.t >= s.m.Pre-1e-9 {
			st := s.startKickoff(s.koTeam, true)
			st.until = s.t
		}
	case "play":
		s.playLogic()
	case "stop":
		s.stopLogic()
	}
	if s.phase != "end" && s.t >= s.end+40 {
		s.finalWhistle()
	}
	s.targets()
	s.move()
	s.updateBall()
}

func (s *sim) record(k int) {
	for i := 0; i < nTracks; i++ {
		if s.hidden[i] {
			s.trX[i][k], s.trZ[i][k] = math.NaN(), math.NaN()
			continue
		}
		s.trX[i][k], s.trZ[i][k] = s.pos[i].X, s.pos[i].Z
	}
	s.bX[k], s.bZ[k], s.bY[k] = s.ball.X, s.ball.Z, s.ballY
}

// ---------- jeu ----------

func (s *sim) playLogic() {
	if s.t >= s.end && s.fl == nil {
		s.finalWhistle()
		return
	}
	if s.loose && s.fl == nil {
		// premier joueur arrivé sur le ballon libre
		best, bd := -1, 0.9
		for i := 0; i < 22; i++ {
			if s.hidden[i] || s.leaving[i] {
				continue
			}
			if d := s.pos[i].dist(s.ball); d < bd {
				best, bd = i, d
			}
		}
		if best >= 0 {
			s.giveBall(best)
		}
		return
	}
	if s.holder >= 0 && s.t >= s.decideAt {
		s.keeperDistribute()
		return
	}
	c := s.owner
	if c < 0 || s.fl != nil {
		return
	}
	tm := teamOf(c)
	// pression adverse et tacles
	j, d := s.nearestOpp(c, s.ball)
	if d < 1.5 {
		s.pressT += simDT
		if s.pressT > 0.25 && s.r.Float64() < 0.13 {
			s.tackle(j, c)
			return
		}
	} else {
		s.pressT = 0
	}
	// ballon près d'une ligne : il faut s'en débarrasser
	if math.Abs(s.ball.Z) > pitchHW-1.2 || math.Abs(s.ball.X) > pitchHL-1.2 {
		s.decideAt = math.Min(s.decideAt, s.t)
	}
	dir := dirOf(tm)
	if s.t >= s.decideAt && d > 8 && s.ball.X*dir < pitchHL-20 && s.r.Float64() < 0.5 {
		s.decideAt = s.t + 0.5 // personne devant : il continue d'avancer
	}
	if s.t < s.decideAt {
		return
	}
	goal := vec{pitchHL * dir, 0}
	dg := s.ball.dist(goal)
	ang := math.Abs(math.Atan2(s.ball.Z, math.Abs(goal.X-s.ball.X)))
	pShoot := clamp((1.75-dg/18)*s.intens, 0, 0.92)
	if ang > 1.0 {
		pShoot *= 0.3
	}
	tx := s.ball.X * dir
	if j, d := s.nearestOpp(c, s.ball); tx < -25 && d < 3 && j >= 0 && s.r.Float64() < 0.5 {
		s.clearance(c) // défenseur pressé dans sa moitié : il dégage
		return
	}
	switch {
	case dg < 32 && s.r.Float64() < pShoot:
		s.shoot(c, false)
	case tx > 28 && math.Abs(s.ball.Z) > 15 && s.r.Float64() < 0.55:
		s.cross(c)
	default:
		s.pass(c)
	}
}

func (s *sim) nearestOpp(c int, p vec) (int, float64) {
	tm := teamOf(c)
	best, bd := -1, 1e9
	for _, i := range s.lineup[1-tm] {
		if s.hidden[i] || s.leaving[i] {
			continue
		}
		if d := s.pos[i].dist(p); d < bd {
			best, bd = i, d
		}
	}
	return best, bd
}

func (s *sim) giveBall(i int) {
	s.owner, s.holder, s.loose, s.recv = i, -1, false, -1
	s.poss = teamOf(i)
	s.pressT = 0
	s.decideAt = s.t + 0.6 + s.r.Float64()*1.8
	if roleOf[s.slot(i)] == "def" || roleOf[s.slot(i)] == "gk" {
		s.decideAt = s.t + 0.4 + s.r.Float64()*0.9
	}
}

func (s *sim) slot(i int) int {
	tm := teamOf(i)
	if tm > 1 {
		return 0
	}
	for j, k := range s.lineup[tm] {
		if k == i {
			return j
		}
	}
	return 0
}

// kick : le ballon part de sa position actuelle vers to.
func (s *sim) kick(who int, to vec, speed, h1, peak, ease float64, land func()) {
	d := s.ball.dist(to)
	dur := math.Max(0.25, d/speed)
	dur = math.Round(dur/simDT) * simDT // le vol se termine sur un pas de simulation
	if dur < simDT {
		dur = simDT
	}
	s.fl = &BallSeg{T0: round2(s.t), T1: round2(s.t + dur), X0: s.ball.X, Z0: s.ball.Z, X1: to.X, Z1: to.Z, H0: s.ballY, H1: h1, Peak: peak, Ease: ease}
	s.m.Flights = append(s.m.Flights, *s.fl)
	s.onLand = land
	if who >= 0 {
		k := "kick"
		if s.ballY > 1.3 {
			k = "head"
		}
		s.act(who, k, s.t-0.12, 0.45, 0)
	}
	s.owner, s.holder, s.loose = -1, -1, false
}

func (s *sim) pass(c int) {
	tm := teamOf(c)
	dir := dirOf(tm)
	best, bs := -1, -1e9
	var bestLane float64
	for _, j := range s.lineup[tm] {
		if j == c || s.hidden[j] || s.leaving[j] {
			continue
		}
		d := s.pos[j].dist(s.ball)
		if d < 6 || d > 48 {
			continue
		}
		if roleOf[s.slot(j)] == "gk" && s.ball.X*dir > -25 {
			continue
		}
		gain := (s.pos[j].X - s.ball.X) * dir
		_, open := s.nearestOpp(j, s.pos[j])
		lane := 9.0
		for _, o := range s.lineup[1-tm] {
			if l, u := segDist(s.pos[o], s.ball, s.pos[j]); u > 0.08 && l < lane {
				lane = l
			}
		}
		sc := 0.22*gain + 0.2*math.Min(open, 10) + 0.3*math.Min(lane, 5) - 0.025*math.Abs(d-18) + s.r.Float64()*1.8
		if gain < -3 {
			sc -= 1.2 // on ne joue en retrait que faute de mieux
		}
		if sc > bs {
			best, bs, bestLane = j, sc, lane
		}
	}
	if best < 0 { // personne de disponible : dégagement devant
		s.clearance(c)
		return
	}
	j := best
	lead := s.vel[j].mul(0.9)
	if lead.len() > 4 {
		lead = lead.norm().mul(4)
	}
	through := false
	if roleOf[s.slot(j)] == "fwd" && s.pos[j].X*dir > -5 && s.r.Float64() < 0.4 {
		// passe en profondeur, dans le dos de la défense
		lead = vec{dir * (6 + s.r.Float64()*6), (s.r.Float64() - 0.5) * 4}
		through = true
	}
	to := s.inside(s.pos[j].add(lead), 0.5)
	if to.X*dir > pitchHL-7 {
		to.X = (pitchHL - 7) * dir
	}
	d := s.ball.dist(to)
	ground := bestLane > 2.2 && d < 30
	// passe ratée
	if s.r.Float64() < 0.09 {
		to = to.add(vec{(s.r.Float64() - 0.5) * 16, (s.r.Float64() - 0.5) * 18})
	}
	// hors-jeu ?
	off := false
	if roleOf[s.slot(j)] == "fwd" || roleOf[s.slot(j)] == "mid" {
		line := s.offsideLine(1 - tm)
		jx := s.pos[j].X * dir
		if jx > 0 && jx > line+0.5 && jx > s.ball.X*dir && s.r.Float64() < 0.85 {
			off = true
		}
	}
	// interception
	icp, ipt := -1, vec{}
	pInt := 0.06
	switch {
	case bestLane < 1.2:
		pInt = 0.6
	case bestLane < 2.5:
		pInt = 0.3
	}
	if through {
		pInt += 0.1
	}
	if !ground {
		pInt *= 0.6
	}
	if s.r.Float64() < pInt {
		bl := 1e9
		for _, o := range s.lineup[1-tm] {
			if l, u := segDist(s.pos[o], s.ball, to); u > 0.15 && u < 0.95 && l < bl {
				bl, icp = l, o
				ipt = lerpV(s.ball, to, u)
			}
		}
		if bl > 5 {
			icp = -1
		}
	}
	speed, peak, h1, ease := 15+s.r.Float64()*4, 0.0, 0.11, 0.45
	if !ground {
		speed, peak, h1, ease = 17+s.r.Float64()*4, 2.5+d*0.12, 0.6, 0.1
	}
	if icp >= 0 {
		to = ipt
	}
	s.recv, s.recvAt = j, to
	if icp >= 0 {
		s.recv = icp
	}
	from := c
	s.kick(c, to, speed, h1, peak, ease, func() {
		s.recv = -1
		switch {
		case icp >= 0:
			s.ballY = 0.11
			s.giveBall(icp)
		case off:
			s.offside(from, j, to)
		default:
			s.receive(j, to)
		}
	})
}

// receive : arrivée d'une passe (ou d'un ballon long) au point p, destinée au joueur j.
func (s *sim) receive(j int, p vec) {
	s.ballY = 0.11
	if s.outOfPlay(p) {
		s.ballOut(p, s.poss)
		return
	}
	if j >= 0 && s.pos[j].dist(p) < 2.5 && s.r.Float64() < 0.93 {
		s.giveBall(j)
		return
	}
	s.looseBall(p.add(vec{(s.r.Float64() - 0.5) * 6, (s.r.Float64() - 0.5) * 6}))
}

func (s *sim) looseBall(p vec) {
	p = s.inside(p, -2)
	if s.outOfPlay(p) {
		s.kick(-1, p, 8, 0.11, 0, 0.6, func() { s.ballOut(p, s.poss) })
		return
	}
	s.kick(-1, p, 7, 0.11, 0, 0.7, func() {
		s.loose, s.looseP = true, s.ball
		s.owner = -1
	})
}

func (s *sim) outOfPlay(p vec) bool { return math.Abs(p.X) > pitchHL || math.Abs(p.Z) > pitchHW }

func (s *sim) inside(p vec, margin float64) vec {
	return vec{clamp(p.X, -pitchHL+margin, pitchHL-margin), clamp(p.Z, -pitchHW+margin, pitchHW-margin)}
}

// offsideLine : position (repère de l'équipe qui attaque) de l'avant-dernier défenseur de l'équipe def.
func (s *sim) offsideLine(def int) float64 {
	att := 1 - def
	dir := dirOf(att)
	var xs []float64
	for _, i := range s.lineup[def] {
		xs = append(xs, s.pos[i].X*dir)
	}
	sort.Float64s(xs)
	return xs[len(xs)-2]
}

func (s *sim) cross(c int) {
	tm := teamOf(c)
	dir := dirOf(tm)
	to := vec{(pitchHL - 6 - s.r.Float64()*7) * dir, (s.r.Float64() - 0.5) * 14}
	s.kick(c, to, 21, 1.6, 5+s.r.Float64()*3, 0.1, func() { s.contest(to, tm, true) })
	s.ev("cross", tm, c, -1, s.ball, "Centre de "+s.pname(c), false)
}

// contest : ballon aérien disputé au point p (centre, long ballon). attTeam : équipe qui a frappé.
func (s *sim) contest(p vec, attTeam int, box bool) {
	a, da := s.nearestOf(attTeam, p)
	d, dd := s.nearestOf(1-attTeam, p)
	gk := s.lineup[1-attTeam][0]
	if box && s.pos[gk].dist(p) < 7 && s.r.Float64() < 0.35 {
		s.ballY = 1.6
		s.act(gk, "catch", s.t-0.2, 0.8, 0)
		s.keeperHolds(gk)
		return
	}
	wa := 1 / (0.5 + da)
	wd := 1.15 / (0.5 + dd)
	if s.r.Float64() < wa/(wa+wd) && a >= 0 {
		s.act(a, "jump", s.t-0.3, 0.7, 0)
		if box {
			s.ballY = 2.0
			s.shoot(a, true)
			return
		}
		s.ballY = 0.11
		s.giveBall(a)
		return
	}
	if d >= 0 {
		s.act(d, "jump", s.t-0.3, 0.7, 0)
		s.ballY = 2.0
		s.clearance(d)
	}
}

func (s *sim) nearestOf(team int, p vec) (int, float64) {
	best, bd := -1, 1e9
	for _, i := range s.lineup[team] {
		if s.hidden[i] || s.leaving[i] || roleOf[s.slot(i)] == "gk" {
			continue
		}
		if d := s.pos[i].dist(p); d < bd {
			best, bd = i, d
		}
	}
	return best, bd
}

func (s *sim) clearance(c int) {
	tm := teamOf(c)
	dir := dirOf(tm)
	to := vec{s.ball.X + dir*(22+s.r.Float64()*20), (s.r.Float64() - 0.5) * 50}
	to = s.inside(to, -1)
	if s.r.Float64() < 0.3 {
		to.Z = math.Copysign(pitchHW+3, to.Z+0.01) // en touche
	}
	s.kick(c, to, 22, 0.11, 6+s.r.Float64()*6, 0.15, func() {
		if s.outOfPlay(to) {
			s.ballOut(to, tm)
			return
		}
		s.contest(to, tm, false)
	})
}

// shoot : frappe au but (header : de la tête, sur centre).
func (s *sim) shoot(c int, header bool) {
	tm := teamOf(c)
	dir := dirOf(tm)
	gx := pitchHL * dir
	dg := s.ball.dist(vec{gx, 0})
	pg := clamp(0.42-dg*0.016, 0.05, 0.34) * s.intens
	if header {
		pg *= 0.75
	}
	gk := s.lineup[1-tm][0]
	r := s.r.Float64()
	var outcome string
	switch {
	case r < pg:
		outcome = "goal"
	case r < pg+0.33:
		outcome = "save"
	case r < pg+0.33+0.14:
		outcome = "block"
	default:
		outcome = "wide"
	}
	speed := 24 + s.r.Float64()*6
	if header {
		speed = 15
	}
	evShot := s.ev("shot", tm, c, gk, s.ball, "Tir de "+s.pname(c), false)
	switch outcome {
	case "goal":
		z := (s.r.Float64()*2 - 1) * (goalHW - 0.35)
		h := 0.2 + s.r.Float64()*1.9
		to := vec{gx, z}
		// le gardien plonge, souvent du bon côté mais trop tard
		side := math.Copysign(1, z-s.pos[gk].Z)
		if s.r.Float64() < 0.35 {
			side = -side
		}
		s.act(gk, "dive", s.t+0.12, 1.6, side)
		s.m.Events[evShot].K = "goalshot"
		s.kick(c, to, speed, h, 0.4, 0, func() { s.goal(c, to, h) })
	case "save":
		z := (s.r.Float64()*2 - 1) * (goalHW - 0.6)
		h := 0.3 + s.r.Float64()*1.6
		to := vec{gx - dir*0.8, z}
		s.act(gk, "dive", s.t+0.08, 1.7, math.Copysign(1, z-s.pos[gk].Z))
		s.kick(c, to, speed, h, 0.3, 0, func() { s.save(c, gk, to) })
	case "block":
		d, _ := s.nearestOf(1-tm, lerpV(s.ball, vec{gx, 0}, 0.25))
		to := lerpV(s.ball, vec{gx, 0}, 0.2)
		if d >= 0 {
			to = s.pos[d]
		}
		s.kick(c, to, speed, 0.5, 0.2, 0, func() {
			s.m.Events[evShot].K = "blocked"
			if s.r.Float64() < 0.5 {
				// détourné en corner
				p := vec{gx + dir*1.5, math.Copysign(8+s.r.Float64()*15, s.ball.Z+0.01)}
				s.kick(-1, p, 14, 0.4, 1.0, 0.2, func() { s.ballOut(p, 1-tm) })
				return
			}
			s.looseBall(s.ball.add(vec{-dir * (4 + s.r.Float64()*8), (s.r.Float64() - 0.5) * 12}))
		})
	default:
		post := math.Copysign(goalHW+0.4+s.r.Float64()*4, s.r.Float64()-0.5)
		h := 0.3 + s.r.Float64()*1.5
		if s.r.Float64() < 0.35 { // au-dessus
			post = (s.r.Float64()*2 - 1) * goalHW
			h = goalH + 0.4 + s.r.Float64()*2
		}
		to := vec{gx + dir*3, post}
		near := math.Abs(post) < goalHW+1.3 || h < goalH+0.9 && math.Abs(post) < goalHW
		s.kick(c, to, speed, h, 0.6, 0, func() {
			s.m.Events[evShot].K = "wide"
			s.m.Events[evShot].Big = near
			s.m.Events[evShot].Text = "Tir non cadré de " + s.pname(c)
			if near {
				s.m.Events[evShot].Text = "Le tir de " + s.pname(c) + " frôle le poteau !"
			}
			s.ballOut(to, tm)
		})
	}
}

func (s *sim) goal(scorer int, at vec, h float64) {
	tm := teamOf(scorer)
	dir := dirOf(tm)
	s.m.Score[tm]++
	net := vec{(pitchHL + 1.6) * dir, at.Z * 0.85}
	s.kick(-1, net, 12, math.Min(h, 1.2)*0.6+0.11, 0, 0.3, func() { s.ballY = 0.11 })
	e := s.ev("goal", tm, scorer, -1, at, fmt.Sprintf("BUT ! %s — %d-%d", s.pname(scorer), s.m.Score[0], s.m.Score[1]), true)
	s.act(scorer, "celebrate", s.t+0.6, 9, 0)
	for _, j := range s.lineup[tm] {
		if j != scorer && roleOf[s.slot(j)] != "gk" {
			s.act(j, "celebrate", s.t+2.5+s.r.Float64()*2, 4, 0)
		}
	}
	s.act(pCoachH+tm, "joy", s.t+0.4, 4, 0)
	s.act(pCoachH+1-tm, "despair", s.t+0.8, 3.5, 0)
	s.celebrate.on, s.celebrate.team, s.celebrate.scorer, s.celebrate.until = true, tm, scorer, s.t+15+s.r.Float64()*3
	s.owner, s.holder, s.loose = -1, -1, false
	s.phase = "stop"
	st := &stopState{kind: "celebrate", team: 1 - tm, until: s.celebrate.until, ballAt: 1e9, hideAt: s.t + 7, ev: []int{e}}
	s.st = st
	st.then = func() {
		s.celebrate.on = false
		ko := s.startKickoff(1-tm, false)
		ko.ev = append(ko.ev, st.ev...) // l'heure de reprise du but est celle du coup d'envoi
	}
}

func (s *sim) save(shooter, gk int, at vec) {
	tm := teamOf(shooter)
	dir := dirOf(tm)
	if s.r.Float64() < 0.42 {
		s.ballY = 1.0
		e := s.ev("save", 1-tm, gk, shooter, at, "Arrêt de "+s.pname(gk)+" !", true)
		s.m.Events[e].Restart = 0
		s.keeperHolds(gk)
		return
	}
	s.ev("save", 1-tm, gk, shooter, at, "Parade de "+s.pname(gk)+" !", true)
	if s.r.Float64() < 0.55 { // en corner
		p := vec{(pitchHL + 2) * dir, math.Copysign(6+s.r.Float64()*10, at.Z+0.01)}
		s.kick(-1, p, 12, 0.5, 1.6, 0.2, func() { s.ballOut(p, 1-tm) })
		return
	}
	s.looseBall(vec{(pitchHL - 8 - s.r.Float64()*6) * dir, at.Z + (s.r.Float64()-0.5)*10})
}

func (s *sim) keeperHolds(gk int) {
	s.owner, s.loose, s.recv = -1, false, -1
	s.holder = gk
	s.poss = teamOf(gk)
	s.decideAt = s.t + 2.5 + s.r.Float64()*3
}

func (s *sim) keeperDistribute() {
	gk := s.holder
	tm := teamOf(gk)
	dir := dirOf(tm)
	if s.r.Float64() < 0.45 {
		// relance courte à la main vers un défenseur
		d := s.lineup[tm][1+s.r.Intn(4)]
		to := s.inside(s.pos[d], 1)
		s.act(gk, "throw", s.t-0.2, 0.6, 0)
		s.recv, s.recvAt = d, to
		s.kick(-1, to, 13, 0.11, 0.8, 0.3, func() { s.recv = -1; s.receive(d, to) })
		return
	}
	to := s.inside(vec{dir * (5 + s.r.Float64()*20), (s.r.Float64() - 0.5) * 40}, 3)
	s.kick(gk, to, 24, 0.11, 13+s.r.Float64()*5, 0.1, func() { s.contest(to, tm, false) })
}

func (s *sim) tackle(def, c int) {
	tm := teamOf(c)
	dir := dirOf(tm)
	inBox := s.ball.X*dir > pitchHL-boxDepth && math.Abs(s.ball.Z) < boxHW
	pFoul := 0.19
	if inBox {
		pFoul = 0.09
	}
	r := s.r.Float64()
	s.act(def, "tackle", s.t-0.1, 0.6, 0)
	switch {
	case r < pFoul:
		s.foul(def, c, inBox)
	case r < pFoul+0.15 && math.Abs(s.ball.Z) > 14:
		p := vec{s.ball.X + (s.r.Float64()-0.5)*6, math.Copysign(pitchHW+2, s.ball.Z)}
		s.kick(-1, p, 9, 0.3, 0.6, 0.4, func() { s.ballOut(p, 1-teamOf(def)) })
	default:
		s.giveBall(def)
		s.decideAt = s.t + 0.3 + s.r.Float64()*0.8
	}
}

// ---------- arrêts de jeu ----------

func (s *sim) whistle(text string) { s.act(pRef, "whistle", s.t, 0.8, 0) }

func (s *sim) beginStop(st *stopState) {
	s.phase, s.st = "stop", st
	s.owner, s.holder, s.loose, s.recv = -1, -1, false, -1
	// remplacement possible pendant cet arrêt
	for k := 0; k < 2; k++ {
		if s.subPhase[k] == 0 && s.t >= s.subAt[k] && s.t < s.end-25 && st.kind != "penalty" {
			s.startSub(k)
			st.until += 12
			st.sub = true
		}
	}
}

func (s *sim) foul(def, victim int, inBox bool) {
	tm := teamOf(victim)
	at := s.ball
	s.whistle("faute")
	s.act(victim, "fall", s.t, 2.4+s.r.Float64(), 0)
	if inBox {
		e := s.ev("penalty", tm, victim, def, at, "Penalty ! Faute de "+s.pname(def)+" sur "+s.pname(victim), true)
		s.penalty(tm, e)
		if s.r.Float64() < 0.5 {
			s.card(def, e)
		}
		return
	}
	e := s.ev("foul", tm, victim, def, at, "Faute de "+s.pname(def)+" sur "+s.pname(victim), true)
	until := s.t + 10 + s.r.Float64()*6
	st := &stopState{kind: "free", team: tm, spot: at, taker: -1, until: until, ballAt: s.t + 1.5, ev: []int{e}}
	if s.r.Float64() < 0.3 {
		st.until += 7
		s.card(def, e)
	}
	st.then = func() { s.freeKick(st) }
	s.beginStop(st)
	if st.taker < 0 {
		st.taker = s.nearestTaker(tm, at, victim)
	}
}

func (s *sim) card(who, foulEv int) {
	t := s.t + 4.5 + s.r.Float64()*1.5
	s.act(pRef, "card", t, 2.2, 0)
	e := FootEvent{T: round2(t), K: "yellow", Team: teamOf(who), Who: who, Who2: -1, X: s.pos[who].X, Z: s.pos[who].Z,
		Text: "Carton jaune pour " + s.pname(who), Big: true}
	s.m.Events = append(s.m.Events, e)
}

// nearestRole : joueur du poste donné le plus proche de p
func (s *sim) nearestRole(team int, p vec, role string) int {
	best, bd := s.lineup[team][5], 1e9
	for _, i := range s.lineup[team] {
		if roleOf[s.slot(i)] != role || s.leaving[i] {
			continue
		}
		if d := s.pos[i].dist(p); d < bd {
			best, bd = i, d
		}
	}
	return best
}

func (s *sim) nearestTaker(team int, p vec, not int) int {
	best, bd := -1, 1e9
	for _, i := range s.lineup[team] {
		if i == not || s.hidden[i] || s.leaving[i] || roleOf[s.slot(i)] == "gk" {
			continue
		}
		if d := s.pos[i].dist(p); d < bd {
			best, bd = i, d
		}
	}
	return best
}

func (s *sim) freeKick(st *stopState) {
	tm := st.team
	dir := dirOf(tm)
	s.ball, s.ballY = st.spot, 0.11
	dg := st.spot.dist(vec{pitchHL * dir, 0})
	s.giveBall(st.taker)
	s.phase = "play"
	if dg < 30 && math.Abs(st.spot.Z) < 20 && s.r.Float64() < 0.55 {
		s.shoot(st.taker, false)
		return
	}
	if st.spot.X*dir > 20 {
		s.cross(st.taker)
		return
	}
	s.pass(st.taker)
}

func (s *sim) penalty(team, ev int) {
	dir := dirOf(team)
	spot := vec{(pitchHL - 11) * dir, 0}
	taker := s.lineup[team][9+s.r.Intn(2)]
	st := &stopState{kind: "penalty", team: team, spot: spot, taker: taker, until: s.t + 20 + s.r.Float64()*6, ballAt: s.t + 4, hideAt: s.t + 1.5, ev: []int{ev}}
	st.then = func() {
		s.ball, s.ballY = spot, 0.11
		s.phase = "play"
		gk := s.lineup[1-team][0]
		r := s.r.Float64()
		z := (s.r.Float64()*2 - 1) * (goalHW - 0.5)
		h := 0.2 + s.r.Float64()*1.4
		e := s.ev("shot", team, taker, gk, spot, "Penalty tiré par "+s.pname(taker), true)
		side := math.Copysign(1, s.r.Float64()-0.5)
		s.act(gk, "dive", s.t+0.05, 1.7, side)
		switch {
		case r < 0.74:
			s.m.Events[e].K = "goalshot"
			to := vec{pitchHL * dir, z}
			s.kick(taker, to, 26, h, 0.2, 0, func() { s.goal(taker, to, h) })
		case r < 0.92:
			z = side * (1 + s.r.Float64()*2)
			to := vec{(pitchHL - 0.8) * dir, z}
			s.kick(taker, to, 22, h, 0.2, 0, func() { s.save(taker, gk, to) })
		default:
			to := vec{(pitchHL + 3) * dir, math.Copysign(goalHW+0.6+s.r.Float64()*2, z)}
			s.kick(taker, to, 25, h+0.4, 0.4, 0, func() {
				s.m.Events[e].K = "wide"
				s.m.Events[e].Text = "Penalty manqué par " + s.pname(taker) + " !"
				s.ballOut(to, team)
			})
		}
	}
	s.beginStop(st)
}

func (s *sim) offside(passer, recv int, at vec) {
	tm := teamOf(recv)
	def := 1 - tm
	ar := pARNear
	if at.X > 0 {
		ar = pARFar
	}
	s.act(ar, "flag", s.t-1.0, 3.5, 0)
	s.whistle("hors-jeu")
	e := s.ev("offside", tm, recv, passer, at, "Hors-jeu de "+s.pname(recv), true)
	st := &stopState{kind: "free", team: def, spot: s.inside(at, 1), taker: -1, until: s.t + 7 + s.r.Float64()*4, ballAt: s.t + 1.5, ev: []int{e}}
	st.then = func() { s.freeKick(st) }
	s.beginStop(st)
	st.taker = s.nearestTaker(def, st.spot, -1)
}

// ballOut : le ballon sort au point p ; last : équipe qui l'a touché en dernier.
func (s *sim) ballOut(p vec, last int) {
	s.ballY = 0.11
	if math.Abs(p.X) > pitchHL && math.Abs(p.Z) < pitchHW+2 {
		side := math.Copysign(1, p.X) // but concerné
		defTeam := 0
		if side < 0 {
			defTeam = 0 // but de gauche : défendu par l'équipe 0 (qui attaque vers +x)
		} else {
			defTeam = 1
		}
		if last == defTeam {
			// corner pour l'attaquant
			att := 1 - defTeam
			spot := vec{(pitchHL - 0.4) * side, math.Copysign(pitchHW-0.4, p.Z+0.01)}
			e := s.ev("corner", att, -1, -1, spot, "Corner pour "+footTeams[att].Name, true)
			st := &stopState{kind: "corner", team: att, spot: spot, until: s.t + 10 + s.r.Float64()*5, ballAt: s.t + 3, hideAt: s.t + 1, ev: []int{e}}
			s.beginStop(st)
			st.taker = s.nearestRole(att, spot, "mid")
			st.then = func() {
				s.ball, s.ballY = spot, 0.11
				s.phase = "play"
				s.giveBall(st.taker)
				s.cross(st.taker)
			}
			return
		}
		// sortie de but
		spot := vec{(pitchHL - 5.5) * side, math.Copysign(5, p.Z+0.01)}
		e := s.ev("goalkick", defTeam, -1, -1, spot, "Sortie de but", false)
		gk := s.lineup[defTeam][0]
		st := &stopState{kind: "goalkick", team: defTeam, spot: spot, taker: gk, until: s.t + 7 + s.r.Float64()*4, ballAt: s.t + 3, hideAt: s.t + 1, ev: []int{e}}
		st.then = func() {
			s.ball, s.ballY = spot, 0.11
			s.phase = "play"
			s.owner = -1
			s.holder = -1
			to := s.inside(vec{-side * (10 + s.r.Float64()*25), (s.r.Float64() - 0.5) * 40}, 3)
			s.kick(gk, to, 25, 0.11, 14+s.r.Float64()*6, 0.1, func() { s.contest(to, defTeam, false) })
		}
		s.beginStop(st)
		return
	}
	// touche
	tm := 1 - last
	spot := vec{clamp(p.X, -pitchHL+1, pitchHL-1), math.Copysign(pitchHW+0.3, p.Z)}
	e := s.ev("throw", tm, -1, -1, spot, "Touche", false)
	st := &stopState{kind: "throw", team: tm, spot: spot, until: s.t + 5 + s.r.Float64()*3.5, ballAt: s.t + 2.2, hideAt: s.t + 0.8, ev: []int{e}}
	s.beginStop(st)
	st.taker = s.nearestTaker(tm, spot, -1)
	st.then = func() {
		s.ball, s.ballY = spot, 1.9
		s.phase = "play"
		j := s.nearestTaker(tm, spot, st.taker)
		to := s.inside(s.pos[j], 1)
		s.act(st.taker, "throw", s.t-0.3, 0.7, 0)
		s.recv, s.recvAt = j, to
		s.kick(-1, to, 11, 0.4, 0.8, 0.2, func() { s.recv = -1; s.receive(j, to) })
	}
}

func (s *sim) startKickoff(team int, first bool) *stopState {
	e := -1
	if first {
		e = s.ev("kickoff", team, -1, -1, vec{}, "Coup d'envoi", true)
	}
	st := &stopState{kind: "kickoff", team: team, spot: vec{}, until: s.t + 8 + s.r.Float64()*3, ballAt: s.t + 3}
	if e >= 0 {
		st.ev = []int{e}
	}
	st.taker = s.lineup[team][9]
	st.then = func() {
		s.ball, s.ballY = vec{}, 0.11
		s.phase = "play"
		s.act(pRef, "whistle", s.t-0.4, 0.8, 0)
		j := s.lineup[team][6+s.r.Intn(2)]
		to := s.inside(s.pos[j], 1)
		s.recv, s.recvAt = j, to
		s.kick(st.taker, to, 13, 0.11, 0, 0.4, func() { s.recv = -1; s.receive(j, to) })
	}
	s.phase, s.st = "stop", st
	s.owner, s.holder, s.loose = -1, -1, false
	if !first {
		s.beginStop(st)
	}
	return st
}

func (s *sim) stopLogic() {
	st := s.st
	if st == nil {
		s.phase = "play"
		return
	}
	if st.hideAt > 0 && s.t >= st.hideAt && s.t < st.ballAt {
		s.ballY = -1 // ballon ramassé : invisible jusqu'à ce qu'il soit replacé
	}
	if s.t >= st.ballAt && st.kind != "celebrate" {
		s.ball, s.ballY = st.spot, 0.11
		if st.kind == "throw" && st.taker >= 0 && s.pos[st.taker].dist(st.spot) < 1.5 {
			s.ballY = 1.9
		}
	}
	if s.t < st.until {
		return
	}
	if st.taker >= 0 && st.kind != "celebrate" && s.pos[st.taker].dist(st.spot) > 1.8 {
		return // le tireur n'est pas encore en place
	}
	if st.sub {
		for k := 0; k < 2; k++ {
			if s.subPhase[k] == 1 {
				return
			}
		}
	}
	if s.t >= s.end && st.kind != "celebrate" {
		s.finalWhistle()
		return
	}
	if st.kind != "celebrate" {
		for _, e := range st.ev {
			s.m.Events[e].Restart = round2(s.t)
		}
	}
	s.st = nil
	s.phase = "play"
	if st.then != nil {
		st.then()
	}
}

func (s *sim) finalWhistle() {
	if s.phase == "end" {
		return
	}
	for _, e := range s.st0events() {
		s.m.Events[e].Restart = round2(s.t)
	}
	s.phase = "end"
	s.st = nil
	s.owner, s.holder, s.loose = -1, -1, false
	s.act(pRef, "whistle", s.t, 2, 0)
	s.ev("end", -1, -1, -1, s.ball, fmt.Sprintf("Coup de sifflet final : %s %d - %d %s", footTeams[0].Short, s.m.Score[0], s.m.Score[1], footTeams[1].Short), true)
	s.m.End = round2(s.t)
	s.m.Dur = s.m.End + footPost
	if f := int(math.Ceil(s.m.Dur/simDT)) + 1; f < s.frames {
		s.frames = f
		for i := range s.trX {
			s.trX[i] = s.trX[i][:f]
			s.trZ[i] = s.trZ[i][:f]
		}
		s.bX, s.bZ, s.bY = s.bX[:f], s.bZ[:f], s.bY[:f]
	}
}

func (s *sim) st0events() []int {
	if s.st == nil {
		return nil
	}
	return s.st.ev
}

// ---------- remplacements ----------

func (s *sim) startSub(k int) {
	// on fait sortir un milieu ou un attaquant
	slot := 5 + s.r.Intn(6)
	out := s.lineup[k][slot]
	in := pSubH + k
	s.subPhase[k] = 1
	s.subOut[k] = out
	s.leaving[out] = true
	e := s.ev("sub", k, in, out, vec{0, pitchHW}, fmt.Sprintf("Remplacement %s : %s entre, %s sort", footTeams[k].Short, s.pname(in), s.pname(out)), true)
	s.m.Events[e].T = round2(s.t + 9)
	s.lineup[k][slot] = in
}

// ---------- cibles et déplacements ----------

func (s *sim) targets() {
	b := s.ball
	if s.fl != nil {
		p, _ := s.fl.at(s.fl.T1)
		b = p // les joueurs anticipent l'arrivée du ballon
	}
	for k := 0; k < 2; k++ {
		dir := dirOf(k)
		bt := b.X * dir // position du ballon dans le repère de l'équipe
		bzt := b.Z * dir
		att := s.poss == k
		line := s.offsideLine(1-k) + 0.3
		for slot, i := range s.lineup[k] {
			if s.leaving[i] {
				continue
			}
			bx, bz := shape442[slot][0], shape442[slot][1]
			_ = bx
			// bloc de l'équipe : suit le ballon, monte quand elle attaque, recule quand elle défend
			var x float64
			switch roleOf[slot] {
			case "def":
				if att {
					x = clamp(bt-24, -45, 12)
				} else {
					x = clamp(bt-11, -46, 4)
				}
			case "mid":
				if att {
					x = clamp(bt-3+math.Abs(bz)*0.12, -38, 36)
				} else {
					x = clamp(bt-5, -38, 18)
				}
			case "fwd":
				if att {
					x = clamp(line-1.5, -15, 47) // à la limite du hors-jeu
				} else {
					x = clamp(bt+8, -18, 30)
				}
			}
			width := 0.78
			if att {
				width = 1.0
			}
			z := bz*width + bzt*0.33
			if slot == 0 {
				x = -pitchHL + 1 + clamp((bt+pitchHL)*0.08, 0, 7)
				z = clamp(bzt*0.15, -2.5, 2.5)
			}
			ph := s.noise[i]
			x += math.Sin(s.t*0.31+ph[0]) * 1.6
			z += math.Cos(s.t*0.27+ph[1]) * 1.6
			x = clamp(x, -pitchHL+0.8, pitchHL-3)
			s.tgt[i] = vec{x * dir, clamp(z, -pitchHW+1.5, pitchHW-1.5) * dir}
			s.spd[i] = 5.2
		}
	}
	switch s.phase {
	case "pre":
		s.preTargets()
	case "play":
		s.playTargets(b)
	case "stop":
		s.stopTargets()
	case "end":
		for i := 0; i < 22; i++ {
			s.tgt[i] = s.pos[i].add(s.vel[i].mul(0.2))
			s.spd[i] = 1.2
		}
	}
	if s.phase != "pre" || s.t >= disperse {
		s.officials(b)
	}
	// sortie d'un joueur remplacé, entrée du remplaçant
	for k := 0; k < 2; k++ {
		in := pSubH + k
		bench := vec{-dirOf(k) * 9, pitchHW + 2.5}
		if s.subPhase[k] != 1 {
			if s.subPhase[k] == 0 { // échauffement le long de la ligne
				s.tgt[in] = vec{-dirOf(k) * (19 + math.Sin(s.t*0.2+float64(k))*2.5), pitchHW + 1.6}
				s.spd[in] = 1.6
			}
			if out := s.subOut[k]; out >= 0 && s.leaving[out] {
				s.tgt[out], s.spd[out] = bench, 1.6
				if s.pos[out].dist(bench) < 0.8 {
					s.hidden[out] = true
					s.leaving[out] = false
				}
			}
			continue
		}
		out := s.subOut[k]
		gate := vec{-dirOf(k) * 1.2, pitchHW}
		s.tgt[out], s.spd[out] = gate, 3.2
		s.tgt[in], s.spd[in] = vec{-dirOf(k) * 1.2, pitchHW + 0.8}, 2
		if s.pos[out].dist(gate) < 1.5 {
			s.subPhase[k] = 2
		}
	}
	// entraîneurs : arpentent leur zone technique
	for k := 0; k < 2; k++ {
		c := pCoachH + k
		cx := -dirOf(k) * 10
		s.tgt[c] = vec{cx + clamp((b.X-cx)*0.08, -2.5, 2.5) + math.Sin(s.t*0.17+float64(k)*2)*1.2, pitchHW + 3.0 + math.Sin(s.t*0.11+float64(k))*0.4}
		s.spd[c] = 1.1
	}
}

// ---------- avant-match : entrée des joueurs et alignement ----------

// emerge : instant où la personne i sort du tunnel. Arbitres d'abord, puis les joueurs deux par deux
// (une colonne par équipe), gardiens en tête.
func emerge(i int) float64 {
	switch {
	case i == pRef:
		return walkOut
	case i == pARNear || i == pARFar:
		return walkOut + 0.6
	case i < 22:
		return walkOut + 2.2 + float64(i%11)*1.1
	}
	return 0
}

// lineupSpot : place de la personne i dans l'alignement, face à la tribune principale (z = 4)
func lineupSpot(i int) vec {
	switch {
	case i == pRef:
		return vec{0, 4}
	case i == pARNear:
		return vec{-1.1, 4}
	case i == pARFar:
		return vec{1.1, 4}
	case i < 11:
		return vec{-2.3 - float64(i)*1.05, 4}
	}
	return vec{2.3 + float64(i-11)*1.05, 4}
}

func (s *sim) preMatch() {
	for i := 0; i <= pARFar; i++ {
		if s.hidden[i] && s.t >= emerge(i) {
			s.hidden[i] = false
			side := -0.9
			if teamOf(i) == 1 || i == pARFar {
				side = 0.9
			}
			if i == pRef {
				side = 0
			}
			s.pos[i], s.vel[i] = vec{side, tunnelZ + 3.5}, vec{0, -1.3} // apparaît au fond du tunnel
		}
	}
	// le ballon (invisible) sert de repère aux cadreurs : le groupe qui avance, puis un travelling le long
	// de l'alignement, puis le rond central où l'arbitre le pose
	switch {
	case s.t < lineupT:
		var c vec
		n := 0.0
		for i := 0; i <= pARFar; i++ {
			if !s.hidden[i] {
				c, n = c.add(s.pos[i]), n+1
			}
		}
		if n > 0 {
			s.ball = c.mul(1 / n)
		}
		s.ballY = -1
	case s.t < disperse:
		u := (s.t - lineupT) / (disperse - lineupT)
		s.ball, s.ballY = vec{-13 + 26*u, 4}, -1
	default:
		s.ball, s.ballY = vec{}, 0.11
	}
	if s.t >= walkOut-0.1 && s.t < walkOut {
		s.ev("walkout", -1, -1, -1, vec{0, tunnelZ}, "Entrée des joueurs", true)
	}
	if s.t >= lineupT-0.1 && s.t < lineupT {
		s.ev("lineup", -1, -1, -1, vec{0, 4}, footTeams[0].Name+" — "+footTeams[1].Name, true)
	}
}

func (s *sim) preTargets() {
	if s.t >= disperse {
		s.kickoffTargets(s.koTeam)
		for i := 0; i <= pARFar; i++ {
			s.spd[i] = 3.6
		}
		s.tgt[pRef], s.tgt[pARNear], s.tgt[pARFar] = vec{-3, 6}, vec{-20, pitchHW + 0.8}, vec{20, -pitchHW - 0.8}
		return
	}
	s.kickoffTargets(s.koTeam) // entraîneurs et remplaçants
	for i := 0; i <= pARFar; i++ {
		spot := lineupSpot(i)
		p := s.pos[i]
		// on sort du tunnel en ligne droite avant de rejoindre sa place
		switch {
		case p.Z > 39: // dans le tunnel : tout droit
			spot = vec{p.X, 34}
		case p.Z > 30:
			spot = vec{p.X*0.3 + spot.X*0.7, 24}
		}
		s.tgt[i], s.spd[i] = spot, 2.0
	}
}

func (s *sim) kickoffTargets(team int) {
	for k := 0; k < 2; k++ {
		dir := dirOf(k)
		for slot, i := range s.lineup[k] {
			x, z := kickoff442[slot][0], kickoff442[slot][1]
			if k == team && slot == 9 {
				x, z = -0.5, 0.4
			}
			if k == team && slot == 10 {
				x, z = -1.5, -9
			}
			s.tgt[i] = vec{x * dir, z * dir}
			s.spd[i] = 3.2
		}
	}
	s.tgt[pRef], s.tgt[pARNear], s.tgt[pARFar] = vec{-3, 6}, vec{-20, pitchHW + 0.8}, vec{20, -pitchHW - 0.8}
	for k := 0; k < 2; k++ {
		s.tgt[pCoachH+k] = vec{-dirOf(k) * 10, pitchHW + 3.0}
		if s.subPhase[k] == 0 {
			s.tgt[pSubH+k] = vec{-dirOf(k) * 19, pitchHW + 1.6}
		}
	}
}

func (s *sim) playTargets(b vec) {
	// porteur du ballon : avance vers le but adverse en évitant le défenseur le plus proche
	if c := s.owner; c >= 0 {
		tm := teamOf(c)
		dir := dirOf(tm)
		fw := vec{dir, -s.pos[c].Z * 0.012}
		if j, d := s.nearestOpp(c, s.pos[c]); j >= 0 && d < 6 {
			away := s.pos[c].sub(s.pos[j]).norm()
			fw = fw.add(vec{0, away.Z * 0.8})
		}
		s.tgt[c] = s.inside(s.pos[c].add(fw.norm().mul(6)), 1.5)
		s.spd[c] = 5.6
		// pressing : les deux adversaires les plus proches
		first, second := -1, -1
		fd, sd := 1e9, 1e9
		for _, i := range s.lineup[1-tm] {
			if s.leaving[i] || roleOf[s.slot(i)] == "gk" {
				continue
			}
			d := s.pos[i].dist(s.pos[c])
			if d < fd {
				second, sd = first, fd
				first, fd = i, d
			} else if d < sd {
				second, sd = i, d
			}
		}
		if first >= 0 {
			s.tgt[first] = s.pos[c].add(s.vel[c].mul(0.3)).add(vec{dir * 0.8, 0})
			s.spd[first] = 6.6
		}
		if second >= 0 && sd < 20 {
			s.tgt[second] = lerpV(s.pos[c], vec{-pitchHL * dir, 0}, 0.25)
			s.spd[second] = 5.5
		}
		// appel de balle des attaquants
		for _, i := range s.lineup[tm] {
			if i != c && roleOf[s.slot(i)] == "fwd" {
				s.spd[i] = 6.2
			}
		}
	}
	if s.recv >= 0 {
		s.tgt[s.recv] = s.recvAt
		s.spd[s.recv] = 7.2
	}
	if s.loose {
		for k := 0; k < 2; k++ {
			if i, _ := s.nearestOf(k, s.ball); i >= 0 {
				s.tgt[i] = s.ball
				s.spd[i] = 7.2
			}
		}
	}
	if s.holder >= 0 {
		gk := s.holder
		dir := dirOf(teamOf(gk))
		s.tgt[gk] = vec{(-pitchHL + 13) * dir, s.pos[gk].Z * 0.9}
		s.spd[gk] = 1.6
	}
	// le gardien suit la trajectoire d'un tir
	if s.fl != nil {
		end, _ := s.fl.at(s.fl.T1)
		for k := 0; k < 2; k++ {
			gk := s.lineup[k][0]
			dir := dirOf(k)
			if end.X*dir < -pitchHL+3 && s.pos[gk].dist(end) < 8 {
				s.tgt[gk] = vec{(-pitchHL + 0.8) * dir, clamp(end.Z, -goalHW, goalHW)}
				s.spd[gk] = 4
			}
		}
	}
}

func (s *sim) stopTargets() {
	st := s.st
	if st == nil {
		return
	}
	for i := 0; i < 22; i++ {
		s.spd[i] = math.Min(s.spd[i], 3.4)
	}
	switch st.kind {
	case "celebrate":
		tm := s.celebrate.team
		dir := dirOf(tm)
		sc := s.celebrate.scorer
		corner := vec{(pitchHL - 6) * dir, pitchHW - 5}
		s.tgt[sc], s.spd[sc] = corner, 6.5
		for idx, i := range s.lineup[tm] {
			if i == sc || roleOf[idx] == "gk" {
				continue
			}
			a := float64(idx) * 0.75
			s.tgt[i] = s.pos[sc].add(vec{math.Cos(a) * 1.6, math.Sin(a) * 1.6})
			s.spd[i] = 6
		}
		for slot, i := range s.lineup[1-tm] {
			x, z := kickoff442[slot][0], kickoff442[slot][1]
			s.tgt[i] = vec{x * -dir, z * -dir}
			s.spd[i] = 1.4
		}
		return
	case "kickoff":
		s.kickoffTargets(st.team)
		return
	}
	tm := st.team
	dir := dirOf(tm)
	spot := st.spot
	if st.taker >= 0 {
		back := vec{0, 0}
		switch st.kind {
		case "corner":
			back = vec{dir * 0.8, math.Copysign(0.8, spot.Z)}
		case "throw":
			back = vec{0, math.Copysign(0.2, spot.Z)}
		case "free", "penalty", "goalkick":
			g := vec{pitchHL * dir, 0}
			if st.kind == "goalkick" {
				g = vec{0, 0}
			}
			back = spot.sub(g).norm().mul(1.2)
		}
		s.tgt[st.taker], s.spd[st.taker] = spot.add(back), 4.5
	}
	switch st.kind {
	case "corner":
		// attaquants dans la surface, défenseurs au marquage
		box := []vec{{-3, -4}, {-6, 2}, {-9, -1}, {-5, 6}, {-11, 4}}
		n := 0
		for slot, i := range s.lineup[tm] {
			if i == st.taker || roleOf[slot] == "gk" || roleOf[slot] == "def" && slot != 2 && slot != 3 {
				continue
			}
			if n < len(box) {
				s.tgt[i] = vec{(pitchHL + box[n].X) * dir, box[n].Z}
				n++
			}
		}
		m := 0
		for slot, i := range s.lineup[1-tm] {
			if roleOf[slot] == "gk" {
				s.tgt[i] = vec{(pitchHL - 0.6) * dir, math.Copysign(0.8, spot.Z)}
				continue
			}
			if m < len(box) {
				s.tgt[i] = vec{(pitchHL + box[m].X - 0.9) * dir, box[m].Z + 0.5}
				m++
			}
		}
	case "penalty":
		for slot, i := range s.lineup[0] {
			s.penaltyPlace(i, slot, tm, st)
		}
		for slot, i := range s.lineup[1] {
			s.penaltyPlace(i, slot, tm, st)
		}
	case "free":
		// le mur, si le coup franc est proche du but
		goal := vec{pitchHL * dir, 0}
		if spot.dist(goal) < 32 {
			w := spot.add(goal.sub(spot).norm().mul(9.2))
			perp := vec{-(goal.Z - spot.Z), goal.X - spot.X}.norm()
			for n := 0; n < 4; n++ {
				i := s.lineup[1-tm][2+n]
				s.tgt[i] = w.add(perp.mul(float64(n)*0.6 - 0.9))
			}
		}
		for _, i := range s.lineup[1-tm] {
			if d := s.tgt[i].dist(spot); d < 9.2 {
				s.tgt[i] = spot.add(s.tgt[i].sub(spot).norm().mul(9.4))
			}
		}
	}
}

func (s *sim) penaltyPlace(i, slot, team int, st *stopState) {
	dir := dirOf(team)
	if i == st.taker {
		return
	}
	if slot == 0 && teamOf(i) != team {
		s.tgt[i] = vec{(pitchHL - 0.2) * dir, 0}
		return
	}
	if slot == 0 {
		return
	}
	// hors de la surface, en arc derrière le point de penalty
	a := (float64(slot) - 5.5) * 0.28
	if teamOf(i) != team {
		a += 0.14
	}
	s.tgt[i] = vec{(pitchHL - 19 - math.Abs(a)*4) * dir, math.Sin(a) * 18}
	s.spd[i] = 2.5
}

func (s *sim) officials(b vec) {
	// arbitre : en diagonale, à distance du ballon
	off := vec{-8, -12}
	if b.Z < -10 {
		off.Z = 10
	}
	s.tgt[pRef] = s.inside(b.add(off), 3)
	s.spd[pRef] = 6
	if s.st != nil && (s.st.kind == "free" || s.st.kind == "penalty") {
		s.tgt[pRef] = s.st.spot.add(vec{-5, -6})
	}
	// assistants : sur la ligne du hors-jeu de leur moitié
	nearX := math.Min(-s.offsideLine(0), b.X)
	s.tgt[pARNear] = vec{clamp(nearX, -pitchHL, 0), pitchHW + 0.8}
	farX := math.Max(s.offsideLine(1), b.X)
	s.tgt[pARFar] = vec{clamp(farX, 0, pitchHL), -pitchHW - 0.8}
	s.spd[pARNear], s.spd[pARFar] = 6.5, 6.5
}

func (s *sim) move() {
	for i := 0; i < nTracks; i++ {
		if s.hidden[i] {
			continue
		}
		d := s.tgt[i].sub(s.pos[i])
		dist := d.len()
		want := s.spd[i]
		if dist < 3 {
			want = math.Min(want, dist*1.2)
		}
		dv := d.norm().mul(want).sub(s.vel[i])
		acc := 4.5
		if dv.len() > acc*simDT {
			dv = dv.norm().mul(acc * simDT)
		}
		s.vel[i] = s.vel[i].add(dv)
		s.pos[i] = s.pos[i].add(s.vel[i].mul(simDT))
	}
	// les joueurs ne se chevauchent pas
	for i := 0; i < 22; i++ {
		for j := i + 1; j < 22; j++ {
			d := s.pos[i].sub(s.pos[j])
			l := d.len()
			if l < 0.7 && l > 1e-6 {
				push := d.mul((0.7 - l) / l * 0.5)
				s.pos[i] = s.pos[i].add(push)
				s.pos[j] = s.pos[j].sub(push)
			}
		}
	}
}

func (s *sim) updateBall() {
	switch {
	case s.fl != nil:
		p, h := s.fl.at(s.t)
		s.ball, s.ballY = p, h
	case s.owner >= 0:
		c := s.owner
		v := s.vel[c]
		fw := v.norm()
		if v.len() < 0.5 {
			fw = vec{dirOf(teamOf(c)), 0}
		}
		s.ball = s.pos[c].add(fw.mul(0.5))
		s.ballY = 0.11
	case s.holder >= 0:
		g := s.holder
		s.ball = s.pos[g].add(vec{dirOf(teamOf(g)) * 0.3, 0})
		s.ballY = 1.05
	}
}

// ---------- finitions : ralentis, CAM 4, encodage ----------

func (m *Match) finish() {
	m.buildReplays()
	m.buildCam4()
	m.encode()
}

func (m *Match) encode() {
	n := len(m.trX)
	buf := make([]byte, m.Frames*n*4)
	k := 0
	for f := 0; f < m.Frames; f++ {
		for i := 0; i < n; i++ {
			x, z := int16(trackHid), int16(trackHid)
			if !math.IsNaN(m.trX[i][f]) {
				x = int16(math.Round(clamp(m.trX[i][f]*100, -32000, 32000)))
				z = int16(math.Round(clamp(m.trZ[i][f]*100, -32000, 32000)))
			}
			binary.LittleEndian.PutUint16(buf[k:], uint16(x))
			binary.LittleEndian.PutUint16(buf[k+2:], uint16(z))
			k += 4
		}
	}
	m.Tracks = base64.StdEncoding.EncodeToString(buf)
	bb := make([]byte, m.Frames*6)
	for f := 0; f < m.Frames; f++ {
		binary.LittleEndian.PutUint16(bb[f*6:], uint16(int16(math.Round(clamp(m.ballX[f]*100, -32000, 32000)))))
		binary.LittleEndian.PutUint16(bb[f*6+2:], uint16(int16(math.Round(clamp(m.ballZ[f]*100, -32000, 32000)))))
		binary.LittleEndian.PutUint16(bb[f*6+4:], uint16(int16(math.Round(clamp(m.ballY[f]*100, -100, 32000)))))
	}
	m.BallTr = base64.StdEncoding.EncodeToString(bb)
}

// buildReplays : un ralenti par action marquante, joué pendant l'arrêt de jeu qui suit, sans déborder
// sur la reprise (le réalisateur doit avoir le temps de revenir au direct).
func (m *Match) buildReplays() {
	m.Replays = nil
	busyUntil := 0.0
	for i, e := range m.Events {
		var k, angle, title string
		var before, after, delay float64
		switch e.K {
		case "goal":
			k, angle, before, after, delay = "goal", "goal", 4.8, 1.2, 5.5
			title = "RALENTI — BUT " + m.Teams[e.Team].Short
		case "foul", "penalty":
			k, angle, before, after, delay = "foul", "side", 2.8, 1.4, 3.5
			title = "RALENTI — FAUTE"
		case "offside":
			k, angle, before, after, delay = "offside", "side", 2.2, 1.8, 3.0
			title = "RALENTI — HORS-JEU"
		case "save":
			k, angle, before, after, delay = "chance", "goal", 3.2, 1.0, 3.0
			title = "RALENTI — ARRÊT"
		case "wide":
			if !e.Big {
				continue
			}
			k, angle, before, after, delay = "chance", "goal", 3.2, 1.8, 3.0
			title = "RALENTI — OCCASION"
		default:
			continue
		}
		restart := e.Restart
		if restart == 0 {
			// l'arrêt de jeu suit : on prend la reprise du prochain événement qui en a une
			for _, f := range m.Events[i+1:] {
				if f.T > e.T+12 {
					break
				}
				if f.Restart > 0 {
					restart = f.Restart
					break
				}
			}
		}
		if restart == 0 {
			continue
		}
		// pas de volet : la CAM 3 coupe franc sur le ralenti ; une seconde d'image figée au début et à la fin
		// laisse aux élèves le temps de faire leur transition au mélangeur
		rate, hold0, hold1 := 0.5, 1.0, 1.0
		start := math.Max(e.T+delay, busyUntil+1.5)
		dur := hold0 + (before+after)/rate + hold1
		if start+dur > restart-1.0 {
			dur = restart - 1.0 - start
			if dur < 6 {
				continue
			}
		}
		side := math.Copysign(1, e.X)
		m.Replays = append(m.Replays, Replay{Start: round2(start), Dur: round2(dur), Hold0: hold0, Hold1: hold1, Src0: round2(e.T - before), Rate: rate, K: k, Angle: angle, Side: side, Who: e.Who, Title: title})
		busyUntil = start + dur
	}
}

// buildCam4 : programme du cadreur bord terrain / banc. En temps normal, il alterne entre les entraîneurs
// et le remplaçant qui s'échauffe ; une action marquante (but, faute, carton, corner, remplacement) prend
// la priorité le temps qu'il faut, puis il revient au programme de fond.
func (m *Match) buildCam4() {
	r := rand.New(rand.NewSource(m.Seed*31 + 7))
	type win struct {
		t0, t1 float64
		c      Cue
	}
	idle := []Cue{{Who: pCoachH, FH: 1.3, What: "Entraîneur " + m.Teams[0].Short}, {Who: pCoachA, FH: 1.3, What: "Entraîneur " + m.Teams[1].Short},
		{Who: pSubH, FH: 2.0, What: "Échauffement " + m.Teams[0].Short}, {Who: pSubA, FH: 2.0, What: "Échauffement " + m.Teams[1].Short}}
	var bg []win
	for t := 0.0; t < m.Dur; {
		d := 12 + r.Float64()*16
		bg = append(bg, win{t, t + d, idle[r.Intn(len(idle))]})
		t += d
	}
	var evs []win
	w := func(t0, t1 float64, who int, fh float64, what string) {
		evs = append(evs, win{t0, t1, Cue{Who: who, FH: fh, What: what}})
	}
	evs = append(evs, win{walkOut - 1, m.LineupT - 3, Cue{Who: -1, X: 0, Z: tunnelZ, FH: 2.8, What: "Entrée des joueurs"}})
	w(m.LineupT-3, m.LineupT+5, pCoachH, 1.3, "Entraîneur "+m.Teams[0].Short)
	w(m.LineupT+5, m.Disp+2, pCoachA, 1.3, "Entraîneur "+m.Teams[1].Short)
	for _, e := range m.Events {
		switch e.K {
		case "goal":
			w(e.T+0.8, e.T+9, e.Who, 2.2, "Buteur")
			w(e.T+9, e.T+14, pCoachH+e.Team, 1.3, "Joie de l'entraîneur")
			w(e.T+14, e.T+18, pCoachH+1-e.Team, 1.3, "Déception adverse")
		case "foul", "penalty":
			w(e.T+0.5, e.T+6, e.Who, 2.4, "Joueur à terre")
		case "yellow":
			w(e.T-1, e.T+3, pRef, 2.6, "Carton")
		case "corner":
			if e.Restart > 0 {
				w(e.T+3, e.Restart+0.5, m.nearestTo(e.Restart-0.3, m.ballAt(e.Restart-0.3)), 2.6, "Tireur du corner")
			}
		case "sub":
			w(e.T-7, e.T+2, e.Who, 2.4, "Remplacement")
		case "wide", "save":
			if e.Big {
				w(e.T+0.5, e.T+4.5, pCoachH+e.Team, 1.3, "Réaction du banc")
			}
		case "end":
			w(e.T+0.5, e.T+9, pCoachH, 1.4, "Fin du match")
		}
	}
	active := func(t float64) Cue {
		var best *win
		for i := range evs { // l'événement commencé le plus récemment l'emporte
			if t >= evs[i].t0 && t < evs[i].t1 && (best == nil || evs[i].t0 >= best.t0) {
				best = &evs[i]
			}
		}
		if best != nil {
			return best.c
		}
		for _, b := range bg {
			if t >= b.t0 && t < b.t1 {
				return b.c
			}
		}
		return idle[0]
	}
	var pts []float64
	for _, b := range bg {
		pts = append(pts, b.t0)
	}
	for _, e := range evs {
		pts = append(pts, e.t0, e.t1)
	}
	sort.Float64s(pts)
	m.Cam4 = nil
	for _, t := range pts {
		if t < 0 || t > m.Dur {
			continue
		}
		c := active(t)
		if n := len(m.Cam4); n > 0 && m.Cam4[n-1].Who == c.Who && m.Cam4[n-1].What == c.What {
			continue
		}
		c.T = round2(t)
		m.Cam4 = append(m.Cam4, c)
	}
}

func (m *Match) frameAt(t float64) int {
	f := int(math.Round(t / simDT))
	if f < 0 {
		f = 0
	}
	if f >= m.Frames {
		f = m.Frames - 1
	}
	return f
}

func (m *Match) ballAt(t float64) vec {
	f := m.frameAt(t)
	return vec{m.ballX[f], m.ballZ[f]}
}

func (m *Match) nearestTo(t float64, p vec) int {
	f := m.frameAt(t)
	best, bd := -1, 1e9
	for i := 0; i < 22; i++ {
		if math.IsNaN(m.trX[i][f]) {
			continue
		}
		if d := math.Hypot(m.trX[i][f]-p.X, m.trZ[i][f]-p.Z); d < bd {
			best, bd = i, d
		}
	}
	return best
}

// Check : contrôle de cohérence d'un match (utilisé par l'agent de déroulement et par les tests).
// Renvoie la liste des anomalies (vide si tout va bien).
func (m *Match) Check() []string {
	var bad []string
	if m.Frames < 10 || len(m.trX) != nTracks {
		return []string{"pistes absentes"}
	}
	if m.End <= m.Pre || m.Dur < m.End {
		bad = append(bad, "durées incohérentes")
	}
	goals := [2]int{}
	for i, e := range m.Events {
		if i > 0 && e.T < m.Events[i-1].T {
			bad = append(bad, "événements dans le désordre")
			break
		}
		if e.K == "goal" {
			goals[e.Team]++
		}
	}
	if goals != m.Score {
		bad = append(bad, fmt.Sprintf("score %d-%d, mais %d-%d buts dans la chronologie", m.Score[0], m.Score[1], goals[0], goals[1]))
	}
	maxJump := 0.0
	for i := 0; i < nTracks; i++ {
		for f := 0; f < m.Frames; f++ {
			x, z := m.trX[i][f], m.trZ[i][f]
			if math.IsNaN(x) {
				continue
			}
			if math.IsInf(x, 0) || math.Abs(x) > 70 || math.Abs(z) > 50 {
				bad = append(bad, fmt.Sprintf("personne %d hors du stade à %.1f s", i, float64(f)*simDT))
				break
			}
			if f > 0 && !math.IsNaN(m.trX[i][f-1]) {
				if j := math.Hypot(x-m.trX[i][f-1], z-m.trZ[i][f-1]); j > maxJump {
					maxJump = j
				}
			}
		}
	}
	if maxJump > 1.5 { // 15 m/s : plus rapide qu'un sprinteur
		bad = append(bad, fmt.Sprintf("déplacement impossible (%.1f m en 0,1 s)", maxJump))
	}
	for _, f := range m.Flights {
		if f.T1 < f.T0 || math.IsNaN(f.X1) || math.IsNaN(f.Z1) {
			bad = append(bad, "trajectoire de ballon invalide")
			break
		}
	}
	for i, r := range m.Replays {
		if r.Start+r.Dur > m.Dur || r.Src0 < 0 || r.Dur <= 0 {
			bad = append(bad, "ralenti hors de l'émission")
		}
		if i > 0 && r.Start < m.Replays[i-1].Start+m.Replays[i-1].Dur {
			bad = append(bad, "ralentis qui se chevauchent")
		}
	}
	return bad
}

// ScoreAt : score affiché à l'instant t (le bandeau se met à jour 2 s après le but).
func (m *Match) ScoreAt(t float64) [2]int {
	var s [2]int
	for _, e := range m.Events {
		if e.K == "goal" && e.T+2 <= t {
			s[e.Team]++
		}
	}
	return s
}
