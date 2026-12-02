// Stade de football : terrain, tribunes, joueurs animés et les 4 caméras automatiques du scénario « Football ».
//
// Le match est calculé à l'avance par le simulateur (foot.go) : positions de chaque personne 10 fois par
// seconde, trajectoires du ballon, gestes (frappes, plongeons, cartons…), événements, ralentis et programme
// de la caméra 4. Cette page ne fait que lire l'instant voulu : les 4 sorties montrent donc toujours la
// même action, et un ralenti n'est que la lecture, au ralenti, d'un instant passé.
//
// Coût de rendu (voir l'agent « Ressources », agents.go) : un seul passage par image, matériaux sans calcul
// de lumière par pixel pour le décor, éclairage par sommet pour les personnages, et tous les personnages
// dessinés en 9 commandes de dessin (une par pièce du corps, pour les ~40 personnes à la fois).
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MeshGouraudMaterial } from 'three/examples/jsm/materials/MeshGouraudMaterial.js';

export const PITCH = { hl: 52.5, hw: 34 };
const HID = -32768;
const SENSOR_H = 5.39;

// ---------- outils ----------
function hash(n) { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); }
function noise(t, seed) { const i = Math.floor(t), f = t - i, u = f * f * (3 - 2 * f); return (hash(i + seed * 57.3) * (1 - u) + hash(i + 1 + seed * 57.3) * u) * 2 - 1; }
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smooth = (a, b, x) => { const u = clamp((x - a) / (b - a), 0, 1); return u * u * (3 - 2 * u); };
function cr(p0, p1, p2, p3, u) { const u2 = u * u, u3 = u2 * u; return 0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (-p0 + 3 * p1 - 3 * p2 + p3) * u3); }
function crd(p0, p1, p2, p3, u) { return 0.5 * ((-p0 + p2) + 2 * (2 * p0 - 5 * p1 + 4 * p2 - p3) * u + 3 * (-p0 + 3 * p1 - 3 * p2 + p3) * u * u); }
function b64i16(b64) { const bin = atob(b64), u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return new Int16Array(u8.buffer); }
export const mmss = (s) => { s = Math.max(0, Math.floor(s)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };

function canvasTex(w, h, draw, repeat) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 2;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; }
  return t;
}

// ---------- lecture du match ----------
export class MatchData {
  constructor(m) {
    this.m = m; this.P = m.people.length; this.hz = m.hz; this.F = m.frames;
    this.tr = b64i16(m.tracks); this.bt = b64i16(m.balltr);
    // phase de la foulée, cumulée image par image (la longueur de foulée dépend de la vitesse)
    const P = this.P, F = this.F, ph = this.phase = new Float32Array(F * P);
    for (let i = 0; i < P; i++) {
      let acc = 0;
      for (let f = 1; f < F; f++) {
        const a = ((f - 1) * P + i) * 2, b = (f * P + i) * 2;
        if (this.tr[a] !== HID && this.tr[b] !== HID) {
          const d = Math.hypot(this.tr[b] - this.tr[a], this.tr[b + 1] - this.tr[a + 1]) / 100, v = d * this.hz;
          acc += d / (1.1 + 0.3 * v);
        }
        ph[f * P + i] = acc;
      }
    }
    this.acts = Array.from({ length: P }, () => []);
    for (const a of m.acts) if (a.w >= 0 && a.w < P) this.acts[a.w].push(a);
    this.flights = m.flights;
    this.events = m.events; this.replays = m.replays; this.cam4 = m.cam4;
    this.goals = m.events.filter((e) => e.k === 'goal');
    this._v = { x: 0, z: 0 };
  }
  // position (m) de la personne i à l'instant t ; false si elle n'est pas sur le terrain
  pos(i, t, out) {
    const P = this.P, tr = this.tr, ft = clamp(t * this.hz, 0, this.F - 1.001);
    const f = Math.floor(ft), u = ft - f;
    const s1 = (f * P + i) * 2, s2 = s1 + P * 2;
    if (tr[s1] === HID || tr[s2] === HID) return false;
    const s0 = f > 0 && tr[s1 - P * 2] !== HID ? s1 - P * 2 : s1, s3 = f + 2 < this.F && tr[s2 + P * 2] !== HID ? s2 + P * 2 : s2;
    out.x = cr(tr[s0], tr[s1], tr[s2], tr[s3], u) / 100; out.z = cr(tr[s0 + 1], tr[s1 + 1], tr[s2 + 1], tr[s3 + 1], u) / 100;
    return true;
  }
  vel(i, t, out) {
    const P = this.P, tr = this.tr, ft = clamp(t * this.hz, 0, this.F - 1.001);
    const f = Math.floor(ft), u = ft - f;
    const s1 = (f * P + i) * 2, s2 = s1 + P * 2;
    if (tr[s1] === HID || tr[s2] === HID) { out.x = out.z = 0; return out; }
    const s0 = f > 0 && tr[s1 - P * 2] !== HID ? s1 - P * 2 : s1, s3 = f + 2 < this.F && tr[s2 + P * 2] !== HID ? s2 + P * 2 : s2;
    out.x = crd(tr[s0], tr[s1], tr[s2], tr[s3], u) / 100 * this.hz; out.z = crd(tr[s0 + 1], tr[s1 + 1], tr[s2 + 1], tr[s3 + 1], u) / 100 * this.hz;
    return out;
  }
  stride(i, t) {
    const ft = clamp(t * this.hz, 0, this.F - 1.001), f = Math.floor(ft), u = ft - f;
    return this.phase[f * this.P + i] * (1 - u) + this.phase[(f + 1) * this.P + i] * u;
  }
  // ballon : vol calculé exactement, sinon piste échantillonnée. out.y < 0 : ballon invisible.
  ball(t, out) {
    const fl = this.flights;
    let lo = 0, hi = fl.length - 1, k = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (fl[mid].t0 <= t) { k = mid; lo = mid + 1; } else hi = mid - 1; }
    if (k >= 0 && t < fl[k].t1) {
      const s = fl[k], u = s.t1 > s.t0 ? clamp((t - s.t0) / (s.t1 - s.t0), 0, 1) : 1, e = u * (2 - s.e * u) / (2 - s.e);
      out.x = s.x0 + (s.x1 - s.x0) * e; out.z = s.z0 + (s.z1 - s.z0) * e; out.y = s.h0 + (s.h1 - s.h0) * u + 4 * s.pk * u * (1 - u);
      return out;
    }
    const b = this.bt, ft = clamp(t * this.hz, 0, this.F - 1.001), f = Math.floor(ft), u = ft - f;
    const a1 = f * 3, a2 = a1 + 3, a0 = f > 0 ? a1 - 3 : a1, a3 = f + 2 < this.F ? a2 + 3 : a2;
    if (b[a1 + 2] < 0 || b[a2 + 2] < 0) { out.x = b[a1] / 100; out.z = b[a1 + 1] / 100; out.y = -1; return out; }
    out.x = cr(b[a0], b[a1], b[a2], b[a3], u) / 100; out.z = cr(b[a0 + 1], b[a1 + 1], b[a2 + 1], b[a3 + 1], u) / 100;
    out.y = Math.max(0.11, (b[a1 + 2] * (1 - u) + b[a2 + 2] * u) / 100);
    return out;
  }
  // position lissée du ballon (moyenne pondérée sur la fenêtre passée) : c'est ce que suit un cadreur
  follow(t, win, out) {
    const n = 14, b = this.bt; let sx = 0, sz = 0, sw = 0;
    for (let k = 0; k < n; k++) {
      const tk = t - win * k / (n - 1), w = 1 - k / n, f = Math.round(clamp(tk * this.hz, 0, this.F - 1));
      sx += b[f * 3] * w; sz += b[f * 3 + 1] * w; sw += w;
    }
    out.x = sx / sw / 100; out.z = sz / sw / 100; return out;
  }
  act(i, t) {
    const L = this.acts[i]; let best = null;
    for (let k = 0; k < L.length; k++) { const a = L[k]; if (a.t > t) break; if (t < a.t + a.d) best = a; }
    return best;
  }
  scoreAt(t) { let a = 0, b = 0; for (const g of this.goals) if (g.t + 2 <= t) { if (g.team === 0) a++; else b++; } return [a, b]; }
  clock(t) {
    const m = this.m;
    if (t < m.pre) return { text: '00:00', ended: false, live: false };
    if (t >= m.end) return { text: mmss(m.end - m.pre), ended: true, live: false };
    return { text: mmss(t - m.pre), ended: false, live: true };
  }
  replayAt(t) { for (const r of this.replays) if (t >= r.start && t < r.start + r.dur) return r; return null; }
}

