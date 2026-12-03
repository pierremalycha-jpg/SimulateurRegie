// Interface de pilotage du simulateur (poste de l'enseignant).
import * as THREE from 'three';
import { Studio, STAGE, SENSOR_H, hfovFromFocal, FOCAL_MIN, FOCAL_MAX, setOf } from './scene.js';
import { Stadium, hudModel, PITCH } from './stadium.js';
import { connect, showTime, post, serverNow } from './sync.js';
import { Scripte, plateauCues, footCues, plateauCountdown } from './annonces.js';

const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) { if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v); }
  for (const k of kids) if (k != null) e.append(k);
  return e;
};
const SVGNS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, parent) => { const e = document.createElementNS(SVGNS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (parent) parent.append(e); return e; };
const mmss = (t) => { t = Math.max(0, Math.round(t)); return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; };
const left = (t) => mmss(Math.ceil(Math.max(0, t) - 0.001)); // décompte : « 00:05 » pendant toute la 5e seconde avant l'événement

// message bref en bas à droite (action refusée, rapport enregistré…) ; un clic le ferme
function toast(msg, kind = 'info', ms = 6000) {
  const t = el('div', { class: 'toast ' + kind, text: msg, role: kind === 'bad' ? 'alert' : 'status' });
  t.addEventListener('click', () => t.remove());
  const box = $('#toasts'); box.append(t); setTimeout(() => t.remove(), ms);
  // au-dessus des fenêtres ouvertes (Journal, Réglages) : on remet la pile de messages au premier plan
  if (box.showPopover) { try { if (box.matches(':popover-open')) box.hidePopover(); box.showPopover(); } catch (e) { /* navigateur ancien */ } }
}
// send : comme post, mais une action refusée par le simulateur est dite à l'écran au lieu de passer inaperçue
const send = (path, body) => post(path, body).catch((e) => {
  toast(/fetch|network/i.test(e.message || '') ? 'Le simulateur ne répond pas : la fenêtre noire « RegieSim » est-elle encore ouverte ?' : (e.message || 'Action refusée.').trim(), 'bad', 9000);
  return null;
});
// ask : demande de confirmation (ne bloque pas la page : les aperçus et la scripte continuent)
function ask(text, yes = 'Confirmer') {
  const d = $('#dlgConfirm'); $('#confirmText').textContent = text; $('#confirmYes').textContent = yes;
  return new Promise((res) => { d.addEventListener('close', () => res(d.returnValue === 'ok'), { once: true }); d.returnValue = ''; d.showModal(); $('#confirmNo').focus(); });
}
// préférences d'affichage de ce navigateur (volets repliés, bandeau masqué) ; sans importance si indisponibles
const pref = { get(k) { try { return localStorage.getItem('regiesim.' + k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem('regiesim.' + k, v); } catch (e) { /* navigation privée */ } } };
const CAMCOL = { 1: '#ffd23f', 2: '#3fd9c4', 3: '#ff7ad1', 4: '#9fe870' };
const FEED = { cam1: 'CAM 1', cam2: 'CAM 2', cam3: 'CAM 3', media: 'MÉDIA' };
const SDI = { 1: 1, 2: 3, 3: 2, 4: 4 }; // DeckLink Duo 2 : périphérique -> connecteur
const TIER = ['1080p à 50 images/s, contours lissés', '1080p à 50 images/s', '1080p à 25 images/s, contours lissés', '1080p à 25 images/s', '720p à 25 images/s', '540p à 25 images/s'];

let state = null, scenario = null, scenarioKey = '', layout = null, sel = 2;
let setName = 'pleincadre', planMode = ''; // décor de l'émission ; plan affiché : « studio » ou « duplex » (Hors Champ, CAM 3)
let dragging = null, localEdit = 0, dirty = false;
let listen = null; // null = automatique (écoute si CasparCG absent)

// ---------- moniteurs 3D ----------
const glCanvas = document.createElement('canvas'); glCanvas.width = 640; glCanvas.height = 360;
let renderer = null, studio = null;
try {
  renderer = new THREE.WebGLRenderer({ canvas: glCanvas, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1); renderer.setSize(640, 360, false);
  studio = new Studio(); studio.attachRenderer(renderer);
  glCanvas.addEventListener('webglcontextrestored', () => studio.attachRenderer(renderer)); // (studio : le plateau en cours, même après un changement de décor)
} catch (e) { console.error(e); }
const monitors = [...document.querySelectorAll('.mon[data-cam]')].map((f) => ({ id: +f.dataset.cam, fig: f, ctx: f.querySelector('canvas').getContext('2d'), cap: f.querySelector('figcaption') }));
monitors.forEach((m) => m.fig.addEventListener('click', () => select(m.id)));

// stade (football) : son propre rendu, créé seulement si l'on choisit le football
let foot = false, fstadium = null, frenderer = null;
const fCanvas = document.createElement('canvas'); fCanvas.width = 640; fCanvas.height = 360;
function ensureStadium() {
  if (fstadium) return true;
  try {
    frenderer = new THREE.WebGLRenderer({ canvas: fCanvas, antialias: true, preserveDrawingBuffer: true });
    frenderer.setPixelRatio(1); frenderer.setSize(640, 360, false);
    fstadium = new Stadium(); fstadium.attachRenderer(frenderer);
    fCanvas.addEventListener('webglcontextrestored', () => fstadium.attachRenderer(frenderer));
  } catch (e) { console.error(e); return false; }
  return true;
}

let lastDraw = 0, mapTick = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const live3d = state && state.caspar.state === 'ready'; // CasparCG calcule déjà les caméras : on ménage la carte graphique
  // l'agent « Ressources » peut espacer les aperçus si le PC est chargé
  // football : 4 aperçus de stade complets ; on les espace davantage quand CasparCG calcule déjà les sorties
  const every = live3d ? Math.max(foot ? 150 : 100, (state.agents && state.agents.ui_preview_ms) || 100) : foot ? 60 : 38;
  if (now - lastDraw < every) return; lastDraw = now;
  const st = state ? showTime(state) : { t: 0, live: false };
  if (foot && fstadium && fstadium.md) {
    fstadium.setDetail((state.foot && state.foot.detail) || 0);
    fstadium.frame(st.t, serverNow() / 1000);
    for (const m of monitors) { fstadium.render(frenderer, m.id); m.ctx.drawImage(fCanvas, 0, 0); miniHud(m.ctx, m.id, st.t); }
    if (mapTick++ % 2 === 0) drawPitchMap(st.t);
  } else if (studio) {
    studio.update(st.t, st.live, serverNow() / 1000);
    for (const m of monitors) { if (m.id <= 3) { studio.render(renderer, m.id); m.ctx.drawImage(glCanvas, 0, 0); } }
  }
  tickTransport(st);
}

// habillage réduit sur les moniteurs de l'interface (le vrai est incrusté par les pages caméra)
function miniHud(ctx, id, t) {
  const md = fstadium.md, on = !state.foot || state.foot.hud !== false;
  ctx.font = '700 15px "Segoe UI", Arial, sans-serif'; ctx.textBaseline = 'middle';
  if (on) {
    const h = hudModel(md, t), txt = `${h.teams[0].short} ${h.score[0]}-${h.score[1]} ${h.teams[1].short}`, clk = h.ended ? 'FIN' : h.clock;
    const w1 = ctx.measureText(txt).width + 14, w2 = ctx.measureText(clk).width + 12;
    ctx.fillStyle = 'rgba(20,22,28,.92)'; ctx.fillRect(18, 16, w1, 24); ctx.fillStyle = '#ffd23f'; ctx.fillRect(18 + w1, 16, w2, 24);
    ctx.fillStyle = '#fff'; ctx.fillText(txt, 25, 29); ctx.fillStyle = '#111'; ctx.fillText(clk, 24 + w1, 29);
    if (h.lower) { ctx.fillStyle = 'rgba(20,22,28,.9)'; ctx.fillRect(18, 300, 300, 34); ctx.fillStyle = h.lower.color; ctx.fillRect(18, 300, 5, 34); ctx.fillStyle = '#fff'; ctx.fillText(h.lower.title, 30, 317); }
  }
  if (id === 3) { const v = fstadium.view(3, t); if (v.replay) { ctx.fillStyle = '#c8102e'; ctx.fillRect(520, 16, 102, 24); ctx.fillStyle = '#fff'; ctx.fillText('● RALENTI', 528, 29); } }
}

// ---------- plan du plateau ----------
const plan = $('#plan');
const gStatic = svg('g', {}, plan), gCams = svg('g', {}, plan);
// lieu où se trouve une caméra : le plateau, ou le lieu du duplex (Hors Champ : CAM 3, coordonnées comptées depuis
// la correspondante)
const placeOf = (id) => (setOf(setName).duplexCam === id ? 'duplex' : 'studio');
function buildPlan() {
  const mode = placeOf(sel), S = setOf(setName);
  if (mode + setName === planMode) return; planMode = mode + setName;
  gStatic.textContent = '';
  svg('rect', { x: -6.7, y: -4.3, width: 13.4, height: 12.5, rx: 0.15, fill: '#10131a', stroke: '#2a2f3b', 'stroke-width': 0.03 }, gStatic);
  for (let x = -6; x <= 6; x++) svg('line', { x1: x, y1: -4.3, x2: x, y2: 8.2, stroke: '#171b24', 'stroke-width': 0.02 }, gStatic);
  for (let z = -4; z <= 8; z++) svg('line', { x1: -6.7, y1: z, x2: 6.7, y2: z, stroke: '#171b24', 'stroke-width': 0.02 }, gStatic);
  const label = (x, y, txt, o = {}) => { const t = svg('text', { x, y, 'text-anchor': 'middle', 'font-size': 0.26, fill: '#7f8bd6', ...o }, gStatic); t.textContent = txt; return t; };
  const person = (k, p, col) => {
    const x = mode === 'duplex' ? 0 : p.x, z = mode === 'duplex' ? 0 : p.z;
    svg('circle', { cx: x, cy: z, r: 0.27, fill: col, stroke: '#fff', 'stroke-width': 0.03 }, gStatic);
    svg('line', { x1: x, y1: z, x2: x + Math.sin(p.yaw) * 0.42, y2: z + Math.cos(p.yaw) * 0.42, stroke: '#fff', 'stroke-width': 0.05 }, gStatic);
    label(x, z - 0.42, ((people()[k] || {}).name || k).split(' ')[0], { 'font-size': 0.27, fill: '#e8eaf0', id: 'pl' + k });
  };
  if (mode === 'duplex') { // quai du port : la correspondante, le fond (photo) derrière elle
    svg('rect', { x: -6.7, y: -4.3, width: 13.4, height: 2.3, fill: '#13324a', opacity: 0.8 }, gStatic);
    label(0, -3.3, 'FOND : PHOTO DU PORT (à 10 m derrière la correspondante)', { fill: '#9cc3e6' });
    svg('line', { x1: -6.7, y1: -2, x2: 6.7, y2: -2, stroke: '#c9b79a', 'stroke-width': 0.08 }, gStatic);
    for (const [x, z] of [[-3.2, -1.6], [3.6, -1.7]]) svg('circle', { cx: x, cy: z, r: 0.18, fill: '#4a3a2c', stroke: '#c9b79a', 'stroke-width': 0.03 }, gStatic);
    label(0, 8.0, 'LIEU DU DUPLEX — QUAI (vu seulement par la CAM 3)', { fill: '#667085' });
    for (const [k, p] of Object.entries(S.people)) if (p.stand) person(k, p, '#2f5d7c');
    return;
  }
  svg('path', { d: 'M -6.3 -1.2 Q 0 -6.6 6.3 -1.2', fill: 'none', stroke: '#3b4a86', 'stroke-width': 0.14 }, gStatic);
  svg('circle', { cx: 0, cy: 0, r: STAGE.riserR, fill: '#1a1e29', stroke: S.duplexCam ? '#ff7a2f' : '#4fd6ff', 'stroke-width': 0.03 }, gStatic);
  svg('rect', { x: -2.15, y: -2.95, width: 4.3, height: 0.14, fill: '#27207a', stroke: '#6f7cff', 'stroke-width': 0.02 }, gStatic);
  label(0, -3.15, 'ÉCRAN — FOND DE DÉCOR');
  // zone interdite derrière la ligne des 180°
  svg('rect', { x: -6.7, y: -4.3, width: 13.4, height: 4.25, fill: '#ff5a52', opacity: 0.045 }, gStatic);
  svg('line', { x1: -6.5, y1: -0.05, x2: 6.5, y2: -0.05, stroke: '#ff5a52', 'stroke-width': 0.03, 'stroke-dasharray': '0.18 0.14', opacity: 0.8 }, gStatic);
  label(-6.4, -0.2, 'ligne des 180°', { 'text-anchor': 'start', 'font-size': 0.24, fill: '#ff8a84' });
  const D = STAGE.desk, W = S.deskW;
  svg('rect', { x: -W / 2, y: D.z - D.d / 2, width: W, height: D.d, rx: 0.06, fill: '#d9d6cf', stroke: '#8d8a84', 'stroke-width': 0.02 }, gStatic);
  const cols = { A: S.duplexCam ? '#1f2f45' : '#9c2440', B: '#24406e' };
  for (const [k, p] of Object.entries(S.people)) if (!p.stand) person(k, p, cols[k]);
  for (const s of [-1, 1]) svg('circle', { cx: s * 3.7, cy: -2.3, r: 0.3, fill: '#2f7d4f' }, gStatic);
  label(0, 8.0, S.duplexCam ? 'RÉGIE / PUBLIC — la CAM 3 est au lieu du duplex' : 'RÉGIE / PUBLIC', { fill: '#667085' });
}
const camEls = {};
function buildCams() {
  for (const id of [1, 2, 3]) {
    const g = svg('g', { 'data-cam': id }, gCams), col = CAMCOL[id];
    const cone = svg('polygon', { fill: col, opacity: 0.1 }, g);
    const axis = svg('line', { stroke: col, 'stroke-width': 0.025, 'stroke-dasharray': '0.1 0.1', opacity: 0.7 }, g);
    const tgt = svg('circle', { r: 0.17, fill: '#0a0c10', stroke: col, 'stroke-width': 0.05, style: 'cursor:crosshair' }, g);
    const tdot = svg('circle', { r: 0.045, fill: col, 'pointer-events': 'none' }, g);
    const body = svg('g', { style: 'cursor:grab' }, g);
    svg('circle', { r: 0.42, fill: 'transparent' }, body);
    svg('rect', { x: -0.36, y: -0.2, width: 0.5, height: 0.4, rx: 0.06, fill: col, stroke: '#0a0c10', 'stroke-width': 0.03 }, body);
    svg('polygon', { points: '0.14,-0.11 0.4,-0.2 0.4,0.2 0.14,0.11', fill: col, stroke: '#0a0c10', 'stroke-width': 0.03 }, body);
    const label = svg('text', { 'text-anchor': 'middle', 'font-size': 0.3, 'font-weight': 700, fill: col, 'pointer-events': 'none' }, g);
    camEls[id] = { g, cone, axis, tgt, tdot, body, label };
    body.addEventListener('pointerdown', (e) => startDrag(e, id, 'cam'));
    tgt.addEventListener('pointerdown', (e) => startDrag(e, id, 'tgt'));
  }
}
function drawCams() {
  if (!layout) return;
  let cross = false;
  buildPlan();
  for (const c of layout.cameras) {
    const e = camEls[c.id]; if (!e) continue;
    // (Hors Champ : le plan montre soit le plateau, soit le lieu du duplex ; on n'y dessine que les caméras qui y sont)
    const here = placeOf(c.id) === placeOf(sel); e.g.style.display = here ? '' : 'none';
    if (!here) continue;
    const a = Math.atan2(c.tz - c.z, c.tx - c.x), h = hfovFromFocal(c.focal) / 2;
    const R = Math.max(2, Math.hypot(c.tx - c.x, c.tz - c.z) + 1.4);
    const p = (ang) => `${c.x + Math.cos(ang) * R},${c.z + Math.sin(ang) * R}`;
    e.cone.setAttribute('points', `${c.x},${c.z} ${p(a - h)} ${p(a + h)}`);
    e.cone.setAttribute('opacity', c.id === sel ? 0.2 : 0.08);
    for (const [k, v] of Object.entries({ x1: c.x, y1: c.z, x2: c.tx, y2: c.tz })) e.axis.setAttribute(k, v);
    e.tgt.setAttribute('cx', c.tx); e.tgt.setAttribute('cy', c.tz); e.tdot.setAttribute('cx', c.tx); e.tdot.setAttribute('cy', c.tz);
    e.body.setAttribute('transform', `translate(${c.x} ${c.z}) rotate(${a * 180 / Math.PI})`);
    e.label.setAttribute('x', c.x - Math.cos(a) * 0.75); e.label.setAttribute('y', c.z - Math.sin(a) * 0.75 + 0.1);
    e.label.textContent = c.id;
    e.g.setAttribute('opacity', c.id === sel ? 1 : 0.8);
    if (c.z < -0.05 && placeOf(c.id) === 'studio') cross = true;
  }
  $('#warn180').hidden = !cross;
}
function svgPoint(ev) { const pt = plan.createSVGPoint(); pt.x = ev.clientX; pt.y = ev.clientY; return pt.matrixTransform(plan.getScreenCTM().inverse()); }
function startDrag(ev, id, kind) {
  ev.preventDefault(); select(id);
  const c = layout.cameras.find((k) => k.id === id), p = svgPoint(ev);
  dragging = { id, kind, ox: (kind === 'cam' ? c.x : c.tx) - p.x, oz: (kind === 'cam' ? c.z : c.tz) - p.y };
  plan.setPointerCapture(ev.pointerId);
}
plan.addEventListener('pointermove', (ev) => {
  if (!dragging) return;
  const c = layout.cameras.find((k) => k.id === dragging.id), p = svgPoint(ev);
  const x = Math.max(-6.2, Math.min(6.2, p.x + dragging.ox)), z = Math.max(-3.5, Math.min(7.8, p.y + dragging.oz));
  if (dragging.kind === 'cam') { c.x = +x.toFixed(2); c.z = +z.toFixed(2); } else { c.tx = +x.toFixed(2); c.tz = +z.toFixed(2); }
  changed();
});
const endDrag = () => { dragging = null; };
plan.addEventListener('pointerup', endDrag); plan.addEventListener('pointercancel', endDrag);

function changed() { localEdit = Date.now(); dirty = true; if (studio) studio.setLayout(layout); drawCams(); drawPanel(); }
setInterval(() => { if (dirty && layout) { dirty = false; post('/api/layout', layout).catch(() => {}); } }, 70);

// ---------- panneau caméra ----------
const cam = () => layout && layout.cameras.find((k) => k.id === sel);
const f2s = (f) => Math.round(1000 * Math.log(f / FOCAL_MIN) / Math.log(FOCAL_MAX / FOCAL_MIN));
const s2f = (s) => FOCAL_MIN * Math.pow(FOCAL_MAX / FOCAL_MIN, s / 1000);
function select(id) {
  sel = id;
  monitors.forEach((m) => m.fig.classList.toggle('sel', m.id === id));
  document.querySelectorAll('#camtabs button').forEach((b) => b.classList.toggle('sel', +b.dataset.cam === id));
  drawCams(); drawPanel(); drawAim();
  if (!foot) $('#planTitle').textContent = placeOf(id) === 'duplex' ? 'Lieu du duplex (CAM 3)' : 'Plan du plateau';
}
function shotName(h) { return h > 2.6 ? "Plan d'ensemble" : h > 1.6 ? 'Plan large' : h > 1.0 ? 'Plan taille' : h > 0.62 ? 'Plan poitrine' : h > 0.38 ? 'Plan rapproché' : 'Gros plan'; }
function drawPanel() {
  const c = cam(); if (!c || foot) return;
  const d = Math.hypot(c.tx - c.x, c.tz - c.z, c.th - c.h), fh = SENSOR_H * d / c.focal;
  $('#shotInfo').textContent = `${c.name} — ${shotName(fh)} · distance ${d.toFixed(1)} m · angle ${(hfovFromFocal(c.focal) * 180 / Math.PI).toFixed(0)}°`;
  if (document.activeElement !== $('#iFocal')) $('#iFocal').value = f2s(c.focal);
  $('#oFocal').textContent = `${c.focal.toFixed(0)} mm`;
  $('#iH').value = c.h; $('#oH').textContent = `${c.h.toFixed(2)} m`;
  $('#iTH').value = c.th; $('#oTH').textContent = `${c.th.toFixed(2)} m`;
}
$('#iFocal').addEventListener('input', (e) => { cam().focal = +s2f(+e.target.value).toFixed(1); changed(); });
$('#iH').addEventListener('input', (e) => { cam().h = +e.target.value; changed(); });
$('#iTH').addEventListener('input', (e) => { cam().th = +e.target.value; changed(); });
// boutons « Viser » : les deux personnes du décor (data-aim 0 et 1), et le centre du plateau ; une personne qui n'est
// pas au même endroit que la caméra choisie (Hors Champ : studio / duplex) ne peut pas être visée
const aimPeople = () => Object.entries(setOf(setName).people);
function drawAim() {
  const bs = document.querySelectorAll('[data-aim]'), ps = aimPeople(), here = placeOf(sel);
  bs.forEach((b) => {
    const p = b.dataset.aim === 'C' ? null : ps[+b.dataset.aim];
    if (p) b.textContent = ((people()[p[0]] || {}).name || p[0]).split(' ')[0];
    b.disabled = p ? (p[1].stand ? 'duplex' : 'studio') !== here : false;
    if (!p && b.dataset.aim === 'C') b.textContent = here === 'duplex' ? 'Duplex' : 'Plateau';
  });
}
document.querySelectorAll('[data-aim]').forEach((b) => b.addEventListener('click', () => {
  const c = cam(), k = b.dataset.aim, p = k === 'C' ? null : aimPeople()[+k];
  if (!p) { if (placeOf(sel) === 'duplex') { c.tx = 0; c.tz = 0; c.th = 1.3; } else { c.tx = 0; c.tz = 0; c.th = 1.12; } }
  else if (p[1].stand) { c.tx = 0; c.tz = 0; c.th = 1.45; } // correspondante : au lieu du duplex, comptée depuis elle
  else { c.tx = p[1].x; c.tz = p[1].z; c.th = 1.2; }
  changed();
}));
document.querySelectorAll('[data-size]').forEach((b) => b.addEventListener('click', () => {
  const c = cam(), d = Math.hypot(c.tx - c.x, c.tz - c.z, c.th - c.h);
  c.focal = +Math.max(FOCAL_MIN, Math.min(FOCAL_MAX, SENSOR_H * d / +b.dataset.size)).toFixed(1); changed();
}));
$('#btnReset').addEventListener('click', () => { localEdit = 0; send('/api/layout/reset'); });
for (const id of [1, 2, 3]) $('#camtabs').append(el('button', { 'data-cam': id, text: `CAM ${id}`, onclick: () => select(id) }));

// ---------- outils ----------
$('#ckBars').addEventListener('change', (e) => send('/api/overlay', { bars: e.target.checked }));
$('#ckIdent').addEventListener('change', (e) => send('/api/overlay', { ident: e.target.checked }));
$('#ckTest').addEventListener('change', (e) => send('/api/overlay', { test: e.target.checked }));
$('#ckListen').addEventListener('change', (e) => { listen = e.target.checked; if (!listen) stopVoice(); });
// volets repliables : on retient ceux que l'enseignant a fermés
document.querySelectorAll('details.fold').forEach((d) => {
  if (pref.get(d.id) === '0') d.open = false;
  d.addEventListener('toggle', () => pref.set(d.id, d.open ? '1' : '0'));
});

// ---------- déroulé ----------
const playing = () => !!state && state.show.status === 'playing';
$('#btnPlay').addEventListener('click', () => send('/api/show', { action: playing() ? 'pause' : 'play' }));
$('#btnStop').addEventListener('click', async () => {
  // en cours d'émission, un clic malheureux ferait perdre l'exercice (et, au football, le match lui-même)
  const lost = foot && state && state.foot && state.foot.autodraw && state.show.status !== 'idle'; // le match serait remplacé par un autre
  if ((playing() || lost) && !(await ask(lost ? 'Le match est commencé. Le remettre à zéro ? Un nouveau match sera tiré au sort.' : 'L\'émission est en cours. La remettre à zéro ?', 'Remettre à zéro'))) return;
  send('/api/show', { action: 'stop' });
});
$('#scenario').addEventListener('change', async (e) => {
  const id = e.target.value; e.target.blur(); // le clavier revient au déroulé : sinon ← → changeraient encore d'émission
  if (state && state.show.status !== 'idle' && !(await ask('Une émission est en cours ou en pause. Changer d\'émission la remet à zéro.', 'Changer d\'émission'))) { e.target.value = state.show.scenario; return; }
  send('/api/show', { action: 'scenario', id });
});
// reprise au début d'une séquence voisine (touches ← →)
function seekSection(dir) {
  if (!scenario || !state) return;
  const t = showTime(state).t, secs = scenario.sections;
  let i = -1; secs.forEach((s, k) => { if (t >= s.start - 0.25) i = k; });
  // ← : début de la séquence en cours si elle est entamée depuis plus de 3 s, sinon la précédente
  const j = dir > 0 ? i + 1 : (i >= 0 && t - secs[i].start > 3 ? i : i - 1);
  if (j >= 0 && j < secs.length) send('/api/show', { action: 'seek', t: secs[j].start });
}
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey || document.querySelector('dialog[open]')) return;
  const tg = e.target, typing = tg.tagName === 'TEXTAREA' || tg.tagName === 'SELECT' || (tg.tagName === 'INPUT' && !/checkbox|radio|range|button/.test(tg.type));
  if (typing) return;
  const range = tg.tagName === 'INPUT' && tg.type === 'range';
  // Espace = lecture / pause partout, même si une case ou un bouton vient d'être cliqué (sinon Espace le réactiverait)
  if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) $('#btnPlay').click(); return; }
  if (e.repeat) return;
  if (e.key === 'ArrowRight' && !range) { e.preventDefault(); seekSection(1); }
  else if (e.key === 'ArrowLeft' && !range) { e.preventDefault(); seekSection(-1); }
  else if (/^(Digit|Numpad)[1-4]$/.test(e.code) && (foot || !e.code.endsWith('4'))) select(+e.code.slice(-1)); // position de la touche : sur un clavier français, la rangée du haut donne & é " ' sans Maj
  else if (e.key === 's' || e.key === 'S') $('#ckScripte').click();
  else if (e.key === 'e' || e.key === 'E') $('#ckListen').click();
  else if (e.key === 'j' || e.key === 'J') $('#btnLog').click();
  else if (e.key === '?' || e.key === 'F1') { e.preventDefault(); $('#btnHelp').click(); }
});
$('#bar').addEventListener('click', (e) => {
  if (!scenario) return; const r = e.currentTarget.getBoundingClientRect(), t = (e.clientX - r.left) / r.width * scenario.duration;
  const s = [...scenario.sections].reverse().find((k) => k.start <= t); if (s) send('/api/show', { action: 'seek', t: s.start });
});

