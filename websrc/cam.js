// Page « caméra » : affichée par CasparCG (une par sortie SDI) ou par un navigateur.
// Deux moteurs : le plateau (scene.js, émission « Plein Cadre ») et le stade (stadium.js, football).
import * as THREE from 'three';
import { Studio } from './scene.js';
import { Stadium, hudModel } from './stadium.js';
import { connect, showTime, frameClock } from './sync.js';

const q = new URLSearchParams(location.search);
const id = Math.max(1, Math.min(4, +q.get('id') || 1));
const $ = (s) => document.querySelector(s);
const msg = $('#msg');
const ident = $('#ident'), bars = $('#bars');
const fixedT = q.has('t') ? +q.get('t') : null;
// seules les pages jouées par CasparCG (ou ouvertes avec ?report=1 pour les essais) envoient leurs mesures
const reporting = fixedT === null && (q.get('src') === 'caspar' || q.has('report'));
const SDI = { 1: 1, 2: 3, 3: 2, 4: 4 }; // DeckLink Duo 2 : périphérique -> connecteur

// Niveaux de rendu, identiques pour toutes les caméras (pilotés par le simulateur, voir render.go).
// Le décor du plateau étant précalculé, il ne reste que trois leviers : l'anticrénelage, la cadence
// (div = 2 : une image calculée sur deux, soit 25 images/s parfaitement régulières, comme une caméra 25p)
// et la définition de travail.
const TIERS = [
  { aa: true, scale: 1, div: 1 },      // 0  1080p, 50 i/s, contours lissés
  { aa: false, scale: 1, div: 1 },     // 1  1080p, 50 i/s
  { aa: true, scale: 1, div: 2 },      // 2  1080p, 25 i/s, contours lissés  (niveau de départ)
  { aa: false, scale: 1, div: 2 },     // 3  1080p, 25 i/s
  { aa: false, scale: 2 / 3, div: 2 }, // 4  720p, 25 i/s
  { aa: false, scale: 0.5, div: 2 }];  // 5  540p, 25 i/s
const clampTier = (n) => Math.max(0, Math.min(TIERS.length - 1, n | 0));
let softGpu = false;
let tier = 0, renderer = null, canvas = $('#c'), studio = null, stadium = null, foot = false, state = null, loaded = null, gpu = '', scKey = '';
let period = 20; // durée d'une trame (ms), d'après le format vidéo

function fail(text) { msg.style.display = 'flex'; msg.textContent = text; }
const engine = () => (foot ? stadium : studio);

