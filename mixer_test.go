package main

import "testing"

func TestMixerDirectCutKeepsPreview(t *testing.T) {
	m := newMixer()
	if ch, _ := m.Apply("pgm", 3, 0, 1000, 5, true); !ch || m.PGM != 3 || m.PVW != 2 {
		t.Fatalf("touche 3 : antenne %d, préparation %d", m.PGM, m.PVW)
	}
	if ch, _ := m.Apply("pgm", 3, 0, 1100, 6, true); ch {
		t.Fatal("la même source à l'antenne ne doit pas compter comme une commutation")
	}
	if len(m.Cuts) != 2 || m.Cuts[1].T != 5 || m.Cuts[1].Src != 3 {
		t.Fatalf("bande de montage : %+v", m.Cuts)
	}
}

func TestMixerCutSwapsAndFade(t *testing.T) {
	m := newMixer() // antenne 1, préparation 2
	m.Apply("cut", 0, 0, 1000, 10, true)
	if m.PGM != 2 || m.PVW != 1 {
		t.Fatalf("CUT : antenne %d, préparation %d", m.PGM, m.PVW)
	}
	m.Apply("pvw", 4, 0, 1100, 11, true)
	m.Apply("fondu", 0, 1500, 2000, 12, true)
	if m.PGM != 4 || m.PVW != 2 || m.FadeFrom != 2 || m.FadeMs != 1500 || m.Cuts[len(m.Cuts)-1].Kind != "fondu" {
		t.Fatalf("fondu : %+v", m)
	}
	// une commande pendant le fondu le termine
	m.Apply("pvw", 1, 0, 2500, 12.5, true)
	if m.FadeFrom != 0 {
		t.Fatal("le fondu aurait dû se terminer")
	}
	// rien en préparation de différent : CUT et FONDU ne font rien
	m.Apply("pgm", 1, 0, 3000, 13, true)
	if ch, _ := m.Apply("cut", 0, 0, 3100, 14, true); ch || m.PGM != 1 {
		t.Fatal("CUT avec la même source en préparation et à l'antenne")
	}
	if _, err := m.Apply("pgm", 7, 0, 3200, 15, true); err == nil {
		t.Fatal("source 7 acceptée")
	}
}

func TestMixerSeekBackTrimsAndIdleResets(t *testing.T) {
	m := newMixer()
	m.Apply("pgm", 2, 0, 1, 10, true)
	m.Apply("pgm", 3, 0, 2, 20, true)
	m.Apply("pgm", 1, 0, 3, 30, true)
	m.Apply("pgm", 4, 0, 4, 15, true) // retour en arrière dans l'émission : ce qui suivait 15 s est effacé
	if len(m.Cuts) != 3 || m.Cuts[2].T != 15 || m.Cuts[2].Src != 4 {
		t.Fatalf("après retour en arrière : %+v", m.Cuts)
	}
	m.Apply("pgm", 2, 0, 5, 0, false) // avant le lancement : seule la source de départ compte
	if len(m.Cuts) != 1 || m.Cuts[0].Src != 2 {
		t.Fatalf("avant le lancement : %+v", m.Cuts)
	}
	m.Apply("pgm", 3, 0, 6, 8, true)
	m.Reset()
	if len(m.Cuts) != 1 || m.Cuts[0].Src != 3 || m.Cuts[0].T != 0 {
		t.Fatalf("remise à zéro : %+v", m.Cuts)
	}
}

func TestMigrateV7KeepsSDI(t *testing.T) {
	c := Config{Version: 6, Quality: "low", FootDetail: 2}
	if !migrateConfig(&c) || c.OutputMode != modeSDI || c.FadeMs != 1000 || c.FootDetail != 2 || c.Version != configVersion {
		t.Fatalf("migration 6 -> 7 : %+v", c)
	}
	if d := defaultConfig(); d.OutputMode != "" || d.FadeMs != 1000 {
		t.Fatal("premier lancement : le mode doit être demandé")
	}
	if validOutputMode("local") != modeLocal || validOutputMode("x") != "" || validFade(50) != 200 || validFade(9000) != 3000 {
		t.Fatal("validation du mode ou du fondu")
	}
}
