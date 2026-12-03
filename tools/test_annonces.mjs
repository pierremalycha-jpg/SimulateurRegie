// Vérifie le calcul des annonces de la scripte (websrc/annonces.js) sur l'émission fournie et sur des cas limites.
// Usage : node tools/test_annonces.mjs      (depuis la racine du dépôt)
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { plateauCues, footCues, due, mediaKind, plateauCountdown, Scripte } from '../websrc/annonces.js';

const bank = JSON.parse(readFileSync(new URL('../web/annonces/annonces.json', import.meta.url)));
const durs = Object.fromEntries(Object.entries(bank).map(([k, v]) => [k, v.dur]));
const sc = JSON.parse(readFileSync(new URL('../build/medias/ETOILES/scenario.json', import.meta.url)));
const at = (cues, id) => cues.filter((c) => c.id === id).map((c) => c.t);
const near = (a, b) => Math.abs(a - b) < 0.002;
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok  ' + name); };

ok('chaque annonce citée existe dans web/annonces', () => {
  const ids = new Set([...plateauCues(sc, durs), ...footCues({ pre: 66, end: 546, replays: [{ start: 100, dur: 9 }] }, true, durs)].map((c) => c.id));
  for (const id of [...ids, 'show_end', 'test']) assert.ok(bank[id], 'fichier manquant : ' + id);
  for (const k of ['gen', 'rep', 'pub', 'med']) for (const s of ['in60', 'in30', 'in10', 'end60', 'end30', 'end10']) assert.ok(bank[`${k}_${s}`], `${k}_${s}`);
});

ok('famille du média d\'après le nom du clip', () => {
  assert.deepEqual(['GENERIQUE', 'generique_fin', 'REPORTAGE', 'PUB', 'MonClip', ''].map(mediaKind), ['gen', 'gen', 'rep', 'pub', 'med', 'med']);
  assert.deepEqual(['HC_GENERIQUE', 'HC_GENERIQUE_FIN', 'HC_REPORTAGE_1', 'HC_PUB_2', 'HC_AUTRE', 'PUBLICITE_X_PUB'].map(mediaKind), ['gen', 'gen', 'rep', 'pub', 'med', 'pub']);
});

const cues = plateauCues(sc, durs);
const medias = sc.items.filter((i) => i.type === 'media');
ok('émission fournie : décompte 5-4-3-2-1-top avant chaque média et avant chaque fin de média', () => {
  for (const m of medias) {
    const E = m.start + m.dur;
    for (let k = 1; k <= 5; k++) {
      assert.ok(at(cues, 'n' + k).some((t) => near(t, m.start - k)), `« ${k} » avant ${m.clip}`);
      assert.ok(at(cues, 'n' + k).some((t) => near(t, E - k)), `« ${k} » avant la fin de ${m.clip}`);
    }
    assert.ok(at(cues, 'top').some((t) => near(t, m.start)), 'top de ' + m.clip);
  }
  // le dernier média finit avec l'émission : pas de « top », c'est « Fin de l'émission » qui est dit
  assert.ok(!at(cues, 'top').some((t) => near(t, sc.duration)));
  assert.equal(cues[0].id, 'n5'); assert.ok(near(cues[0].t, 0), 'le décompte part dès le lancement');
});

ok('émission fournie : annonces « dans … » aux bons instants', () => {
  const rep = medias.find((m) => m.clip === 'REPORTAGE'), pub = medias.find((m) => m.clip === 'PUB');
  assert.ok(near(at(cues, 'rep_in60')[0], rep.start - 60)); assert.ok(near(at(cues, 'rep_in30')[0], rep.start - 30)); assert.ok(near(at(cues, 'rep_in10')[0], rep.start - 10));
  assert.ok(near(at(cues, 'rep_end30')[0], rep.start + rep.dur - 30)); assert.ok(near(at(cues, 'rep_end10')[0], rep.start + rep.dur - 10));
  assert.equal(at(cues, 'rep_end60').length, 0, 'le reportage dure moins de 75 s');
  assert.ok(near(at(cues, 'pub_in30')[0], pub.start - 30)); assert.ok(near(at(cues, 'pub_end10')[0], pub.start + pub.dur - 10));
  assert.equal(at(cues, 'gen_in10').length >= 1, true, 'générique de fin annoncé');
  assert.equal(at(cues, 'gen_end10').length, 0, 'génériques trop courts pour « fin dans dix secondes »');
});

