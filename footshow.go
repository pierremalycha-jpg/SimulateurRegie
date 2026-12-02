package main

import (
	"encoding/binary"
	"fmt"
	"log"
	"math"
	"math/rand"
	"os"
	"path/filepath"
	"sort"
	"time"
)

// Raccordement du football au déroulé : scénario tiré au sort, sons du stade.

func newSeed() int64 { return 100000 + time.Now().UnixNano()%900000 }

func (a *App) footMinutes() int {
	a.mu.Lock()
	defer a.mu.Unlock()
	m := a.cfg.FootMinutes
	if m < 3 || m > 20 {
		m = 8
	}
	return m
}

func (a *App) footAutoDraw() bool { a.mu.Lock(); defer a.mu.Unlock(); return a.cfg.FootAutoDraw }

func (a *App) footCommentary() bool { a.mu.Lock(); defer a.mu.Unlock(); return a.cfg.FootCommentary }

// footScenario tire un match (graine s.footSeed) et l'habille en scénario.
func (s *Show) footScenario() *Scenario {
	min := s.app.footMinutes()
	m := GenerateMatch(s.footSeed, float64(min)*60)
	m.Calls = buildCommentary(m, s.comm)
	s.footRev++
	t := footTeams
	sc := &Scenario{ID: footID, Kind: "foot", Rev: s.footRev, Foot: m, Show: "PLEIN CADRE SPORT", Duration: m.Dur, Items: []Item{},
		Title: fmt.Sprintf("Football — %s / %s (match tiré au sort, %d min)", t[0].Name, t[1].Name, min)}
	sc.Sections = []Section{
		{Kind: "wait", Title: "Entrée des joueurs", Source: "CAM 4 · CAM 1 · CAM 2", Start: 0, Dur: m.LineupT,
			Notes: "Les arbitres puis les deux équipes sortent du tunnel. CAM 4 à la sortie du tunnel, CAM 1 et CAM 2 suivent le groupe qui avance."},
		{Kind: "wait", Title: "Alignement des équipes", Source: "CAM 2 (travelling) · CAM 1 · CAM 4", Start: m.LineupT, Dur: m.Disp - m.LineupT,
			Notes: "Les joueurs, alignés face aux caméras, saluent le public ; bandeau des deux équipes. La CAM 2 passe le long de la ligne ; entraîneurs en CAM 4."},
		{Kind: "wait", Title: "Mise en place", Source: "CAM 1", Start: m.Disp, Dur: m.Pre - m.Disp,
			Notes: "Chacun rejoint sa place. Plan large pour le coup d'envoi, au coup de sifflet."},
		{Kind: "foot", Title: "Match", Source: "CAM 1 / CAM 2 · ralentis CAM 3 · banc CAM 4", Start: m.Pre, Dur: m.End - m.Pre,
			Notes: "Le jeu au plan large (CAM 1), les duels et le porteur du ballon en plan serré (CAM 2). Les ralentis passent sur la CAM 3 après les buts, les fautes et les grosses occasions. Réactions des bancs et des joueurs près de la ligne : CAM 4. Les actions sont tirées au sort : rien n'est prévisible."},
		{Kind: "wait", Title: "Coup de sifflet final", Source: "CAM 4 puis CAM 1", Start: m.End, Dur: m.Dur - m.End,
			Notes: "Réaction des entraîneurs (CAM 4), puis plan large pour rendre l'antenne."},
	}
	log.Printf("Football : match n° %d tiré au sort (%d min, score final %d-%d, %d ralentis).", s.footSeed, min, m.Score[0], m.Score[1], len(m.Replays))
	return sc
}