const people = () => (scenario && scenario.people) || { A: { name: 'A' }, B: { name: 'B' } };
function buildConducteur() {
  if (foot) return buildFootConducteur();
  const box = $('#cond'); box.textContent = '';
  const segs = $('#barSegs'); segs.textContent = '';
  if (!scenario) { box.append(el('div', { class: 'sec', text: 'Aucun scénario trouvé dans le dossier « medias ».' })); return; }
  $('#tcTotal').textContent = '/ ' + mmss(scenario.duration);
  scenario.sections.forEach((s, i) => {
    const seg = el('i', { class: s.kind, title: s.title }); seg.style.left = (s.start / scenario.duration * 100) + '%'; seg.style.width = (s.dur / scenario.duration * 100) + '%'; segs.append(seg);
    const lines = el('div', { class: 'lines' });
    for (const l of scenario.items) {
      if (l.type !== 'line' || l.start < s.start - 0.01 || l.start >= s.start + s.dur - 0.01 || s.kind !== 'plateau') continue;
      const hint = l.look === 'cam' ? 'face caméra' : l.look === 'wide' ? 'vers le plan large' : '';
      lines.append(el('div', { class: 'ln', 'data-line': l.id }, el('b', { text: people()[l.who].name.split(' ')[0] + ' :' }), l.text, hint ? el('span', { class: 'cam', text: `(${hint})` }) : null));
    }
    // « Texte » : lire les répliques d'une séquence sans y sauter
    const more = lines.childElementCount ? el('button', { class: 'more', type: 'button', text: 'Texte', title: 'Afficher ou masquer le texte de cette séquence, sans y sauter' }) : null;
    const sec = el('div', { class: 'sec ' + s.kind, 'data-i': i },
      el('div', { class: 'h' }, el('span', { class: 'n', text: i + 1 }), el('span', { class: 't', text: s.title }), more, el('span', { class: 'remain' }), el('span', { class: 'src', text: s.source || '—' }),
        el('span', { class: 'time', text: `${mmss(s.start)} · ${mmss(s.dur)}` })),
      s.notes ? el('div', { class: 'notes', text: s.notes }) : null, lines);
    if (more) more.addEventListener('click', (e) => { e.stopPropagation(); sec.classList.toggle('open'); });
    sec.addEventListener('click', () => send('/api/show', { action: 'seek', t: s.start }));
    box.append(sec);
  });
  for (const k of Object.keys(people())) { const t = document.getElementById('pl' + k); if (t) t.textContent = people()[k].name.split(' ')[0]; }
  drawAim();
}