ok('aucune annonce n\'en recouvre une autre', () => {
  for (const list of [cues, footCues({ pre: 66, end: 546, replays: [{ start: 100, dur: 9 }, { start: 111, dur: 8 }, { start: 532, dur: 9 }] }, true, durs)])
    for (let i = 1; i < list.length; i++) assert.ok(list[i].t >= list[i - 1].t + list[i - 1].d - 0.001, `${list[i - 1].id}@${list[i - 1].t} recouvre ${list[i].id}@${list[i].t}`);
});

ok('une phrase gênée par un décompte est avancée (4 s au plus), sinon abandonnée ; jamais retardée ni fausse', () => {
  // émission fournie : « Fin de l'émission dans une minute » tomberait en plein décompte de fin de pub : elle n'est pas dite
  assert.equal(at(cues, 'show_end60').length, 0);
  // « une minute » tomberait sur « Fin du média dans dix secondes » (plus urgent) : elle est dite 3,5 s plus tôt
  const s3 = { duration: 151, items: [{ type: 'media', clip: 'X', start: 20, dur: 80 }] };
  const c3 = plateauCues(s3, durs), e = at(c3, 'show_end60');
  assert.ok(near(at(c3, 'med_end10')[0], 90)); assert.equal(e.length, 1); assert.ok(near(e[0], 87.5), 'show_end60 à ' + e[0]);
  // émission sans rien autour : dite exactement une minute avant la fin
  assert.ok(near(at(plateauCues({ duration: 300, items: [{ type: 'media', clip: 'X', start: 20, dur: 20 }] }, durs), 'show_end60')[0], 240));
});

ok('deux médias enchaînés : un seul « top » à la jonction', () => {
  const s2 = { duration: 100, items: [{ type: 'media', clip: 'A', start: 10, dur: 20 }, { type: 'media', clip: 'PUB', start: 30, dur: 20 }] };
  assert.equal(at(plateauCues(s2, durs), 'top').filter((t) => near(t, 30)).length, 1);
});

ok('deux médias séparés de 3 s : le « top » de fin du premier n\'est pas recouvert par le décompte du second', () => {
  const s4 = { duration: 100, items: [{ type: 'media', clip: 'A', start: 10, dur: 20 }, { type: 'media', clip: 'PUB', start: 33, dur: 20 }] };
  const c4 = plateauCues(s4, durs), i = c4.findIndex((c) => c.id === 'top' && near(c.t, 30));
  assert.ok(i >= 0, 'top de fin à 30'); assert.equal(c4[i + 1].id, 'n2'); assert.ok(near(c4[i + 1].t, 31));
  assert.ok(!c4.some((c) => c.id !== 'top' && near(c.t, 30)), 'rien d\'autre à l\'instant du top');
});

ok('pause puis reprise : la dernière annonce n\'est pas redite ; reprise plus tôt (réplique rejouée) : elle l\'est', () => {
  const said = []; const s = new Scripte((id) => said.push(id)); s.setCues(cues, sc.duration);
  let now; for (now = 0; now < 2.1; now += 0.04) s.tick(now, true, false);   // « cinq, quatre, trois »
  s.tick(now, false, false);                                                 // pause juste après « trois »
  for (let t = now; t < 3.2; t += 0.04) s.tick(t, true, false);              // reprise au même endroit
  assert.deepEqual(said, ['n5', 'n4', 'n3', 'n2']);
  s.tick(3.2, false, false); for (let t = 1.9; t < 2.2; t += 0.04) s.tick(t, true, false); // reprise plus tôt
  assert.deepEqual(said, ['n5', 'n4', 'n3', 'n2', 'n3']);
  // remise à zéro puis nouveau lancement : le décompte repart bien de « cinq »
  said.length = 0; s.tick(0, false, true); for (let t = 0.02; t < 1.2; t += 0.04) s.tick(t, true, false);
  assert.deepEqual(said, ['n5', 'n4']);
});