// footSounds : coups de sifflet de l'arbitre, clameur des buts, « oh ! » des occasions.
func footSounds(m *Match, commentary bool) []event {
	var ev []event
	if commentary {
		for _, c := range m.Calls {
			ev = append(ev, event{t: c.T, kind: "sound", clip: "COMMENTAIRE/" + c.ID, layer: 24})
		}
	}
	for _, a := range m.Acts {
		if a.Who == pRef && a.K == "whistle" {
			clip := "FOOT/SIFFLET"
			if a.D > 1.5 {
				clip = "FOOT/SIFFLET_FIN"
			}
			ev = append(ev, event{t: a.T, kind: "sound", clip: clip, layer: 22})
		}
	}
	for _, e := range m.Events {
		switch {
		case e.K == "goal":
			ev = append(ev, event{t: e.T, kind: "sound", clip: "FOOT/BUT", layer: 23})
		case e.K == "walkout":
			ev = append(ev, event{t: e.T + 1.2, kind: "sound", clip: "FOOT/APPLAUDISSEMENTS", layer: 23})
		case e.K == "end":
			ev = append(ev, event{t: e.T + 1.5, kind: "sound", clip: "FOOT/APPLAUDISSEMENTS", layer: 23})
		case (e.K == "wide" || e.K == "save") && e.Big:
			t := e.T
			if e.K == "wide" {
				t += 0.9 // le ballon passe à côté un peu après la frappe
			}
			ev = append(ev, event{t: t, kind: "sound", clip: "FOOT/OOH", layer: 23})
		}
	}
	sort.SliceStable(ev, func(i, j int) bool { return ev[i].t < ev[j].t })
	return ev
}

// ---------- sons du stade, fabriqués au premier lancement ----------

func ensureFootMedia(medias string) {
	dir := filepath.Join(medias, "FOOT")
	if os.MkdirAll(dir, 0o755) != nil {
		return
	}
	gen := func(name string, f func() ([]float64, []float64)) {
		p := filepath.Join(dir, name+".wav")
		if _, err := os.Stat(p); err == nil {
			return
		}
		l, r := f()
		writeStereo(p, l, r)
	}
	gen("FOULE", crowdLoop)
	gen("SIFFLET", func() ([]float64, []float64) { return whistle([][2]float64{{0, 0.42}}) })
	gen("SIFFLET_FIN", func() ([]float64, []float64) { return whistle([][2]float64{{0, 0.38}, {0.55, 0.38}, {1.15, 1.3}}) })
	gen("BUT", goalRoar)
	gen("OOH", oohSound)
	gen("APPLAUDISSEMENTS", applause)
}

const sr = 48000

type onePole struct{ a, y float64 }

func lowpass(fc float64) *onePole       { return &onePole{a: 1 - math.Exp(-2*math.Pi*fc/sr)} }
func (f *onePole) lp(x float64) float64 { f.y += f.a * (x - f.y); return f.y }
func (f *onePole) hp(x float64) float64 { return x - f.lp(x) }

// biquad passe-bande (formants des « oh ! » et des cris)
type biquad struct{ b0, b1, b2, a1, a2, x1, x2, y1, y2 float64 }

func bandpass(fc, q float64) *biquad {
	w := 2 * math.Pi * fc / sr
	al := math.Sin(w) / (2 * q)
	a0 := 1 + al
	return &biquad{b0: al / a0, b1: 0, b2: -al / a0, a1: -2 * math.Cos(w) / a0, a2: (1 - al) / a0}
}
func (b *biquad) run(x float64) float64 {
	y := b.b0*x + b.b1*b.x1 + b.b2*b.x2 - b.a1*b.y1 - b.a2*b.y2
	b.x2, b.x1, b.y2, b.y1 = b.x1, x, b.y1, y
	return y
}

func normalize(l, r []float64, rmsDB float64) {
	s := 0.0
	for i := range l {
		s += l[i]*l[i] + r[i]*r[i]
	}
	rms := math.Sqrt(s / float64(2*len(l)))
	if rms <= 0 {
		return
	}
	g := math.Pow(10, rmsDB/20) / rms
	peak := 0.0
	for i := range l {
		peak = math.Max(peak, math.Max(math.Abs(l[i]*g), math.Abs(r[i]*g)))
	}
	if peak > 0.89 {
		g *= 0.89 / peak
	}
	for i := range l {
		l[i] *= g
		r[i] *= g
	}
}

