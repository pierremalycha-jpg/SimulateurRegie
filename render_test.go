package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func testApp(tier int) *App {
	a := &App{cfg: defaultConfig(), render: newRenderState()}
	a.cfg.AutoTier = tier
	a.render.settle = time.Now().Add(-time.Second)
	a.caspar = &Caspar{app: a, state: "ready"}
	return a
}

// trois caméras envoient la même mesure
func report(a *App, fps, long int, playing bool) bool {
	ch := false
	for id := 1; id <= 3; id++ {
		ch = a.camReport(id, fps, a.tierLocked(), long, "GPU test", playing) || ch
	}
	return ch
}

func TestDefaultsStartAt25(t *testing.T) {
	a := testApp(defaultConfig().AutoTier)
	if a.tierLocked() != 3 || tierDiv(a.tierLocked()) != 2 {
		t.Fatalf("le réglage automatique doit partir du 1080p à 25 images/s (niveau 3), obtenu %d", a.tierLocked())
	}
}

func TestStableStaysPut(t *testing.T) {
	a := testApp(2)
	for i := 0; i < 20; i++ {
		if report(a, 25, 0, false) {
			t.Fatal("aucun changement attendu quand la cadence est tenue")
		}
	}
}

func TestStepDownNeedsSustainedLowRate(t *testing.T) {
	a := testApp(2)
	if report(a, 18, 20, false) {
		t.Fatal("ne doit pas réagir à la première mesure basse")
	}
	a.render.lowSince = time.Now().Add(-7 * time.Second)
	if !report(a, 18, 20, false) || a.cfg.AutoTier != 3 {
		t.Fatalf("attendu niveau 3, obtenu %d", a.cfg.AutoTier)
	}
	// pendant la stabilisation, plus rien ne bouge
	if report(a, 5, 90, false) {
		t.Fatal("pas de décision pendant la période de stabilisation")
	}
}

func TestLateFramesAloneTrigger(t *testing.T) {
	a := testApp(2)
	a.render.lowSince = time.Now().Add(-7 * time.Second)
	if !report(a, 25, 8, false) || a.cfg.AutoTier != 3 {
		t.Fatalf("8 %% d'images en retard doivent faire alléger (niveau %d)", a.cfg.AutoTier)
	}
}

func TestLadderEndsFrozen(t *testing.T) {
	a := testApp(5)
	a.render.lowSince = time.Now().Add(-7 * time.Second)
	if !report(a, 10, 60, false) || !a.render.frozen || a.cfg.AutoTier != 5 {
		t.Fatalf("au dernier niveau, on s'arrête et on l'explique (niveau %d, figé %v)", a.cfg.AutoTier, a.render.frozen)
	}
}

func TestAutoTriesSmoothedEdgesOnce(t *testing.T) {
	a := testApp(3)
	report(a, 25, 0, false)
	a.render.okSince = time.Now().Add(-91 * time.Second)
	if !report(a, 25, 0, false) || a.cfg.AutoTier != 2 {
		t.Fatalf("essai du niveau 2 (contours lissés) attendu, obtenu %d", a.cfg.AutoTier)
	}
}

func TestAutoNeverGoesTo50(t *testing.T) {
	a := testApp(2)
	report(a, 25, 0, false)
	a.render.okSince = time.Now().Add(-500 * time.Second)
	if report(a, 25, 0, false) || a.cfg.AutoTier != 2 {
		t.Fatalf("le réglage automatique ne doit pas passer seul à 50 images/s (niveau %d)", a.cfg.AutoTier)
	}
}

func TestSteady24IsAccepted(t *testing.T) {
	a := testApp(2)
	for i := 0; i < 10; i++ {
		a.render.lowSince = time.Now().Add(-60 * time.Second)
		if report(a, 24, 0, false) {
			t.Fatal("24 images/s régulières (pour 25) ne doivent pas faire alléger le rendu")
		}
	}
}

func TestStepUpTrialAndFallback(t *testing.T) {
	a := testApp(4)
	report(a, 25, 0, false)
	a.render.okSince = time.Now().Add(-91 * time.Second)
	if report(a, 25, 0, true) {
		t.Fatal("pas d'essai de remontée pendant l'émission")
	}
	if !report(a, 25, 0, false) || a.cfg.AutoTier != 3 || a.render.tryFrom != 4 {
		t.Fatalf("essai de remontée attendu vers 3, obtenu %d", a.cfg.AutoTier)
	}
	a.render.settle = time.Now().Add(-time.Second)
	if !report(a, 18, 15, false) || a.cfg.AutoTier != 4 || !a.cfg.AutoSettled {
		t.Fatalf("retour immédiat au niveau 4 attendu, obtenu %d", a.cfg.AutoTier)
	}
	// un seul essai par lancement
	a.render.settle = time.Now().Add(-time.Second)
	report(a, 25, 0, false)
	a.render.okSince = time.Now().Add(-200 * time.Second)
	if report(a, 25, 0, false) {
		t.Fatal("un seul essai de remontée par lancement")
	}
}