// ---------- habillage (score, chrono, bandeaux) : commun aux pages caméra et à l'interface ----------
const LOWER = { goal: [2.5, 10], yellow: [0.3, 6], sub: [-1, 6], end: [1, 10], penalty: [1, 5], lineup: [1.5, 10] };
export function hudModel(md, t) {
  const c = md.clock(t), sc = md.scoreAt(t), m = md.m;
  let lower = null;
  for (const e of md.events) {
    const w = LOWER[e.k]; if (!w || t < e.t + w[0] || t >= e.t + w[1]) continue;
    const p = m.people[e.who], u = (t - e.t - w[0]) / (w[1] - w[0]);
    const tm = e.team >= 0 && e.team < 2 ? m.teams[e.team] : null;
    const who = (q) => (q ? `N° ${q.num}  ${q.name.toUpperCase()}` : '');
    if (e.k === 'goal') lower = { k: 'goal', title: 'BUT !', sub: `${who(p)} — ${tm.short}  ${Math.floor((e.t - m.pre) / 60) + 1}'`, color: tm.shirt, u };
    else if (e.k === 'yellow') lower = { k: 'yellow', title: 'CARTON JAUNE', sub: `${who(p)} — ${tm.short}`, color: '#f5d000', u };
    else if (e.k === 'sub') lower = { k: 'sub', title: `REMPLACEMENT ${tm.short}`, sub: `▲ ${who(p)}    ▼ ${who(m.people[e.who2])}`, color: tm.shirt, u };
    else if (e.k === 'penalty') lower = { k: 'penalty', title: 'PENALTY !', sub: tm.name.toUpperCase(), color: tm.shirt, u };
    else if (e.k === 'lineup') lower = { k: 'lineup', title: `${m.teams[0].name.toUpperCase()}  —  ${m.teams[1].name.toUpperCase()}`, sub: 'Entrée des équipes', color: m.teams[0].shirt, u };
    else if (e.k === 'end') lower = { k: 'end', title: 'FIN DU MATCH', sub: `${m.teams[0].name.toUpperCase()}  ${sc[0]} - ${sc[1]}  ${m.teams[1].name.toUpperCase()}`, color: '#ffffff', u };
  }
  return { clock: c.text, ended: c.ended, live: c.live, score: sc, teams: m.teams, lower };
}