// rumeur de la foule : bruit filtré qui respire, cris épars, et un chant rythmé ; boucle sans raccord audible
func crowdLoop() ([]float64, []float64) {
	rnd := rand.New(rand.NewSource(7))
	const secs, fade = 40.0, 2.0
	n, nf := int(secs*sr), int(fade*sr)
	tot := n + nf
	l, r := make([]float64, tot), make([]float64, tot)
	for ch, out := range [][]float64{l, r} {
		lp1, lp2, hp1 := lowpass(900), lowpass(1400), lowpass(160)
		for i := range out {
			t := float64(i) / sr
			x := rnd.Float64()*2 - 1
			y := hp1.hp(lp2.lp(lp1.lp(x)))
			env := 1 + 0.18*math.Sin(2*math.Pi*t/9.7+float64(ch)) + 0.12*math.Sin(2*math.Pi*t/4.3)
			out[i] = y * env
		}
	}
	// cris et interpellations
	for k := 0; k < 90; k++ {
		at := rnd.Float64() * (secs + fade - 1)
		f := 260 + rnd.Float64()*500
		dur := 0.25 + rnd.Float64()*0.6
		bp := bandpass(f, 4)
		amp := 0.4 + rnd.Float64()*0.9
		pan := rnd.Float64()
		i0 := int(at * sr)
		for i := 0; i < int(dur*sr) && i0+i < tot; i++ {
			u := float64(i) / (dur * sr)
			y := bp.run(rnd.Float64()*2-1) * amp * math.Sin(math.Pi*u)
			l[i0+i] += y * (1 - pan)
			r[i0+i] += y * pan
		}
	}
	// chant rythmé « clap clap clap » d'un virage, au milieu de la boucle
	for b := 0; b < 18; b++ {
		at := 14 + float64(b)*0.55
		if b%4 == 3 {
			continue
		}
		hp := lowpass(1200)
		for i := 0; i < int(0.05*sr); i++ {
			u := float64(i) / (0.05 * sr)
			y := hp.hp(rnd.Float64()*2-1) * math.Exp(-u*5) * 0.9
			k := int(at*sr) + i
			l[k] += y * 0.7
			r[k] += y
		}
	}
	// raccord : la fin se fond dans le début
	for i := 0; i < nf; i++ {
		u := float64(i) / float64(nf)
		l[i] = l[i]*u + l[n+i]*(1-u)
		r[i] = r[i]*u + r[n+i]*(1-u)
	}
	l, r = l[:n], r[:n]
	normalize(l, r, -27)
	return l, r
}

// sifflet à roulette : porteuse vers 2,9 kHz modulée par la bille
func whistle(blasts [][2]float64) ([]float64, []float64) {
	end := 0.0
	for _, b := range blasts {
		end = math.Max(end, b[0]+b[1])
	}
	n := int((end + 0.2) * sr)
	l, r := make([]float64, n), make([]float64, n)
	rnd := rand.New(rand.NewSource(3))
	ph := 0.0
	for _, b := range blasts {
		i0, nn := int(b[0]*sr), int(b[1]*sr)
		hp := lowpass(2500)
		for i := 0; i < nn; i++ {
			t := float64(i) / sr
			env := math.Min(1, t/0.015) * math.Min(1, (b[1]-t)/0.05)
			f := 2900 + 210*math.Sin(2*math.Pi*44*t) + 40*math.Sin(2*math.Pi*7*t)
			ph += 2 * math.Pi * f / sr
			y := (math.Sin(ph) + 0.12*math.Sin(2*ph) + 0.15*hp.hp(rnd.Float64()*2-1)) * env
			l[i0+i] += y
			r[i0+i] += y
		}
	}
	normalize(l, r, -15)
	return l, r
}