func TestTrialAbortsWhenShowStarts(t *testing.T) {
	a := testApp(4)
	report(a, 25, 0, false)
	a.render.okSince = time.Now().Add(-91 * time.Second)
	report(a, 25, 0, false)
	if a.cfg.AutoTier != 3 {
		t.Fatal("essai attendu")
	}
	if !report(a, 25, 0, true) || a.cfg.AutoTier != 4 {
		t.Fatalf("l'essai doit s'interrompre au début de l'émission (niveau %d)", a.cfg.AutoTier)
	}
}

func TestManualQualityNeverMoves(t *testing.T) {
	a := testApp(2)
	a.cfg.Quality = "high"
	a.render.lowSince = time.Now().Add(-60 * time.Second)
	if report(a, 5, 100, false) {
		t.Fatal("une qualité choisie à la main ne doit pas être modifiée")
	}
}

func TestMigrationFromOlderVersions(t *testing.T) {
	c := defaultConfig()
	c.Version, c.Quality, c.AutoTier, c.BufferDepth = 2, "high", 6, 10
	if !migrateConfig(&c) || c.Quality != "auto" || c.AutoTier != defaultTier || c.BufferDepth != 10 {
		t.Fatalf("migration v2 -> v3 incorrecte : %+v", c)
	}
	c = defaultConfig()
	c.Version, c.Quality, c.FootMinutes, c.FootHud, c.VoiceOutput = 4, "high", 0, false, "cams"
	if !migrateConfig(&c) || c.Quality != "high" || c.VoiceOutput != "cams" || c.FootMinutes != 8 || !c.FootHud || !c.FootAutoDraw {
		t.Fatalf("migration v4 -> v5 incorrecte (qualité et sortie des voix doivent être gardées) : %+v", c)
	}
	c = defaultConfig()
	c.Version, c.BufferDepth = 0, 0
	migrateConfig(&c)
	if c.BufferDepth != 6 || c.Version != configVersion {
		t.Fatalf("migration v1 incorrecte : %+v", c)
	}
	// v3 -> v4 : les voix passent sur la sortie MÉDIA, la qualité réglée n'est pas touchée
	c = defaultConfig()
	c.Version, c.Quality, c.AutoTier, c.AudioOnCams, c.VoiceOutput = 3, "low", 4, true, ""
	if !migrateConfig(&c) || c.VoiceOutput != "media" || c.Quality != "low" || c.AutoTier != 4 {
		t.Fatalf("migration v3 -> v4 incorrecte : %+v", c)
	}
}

func TestVoiceChannels(t *testing.T) {
	for v, want := range map[string][]int{"media": {4}, "": {4}, "cams": {1, 2, 3}, "cam1": {1}} {
		got := voiceChannels(Config{VoiceOutput: v})
		if fmt.Sprint(got) != fmt.Sprint(want) {
			t.Fatalf("voix %q : canaux %v, attendu %v", v, got, want)
		}
	}
}

func TestDuplicateDevice(t *testing.T) {
	if duplicateDevice(defaultConfig().Outputs) != 0 {
		t.Fatal("le réglage d'origine n'a pas de doublon")
	}
	if duplicateDevice([]Output{{"cam1", 1}, {"cam2", 1}, {"cam3", 0}, {"media", 0}}) != 1 {
		t.Fatal("doublon non détecté")
	}
}