let curSec = -1, curLine = '';
// grand décompte sous la barre de temps : level = idle | (rien) | soon | now | replay
let cdKey = '';
function setCountdown(label, secs, level) {
  const time = secs == null ? '' : left(secs), k = label + '|' + time + '|' + level;
  if (k === cdKey) return; cdKey = k;
  $('#cd').className = 'cd ' + (level || ''); $('#cdLabel').textContent = label; $('#cdTime').textContent = time;
}
const urgency = (r) => (r <= 5 ? 'now' : r <= 10 ? 'soon' : '');
// partie commune au plateau et au football : horloge, temps restant, barre, séquence en cours
function tickCommon(t, playLabel) {
  const sh = state.show, active = sh.status !== 'idle';
  $('#tc').textContent = mmss(t); document.querySelector('.tc').classList.toggle('live', sh.status === 'playing');
  $('#tcLeft').textContent = active && scenario ? 'reste ' + left(scenario.duration - t) : '';
  $('#btnPlay').textContent = sh.status === 'playing' ? '❚❚ Pause' : sh.status === 'paused' ? '▶ Reprendre' : playLabel;
  const title = (sh.status === 'playing' ? '▶ ' : sh.status === 'paused' ? '❚❚ ' : '') + (active ? mmss(t) + ' — ' : '') + 'RégieSim';
  if (document.title !== title) document.title = title;
  if (!scenario) return -1;
  const pc = (t / scenario.duration * 100) + '%'; $('#barPos').style.left = pc; $('#barDone').style.width = pc;
  let si = -1; if (active) scenario.sections.forEach((s, i) => { if (t >= s.start) si = i; });
  if (si !== curSec) {
    curSec = si;
    document.querySelectorAll('#cond .sec').forEach((e, i) => { e.classList.toggle('cur', i === si); e.classList.toggle('done', si >= 0 && i < si); const l = e.querySelector('.remain'); if (l && i !== si) l.textContent = ''; });
    const e = document.querySelector('#cond .sec.cur'); if (e) e.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  const cl = si >= 0 && document.querySelector('#cond .sec.cur .remain');
  if (cl) { const s = scenario.sections[si], v = 'reste ' + left(s.start + s.dur - t); if (cl.textContent !== v) cl.textContent = v; }
  return si;
}
function tickTransport(st) {
  if (!state) return;
  if (foot && fstadium && fstadium.md) return tickFoot(st);
  const sh = state.show, t = Math.min(st.t, scenario ? scenario.duration : 0);
  const si = tickCommon(t, "▶ Lancer l'émission");
  if (!scenario) { setCountdown('Aucune émission dans le dossier « medias ».', null, 'idle'); return; }
  const active = sh.status !== 'idle';
  const line = active ? scenario.items.find((l) => l.type === 'line' && t >= l.start - 0.05 && t < l.start + l.dur + 0.25) : null;
  const media = active ? scenario.items.find((m) => m.type === 'media' && t >= m.start && t < m.start + m.dur) : null;
  const lid = line ? line.id : '';
  if (lid !== curLine) { curLine = lid; document.querySelectorAll('#cond .ln').forEach((e) => e.classList.toggle('cur', e.dataset.line === lid)); }
  const who = $('#nowWho'), text = $('#nowText');
  if (!active) { who.textContent = 'Plateau en attente'; text.textContent = 'Les caméras tournent : vous pouvez régler le plateau et vérifier vos sources.'; }
  else if (media) { who.textContent = 'MÉDIA à l\'antenne'; text.textContent = media.title + ' — préparer le retour plateau'; }
  else if (line) { const p = people()[line.who]; who.textContent = `${p.name}${line.look === 'cam' ? ' — face caméra' : ''}`; text.textContent = line.text; }
  else { const s = scenario.sections[si]; who.textContent = s ? s.title : ''; text.textContent = s && s.kind === 'wait' ? 'Silence plateau.' : '…'; }
  // décompte : fin du média en cours, sinon prochain média, sinon fin de l'émission
  if (!active) { const first = scenario.items.find((m) => m.type === 'media'); setCountdown(first ? `Prêt — ${first.title} ${left(first.start)} après le lancement` : 'Prêt', null, 'idle'); }
  else { const c = plateauCountdown(scenario, t); setCountdown(c.label, c.left, urgency(c.left)); }
  // écoute des voix sur ce poste
  const wantListen = listen === null ? (state.caspar.state !== 'ready') : listen;
  if (wantListen && st.live && line && t >= line.start && voiceId !== line.id && t - line.start < line.dur - 0.2) playVoice(line, t);
  if (!st.live && voiceId) stopVoice();
}
let voice = null, voiceId = '';
function playVoice(line, t) {
  stopVoice(); voiceId = line.id;
  voice = new Audio(`/medias/${scenario.id}/${line.id}.wav`); voice.currentTime = Math.max(0, t - line.start);
  voice.play().catch(() => {});
}
function stopVoice() { if (voice) { voice.pause(); voice = null; } voiceId = ''; }

// ---------- lecteur média ----------
const video = $('#mediaVideo');
let clipsKey = '', mediaSrc = '';
function drawClips() {
  const key = JSON.stringify(state.clips) + state.media.clip + state.media.status;
  if (key === clipsKey) return; clipsKey = key;
  const box = $('#clips'); box.textContent = '';
  if (!state.clips.length) box.append(el('div', { class: 'clip', text: 'Aucun clip dans medias/CLIPS.' }));
  for (const c of state.clips) {
    const cur = state.media.clip === c.name ? (state.media.status === 'playing' ? ' playing' : state.media.status === 'cued' || state.media.status === 'paused' ? ' cued' : '') : '';
    box.append(el('div', { class: 'clip' + cur }, el('span', { class: 'nm', text: c.name, title: c.name + ' — ' + c.file }), el('span', { class: 'du', text: c.dur ? mmss(c.dur) : '--:--' }),
      el('button', { text: 'Caler', title: 'Première image en pause sur la sortie 4', onclick: () => send('/api/media', { action: 'cue', clip: c.name }) }),
      el('button', { text: '▶', title: 'Lancer', 'aria-label': 'Lancer ' + c.name, onclick: () => send('/api/media', { action: 'play', clip: c.name }) }),
      el('button', { text: '■', title: 'Arrêter', 'aria-label': 'Arrêter le média', onclick: () => send('/api/media', { action: 'stop' }) })));
  }
}
function syncMedia() {
  if (!state) return;
  const m = state.media, clip = state.clips.find((c) => c.name === m.clip), tag = $('#mediaTag');
  $('#mediaName').textContent = m.clip || 'aucun clip';
  tag.className = 'tag' + (m.status === 'playing' ? ' play' : m.status === 'cued' || m.status === 'paused' ? ' cue' : '');
  tag.textContent = m.status === 'playing' ? 'LECTURE' : m.status === 'cued' ? 'CALÉ' : m.status === 'paused' ? 'PAUSE' : '—';
  const src = clip && m.status !== 'idle' && /\.(mp4|webm|mov)$/i.test(clip.file) ? '/medias/' + clip.file : '';
  if (src !== mediaSrc) { mediaSrc = src; if (src) video.src = src; else { video.removeAttribute('src'); video.load(); } }
  if (!src) return;
  const wantListen = listen === null ? (state.caspar.state !== 'ready') : listen;
  video.muted = !wantListen;
  if (m.status === 'playing') {
    const pos = (serverNow() - m.epoch0) / 1000;
    if (pos > (m.dur || 1e9)) { video.pause(); return; }
    if (Math.abs(video.currentTime - pos) > 0.35) video.currentTime = pos;
    if (video.paused) video.play().catch(() => {});
  } else { if (!video.paused) video.pause(); const p = m.status === 'paused' ? m.pos : 0; if (Math.abs(video.currentTime - p) > 0.1) video.currentTime = p; }
}
setInterval(syncMedia, 250);

// Changement de décor (Plein Cadre <-> Hors Champ) : nouveau plateau pour les moniteurs, plan redessiné
function useSet(name) {
  name = name === 'horschamp' ? name : 'pleincadre';
  if (name === setName) return;
  setName = name; layout = null; dragging = null;
  if (studio) {
    studio.dispose(); studio = new Studio({ set: name }); studio.attachRenderer(renderer);
    if (scenario && scenario.kind !== 'foot') studio.setScenario(scenario);
    if (state && state.render && state.render.people) studio.setPeopleStyle(state.render.people);
  }
  buildPlan(); drawAim();
  if (!foot) $('#planTitle').textContent = placeOf(sel) === 'duplex' ? 'Lieu du duplex (CAM 3)' : 'Plan du plateau';
}

// ---------- état serveur ----------
async function loadScenario() {
  const sh = state.show, key = sh.scenario + '|' + sh.duration + '|' + (sh.rev || 0);
  if (key === scenarioKey) return; scenarioKey = key;
  let sc = null;
  try { sc = sh.scenario ? await (await fetch('/api/scenario?id=' + encodeURIComponent(sh.scenario))).json() : null; } catch (e) { if (key === scenarioKey) scenarioKey = ''; return; }
  // une réponse en retard ne doit pas écraser un choix plus récent (remise à zéro du football, puis changement
  // d'émission aussitôt : le gros fichier du match arrivait après et l'écran restait sur le football)
  if (key !== scenarioKey) return;
  scenario = sc;
  const isFoot = !!(scenario && scenario.kind === 'foot') && ensureStadium();
  if (isFoot) { fstadium.setMatch(scenario.foot); buildFootSounds(); } else if (fstadium && foot) fstadium.disposeGpu();
  foot = isFoot; applyFootUI();
  if (!isFoot && scenario) useSet(scenario.set);
  if (studio && !isFoot) studio.setScenario(scenario);
  curSec = -2; curLine = '?'; feedKey = ''; buildConducteur(); rebuildCues();
}
let offline = false, bannerKey = '';
function setBanner(msg, bad) {
  const banner = $('#banner'), hidden = !msg || (!bad && pref.get('banner') === msg);
  const k = msg + '|' + bad + '|' + hidden; if (k === bannerKey) return; bannerKey = k;
  banner.hidden = hidden; $('#bannerText').textContent = msg; banner.className = 'banner' + (bad ? ' bad' : '');
}
$('#bannerClose').addEventListener('click', () => { pref.set('banner', $('#bannerText').textContent); bannerKey = ''; $('#banner').hidden = true; });
function apply(s) {
  state = s; offline = false;
  drawScripte(s.config);
  drawAgents(s.agents);
  drawFootPanel(s);
  if (s.show.kind !== 'foot' && s.layout) useSet(s.layout.set);
  if (!dragging && Date.now() - localEdit > 700 && (!s.layout || !s.layout.set || s.layout.set === setName)) { layout = s.layout; if (studio) studio.setLayout(layout); drawCams(); drawPanel(); }
  if (studio && s.render && s.render.people && s.show.kind !== 'foot') studio.setPeopleStyle(s.render.people); // comme sur les sorties (rien à charger pendant le football)
  loadScenario();
  const sc = $('#scenario'), k = JSON.stringify(s.scenarios);
  if (sc.dataset.k !== k) { sc.dataset.k = k; sc.textContent = ''; for (const x of s.scenarios) sc.append(el('option', { value: x.id, text: x.title })); }
  sc.value = s.show.scenario;
  $('#ckBars').checked = s.overlay.bars; $('#ckIdent').checked = s.overlay.ident; $('#ckTest').checked = !!s.overlay.test;
  if (listen === null) $('#ckListen').checked = s.caspar.state !== 'ready';
  // CasparCG et sorties
  const c = s.caspar, pill = $('#caspar');
  const label = { ready: 'CasparCG prêt', starting: 'CasparCG démarre…', absent: 'Mode démonstration (sans SDI)', stopped: 'CasparCG arrêté', error: 'CasparCG en erreur' }[c.state] || c.state;
  const allOk = c.outputs && c.outputs.length === 4 && c.outputs.every((o) => o.ok || o.device <= 0);
  pill.textContent = label; pill.title = c.message + (c.version ? ' — version ' + c.version : '');
  pill.className = 'pill ' + (c.state === 'ready' && allOk ? 'ok' : c.state === 'ready' || c.state === 'starting' || c.state === 'absent' ? 'wait' : 'bad');
  const outs = $('#outs'); outs.textContent = '';
  for (const o of c.outputs || []) outs.append(el('span', { class: o.ok ? 'ok' : o.device > 0 && o.msg !== 'en attente' ? 'bad' : '', text: `${FEED[o.feed] || o.feed} → ${SDI[o.device] ? 'SDI ' + SDI[o.device] : 'DeckLink ' + (o.device || '—')}`, title: `DeckLink ${o.device} — ${o.msg}` }));
  let msg = '', bad = false;
  if (c.state === 'absent' || c.state === 'error' || c.state === 'stopped') { msg = c.message; bad = c.state !== 'absent'; }
  else if (c.state === 'ready' && !allOk) { msg = c.message; bad = true; }
  if (s.vmix && c.state !== 'absent') msg = 'vMix est ouvert sur ce PC : s\'il utilise la carte DeckLink, les sorties du simulateur seront refusées. Fermez vMix, puis « Journal » → « Relancer CasparCG ». ' + msg;
  if (/swiftshader|basic render|llvmpipe|software/i.test((s.render || {}).gpu || '') && c.state === 'ready') { bad = true; msg = 'CasparCG calcule l\'image sans la carte graphique (rendu logiciel) : le rendu sera limité. Essayer Réglages → Moteur graphique → Direct3D 11, et mettre à jour le pilote graphique. ' + msg; }
  setBanner(msg, bad);
  for (const m of monitors) { const cdef = foot && s.foot ? s.foot.cams.find((k) => k.id === m.id) : layout && layout.cameras.find((k) => k.id === m.id); const fps = s.camfps && s.camfps[m.id];
    m.cap.innerHTML = ''; m.cap.append(el('b', { text: cdef ? cdef.name : 'CAM ' + m.id }), (cdef ? cdef.role : '') + (fps ? ` · sortie ${fps} i/s` : '')); }
  // fluidité : cadence réellement produite par les pages caméra de CasparCG
  const r = s.render || {}, fl = (foot ? [1, 2, 3, 4] : [1, 2, 3]).map((i) => s.camfps && s.camfps[i]).filter((v) => v != null);
  const ri = $('#renderInfo');
  if (!fl.length) ri.textContent = c.state === 'ready' ? 'Mesure en cours…' : 'Mesure disponible quand CasparCG tourne.';
  const want = Math.round((r.fps || 50) / (r.tier >= 2 ? 2 : 1)); // niveaux 2 à 5 : 25 images/s
  drawScore(s.perf);
  const igpu = /intel|uhd graphics|iris|hd graphics/i.test(r.gpu || '') && !/nvidia|geforce|radeon|rtx|gtx/i.test(r.gpu || '');
  const who = foot ? '' : r.people === 'real' ? ' Personnages réalistes.' : r.people_fallback ? ' Personnages simplifiés par l\'agent Ressources (le PC ne suivait pas).' : ' Personnages simplifiés.';
  if (fl.length) ri.textContent = `Images/s produites : ${fl.join(' · ')} (attendu : ${want}) — rendu ${TIER[r.tier] || ''}${r.auto ? ' (automatique)' : ''}.` + who + (r.gpu ? ` Carte graphique : ${r.gpu}.` : '') + (r.note ? ' ' + r.note : '')
    + (igpu ? ' CasparCG utilise la puce graphique intégrée Intel : si le PC a une carte NVIDIA ou AMD, l\'imposer pour casparcg.exe dans Paramètres Windows → Système → Affichage → Graphiques (« Performances élevées »).' : '');
  ri.style.color = fl.length && Math.min(...fl) < want - 1 ? 'var(--bad)' : '';
  drawClips(); syncMedia();
}

// ---------- note de fluidité ----------
function drawScore(p) {
  const box = $('#score'), num = $('#scoreNum'), txt = $('#scoreTxt');
  const badge = $('#scoreBadge');
  if (!p || p.score < 0) { box.className = 'score none'; num.textContent = '–'; txt.textContent = 'Fluidité : ' + (p ? p.detail : 'pas de mesure'); badge.hidden = true; return; }
  badge.hidden = false; badge.textContent = `Fluidité ${p.score}/10`; badge.title = `${p.verdict} — ${p.detail}`; badge.className = 'pill ' + (p.score >= 9 ? 'ok' : p.score >= 7 ? 'wait' : 'bad');
  box.className = 'score ' + (p.score >= 9 ? 'ok' : p.score >= 7 ? 'mid' : 'bad');
  num.textContent = p.score;
  const sp = (p.speed || []).filter((v) => v >= 0).map((v) => v.toFixed(1));
  txt.textContent = `Fluidité : ${p.verdict}. ${p.detail}` + (sp.length ? ` Canaux CasparCG : ${sp.join(' · ')} %.` : '');
}

// ---------- réglages, journal, impression, sortie ----------
$('#btnSettings').addEventListener('click', () => {
  const c = state.config; $('#sCaspar').value = c.casparcg_dir || '';
  const box = $('#sOutputs'); box.textContent = '';
  c.outputs.forEach((o, i) => { const s = el('select', { 'data-i': i }); for (let d = 0; d <= 8; d++) s.append(el('option', { value: d, text: d ? (SDI[d] ? `Connecteur SDI ${SDI[d]} (DeckLink ${d})` : `DeckLink ${d}`) : 'désactivée' })); s.value = o.device; box.append(el('label', {}, FEED[o.feed], s)); });
  $('#sMode').value = c.video_mode; $('#sBuffer').value = c.buffer_depth || 6; $('#sAngle').value = c.angle_backend || '';
  $('#sDevices').textContent = (state.caspar.devices || []).length ? 'Cartes vues par CasparCG : ' + state.caspar.devices.join(' · ') : '';
  $('#sEmbedded').checked = c.embedded_audio; $('#sVoice').value = c.voice_output || 'media';
  $('#sSysAudio').checked = c.system_audio; $('#sScreen').checked = c.screen_preview; $('#sQuality').value = c.quality || 'auto'; $('#sLead').value = c.audio_lead_ms;
  $('#sPeople').value = c.people || 'auto';
  $('#sError').hidden = true;
  $('#dlgSettings').showModal();
});
$('#dlgSettings').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox') { e.preventDefault(); $('#sSave').click(); } });
$('#sSave').addEventListener('click', async () => {
  const err = (m) => { $('#sError').textContent = m; $('#sError').hidden = false; };
  const c = { ...state.config, casparcg_dir: $('#sCaspar').value.trim(), video_mode: $('#sMode').value, buffer_depth: +$('#sBuffer').value || 6, angle_backend: $('#sAngle').value,
    embedded_audio: $('#sEmbedded').checked, voice_output: $('#sVoice').value, system_audio: $('#sSysAudio').checked, screen_preview: $('#sScreen').checked,
    quality: $('#sQuality').value, audio_lead_ms: +$('#sLead').value || 0, people: $('#sPeople').value,
    outputs: state.config.outputs.map((o, i) => ({ feed: o.feed, device: +document.querySelector(`#sOutputs select[data-i="${i}"]`).value })) };
  // deux flux sur le même connecteur : on le dit ici, la fenêtre reste ouverte pour corriger
  const used = c.outputs.filter((o) => o.device > 0).map((o) => o.device), dup = used.find((d, i) => used.indexOf(d) !== i);
  if (dup) return err(`Deux flux sont affectés au même connecteur (${SDI[dup] ? 'SDI ' + SDI[dup] : 'DeckLink ' + dup}) : chaque flux doit avoir le sien.`);
  try { await post('/api/config', c); } catch (e) { return err(/fetch|network/i.test(e.message) ? 'Le simulateur ne répond pas : réglages non enregistrés.' : e.message.trim()); }
  $('#dlgSettings').close('ok');
  if (await send('/api/caspar', { action: 'restart' })) toast('Réglages enregistrés. CasparCG redémarre : les sorties reviennent dans quelques secondes.', 'ok');
});
const loadLog = async () => { $('#logText').textContent = await (await fetch('/api/log')).text(); const p = $('#logText'); p.scrollTop = p.scrollHeight; };
$('#btnLog').addEventListener('click', () => { $('#dlgLog').showModal(); loadLog(); });
$('#logRefresh').addEventListener('click', loadLog);
$('#btnDiag').addEventListener('click', () => send('/api/caspar', { action: 'diag' }));
$('#btnRestart').addEventListener('click', async () => { await send('/api/caspar', { action: 'restart' }); setTimeout(loadLog, 1500); });
$('#logCopy').addEventListener('click', async () => {
  const txt = $('#logText').textContent;
  try { await navigator.clipboard.writeText(txt); toast('Journal copié dans le presse-papiers.', 'ok', 3500); }
  catch (e) { const r = document.createRange(); r.selectNodeContents($('#logText')); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); toast('Journal sélectionné : faire Ctrl+C pour le copier.', 'info'); }
});
$('#btnReport').addEventListener('click', async () => {
  // un seul fichier pour l'assistance : journal + réglages + mesures (à la place des photos d'écran)
  try {
    const r = await fetch('/api/report'); if (!r.ok) throw new Error(await r.text());
    const name = (/filename="([^"]+)"/.exec(r.headers.get('Content-Disposition') || '') || [])[1] || 'RegieSim-rapport.zip';
    const a = el('a', { href: URL.createObjectURL(await r.blob()), download: name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    toast(`Rapport enregistré : « ${name} » dans le dossier Téléchargements` + (r.headers.get('X-Rapport-Copie') === '1' ? ' (une copie est aussi dans RegieSim\\logs\\dernier-rapport.zip).' : '.'), 'ok', 12000);
  } catch (e) { toast('Rapport impossible : ' + (e.message || 'le simulateur ne répond pas'), 'bad', 9000); }
});
$('#btnHelp').addEventListener('click', () => { $('#helpVersion').textContent = state ? 'RégieSim ' + state.version : ''; $('#dlgHelp').showModal(); });
$('#btnQuit').addEventListener('click', async () => {
  if (!(await ask('Arrêter le simulateur et couper les sorties SDI ?', 'Quitter'))) return;
  await fetch('/api/quit').catch(() => {});
  offline = true; if (saying) saying.pause(); stopVoice(); stopFootAudio();
  document.body.innerHTML = '<p style="padding:40px;font-size:18px">Simulateur arrêté. Vous pouvez fermer cette fenêtre.</p>'; setTimeout(() => window.close(), 600);
});
$('#btnPrint').addEventListener('click', (e) => {
  e.stopPropagation(); if (!scenario) return;
  const a = $('#printArea'); a.textContent = '';
  a.append(el('h1', { text: 'Conducteur — ' + scenario.title }));
  if (foot) {
    const tb = el('table', {}, el('tr', {}, ...['N°', 'Début', 'Séquence', 'Source', 'Indications'].map((h) => el('th', { text: h }))));
    scenario.sections.forEach((s, i) => tb.append(el('tr', {}, el('td', { text: i + 1 }), el('td', { text: mmss(s.start) }), el('td', { text: s.title }), el('td', { text: s.source }), el('td', { text: s.notes }))));
    const cams = el('table', {}, el('tr', {}, el('th', { text: 'Caméra' }), el('th', { text: 'Rôle' })),
      ...[['CAM 1 (sortie 1)', 'Plan large depuis la tribune principale : le jeu.'], ['CAM 2 (sortie 2)', 'Plan serré sur le ballon, puis sur le buteur.'], ['CAM 3 (sortie 3)', 'Ralentis : buts, fautes, hors-jeu, grosses occasions (« RALENTI » à l\'image, sans volet : la transition se fait au mélangeur ; 1 s d\'image figée au début et à la fin). Entre deux ralentis : plan au bord du terrain.'], ['CAM 4 (sortie 4)', 'Bord terrain / bancs : entraîneurs, remplaçants, joueur à terre, tireur de corner, joie du buteur.']].map(([a, b]) => el('tr', {}, el('td', { class: 'who', text: a }), el('td', { text: b }))));
    a.append(tb, el('h1', { text: 'Les caméras' }), cams, el('p', { text: 'Le match est tiré au sort : les actions (buts, fautes, cartons, corners, remplacements…) ne sont pas connues à l\'avance. Score et chrono sont incrustés sur les 4 caméras.' }));
    window.print(); return;
  }
  const tb = el('table', {}, el('tr', {}, ...['N°', 'Début', 'Durée', 'Séquence', 'Source', 'Indications'].map((h) => el('th', { text: h }))));
  scenario.sections.forEach((s, i) => tb.append(el('tr', {}, el('td', { text: i + 1 }), el('td', { text: mmss(s.start) }), el('td', { text: mmss(s.dur) }), el('td', { text: s.title }), el('td', { text: s.source }), el('td', { text: s.notes }))));
  a.append(tb, el('h1', { text: 'Texte de l\'émission' }));
  const tx = el('table', {}, el('tr', {}, ...['Temps', 'Qui', 'Texte'].map((h) => el('th', { text: h }))));
  for (const l of scenario.items) tx.append(l.type === 'line'
    ? el('tr', {}, el('td', { text: mmss(l.start) }), el('td', { class: 'who', text: people()[l.who].name }), el('td', { text: l.text + (l.look === 'cam' ? '  [face caméra]' : '') }))
    : el('tr', {}, el('td', { text: mmss(l.start) }), el('td', { class: 'who', text: 'MÉDIA' }), el('td', { text: `${l.title} (${mmss(l.dur)})` })));
  a.append(tx); window.print();
});

buildPlan(); buildCams(); select(2);
connect(apply, (ok) => {
  if (ok || offline) return; offline = true;
  $('#caspar').textContent = 'Simulateur déconnecté'; $('#caspar').className = 'pill bad';
  setBanner('Simulateur déconnecté : la fenêtre noire « RegieSim » a peut-être été fermée. Relancer RegieSim.exe ; cette page se reconnecte toute seule.', true);
});
requestAnimationFrame(frame);
// horloge de la régie (heure du PC du simulateur)
setInterval(() => { const v = new Date(serverNow()).toLocaleTimeString('fr-FR'); if ($('#clock').textContent !== v) $('#clock').textContent = v; }, 250);

// ================= la scripte : décomptes à voix haute, sur cet ordinateur seulement =================
// Les annonces sont jouées par cette page (balises audio du navigateur) : rien n'est envoyé à CasparCG,
// elles ne peuvent donc pas sortir en SDI. Le calcul des instants est dans annonces.js.
let bank = null, saying = null, saysTimer = 0, audioBlocked = false;
const sounds = {};
function says(text, warn) { const b = $('#scripteSays'); b.textContent = text; b.className = 'says' + (warn ? ' warn' : ''); }
function say(id, force) {
  const cfg = state && state.config; if (!bank || !bank[id] || (!force && !(cfg && cfg.scripte))) return;
  const a = sounds[id] || (sounds[id] = new Audio(`annonces/${id}.mp3`));
  if (saying && saying !== a) saying.pause();
  saying = a; a.volume = Math.max(0, Math.min(1, (cfg ? cfg.scripte_volume : 80) / 100)); a.currentTime = 0;
  clearTimeout(saysTimer);
  a.play().then(() => {
    audioBlocked = false; says('« ' + bank[id].text + ' »');
    saysTimer = setTimeout(() => says(''), Math.max(1.2, bank[id].dur + 0.9) * 1000);
  }).catch((e) => {
    // le navigateur refuse le son tant qu'on n'a pas cliqué dans la page (page rechargée pendant l'émission)
    if (e && e.name === 'NotAllowedError') { audioBlocked = true; says('La scripte est muette : cliquer n\'importe où dans la page pour autoriser le son.', true); }
  });
}
document.addEventListener('pointerdown', () => { if (audioBlocked) { audioBlocked = false; says(''); } });
const scripte = new Scripte((id) => say(id));
function rebuildCues() {
  const durs = {}; if (bank) for (const id in bank) durs[id] = bank[id].dur;
  if (!scenario) scripte.setCues([], 0);
  else if (scenario.kind === 'foot') scripte.setCues(footCues(scenario.foot, !state || state.config.scripte_replays !== false, durs), scenario.duration);
  else scripte.setCues(plateauCues(scenario, durs), scenario.duration);
}
fetch('annonces/annonces.json').then((r) => r.json()).then((b) => {
  bank = b; for (const id in b) { const a = new Audio(`annonces/${id}.mp3`); a.preload = 'auto'; sounds[id] = a; }
  rebuildCues(); if (state) { scripteKey = ''; drawScripte(state.config); }
}).catch(() => { bank = null; });
// Horloge propre, et non celle des aperçus (qui s'arrête quand la fenêtre est cachée). Le métronome tourne dans
// un « worker » : le navigateur ralentit à un battement par seconde, voire par minute, les minuteries d'une page
// en arrière-plan, pas celles d'un worker. Sans worker, on retombe sur une minuterie ordinaire.
const scripteTick = () => {
  if (!state) return;
  if (offline) { scripte.tick(0, false, false); return; } // simulateur arrêté ou déconnecté : elle ne continue pas toute seule
  const st = showTime(state); scripte.tick(st.t, st.live, state.show.status === 'idle');
};
let scripteClock = 'minuterie';
try {
  const w = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 40);'], { type: 'text/javascript' })));
  w.onmessage = scripteTick; scripteClock = 'worker';
  w.onerror = () => { scripteClock = 'minuterie'; setInterval(scripteTick, 40); };
} catch (e) { setInterval(scripteTick, 40); }
document.documentElement.dataset.scripteClock = scripteClock;

