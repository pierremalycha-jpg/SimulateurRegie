// Interface de pilotage du simulateur (poste de l'enseignant).
import * as THREE from 'three';
import { Studio, STAGE, SENSOR_H, hfovFromFocal, FOCAL_MIN, FOCAL_MAX } from './scene.js';
import { Stadium, hudModel, PITCH } from './stadium.js';
import { connect, showTime, post, serverNow } from './sync.js';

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
const CAMCOL = { 1: '#ffd23f', 2: '#3fd9c4', 3: '#ff7ad1', 4: '#9fe870' };
const MEDIACOL = '#a989ff'; // source 4 du plateau (lecteur média)
const FEED = { cam1: 'CAM 1', cam2: 'CAM 2', cam3: 'CAM 3', media: 'MÉDIA' };
const SDI = { 1: 1, 2: 3, 3: 2, 4: 4 }; // DeckLink Duo 2 : périphérique -> connecteur
const TIER = ['1080p à 50 images/s, contours lissés', '1080p à 50 images/s', '1080p à 25 images/s, contours lissés', '1080p à 25 images/s', '720p à 25 images/s', '540p à 25 images/s'];

let state = null, scenario = null, scenarioKey = '', layout = null, sel = 2;
let dragging = null, localEdit = 0, dirty = false;
let listen = null; // null = automatique (écoute si CasparCG absent)
let local = false;  // mode « Sur cet écran » : pas de SDI, mélangeur au clavier dans l'interface
let soundOn = true; // mode « Sur cet écran » : son de l'émission sur ce PC
const wantListen = () => (local ? soundOn : listen === null ? state.caspar.state !== 'ready' : listen);

