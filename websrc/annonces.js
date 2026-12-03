// La « scripte » : une voix qui annonce les décomptes (« Reportage dans trente secondes… cinq, quatre,
// trois, deux, un, top ! »). Elle est jouée par le navigateur de l'interface, donc par la sortie audio
// de l'ordinateur : elle ne passe jamais par CasparCG et ne peut pas se retrouver dans le SDI.
// Les fichiers (web/annonces/*.mp3) sont embarqués dans l'exécutable.
//
// Ce module ne contient que du calcul (pas d'accès à la page) pour pouvoir être testé avec Node :
// voir tools/test_annonces.mjs.

// Durées des annonces (s), relues depuis annonces.json ; valeurs de secours si le fichier manque.
const DEFAULT_DUR = 2.4;
const DIGIT = { n5: 1, n4: 1, n3: 1, n2: 1, n1: 1, top: 1 };

// mediaKind : famille d'annonces d'un clip, d'après son nom (les clips fournis, ou « média » pour un autre). Un
// préfixe d'émission est ignoré (HC_REPORTAGE_1 : reportage de Hors Champ).
export function mediaKind(clip) {
  const c = String(clip || '').toUpperCase().replace(/^[A-Z0-9]{1,4}_(?=GENERIQUE|REPORTAGE|PUB)/, '');
  if (c.startsWith('GENERIQUE')) return 'gen';
  if (c.startsWith('REPORTAGE')) return 'rep';
  if (c.startsWith('PUB')) return 'pub';
  return 'med';
}

// place : range les annonces sans qu'elles se chevauchent. Les chiffres du décompte (priorité 3) tombent
// toujours à la seconde juste ; une phrase qui gênerait est avancée un peu (max), sinon abandonnée.
function place(raw, durs) {
  const dur = (id) => (DIGIT[id] ? 0.75 : (durs && durs[id]) || DEFAULT_DUR);
  const kept = [];
  const free = (t, d, self) => !kept.some((c) => c !== self && t < c.t + c.d + 0.25 && c.t < t + d + 0.25);
  const sorted = raw.filter((c) => c.t >= -0.001).sort((a, b) => b.prio - a.prio || a.t - b.t);
  for (const c of sorted) {
    const d = dur(c.id);
    if (c.prio >= 3) { // décompte : jamais déplacé ; deux « top » au même instant n'en font qu'un
      if (!kept.some((k) => k.id === c.id && Math.abs(k.t - c.t) < 0.5)) kept.push({ ...c, t: Math.max(0, c.t), d });
      continue;
    }
    const max = c.prio === 2 ? 1.5 : 4;
    for (let shift = 0; shift <= max + 0.001; shift += 0.5) {
      const t = c.t - shift;
      if (t < 0) break;
      if (free(t, d)) { kept.push({ ...c, t, d }); break; }
    }
  }
  return kept.sort((a, b) => a.t - b.t);
}

// plateauCues : annonces d'une émission de plateau, d'après ses médias.
//   avant un média : « … dans une minute / trente secondes / dix secondes », 5-4-3-2-1, « top » ;
//   avant la fin d'un média : « Fin du … dans … », 5-4-3-2-1, « top » (retour plateau).
export function plateauCues(sc, durs) {
  if (!sc || !sc.items) return [];
  const raw = [], add = (t, id, prio) => raw.push({ t: Math.round(t * 1000) / 1000, id, prio });
  const medias = sc.items.filter((i) => i.type === 'media' && i.dur > 0).sort((a, b) => a.start - b.start);
  let prevEnd = 0;
  for (const m of medias) {
    const S = m.start, E = m.start + m.dur, k = mediaKind(m.clip), gap = S - prevEnd;
    if (gap >= 75) add(S - 60, k + '_in60', 1);
    if (gap >= 40) add(S - 30, k + '_in30', 1);
    if (gap >= 14) add(S - 10, k + '_in10', 2);
    // après un autre média, le décompte ne commence qu'une fois son « top » de fin dit (0,7 s)
    const from = prevEnd > 0 ? prevEnd + 0.7 : 0;
    for (let n = 5; n >= 1; n--) if (S - n >= from - 0.001) add(S - n, 'n' + n, 3);
    add(S, 'top', 3);
    if (m.dur >= 75) add(E - 60, k + '_end60', 1);
    if (m.dur >= 40) add(E - 30, k + '_end30', 1);
    if (m.dur >= 14) add(E - 10, k + '_end10', 2);
    for (let n = 5; n >= 1; n--) if (m.dur >= n + 1) add(E - n, 'n' + n, 3);
    if (E < sc.duration - 0.5) add(E, 'top', 3); // à la toute fin, c'est « Fin de l'émission » (voir Scripte.tick)
    prevEnd = E;
  }
  if (sc.duration >= 90) add(sc.duration - 60, 'show_end60', 1);
  return place(raw, durs);
}