let scripteKey = '', volTimer = 0;
function drawScripte(cfg) {
  const k = [cfg.scripte, cfg.scripte_volume, cfg.scripte_replays, !!bank].join('|'); if (k === scripteKey) return;
  const replaysChanged = scripteKey.split('|')[2] !== String(cfg.scripte_replays); scripteKey = k;
  $('#ckScripte').checked = !!cfg.scripte && !!bank; $('#ckScripte').disabled = !bank;
  $('#ckScripteReplays').checked = cfg.scripte_replays !== false; $('#ckScripteReplays').disabled = !cfg.scripte || !bank;
  if (document.activeElement !== $('#scripteVol')) $('#scripteVol').value = cfg.scripte_volume;
  $('#scripteVol').disabled = $('#btnScripteTest').disabled = !bank;
  if (replaysChanged) rebuildCues();
}
$('#ckScripte').addEventListener('change', (e) => {
  if (!e.target.checked && saying) saying.pause();
  send('/api/scripte', { on: e.target.checked });
  toast(e.target.checked ? 'Scripte activée : les décomptes sont dits à voix haute sur cet ordinateur (jamais dans le SDI).' : 'Scripte coupée.', 'info', 3500);
});
$('#ckScripteReplays').addEventListener('change', (e) => send('/api/scripte', { replays: e.target.checked }));
$('#scripteVol').addEventListener('input', (e) => {
  const v = +e.target.value; if (state) state.config.scripte_volume = v; if (saying) saying.volume = v / 100;
  clearTimeout(volTimer); volTimer = setTimeout(() => send('/api/scripte', { volume: v }), 300);
});
$('#btnScripteTest').addEventListener('click', () => say('test', true));