ok('émission sans média, scénario vide', () => {
  assert.deepEqual(plateauCues({ duration: 30, items: [] }, durs), []);
  assert.deepEqual(plateauCues(null, durs), []);
  assert.deepEqual(plateauCues({ duration: 200, items: [{ type: 'line', start: 0, dur: 3 }] }, durs).map((c) => c.id), ['show_end60']);
});

ok('football : coup d\'envoi, fin du match, ralentis (option)', () => {
  const m = { pre: 66, end: 546, replays: [{ start: 100, dur: 9 }] };
  const f = footCues(m, true, durs);
  assert.ok(near(at(f, 'ko_in30')[0], 36)); assert.ok(near(at(f, 'ko_in10')[0], 56));
  assert.ok(near(at(f, 'match_end60')[0], 486)); assert.ok(near(at(f, 'match_end10')[0], 536));
  assert.ok(near(at(f, 'replay_ready')[0], 96)); assert.ok(near(at(f, 'replay_end')[0], 106.5));
  const g = footCues(m, false, durs);
  assert.equal(at(g, 'replay_ready').length + at(g, 'replay_end').length, 0, 'ralentis non annoncés si la case est décochée');
});

ok('lecture : chaque annonce est dite une fois, à 40 ms près ; rien n\'est récité après un saut', () => {
  const said = []; let now = 0; const s = new Scripte((id) => said.push([id, now]));
  s.setCues(cues, sc.duration);
  for (now = 0; now < 20; now += 0.04) s.tick(now, true, false);          // lancement : décompte puis générique
  assert.deepEqual(said.slice(0, 6).map((x) => x[0]), ['n5', 'n4', 'n3', 'n2', 'n1', 'top']);
  for (const [id, t] of said.slice(0, 6)) { const c = cues.find((k) => k.id === id && Math.abs(k.t - t) < 0.5); assert.ok(c && t - c.t < 0.041 && t >= c.t - 1e-9, `${id} dit à ${t}`); }
  said.length = 0;
  for (now = 120; now < 120.2; now += 0.04) s.tick(now, true, false);     // saut loin dans le conducteur
  assert.deepEqual(said, [], 'rien à réciter après le saut');
  s.tick(120.2, false, false); s.tick(120.2, false, false);               // pause
  assert.deepEqual(said, []);
  for (now = sc.duration - 2; now < sc.duration + 0.2; now += 0.04) s.tick(now, true, false);
  said.length = 0; s.tick(0, false, true);                                // l'émission se termine d'elle-même
  assert.deepEqual(said.map((x) => x[0]), ['show_end']);
  said.length = 0; for (now = 60; now < 61; now += 0.04) s.tick(now, true, false); s.tick(0, false, true); // remise à zéro en cours de route
  assert.ok(!said.some((x) => x[0] === 'show_end'), 'pas de « fin de l\'émission » sur une remise à zéro');
});

ok('due() ne rattrape pas une annonce en retard de plus de 0,6 s', () => {
  const c = [{ t: 10, id: 'a' }, { t: 12, id: 'b' }];
  assert.deepEqual(due(c, 9.9, 10.02).map((x) => x.id), ['a']);
  assert.deepEqual(due(c, 9, 11).map((x) => x.id), []);
  assert.deepEqual(due(c, 10, 10.5).map((x) => x.id), []);
});

ok('décompte affiché : prochain média, fin du média, fin de l\'émission', () => {
  const rep = medias.find((m) => m.clip === 'REPORTAGE');
  let c = plateauCountdown(sc, rep.start - 12); assert.equal(c.kind, 'in'); assert.ok(near(c.left, 12)); assert.ok(c.label.startsWith('Reportage'));
  c = plateauCountdown(sc, rep.start + 10); assert.equal(c.kind, 'end'); assert.ok(near(c.left, rep.dur - 10));
  c = plateauCountdown({ duration: 50, items: [] }, 20); assert.ok(near(c.left, 30));
});

console.log(`\n${n} vérifications réussies.`);
console.log('Chronologie des annonces de l\'émission fournie :');
console.log(cues.map((c) => `${c.t.toFixed(1).padStart(6)}  ${bank[c.id].text}`).join('\n'));