function makeRenderer(aa, cv) {
  // alpha: false -> canevas opaque : le navigateur n'a aucun mélange à faire pour le composer
  // preserveDrawingBuffer : le canevas garde son image, on ne redessine que la zone des personnages (plateau)
  const r = new THREE.WebGLRenderer({ canvas: cv, antialias: aa, alpha: false, depth: true, stencil: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
  // contexte graphique perdu puis rendu par le pilote : on recrée ce qui vivait sur la carte graphique
  cv.addEventListener('webglcontextrestored', () => { if (renderer === r && engine()) engine().attachRenderer(r); });
  r.setPixelRatio(1);
  return r;
}

function drawOnce(r) { if (foot) stadium.render(r, id); else studio.render(r, id, true); }

// Football : la définition de travail baisse aussi avec le niveau de détail du stade (agent « Ressources ») ;
// le navigateur agrandit l'image au format 1920x1080. C'est le levier le plus efficace : sur un terrain
// filmé de loin, une image calculée en 1536x864 et agrandie se distingue à peine.
const FOOT_SCALE = [1, 0.8, 2 / 3, 0.5];
let detail = 0;
const workScale = (T) => (foot ? Math.min(T.scale, FOOT_SCALE[Math.max(0, Math.min(3, detail))]) : T.scale);
function resize(r, T) { const k = workScale(T); r.setSize(Math.round(1920 * k), Math.round(1080 * k), false); }

function applyTier(n) {
  n = clampTier(n);
  const T = TIERS[n];
  if (renderer && T.aa !== TIERS[tier].aa) {
    // L'anticrénelage se choisit à la création du rendu : on prépare un nouveau canevas à côté, et on ne
    // remplace l'ancien qu'une fois sa première image calculée (pas d'image noire sur la sortie SDI).
    const cv = document.createElement('canvas'); cv.width = 1920; cv.height = 1080; cv.className = 'view';
    let r2;
    try { r2 = makeRenderer(T.aa, cv); } catch (e) { return; }
    const old = renderer, oldCv = canvas;
    resize(r2, T);
    if (foot) studio.disposeGpu();
    engine().attachRenderer(r2);
    drawOnce(r2);
    oldCv.after(cv); oldCv.remove();
    renderer = r2; canvas = cv; tier = n;
    try { old.dispose(); old.forceContextLoss(); } catch (e) { /* sans gravité */ }
    return;
  }
  tier = n;
  if (!renderer) return;
  resize(renderer, T);
}

function setDetail(n) {
  if (n === detail && stadium && stadium.detail === n) return;
  detail = n;
  if (stadium) stadium.setDetail(n);
  if (renderer) resize(renderer, TIERS[tier]);
}

// Passage d'un moteur à l'autre : l'ancien libère sa mémoire graphique.
function setEngine(isFoot) {
  if (isFoot === foot && (!isFoot || stadium)) return;
  if (isFoot) {
    if (!stadium) { stadium = new Stadium(); window.__stadium = stadium; }
    studio.disposeGpu();
    stadium.attachRenderer(renderer);
  } else {
    if (stadium) stadium.disposeGpu();
    studio.attachRenderer(renderer);
  }
  foot = isFoot;
}

// Personnages du plateau, réalistes ou simplifiés : choisis par le simulateur (réglage, agent « Ressources ») ou
// par ?people=. Les personnages réalistes ne sont chargés que par les pages qui affichent le plateau : jamais
// par la CAM 4, ni pendant le football.
function applyPeople(s) {
  if (id > 3 || (s && s.show && s.show.kind === 'foot')) return null;
  return studio.setPeopleStyle(q.get('people') || (s && s.render && s.render.people) || 'simple');
}

function start(firstState) {
  tier = clampTier(q.has('tier') ? +q.get('tier') : (firstState && firstState.render ? firstState.render.tier : 0));
  try {
    renderer = makeRenderer(TIERS[tier].aa, canvas);
  } catch (e) {
    fail('WebGL indisponible : CasparCG n\'utilise pas la carte graphique.');
    if (reporting) fetch(`/api/camfps?id=${id}&fps=0&tier=${tier}&long=100&gpu=${encodeURIComponent('WebGL indisponible')}`, { method: 'POST' }).catch(() => {});
    throw e;
  }
  // décor de l'émission en cours (le plan des caméras envoyé par le simulateur dit lequel)
  studio = new Studio({ set: firstState && firstState.layout && firstState.layout.set, cam: id });
  studio.attachRenderer(renderer);
  const peopleReady = applyPeople(firstState);
  try {
    const gl = renderer.getContext(), ext = gl.getExtension('WEBGL_debug_renderer_info');
    gpu = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)).slice(0, 140);
  } catch (e) { /* information facultative */ }
  softGpu = /swiftshader|llvmpipe|basic render|software/i.test(gpu) && !q.has('forcepaint');
  applyTier(tier);
  if (firstState) apply(firstState);
  if (fixedT === null) connect(apply);
  requestAnimationFrame(frame);
  // (les essais attendent que les personnages demandés soient chargés)
  const ready = () => { window.__ready = true; }; if (peopleReady) peopleReady.then(ready, ready); else ready();
  window.__studio = studio; window.__info = () => ({ calls: renderer.info.render.calls, tris: renderer.info.render.triangles, bakes: studio.bakes, foot });
  // Contrôle (tools/bench.js) : après un long fonctionnement en redessin partiel, l'image doit être identique,
  // pixel pour pixel, à un redessin complet du même instant. Renvoie le nombre de pixels différents.
  window.__check = () => {
    const gl = renderer.getContext(), w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, a = new Uint8Array(w * h * 4), b = new Uint8Array(w * h * 4);
    studio.render(renderer, id, true); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, a);
    studio.views[id].fresh = true; studio.render(renderer, id, true); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, b);
    let d = 0; for (let i = 0; i < a.length; i += 4) if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) d++;
    return { diff: d, rect: studio.views[id].rect };
  };
  // Durée d'un précalcul du décor (tools/check_plateau.js) : version soignée (reflets, halos, anticrénelage) ou
  // version rapide, celle qui est refaite 5 fois par seconde pendant qu'on déplace une caméra.
  window.__bake = (draft) => {
    const gl = renderer.getContext(), px = new Uint8Array(4), v = studio.views[id], t0 = performance.now();
    studio.bake(renderer, id, v.w, v.h, draft); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return performance.now() - t0;
  };
  // Part du processeur seul (tools/bench.js) : temps passé dans la page pour animer et envoyer une image à la
  // carte graphique, sans attendre que celle-ci l'ait dessinée. C'est ce qui reste identique sur un vrai PC.
  window.__cpu = (n) => {
    const t0 = performance.now();
    for (let i = 0; i < n; i++) { studio.update(24 + i * 0.04, true, 1000 + i * 0.04); studio.render(renderer, id, true); }
    return (performance.now() - t0) / n;
  };
  // Banc de mesure (tools/bench.js) : coût réel d'une image, rendu forcé jusqu'au bout par une lecture de pixel.
  window.__bench = (n) => {
    const gl = renderer.getContext(), px = new Uint8Array(4), t0s = foot ? stadium.md.m.pre + 60 : 24;
    const one = (i) => {
      if (foot) { stadium.frame(t0s + i * 0.04, 1000 + i * 0.04); stadium.render(renderer, id); }
      else { studio.update(24 + i * 0.02, true, 1000 + i * 0.02); studio.render(renderer, id, true); }
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    };
    for (let i = 0; i < 5; i++) one(i);
    const t0 = performance.now(); for (let i = 0; i < n; i++) one(i + 5); const fr = (performance.now() - t0) / n;
    let bake = 0;
    if (!foot) { studio.rev++; studio.views[id].key = null; studio.lastMove = -1e9; const t1 = performance.now(); one(0); bake = performance.now() - t1; }
    return { frame: fr, bake, ...window.__info() };
  };
}