// ================= football =================
function applyFootUI() {
  const f = foot;
  $('#plan').toggleAttribute('hidden', f); $('#pitchmap').toggleAttribute('hidden', !f); // (SVG : pas de propriété « hidden »)
  $('#footPanel').hidden = !f; $('#plateauPanel').hidden = f;
  $('#monMedia').hidden = f; $('#mediaPanel').hidden = f; document.querySelector('.mon[data-cam="4"]').hidden = !f;
  if (f) $('#warn180').hidden = true;
  $('#planTitle').textContent = f ? 'Plan du terrain' : placeOf(sel) === 'duplex' ? 'Lieu du duplex (CAM 3)' : 'Plan du plateau';
  $('#planHint').textContent = f ? 'En direct : joueurs, ballon et ce que cadre chaque caméra.' : 'Glisser une caméra pour la déplacer, glisser son point de visée pour la cadrer.';
  if (f) buildPitchMap();
  if (!f) stopFootAudio();
}

$('#btnNewMatch').addEventListener('click', async () => {
  if (state && state.show.status !== 'idle' && !(await ask('Le match est en cours ou en pause. En tirer un nouveau l\'arrête.', 'Nouveau match'))) return;
  send('/api/foot', { action: 'new' });
});
$('#footMinutes').addEventListener('change', async (e) => {
  e.target.blur();
  if (state && state.show.status !== 'idle' && !(await ask('Changer la durée tire un nouveau match : celui en cours s\'arrête.', 'Changer la durée'))) { e.target.value = String(state.foot.minutes); return; }
  send('/api/foot', { minutes: +e.target.value });
});
$('#ckAutoDraw').addEventListener('change', (e) => send('/api/foot', { autodraw: e.target.checked }));
$('#ckHud').addEventListener('change', (e) => send('/api/foot', { hud: e.target.checked }));
$('#ckComm').addEventListener('change', (e) => send('/api/foot', { commentary: e.target.checked }));