// footCues : annonces du match de football (coup d'envoi, fin du match, et, si demandé, les ralentis).
export function footCues(m, withReplays, durs) {
  if (!m) return [];
  const raw = [], add = (t, id, prio) => raw.push({ t: Math.round(t * 1000) / 1000, id, prio });
  if (m.pre >= 40) add(m.pre - 30, 'ko_in30', 1);
  if (m.pre >= 14) add(m.pre - 10, 'ko_in10', 2);
  if (m.end - m.pre >= 90) add(m.end - 60, 'match_end60', 1);
  add(m.end - 10, 'match_end10', 2);
  if (withReplays) for (const r of m.replays || []) {
    add(r.start - 4, 'replay_ready', 2);
    if (r.dur >= 5) add(r.start + r.dur - 2.5, 'replay_end', 2);
  }
  return place(raw, durs);
}

// due : annonces à dire quand le temps de l'émission passe de t0 à t1 (on ne rattrape pas une annonce
// en retard de plus de 0,6 s : après un saut dans le conducteur, on ne récite pas ce qui a été sauté).
export function due(cues, t0, t1) {
  const out = [];
  for (const c of cues) { if (c.t > t1) break; if (c.t > t0 && t1 - c.t < 0.6) out.push(c); }
  return out;
}

// nextCountdown : prochain événement à afficher en grand à l'écran.
// Renvoie { label, left (s), kind: 'in' | 'end' } ou null.
export function plateauCountdown(sc, t) {
  if (!sc || !sc.items) return null;
  const medias = sc.items.filter((i) => i.type === 'media');
  const cur = medias.find((m) => t >= m.start && t < m.start + m.dur);
  if (cur) return { label: 'Fin du média dans', left: cur.start + cur.dur - t, kind: 'end', title: cur.title };
  const nx = medias.filter((m) => m.start > t).sort((a, b) => a.start - b.start)[0];
  if (nx) return { label: nx.title + ' dans', left: nx.start - t, kind: 'in', title: nx.title };
  return { label: 'Fin de l\'émission dans', left: Math.max(0, sc.duration - t), kind: 'end', title: '' };
}

// Scripte : lecteur des annonces. « play(id) » est fourni par la page (voir ui.js).
export class Scripte {
  constructor(play) {
    this.play = play; this.cues = []; this.lastT = null; this.resume = null; this.wasLive = false; this.duration = 0;
  }
  setCues(cues, duration) { this.cues = cues || []; this.duration = duration || 0; }
  // tick : à appeler souvent (25 fois par seconde) avec le temps de l'émission.
  tick(t, live, idle) {
    if (!live) {
      // l'émission vient de se terminer d'elle-même (et non par une pause ou une remise à zéro en cours de route)
      if (this.wasLive && idle && this.duration > 0 && this.lastT !== null && this.lastT >= this.duration - 1.5) this.play('show_end');
      // pause : on retient où l'on en était, pour ne pas redire la dernière annonce à la reprise ; remise à zéro : on oublie
      if (this.lastT !== null) this.resume = this.lastT;
      if (idle) this.resume = null;
      this.wasLive = false; this.lastT = null; return;
    }
    if (this.lastT === null) {
      // reprise au même endroit : on continue ; départ, ou reprise ailleurs (réplique rejouée) : on repart de l'instant présent
      const r = this.resume; this.resume = null;
      this.lastT = r !== null && Math.abs(t - r) < 0.5 ? r : t - 0.3;
    } else if (t < this.lastT - 0.5 || t - this.lastT > 1.5) this.lastT = t - 0.3; // saut dans le conducteur
    if (t > this.lastT) { for (const c of due(this.cues, this.lastT, t)) this.play(c.id); this.lastT = t; }
    this.wasLive = true;
  }
}