async function loadScenario(sh) {
  const key = sh.scenario + '|' + sh.duration + '|' + (sh.rev || 0);
  if (!sh.scenario || loaded === key) return; loaded = key;
  try {
    const sc = await (await fetch('/api/scenario?id=' + encodeURIComponent(sh.scenario))).json();
    if (loaded !== key) return; // un autre scénario a été choisi entre-temps
    const isFoot = sc.kind === 'foot';
    setEngine(isFoot);
    if (isFoot) { stadium.setMatch(sc.foot); setDetail(q.has('detail') ? +q.get('detail') : (state && state.foot && state.foot.detail) || 0); } else { useSet(sc.set); studio.setScenario(sc); }
    if (renderer) resize(renderer, TIERS[tier]); // plateau : définition pleine ; football : selon le détail
    scKey = sc.id + '#' + (sc.rev || 0);
  } catch (e) { loaded = null; }
}

// Changement de décor (Plein Cadre <-> Hors Champ) : l'ancien plateau est abandonné et libère la carte graphique.
function useSet(name) {
  name = name === 'horschamp' ? name : 'pleincadre';
  if (studio.setName === name) return;
  studio.dispose();
  studio = new Studio({ set: name, cam: id });
  studio.attachRenderer(renderer);
  window.__studio = studio;
  if (state && state.layout) studio.setLayout(state.layout);
  applyPeople(state);
}

function apply(s) {
  state = s;
  if (s.layout) studio.setLayout(s.layout);
  if (s.show) loadScenario(s.show);
  if (s.render && s.render.fps) period = 1000 / s.render.fps;
  if (stadium && s.foot && !q.has('detail')) setDetail(s.foot.detail || 0);
  ident.style.display = s.overlay && s.overlay.ident ? 'block' : 'none';
  // l'étiquette indique aussi par où ce flux est censé sortir : on voit tout de suite un câble ou un réglage inversé
  const o = s.config && s.config.outputs && s.config.outputs[id - 1];
  const where = o && o.device > 0 ? ` · ${SDI[o.device] ? 'sortie SDI ' + SDI[o.device] : 'DeckLink ' + o.device}` : '';
  const c = s.layout && s.layout.cameras.find((k) => k.id === id);
  const fc = s.foot && s.foot.cams && s.foot.cams.find((k) => k.id === id);
  ident.textContent = (foot && fc ? `${fc.name} — ${fc.role}` : c ? `${c.name} — ${c.role}` : `CAM ${id}`) + where;
  bars.style.display = s.overlay && s.overlay.bars ? 'block' : 'none';
  if (!q.has('tier') && s.render && s.render.tier !== tier) applyTier(s.render.tier);
  applyPeople(s);
}