// ---------- moniteurs 3D ----------
const glCanvas = document.createElement('canvas'); glCanvas.width = 640; glCanvas.height = 360;
let glW = 640, glH = 360; // définition des aperçus (plus grande en mode « Sur cet écran », pour l'antenne)
let renderer = null, studio = null;
try {
  renderer = new THREE.WebGLRenderer({ canvas: glCanvas, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1); renderer.setSize(640, 360, false);
  studio = new Studio(); studio.attachRenderer(renderer);
  glCanvas.addEventListener('webglcontextrestored', () => studio.attachRenderer(renderer));
} catch (e) { console.error(e); }
const monitors = [...document.querySelectorAll('.mon[data-cam]')].map((f) => ({ id: +f.dataset.cam, fig: f, ctx: f.querySelector('canvas').getContext('2d'), cap: f.querySelector('figcaption') }));
monitors.forEach((m) => {
  m.fig.addEventListener('click', () => { if (local) mixDo('pvw', m.id); if (m.id <= 3) select(m.id); });
  m.fig.addEventListener('dblclick', () => { if (local) mixDo('pgm', m.id); });
});
$('#monMedia').addEventListener('click', () => { if (local) mixDo('pvw', 4); });
$('#monMedia').addEventListener('dblclick', () => { if (local) mixDo('pgm', 4); });

// stade (football) : son propre rendu, créé seulement si l'on choisit le football
let foot = false, fstadium = null, frenderer = null;
const fCanvas = document.createElement('canvas'); fCanvas.width = 640; fCanvas.height = 360;
function ensureStadium() {
  if (fstadium) return true;
  try {
    frenderer = new THREE.WebGLRenderer({ canvas: fCanvas, antialias: true, preserveDrawingBuffer: true });
    frenderer.setPixelRatio(1); frenderer.setSize(glW, glH, false);
    fstadium = new Stadium(); fstadium.attachRenderer(frenderer);
    fCanvas.addEventListener('webglcontextrestored', () => fstadium.attachRenderer(frenderer));
  } catch (e) { console.error(e); return false; }
  return true;
}

let lastDraw = 0, mapTick = 0;
function frame(now) {
  requestAnimationFrame(frame);
  if (local) return frameLocal(now);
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
  ctx.save(); ctx.scale(ctx.canvas.width / 640, ctx.canvas.height / 360);
  ctx.font = '700 15px "Segoe UI", Arial, sans-serif'; ctx.textBaseline = 'middle';
  if (on) {
    const h = hudModel(md, t), txt = `${h.teams[0].short} ${h.score[0]}-${h.score[1]} ${h.teams[1].short}`, clk = h.ended ? 'FIN' : h.clock;
    const w1 = ctx.measureText(txt).width + 14, w2 = ctx.measureText(clk).width + 12;
    ctx.fillStyle = 'rgba(20,22,28,.92)'; ctx.fillRect(18, 16, w1, 24); ctx.fillStyle = '#ffd23f'; ctx.fillRect(18 + w1, 16, w2, 24);
    ctx.fillStyle = '#fff'; ctx.fillText(txt, 25, 29); ctx.fillStyle = '#111'; ctx.fillText(clk, 24 + w1, 29);
    if (h.lower) { ctx.fillStyle = 'rgba(20,22,28,.9)'; ctx.fillRect(18, 300, 300, 34); ctx.fillStyle = h.lower.color; ctx.fillRect(18, 300, 5, 34); ctx.fillStyle = '#fff'; ctx.fillText(h.lower.title, 30, 317); }
  }
  if (id === 3) { const v = fstadium.view(3, t); if (v.replay) { ctx.fillStyle = '#c8102e'; ctx.fillRect(520, 16, 102, 24); ctx.fillStyle = '#fff'; ctx.fillText('● RALENTI', 528, 29); } }
  ctx.restore();
}

// ---------- plan du plateau ----------
const plan = $('#plan');
const gStatic = svg('g', {}, plan), gCams = svg('g', {}, plan);
function buildPlan() {
  svg('rect', { x: -6.7, y: -4.3, width: 13.4, height: 12.5, rx: 0.15, fill: '#10131a', stroke: '#2a2f3b', 'stroke-width': 0.03 }, gStatic);
  for (let x = -6; x <= 6; x++) svg('line', { x1: x, y1: -4.3, x2: x, y2: 8.2, stroke: '#171b24', 'stroke-width': 0.02 }, gStatic);
  for (let z = -4; z <= 8; z++) svg('line', { x1: -6.7, y1: z, x2: 6.7, y2: z, stroke: '#171b24', 'stroke-width': 0.02 }, gStatic);
  svg('path', { d: 'M -6.3 -1.2 Q 0 -6.6 6.3 -1.2', fill: 'none', stroke: '#3b4a86', 'stroke-width': 0.14 }, gStatic);
  svg('circle', { cx: 0, cy: 0, r: STAGE.riserR, fill: '#1a1e29', stroke: '#4fd6ff', 'stroke-width': 0.03 }, gStatic);
  svg('rect', { x: -2.15, y: -2.95, width: 4.3, height: 0.14, fill: '#27207a', stroke: '#6f7cff', 'stroke-width': 0.02 }, gStatic);
  const t0 = svg('text', { x: 0, y: -3.15, 'text-anchor': 'middle', 'font-size': 0.26, fill: '#7f8bd6' }, gStatic); t0.textContent = 'ÉCRAN — FOND DE DÉCOR';
  // zone interdite derrière la ligne des 180°
  svg('rect', { x: -6.7, y: -4.3, width: 13.4, height: 4.25, fill: '#ff5a52', opacity: 0.045 }, gStatic);
  svg('line', { x1: -6.5, y1: -0.05, x2: 6.5, y2: -0.05, stroke: '#ff5a52', 'stroke-width': 0.03, 'stroke-dasharray': '0.18 0.14', opacity: 0.8 }, gStatic);
  const t1 = svg('text', { x: -6.4, y: -0.2, 'font-size': 0.24, fill: '#ff8a84' }, gStatic); t1.textContent = 'ligne des 180°';
  const D = STAGE.desk;
  svg('rect', { x: -D.w / 2, y: D.z - D.d / 2, width: D.w, height: D.d, rx: 0.06, fill: '#d9d6cf', stroke: '#8d8a84', 'stroke-width': 0.02 }, gStatic);
  for (const k of ['A', 'B']) {
    const p = STAGE.people[k];
    svg('circle', { cx: p.x, cy: p.z, r: 0.27, fill: k === 'A' ? '#9c2440' : '#24406e', stroke: '#fff', 'stroke-width': 0.03 }, gStatic);
    svg('line', { x1: p.x, y1: p.z, x2: p.x + Math.sin(p.yaw) * 0.42, y2: p.z + Math.cos(p.yaw) * 0.42, stroke: '#fff', 'stroke-width': 0.05 }, gStatic);
    const t = svg('text', { x: p.x, y: p.z - 0.42, 'text-anchor': 'middle', 'font-size': 0.27, fill: '#e8eaf0', id: 'pl' + k }, gStatic); t.textContent = k;
  }
  for (const s of [-1, 1]) svg('circle', { cx: s * 3.7, cy: -2.3, r: 0.3, fill: '#2f7d4f' }, gStatic);
  const t2 = svg('text', { x: 0, y: 8.0, 'text-anchor': 'middle', 'font-size': 0.26, fill: '#667085' }, gStatic); t2.textContent = 'RÉGIE / PUBLIC';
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
  for (const c of layout.cameras) {
    const e = camEls[c.id]; if (!e) continue;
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
    if (c.z < -0.05) cross = true;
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
  drawCams(); drawPanel();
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
document.querySelectorAll('[data-aim]').forEach((b) => b.addEventListener('click', () => {
  const c = cam(), k = b.dataset.aim;
  if (k === 'C') { c.tx = 0; c.tz = 0; c.th = 1.12; } else { c.tx = STAGE.people[k].x; c.tz = STAGE.people[k].z; c.th = 1.2; }
  changed();
}));
document.querySelectorAll('[data-size]').forEach((b) => b.addEventListener('click', () => {
  const c = cam(), d = Math.hypot(c.tx - c.x, c.tz - c.z, c.th - c.h);
  c.focal = +Math.max(FOCAL_MIN, Math.min(FOCAL_MAX, SENSOR_H * d / +b.dataset.size)).toFixed(1); changed();
}));
$('#btnReset').addEventListener('click', () => { localEdit = 0; post('/api/layout/reset'); });
for (const id of [1, 2, 3]) $('#camtabs').append(el('button', { 'data-cam': id, text: `CAM ${id}`, onclick: () => select(id) }));

// ---------- outils ----------
$('#ckBars').addEventListener('change', (e) => post('/api/overlay', { bars: e.target.checked }));
$('#ckIdent').addEventListener('change', (e) => post('/api/overlay', { ident: e.target.checked }));
$('#ckTest').addEventListener('change', (e) => post('/api/overlay', { test: e.target.checked }));
$('#ckListen').addEventListener('change', (e) => { listen = e.target.checked; if (!listen) stopVoice(); });

// ---------- déroulé ----------
$('#btnPlay').addEventListener('click', () => post('/api/show', { action: state && state.show.status === 'playing' ? 'pause' : 'play' }));
$('#btnStop').addEventListener('click', () => post('/api/show', { action: 'stop' }));
$('#scenario').addEventListener('change', (e) => post('/api/show', { action: 'scenario', id: e.target.value }));
document.addEventListener('keydown', (e) => { if (e.code === 'Space' && !/INPUT|SELECT|TEXTAREA|BUTTON/.test(e.target.tagName) && !document.querySelector('dialog[open]')) { e.preventDefault(); $('#btnPlay').click(); } });
$('#bar').addEventListener('click', (e) => {
  if (!scenario) return; const r = e.currentTarget.getBoundingClientRect(), t = (e.clientX - r.left) / r.width * scenario.duration;
  const s = [...scenario.sections].reverse().find((k) => k.start <= t); if (s) post('/api/show', { action: 'seek', t: s.start });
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
    const sec = el('div', { class: 'sec ' + s.kind, 'data-i': i },
      el('div', { class: 'h' }, el('span', { class: 'n', text: i + 1 }), el('span', { class: 't', text: s.title }), el('span', { class: 'src', text: s.source || '—' }),
        el('span', { class: 'time', text: `${mmss(s.start)} · ${mmss(s.dur)}` })),
      s.notes ? el('div', { class: 'notes', text: s.notes }) : null, lines);
    sec.addEventListener('click', () => post('/api/show', { action: 'seek', t: s.start }));
    box.append(sec);
  });
  for (const k of ['A', 'B']) { const t = document.getElementById('pl' + k); if (t) t.textContent = people()[k].name.split(' ')[0]; }
  const aim = document.querySelectorAll('[data-aim]'); aim[0].textContent = people().A.name.split(' ')[0]; aim[1].textContent = people().B.name.split(' ')[0];
}

let curSec = -1, curLine = '';
function tickTransport(st) {
  if (!state) return;
  if (foot && fstadium && fstadium.md) return tickFoot(st);
  const sh = state.show, t = Math.min(st.t, scenario ? scenario.duration : 0);
  $('#tc').textContent = mmss(t); document.querySelector('.tc').classList.toggle('live', sh.status === 'playing');
  $('#btnPlay').textContent = sh.status === 'playing' ? '❚❚ Pause' : sh.status === 'paused' ? '▶ Reprendre' : "▶ Lancer l'émission";
  if (!scenario) return;
  $('#barPos').style.left = (t / scenario.duration * 100) + '%';
  const active = sh.status !== 'idle';
  let si = -1; if (active) scenario.sections.forEach((s, i) => { if (t >= s.start) si = i; });
  if (si !== curSec) {
    curSec = si;
    document.querySelectorAll('#cond .sec').forEach((e, i) => { e.classList.toggle('cur', i === si); e.classList.toggle('done', si >= 0 && i < si); });
    // on fait défiler le conducteur seul (pas la colonne entière, qui peut défiler sur un petit écran)
    const e = document.querySelector('#cond .sec.cur'), box = $('#cond');
    if (e) { const r = e.getBoundingClientRect(), bb = box.getBoundingClientRect(); if (r.top < bb.top || r.bottom > bb.bottom) box.scrollTo({ top: box.scrollTop + r.top - bb.top - 6, behavior: 'smooth' }); }
  }
  const line = active ? scenario.items.find((l) => l.type === 'line' && t >= l.start - 0.05 && t < l.start + l.dur + 0.25) : null;
  const media = active ? scenario.items.find((m) => m.type === 'media' && t >= m.start && t < m.start + m.dur) : null;
  const lid = line ? line.id : '';
  if (lid !== curLine) { curLine = lid; document.querySelectorAll('#cond .ln').forEach((e) => e.classList.toggle('cur', e.dataset.line === lid)); }
  const who = $('#nowWho'), text = $('#nowText'), next = $('#nextMedia');
  if (!active) { who.textContent = 'Plateau en attente'; text.textContent = 'Les caméras tournent : vous pouvez régler le plateau et vérifier vos sources.'; }
  else if (media) { who.textContent = 'MÉDIA à l\'antenne'; text.textContent = media.title; }
  else if (line) { const p = people()[line.who]; who.textContent = `${p.name}${line.look === 'cam' ? ' — face caméra' : ''}`; text.textContent = line.text; }
  else { const s = scenario.sections[si]; who.textContent = s ? s.title : ''; text.textContent = s && s.kind === 'wait' ? `Antenne dans ${Math.max(0, Math.ceil(s.start + s.dur - t))} s` : '…'; }
  next.className = 'next';
  if (media) { const r = media.start + media.dur - t; next.textContent = `Fin du média dans ${mmss(r)} — préparer le retour plateau`; if (r < 6) next.classList.add('soon'); }
  else if (active) { const nm = scenario.items.find((m) => m.type === 'media' && m.start > t); if (nm) { const r = nm.start - t; next.textContent = `Prochain média : ${nm.title} dans ${mmss(r)}`; if (r < 6) next.classList.add('soon'); } else next.textContent = ''; }
  else next.textContent = '';
  // écoute des voix sur ce poste
  if (wantListen() && st.live && line && t >= line.start && voiceId !== line.id && t - line.start < line.dur - 0.2) playVoice(line, t);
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
    box.append(el('div', { class: 'clip' + cur }, el('span', { class: 'nm', text: c.name, title: c.file }), el('span', { class: 'du', text: c.dur ? mmss(c.dur) : '--:--' }),
      el('button', { text: 'Caler', onclick: () => post('/api/media', { action: 'cue', clip: c.name }) }),
      el('button', { text: '▶', title: 'Lancer', onclick: () => post('/api/media', { action: 'play', clip: c.name }) }),
      el('button', { text: '■', title: 'Arrêter', onclick: () => post('/api/media', { action: 'stop' }) })));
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
  video.muted = !wantListen();
  if (m.status === 'playing') {
    const pos = (serverNow() - m.epoch0) / 1000;
    if (pos > (m.dur || 1e9)) { video.pause(); return; }
    if (Math.abs(video.currentTime - pos) > 0.35) video.currentTime = pos;
    if (video.paused) video.play().catch(() => {});
  } else { if (!video.paused) video.pause(); const p = m.status === 'paused' ? m.pos : 0; if (Math.abs(video.currentTime - p) > 0.1) video.currentTime = p; }
}
setInterval(syncMedia, 250);

// ---------- état serveur ----------
async function loadScenario() {
  const sh = state.show, key = sh.scenario + '|' + sh.duration + '|' + (sh.rev || 0);
  if (key === scenarioKey) return; scenarioKey = key;
  try { scenario = sh.scenario ? await (await fetch('/api/scenario?id=' + encodeURIComponent(sh.scenario))).json() : null; } catch (e) { scenario = null; scenarioKey = ''; }
  const isFoot = !!(scenario && scenario.kind === 'foot') && ensureStadium();
  if (isFoot) { fstadium.setMatch(scenario.foot); buildFootSounds(); } else if (fstadium && foot) fstadium.disposeGpu();
  foot = isFoot; applyFootUI();
  if (studio && !isFoot) studio.setScenario(scenario);
  curSec = -2; curLine = '?'; feedKey = ''; buildConducteur();
}
function apply(s) {
  state = s;
  const isLocal = s.config.output_mode === 'local';
  if (isLocal !== local) { local = isLocal; applyModeUI(); }
  if (s.mixer && Date.now() - mixLocalAt > 600) mix = s.mixer;
  if (document.activeElement !== $('#fadeSel')) $('#fadeSel').value = String(s.config.fade_ms || 1000);
  $('#modeSdi').setAttribute('aria-checked', String(s.config.output_mode === 'sdi'));
  $('#modeLocal').setAttribute('aria-checked', String(isLocal));
  if (!s.config.output_mode && !welcomed) { welcomed = true; if (!$('#dlgWelcome').open) $('#dlgWelcome').showModal(); }
  drawAgents(s.agents);
  drawFootPanel(s);
  if (!dragging && Date.now() - localEdit > 700) { layout = s.layout; if (studio) studio.setLayout(layout); drawCams(); drawPanel(); }
  loadScenario();
  const sc = $('#scenario'), k = JSON.stringify(s.scenarios);
  if (sc.dataset.k !== k) { sc.dataset.k = k; sc.textContent = ''; for (const x of s.scenarios) sc.append(el('option', { value: x.id, text: x.title })); }
  sc.value = s.show.scenario;
  $('#ckBars').checked = s.overlay.bars; $('#ckIdent').checked = s.overlay.ident; $('#ckTest').checked = !!s.overlay.test;
  if (listen === null) $('#ckListen').checked = s.caspar.state !== 'ready';
  // CasparCG et sorties
  const c = s.caspar, pill = $('#caspar'), banner = $('#banner');
  const label = { ready: 'CasparCG prêt', starting: 'CasparCG démarre…', absent: 'CasparCG introuvable (pas de SDI)', stopped: 'CasparCG arrêté', error: 'CasparCG en erreur' }[c.state] || c.state;
  const allOk = c.outputs && c.outputs.length === 4 && c.outputs.every((o) => o.ok || o.device <= 0);
  pill.hidden = local;
  pill.textContent = label; pill.title = c.message + (c.version ? ' — version ' + c.version : '');
  pill.className = 'pill ' + (c.state === 'ready' && allOk ? 'ok' : c.state === 'ready' || c.state === 'starting' || c.state === 'absent' ? 'wait' : 'bad');
  const outs = $('#outs'); outs.textContent = ''; outs.hidden = local;
  for (const o of c.outputs || []) outs.append(el('span', { class: o.ok ? 'ok' : o.device > 0 && o.msg !== 'en attente' ? 'bad' : '', text: `${FEED[o.feed] || o.feed} → ${SDI[o.device] ? 'SDI ' + SDI[o.device] : 'DeckLink ' + (o.device || '—')}`, title: `DeckLink ${o.device} — ${o.msg}` }));
  let msg = '', bad = false, act = null;
  if (c.state === 'absent' || c.state === 'error' || c.state === 'stopped') { msg = c.message; bad = c.state !== 'absent'; }
  else if (c.state === 'ready' && !allOk) { msg = c.message; bad = true; }
  if (s.vmix && c.state !== 'absent' && c.state !== 'off') msg = 'vMix est ouvert sur ce PC : s\'il utilise la carte DeckLink, les sorties du simulateur seront refusées. Fermez vMix, puis « Journal » → « Relancer CasparCG ». ' + msg;
  if (local) msg = '';
  else if (c.state === 'absent') { msg = 'CasparCG introuvable : rien ne sort en SDI. Sans carte ni CasparCG, passez en mode « Sur cet écran » pour réaliser au clavier. (Pour la régie : copier CasparCG dans le dossier « casparcg », puis « Journal » → « Relancer CasparCG ».)'; act = ['Passer en mode « Sur cet écran »', () => setMode('local')]; }
  setBanner(msg, bad, act);
  for (const m of monitors) { const cdef = foot && s.foot ? s.foot.cams.find((k) => k.id === m.id) : layout && layout.cameras.find((k) => k.id === m.id); const fps = s.camfps && s.camfps[m.id];
    m.cap.innerHTML = ''; m.cap.append(el('kbd', { class: 'key', text: String(m.id) }), el('b', { text: cdef ? cdef.name : 'CAM ' + m.id }), (cdef ? cdef.role : '') + (fps ? ` · sortie ${fps} i/s` : '')); }
  // fluidité : cadence réellement produite par les pages caméra de CasparCG
  const r = s.render || {}, fl = (foot ? [1, 2, 3, 4] : [1, 2, 3]).map((i) => s.camfps && s.camfps[i]).filter((v) => v != null);
  const ri = $('#renderInfo');
  if (!fl.length) ri.textContent = c.state === 'ready' ? 'Mesure en cours…' : 'Mesure disponible quand CasparCG tourne.';
  const want = Math.round((r.fps || 50) / (r.tier >= 2 ? 2 : 1)); // niveaux 2 à 5 : 25 images/s
  drawScore(s.perf);
  const igpu = /intel|uhd graphics|iris|hd graphics/i.test(r.gpu || '') && !/nvidia|geforce|radeon|rtx|gtx/i.test(r.gpu || '');
  if (fl.length) ri.textContent = `Images/s produites : ${fl.join(' · ')} (attendu : ${want}) — rendu ${TIER[r.tier] || ''}${r.auto ? ' (automatique)' : ''}.` + (r.gpu ? ` Carte graphique : ${r.gpu}.` : '') + (r.note ? ' ' + r.note : '')
    + (igpu ? ' CasparCG utilise la puce graphique intégrée Intel : si le PC a une carte NVIDIA ou AMD, l\'imposer pour casparcg.exe dans Paramètres Windows → Système → Affichage → Graphiques (« Performances élevées »).' : '');
  ri.style.color = fl.length && Math.min(...fl) < want - 1 ? 'var(--bad)' : '';
  if (/swiftshader|basic render|llvmpipe|software/i.test(r.gpu || '') && c.state === 'ready') setBanner('CasparCG calcule l\'image sans la carte graphique (rendu logiciel) : le rendu sera limité. Essayer Réglages → Moteur graphique → Direct3D 11, et mettre à jour le pilote graphique. ' + msg, true, null);
  drawClips(); syncMedia(); drawMixer();
}

// ---------- note de fluidité ----------
function drawScore(p) {
  const box = $('#score'), num = $('#scoreNum'), txt = $('#scoreTxt');
  const badge = $('#scoreBadge');
  if (!p || p.score < 0) { box.className = 'score none'; num.textContent = '–'; txt.textContent = 'Fluidité : ' + (p ? p.detail : 'pas de mesure'); badge.hidden = true; return; }
  badge.hidden = local; badge.textContent = `Fluidité ${p.score}/10`; badge.title = `${p.verdict} — ${p.detail}`; badge.className = 'pill ' + (p.score >= 9 ? 'ok' : p.score >= 7 ? 'wait' : 'bad');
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
  $('#sModeNote').hidden = !local; $('#sdiFields').disabled = local;
  $('#sSave').textContent = local ? 'Enregistrer' : 'Enregistrer et relancer CasparCG';
  $('#dlgSettings').showModal();
});
$('#dlgSettings').addEventListener('close', async (e) => {
  if (e.target.returnValue !== 'ok') return;
  const c = { ...state.config, casparcg_dir: $('#sCaspar').value.trim(), video_mode: $('#sMode').value, buffer_depth: +$('#sBuffer').value || 6, angle_backend: $('#sAngle').value,
    embedded_audio: $('#sEmbedded').checked, voice_output: $('#sVoice').value, system_audio: $('#sSysAudio').checked, screen_preview: $('#sScreen').checked,
    quality: $('#sQuality').value, audio_lead_ms: +$('#sLead').value || 0,
    outputs: state.config.outputs.map((o, i) => ({ feed: o.feed, device: +document.querySelector(`#sOutputs select[data-i="${i}"]`).value })) };
  await post('/api/config', c); if (!local) await post('/api/caspar', { action: 'restart' });
});
const loadLog = async () => { $('#logText').textContent = await (await fetch('/api/log')).text(); const p = $('#logText'); p.scrollTop = p.scrollHeight; };
$('#btnLog').addEventListener('click', () => { $('#btnDiag').disabled = $('#btnRestart').disabled = local; $('#dlgLog').showModal(); loadLog(); });
$('#logRefresh').addEventListener('click', loadLog);
$('#btnDiag').addEventListener('click', () => post('/api/caspar', { action: 'diag' }));
$('#btnRestart').addEventListener('click', async () => { await post('/api/caspar', { action: 'restart' }); setTimeout(loadLog, 1500); });
$('#btnQuit').addEventListener('click', async () => {
  if (!confirm(local ? 'Arrêter le simulateur ?' : 'Arrêter le simulateur et couper les sorties SDI ?')) return;
  await fetch('/api/quit').catch(() => {});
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
connect(apply, (ok) => { if (!ok) { $('#caspar').textContent = 'Simulateur déconnecté'; $('#caspar').className = 'pill bad'; } });
requestAnimationFrame(frame);

// ================= football =================
function applyFootUI() {
  const f = foot;
  $('#plan').toggleAttribute('hidden', f); $('#pitchmap').toggleAttribute('hidden', !f); // (SVG : pas de propriété « hidden »)
  $('#footPanel').hidden = !f; $('#plateauPanel').hidden = f;
  $('#monMedia').hidden = f; $('#mediaPanel').hidden = f; document.querySelector('.mon[data-cam="4"]').hidden = !f;
  if (f) $('#warn180').hidden = true;
  $('#planTitle').textContent = f ? 'Plan du terrain' : 'Plan du plateau';
  $('#planHint').textContent = f ? 'En direct : joueurs, ballon et ce que cadre chaque caméra.' : 'Glisser une caméra pour la déplacer, glisser son point de visée pour la cadrer.';
  if (f) buildPitchMap();
  if (!f) stopFootAudio();
  busKey = ''; drawMixer(); applyStage();
}

$('#btnNewMatch').addEventListener('click', () => post('/api/foot', { action: 'new' }));
$('#footMinutes').addEventListener('change', (e) => post('/api/foot', { minutes: +e.target.value }));
$('#ckAutoDraw').addEventListener('change', (e) => post('/api/foot', { autodraw: e.target.checked }));
$('#ckHud').addEventListener('change', (e) => post('/api/foot', { hud: e.target.checked }));
$('#ckComm').addEventListener('change', (e) => post('/api/foot', { commentary: e.target.checked }));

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
  const t = svg('text', { x: 0, y: 44, 'text-anchor': 'middle', 'font-size': 2.6, fill: '#667085' }, g); t.textContent = 'TRIBUNE PRINCIPALE — CAMÉRAS';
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
    sec.addEventListener('click', () => post('/api/show', { action: 'seek', t: s.start }));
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
    row.addEventListener('click', () => post('/api/show', { action: 'seek', t: Math.max(0, e.t - 6) }));
    box.append(row);
  }
}
function tickFoot(st) {
  const sh = state.show, md = fstadium.md, m = md.m, t = Math.min(st.t, scenario.duration), active = sh.status !== 'idle';
  $('#tc').textContent = mmss(t); document.querySelector('.tc').classList.toggle('live', sh.status === 'playing');
  $('#btnPlay').textContent = sh.status === 'playing' ? '❚❚ Pause' : sh.status === 'paused' ? '▶ Reprendre' : '▶ Lancer le match';
  $('#barPos').style.left = (t / scenario.duration * 100) + '%';
  let si = -1; if (active) scenario.sections.forEach((s, i) => { if (t >= s.start) si = i; });
  if (si !== curSec) { curSec = si; document.querySelectorAll('#cond .sec').forEach((e, i) => { e.classList.toggle('cur', i === si); e.classList.toggle('done', si >= 0 && i < si); }); }
  drawFeed(t, active);
  const who = $('#nowWho'), text = $('#nowText'), next = $('#nextMedia');
  const h = hudModel(md, t);
  if (!active) { who.textContent = 'Avant-match'; text.textContent = 'Les caméras tournent : vous pouvez vérifier vos sources. Le match n\'est connu de personne.'; }
  else if (t < m.pre) {
    who.textContent = t < m.lineup ? 'Entrée des joueurs' : t < m.disperse ? 'Alignement des équipes' : 'Avant-match';
    text.textContent = `Coup d'envoi dans ${mmss(Math.max(0, Math.ceil(m.pre - t)))}`;
  }
  else {
    who.textContent = `${h.ended ? 'Fin du match' : 'Match ' + h.clock} — ${m.teams[0].short} ${h.score[0]}-${h.score[1]} ${m.teams[1].short}`;
    const last = md.events.filter((e) => e.big && e.t <= t && t - e.t < 12).pop();
    text.textContent = last ? last.text : 'Jeu en cours.';
  }
  next.className = 'next'; next.textContent = '';
  if (active) {
    const cur = md.replayAt(t), up = md.replays.find((r) => r.start > t && r.start - t <= 4);
    if (cur) { next.className = 'next replay'; next.textContent = `${cur.title} à l'antenne sur la CAM 3 — retour au direct dans ${Math.max(0, Math.ceil(cur.start + cur.dur - t))} s`; }
    else if (up) { next.className = 'next soon'; next.textContent = `Ralenti prêt sur la CAM 3 : il part dans ${Math.ceil(up.start - t)} s`; }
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
  const want = wantListen() && st.live;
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
  badge.hidden = local || !foot || !notes.length;
  if (notes.length) { const lo = Math.min(...notes); badge.textContent = `Agents ${lo}/10`; badge.title = ag.sup; badge.className = 'pill ' + (lo >= 9 ? 'ok' : lo >= 7 ? 'wait' : 'bad'); }
}

// ================= mode « Sur cet écran » : mélangeur au clavier =================
// Sans carte SDI ni mélangeur : l'interface montre une sortie PRÉPARATION et une sortie ANTENNE au-dessus
// des 4 sources (comme le multiviseur d'une régie). Touches 1 à 4 : la source passe à l'antenne.
let mix = { pgm: 1, pvw: 2, fade_from: 0, fade_at: 0, fade_ms: 1000, since: Date.now(), cuts: [{ t: 0, src: 1 }] };
let mixLocalAt = 0, welcomed = false, busKey = '';
const PVW_CODES = ['KeyQ', 'KeyW', 'KeyE', 'KeyR']; // rangée sous les chiffres : A Z E R (AZERTY), Q W E R (QWERTY)
let pvwKeys = ['A', 'Z', 'E', 'R'];
try {
  if (navigator.keyboard && navigator.keyboard.getLayoutMap) {
    navigator.keyboard.getLayoutMap().then((m) => { pvwKeys = PVW_CODES.map((c, i) => String(m.get(c) || pvwKeys[i]).toUpperCase()); busKey = ''; drawMixer(); drawKeysHelp(); }).catch(() => {});
  }
} catch (e) { /* clavier AZERTY supposé */ }
function drawKeysHelp() { const k = $('#kPvw'); k.textContent = ''; pvwKeys.forEach((c, i) => { if (i) k.append(' '); k.append(el('kbd', { text: c })); }); }
drawKeysHelp();

const pgmCtx = $('#pgmCanvas').getContext('2d'), pvwCtx = $('#pvwCanvas').getContext('2d');

// ---------- changement de mode ----------
async function setMode(m) {
  if (!state || state.config.output_mode === m) return;
  if (m === 'local' && state.caspar.state === 'ready' && !confirm('Passer en mode « Sur cet écran » coupe les 4 sorties SDI (CasparCG est arrêté). Continuer ?')) return;
  try { await post('/api/mode', { mode: m }); } catch (e) { alert('Impossible de changer de mode : ' + e.message); }
}
$('#modeSdi').addEventListener('click', () => setMode('sdi'));
$('#modeLocal').addEventListener('click', () => setMode('local'));
$('#dlgWelcome').addEventListener('cancel', (e) => e.preventDefault()); // un choix est nécessaire
$('#dlgWelcome').addEventListener('close', (e) => { const v = e.target.returnValue; if (v === 'local' || v === 'sdi') post('/api/mode', { mode: v }).catch(() => {}); });

function setBanner(msg, bad, act) {
  const b = $('#banner'), a = $('#bannerAct');
  b.hidden = !msg; b.className = 'banner' + (bad ? ' bad' : '');
  $('#bannerText').textContent = msg;
  a.hidden = !act; if (act) { a.textContent = act[0]; a.onclick = act[1]; }
}

// place à l'écran : en mode « Sur cet écran », le plan du plateau peut se replier (petits écrans)
let stageOpen = true;
try { const v = localStorage.getItem('regiesim.plan'); stageOpen = v === null ? window.innerHeight >= 900 : v === '1'; } catch (e) { /* stockage indisponible */ }
function applyStage() {
  const fold = local && !stageOpen;
  $('#stageBarTxt').textContent = foot ? 'Plan du terrain et réglages du match (nouveau match, durée, habillage, commentaires)' : 'Plan du plateau et réglages des caméras';
  document.querySelector('.stage').hidden = fold; $('#stageBar').hidden = !fold; $('#btnStage').hidden = !local;
}
function toggleStage(open) { stageOpen = open; try { localStorage.setItem('regiesim.plan', open ? '1' : '0'); } catch (e) { /* sans gravité */ } applyStage(); }
$('#btnStage').addEventListener('click', () => toggleStage(false));
$('#stageBar').addEventListener('click', () => toggleStage(true));

function applyModeUI() {
  document.body.classList.toggle('local', local);
  $('#mixView').hidden = !local; $('#mixerPanel').hidden = !local; $('#edl').hidden = !local;
  $('#sdiTools').hidden = local;
  $('#mediaOut').textContent = local ? 'source 4' : 'sortie 4';
  if (!local) document.querySelectorAll('.onair,.onpvw').forEach((e) => e.classList.remove('onair', 'onpvw'));
  applyStage();
  setLocalSize(local ? lvl : -1);
  edlKey = ''; busKey = ''; drawMixer();
  if (local) lastSwitch = performance.now();
}

// ---------- définition des aperçus (adaptée à la puissance du PC) ----------
const LSIZES = [[1280, 720], [960, 540], [640, 360]];
let lvl = 1, lastSwitch = 0, costSum = 0, costN = 0, costT0 = 0, settled = false;
function setLocalSize(k) {
  const [w, h] = k < 0 ? [640, 360] : LSIZES[k];
  if (w === glW && h === glH) return;
  glW = w; glH = h;
  if (renderer) renderer.setSize(w, h, false);
  if (frenderer) frenderer.setSize(w, h, false);
  for (const c of [$('#pgmCanvas'), $('#pvwCanvas')]) { c.width = w; c.height = h; }
}
// coût moyen d'une image : trop lent -> définition plus petite ; très à l'aise -> plus grande (une seule fois)
function adapt(cost, now) {
  costSum += cost; costN++;
  if (!costT0) costT0 = now;
  if (now - costT0 < 3000 || now - lastSwitch < 4000) return;
  const avg = costSum / costN; costSum = 0; costN = 0; costT0 = now;
  if (avg > 30 && lvl < LSIZES.length - 1) { lvl++; settled = true; lastSwitch = now; setLocalSize(lvl); }
  else if (avg < 9 && lvl > 0 && !settled) { lvl--; lastSwitch = now; setLocalSize(lvl); }
}

// ---------- rendu : antenne et préparation à chaque image, les autres sources à tour de rôle ----------
let rr = 0;
const monFig = (id) => (id === 4 && !foot ? $('#monMedia') : monitors.find((m) => m.id === id)?.fig);
const isGL = (id) => foot || id <= 3;
function fadeState() {
  const now = serverNow(), f = mix.fade_from && now < mix.fade_at + mix.fade_ms;
  return { on: !!f, p: f ? Math.max(0, Math.min(1, (now - mix.fade_at) / mix.fade_ms)) : 1 };
}
function paint(ctx, img, alpha, id, t) {
  ctx.globalAlpha = alpha;
  if (img) ctx.drawImage(img, 0, 0, ctx.canvas.width, ctx.canvas.height);
  else { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height); }
  if (img && foot && fstadium && fstadium.md) miniHud(ctx, id, t);
  ctx.globalAlpha = 1;
}
function frameLocal(now) {
  if (now - lastDraw < 38) return; // 25 images/s
  lastDraw = now;
  const c0 = performance.now();
  const st = state ? showTime(state) : { t: 0, live: false }, fd = fadeState();
  const fr = foot && fstadium && fstadium.md;
  if (fr) { fstadium.setDetail((state.foot && state.foot.detail) || 0); fstadium.frame(st.t, serverNow() / 1000); }
  else if (studio) studio.update(st.t, st.live, serverNow() / 1000);
  const list = [], add = (id) => { if (id >= 1 && id <= 4 && !list.includes(id)) list.push(id); };
  if (fd.on) add(mix.fade_from);
  add(mix.pgm); add(mix.pvw);
  const others = [1, 2, 3, 4].filter((id) => !list.includes(id) && (foot || id !== 4) && isGL(id));
  if (others.length) add(others[rr++ % others.length]);
  for (const id of list) {
    let img = null;
    if (isGL(id)) {
      if (fr) { fstadium.render(frenderer, id); img = fCanvas; } else if (studio && !foot) { studio.render(renderer, id); img = glCanvas; }
      const m = monitors.find((k) => k.id === id); if (m && img) { m.ctx.drawImage(img, 0, 0, 640, 360); if (fr) miniHud(m.ctx, id, st.t); }
    } else if (mediaSrc && video.readyState >= 2) img = video; // source 4 du plateau : le lecteur média
    if (id === mix.pvw) paint(pvwCtx, img, 1, id, st.t);
    if (fd.on && id === mix.fade_from) paint(pgmCtx, img, 1, id, st.t);
    if (id === mix.pgm) paint(pgmCtx, img, fd.on ? fd.p : 1, id, st.t);
  }
  if (fr && mapTick++ % 3 === 0) drawPitchMap(st.t);
  tickTransport(st);
  drawEdl(st);
  if (state && document.visibilityState === 'visible') adapt(performance.now() - c0, now);
}

// ---------- commandes ----------
function flash(sel) { const b = document.querySelector(sel); if (!b) return; b.classList.remove('hit'); void b.offsetWidth; b.classList.add('hit'); }
function mixDo(act, src) {
  if (!local) return;
  const m = { ...mix }, now = serverNow(), fd = fadeState();
  if (fd.on) m.fade_from = 0; // une nouvelle commande termine le fondu en cours
  const before = m.pgm;
  if (act === 'pgm') { m.pgm = src; flash(`#busPgm [data-src="${src}"]`); }
  else if (act === 'pvw') { m.pvw = src; flash(`#busPvw [data-src="${src}"]`); }
  else if (act === 'cut' || act === 'fondu') {
    flash(act === 'cut' ? '#btnCut' : '#btnAuto');
    if (m.pvw === m.pgm) return;
    if (act === 'fondu') { m.fade_from = m.pgm; m.fade_at = now; m.fade_ms = +$('#fadeSel').value || 1000; }
    [m.pgm, m.pvw] = [m.pvw, m.pgm];
  }
  if (m.pgm !== before) {
    m.since = now;
    // bande de montage mise à jour tout de suite (le serveur confirme dans la foulée)
    const active = state && state.show.status !== 'idle', t = active ? showTime(state).t : 0;
    m.cuts = active ? [...(mix.cuts || []).filter((c) => c.t < t - 0.001), { t, src: m.pgm, kind: act === 'fondu' ? 'fondu' : 'cut' }] : [{ t: 0, src: m.pgm, kind: 'cut' }];
  }
  mix = m; mixLocalAt = Date.now(); drawMixer();
  post('/api/mixer', { action: act, src }).catch(() => {});
}
document.addEventListener('keydown', (e) => {
  if (!local || e.ctrlKey || e.metaKey || e.altKey) return;
  if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) || document.querySelector('dialog[open]')) return;
  const d = /^(?:Digit|Numpad)([1-4])$/.exec(e.code);
  if (d) { e.preventDefault(); if (!e.repeat) mixDo('pgm', +d[1]); return; }
  const k = PVW_CODES.indexOf(e.code);
  if (k >= 0) { e.preventDefault(); if (!e.repeat) mixDo('pvw', k + 1); return; }
  if ((e.code === 'Enter' || e.code === 'NumpadEnter') && e.target.tagName !== 'BUTTON') { e.preventDefault(); if (!e.repeat) mixDo('cut'); return; }
  if (e.code === 'KeyF') { e.preventDefault(); if (!e.repeat) mixDo('fondu'); }
});
const noFocus = (b) => b.addEventListener('pointerdown', (e) => e.preventDefault()); // la souris ne vole pas le clavier
for (const b of [$('#btnCut'), $('#btnAuto')]) noFocus(b);
$('#btnCut').addEventListener('click', () => mixDo('cut'));
$('#btnAuto').addEventListener('click', () => mixDo('fondu'));
$('#fadeSel').addEventListener('change', (e) => { post('/api/mixer', { fade_ms: +e.target.value }).catch(() => {}); e.target.blur(); });
$('#ckSound').addEventListener('change', (e) => { soundOn = e.target.checked; if (!soundOn) { stopVoice(); stopFootAudio(); } e.target.blur(); });
$('#btnKeys').addEventListener('click', () => $('#dlgKeys').showModal());
function fullscreen() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else $('#pgmFig').requestFullscreen().catch(() => {});
}
$('#btnFull').addEventListener('click', (e) => { e.stopPropagation(); fullscreen(); });
$('#pgmFig').addEventListener('dblclick', fullscreen);

