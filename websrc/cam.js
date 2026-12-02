// Page « caméra » : affichée par CasparCG (une par sortie SDI) ou par un navigateur.
import * as THREE from 'three';
import { Studio } from './scene.js';
import { connect, showTime, frameClock } from './sync.js';

const q = new URLSearchParams(location.search);
const id = Math.max(1, Math.min(3, +q.get('id') || 1));
const msg = document.getElementById('msg');
const ident = document.getElementById('ident'), bars = document.getElementById('bars');
const fixedT = q.has('t') ? +q.get('t') : null;
// seules les pages jouées par CasparCG (ou ouvertes avec ?report=1 pour les essais) envoient leurs mesures
const reporting = fixedT === null && (q.get('src') === 'caspar' || q.has('report'));
const SDI = { 1: 1, 2: 3, 3: 2, 4: 4 }; // DeckLink Duo 2 : périphérique -> connecteur

// Niveaux de rendu, identiques pour les 3 caméras (pilotés par le simulateur, voir render.go).
// Le décor étant précalculé, il ne reste que trois leviers : l'anticrénelage des personnages, la cadence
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
let tier = 0, renderer = null, canvas = document.getElementById('c'), studio = null, state = null, loaded = null, gpu = '';
let period = 20; // durée d'une trame (ms), d'après le format vidéo

function fail(text) { msg.style.display = 'flex'; msg.textContent = text; }

function makeRenderer(aa, cv) {
  // alpha: false -> canevas opaque : le navigateur n'a aucun mélange à faire pour le composer
  // preserveDrawingBuffer : le canevas garde son image, on ne redessine que la zone des personnages
  const r = new THREE.WebGLRenderer({ canvas: cv, antialias: aa, alpha: false, depth: true, stencil: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
  // contexte graphique perdu puis rendu par le pilote : on recrée le décor précalculé
  cv.addEventListener('webglcontextrestored', () => { if (renderer === r && studio) studio.attachRenderer(r); });
  r.setPixelRatio(1);
  return r;
}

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
    r2.setSize(Math.round(1920 * T.scale), Math.round(1080 * T.scale), false);
    studio.attachRenderer(r2);
    studio.render(r2, id, true);
    oldCv.after(cv); oldCv.remove();
    renderer = r2; canvas = cv; tier = n;
    try { old.dispose(); old.forceContextLoss(); } catch (e) { /* sans gravité */ }
    return;
  }
  tier = n;
  if (!renderer) return;
  renderer.setSize(Math.round(1920 * T.scale), Math.round(1080 * T.scale), false);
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
  studio = new Studio();
  studio.attachRenderer(renderer);
  try {
    const gl = renderer.getContext(), ext = gl.getExtension('WEBGL_debug_renderer_info');
    gpu = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)).slice(0, 140);
  } catch (e) { /* information facultative */ }
  softGpu = /swiftshader|llvmpipe|basic render|software/i.test(gpu) && !q.has('forcepaint');
  applyTier(tier);
  if (firstState) apply(firstState);
  if (fixedT === null) connect(apply);
  requestAnimationFrame(frame);
  window.__ready = true; window.__studio = studio; window.__info = () => ({ calls: renderer.info.render.calls, tris: renderer.info.render.triangles, bakes: studio.bakes });
  // Contrôle (tools/bench.js) : après un long fonctionnement en redessin partiel, l'image doit être identique,
  // pixel pour pixel, à un redessin complet du même instant. Renvoie le nombre de pixels différents.
  window.__check = () => {
    const gl = renderer.getContext(), w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, a = new Uint8Array(w * h * 4), b = new Uint8Array(w * h * 4);
    studio.render(renderer, id, true); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, a);
    studio.views[id].fresh = true; studio.render(renderer, id, true); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, b);
    let d = 0; for (let i = 0; i < a.length; i += 4) if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) d++;
    return { diff: d, rect: studio.views[id].rect };
  };
  // Banc de mesure (tools/bench.js) : coût réel d'une image, rendu forcé jusqu'au bout par une lecture de pixel.
  window.__bench = (n) => {
    const gl = renderer.getContext(), px = new Uint8Array(4), one = (i) => { studio.update(24 + i * 0.02, true, 1000 + i * 0.02); studio.render(renderer, id, true); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); };
    for (let i = 0; i < 5; i++) one(i);
    const t0 = performance.now(); for (let i = 0; i < n; i++) one(i + 5); const frame = (performance.now() - t0) / n;
    studio.rev++; studio.views[id].key = null; studio.lastMove = -1e9; const t1 = performance.now(); one(0); const bake = performance.now() - t1;
    return { frame, bake, ...window.__info() };
  };
}

async function loadScenario(sid, dur) {
  const key = sid + '|' + dur;
  if (!sid || loaded === key) return; loaded = key;
  try { studio.setScenario(await (await fetch('/api/scenario?id=' + encodeURIComponent(sid))).json()); } catch (e) { loaded = null; }
}
function apply(s) {
  state = s;
  if (s.layout) studio.setLayout(s.layout);
  loadScenario(s.show && s.show.scenario, s.show && s.show.duration);
  if (s.render && s.render.fps) period = 1000 / s.render.fps;
  const c = s.layout && s.layout.cameras.find((k) => k.id === id);
  ident.style.display = s.overlay && s.overlay.ident ? 'block' : 'none';
  // l'étiquette indique aussi par où ce flux est censé sortir : on voit tout de suite un câble ou un réglage inversé
  const o = s.config && s.config.outputs && s.config.outputs[id - 1];
  const where = o && o.device > 0 ? ` · ${SDI[o.device] ? 'sortie SDI ' + SDI[o.device] : 'DeckLink ' + o.device}` : '';
  ident.textContent = (c ? `${c.name} — ${c.role}` : `CAM ${id}`) + where;
  bars.style.display = s.overlay && s.overlay.bars ? 'block' : 'none';
  if (!q.has('tier') && s.render && s.render.tier !== tier) applyTier(s.render.tier);
}

// Mesure : images réellement calculées par seconde, et part des images arrivées en retard.
// Rien n'est mesuré pendant les 5 premières secondes (chargement, compilation des shaders).
let frames = 0, late = 0, lastReport = performance.now() + 5000, lastDrawTs = 0, n = 0;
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
  const nowMs = frameClock(ts, period * div);
  let wall = nowMs / 1000, t = 0, live = false;
  if (fixedT !== null) { t = fixedT; live = true; wall = 100 + fixedT + ts / 1000; }
  else if (state) { const st = showTime(state, nowMs); t = st.t; live = st.live; }
  studio.update(t, live, wall);
  studio.render(renderer, id, true);
  const now = performance.now();
  if (now >= lastReport) {
    frames++;
    // en retard : l'écart avec l'image précédente dépasse le rythme prévu, ou le calcul a débordé sur l'image suivante
    if ((lastDrawTs && ts - lastDrawTs > period * div * 1.25) || now - ts > period) late++;
    if (now - lastReport >= 2000) {
      const fps = Math.round(frames * 1000 / (now - lastReport)), long = Math.round(late * 100 / Math.max(1, frames));
      frames = 0; late = 0; lastReport = now;
      if (reporting) fetch(`/api/camfps?id=${id}&fps=${fps}&tier=${tier}&long=${long}&gpu=${encodeURIComponent(gpu)}`, { method: 'POST' }).catch(() => {});
    }
  }
  lastDrawTs = ts;
}

fetch('/api/state').then((r) => r.json()).then(start, () => start(null));
