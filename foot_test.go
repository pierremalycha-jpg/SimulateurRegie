package main

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"testing"
)

// Statistiques sur une série de tirages : utile pour régler la simulation (go test -run FootStats -v).
func TestFootStats(t *testing.T) {
	if os.Getenv("FOOTSTATS") == "" {
		t.Skip("FOOTSTATS=1 pour afficher les statistiques")
	}
	for _, L := range []float64{300, 480, 900} {
		for seed := int64(1); seed <= 8; seed++ {
			m := GenerateMatch(seed, L)
			c := map[string]int{}
			for _, e := range m.Events {
				c[e.K]++
			}
			b, _ := json.Marshal(m)
			t.Logf("L=%v seed=%d essais=%d score=%v fin=%.0f ralentis=%d cam4=%d taille=%d ko : %v", L, seed, m.Tries, m.Score, m.End, len(m.Replays), len(m.Cam4), len(b)/1024, c)
			if bad := m.Check(); len(bad) > 0 {
				t.Errorf("anomalies : %v", bad)
			}
		}
	}
}

func TestFootMatchIsValid(t *testing.T) {
	for seed := int64(1); seed <= 12; seed++ {
		m := GenerateMatch(seed, 480)
		if bad := m.Check(); len(bad) > 0 {
			t.Fatalf("graine %d : %v", seed, bad)
		}
		p := paramsFor(480)
		goals := m.Score[0] + m.Score[1]
		if goals < p.goalsMin || goals > p.goalsMax {
			t.Errorf("graine %d : %d buts hors de la fourchette [%d, %d]", seed, goals, p.goalsMin, p.goalsMax)
		}
		if m.End < m.Pre+480-0.01 || m.End > m.Pre+480+45 {
			t.Errorf("graine %d : fin du match à %.1f s", seed, m.End)
		}
	}
}

func TestFootDeterministic(t *testing.T) {
	a, b := GenerateMatch(42, 300), GenerateMatch(42, 300)
	if a.Tracks != b.Tracks || len(a.Events) != len(b.Events) {
		t.Fatal("une même graine doit donner exactement le même match")
	}
	c := GenerateMatch(43, 300)
	if a.Tracks == c.Tracks {
		t.Fatal("deux graines différentes doivent donner deux matchs différents")
	}
}

func TestFootReplaysFitStoppages(t *testing.T) {
	n := 0
	for seed := int64(1); seed <= 10; seed++ {
		m := GenerateMatch(seed, 480)
		for _, r := range m.Replays {
			n++
			// le ralenti doit finir avant la reprise du jeu qui suit
			for _, e := range m.Events {
				if e.Restart > 0 && e.T <= r.Start && e.Restart > r.Start && r.Start+r.Dur > e.Restart {
					t.Errorf("graine %d : ralenti %.1f-%.1f déborde sur la reprise de %.1f", seed, r.Start, r.Start+r.Dur, e.Restart)
				}
			}
			if math.Abs(r.Rate-0.5) > 1e-9 {
				t.Errorf("vitesse de ralenti inattendue %v", r.Rate)
			}
		}
	}
	if n == 0 {
		t.Fatal("aucun ralenti sur 10 matchs")
	}
}

// Les sons du stade suivent la sortie des voix : d'origine, la sortie 4 (le seul désembarqueur de la régie).
func TestFootSoundChannels(t *testing.T) {
	a := &App{cfg: defaultConfig()}
	s := &Show{app: a}
	for v, want := range map[string]string{"media": "[4]", "": "[4]", "cams": "[1 2 3 4]", "cam1": "[1]"} {
		a.cfg.VoiceOutput = v
		if got := fmt.Sprint(s.footChannels()); got != want {
			t.Errorf("voix %q : sons du stade sur %s, attendu %s", v, got, want)
		}
	}
}

// Avant le match : personne sur le terrain au début, tout le monde aligné face aux caméras, puis coup d'envoi.
func TestFootWalkOutAndLineup(t *testing.T) {
	m := GenerateMatch(3, 300)
	f0, fl := m.frameAt(0.5), m.frameAt(m.LineupT+3)
	for i := 0; i <= pARFar; i++ {
		if !math.IsNaN(m.trX[i][f0]) {
			t.Fatalf("personne %d déjà sur le terrain avant l'entrée des joueurs", i)
		}
		s := lineupSpot(i)
		if d := math.Hypot(m.trX[i][fl]-s.X, m.trZ[i][fl]-s.Z); d > 0.8 {
			t.Fatalf("personne %d à %.1f m de sa place dans l'alignement", i, d)
		}
	}
	if m.Events[0].K != "walkout" || m.Events[1].K != "lineup" || m.Events[2].K != "kickoff" || m.Events[2].T != m.Pre {
		t.Fatalf("avant-match inattendu : %v %v %v", m.Events[0], m.Events[1], m.Events[2])
	}
}

// Les ralentis commencent et finissent sur une image figée (pas de volet : la transition se fait au mélangeur).
func TestFootReplayHolds(t *testing.T) {
	m := GenerateMatch(5, 480)
	for _, r := range m.Replays {
		if r.Hold0 <= 0 || r.Hold1 <= 0 || r.Dur <= r.Hold0+r.Hold1 {
			t.Fatalf("ralenti sans image figée : %+v", r)
		}
	}
}

// Commentaires : jamais deux phrases en même temps, un commentaire pour chaque but, les bonnes équipes.
func TestFootCommentary(t *testing.T) {
	bank := loadCommentary("build/medias")
	if len(bank) < 40 {
		t.Skip("banque de commentaires absente (build/medias/COMMENTAIRE)")
	}
	for seed := int64(1); seed <= 8; seed++ {
		m := GenerateMatch(seed, 480)
		calls := buildCommentary(m, bank)
		for i := 1; i < len(calls); i++ {
			if calls[i].T < calls[i-1].T+calls[i-1].Dur {
				t.Fatalf("graine %d : %s et %s se chevauchent", seed, calls[i-1].ID, calls[i].ID)
			}
		}
		for _, e := range m.Events {
			if e.K != "goal" {
				continue
			}
			want := []string{"goal_h", "goal_a"}[e.Team]
			ok := false
			for _, c := range calls {
				if c.T >= e.T && c.T < e.T+2 && len(c.ID) > 6 && c.ID[:6] == want {
					ok = true
				}
			}
			if !ok {
				t.Fatalf("graine %d : but à %.1f s sans commentaire de la bonne équipe", seed, e.T)
			}
		}
	}
}
