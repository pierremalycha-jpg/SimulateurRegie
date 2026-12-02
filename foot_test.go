package main

import (
	"encoding/json"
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