// clameur d'un but
func goalRoar() ([]float64, []float64) {
	rnd := rand.New(rand.NewSource(11))
	const secs = 9.0
	n := int(secs * sr)
	l, r := make([]float64, n), make([]float64, n)
	for ch, out := range [][]float64{l, r} {
		lp1, lp2, hp := lowpass(2200), lowpass(3000), lowpass(120)
		for i := range out {
			t := float64(i) / sr
			env := math.Min(1, t/0.7) * math.Min(1, math.Max(0, (secs-t)/5.5))
			env *= 1 + 0.15*math.Sin(2*math.Pi*1.7*t+float64(ch))
			out[i] = hp.hp(lp2.lp(lp1.lp(rnd.Float64()*2-1))) * env
		}
	}
	for k := 0; k < 140; k++ { // cris de joie
		at := rnd.Float64() * 6
		bp := bandpass(500+rnd.Float64()*900, 5)
		dur := 0.3 + rnd.Float64()*0.8
		pan := rnd.Float64()
		i0 := int(at * sr)
		for i := 0; i < int(dur*sr) && i0+i < n; i++ {
			u := float64(i) / (dur * sr)
			y := bp.run(rnd.Float64()*2-1) * 1.4 * math.Sin(math.Pi*u)
			l[i0+i] += y * (1 - pan)
			r[i0+i] += y * pan
		}
	}
	normalize(l, r, -14)
	return l, r
}

// applaudissements (entrée des joueurs, fin du match) : des milliers de claquements brefs
func applause() ([]float64, []float64) {
	rnd := rand.New(rand.NewSource(17))
	const secs = 9.0
	n := int(secs * sr)
	l, r := make([]float64, n), make([]float64, n)
	for k := 0; k < 4200; k++ {
		at := rnd.Float64() * (secs - 0.1)
		env := math.Min(1, at/0.8) * math.Min(1, (secs-at)/3.5) // monte, tient, s'éteint
		if rnd.Float64() > env {
			continue
		}
		hp := lowpass(700 + rnd.Float64()*1500)
		pan, amp := rnd.Float64(), 0.4+rnd.Float64()*0.6
		i0 := int(at * sr)
		for i := 0; i < int(0.012*sr) && i0+i < n; i++ {
			y := hp.hp(rnd.Float64()*2-1) * amp * math.Exp(-float64(i)/(0.0025*sr))
			l[i0+i] += y * (1 - pan)
			r[i0+i] += y * pan
		}
	}
	normalize(l, r, -20)
	return l, r
}

// « oh ! » d'une occasion manquée
func oohSound() ([]float64, []float64) {
	rnd := rand.New(rand.NewSource(5))
	const secs = 2.6
	n := int(secs * sr)
	l, r := make([]float64, n), make([]float64, n)
	for ch, out := range [][]float64{l, r} {
		b1, b2 := bandpass(380, 3), bandpass(760, 4)
		for i := range out {
			t := float64(i) / sr
			env := math.Min(1, t/0.18) * math.Exp(-math.Max(0, t-0.5)*1.6)
			x := rnd.Float64()*2 - 1
			out[i] = (b1.run(x) + 0.5*b2.run(x)) * env * (1 + 0.1*float64(ch))
		}
	}
	normalize(l, r, -17)
	return l, r
}

func writeStereo(p string, l, r []float64) {
	n := len(l)
	data := make([]byte, n*4)
	for i := 0; i < n; i++ {
		binary.LittleEndian.PutUint16(data[i*4:], uint16(int16(clamp(l[i], -1, 1)*32767)))
		binary.LittleEndian.PutUint16(data[i*4+2:], uint16(int16(clamp(r[i], -1, 1)*32767)))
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

var footCams = []map[string]any{
	{"id": 1, "name": "CAM 1", "role": "Large"},
	{"id": 2, "name": "CAM 2", "role": "Serré"},
	{"id": 3, "name": "CAM 3", "role": "Ralentis"},
	{"id": 4, "name": "CAM 4", "role": "Bord terrain / banc"},
}

// footState : réglages du football et numéro du match, diffusés à l'interface et aux pages caméra.
func (a *App) footState() map[string]any {
	a.mu.Lock()
	c := a.cfg
	a.mu.Unlock()
	st := map[string]any{"minutes": c.FootMinutes, "autodraw": c.FootAutoDraw, "hud": c.FootHud, "detail": c.FootDetail, "cams": footCams,
		"commentary": c.FootCommentary, "commentary_ready": len(a.show.comm) > 0}
	if m := a.show.FootMatch(); m != nil {
		st["seed"] = m.Seed
		st["score"] = m.Score // score final (pour l'enseignant uniquement, jamais affiché à l'antenne)
	}
	return st
}