// ---------- affichage du mélangeur ----------
function srcInfo(id) {
  if (foot && state && state.foot) { const c = state.foot.cams.find((k) => k.id === id); return { name: c ? c.name : 'CAM ' + id, role: c ? c.role : '' }; }
  if (id === 4) return { name: 'MÉDIA', role: state && state.media.clip ? state.media.clip : 'lecteur' };
  const c = layout && layout.cameras.find((k) => k.id === id); return { name: c ? c.name : 'CAM ' + id, role: c ? c.role : '' };
}
const srcColor = (id) => (id === 4 && !foot ? MEDIACOL : CAMCOL[id]);
function drawBuses() {
  const key = [foot, pvwKeys.join(''), layout ? layout.cameras.map((c) => c.role).join() : ''].join('|');
  if (key === busKey) return; busKey = key;
  for (const [box, bus] of [[$('#busPgm'), 'pgm'], [$('#busPvw'), 'pvw']]) {
    box.textContent = '';
    for (const id of [1, 2, 3, 4]) {
      const i = srcInfo(id), b = el('button', { type: 'button', class: 'src', 'data-src': id, style: `--c:${srcColor(id)}`, title: (bus === 'pgm' ? 'À l\'antenne' : 'En préparation') + ` : ${i.name} (touche ${bus === 'pgm' ? id : pvwKeys[id - 1]})` },
        el('kbd', { text: bus === 'pgm' ? String(id) : pvwKeys[id - 1] }), el('b', { text: i.name }), el('small', { text: id === 4 && !foot ? 'lecteur' : i.role }));
      noFocus(b); b.addEventListener('click', () => mixDo(bus, id));
      box.append(b);
    }
  }
  $('#mixHint').textContent = `Touches 1 à 4 : à l'antenne · ${pvwKeys.join(' ')} : préparation`;
}
function drawMixer() {
  if (!local) return;
  drawBuses();
  for (const b of document.querySelectorAll('#busPgm .src')) b.classList.toggle('on', +b.dataset.src === mix.pgm);
  for (const b of document.querySelectorAll('#busPvw .src')) b.classList.toggle('on', +b.dataset.src === mix.pvw);
  for (const id of [1, 2, 3, 4]) { const f = monFig(id); if (f) { f.classList.toggle('onair', id === mix.pgm); f.classList.toggle('onpvw', id === mix.pvw && id !== mix.pgm); } }
  const p = srcInfo(mix.pgm), v = srcInfo(mix.pvw);
  $('#pgmCap').textContent = ''; $('#pgmCap').append(el('b', { text: p.name }), ' ' + p.role);
  $('#pvwCap').textContent = ''; $('#pvwCap').append(el('b', { text: v.name }), ' ' + v.role);
  $('#pgmFig').style.setProperty('--c', srcColor(mix.pgm)); $('#pvwFig').style.setProperty('--c', srcColor(mix.pvw));
  $('#btnCut').disabled = $('#btnAuto').disabled = mix.pvw === mix.pgm;
}