func TestScore(t *testing.T) {
	a := testApp(2)
	if a.perf().Score != -1 {
		t.Fatal("sans mesure, pas de note")
	}
	report(a, 25, 0, false)
	if p := a.perf(); p.Score != 9 {
		t.Fatalf("25 images/s régulières : 9 attendu, obtenu %v", p.Score)
	}
	report(a, 15, 40, false)
	if p := a.perf(); p.Score > 3 {
		t.Fatalf("15 images/s et 40 %% de retard : note basse attendue, obtenu %v", p.Score)
	}
	// les pages tiennent la cadence mais un canal CasparCG est ralenti : la note doit chuter
	report(a, 25, 0, false)
	for i := 0; i < 4; i++ {
		a.caspar.speed[i], a.caspar.speedOK[i], a.caspar.speedAt[i] = 100, true, time.Now()
	}
	a.caspar.speed[2] = 96 // une image perdue par seconde
	if p := a.perf(); p.Score > 7 {
		t.Fatalf("canal à 96 %% : note de 7 au plus attendue, obtenu %v (%s)", p.Score, p.Detail)
	}
	a.caspar.speed[2] = 80
	if p := a.perf(); p.Score > 2 {
		t.Fatalf("canal à 80 %% : note très basse attendue, obtenu %v", p.Score)
	}
	a.caspar.speed[2] = 100
	report(a, 25, 5, false)
	if p := a.perf(); p.Score > 7 {
		t.Fatalf("5 %% d'images en retard : 7 au plus, obtenu %v", p.Score)
	}
	b := testApp(1)
	b.cfg.Quality = "medium" // 50 images/s choisi à la main
	report(b, 50, 0, false)
	if p := b.perf(); p.Score != 10 {
		t.Fatalf("50 images/s sans retard : 10 attendu, obtenu %v", p.Score)
	}
}

func TestMigrationToV6(t *testing.T) {
	c := defaultConfig()
	c.Version, c.FootDetail, c.FootCommentary, c.Quality = 5, 0, false, "low"
	if !migrateConfig(&c) || !c.FootCommentary || c.FootDetail != 1 || c.Quality != "low" {
		t.Fatalf("migration v5 -> v6 incorrecte : %+v", c)
	}
}

func TestMigrationToV7(t *testing.T) {
	// 1.6 -> 1.7 : la scripte arrive, activée ; aucun autre réglage ne bouge
	c := defaultConfig()
	c.Version, c.Scripte, c.ScripteVolume, c.ScripteReplays = 6, false, 0, false
	c.Quality, c.VoiceOutput, c.FootDetail, c.FootCommentary = "low", "cams", 2, false
	if !migrateConfig(&c) || !c.Scripte || c.ScripteVolume != 80 || !c.ScripteReplays {
		t.Fatalf("scripte pas activée par la migration : %+v", c)
	}
	if c.Quality != "low" || c.VoiceOutput != "cams" || c.FootDetail != 2 || c.FootCommentary {
		t.Fatalf("la migration vers la v7 a touché à d'autres réglages : %+v", c)
	}
	// un réglage déjà en v7 n'est pas réécrit (l'enseignant a pu couper la scripte)
	c.Scripte = false
	if migrateConfig(&c) || c.Scripte {
		t.Fatalf("un config.json à jour ne doit pas être modifié")
	}
	// messages : un par étape franchie (depuis la 1.6 : la scripte de la 1.7 et les personnages de la 1.8)
	if n := migrationNotes(6, c); len(n) != 2 || !strings.Contains(n[0], "scripte") || !strings.Contains(n[1], "personnages") {
		t.Fatalf("messages de migration depuis la v6 : %v", n)
	}
	if n := migrationNotes(7, c); len(n) != 1 || !strings.Contains(n[0], "personnages") {
		t.Fatalf("messages de migration depuis la v7 : %v", n)
	}
	if n := migrationNotes(3, c); len(n) != 5 {
		t.Fatalf("messages de migration depuis la v3 : %v", n)
	}
}

func TestReportTail(t *testing.T) {
	b := []byte("ligne 1\nligne 2\nligne 3\n")
	if got := string(tail(b, 100)); got != string(b) {
		t.Fatalf("un petit fichier doit rester entier : %q", got)
	}
	got := string(tail(b, 12))
	if !strings.HasSuffix(got, "ligne 3\n") || strings.Contains(got, "ligne 1") || !strings.HasPrefix(got, "[début") {
		t.Fatalf("fin de fichier mal coupée : %q", got)
	}
}

func TestReportFiles(t *testing.T) {
	dir := t.TempDir()
	for _, n := range []string{"performance.csv", "agents.csv", "caspar_2026-11-30.log", "caspar_2026-12-02.log", "dernier-rapport.zip"} {
		os.WriteFile(filepath.Join(dir, n), []byte("x"), 0o644)
	}
	os.Mkdir(filepath.Join(dir, "data"), 0o755)
	got := strings.Join(reportFiles(dir), ",")
	if got != "agents.csv,caspar_2026-12-02.log,performance.csv" {
		t.Fatalf("fichiers du rapport : %s", got)
	}
}