// ---------- géométries des personnages ----------
function colored(geo, rgb) {
  const g = geo.index ? geo.toNonIndexed() : geo; g.deleteAttribute('uv');
  const n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = rgb[0]; a[i * 3 + 1] = rgb[1]; a[i * 3 + 2] = rgb[2]; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
const W = [1, 1, 1], BLACK = [0.04, 0.04, 0.05];
function partGeos(lod) {
  const seg = lod ? 6 : 10;
  const limb = (r0, r1, len, y0 = 0) => { const g = new THREE.CylinderGeometry(r0, r1, len, seg, 1); g.translate(0, y0 - len / 2, 0); return g; };
  // tronc : du bassin (0) aux épaules (0,55)
  const torso = new THREE.CylinderGeometry(0.2, 0.16, 0.56, seg + 2, 1); torso.scale(1, 1, 0.62); torso.translate(0, 0.28, 0);
  const shoulders = new THREE.SphereGeometry(0.2, seg + 2, 6, 0, Math.PI * 2, 0, Math.PI / 2); shoulders.scale(1.08, 0.35, 0.65); shoulders.translate(0, 0.55, 0);
  const shorts = new THREE.CylinderGeometry(0.19, 0.2, 0.26, seg + 2, 1); shorts.scale(1, 1, 0.7); shorts.translate(0, -0.08, 0);
  const thigh = limb(0.075, 0.06, 0.46);
  const shin = mergeGeometries([colored(limb(0.058, 0.045, 0.42), W), colored(new THREE.BoxGeometry(0.09, 0.07, 0.24).translate(0, -0.46, 0.05), BLACK)]);
  const sleeve = limb(0.058, 0.052, 0.2);
  const fore = limb(0.05, 0.04, 0.44, -0.16);
  const skull = new THREE.SphereGeometry(0.105, seg + 4, seg); skull.scale(0.92, 1.12, 1);
  const parts = [colored(skull, W)];
  for (const s of [-1, 1]) parts.push(colored(new THREE.SphereGeometry(0.016, 6, 4).translate(s * 0.036, 0.02, 0.092), BLACK));
  parts.push(colored(new THREE.SphereGeometry(0.014, 6, 4).scale(1, 1.2, 1.2).translate(0, -0.005, 0.105), [0.85, 0.85, 0.85]));
  parts.push(colored(new THREE.BoxGeometry(0.04, 0.008, 0.01).translate(0, -0.05, 0.096), [0.35, 0.18, 0.16]));
  const head = mergeGeometries(parts);
  const hair = new THREE.SphereGeometry(0.112, seg + 4, 6, 0, Math.PI * 2, 0, Math.PI * 0.48); hair.scale(0.94, 1.1, 1.03); hair.rotateX(-0.35); hair.translate(0, 0.012, -0.012);
  const neck = new THREE.CylinderGeometry(0.05, 0.055, 0.12, 8); neck.translate(0, -0.11, 0);
  return { torso: mergeGeometries([colored(torso, W), colored(shoulders, W)]), shorts: colored(shorts, W), thigh: colored(thigh, W), shin,
    sleeve: colored(sleeve, W), fore: colored(fore, W), head: mergeGeometries([head, colored(neck, W)]), hair: colored(hair, W) };
}

// ---------- squelette d'animation (un seul, réutilisé pour chaque personne) ----------
class Rig {
  constructor() {
    const o = () => new THREE.Object3D();
    this.root = o(); this.pelvis = o(); this.torso = o(); this.head = o(); this.hair = o();
    this.hip = [o(), o()]; this.knee = [o(), o()]; this.arm = [o(), o()];
    this.root.rotation.order = 'YXZ';
    this.root.add(this.pelvis); this.pelvis.position.y = 0.95;
    for (let s = 0; s < 2; s++) {
      const x = s ? 0.1 : -0.1;
      this.pelvis.add(this.hip[s]); this.hip[s].position.set(x, 0, 0);
      this.hip[s].add(this.knee[s]); this.knee[s].position.y = -0.46;
      this.torso.add(this.arm[s]); this.arm[s].position.set(s ? 0.215 : -0.215, 0.52, 0);
    }
    this.pelvis.add(this.torso);
    this.torso.add(this.head); this.head.position.set(0, 0.71, 0);
    this.head.add(this.hair);
  }
  rest() {
    for (const n of [this.root, this.pelvis, this.torso, this.head, ...this.hip, ...this.knee, ...this.arm]) n.rotation.set(0, 0, 0);
    this.root.rotation.order = 'YXZ'; this.root.position.set(0, 0, 0); this.pelvis.position.y = 0.95;
  }
}

// ---------- décor ----------
const PITCH_VS = `varying vec3 vW; void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
// Lignes du terrain calculées au pixel près (nettes à toutes les focales), bandes de tonte, grain de l'herbe.
const PITCH_FS = `
uniform sampler2D tGrain; uniform float detail; varying vec3 vW;
float seg(float d, float hw) { float f = fwidth(d) * 0.8 + 1e-4; return 1.0 - smoothstep(hw - f, hw + f, d); }
void main() {
  vec2 p = vW.xz; float ax = abs(p.x), az = abs(p.y);
  float inP = step(ax, 52.56) * step(az, 34.06);
  float d = 1e3;
  d = min(d, (ax <= 52.56 ? abs(az - 34.0) : 1e3));
  d = min(d, (az <= 34.06 ? abs(ax - 52.5) : 1e3));
  d = min(d, (az <= 34.06 ? abs(p.x) : 1e3));
  float r = length(p); d = min(d, abs(r - 9.15)); d = min(d, max(r - 0.06, 0.0));
  d = min(d, (az <= 20.16 ? abs(ax - 36.0) : 1e3)); d = min(d, (ax >= 36.0 && ax <= 52.5 ? abs(az - 20.16) : 1e3));
  d = min(d, (az <= 9.16 ? abs(ax - 47.0) : 1e3)); d = min(d, (ax >= 47.0 && ax <= 52.5 ? abs(az - 9.16) : 1e3));
  float rp = length(vec2(ax - 41.5, p.y)); d = min(d, max(rp - 0.06, 0.0)); d = min(d, (ax < 36.0 ? abs(rp - 9.15) : 1e3));
  d = min(d, (ax <= 52.5 && az <= 34.0 ? abs(length(vec2(ax - 52.5, az - 34.0)) - 1.0) : 1e3));
  // zones techniques (pointillés devant les bancs)
  float tz = p.y - 34.0;
  if (p.y > 34.0 && p.y < 38.0) { float bx = abs(ax - 10.0); float dash = step(0.5, fract(p.x * 1.2)); d = min(d, (bx < 5.0 ? (abs(tz - 3.0) + (1.0 - dash)) : 1e3)); d = min(d, (tz < 3.0 ? abs(bx - 5.0) + (1.0 - step(0.5, fract(p.y * 1.2))) : 1e3)); }
  float line = seg(d, 0.06);
  float stripe = mod(floor((p.x + 52.5) / 5.25), 2.0);
  vec3 g1 = vec3(0.105, 0.29, 0.075), g2 = vec3(0.14, 0.36, 0.10);
  vec3 grass = mix(g1, g2, stripe * inP + (1.0 - inP) * 0.35);
  #ifdef GRAIN
  // grain de l'herbe : une seule lecture de texture (c'est ce qui coûte le plus en rendu logiciel)
  float gr = texture2D(tGrain, p * 0.42).r;
  grass *= (0.8 + 0.4 * gr) * (0.93 + 0.07 * sin(p.x * 0.21 + sin(p.y * 0.17) * 2.0));
  #endif
  // éclairage des projecteurs : un peu plus clair au centre
  grass *= 1.08 - 0.22 * smoothstep(20.0, 70.0, length(p * vec2(0.8, 1.2)));
  float outer = 1.0 - step(ax, 58.0) * step(p.y, 41.0) * step(-38.0, p.y);
  vec3 col = mix(grass, vec3(0.16, 0.17, 0.18), outer);
  col = mix(col, vec3(0.93), line * (1.0 - outer));
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}`;

function crowdTex(seed, home) {
  // tribune : rangées de spectateurs (environ 22 par rangée et 10 rangées par motif)
  return canvasTex(1024, 512, (c, w, h) => {
    c.fillStyle = '#121419'; c.fillRect(0, 0, w, h);
    const rows = 10, per = 22, rh = h / rows, cw = w / per;
    const pal = home === 0 ? ['#1f4fb5', '#1f4fb5', '#2a5fd0', '#f2f2f2', '#16306e'] : home === 1 ? ['#ee6a1c', '#ee6a1c', '#ff8a3a', '#262626', '#c44f10'] :
      ['#1f4fb5', '#ee6a1c', '#d8d8d8', '#2a2f3a', '#8a1c1c', '#3d6b3d', '#c7b27a', '#555c70'];
    for (let r = 0; r < rows; r++) {
      c.fillStyle = r % 2 ? '#1a1d24' : '#16181e'; c.fillRect(0, r * rh, w, rh);
      for (let k = 0; k < per; k++) {
        const i = r * per + k, hsh = hash(i * 3.7 + seed * 11);
        if (k === 0 || hsh < 0.07) continue; // allée, sièges vides
        const x = k * cw + cw * 0.5 + (hash(i + seed) - 0.5) * cw * 0.3, y = r * rh + rh * 0.62;
        c.fillStyle = pal[Math.floor(hash(i * 1.3 + seed * 5) * pal.length)];
        c.beginPath(); c.ellipse(x, y, cw * 0.32, rh * 0.32, 0, 0, Math.PI * 2); c.fill();
        c.fillStyle = ['#f0c8a0', '#d9a07a', '#a8714c', '#6e4329', '#e8b48e'][Math.floor(hash(i * 7.1 + seed) * 5)];
        c.beginPath(); c.arc(x, y - rh * 0.36, cw * 0.17, 0, Math.PI * 2); c.fill();
        if (hash(i * 9.1 + seed) < 0.12) { c.fillStyle = pal[0]; c.fillRect(x - cw * 0.35, y - rh * 0.75, cw * 0.7, rh * 0.12); } // écharpe levée
      }
    }
  }, true);
}

function boardTex() {
  const ads = [['PLEIN CADRE', '#ffd23f', '#14161c'], ['RÉGIESIM', '#ffffff', '#1f4fb5'], ['TRAVELLING TV', '#14161c', '#3fd9c4'], ['BTS AUDIOVISUEL', '#ffffff', '#8a1c1c'],
    ['CONTRE-CHAMP', '#ffffff', '#ee6a1c'], ['FOCALE 50', '#ffd23f', '#202430'], ['LE MAGAZINE DES DÉCOUVERTES', '#ffffff', '#27207a'], ['ZOOM SPORT', '#14161c', '#ffffff']];
  return canvasTex(2048, 64, (c, w, h) => {
    const bw = w / ads.length;
    ads.forEach(([t, fg, bg], i) => {
      c.fillStyle = bg; c.fillRect(i * bw, 0, bw, h); c.fillStyle = fg; c.font = '800 40px "Segoe UI", Arial, sans-serif';
      c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(t, i * bw + bw / 2, h / 2 + 2, bw - 20);
    });
  }, true);
}

function netTex() {
  return canvasTex(128, 128, (c, w, h) => {
    c.clearRect(0, 0, w, h); c.strokeStyle = 'rgba(245,245,245,0.9)'; c.lineWidth = 3;
    for (let i = 0; i <= 8; i++) { const p = i * w / 8; c.beginPath(); c.moveTo(p, 0); c.lineTo(p, h); c.stroke(); c.beginPath(); c.moveTo(0, p); c.lineTo(w, p); c.stroke(); }
  }, true);
}

function quad(geoParts, x0, y0, z0, x1, y1, z1, x2, y2, z2, x3, y3, z3, uv) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([x0, y0, z0, x1, y1, z1, x2, y2, z2, x3, y3, z3], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv || [0, 0, 1, 0, 1, 1, 0, 1], 2));
  g.setIndex([0, 1, 2, 0, 2, 3]); g.computeVertexNormals(); geoParts.push(g); return g;
}

function buildStadium(scene, st) {
  const tex = st.tex = {};
  // ciel de nuit
  const sky = new THREE.Mesh(new THREE.SphereGeometry(400, 24, 12), new THREE.ShaderMaterial({
    // dessiné en dernier, au fond (profondeur maximale) : seuls les pixels encore vides sont calculés
    side: THREE.BackSide, depthWrite: false, depthFunc: THREE.LessEqualDepth, vertexShader: 'varying float vy; void main(){ vy = normalize(position).y; gl_Position = (projectionMatrix * modelViewMatrix * vec4(position,1.0)).xyww; }',
    fragmentShader: 'varying float vy; void main(){ vec3 a = vec3(0.012,0.018,0.04), b = vec3(0.05,0.08,0.16); gl_FragColor = vec4(mix(b, a, smoothstep(0.0, 0.5, vy)), 1.0); }' }));
  sky.renderOrder = 5; scene.add(sky);

  // pelouse
  tex.grain = canvasTex(256, 256, (c, w, h) => {
    const d = c.createImageData(w, h);
    for (let i = 0; i < w * h; i++) { const v = 150 + (hash(i * 0.731) - 0.5) * 150 + (hash(Math.floor(i / 3) * 1.7) - 0.5) * 60; d.data[i * 4] = d.data[i * 4 + 1] = d.data[i * 4 + 2] = clamp(v, 0, 255); d.data[i * 4 + 3] = 255; }
    c.putImageData(d, 0, 0);
  }, true);
  tex.grain.colorSpace = THREE.NoColorSpace;
  tex.grain.anisotropy = 1;
  st.pitchMat = new THREE.ShaderMaterial({ uniforms: { tGrain: { value: tex.grain }, detail: { value: 1 } }, defines: { GRAIN: 1 }, vertexShader: PITCH_VS, fragmentShader: PITCH_FS });
  const pitch = new THREE.Mesh(new THREE.PlaneGeometry(124, 84), st.pitchMat); pitch.rotation.x = -Math.PI / 2; pitch.position.z = 1.5; scene.add(pitch);

  // buts : poteaux et transversale, filets
  const white = [];
  const nets = [];
  for (const s of [-1, 1]) {
    const x = s * PITCH.hl;
    for (const z of [-3.66, 3.66]) white.push(new THREE.CylinderGeometry(0.06, 0.06, 2.44, 10).translate(x, 1.22, z));
    white.push(new THREE.CylinderGeometry(0.06, 0.06, 7.44, 10).rotateX(Math.PI / 2).translate(x, 2.44, 0));
    const bx = x + s * 2.0;
    quad(nets, bx, 0, -3.66, bx, 0, 3.66, bx, 1.6, 3.66, bx, 1.6, -3.66, [0, 0, 6, 0, 6, 1.4, 0, 1.4]);
    quad(nets, x, 2.44, -3.66, x, 2.44, 3.66, bx, 1.6, 3.66, bx, 1.6, -3.66, [0, 0, 6, 0, 6, 1.8, 0, 1.8]);
    for (const z of [-3.66, 3.66]) quad(nets, x, 0, z, bx, 0, z, bx, 1.6, z, x, 2.44, z, [0, 0, 1.8, 0, 1.8, 1.4, 0, 2.1]);
    // drapeaux de coin
    for (const z of [-PITCH.hw, PITCH.hw]) white.push(new THREE.CylinderGeometry(0.025, 0.025, 1.5, 6).translate(x, 0.75, z));
  }
  scene.add(new THREE.Mesh(mergeGeometries(white), new THREE.MeshBasicMaterial({ color: 0xf4f4f4 })));
  tex.net = netTex();
  st.nets = new THREE.Mesh(mergeGeometries(nets), new THREE.MeshBasicMaterial({ map: tex.net, transparent: true, alphaTest: 0.35, side: THREE.DoubleSide, depthWrite: true }));
  scene.add(st.nets);
  const flags = [];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) quad(flags, sx * PITCH.hl, 1.5, sz * PITCH.hw, sx * PITCH.hl - sx * 0.4, 1.5, sz * PITCH.hw, sx * PITCH.hl - sx * 0.4, 1.2, sz * PITCH.hw, sx * PITCH.hl, 1.2, sz * PITCH.hw);
  scene.add(new THREE.Mesh(mergeGeometries(flags), new THREE.MeshBasicMaterial({ color: 0xff3b2f, side: THREE.DoubleSide })));

  // panneaux publicitaires lumineux
  tex.board = boardTex();
  const boards = [];
  const bh = 0.95;
  const board = (x0, z0, x1, z1, rep) => quad(boards, x0, 0, z0, x1, 0, z1, x1, bh, z1, x0, bh, z0, [0, 0, rep, 0, rep, 1, 0, 1]);
  board(-58, -38, 58, -38, 4);
  board(-16, 41, -58, 41, 1.5); board(58, 41, 16, 41, 1.5); // vues depuis le terrain : texte dans le bon sens
  board(-58, 41, -58, -38, 2.7); board(58, -38, 58, 41, 2.7);
  st.boards = new THREE.Mesh(mergeGeometries(boards), new THREE.MeshBasicMaterial({ map: tex.board, side: THREE.DoubleSide, toneMapped: false, color: 0xd8d8d8 }));
  scene.add(st.boards);

  // tribunes : gradins (texture de foule), murs, toits
  tex.crowd = [crowdTex(1, -1), crowdTex(2, 0), crowdTex(3, 1)];
  const seats = [[], [], []], struct = [], roofs = [], lights = [], corners = [];
  const stand = (k, a0, a1, front, depth, h0, h1, axis) => {
    // axis 'z' : tribune le long d'un côté (x de a0 à a1, de la profondeur front à depth) ; 'x' : derrière un but
    const P = (a, d, y) => (axis === 'z' ? [a, y, d] : [d, y, a]);
    const len = Math.abs(a1 - a0), slope = Math.hypot(depth - front, h1 - h0);
    quad(seats[k], ...P(a0, front, h0), ...P(a1, front, h0), ...P(a1, depth, h1), ...P(a0, depth, h1), [0, 0, len / 11, 0, len / 11, slope / 7.5, 0, slope / 7.5]);
    quad(struct, ...P(a0, front, 0), ...P(a1, front, 0), ...P(a1, front, h0), ...P(a0, front, h0));
    const rf = front + (depth - front) * 0.35, rh = h1 + 6;
    quad(roofs, ...P(a0, rf, rh), ...P(a1, rf, rh), ...P(a1, depth + Math.sign(depth - front) * 2, rh + 3), ...P(a0, depth + Math.sign(depth - front) * 2, rh + 3));
    quad(lights, ...P(a0, rf, rh - 0.5), ...P(a1, rf, rh - 0.5), ...P(a1, rf, rh), ...P(a0, rf, rh));
  };
  stand(0, -64, 64, -43, -82, 2.4, 30, 'z');  // tribune d'en face
  stand(0, -64, 64, 45, 84, 2.4, 30, 'z');    // tribune principale (derrière les caméras)
  stand(1, -40, 40, -63, -98, 2.4, 26, 'x'); // virage gauche : supporters de l'OPC
  stand(2, -40, 40, 63, 98, 2.4, 26, 'x');   // virage droit : supporters de l'ACC
  // coins (pans coupés)
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    quad(corners, sx * 63, 2.4, sz * 40, sx * 64, 2.4, sz * 43, sx * 64, 30, sz * 82, sx * 98, 26, sz * 40);
    quad(struct, sx * 63, 0, sz * 40, sx * 64, 0, sz * 43, sx * 64, 2.4, sz * 43, sx * 63, 2.4, sz * 40);
  }
  st.crowdMats = tex.crowd.map((t) => new THREE.MeshBasicMaterial({ map: t, side: THREE.DoubleSide, color: 0xbdbdbd }));
  st.crowd = seats.map((parts, k) => { const m = new THREE.Mesh(mergeGeometries(parts), st.crowdMats[k]); scene.add(m); return m; });
  st.flatCrowd = new THREE.MeshBasicMaterial({ color: 0x23262e, side: THREE.DoubleSide });
  scene.add(new THREE.Mesh(mergeGeometries(struct), new THREE.MeshBasicMaterial({ color: 0x2a2e38, side: THREE.DoubleSide })));
  scene.add(new THREE.Mesh(mergeGeometries(corners), new THREE.MeshBasicMaterial({ color: 0x15171d, side: THREE.DoubleSide })));
  st.roof = new THREE.Mesh(mergeGeometries(roofs), new THREE.MeshBasicMaterial({ color: 0x0b0d12, side: THREE.DoubleSide })); scene.add(st.roof);
  scene.add(new THREE.Mesh(mergeGeometries(lights), new THREE.MeshBasicMaterial({ color: 0xfff6e0, side: THREE.DoubleSide, toneMapped: false })));

  // tunnel des joueurs, au milieu, côté tribune principale (gonflable aux couleurs de l'émission)
  const tun = [], tunDark = [];
  tun.push(new THREE.BoxGeometry(0.35, 2.6, 4.5).translate(-1.75, 1.3, 42.8), new THREE.BoxGeometry(0.35, 2.6, 4.5).translate(1.75, 1.3, 42.8));
  tun.push(new THREE.BoxGeometry(3.85, 0.4, 4.5).translate(0, 2.8, 42.8));
  tunDark.push(new THREE.BoxGeometry(3.2, 2.6, 0.1).translate(0, 1.3, 45));
  scene.add(new THREE.Mesh(mergeGeometries(tun), new THREE.MeshBasicMaterial({ color: 0x27207a })));
  scene.add(new THREE.Mesh(mergeGeometries(tunDark), new THREE.MeshBasicMaterial({ color: 0x050608 })));

  // bancs de touche (abris)
  const dug = [], dugGlass = [];
  for (const s of [-1, 1]) {
    const cx = s * 10;
    dug.push(new THREE.BoxGeometry(7.2, 0.45, 0.6).translate(cx, 0.22, 39.1));         // assise
    dug.push(new THREE.BoxGeometry(7.4, 1.6, 0.1).translate(cx, 0.8, 39.75));           // dossier
    for (const e of [-1, 1]) dug.push(new THREE.BoxGeometry(0.08, 2.2, 1.6).translate(cx + e * 3.7, 1.1, 39.0));
    dugGlass.push(new THREE.BoxGeometry(7.5, 0.06, 1.7).translate(cx, 2.2, 39.0));
  }
  scene.add(new THREE.Mesh(mergeGeometries(dug), new THREE.MeshBasicMaterial({ color: 0x30343e })));
  st.dugRoof = new THREE.Mesh(mergeGeometries(dugGlass), new THREE.MeshBasicMaterial({ color: 0x9fb4c8, transparent: true, opacity: 0.35, depthWrite: false }));
  scene.add(st.dugRoof);

  // pylônes d'éclairage et halos
  const pyl = [], pan = [];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const x = sx * 78, z = sz * 66;
    pyl.push(new THREE.CylinderGeometry(0.5, 0.9, 48, 8).translate(x, 24, z));
    pan.push(new THREE.BoxGeometry(9, 5, 0.4).lookAt(new THREE.Vector3(-x, -40, -z)).translate(x, 50, z));
  }
  scene.add(new THREE.Mesh(mergeGeometries(pyl), new THREE.MeshBasicMaterial({ color: 0x2a2d35 })));
  scene.add(new THREE.Mesh(mergeGeometries(pan), new THREE.MeshBasicMaterial({ color: 0xfffaf0, toneMapped: false })));
  tex.glow = canvasTex(128, 128, (c, w, h) => { const g = c.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w / 2); g.addColorStop(0, 'rgba(255,250,235,0.95)'); g.addColorStop(0.25, 'rgba(255,240,210,0.35)'); g.addColorStop(1, 'rgba(255,240,210,0)'); c.fillStyle = g; c.fillRect(0, 0, w, h); });
  st.glows = new THREE.Group();
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex.glow, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    sp.position.set(sx * 78, 50, sz * 66); sp.scale.set(34, 34, 1); st.glows.add(sp);
  }
  scene.add(st.glows);
}

// ---------- caméras ----------
const _a = { x: 0, z: 0 }, _b = { x: 0, z: 0 }, _c = { x: 0, z: 0 }, _ball = { x: 0, y: 0, z: 0 };
export const FOOT_CAMS = [
  { id: 1, name: 'CAM 1', role: 'Large' },
  { id: 2, name: 'CAM 2', role: 'Serré' },
  { id: 3, name: 'CAM 3', role: 'Ralentis' },
  { id: 4, name: 'CAM 4', role: 'Bord terrain / banc' },
];

export class Stadium {
  constructor() {
    this.scene = new THREE.Scene();
    this.md = null; this.detail = 0; this.cams = {}; this.camInfo = {};
    buildStadium(this.scene, this);
    for (const c of FOOT_CAMS) { this.cams[c.id] = new THREE.PerspectiveCamera(30, 16 / 9, 0.3, 900); this.cams[c.id].layers.enableAll(); }
    // lumière des projecteurs pour les personnages
    this.scene.add(new THREE.HemisphereLight(0xc8d4ff, 0x2a4a20, 1.1));
    const k1 = new THREE.DirectionalLight(0xfff4e2, 1.7); k1.position.set(-40, 60, 50);
    const k2 = new THREE.DirectionalLight(0xe6eeff, 1.2); k2.position.set(45, 50, -40);
    const k3 = new THREE.DirectionalLight(0xffffff, 0.6); k3.position.set(0, 30, 80);
    this.scene.add(k1, k2, k3);
    this.geos = [partGeos(false), partGeos(true)];
    this.mat = new MeshGouraudMaterial({ vertexColors: true });
    this.rig = new Rig();
    this.ballMesh = new THREE.Mesh(this.ballGeo(), new MeshGouraudMaterial({ vertexColors: true }));
    this.scene.add(this.ballMesh);
    this.shadowMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.32, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    this._p = { x: 0, z: 0 }; this._v = { x: 0, z: 0 }; this._tgt = new THREE.Vector3(); this._m = new THREE.Matrix4(); this._col = new THREE.Color();
    this.replay = { 3: null };
    this.lastT = -1; this.t = 0; this.wall = 0;
  }

  ballGeo() {
    const g = new THREE.IcosahedronGeometry(0.11, 2), n = g.attributes.position.count, a = new Float32Array(n * 3), p = g.attributes.position;
    for (let i = 0; i < n; i += 3) {
      const cx = (p.getX(i) + p.getX(i + 1) + p.getX(i + 2)) / 3, cy = (p.getY(i) + p.getY(i + 1) + p.getY(i + 2)) / 3, cz = (p.getZ(i) + p.getZ(i + 1) + p.getZ(i + 2)) / 3;
      const dark = Math.abs(cx) > 0.085 || Math.abs(cy) > 0.085 || Math.abs(cz) > 0.085 ? 0.08 : 0.95;
      for (let k = 0; k < 3; k++) a.set([dark, dark, dark], (i + k) * 3);
    }
    g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
  }

  attachRenderer(renderer) {
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.shadowMap.enabled = false;
    renderer.autoClear = false; renderer.sortObjects = true;
    this.renderer = renderer;
  }

  // libère la mémoire graphique (passage à un autre scénario) ; tout est recréé au besoin
  disposeGpu() {
    this.scene.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) for (const m of [].concat(o.material)) { for (const v of Object.values(m)) if (v && v.isTexture) v.dispose(); m.dispose(); }
    });
    for (const m of [this.mat, this.shadowMat]) m.dispose();
    for (const t of Object.values(this.tex)) for (const x of [].concat(t)) x.dispose();
  }

  // niveau de détail : 0 complet … 3 très allégé (piloté par l'agent « Ressources »)
  setDetail(n) {
    n = clamp(n | 0, 0, 3);
    if (n === this.detail && this._detailSet) return; this.detail = n; this._detailSet = true;
    // niveau 1 et plus : plus de grain sur la pelouse (le poste le plus coûteux après les lignes)
    const grain = n < 1;
    if (!!this.pitchMat.defines.GRAIN !== grain) { if (grain) this.pitchMat.defines.GRAIN = 1; else delete this.pitchMat.defines.GRAIN; this.pitchMat.needsUpdate = true; }
    this.glows.visible = n < 1;
    this.nets.visible = n < 3;
    this.dugRoof.visible = n < 2;
    this.roof.visible = n < 3;
    this.crowd.forEach((m, k) => { m.material = n >= 3 ? this.flatCrowd : this.crowdMats[k]; });
    if (this.parts) for (const k of ['hair', 'shadow']) if (this.parts[k]) this.parts[k].visible = n < 3;
    if (this.md) this.buildPeople(); // géométrie plus légère des personnages au niveau 2 et plus
  }

  setMatch(m) {
    this.md = m ? new MatchData(m) : null;
    if (this.md) this.buildPeople();
  }

  buildPeople() {
    if (this.parts) for (const im of Object.values(this.parts)) { this.scene.remove(im); im.dispose(); }
    const md = this.md, m = md.m, n = md.P + m.bench.length;
    const G = this.geos[this.detail >= 2 ? 1 : 0];
    const mk = (geo, count, mat = this.mat) => { const im = new THREE.InstancedMesh(geo, mat, count); im.instanceMatrix.setUsage(THREE.DynamicDrawUsage); im.frustumCulled = false; this.scene.add(im); return im; };
    this.parts = { torso: mk(G.torso, n), shorts: mk(G.shorts, n), thigh: mk(G.thigh, n * 2), shin: mk(G.shin, n * 2), sleeve: mk(G.sleeve, n * 2), fore: mk(G.fore, n * 2), head: mk(G.head, n), hair: mk(G.hair, n),
      shadow: mk(new THREE.CircleGeometry(0.42, 14).rotateX(-Math.PI / 2), n + 1, this.shadowMat) }; // + l'ombre du ballon
    this.parts.shadow.renderOrder = 1;
    // couleurs : une fois pour toutes
    const looks = [...m.people, ...m.bench.map((b) => m.looks[b.p])];
    const c = this._col, P = this.parts;
    looks.forEach((p, i) => {
      P.torso.setColorAt(i, c.set(p.shirt)); P.shorts.setColorAt(i, c.set(p.shorts)); P.head.setColorAt(i, c.set(p.skin)); P.hair.setColorAt(i, c.set(p.hair));
      for (let s = 0; s < 2; s++) { P.thigh.setColorAt(i * 2 + s, c.set(p.legs)); P.shin.setColorAt(i * 2 + s, c.set(p.socks)); P.sleeve.setColorAt(i * 2 + s, c.set(p.shirt)); P.fore.setColorAt(i * 2 + s, c.set(p.sleeve)); }
    });
    for (const im of Object.values(P)) if (im.instanceColor) im.instanceColor.needsUpdate = true;
    this.looks = looks;
    if (this.detail >= 3) { P.hair.visible = false; P.shadow.visible = false; }
  }

  // ---------- animation ----------
  // pose de la personne i (piste) à l'instant t ; renvoie false si elle n'est pas visible
  posePerson(i, t, look) {
    const md = this.md, R = this.rig, p = this._p, v = this._v;
    if (!md.pos(i, t, p)) return false;
    md.vel(i, t, v);
    const sp = Math.hypot(v.x, v.z);
    // orientation : sens de la course, sinon vers le ballon (les entraîneurs regardent le terrain)
    let fx = _ball.x - p.x, fz = _ball.z - p.z;
    const fl = Math.hypot(fx, fz) || 1; fx /= fl; fz /= fl;
    if (look.role === 'coach') { fx = fx * 0.6; fz = fz * 0.6 - 0.4; }
    // alignement avant le match : tout le monde regarde les caméras de la tribune principale
    if (i <= 24 && t >= md.m.lineup - 3 && t < md.m.disperse + 0.5) { const a = smooth(md.m.lineup - 3, md.m.lineup, t) * (1 - smooth(md.m.disperse, md.m.disperse + 0.5, t)); fx *= 1 - a; fz = fz * (1 - a) + a; }
    const w = smooth(0.7, 2.4, sp);
    if (sp > 0.01) { fx = fx * (1 - w) + v.x / sp * w; fz = fz * (1 - w) + v.z / sp * w; }
    const yaw = Math.atan2(fx, fz);
    R.rest();
    const A = clamp(sp * 0.105, 0, 0.72), ph = md.stride(i, t) * Math.PI * 2, s = Math.sin(ph);
    R.root.position.set(p.x, Math.abs(Math.cos(ph)) * 0.05 * A, p.z);
    R.root.rotation.y = yaw;
    R.torso.rotation.x = 0.06 + A * 0.22;
    R.hip[0].rotation.x = -s * A; R.hip[1].rotation.x = s * A;
    R.knee[0].rotation.x = (0.15 + Math.max(0, Math.sin(ph - 1.2))) * A * 1.5; R.knee[1].rotation.x = (0.15 + Math.max(0, -Math.sin(ph - 1.2))) * A * 1.5;
    R.arm[0].rotation.set(s * A * 0.9, 0, -0.12); R.arm[1].rotation.set(-s * A * 0.9, 0, 0.12);
    const idle = 1 - smooth(0.2, 1.0, sp);
    if (idle > 0) { // à l'arrêt : léger balancement, la tête bouge (horloge du PC : vivant même à l'arrêt sur image)
      const wl = this.wall;
      R.torso.rotation.z += noise(wl * 0.4, i * 3.1) * 0.03 * idle; R.head.rotation.y += noise(wl * 0.3, i + 50) * 0.35 * idle;
    }
    if (look.role === 'coach') { R.arm[0].rotation.set(-0.35, 0, -0.35); R.arm[1].rotation.set(-0.35, 0, 0.35); }
    if (look.role === 'gk' && sp < 1.5) { R.arm[0].rotation.z = -0.45; R.arm[1].rotation.z = 0.45; R.knee[0].rotation.x += 0.25; R.knee[1].rotation.x += 0.25; R.hip[0].rotation.x -= 0.15; R.hip[1].rotation.x -= 0.15; R.root.position.y -= 0.04; }
    const a = md.act(i, t);
    if (a) this.applyAct(a, t, R, p, look);
    return true;
  }

  applyAct(a, t, R, p, look) {
    const u = clamp((t - a.t) / a.d, 0, 1), bell = Math.sin(Math.PI * u);
    switch (a.k) {
      case 'kick': R.hip[1].rotation.x = -1.5 * Math.sin(Math.PI * u) + 0.4 * (1 - u); R.knee[1].rotation.x = 1.2 * Math.max(0, 0.5 - u); R.arm[0].rotation.set(-0.5 * bell, 0, -0.6 * bell); R.torso.rotation.x -= 0.15 * bell; break;
      case 'head': case 'jump': R.root.position.y += 0.55 * bell; R.knee[0].rotation.x += 0.7 * bell; R.knee[1].rotation.x += 0.7 * bell; R.arm[0].rotation.set(-1.2 * bell, 0, -0.5); R.arm[1].rotation.set(-1.2 * bell, 0, 0.5); if (a.k === 'head') R.head.rotation.x = 0.5 * Math.sin(Math.PI * clamp(u * 2 - 0.5, 0, 1)); break;
      case 'dive': {
        // plongeon latéral du gardien (dir : côté, en z du terrain)
        const e = smooth(0, 0.35, u) * (1 - smooth(0.75, 1, u));
        const side = a.dir * Math.sign(Math.cos(R.root.rotation.y) || 1);
        R.root.rotation.z = -side * 1.35 * e; R.root.position.z += a.dir * 1.6 * smooth(0, 0.45, u) * (1 - smooth(0.85, 1, u));
        R.root.position.y += 0.35 * Math.sin(Math.PI * clamp(u * 1.6, 0, 1));
        R.arm[0].rotation.set(0, 0, -2.6 * e); R.arm[1].rotation.set(0, 0, 2.6 * e); break;
      }
      case 'catch': R.arm[0].rotation.set(-1.5 * bell, 0, -0.2); R.arm[1].rotation.set(-1.5 * bell, 0, 0.2); break;
      case 'fall': {
        const e = smooth(0, 0.18, u) * (1 - smooth(0.78, 1, u));
        R.root.rotation.x = -1.45 * e; R.root.position.y += 0.18 * e; R.knee[0].rotation.x += 0.6 * e; R.arm[0].rotation.set(-0.9 * e, 0, -0.6 * e); break;
      }
      case 'tackle': R.root.rotation.x = -0.5 * bell; R.root.position.y -= 0.3 * bell; R.hip[0].rotation.x = -1.2 * bell; break;
      case 'celebrate': case 'joy': {
        const wave = Math.sin(t * 9) * 0.25;
        R.arm[0].rotation.set(-0.4, 0, -2.5 - wave); R.arm[1].rotation.set(-0.4, 0, 2.5 + wave);
        if (a.k === 'joy') R.root.position.y += Math.abs(Math.sin(t * 7)) * 0.18 * bell;
        break;
      }
      case 'despair': R.arm[0].rotation.set(-2.6 * bell, 0, -0.55 * bell); R.arm[1].rotation.set(-2.6 * bell, 0, 0.55 * bell); R.head.rotation.x = 0.35 * bell; break;
      case 'shout': R.arm[1].rotation.set(-1.5 * bell, 0, 0.2); break;
      case 'card': R.arm[1].rotation.set(-3.0 * bell, 0, 0); break;
      case 'flag': R.arm[1].rotation.set(-2.4 * bell, 0, 0.2); break;
      case 'throw': R.arm[0].rotation.set(-2.9 + 1.6 * u, 0, -0.1); R.arm[1].rotation.set(-2.9 + 1.6 * u, 0, 0.1); break;
      case 'whistle': if (look.role === 'ref') R.arm[1].rotation.set(-2.0 * bell, 0, 0.7 * bell); break;
    }
  }

  // assis sur le banc
  poseSeated(seat, t, k) {
    const R = this.rig; R.rest();
    R.root.position.set(seat.x, -0.48, seat.z); R.root.rotation.y = Math.PI + noise(t * 0.1, k) * 0.15;
    R.hip[0].rotation.x = R.hip[1].rotation.x = -1.45; R.knee[0].rotation.x = R.knee[1].rotation.x = 1.45;
    R.arm[0].rotation.set(-0.5, 0, -0.1); R.arm[1].rotation.set(-0.5, 0, 0.1);
    R.head.rotation.y = noise(t * 0.25, k + 9) * 0.4; R.torso.rotation.x = 0.12;
  }

  writeRig(idx, look) {
    const R = this.rig, P = this.parts;
    R.root.updateMatrixWorld(true);
    P.torso.setMatrixAt(idx, R.torso.matrixWorld);
    P.shorts.setMatrixAt(idx, R.pelvis.matrixWorld);
    R.hair.scale.setScalar(look.hairk === 2 ? 1.12 : look.hairk === 1 ? 0.98 : 1.03); R.hair.updateMatrixWorld();
    P.head.setMatrixAt(idx, R.head.matrixWorld); P.hair.setMatrixAt(idx, R.hair.matrixWorld);
    for (let s = 0; s < 2; s++) {
      P.thigh.setMatrixAt(idx * 2 + s, R.hip[s].matrixWorld); P.shin.setMatrixAt(idx * 2 + s, R.knee[s].matrixWorld);
      P.sleeve.setMatrixAt(idx * 2 + s, R.arm[s].matrixWorld); P.fore.setMatrixAt(idx * 2 + s, R.arm[s].matrixWorld);
    }
    const m = this._m.makeTranslation(R.root.position.x, 0.015, R.root.position.z);
    P.shadow.setMatrixAt(idx, m);
  }

  hide(idx) {
    const z = this._m.makeScale(0, 0, 0), P = this.parts;
    for (const k of ['torso', 'shorts', 'head', 'hair', 'shadow']) P[k].setMatrixAt(idx, z);
    for (const k of ['thigh', 'shin', 'sleeve', 'fore']) { P[k].setMatrixAt(idx * 2, z); P[k].setMatrixAt(idx * 2 + 1, z); }
  }

  // t : instant de l'émission (s). Calcule la scène à cet instant (pour un ralenti : l'instant rejoué).
  update(t) {
    if (!this.md || !this.parts) return;
    const md = this.md, m = md.m, P = this.parts;
    md.ball(t, _ball); // une seule fois par image : sert à l'orientation de tout le monde
    for (let i = 0; i < md.P; i++) {
      const look = m.people[i];
      if (this.posePerson(i, t, look)) this.writeRig(i, look); else this.hide(i);
    }
    m.bench.forEach((seat, k) => { const idx = md.P + k; this.poseSeated(seat, t, k); this.writeRig(idx, this.looks[idx]); });
    const bv = _ball.y >= 0;
    this.ballMesh.visible = bv;
    if (bv) { this.ballMesh.position.set(_ball.x, _ball.y, _ball.z); this.ballMesh.rotation.set(_ball.z / 0.11, 0, -_ball.x / 0.11); }
    const si = md.P + m.bench.length;
    P.shadow.setMatrixAt(si, bv ? this._m.makeScale(0.35, 1, 0.35).setPosition(_ball.x, 0.016, _ball.z) : this._m.makeScale(0, 0, 0));
    for (const im of Object.values(P)) im.instanceMatrix.needsUpdate = true;
    // foule : elle saute pendant quelques secondes après un but
    let jump = 0;
    for (const g of md.goals) if (t > g.t && t < g.t + 9) jump = 1;
    const off = jump && this.detail < 1 ? (Math.floor(t * 4) % 2) * 0.012 : 0;
    for (const x of this.tex.crowd) x.offset.y = off;
    this.lastT = t;
  }

  // ---------- caméras automatiques ----------
  // place la caméra id pour l'instant t (tv : instant affiché, différent de t pendant un ralenti)
  aimCamera(id, t, aspect) {
    const md = this.md, cam = this.cams[id], m = md.m;
    let px, py, pz, tx, ty, tz, fh;
    const scorerAt = (tt) => { for (const g of md.goals) if (tt > g.t + 0.4 && tt < g.t + 13) return g.who; return -1; };
    if (id === 1) {
      md.follow(t, 2.6, _a);
      // avant le coup d'envoi, on suit le groupe qui sort du tunnel (près de la tribune principale)
      const pre = t < m.pre;
      px = 0; py = 17; pz = 52; tx = clamp(_a.x * 0.9, -40, 40); ty = 0; tz = clamp(_a.z * (pre ? 0.85 : 0.45), -12, pre ? 30 : 10);
      const d = Math.hypot(tx - px, ty - py, tz - pz); fh = 22 * d / 55;
    } else if (id === 2) {
      md.follow(t, 0.9, _a);
      const sc = scorerAt(t);
      if (sc >= 0 && md.pos(sc, t, _b)) { const e = smooth(0, 1, t - md.goals.find((g) => g.who === sc).t - 0.4); _a.x += (_b.x - _a.x) * e; _a.z += (_b.z - _a.z) * e; }
      px = 3.5; py = 16; pz = 52; tx = clamp(_a.x, -54, 54); ty = 1; tz = clamp(_a.z, -36, 36);
      const d = Math.hypot(tx - px, ty - py, tz - pz); fh = 6.5 + d * 0.04;
    } else if (id === 3) {
      md.follow(t, 1.1, _a);
      px = clamp(_a.x * 0.35, -18, 18); py = 6.5; pz = 46; tx = clamp(_a.x, -54, 54); ty = 0.8; tz = clamp(_a.z, -36, 36);
      const d = Math.hypot(tx - px, ty - py, tz - pz); fh = clamp(d * 0.2, 6, 16);
    } else {
      // CAM 4 : cadreur à l'épaule le long de la ligne de touche, côté bancs
      const cues = md.cam4; let k = 0;
      for (let i = 0; i < cues.length; i++) if (cues[i].t <= t) k = i;
      const cur = cues[k], prev = cues[Math.max(0, k - 1)], e = k > 0 ? smooth(0, 0.9, t - cur.t) : 1;
      const at = (c, out) => { if (c.who >= 0 && md.pos(c.who, t, out)) return out; out.x = c.x || 0; out.z = c.z || 36; return out; };
      at(cur, _b); at(prev, _c);
      const hx = _c.x + (_b.x - _c.x) * e, hz = _c.z + (_b.z - _c.z) * e;
      const ch = (c) => (c.fh < 1.6 ? 1.42 : 1.05);
      fh = prev.fh + (cur.fh - prev.fh) * e;
      ty = ch(prev) + (ch(cur) - ch(prev)) * e;
      // il se déplace un peu le long de la ligne pour garder un angle de trois quarts
      // de trois quarts, côté terrain : pour un entraîneur ou un remplaçant (derrière la ligne), il se place vers le centre
      // sur le terrain : un peu plus haut (au-dessus des joueurs proches), et rien n'est dessiné à moins de 2 m
      const onPitch = hz <= 34.5;
      px = onPitch ? clamp(hx * 0.8, -36, 36) : hx - 3.2 * Math.sign(hx || 1); py = onPitch ? 2.5 : 1.65; pz = 34.4;
      cam.near = onPitch ? 2 : 0.3;
      px = clamp(px, -40, 40);
      tx = hx + noise(t * 0.7, 11) * fh * 0.02; tz = hz; ty += noise(t * 0.8, 12) * fh * 0.015;
    }
    cam.position.set(px, py, pz); this._tgt.set(tx, ty, tz); cam.lookAt(this._tgt);
    const d = cam.position.distanceTo(this._tgt);
    cam.fov = THREE.MathUtils.radToDeg(2 * Math.atan(fh / 2 / d)); cam.aspect = aspect; cam.updateProjectionMatrix();
    this.camInfo[id] = { focal: SENSOR_H * d / fh, fh, d };
    return cam;
  }

  // caméra des ralentis (CAM 3) : derrière le but ou au bord du terrain, suit l'action rejouée
  aimReplay(r, src, aspect) {
    const md = this.md, cam = this.cams[3];
    md.follow(src, 0.45, _a);
    let px, py, pz, fh;
    if (r.angle === 'goal') { px = r.side * (PITCH.hl + 7); py = 5.5; pz = clamp(_a.z * 0.3, -5, 5); fh = 11; }
    else { const ev = md.ball(r.src0, _ball); px = clamp(ev.x - r.side * 6, -50, 50); py = 3.2; pz = 40; fh = 6.5; }
    cam.position.set(px, py, pz); this._tgt.set(_a.x, 0.9, _a.z); cam.lookAt(this._tgt);
    const d = cam.position.distanceTo(this._tgt);
    if (r.angle === 'goal') fh = clamp(d * 0.26, 5, 14);
    cam.fov = THREE.MathUtils.radToDeg(2 * Math.atan(fh / 2 / d)); cam.aspect = aspect; cam.updateProjectionMatrix();
    return cam;
  }

  // Ce que montre la caméra id à l'instant t : instant de la scène et ralenti éventuel (CAM 3).
  view(id, t) {
    if (id === 3 && this.md) {
      const r = this.md.replayAt(t);
      if (r) {
        // pas de volet : la CAM 3 passe franc sur le ralenti (les élèves font leur transition au mélangeur) ;
        // image figée pendant hold0 au début et hold1 à la fin
        const k = t - r.start, h0 = r.hold0 || 0, h1 = r.hold1 || 0, roll = Math.max(0, r.dur - h0 - h1);
        return { r, src: r.src0 + clamp(k - h0, 0, roll) * r.rate, replay: true, k };
      }
    }
    return { r: null, src: t, replay: false, k: 0 };
  }

  // instant à montrer (t : temps de l'émission ; wall : horloge du PC, pour les petits mouvements)
  frame(t, wall) { this.t = t; this.wall = wall; }

  render(renderer, id) {
    if (!this.md || !this.parts) { renderer.setClearColor(0x05060a, 1); renderer.clear(); return; }
    const sz = renderer.getDrawingBufferSize(this._size || (this._size = new THREE.Vector2()));
    const v = this.view(id, this.t);
    if (Math.abs(v.src - this.lastT) > 1e-6 || this.wall !== this.lastWall) { this.update(v.src); this.lastWall = this.wall; }
    const cam = v.replay ? this.aimReplay(v.r, v.src, sz.x / sz.y) : this.aimCamera(id, v.src, sz.x / sz.y);
    renderer.setClearColor(0x05060a, 1); renderer.clear(true, true, false);
    renderer.render(this.scene, cam);
  }
}