let lastComm = null;
function drawFootPanel(s) {
  const f = s.foot; if (!f) return;
  if (document.activeElement !== $('#footMinutes')) $('#footMinutes').value = String(f.minutes);
  $('#ckAutoDraw').checked = !!f.autodraw; $('#ckHud').checked = f.hud !== false;
  $('#ckComm').checked = f.commentary !== false; $('#ckComm').disabled = !f.commentary_ready;
  $('#commMissing').hidden = !!f.commentary_ready;
  if (foot && fstadium && fstadium.md && f.commentary !== lastComm) { lastComm = f.commentary; buildFootSounds(); }
  if (foot && f.seed) $('#matchInfo').textContent = `Match n° ${f.seed} — ${f.minutes} min de jeu. Les actions sont tirées au sort${f.autodraw ? ' ; un nouveau match est tiré à chaque remise à zéro' : ''}.`;
}

// ---------- plan du terrain ----------
const pm = $('#pitchmap');
let pmDots = null, pmCams = null, pmBall = null;
function buildPitchMap() {
  if (pmDots || !fstadium || !fstadium.md) { if (pmDots) colorDots(); return; }
  const g = svg('g', {}, pm), W = 0.25, line = { fill: 'none', stroke: '#e8eaf0', 'stroke-width': W, opacity: 0.55 };
  svg('rect', { x: -60, y: -42, width: 120, height: 84, fill: '#1d3b1f' }, g);
  for (let k = -10; k < 10; k += 2) svg('rect', { x: k * 5.25, y: -34, width: 5.25, height: 68, fill: '#22462a' }, g);
  svg('rect', { x: -52.5, y: -34, width: 105, height: 68, ...line }, g);
  svg('line', { x1: 0, y1: -34, x2: 0, y2: 34, ...line }, g); svg('circle', { cx: 0, cy: 0, r: 9.15, ...line }, g);
  for (const sx of [-1, 1]) {
    svg('rect', { x: sx > 0 ? 36 : -52.5, y: -20.16, width: 16.5, height: 40.32, ...line }, g);
    svg('rect', { x: sx > 0 ? 47 : -52.5, y: -9.16, width: 5.5, height: 18.32, ...line }, g);
    svg('rect', { x: sx > 0 ? 52.5 : -54.5, y: -3.66, width: 2, height: 7.32, fill: '#e8eaf0', opacity: 0.8 }, g);
  }
  const t = svg('text', { x: -59, y: 45, 'text-anchor': 'start', 'font-size': 2.6, fill: '#667085' }, g); t.textContent = 'TRIBUNE PRINCIPALE — CAMÉRAS'; // à gauche : les caméras sont au centre
  const bt = svg('text', { x: 0, y: 39.5, 'text-anchor': 'middle', 'font-size': 2, fill: '#667085' }, g); bt.textContent = 'bancs de touche';
  pmCams = {};
  for (const id of [1, 2, 3, 4]) {
    const cg = svg('g', {}, pm), col = CAMCOL[id];
    const cone = svg('polygon', { fill: col, opacity: 0.12 }, cg), dot = svg('circle', { r: 1.4, fill: col, stroke: '#0a0c10', 'stroke-width': 0.3 }, cg);
    const lb = svg('text', { 'font-size': 2.6, 'font-weight': 700, fill: col, 'text-anchor': 'middle' }, cg); lb.textContent = id;
    pmCams[id] = { cone, dot, lb };
  }
  const dg = svg('g', {}, pm);
  pmDots = fstadium.md.m.people.map(() => svg('circle', { r: 1.0, 'stroke-width': 0.25, stroke: '#0a0c10' }, dg));
  pmBall = svg('circle', { r: 0.7, fill: '#fff', stroke: '#000', 'stroke-width': 0.2 }, dg);
  colorDots();
}
function colorDots() { fstadium.md.m.people.forEach((p, i) => pmDots[i] && pmDots[i].setAttribute('fill', p.shirt)); }
const _pp = { x: 0, z: 0 }, _bb = { x: 0, y: 0, z: 0 }, _dir = new THREE.Vector3();
function drawPitchMap(t) {
  if (!pmDots) return;
  const md = fstadium.md;
  if (pmDots.length !== md.P) { pm.textContent = ''; pmDots = null; buildPitchMap(); return; }
  for (let i = 0; i < md.P; i++) {
    const vis = md.pos(i, t, _pp);
    pmDots[i].setAttribute('visibility', vis ? 'visible' : 'hidden');
    if (vis) { pmDots[i].setAttribute('cx', _pp.x.toFixed(2)); pmDots[i].setAttribute('cy', _pp.z.toFixed(2)); }
  }
  md.ball(t, _bb); pmBall.setAttribute('visibility', _bb.y >= 0 ? 'visible' : 'hidden'); pmBall.setAttribute('cx', _bb.x.toFixed(2)); pmBall.setAttribute('cy', _bb.z.toFixed(2));
  for (const id of [1, 2, 3, 4]) {
    const c = fstadium.cams[id], e = pmCams[id]; if (!c) continue;
    const x = c.position.x, z = c.position.z, R = 70;
    c.getWorldDirection(_dir); const a = Math.atan2(_dir.z, _dir.x), h = Math.atan(Math.tan(THREE.MathUtils.degToRad(c.fov) / 2) * c.aspect);
    e.cone.setAttribute('points', `${x},${z} ${x + Math.cos(a - h) * R},${z + Math.sin(a - h) * R} ${x + Math.cos(a + h) * R},${z + Math.sin(a + h) * R}`);
    e.dot.setAttribute('cx', x); e.dot.setAttribute('cy', z); e.lb.setAttribute('x', x + (id === 2 ? 2.6 : id === 1 ? -2.6 : 0)); e.lb.setAttribute('y', z + (id >= 3 ? -2 : 3.6));
  }
}