// ---------- bande de montage (sous la barre de temps) et état de l'antenne ----------
let edlKey = '';
function drawEdl(st) {
  if (!scenario || !state) return;
  const dur = scenario.duration, cuts = mix.cuts || [], active = state.show.status !== 'idle', t = Math.min(st.t, dur);
  const key = JSON.stringify(cuts) + foot + active;
  const box = $('#edlSegs');
  if (key !== edlKey) {
    edlKey = key; box.textContent = '';
    if (active) cuts.forEach((c, i) => {
      const end = i + 1 < cuts.length ? cuts[i + 1].t : null, nm = srcInfo(c.src).name;
      box.append(el('i', { style: `left:${c.t / dur * 100}%;background:${srcColor(c.src)}`, title: `${nm} — de ${mmss(c.t)}` + (end != null ? ` à ${mmss(end)} (${Math.max(0, end - c.t).toFixed(1)} s)` : '') + (c.kind === 'fondu' ? ' · fondu' : ''), 'data-end': end == null ? '' : end }));
    });
  }
  for (const s of box.children) { const a = parseFloat(s.style.left) / 100 * dur, e = s.dataset.end === '' ? t : +s.dataset.end; s.style.width = Math.max(0, (e - a) / dur * 100) + '%'; }
  // depuis combien de temps la source est à l'antenne (temps de l'émission si elle tourne)
  const last = cuts[cuts.length - 1], since = active && last ? Math.max(0, t - last.t) : (serverNow() - mix.since) / 1000;
  const n = active ? Math.max(0, cuts.length - 1) : 0;
  $('#mixStat').textContent = `À l'antenne : ${srcInfo(mix.pgm).name} depuis ${mmss(since)} · ${n} commutation${n > 1 ? 's' : ''} · aperçu ${glW}×${glH}`;
  $('#pgmSince').textContent = mmss(since);
}
