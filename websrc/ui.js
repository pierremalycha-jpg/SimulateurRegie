// Interface de pilotage du simulateur (poste de l'enseignant).
import * as THREE from 'three';
import { Studio, STAGE, SENSOR_H, hfovFromFocal, FOCAL_MIN, FOCAL_MAX } from './scene.js';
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
const CAMCOL = { 1: '#ffd23f', 2: '#3fd9c4', 3: '#ff7ad1' };
const FEED = { cam1: 'CAM 1', cam2: 'CAM 2', cam3: 'CAM 3', media: 'MÉDIA' };
const SDI = { 1: 1, 2: 3, 3: 2, 4: 4 }; // DeckLink Duo 2 : périphérique -> connecteur
const TIER = ['1080p à 50 images/s, contours lissés', '1080p à 50 images/s', '1080p à 25 images/s, contours lissés', '1080p à 25 images/s', '720p à 25 images/s', '540p à 25 images/s'];

let state = null, scenario = null, scenarioKey = '', layout = null, sel = 2;
let dragging = null, localEdit = 0, dirty = false;
let listen = null; // null = automatique (écoute si CasparCG absent)

// ---------- moniteurs 3D ----------
const glCanvas = document.createElement('canvas'); glCanvas.width = 640; glCanvas.height = 360;
let renderer = null, studio = null;
try {
  renderer = new THREE.WebGLRenderer({ canvas: glCanvas, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1); renderer.setSize(640, 360, false);
  studio = new Studio(); studio.attachRenderer(renderer);
  glCanvas.addEventListener('webglcontextrestored', () => studio.attachRenderer(renderer));
} catch (e) { console.error(e); }
const monitors = [...document.querySelectorAll('.mon[data-cam]')].map((f) => ({ id: +f.dataset.cam, fig: f, ctx: f.querySelector('canvas').getContext('2d'), cap: f.querySelector('figcaption') }));
monitors.forEach((m) => m.fig.addEventListener('click', () => select(m.id)));

let lastDraw = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const live3d = state && state.caspar.state === 'ready'; // CasparCG calcule déjà les 3 caméras : on ménage la carte graphique
  if (now - lastDraw < (live3d ? 100 : 38)) return; lastDraw = now;
  const st = state ? showTime(state) : { t: 0, live: false };
  if (studio) {
    studio.update(st.t, st.live, serverNow() / 1000);
    for (const m of monitors) { studio.render(renderer, m.id); m.ctx.drawImage(glCanvas, 0, 0); }
  }
  tickTransport(st);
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
  const c = cam(); if (!c) return;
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
document.addEventListener('keydown', (e) => { if (e.code === 'Space' && !/INPUT|SELECT|TEXTAREA|BUTTON/.test(e.target.tagName)) { e.preventDefault(); $('#btnPlay').click(); } });
$('#bar').addEventListener('click', (e) => {
  if (!scenario) return; const r = e.currentTarget.getBoundingClientRect(), t = (e.clientX - r.left) / r.width * scenario.duration;
  const s = [...scenario.sections].reverse().find((k) => k.start <= t); if (s) post('/api/show', { action: 'seek', t: s.start });
});

const people = () => (scenario && scenario.people) || { A: { name: 'A' }, B: { name: 'B' } };
function buildConducteur() {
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
    const e = document.querySelector('#cond .sec.cur'); if (e) e.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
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

// ---------- état serveur ----------
async function loadScenario() {
  const sh = state.show, key = sh.scenario + '|' + sh.duration;
  if (key === scenarioKey) return; scenarioKey = key;
  try { scenario = sh.scenario ? await (await fetch('/api/scenario?id=' + encodeURIComponent(sh.scenario))).json() : null; } catch (e) { scenario = null; scenarioKey = ''; }
  if (studio) studio.setScenario(scenario);
  curSec = -2; curLine = '?'; buildConducteur();
}
function apply(s) {
  state = s;
  if (!dragging && Date.now() - localEdit > 700) { layout = s.layout; if (studio) studio.setLayout(layout); drawCams(); drawPanel(); }
  loadScenario();
  const sc = $('#scenario'), k = JSON.stringify(s.scenarios);
  if (sc.dataset.k !== k) { sc.dataset.k = k; sc.textContent = ''; for (const x of s.scenarios) sc.append(el('option', { value: x.id, text: x.title })); }
  sc.value = s.show.scenario;
  $('#ckBars').checked = s.overlay.bars; $('#ckIdent').checked = s.overlay.ident; $('#ckTest').checked = !!s.overlay.test;
  if (listen === null) $('#ckListen').checked = s.caspar.state !== 'ready';
  // CasparCG et sorties
  const c = s.caspar, pill = $('#caspar'), banner = $('#banner');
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
  banner.hidden = !msg; banner.textContent = msg; banner.className = 'banner' + (bad ? ' bad' : '');
  for (const m of monitors) { const cdef = layout && layout.cameras.find((k) => k.id === m.id); const fps = s.camfps && s.camfps[m.id];
    m.cap.innerHTML = ''; m.cap.append(el('b', { text: cdef ? cdef.name : 'CAM ' + m.id }), (cdef ? cdef.role : '') + (fps ? ` · sortie ${fps} i/s` : '')); }
  // fluidité : cadence réellement produite par les pages caméra de CasparCG
  const r = s.render || {}, fl = [1, 2, 3].map((i) => s.camfps && s.camfps[i]).filter((v) => v != null);
  const ri = $('#renderInfo');
  if (!fl.length) ri.textContent = c.state === 'ready' ? 'Mesure en cours…' : 'Mesure disponible quand CasparCG tourne.';
  const want = Math.round((r.fps || 50) / (r.tier >= 2 ? 2 : 1)); // niveaux 2 à 5 : 25 images/s
  drawScore(s.perf);
  const igpu = /intel|uhd graphics|iris|hd graphics/i.test(r.gpu || '') && !/nvidia|geforce|radeon|rtx|gtx/i.test(r.gpu || '');
  if (fl.length) ri.textContent = `Images/s produites : ${fl.join(' · ')} (attendu : ${want}) — rendu ${TIER[r.tier] || ''}${r.auto ? ' (automatique)' : ''}.` + (r.gpu ? ` Carte graphique : ${r.gpu}.` : '') + (r.note ? ' ' + r.note : '')
    + (igpu ? ' CasparCG utilise la puce graphique intégrée Intel : si le PC a une carte NVIDIA ou AMD, l\'imposer pour casparcg.exe dans Paramètres Windows → Système → Affichage → Graphiques (« Performances élevées »).' : '');
  ri.style.color = fl.length && Math.min(...fl) < want - 1 ? 'var(--bad)' : '';
  if (/swiftshader|basic render|llvmpipe|software/i.test(r.gpu || '') && c.state === 'ready') { banner.hidden = false; banner.className = 'banner bad'; banner.textContent = 'CasparCG calcule l\'image sans la carte graphique (rendu logiciel) : le rendu sera limité. Essayer Réglages → Moteur graphique → Direct3D 11, et mettre à jour le pilote graphique. ' + banner.textContent; }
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
  $('#sEmbedded').checked = c.embedded_audio; $('#sAudioCams').checked = c.audio_on_cameras;
  $('#sSysAudio').checked = c.system_audio; $('#sScreen').checked = c.screen_preview; $('#sQuality').value = c.quality || 'auto'; $('#sLead').value = c.audio_lead_ms;
  $('#dlgSettings').showModal();
});
$('#dlgSettings').addEventListener('close', async (e) => {
  if (e.target.returnValue !== 'ok') return;
  const c = { ...state.config, casparcg_dir: $('#sCaspar').value.trim(), video_mode: $('#sMode').value, buffer_depth: +$('#sBuffer').value || 6, angle_backend: $('#sAngle').value,
    embedded_audio: $('#sEmbedded').checked, audio_on_cameras: $('#sAudioCams').checked, system_audio: $('#sSysAudio').checked, screen_preview: $('#sScreen').checked,
    quality: $('#sQuality').value, audio_lead_ms: +$('#sLead').value || 0,
    outputs: state.config.outputs.map((o, i) => ({ feed: o.feed, device: +document.querySelector(`#sOutputs select[data-i="${i}"]`).value })) };
  await post('/api/config', c); await post('/api/caspar', { action: 'restart' });
});
const loadLog = async () => { $('#logText').textContent = await (await fetch('/api/log')).text(); const p = $('#logText'); p.scrollTop = p.scrollHeight; };
$('#btnLog').addEventListener('click', () => { $('#dlgLog').showModal(); loadLog(); });
$('#logRefresh').addEventListener('click', loadLog);
$('#btnDiag').addEventListener('click', () => post('/api/caspar', { action: 'diag' }));
$('#btnRestart').addEventListener('click', async () => { await post('/api/caspar', { action: 'restart' }); setTimeout(loadLog, 1500); });
$('#btnQuit').addEventListener('click', async () => {
  if (!confirm('Arrêter le simulateur et couper les sorties SDI ?')) return;
  await fetch('/api/quit').catch(() => {});
  document.body.innerHTML = '<p style="padding:40px;font-size:18px">Simulateur arrêté. Vous pouvez fermer cette fenêtre.</p>'; setTimeout(() => window.close(), 600);
});
$('#btnPrint').addEventListener('click', (e) => {
  e.stopPropagation(); if (!scenario) return;
  const a = $('#printArea'); a.textContent = '';
  a.append(el('h1', { text: 'Conducteur — ' + scenario.title }));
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