// ---------- conducteur et fil du match ----------
let feedKey = '';
const FEEDK = { walkout: 'walkout', lineup: 'lineup', goal: 'goal', penalty: 'penalty', yellow: 'yellow', sub: 'sub', offside: 'offside', foul: 'foul', save: 'save', wide: 'wide', corner: 'corner', kickoff: 'kickoff', end: 'end' };
function buildFootConducteur() {
  const box = $('#cond'); box.textContent = '';
  const segs = $('#barSegs'); segs.textContent = '';
  $('#tcTotal').textContent = '/ ' + mmss(scenario.duration);
  scenario.sections.forEach((s, i) => {
    const seg = el('i', { class: s.kind === 'foot' ? 'plateau' : s.kind, title: s.title }); seg.style.left = (s.start / scenario.duration * 100) + '%'; seg.style.width = (s.dur / scenario.duration * 100) + '%'; segs.append(seg);
    const sec = el('div', { class: 'sec ' + (s.kind === 'foot' ? 'plateau' : s.kind), 'data-i': i },
      el('div', { class: 'h' }, el('span', { class: 'n', text: i + 1 }), el('span', { class: 't', text: s.title }), el('span', { class: 'src', text: s.source || '—' }),
        el('span', { class: 'time', text: `${mmss(s.start)} · ${mmss(s.dur)}` })),
      s.notes ? el('div', { class: 'notes', text: s.notes }) : null);
    sec.querySelector('.h .t').after(el('span', { class: 'remain' }));
    sec.addEventListener('click', () => send('/api/show', { action: 'seek', t: s.start }));
    box.append(sec);
  });
  box.append(el('div', { class: 'panel-title', style: 'margin:10px 0 0 8px' }, 'Fil du match ', el('span', { class: 'hint', text: 'les actions apparaissent quand elles ont eu lieu ; cliquer pour revoir' })), el('div', { class: 'feed', id: 'feed' }));
}
function drawFeed(t, active) {
  const md = fstadium.md, m = md.m;
  const evs = active ? md.events.filter((e) => e.t <= t && FEEDK[e.k] && (e.big || e.k === 'corner')) : [];
  const key = evs.length + '|' + m.seed;
  if (key === feedKey) return; feedKey = key;
  const box = $('#feed'); if (!box) return; box.textContent = '';
  if (!evs.length) { box.append(el('div', { class: 'ev' }, el('b', { text: '' }), el('span', { text: active ? 'Rien de notable pour l\'instant.' : 'Le fil se remplit pendant le match.' }))); return; }
  for (const e of evs.slice().reverse()) {
    const min = e.t < m.pre ? '—' : `${Math.min(Math.floor((e.t - m.pre) / 60) + 1, Math.ceil(m.length / 60))}'`;
    const row = el('div', { class: 'ev ' + e.k, title: 'Revoir cette action (reprise 6 s avant)' }, el('b', { text: min }), el('span', { text: e.text }));
    row.addEventListener('click', () => send('/api/show', { action: 'seek', t: Math.max(0, e.t - 6) }));
    box.append(row);
  }
}
function tickFoot(st) {
  const sh = state.show, md = fstadium.md, m = md.m, t = Math.min(st.t, scenario.duration), active = sh.status !== 'idle';
  tickCommon(t, '▶ Lancer le match');
  drawFeed(t, active);
  const who = $('#nowWho'), text = $('#nowText');
  const h = hudModel(md, t);
  if (!active) { who.textContent = 'Avant-match'; text.textContent = 'Les caméras tournent : vous pouvez vérifier vos sources. Le match n\'est connu de personne.'; }
  else if (t < m.pre) {
    who.textContent = t < m.lineup ? 'Entrée des joueurs' : t < m.disperse ? 'Alignement des équipes' : 'Avant-match';
    text.textContent = t < m.lineup ? 'Les arbitres puis les deux équipes sortent du tunnel.' : t < m.disperse ? 'Les joueurs saluent le public, face aux caméras.' : 'Chacun rejoint sa place.';
  }
  else {
    who.textContent = `${h.ended ? 'Fin du match' : 'Match ' + h.clock} — ${m.teams[0].short} ${h.score[0]}-${h.score[1]} ${m.teams[1].short}`;
    const last = md.events.filter((e) => e.big && e.t <= t && t - e.t < 12).pop();
    text.textContent = last ? last.text : 'Jeu en cours.';
  }
  // décompte : ralenti (prioritaire), sinon coup d'envoi, fin du match, fin de l'émission
  if (!active) setCountdown(`Prêt — coup d'envoi ${left(m.pre)} après le lancement`, null, 'idle');
  else {
    const cur = md.replayAt(t), up = md.replays.find((r) => r.start > t && r.start - t <= 4);
    if (cur) setCountdown(`${cur.title} · CAM 3 — retour au direct dans`, cur.start + cur.dur - t, 'replay');
    else if (up) setCountdown('Ralenti prêt sur la CAM 3 — il part dans', up.start - t, 'soon');
    else if (t < m.pre) setCountdown('Coup d\'envoi dans', m.pre - t, urgency(m.pre - t));
    else if (t < m.end) setCountdown('Fin du match dans', m.end - t, urgency(m.end - t));
    else setCountdown('Fin de l\'émission dans', scenario.duration - t, urgency(scenario.duration - t));
  }
  // commentaire en cours (sous-titre pour l'enseignant)
  const cm = active && (state.foot ? state.foot.commentary !== false : true) ? (m.calls || []).find((c) => t >= c.t && t < c.t + c.d + 0.4) : null;
  $('#nowComm').textContent = cm ? '🎙 ' + cm.text : '';
  footAudio(st, t);
}

