package main

import (
	"math"
	"math/rand"
	"path/filepath"
	"sort"
)

// Commentaires du match « comme à la télé » : des phrases enregistrées à l'avance (voix générées avec
// Higgsfield, dossier medias/COMMENTAIRE) sont choisies et placées selon les actions du match tiré au sort.
// Deux phrases ne se chevauchent jamais ; une action importante (but, fin du match) passe avant une phrase
// de remplissage.

type CommPhrase struct {
	ID    string  `json:"id"`
	K     string  `json:"k"`
	Team  int     `json:"team"` // 0, 1, 2 (match nul) ; -1 : toutes équipes
	Voice string  `json:"voice"`
	Text  string  `json:"text"`
	Dur   float64 `json:"dur"`
}

// Call : une phrase du commentaire, à l'instant T (temps d'émission)
type Call struct {
	T    float64 `json:"t"`
	ID   string  `json:"id"`
	Dur  float64 `json:"d"`
	Text string  `json:"text"`
}

func loadCommentary(medias string) []CommPhrase {
	var bank []CommPhrase
	if loadJSON(filepath.Join(medias, "COMMENTAIRE", "commentaire.json"), &bank) != nil {
		return nil
	}
	return bank
}

type commCand struct {
	t, maxDelay float64
	k           string
	team, prio  int
}

// buildCommentary place les phrases du commentaire sur la chronologie du match.
func buildCommentary(m *Match, bank []CommPhrase) []Call {
	if len(bank) == 0 {
		return nil
	}
	r := rand.New(rand.NewSource(m.Seed*13 + 5))
	pools := map[string][]CommPhrase{}
	next := map[string]int{}
	pick := func(k string, team int) *CommPhrase {
		key := k + string(rune('0'+team+1))
		if _, ok := pools[key]; !ok {
			var l []CommPhrase
			for _, p := range bank {
				if p.K == k && (p.Team == -1 || p.Team == team || team < 0) {
					l = append(l, p)
				}
			}
			r.Shuffle(len(l), func(i, j int) { l[i], l[j] = l[j], l[i] })
			pools[key] = l
		}
		l := pools[key]
		if len(l) == 0 {
			return nil
		}
		p := l[next[key]%len(l)] // on fait le tour des variantes avant d'en répéter une
		next[key]++
		return &p
	}
	var cands []commCand
	add := func(t float64, k string, team, prio int) {
		d := 2.5
		if prio >= 4 {
			d = 1.2
		}
		cands = append(cands, commCand{t: t, maxDelay: d, k: k, team: team, prio: prio})
	}
	first := true
	for _, e := range m.Events {
		switch e.K {
		case "walkout":
			add(e.T+1.5, "intro", -1, 4)
		case "lineup":
			add(e.T+1.5, "lineup", -1, 3)
		case "kickoff":
			if first {
				add(e.T+0.2, "kickoff", -1, 4)
				first = false
			}
		case "goal":
			add(e.T+0.15, "goal", e.Team, 6)
			if e.Restart > 0 {
				add(e.Restart+0.1, "restart", -1, 1)
			}
		case "penalty":
			add(e.T+0.8, "penalty", -1, 5)
		case "save":
			add(e.T+0.1, "save", -1, 4)
		case "wide":
			if e.Big {
				add(e.T+0.9, "near", -1, 3)
			} else {
				add(e.T+1.0, "wide", -1, 1)
			}
		case "blocked":
			add(e.T+0.5, "blocked", -1, 2)
		case "foul":
			add(e.T+0.8, "foul", -1, 2)
		case "yellow":
			add(e.T+0.1, "yellow", -1, 3)
		case "corner":
			add(e.T+0.6, "corner", -1, 1)
		case "offside":
			add(e.T+0.4, "offside", -1, 2)
		case "sub":
			add(e.T-2, "sub", e.Team, 2)
		case "end":
			add(e.T+0.3, "end", -1, 5)
			res := 2
			if m.Score[0] > m.Score[1] {
				res = 0
			} else if m.Score[1] > m.Score[0] {
				res = 1
			}
			add(e.T+4.2, "result", res, 4)
		}
	}
	for _, rp := range m.Replays {
		add(rp.Start+rp.Hold0+0.3, "replay", -1, 2)
	}
	sort.SliceStable(cands, func(i, j int) bool {
		if cands[i].prio != cands[j].prio {
			return cands[i].prio > cands[j].prio
		}
		return cands[i].t < cands[j].t
	})
	var calls []Call
	free := func(t, d float64, prio int, evict bool) bool {
		for i := 0; i < len(calls); i++ {
			c := calls[i]
			if t < c.T+c.Dur+0.25 && c.T < t+d+0.25 {
				if !evict {
					return false
				}
				calls = append(calls[:i], calls[i+1:]...) // une phrase moins importante s'efface
				i--
			}
		}
		return true
	}
	place := func(c commCand) {
		p := pick(c.k, c.team)
		if p == nil {
			return
		}
		for dt := 0.0; dt <= c.maxDelay+1e-9; dt += 0.25 {
			if free(c.t+dt, p.Dur, c.prio, false) {
				calls = append(calls, Call{T: round2(c.t + dt), ID: p.ID, Dur: p.Dur, Text: p.Text})
				return
			}
		}
		if c.prio >= 5 { // but, penalty, fin du match : priorité absolue
			free(c.t, p.Dur, c.prio, true)
			calls = append(calls, Call{T: round2(c.t), ID: p.ID, Dur: p.Dur, Text: p.Text})
		}
	}
	for _, c := range cands {
		place(c)
	}
	// phrases d'ambiance dans les moments calmes du jeu
	sort.Slice(calls, func(i, j int) bool { return calls[i].T < calls[j].T })
	busy := append([]Call{}, calls...)
	prevEnd := m.Pre + 6
	for i := 0; i <= len(busy); i++ {
		gapEnd := m.End - 4
		if i < len(busy) {
			gapEnd = math.Min(gapEnd, busy[i].T)
		}
		for t := prevEnd + 9 + r.Float64()*6; t+4 < gapEnd-2; t += 14 + r.Float64()*10 {
			if p := pick("filler", -1); p != nil && t+p.Dur < gapEnd-1.5 {
				calls = append(calls, Call{T: round2(t), ID: p.ID, Dur: p.Dur, Text: p.Text})
				t += p.Dur
			}
		}
		if i < len(busy) {
			prevEnd = math.Max(prevEnd, busy[i].T+busy[i].Dur)
		}
	}
	sort.Slice(calls, func(i, j int) bool { return calls[i].T < calls[j].T })
	return calls
}