// ---------- habillage (football) ----------
const H = { hud: $('#hud'), bug: $('#bug'), hn: $('#hn'), an: $('#an'), hs: $('#hs'), as: $('#as'), hc: $('#hc'), ac: $('#ac'), clk: $('#clk'), lower: $('#lower'), lt: $('#lower .tt'), ls: $('#lower .st'), rp: $('#rp') };
// on ne touche au document que si quelque chose change (une fois par seconde pour le chrono)
const cache = new WeakMap();
function set(el, prop, v) {
  let o = cache.get(el); if (!o) cache.set(el, (o = {}));
  if (o[prop] === v) return; o[prop] = v;
  if (prop === 'text') el.textContent = v; else if (prop === 'class') el.className = v; else el.style[prop] = v;
}
function drawHud(t) {
  const md = foot && stadium && stadium.md;
  const on = !!(md && state && state.foot && state.foot.hud !== false);
  // CAM 3 : signalétique « RALENTI » (affichée même sans habillage : elle fait partie du ralenti)
  const v = md && id === 3 ? stadium.view(3, t) : null;
  set(H.hud, 'display', on || (v && v.r) ? 'block' : 'none');
  if (!md) return;
  set(H.bug, 'display', on ? 'flex' : 'none');
  const m = on ? hudModel(md, t) : null, L = m && m.lower;
  set(H.lower, 'display', L ? 'block' : 'none');
  if (m) {
    set(H.hn, 'text', m.teams[0].short); set(H.an, 'text', m.teams[1].short);
    set(H.hc, 'background', m.teams[0].shirt); set(H.ac, 'background', m.teams[1].shirt);
    set(H.hs, 'text', String(m.score[0])); set(H.as, 'text', String(m.score[1]));
    set(H.clk, 'text', m.ended ? 'FIN' : m.clock); set(H.clk, 'class', m.ended ? 'end' : '');
  }
  if (L) {
    set(H.lt, 'text', L.title); set(H.ls, 'text', L.sub); set(H.lt, 'borderLeftColor', L.color); set(H.ls, 'borderLeftColor', L.color);
    const x = L.u < 0.06 ? (1 - L.u / 0.06) * -110 : L.u > 0.94 ? (L.u - 0.94) / 0.06 * -110 : 0;
    set(H.lower, 'transform', `translateX(${x.toFixed(1)}%)`);
  }
  // pas de volet animé : les élèves font eux-mêmes la transition au mélangeur
  set(H.rp, 'display', v && v.replay ? 'block' : 'none');
}

// Mesure : images réellement calculées par seconde, part des images arrivées en retard, et coût moyen
// (temps de calcul d'une image dans la page) : l'agent « Ressources » s'en sert pour anticiper.
let frames = 0, late = 0, lastReport = performance.now() + 5000, lastDrawTs = 0, n = 0, cost = 0, lastT = 0;
function frame(ts) {
  requestAnimationFrame(frame);
  const div = TIERS[tier].div;
  if (div > 1 && (n++ % div) !== 0) {
    // Niveaux à 25 images/s : on ne calcule qu'une image sur deux, mais on fait quand même livrer une image
    // (identique) au navigateur. CasparCG reçoit ainsi 50 images par seconde, comme il s'y attend : sa file
    // d'attente garde de la marge et chaque image est simplement répétée sur les deux trames.
    // (Une retouche d'un seul pixel du canevas suffit à le faire représenter ; inutile en rendu logiciel, où
    // cela coûterait plus que cela ne rapporte.)
    if (!softGpu) { renderer.setScissor(0, 0, 1, 1); renderer.setScissorTest(true); renderer.clearDepth(); renderer.setScissorTest(false); }
    return;
  }
  const c0 = performance.now();
  const nowMs = frameClock(ts, period * div);
  let wall = nowMs / 1000, t = 0, live = false;
  if (fixedT !== null) { t = fixedT; live = true; wall = 100 + fixedT + ts / 1000; if (q.has('run')) t += ts / 1000; }
  else if (state) { const st = showTime(state, nowMs); t = st.t; live = st.live; }
  lastT = t;
  if (foot) {
    stadium.frame(t, wall);
    stadium.render(renderer, id);
    drawHud(t);
  } else if (id === 4) {
    renderer.setClearColor(0x000000, 1); renderer.clear(); // la CAM 4 ne sert qu'au football
    drawHud(t);
  } else {
    studio.update(t, live, wall);
    studio.render(renderer, id, true);
    drawHud(t);
  }
  const now = performance.now();
  cost += now - c0;
  if (now >= lastReport) {
    frames++;
    // en retard : l'écart avec l'image précédente dépasse le rythme prévu, ou le calcul a débordé sur l'image suivante
    if ((lastDrawTs && ts - lastDrawTs > period * div * 1.25) || now - ts > period) late++;
    if (now - lastReport >= 2000) {
      const fps = Math.round(frames * 1000 / (now - lastReport)), long = Math.round(late * 100 / Math.max(1, frames));
      const ms = (cost / Math.max(1, frames)).toFixed(1), heap = performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : 0;
      frames = 0; late = 0; cost = 0; lastReport = now;
      if (reporting) fetch(`/api/camfps?id=${id}&fps=${fps}&tier=${tier}&long=${long}&gpu=${encodeURIComponent(gpu)}&sc=${encodeURIComponent(scKey)}&t=${lastT.toFixed(2)}&cost=${ms}&heap=${heap}&eng=${foot ? 'foot' : 'plateau'}`, { method: 'POST' }).catch(() => {});
    }
  } else cost = 0;
  lastDrawTs = ts;
}

fetch('/api/state').then((r) => r.json()).then(start, () => start(null));