// ---------- écoute du stade sur ce poste (mode démonstration) ----------
let fSounds = [], fSoundT = -1, amb = null;
function buildFootSounds() {
  const m = fstadium.md.m; fSounds = [];
  for (const a of m.acts) if (a.k === 'whistle' && m.people[a.w] && m.people[a.w].role === 'ref') fSounds.push({ t: a.t, f: a.d > 1.5 ? 'SIFFLET_FIN' : 'SIFFLET' });
  for (const e of m.events) {
    if (e.k === 'goal') fSounds.push({ t: e.t, f: 'BUT' }); else if ((e.k === 'wide' || e.k === 'save') && e.big) fSounds.push({ t: e.t + (e.k === 'wide' ? 0.9 : 0), f: 'OOH' });
    else if (e.k === 'walkout') fSounds.push({ t: e.t + 1.2, f: 'APPLAUDISSEMENTS' }); else if (e.k === 'end') fSounds.push({ t: e.t + 1.5, f: 'APPLAUDISSEMENTS' });
  }
  if (!state.foot || state.foot.commentary !== false) for (const c of m.calls || []) fSounds.push({ t: c.t, path: `/medias/COMMENTAIRE/${c.id}.wav` });
  fSounds.sort((a, b) => a.t - b.t); fSoundT = -1;
}
function stopFootAudio() { if (amb) { amb.pause(); amb = null; } }
function footAudio(st, t) {
  const want = (listen === null ? state.caspar.state !== 'ready' : listen) && st.live;
  if (!want) { stopFootAudio(); fSoundT = t; return; }
  if (!amb) { amb = new Audio('/medias/FOOT/FOULE.wav'); amb.loop = true; amb.volume = 0.8; amb.play().catch(() => {}); }
  if (fSoundT >= 0 && t > fSoundT) for (const s of fSounds) if (s.t > fSoundT && s.t <= t && t - s.t < 1) new Audio(s.path || `/medias/FOOT/${s.f}.wav`).play().catch(() => {});
  fSoundT = t;
}

// ---------- agents ----------
function drawAgents(ag) {
  const box = $('#agents'), badge = $('#agentsBadge');
  if (!ag) { box.textContent = ''; badge.hidden = true; return; }
  const k = JSON.stringify(ag); if (box.dataset.k === k) return; box.dataset.k = k; box.textContent = '';
  for (const a of [ag.dero, ag.res]) {
    const n = a.note >= 0 ? `${a.note}/10` : '–';
    box.append(el('div', { class: 'ag ' + a.status, title: a.role },
      el('div', { class: 'h' }, el('b', { text: 'Agent ' + a.name }), el('span', { class: 'st', text: { veille: 'en veille', ok: 'tout va bien', attention: 'intervient', alerte: 'à vérifier' }[a.status] || a.status }), el('span', { class: 'n', text: n, title: 'Note du superviseur' })),
      el('div', { class: 's', text: a.summary }),
      a.note >= 0 && a.note < 10 && a.why ? el('div', { class: 'w', text: 'Superviseur : ' + a.why }) : null,
      a.actions && a.actions.length ? el('div', { class: 'a', text: 'Dernière action : ' + a.actions[0] }) : null));
  }
  box.append(el('div', { class: 'sup', text: ag.sup || '' }));
  const notes = [ag.dero.note, ag.res.note].filter((v) => v >= 0);
  badge.hidden = !notes.length; // (depuis la 1.8, l'agent Ressources est aussi noté pendant le plateau)
  if (notes.length) { const lo = Math.min(...notes); badge.textContent = `Agents ${lo}/10`; badge.title = ag.sup; badge.className = 'pill ' + (lo >= 9 ? 'ok' : lo >= 7 ? 'wait' : 'bad'); }
}
