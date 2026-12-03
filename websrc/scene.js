// Moteur 3D du plateau : décor, personnages animés, caméras virtuelles.
//
// Pour tourner sur des PC modestes, le rendu est découpé en deux :
//  - le DÉCOR (plateau, table, fauteuils, autres caméras) ne bouge pas : il est calculé une seule fois par
//    caméra, avec toute la qualité voulue (ombres, reflets, anticrénelage), et gardé sous forme d'une image
//    accompagnée de sa profondeur. Il n'est recalculé que si l'on déplace une caméra.
//  - les PERSONNAGES sont les seuls objets calculés à chaque image : une trentaine de pièces à l'éclairage
//    simple, dessinées par-dessus l'image du décor en tenant compte de la profondeur (les mains passent bien
//    devant ou derrière la table).
// Toutes les animations dépendent du temps de l'émission (t) et de l'horloge du PC,
// de sorte que les 3 pages caméra affichent exactement la même scène au même instant.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MeshGouraudMaterial } from 'three/examples/jsm/materials/MeshGouraudMaterial.js';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { Avatar, AVATAR_CFG } from './avatar.js';

export const SENSOR_H = 5.39; // capteur 2/3" (mm) : hauteur utile en 16/9
export const SENSOR_W = 9.59;
export const FOCAL_MIN = 8, FOCAL_MAX = 160;

// Géométrie du plateau (mètres). x : gauche/droite vu des caméras, z : vers les caméras.
export const STAGE = {
  halfW: 6.5, front: 8.0, back: -4.2,
  riserR: 3.3,
  desk: { w: 3.1, d: 0.8, z: 0.5, h: 0.74 },
  people: {
    A: { x: -0.82, z: -0.05, yaw: THREE.MathUtils.degToRad(28) },
    B: { x: 0.82, z: -0.05, yaw: THREE.MathUtils.degToRad(-28) },
  },
  headH: 1.30,
};

export const DEFAULT_LAYOUT = {
  cameras: [
    { id: 1, name: 'CAM 1', role: 'Large', x: 0, z: 6.4, h: 1.45, tx: 0, tz: 0, th: 1.12, focal: 12 },
    { id: 2, name: 'CAM 2', role: 'Champ', x: 2.6, z: 5.0, h: 1.35, tx: -0.82, tz: -0.05, th: 1.2, focal: 52 },
    { id: 3, name: 'CAM 3', role: 'Contre-champ', x: -2.6, z: 5.0, h: 1.35, tx: 0.82, tz: -0.05, th: 1.2, focal: 52 },
  ],
};

// Décors (2.1). « pleincadre » : deux invités assis face à face. « horschamp » : un seul présentateur, au centre
// de la table, et une correspondante en duplex, debout sur un quai. Ce lieu est loin du plateau (DUPLEX_AT,
// hors de portée des caméras du plateau) et n'est vu que par la CAM 3 ; dans le plan des caméras, la position de
// la CAM 3 est comptée depuis la correspondante (même repère que le plateau), voir Studio.place.
export const DUPLEX_AT = { x: 0, z: 80 };
export const SETS = {
  pleincadre: { people: STAGE.people, deskW: STAGE.desk.w, duplexCam: 0, camOf: { A: 2, B: 3 } },
  horschamp: {
    people: { A: { x: 0, z: -0.05, yaw: 0 }, C: { x: DUPLEX_AT.x, z: DUPLEX_AT.z, yaw: 0, stand: true } },
    deskW: 2.1, duplexCam: 3, camOf: { A: 2, C: 3 },
  },
};
export const setOf = (name) => SETS[name] || SETS.pleincadre;
// plan des caméras d'origine (le même que celui du simulateur, main.go)
export const DEFAULT_LAYOUTS = {
  pleincadre: DEFAULT_LAYOUT,
  horschamp: { cameras: [
    { id: 1, name: 'CAM 1', role: 'Large', x: 0, z: 6.2, h: 1.55, tx: 0, tz: -0.4, th: 1.0, focal: 12 },
    { id: 2, name: 'CAM 2', role: 'Serré', x: 1.3, z: 4.2, h: 1.3, tx: 0, tz: -0.05, th: 1.2, focal: 38 },
    { id: 3, name: 'CAM 3', role: 'Duplex', x: 0.3, z: 3.0, h: 1.55, tx: 0.35, tz: 0, th: 1.42, focal: 15 },
  ] },
};

export function fovFromFocal(f) { return THREE.MathUtils.radToDeg(2 * Math.atan(SENSOR_H / 2 / f)); }
export function hfovFromFocal(f) { return 2 * Math.atan(SENSOR_W / 2 / f); }

// ---------- petits outils ----------
function hash(n) { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); }
function noise(t, seed) { // bruit lisse 1D dans [-1, 1]
  const i = Math.floor(t), f = t - i, u = f * f * (3 - 2 * f);
  return (hash(i + seed * 57.3) * (1 - u) + hash(i + 1 + seed * 57.3) * u) * 2 - 1;
}
const damp = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-rate * dt));
const UP = new THREE.Vector3(0, 1, 0);
const ORIGIN = { x: 0, z: 0 };
const _v = new THREE.Vector3(), _q = new THREE.Quaternion();

function std(color, o = {}) { return new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0.0, ...o }); }
function mesh(geo, mat, parent, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true;
  if (parent) parent.add(m); return m;
}
// place un segment (capsule d'axe Y, longueur 1) entre deux points
function stretch(obj, a, b) {
  _v.subVectors(b, a); const len = _v.length();
  obj.position.copy(a).addScaledVector(_v, 0.5);
  obj.quaternion.setFromUnitVectors(UP, _v.normalize());
  obj.scale.set(1, len, 1);
}

function canvasTex(w, h, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
}

// ---------- lot de pièces rigides ----------
// Fusionne plusieurs pièces en un seul maillage coloré par sommet : une seule commande de dessin.
const _m4 = new THREE.Matrix4(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _qq = new THREE.Quaternion();
class Batch {
  constructor() { this.geos = []; }
  // o : { rx, ry, rz, sx, sy, sz }
  add(geo, color, x = 0, y = 0, z = 0, o = {}) {
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    g.deleteAttribute('uv');
    _e.set(o.rx || 0, o.ry || 0, o.rz || 0); _qq.setFromEuler(_e);
    g.applyMatrix4(_m4.compose(_p.set(x, y, z), _qq, _s.set(o.sx || 1, o.sy || 1, o.sz || 1)));
    const c = new THREE.Color(color), n = g.attributes.position.count, a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    this.geos.push(g); return this;
  }
  build(material, parent) {
    const m = new THREE.Mesh(mergeGeometries(this.geos), material);
    for (const g of this.geos) g.dispose();
    if (parent) parent.add(m); return m;
  }
}
// Éclairage calculé aux sommets (Gouraud) puis interpolé : presque rien à calculer par pixel, même en gros plan.
const LAM = new MeshGouraudMaterial({ vertexColors: true });
const lam = (color) => new MeshGouraudMaterial({ color });
function dyn(geo, mat, parent, x = 0, y = 0, z = 0) { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); parent.add(m); return m; }

// Plastron en V de la chemise, plaqué sur la surface bombée du buste (2 mm au-dessus, pour ne pas la traverser).
function collarV() {
  const surf = (x, y) => { // profondeur de la surface du buste en (x, y), repère du buste
    const dy = Math.max(0, y - 0.435), r2 = 0.165 * 0.165 - dy * dy - (x / 1.18) * (x / 1.18);
    return 0.74 * Math.sqrt(Math.max(0, r2)) + 0.002;
  };
  const top = 0.585, tip = 0.455, half = 0.05, rows = 7, cols = 4, pos = [];
  const pt = (r, c) => { const y = top + (tip - top) * r / rows, w = half * (1 - r / rows), x = -w + 2 * w * c / cols; return [x, y, surf(x, y)]; };
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const a = pt(r, c), b = pt(r, c + 1), d = pt(r + 1, c), e = pt(r + 1, c + 1);
    pos.push(...a, ...d, ...b, ...b, ...d, ...e);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(pos.length / 3 * 2), 2));
  g.computeVertexNormals();
  return g;
}

// micro à main de la correspondante (manche noir, grille, bonnette aux couleurs de l'émission) ; x, y, z : place
// de la main qui le tient ; le haut du micro penche vers la bouche
export function micro(x, y, z) {
  const m = new THREE.Group(); m.position.set(x, y, z); m.rotation.x = -0.35;
  dyn(new THREE.CylinderGeometry(0.016, 0.012, 0.17, 12), lam(0x15161a), m, 0, 0.04, 0);
  dyn(new THREE.SphereGeometry(0.03, 14, 10), lam(0x3a3d44), m, 0, 0.15, 0);
  dyn(new THREE.BoxGeometry(0.048, 0.04, 0.048), lam(0xff7a2f), m, 0, 0.1, 0);
  return m;
}

// ---------- personnage ----------
// fixe : fauteuil et jambes (ajoutés au décor) · root : buste, bras et tête (animés)
// SEEDS : chaque personne a ses propres variations (regard, clignements, gestes)
export const SEEDS = { A: 1, B: 2, C: 3 };
// LIFT : un personnage debout (correspondante en duplex) est le même personnage assis, rehaussé
const LIFT = 0.35;
class Person {
  constructor(key, def, look) {
    this.key = key; this.def = def; this.seed = SEEDS[key] || 1;
    const lift = def.stand ? LIFT : 0;
    const g = this.root = new THREE.Group(), f = this.fixed = new THREE.Group();
    for (const o of [g, f]) { o.position.set(def.x, 0, def.z); o.rotation.y = def.yaw; }
    g.position.y = lift;
    const dark = std(0x16181d, { roughness: 0.5 }), chrome = std(0x8a8f99, { metalness: 0.8, roughness: 0.3 });

    // fauteuil et jambes : immobiles, ils font partie du décor précalculé
    const trouser = std(look.trouser, { roughness: 0.85 });
    const legs = this.legs = new THREE.Group(); f.add(legs); // masquées quand le personnage réaliste (qui a ses jambes) est affiché
    if (def.stand) {
      for (const s of [-1, 1]) {
        mesh(new THREE.CapsuleGeometry(0.075, 0.66, 4, 10), trouser, legs, s * 0.09, 0.52, 0);
        mesh(new THREE.BoxGeometry(0.09, 0.06, 0.24), dark, legs, s * 0.1, 0.03, 0.05);
      }
    } else {
      mesh(new THREE.CylinderGeometry(0.25, 0.25, 0.07, 24), dark, f, 0, 0.47, -0.02);
      mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.44, 12), chrome, f, 0, 0.23, -0.02);
      mesh(new THREE.CylinderGeometry(0.24, 0.26, 0.03, 24), chrome, f, 0, 0.02, -0.02);
      mesh(new RoundedBoxGeometry(0.44, 0.52, 0.07, 3, 0.03), dark, f, 0, 0.82, -0.26).rotation.x = -0.12;
      for (const s of [-1, 1]) {
        mesh(new THREE.CapsuleGeometry(0.075, 0.34, 4, 10), trouser, legs, s * 0.1, 0.55, 0.2).rotation.x = Math.PI / 2;
        mesh(new THREE.CapsuleGeometry(0.06, 0.36, 4, 10), trouser, legs, s * 0.1, 0.27, 0.42);
        mesh(new THREE.BoxGeometry(0.09, 0.06, 0.24), dark, legs, s * 0.1, 0.03, 0.48);
      }
    }
    // Silhouette invisible au repos : elle ne sert qu'à projeter l'ombre du personnage dans le décor précalculé.
    const ghost = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
    const sh = this.shadow = new THREE.Group(); f.add(sh);
    const caster = (geo, x, y, z, sx = 1, sy = 1, sz = 1) => { const m = new THREE.Mesh(geo, ghost); m.position.set(x, y, z); m.scale.set(sx, sy, sz); m.castShadow = true; sh.add(m); };
    caster(new THREE.CapsuleGeometry(0.165, 0.27, 4, 12), 0, 0.82 + lift, 0, 1.18, 1, 0.74);
    caster(new THREE.SphereGeometry(0.11, 14, 10), 0, 1.3 + lift, 0.01, 0.95, 1.12, 1);
    if (!def.stand) for (const s of [-1, 1]) caster(new THREE.BoxGeometry(0.09, 0.09, 0.42), s * 0.17, 0.86, 0.2);

    // buste : une seule pièce
    const torso = this.torso = new THREE.Group(); torso.position.set(0, 0.52, 0); g.add(torso);
    const tb = new Batch();
    tb.add(new THREE.CapsuleGeometry(0.165, 0.27, 6, 20), look.jacket, 0, 0.3, 0, { sx: 1.18, sz: 0.74 });
    tb.add(new THREE.CylinderGeometry(0.058, 0.082, 0.06, 20), look.shirt, 0, 0.6, 0.004);
    tb.add(collarV(), look.shirt);
    for (const s of [-1, 1]) tb.add(new THREE.SphereGeometry(0.064, 16, 12), look.jacket, s * 0.185, 0.5, 0, { sx: 1.15, sy: 0.9 });
    tb.add(new THREE.CylinderGeometry(0.043, 0.05, 0.1, 14), look.skin, 0, 0.635, 0.005);
    tb.add(new THREE.BoxGeometry(0.015, 0.022, 0.015), 0x16181d, 0.06, 0.4, 0.125); // micro-cravate
    this.chest = tb.build(LAM, torso);

    // bras (cinématique inverse à deux segments) : seules pièces vraiment articulées
    const jacket = lam(look.jacket), skin = lam(look.skin);
    const gUp = new THREE.CylinderGeometry(0.052, 0.046, 1, 12), gFo = new THREE.CylinderGeometry(0.046, 0.036, 1, 12);
    const gHand = new THREE.SphereGeometry(0.047, 14, 10), gElbow = new THREE.SphereGeometry(0.048, 12, 10);
    this.arms = [-1, 1].map((s) => {
      const up = dyn(gUp, jacket, torso), fo = dyn(gFo, jacket, torso), hand = dyn(gHand, skin, torso), elbow = dyn(gElbow, jacket, torso);
      hand.scale.set(0.9, 0.7, 1.15);
      return { s, up, fo, hand, elbow, shoulder: new THREE.Vector3(s * 0.205, 0.495, 0), cur: new THREE.Vector3(s * 0.15, 0.27, 0.36),
        pole: new THREE.Vector3(s * 0.7, -1, -0.25).normalize(), dir: new THREE.Vector3(), perp: new THREE.Vector3(), elb: new THREE.Vector3() };
    });

    // tête : une pièce fixe (crâne, cheveux, oreilles, nez, blanc des yeux, sourcils, lunettes…)
    const head = this.head = new THREE.Group(); head.position.set(0, 0.665, 0.01); torso.add(head);
    const hb = new Batch();
    hb.add(new THREE.SphereGeometry(0.105, 28, 22), look.skin, 0, 0.105, 0, { sx: 0.93, sy: 1.1 });
    for (const s of [-1, 1]) hb.add(new THREE.SphereGeometry(0.022, 10, 8), look.skin, s * 0.097, 0.1, -0.005, { sx: 0.5, sz: 0.8 });
    hb.add(new THREE.SphereGeometry(0.014, 10, 8), look.skin, 0, 0.09, 0.104, { sy: 1.2, sz: 1.1 });
    for (const s of [-1, 1]) {
      hb.add(new THREE.SphereGeometry(0.019, 14, 10), 0xf4f4f0, s * 0.037, 0.125, 0.087);
      hb.add(new THREE.BoxGeometry(0.034, 0.007, 0.008), look.hair, s * 0.037, 0.153, 0.094, { rz: -s * 0.1 });
    }
    if (look.style === 'bob') {
      hb.add(new THREE.SphereGeometry(0.113, 28, 20, 0, Math.PI * 2, 0, Math.PI * 0.5), look.hair, 0, 0.112, -0.008, { rx: -0.52, sx: 0.97, sy: 1.08, sz: 1.03 });
      for (const s of [-1, 1]) hb.add(new THREE.CapsuleGeometry(0.03, 0.12, 4, 10), look.hair, s * 0.093, 0.06, -0.03, { sx: 0.6, sz: 1.6 });
      hb.add(new THREE.SphereGeometry(0.1, 20, 14), look.hair, 0, 0.065, -0.05, { sx: 0.98, sy: 1.1, sz: 0.7 });
      hb.add(new THREE.SphereGeometry(0.1, 20, 10, 0, Math.PI * 2, 0, Math.PI * 0.22), look.hair, 0.012, 0.118, 0.016, { rx: 0.62, rz: -0.25, sy: 1.02, sz: 1.02 });
    } else {
      hb.add(new THREE.SphereGeometry(0.11, 28, 18, 0, Math.PI * 2, 0, Math.PI * 0.46), look.hair, 0, 0.116, -0.01, { rx: -0.5, sx: 0.955, sy: 1.06, sz: 1.03 });
      hb.add(new THREE.SphereGeometry(0.096, 20, 14), look.hair, 0, 0.1, -0.03, { sx: 0.95, sy: 0.95, sz: 0.75 });
      if (look.beard) hb.add(new THREE.SphereGeometry(0.1, 24, 14, 0, Math.PI * 2, Math.PI * 0.68, Math.PI * 0.32), look.hair, 0, 0.1, 0.006, { sx: 0.95, sy: 1.1, sz: 1.02 });
      if (look.glasses) {
        for (const s of [-1, 1]) {
          hb.add(new THREE.TorusGeometry(0.024, 0.0032, 8, 22), 0x1b1b1f, s * 0.037, 0.125, 0.104);
          hb.add(new THREE.CylinderGeometry(0.0025, 0.0025, 0.1, 6), 0x1b1b1f, s * 0.08, 0.127, 0.055, { rx: Math.PI / 2 });
        }
        hb.add(new THREE.CylinderGeometry(0.0028, 0.0028, 0.026, 6), 0x1b1b1f, 0, 0.128, 0.106, { rz: Math.PI / 2 });
      }
    }
    hb.build(LAM, head);
    // pièces mobiles du visage : les deux pupilles (1 pièce), les deux paupières (1 pièce), la bouche, les lèvres
    const pb = new Batch(), lb = new Batch();
    for (const s of [-1, 1]) {
      pb.add(new THREE.SphereGeometry(0.0105, 10, 8), 0x1a1210, s * 0.037, 0, 0);
      lb.add(new THREE.SphereGeometry(0.0205, 14, 10, 0, Math.PI * 2, 0, Math.PI / 2), look.skin, s * 0.037, 0, 0);
    }
    this.pupils = pb.build(LAM, head); this.lids = lb.build(LAM, head);
    this.lids.position.set(0, 0.125, 0.087); this.lids.rotation.x = -2.02;
    this.mouth = dyn(new THREE.SphereGeometry(0.024, 16, 10), lam(0x4a1418), head, 0, 0.052, 0.088); this.mouth.scale.set(1, 0.14, 0.5);
    this.lip = dyn(new THREE.TorusGeometry(0.022, 0.0045, 6, 20), lam(look.lips), head, 0, 0.052, 0.096); this.lip.scale.set(1, 0.3, 0.6);

    // micro à main (correspondante) : tenu dans la main droite, il suit le buste
    if (def.stand) torso.add(micro(-0.04, 0.43, 0.24));

    this.state = { yaw: 0, pitch: 0, mouth: 0, energy: 0, init: false };
    this.headWorld = new THREE.Vector3(def.x, STAGE.headH + lift, def.z);
  }

  // target : point regardé (repère monde) ; speak : 0..1 ; speaking : la personne a la parole
  animate(dt, wall, target, speak, speaking, gestures) {
    const st = this.state, sd = this.seed;
    _v.copy(target).sub(this.headWorld);
    const worldYaw = Math.atan2(_v.x, _v.z);
    let yaw = worldYaw - this.def.yaw; yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
    const pitch = -Math.atan2(_v.y, Math.hypot(_v.x, _v.z));
    const tyaw = THREE.MathUtils.clamp(yaw, -1.25, 1.25), tpitch = THREE.MathUtils.clamp(pitch, -0.5, 0.6);
    if (!st.init) { st.yaw = tyaw; st.pitch = tpitch; st.init = true; }
    st.yaw = damp(st.yaw, tyaw, 5.5, dt); st.pitch = damp(st.pitch, tpitch, 5.5, dt);
    st.mouth = damp(st.mouth, speak, speak > st.mouth ? 38 : 20, dt);
    st.energy = damp(st.energy, speaking ? 0.35 + speak * 0.65 : 0, speaking ? 3 : 2, dt);

    const breath = Math.sin(wall * 1.55 + sd * 2.1);
    this.chest.scale.set(1 + breath * 0.005, 1 + breath * 0.004, 1 + breath * 0.016);
    // buste : accompagne légèrement le regard, se penche un peu en parlant
    this.torso.rotation.y = st.yaw * 0.16 + noise(wall * 0.23, sd) * 0.03;
    this.torso.rotation.x = 0.03 + st.energy * 0.035 + noise(wall * 0.31, sd + 9) * 0.012;
    this.torso.rotation.z = noise(wall * 0.19, sd + 4) * 0.018;
    // tête
    const emph = st.energy * (Math.sin(wall * 7.3 + sd) * 0.02 + noise(wall * 2.3, sd + 2) * 0.05);
    const nodGate = Math.max(0, noise(wall * 0.33, sd + 20) - 0.45) * 1.8; // hochements d'écoute
    const nod = speaking ? 0 : nodGate * Math.sin(wall * 9.5) * 0.07;
    this.head.rotation.set(
      st.pitch * 0.72 + emph + nod + noise(wall * 0.41, sd + 5) * 0.02 - 0.02,
      st.yaw * 0.62 + noise(wall * 0.37, sd + 6) * 0.03 + st.energy * noise(wall * 1.3, sd + 7) * 0.06,
      noise(wall * 0.29, sd + 8) * 0.03 + st.energy * noise(wall * 1.1, sd + 3) * 0.04, 'YXZ');
    // yeux : complètent la rotation de la tête, clignements
    const ex = THREE.MathUtils.clamp(st.yaw * 0.22, -0.45, 0.45), ey = THREE.MathUtils.clamp(st.pitch * 0.25, -0.3, 0.3);
    const win = 3.4, k = Math.floor(wall / win + sd * 0.37), bt = (wall + sd * 0.37 * win) - k * win - (0.4 + hash(k + sd * 13) * (win - 0.8));
    const blink = bt > 0 && bt < 0.13 ? Math.sin((bt / 0.13) * Math.PI) : 0;
    this.pupils.position.set(Math.sin(ex) * 0.0115, 0.125 - Math.sin(ey) * 0.0115, 0.087 + 0.0115);
    this.lids.rotation.x = -2.02 + blink * 1.87;
    // bouche
    const m = st.mouth, mw = noise(wall * 6, sd + 11) * 0.1 * m;
    this.mouth.scale.set(1.0 - m * 0.06 + mw, 0.12 + m * 0.46, 0.5);
    this.lip.scale.set(1.03 - m * 0.05 + mw, 0.26 + m * 0.44, 0.6);
    this.mouth.position.y = this.lip.position.y = 0.052 - m * 0.006;
    // mains : posées sur la table, gestes quand la personne parle
    const deskY = STAGE.desk.h + 0.045 - 0.52;
    if (this.def.stand) { // debout : micro dans la main droite, main gauche le long du corps (gestes en parlant)
      for (const a of this.arms) {
        const g = st.energy * gestures, s = a.s;
        const tx = s < 0 ? -0.04 : 0.19 + g * noise(wall * 1.25, sd + 31) * 0.05;
        const ty = s < 0 ? 0.43 : 0.03 + g * Math.max(0, 0.35 + noise(wall * 0.95, sd + 41)) * 0.22;
        const tz = s < 0 ? 0.24 : 0.12 + g * Math.max(0, noise(wall * 1.05, sd + 51)) * 0.1;
        a.cur.x = damp(a.cur.x, tx, 7, dt); a.cur.y = damp(a.cur.y, ty, 7, dt); a.cur.z = damp(a.cur.z, tz, 7, dt);
        this.solveArm(a);
      }
      return;
    }
    for (const a of this.arms) {
      const s = a.s, g = st.energy * gestures;
      const tx = s * 0.13 + g * (noise(wall * 1.25, sd + 30 + s) * 0.09 + s * 0.05);
      const lift = g * Math.max(0, 0.35 + noise(wall * 0.95, sd + 40 + s)) * 0.17;
      const tz = 0.37 + g * noise(wall * 1.05, sd + 50 + s) * 0.06;
      a.cur.x = damp(a.cur.x, tx, 7, dt); a.cur.y = damp(a.cur.y, deskY + lift, 7, dt); a.cur.z = damp(a.cur.z, tz, 7, dt);
      this.solveArm(a);
    }
  }

  solveArm(a) { // aucune allocation mémoire ici : cette fonction tourne 200 fois par seconde
    const L1 = 0.27, L2 = 0.27, S = a.shoulder, H = a.cur, dir = a.dir, perp = a.perp, elb = a.elb;
    dir.subVectors(H, S); let dist = dir.length(); const maxd = L1 + L2 - 0.005;
    dir.normalize();
    if (dist > maxd) { H.copy(S).addScaledVector(dir, maxd); dist = maxd; }
    const a1 = Math.acos(THREE.MathUtils.clamp((L1 * L1 + dist * dist - L2 * L2) / (2 * L1 * dist), -1, 1));
    perp.copy(a.pole).addScaledVector(dir, -a.pole.dot(dir)).normalize(); // le coude part vers le bas et l'extérieur
    elb.copy(S).addScaledVector(dir, Math.cos(a1) * L1).addScaledVector(perp, Math.sin(a1) * L1);
    stretch(a.up, S, elb); stretch(a.fo, elb, H);
    a.elbow.position.copy(elb); a.hand.position.copy(H);
    a.hand.quaternion.copy(a.fo.quaternion);
  }
}

// ---------- décor ----------
// Tout ce qui suit n'est dessiné qu'au précalcul (une fois par caméra) : matières brillantes, reflets, halos,
// faisceaux et détails ne coûtent rien à chaque image.
// source lumineuse : couleur poussée au-delà de 1, pour qu'elle produise un halo
const lit = (hex, k = 2.4, o = {}) => new THREE.MeshBasicMaterial({ color: new THREE.Color(hex).multiplyScalar(k), ...o });

// Habillage du décor propre à chaque émission. Plein Cadre : bleus et violets, nébuleuse. Hors Champ : marine et
// orange, lattes de bois éclairées par en dessous, logo « HORS » qui déborde du cadre « CHAMP ».
const THEMES = {
  pleincadre: {
    name: 'PLEIN CADRE', ring: 0x4fd6ff, inner: 0x8a5cff, riser: ['#2c303c', '#20232d', '#14161c'],
    wall: ['#03040a', '#0a1026', '#16224e'], beams: ['170,95,255', '55,165,255'], slats: false,
    cols: [0x66d9ff, 0xb48cff], colGlow: ['70,190,255', '170,120,255'],
    front: ['#2a3a6a', '#1b2440', '#10162a'], side: 0x1b2440, logoGlow: 'rgba(100,210,255,1)', filet: 0x66d9ff, filetGlow: '70,200,255',
    book: 0x1f3b8a, bookX: 0.12, mugs: [-1, 1], cards: [-1, 1], beamWarm: 0xfff1d6, beamCool: 0x9fb8ff,
  },
  horschamp: {
    name: 'HORS CHAMP', ring: 0xff7a2f, inner: 0xffc27a, riser: ['#2b2723', '#201d1a', '#141210'],
    wall: ['#05070b', '#0d1824', '#1b2b3b'], beams: ['255,140,60', '255,205,150'], slats: true,
    cols: [0xff9a4f, 0xffd9a8], colGlow: ['255,150,70', '255,210,160'],
    front: ['#16395a', '#0f2740', '#081626'], side: 0x0f2740, logoGlow: 'rgba(255,140,60,1)', filet: 0xff8a3d, filetGlow: '255,140,60',
    book: 0xc8642a, bookX: -0.55, mugs: [1], cards: [-1], beamWarm: 0xffe2bf, beamCool: 0xbfd4ff,
  },
};

function drawScreenPC(c, w, h, showName) {
  const gr = c.createLinearGradient(0, 0, w, h); gr.addColorStop(0, '#050a26'); gr.addColorStop(0.5, '#1c1766'); gr.addColorStop(1, '#062650');
  c.fillStyle = gr; c.fillRect(0, 0, w, h);
  const cols = ['95,70,230', '45,125,255', '205,75,205', '45,190,225'];
  for (let i = 0; i < 16; i++) { // nuages colorés
    const x = hash(i + 3) * w, y = hash(i + 40) * h, r = (0.16 + hash(i + 80) * 0.3) * w;
    const rg = c.createRadialGradient(x, y, 0, x, y, r); rg.addColorStop(0, `rgba(${cols[i % 4]},0.3)`); rg.addColorStop(1, `rgba(${cols[i % 4]},0)`);
    c.fillStyle = rg; c.fillRect(0, 0, w, h);
  }
  for (let i = 0; i < 420; i++) { const x = hash(i) * w, y = hash(i + 500) * h, r = hash(i + 900) * 1.8 + 0.3; c.fillStyle = `rgba(255,255,255,${0.25 + hash(i + 77) * 0.6})`; c.beginPath(); c.arc(x, y, r, 0, 7); c.fill(); }
  for (let i = 0; i < 9; i++) { // quelques étoiles brillantes
    const x = hash(i + 7.7) * w, y = hash(i + 61.3) * h, rg = c.createRadialGradient(x, y, 0, x, y, 16); rg.addColorStop(0, 'rgba(255,255,255,0.95)'); rg.addColorStop(0.2, 'rgba(190,220,255,0.5)'); rg.addColorStop(1, 'rgba(190,220,255,0)');
    c.fillStyle = rg; c.fillRect(x - 16, y - 16, 32, 32);
  }
  // repères de cadre (quatre angles) autour du titre
  const x0 = w * 0.19, y0 = h * 0.25, x1 = w * 0.81, y1 = h * 0.75, k = 70;
  c.strokeStyle = 'rgba(130,215,255,0.95)'; c.lineWidth = 9; c.lineCap = 'square'; c.shadowColor = 'rgba(90,190,255,0.9)'; c.shadowBlur = 26;
  for (const [x, y, dx, dy] of [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]]) { c.beginPath(); c.moveTo(x + dx * k, y); c.lineTo(x, y); c.lineTo(x, y + dy * k); c.stroke(); }
  c.fillStyle = '#ffffff'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.shadowColor = 'rgba(120,200,255,0.85)'; c.shadowBlur = 38;
  c.font = '800 178px "Segoe UI", "Helvetica Neue", Arial, sans-serif'; c.fillText(showName, w / 2, h * 0.47);
  c.shadowBlur = 0; c.font = '500 54px "Segoe UI", "Helvetica Neue", Arial, sans-serif'; c.fillStyle = 'rgba(200,230,255,0.96)'; c.fillText('LE MAGAZINE DES DÉCOUVERTES', w / 2, h * 0.635);
}

// écran de Hors Champ : horizon marin au crépuscule, logo de l'émission (même dessin que le générique)
function drawScreenHC(c, w, h) {
  const sky = c.createLinearGradient(0, 0, 0, h); sky.addColorStop(0, '#0b1f33'); sky.addColorStop(0.55, '#1f3d5c'); sky.addColorStop(0.72, '#c86a3a'); sky.addColorStop(0.76, '#2a4a66'); sky.addColorStop(1, '#0b1f33');
  c.fillStyle = sky; c.fillRect(0, 0, w, h);
  const sun = c.createRadialGradient(w * 0.72, h * 0.72, 0, w * 0.72, h * 0.72, w * 0.32); sun.addColorStop(0, 'rgba(255,170,90,0.7)'); sun.addColorStop(1, 'rgba(255,170,90,0)');
  c.fillStyle = sun; c.fillRect(0, 0, w, h);
  c.strokeStyle = 'rgba(255,200,150,0.18)'; c.lineWidth = 3; // reflets sur l'eau
  for (let i = 0; i < 40; i++) { const y = h * (0.77 + hash(i + 2) * 0.2), x = hash(i + 9) * w, l = 40 + hash(i + 5) * 160; c.beginPath(); c.moveTo(x, y); c.lineTo(x + l, y); c.stroke(); }
  // logo : cadre blanc « CHAMP », boîte orange « HORS » qui déborde de son coin
  const cx = w / 2, cy = h * 0.44, fw = 1060, fh = 300;
  c.fillStyle = 'rgba(11,31,51,0.55)'; c.fillRect(cx - fw / 2, cy - fh / 2, fw, fh);
  c.strokeStyle = '#ffffff'; c.lineWidth = 12; c.strokeRect(cx - fw / 2, cy - fh / 2, fw, fh);
  c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillStyle = '#ffffff';
  c.font = '800 190px "Segoe UI", "Helvetica Neue", Arial, sans-serif'; c.fillText('CHAMP', cx + 60, cy + 10);
  const bx = cx - fw / 2 - 70, by = cy - fh / 2 - 80;
  c.fillStyle = '#ff7a2f'; c.shadowColor = 'rgba(0,0,0,0.45)'; c.shadowBlur = 30; c.fillRect(bx, by, 380, 150); c.shadowBlur = 0;
  c.fillStyle = '#0b1f33'; c.font = '800 112px "Segoe UI", "Helvetica Neue", Arial, sans-serif'; c.fillText('HORS', bx + 190, by + 80);
  c.fillStyle = '#f4ead8'; c.font = '600 50px "Segoe UI", "Helvetica Neue", Arial, sans-serif'; c.fillText('JUSTE À CÔTÉ DU CADRE', cx, cy + fh / 2 + 90);
}

function buildSet(scene, showName, setName = 'pleincadre') {
  const T = THEMES[setName] || THEMES.pleincadre, deskW = setOf(setName).deskW;
  const g = new THREE.Group(); scene.add(g);
  // noDepth : couches lumineuses ou d'ombre qui ne doivent rien masquer (absentes de la profondeur du décor) ;
  // soft : celles qui ne sont dessinées qu'avec la version soignée (lueurs, faisceaux : grandes surfaces à mélanger),
  // pour que la version rapide, refaite pendant qu'on déplace une caméra, reste légère
  const noDepth = [], soft = [];
  // couche posée à plat (ombre de contact, lueur) : mélangée au sol, sans profondeur
  const decal = (tex, w, d, x, y, z, o = {}) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false, ...o }));
    m.rotation.x = -Math.PI / 2; m.position.set(x, y, z); g.add(m); noDepth.push(m); if (o.blending === THREE.AdditiveBlending) soft.push(m); return m;
  };
  const blob = (rgb, a0) => canvasTex(256, 256, (c, w, h) => { // tache ronde qui s'efface vers le bord
    const rg = c.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2); rg.addColorStop(0, `rgba(${rgb},${a0})`); rg.addColorStop(0.55, `rgba(${rgb},${a0 * 0.45})`); rg.addColorStop(1, `rgba(${rgb},0)`);
    c.fillStyle = rg; c.fillRect(0, 0, w, h);
  });

  // sol ciré
  const floor = mesh(new THREE.PlaneGeometry(40, 40), std(0x0b0d13, { roughness: 0.3, metalness: 0.35 }), g); floor.rotation.x = -Math.PI / 2; floor.castShadow = false;
  // praticable rond : dessus satiné à anneaux concentriques
  const R = STAGE.riserR;
  mesh(new THREE.CylinderGeometry(R, R, 0.14, 96), std(0x15171d, { roughness: 0.4, metalness: 0.3 }), g, 0, 0.07, 0).castShadow = false;
  const riserTex = canvasTex(1024, 1024, (c, w, h) => {
    const rg = c.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2); rg.addColorStop(0, T.riser[0]); rg.addColorStop(0.7, T.riser[1]); rg.addColorStop(1, T.riser[2]);
    c.fillStyle = rg; c.fillRect(0, 0, w, h);
    for (let i = 1; i <= 11; i++) { c.strokeStyle = `rgba(255,255,255,${i % 3 === 0 ? 0.09 : 0.035})`; c.lineWidth = i % 3 === 0 ? 3 : 1.5; c.beginPath(); c.arc(w / 2, h / 2, i * w / 24, 0, 7); c.stroke(); }
    c.strokeStyle = 'rgba(0,0,0,0.35)'; c.lineWidth = 26; c.beginPath(); c.arc(w / 2, h / 2, w * 0.455, 0, 7); c.stroke(); // bande sombre avant le bord lumineux
    for (let i = 0; i < 5000; i++) { c.fillStyle = `rgba(255,255,255,${hash(i) * 0.035})`; c.fillRect(hash(i + 0.3) * w, hash(i + 0.7) * h, 2, 2); } // grain très léger
  });
  const top = mesh(new THREE.CircleGeometry(R, 96), new THREE.MeshStandardMaterial({ map: riserTex, roughness: 0.34, metalness: 0.3 }), g, 0, 0.1405, 0); top.rotation.x = -Math.PI / 2; top.castShadow = false;
  const ring = mesh(new THREE.TorusGeometry(R + 0.01, 0.025, 8, 128), lit(T.ring, 2.2), g, 0, 0.1, 0); ring.rotation.x = Math.PI / 2; ring.castShadow = false;
  const inner = mesh(new THREE.RingGeometry(R - 0.5, R - 0.44, 128), lit(T.inner, 1.7), g, 0, 0.142, 0); inner.rotation.x = -Math.PI / 2; inner.castShadow = false;
  // reflets (version soignée du décor seulement) : le sol, et le dessus du praticable
  const reflectors = [mirror(new THREE.PlaneGeometry(40, 40), 0.002, 0.42, g), mirror(new THREE.CircleGeometry(R - 0.01, 96), 0.1415, 0.34, g)];

  // mur de fond courbe avec dégradé lumineux
  const wallTex = canvasTex(2048, 512, (c, w, h) => {
    const gr = c.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, T.wall[0]); gr.addColorStop(0.5, T.wall[1]); gr.addColorStop(1, T.wall[2]);
    c.fillStyle = gr; c.fillRect(0, 0, w, h);
    if (T.slats) { // lattes de bois verticales, sombres, aux teintes légèrement différentes
      for (let x = 0, i = 0; x < w; x += 26, i++) { c.fillStyle = `rgba(${120 + hash(i) * 40},${70 + hash(i + 3) * 25},${35 + hash(i + 7) * 15},${0.16 + hash(i + 11) * 0.1})`; c.fillRect(x, 0, 20, h); }
    }
    for (let i = 0; i < 13; i++) { // faisceaux de couleur montant du sol
      const x = (i + 0.5) / 13 * w, col = i % 2 ? T.beams[0] : T.beams[1];
      c.save(); c.translate(x, h); c.scale(0.3, 1);
      const rg = c.createRadialGradient(0, 0, 4, 0, 0, h * 0.92); rg.addColorStop(0, `rgba(${col},0.95)`); rg.addColorStop(0.45, `rgba(${col},0.4)`); rg.addColorStop(1, `rgba(${col},0)`);
      c.fillStyle = rg; c.fillRect(-w, -h, 2 * w, h); c.restore();
    }
    c.fillStyle = 'rgba(0,0,0,0.35)'; for (let x = 0; x < w; x += 79) c.fillRect(x, 0, 5, h);       // joints des panneaux
    c.fillStyle = 'rgba(255,255,255,0.035)'; for (let x = 6; x < w; x += 79) c.fillRect(x, 0, 2, h); // arête éclairée de chaque panneau
    c.fillStyle = 'rgba(0,0,0,0.12)'; for (let y = 0; y < h; y += 128) c.fillRect(0, y, w, 2);
  });
  const wall = new THREE.Mesh(new THREE.CylinderGeometry(7.2, 7.2, 5, 96, 1, true, Math.PI * 0.5 + 0.35, Math.PI - 0.7),
    new THREE.MeshStandardMaterial({ color: 0x0a0c14, emissive: 0xffffff, emissiveMap: wallTex, emissiveIntensity: 0.95, roughness: 0.9, side: THREE.BackSide }));
  wall.position.set(0, 2.5, 2.2); wall.receiveShadow = true; g.add(wall);

  // colonnes lumineuses (arêtes adoucies)
  [-4.6, -3.3, 3.3, 4.6].forEach((x, i) => {
    const z = -3.1 + Math.abs(x) * 0.28;
    mesh(new RoundedBoxGeometry(0.34, 3.6, 0.2, 3, 0.03), std(0x191c26, { roughness: 0.35, metalness: 0.55 }), g, x, 1.8, z);
    mesh(new THREE.BoxGeometry(0.07, 3.3, 0.02), lit(i % 2 ? T.cols[0] : T.cols[1], 2.1), g, x, 1.85, z + 0.103).castShadow = false;
    decal(blob(i % 2 ? T.colGlow[0] : T.colGlow[1], 0.5), 1.5, 1.5, x, 0.004, z + 0.35, { blending: THREE.AdditiveBlending }); // lueur au pied
  });

  // grand écran central : nébuleuse (Plein Cadre) ou horizon marin (Hors Champ), avec le titre de l'émission
  const screenTex = canvasTex(1920, 1080, (c, w, h) => (setName === 'horschamp' ? drawScreenHC(c, w, h) : drawScreenPC(c, w, h, showName)));
  mesh(new RoundedBoxGeometry(4.34, 2.54, 0.12, 3, 0.035), std(0x0c0d12, { roughness: 0.3, metalness: 0.6 }), g, 0, 2.05, -2.85);
  const scr = mesh(new THREE.PlaneGeometry(4.14, 2.34), new THREE.MeshBasicMaterial({ map: screenTex, toneMapped: false, color: 0xc4c4c4 }), g, 0, 2.05, -2.785); scr.castShadow = false;
  mesh(new THREE.BoxGeometry(0.5, 0.8, 0.3), std(0x15171d, { metalness: 0.5, roughness: 0.4 }), g, 0, 0.4, -2.85);

  // table : plateau clair verni posé sur un bandeau sombre, façade laquée avec le titre rétroéclairé
  const D = { ...STAGE.desk, w: deskW }, zc = D.z, zf = zc + D.d / 2 - 0.1; // zf : plan de la façade
  mesh(new RoundedBoxGeometry(D.w, 0.05, D.d, 4, 0.018), new THREE.MeshPhysicalMaterial({ color: 0xe9e6df, roughness: 0.28, clearcoat: 0.6, clearcoatRoughness: 0.25 }), g, 0, D.h, zc);
  mesh(new THREE.BoxGeometry(D.w - 0.1, 0.035, D.d - 0.08), std(0x10131c, { roughness: 0.4, metalness: 0.4 }), g, 0, D.h - 0.042, zc).castShadow = false;
  const frontTex = canvasTex(1024, 256, (c, w, h) => {
    const gr = c.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, T.front[0]); gr.addColorStop(0.5, T.front[1]); gr.addColorStop(1, T.front[2]);
    c.fillStyle = gr; c.fillRect(0, 0, w, h);
    c.strokeStyle = 'rgba(255,255,255,0.03)'; c.lineWidth = 2; for (let x = -h; x < w; x += 22) { c.beginPath(); c.moveTo(x, h); c.lineTo(x + h, 0); c.stroke(); } // fines hachures
  });
  const panel = new THREE.MeshStandardMaterial({ map: frontTex, roughness: 0.28, metalness: 0.45 });
  mesh(new THREE.BoxGeometry(D.w - 0.2, D.h - 0.14, 0.06), panel, g, 0, (D.h + 0.14) / 2 - 0.02, zf);
  for (const s of [-1, 1]) mesh(new THREE.BoxGeometry(0.06, D.h - 0.14, D.d - 0.25), std(T.side, { roughness: 0.3, metalness: 0.45 }), g, s * (D.w / 2 - 0.13), (D.h + 0.14) / 2 - 0.02, zc);
  const logoTex = canvasTex(1024, 160, (c, w, h) => {
    c.clearRect(0, 0, w, h); c.textAlign = 'center'; c.textBaseline = 'middle'; c.font = '800 96px "Segoe UI", "Helvetica Neue", Arial, sans-serif';
    c.shadowColor = T.logoGlow; c.shadowBlur = 22; c.fillStyle = '#ffffff';
    const txt = showName.split('').join(' '); c.fillText(txt, w / 2, h / 2 + 4); c.fillText(txt, w / 2, h / 2 + 4);
  });
  const logo = mesh(new THREE.PlaneGeometry(Math.min(1.5, D.w - 0.4), Math.min(1.5, D.w - 0.4) * 0.156), new THREE.MeshBasicMaterial({ map: logoTex, transparent: true, depthWrite: false, toneMapped: false, color: new THREE.Color(0xffffff).multiplyScalar(1.5) }), g, 0, 0.47, zf + 0.0315);
  logo.castShadow = false; noDepth.push(logo);
  // filets lumineux : sous le plateau et au pied de la façade
  mesh(new THREE.BoxGeometry(D.w - 0.28, 0.016, 0.012), lit(T.filet, 2.6), g, 0, D.h - 0.068, zf + 0.034).castShadow = false;
  mesh(new THREE.BoxGeometry(D.w - 0.5, 0.03, 0.012), lit(T.filet, 2.2), g, 0, 0.2, zf + 0.034).castShadow = false;
  decal(blob(T.filetGlow, 0.32), D.w + 0.4, 1.5, 0, 0.143, zf + 0.55, { blending: THREE.AdditiveBlending });   // lueur du filet sur le praticable
  decal(blob('0,0,0', 0.75), D.w + 0.9, D.d + 1.2, 0, 0.1425, zc - 0.05);                                        // ombre de contact sous la table
  // accessoires
  const mugM = new THREE.MeshPhysicalMaterial({ color: 0xf2f2f2, roughness: 0.25, clearcoat: 0.5 });
  const mx = D.w / 2 - 0.3;
  for (const s of T.mugs) {
    mesh(new THREE.CylinderGeometry(0.04, 0.035, 0.09, 24), mugM, g, s * mx, D.h + 0.07, zc + 0.05);
    const handle = mesh(new THREE.TorusGeometry(0.026, 0.007, 8, 18, Math.PI), mugM, g, s * mx + s * 0.04, D.h + 0.07, zc + 0.05); handle.rotation.z = -s * Math.PI / 2;
  }
  for (const s of T.cards) { const cards = mesh(new THREE.BoxGeometry(0.2, 0.012, 0.14), std(0xfafafa, { roughness: 0.8 }), g, s * 0.6, D.h + 0.032, zc + 0.1); cards.rotation.y = -s * 0.5; }
  const book = mesh(new RoundedBoxGeometry(0.16, 0.03, 0.22, 2, 0.006), std(T.book, { roughness: 0.5 }), g, T.bookX, D.h + 0.04, zc + 0.08); book.rotation.y = 0.3;

  // plantes : pot clair et longues feuilles en éventail
  const Z = new THREE.Vector3(0, 0, 1), dir = new THREE.Vector3();
  // les 38 feuilles d'une plante sont fondues en un seul maillage (couleur par sommet) : une commande de dessin au lieu de 38
  const leafGeo = new THREE.SphereGeometry(1, 7, 4), greens = [0x2f7d4f, 0x3c9a5f, 0x256b42, 0x4aa868].map((c) => new THREE.Color(c));
  const leafMat = std(0xffffff, { roughness: 0.55, vertexColors: true }), M = new THREE.Matrix4(), q = new THREE.Quaternion(), pos = new THREE.Vector3(), scl = new THREE.Vector3();
  for (const s of [-1, 1]) {
    const p = new THREE.Group(); p.position.set(s * 3.7, 0, -2.3); g.add(p);
    mesh(new THREE.CylinderGeometry(0.21, 0.16, 0.44, 28), std(0xd9d4cc, { roughness: 0.45 }), p, 0, 0.22, 0);
    mesh(new THREE.CylinderGeometry(0.195, 0.195, 0.02, 28), std(0x2a2019, { roughness: 0.95 }), p, 0, 0.435, 0);
    const leaves = [];
    for (let i = 0; i < 38; i++) {
      const a = i * 2.39996 + s, tilt = 0.12 + hash(i * 1.7 + s) * 1.0, len = 0.3 + hash(i * 3.1 + s) * 0.42;
      dir.set(Math.sin(tilt) * Math.cos(a), Math.cos(tilt), Math.sin(tilt) * Math.sin(a));
      pos.set(dir.x * len * 0.5, 0.44 + dir.y * len * 0.5, dir.z * len * 0.5); scl.set(0.04 + hash(i + 9) * 0.02, 0.007, len * 0.5);
      const lg = leafGeo.clone().applyMatrix4(M.compose(pos, q.setFromUnitVectors(Z, dir), scl)), n = lg.attributes.position.count, col = new Float32Array(n * 3), c = greens[i % 4];
      for (let k = 0; k < n; k++) { col[k * 3] = c.r; col[k * 3 + 1] = c.g; col[k * 3 + 2] = c.b; }
      lg.setAttribute('color', new THREE.BufferAttribute(col, 3)); leaves.push(lg);
    }
    mesh(mergeGeometries(leaves), leafMat, p);
    decal(blob('0,0,0', 0.6), 1.0, 1.0, s * 3.7, 0.004, -2.3);
  }

  // gril et projecteurs, avec leurs faisceaux dans la brume du plateau
  const metal = std(0x2a2d35, { metalness: 0.7, roughness: 0.4 });
  for (const z of [-1.5, 2.2]) mesh(new THREE.BoxGeometry(11, 0.09, 0.09), metal, g, 0, 4.6, z).castShadow = false;
  for (const x of [-4, 0, 4]) mesh(new THREE.BoxGeometry(0.09, 0.09, 5), metal, g, x, 4.6, 0.35).castShadow = false;
  // Faisceau : lumière ajoutée, forte près du projecteur puis qui s'efface ; elle s'éteint aussi là où le regard
  // rase le bord du cône, ce qui donne un faisceau diffus et non un triangle aux bords nets.
  const beamMat = (hex, k) => new THREE.ShaderMaterial({
    uniforms: { color: { value: new THREE.Color(hex).multiplyScalar(k) } }, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
    vertexShader: 'varying vec2 vUv; varying vec3 vN; varying vec3 vV; void main() { vUv = uv; vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }',
    fragmentShader: 'uniform vec3 color; varying vec2 vUv; varying vec3 vN; varying vec3 vV; void main() { float face = abs(dot(normalize(vN), normalize(vV))); float along = pow(vUv.y, 2.2); gl_FragColor = vec4(color * along * face * face * face, 1.0); }',
  });
  const apex = new THREE.Vector3(), aim = new THREE.Vector3();
  [[-3, 2.2], [-1, 2.2], [1, 2.2], [3, 2.2], [-2.5, -1.5], [2.5, -1.5], [0, -1.5]].forEach(([x, z], i) => {
    const b = mesh(new THREE.CylinderGeometry(0.11, 0.14, 0.3, 14), metal, g, x, 4.33, z); b.rotation.x = z > 0 ? -0.7 : 0.7; b.castShadow = false;
    const l = mesh(new THREE.CircleGeometry(0.1, 14), lit(i > 3 ? T.beamCool : T.beamWarm, 3), g, x, 4.22, z + (z > 0 ? -0.1 : 0.1)); l.rotation.x = z > 0 ? Math.PI / 2 + 0.87 : Math.PI / 2 - 0.87; l.castShadow = false;
    // faisceau : cône ouvert, la pointe au projecteur, dirigé vers la table
    apex.set(x, 4.2, z + (z > 0 ? -0.1 : 0.1)); aim.set(x * 0.3, 0.6, z > 0 ? 0.6 : -0.4);
    const L = apex.distanceTo(aim), cone = new THREE.Mesh(new THREE.ConeGeometry(0.6, L, 40, 1, true), beamMat(i > 3 ? T.beamCool : T.beamWarm, i > 3 ? 0.22 : 0.16));
    cone.position.copy(apex).add(aim).multiplyScalar(0.5); cone.quaternion.setFromUnitVectors(UP, apex.clone().sub(aim).normalize());
    g.add(cone); noDepth.push(cone); soft.push(cone);
  });
  // lieu du duplex (Hors Champ) : photo du port en fond, loin derrière la correspondante
  const backdrop = setName === 'horschamp' ? buildDuplex(g, decal, blob) : null;
  return { g, reflectors, noDepth, soft, backdrop };
}

// Fond du duplex : la photographie du port (medias/<émission>/duplex_fond.jpg, chargée par Studio.setScenario) sur un
// grand panneau à 10 m derrière la correspondante, placé pour que l'horizon de la photo soit à hauteur d'œil.
// En attendant la photo, un ciel de crépuscule sur une eau sombre.
// Pour qu'un plan très large (focale courte, caméra reculée) ne montre jamais de vide, le panneau est 3 fois plus large
// et 2 fois plus haut que la photo, prolongée en miroir sur les côtés et vers le haut (MirroredRepeatWrapping), et la
// correspondante se tient sur un grand quai pavé. Tout est dans le précalcul : rien de plus à chaque image.
const BACKDROP = { dist: 10, w: 16, eye: 0.62 }; // eye : hauteur de l'horizon dans la photo (0 en haut, 1 en bas)
export function backdropTex(t) { t.wrapS = t.wrapT = THREE.MirroredRepeatWrapping; return t; }
function buildDuplex(g, decal, blob) {
  const tex = backdropTex(canvasTex(512, 288, (c, w, h) => {
    const gr = c.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, '#2a3a66'); gr.addColorStop(0.55, '#8a6a8a'); gr.addColorStop(0.62, '#3a4a66'); gr.addColorStop(1, '#2a2a30');
    c.fillStyle = gr; c.fillRect(0, 0, w, h);
  }));
  const H = BACKDROP.w * 9 / 16, bottom = 1.5 + (BACKDROP.eye - 0.5) * H - H / 2;
  const geo = new THREE.PlaneGeometry(BACKDROP.w * 3, H * 2), uv = geo.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 3 - 1, uv.getY(i) * 2); // photo au centre, en bas
  // (couleur un peu réduite : la photo passe ensuite par la même courbe que le décor, qui l'éclaircit)
  const m = mesh(geo, new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color(0.85, 0.85, 0.85) }), g,
    DUPLEX_AT.x, bottom + H, DUPLEX_AT.z - BACKDROP.dist);
  m.castShadow = false;
  // quai : dalles de granit sombre, de la photo jusque loin derrière la caméra
  const quai = canvasTex(512, 512, (c, w, h) => {
    c.fillStyle = '#2e2a26'; c.fillRect(0, 0, w, h);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 4; x++) {
      const v = 44 + ((x * 37 + y * 53) % 11); c.fillStyle = `rgb(${v + 8},${v + 3},${v - 3})`;
      c.fillRect(x * 128 + (y % 2) * 64 + 3, y * 64 + 3, 122, 58);
    }
  });
  quai.wrapS = quai.wrapT = THREE.RepeatWrapping; quai.repeat.set(30, 20);
  const floor = mesh(new THREE.PlaneGeometry(60, 40), std(0xffffff, { map: quai, roughness: 0.8 }), g, DUPLEX_AT.x, 0, DUPLEX_AT.z + 10 - BACKDROP.dist);
  floor.rotation.x = -Math.PI / 2; floor.castShadow = false;
  // ombre de contact sous la correspondante (les ombres du plateau ne vont pas jusqu'ici)
  decal(blob('0,0,0', 0.55), 1.1, 1.1, DUPLEX_AT.x, 0.004, DUPLEX_AT.z);
  return m;
}

function buildCameraModel(id) {
  const g = new THREE.Group();
  const body = std(0x22252c, { roughness: 0.45, metalness: 0.4 }), grey = std(0x6d727c, { roughness: 0.4, metalness: 0.7 });
  const base = new THREE.Group(); g.add(base);
  mesh(new THREE.CylinderGeometry(0.42, 0.46, 0.1, 20), body, base, 0, 0.05, 0);
  const col = mesh(new THREE.CylinderGeometry(0.06, 0.09, 1, 12), grey, base, 0, 0.5, 0);
  const headG = new THREE.Group(); g.add(headG);
  mesh(new THREE.BoxGeometry(0.22, 0.24, 0.5), body, headG, 0, 0, 0.1);
  const lens = mesh(new THREE.CylinderGeometry(0.075, 0.09, 0.3, 16), body, headG, 0, -0.01, -0.3); lens.rotation.x = Math.PI / 2;
  const glass = mesh(new THREE.CircleGeometry(0.068, 16), std(0x101830, { roughness: 0.1, metalness: 0.9 }), headG, 0, -0.01, -0.452); glass.rotation.y = Math.PI;
  mesh(new THREE.BoxGeometry(0.3, 0.2, 0.05), body, headG, 0, 0.24, 0.32);
  const tally = mesh(new THREE.SphereGeometry(0.02, 8, 6), new THREE.MeshBasicMaterial({ color: 0x551111 }), headG, 0, 0.14, -0.14);
  const label = canvasTex(128, 64, (c) => { c.fillStyle = '#111'; c.fillRect(0, 0, 128, 64); c.fillStyle = '#fff'; c.font = 'bold 44px Arial'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(String(id), 64, 34); });
  for (const s of [-1, 1]) { const p = mesh(new THREE.PlaneGeometry(0.16, 0.08), new THREE.MeshBasicMaterial({ map: label }), headG, s * 0.112, 0.03, 0.1); p.rotation.y = s * Math.PI / 2; p.castShadow = false; }
  g.traverse((o) => o.layers.set(id));
  return { g, base, col, headG };
}

// ---------- studio ----------
const BLIT_VS = 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
// recopie l'image précalculée du décor ET sa profondeur : les personnages se dessinent ensuite normalement
const BLIT_FS = 'uniform sampler2D tColor; uniform sampler2D tDepth; varying vec2 vUv; void main() { gl_FragColor = vec4(texture2D(tColor, vUv).rgb, 1.0); gl_FragDepth = texture2D(tDepth, vUv).r; }';
// passe unique, au précalcul : image en lumière linéaire -> image prête à afficher (même courbe ACES et même
// codage sRGB que ceux appliqués par three.js aux personnages)
// (tBloom : halo des sources lumineuses, ajouté avant la courbe ; un grain d'un demi-niveau évite les bandes dans
// les dégradés une fois l'image réduite à 8 bits)
const TONE_FS = `uniform sampler2D tColor; uniform sampler2D tBloom; uniform float bloom; uniform float exposure; varying vec2 vUv;
vec3 fit(vec3 v) { vec3 a = v * (v + 0.0245786) - 0.000090537; vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081; return a / b; }
float grain(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  #ifdef SOIGNE
  vec3 c = (texture2D(tColor, vUv).rgb + texture2D(tBloom, vUv).rgb * bloom) * exposure / 0.6;
  #else
  vec3 c = texture2D(tColor, vUv).rgb * exposure / 0.6; // version rapide : ni halo ni grain
  #endif
  c = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777) * c;
  c = fit(c);
  c = clamp(mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602) * c, 0.0, 1.0);
  c = mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  #ifdef SOIGNE
  c += (grain(gl_FragCoord.xy) - 0.5) / 255.0;
  #endif
  gl_FragColor = vec4(c, 1.0);
}`;
const EXPOSURE = 1.05;
// ----- effets calculés UNE FOIS, avec le décor (jamais à chaque image) -----
// Halos : on garde ce qui dépasse un seuil de lumière (à demi-définition), on le rend flou, et on l'ajoute au décor.
const BLOOM = { threshold: 1.25, knee: 0.9, strength: 0.5 };
const BRIGHT_FS = `uniform sampler2D tColor; uniform vec2 texel; uniform float threshold; uniform float knee; varying vec2 vUv;
void main() {
  vec3 c = 0.25 * (texture2D(tColor, vUv + texel * vec2(-0.5, -0.5)).rgb + texture2D(tColor, vUv + texel * vec2(0.5, -0.5)).rgb
    + texture2D(tColor, vUv + texel * vec2(-0.5, 0.5)).rgb + texture2D(tColor, vUv + texel * vec2(0.5, 0.5)).rgb);
  float l = max(c.r, max(c.g, c.b));
  gl_FragColor = vec4(min(c, vec3(4.0)) * smoothstep(threshold, threshold + knee, l), 1.0);
}`;
const BLUR_FS = `uniform sampler2D tColor; uniform vec2 dir; varying vec2 vUv;
void main() {
  vec3 c = texture2D(tColor, vUv).rgb * 0.227;
  c += (texture2D(tColor, vUv + dir * 1.385).rgb + texture2D(tColor, vUv - dir * 1.385).rgb) * 0.316;
  c += (texture2D(tColor, vUv + dir * 3.231).rgb + texture2D(tColor, vUv - dir * 3.231).rgb) * 0.0703;
  gl_FragColor = vec4(c, 1.0);
}`;
// Reflet du sol : couche lumineuse ajoutée par-dessus le sol (qui garde son éclairage et ses ombres). L'image du
// reflet est rendue floue une fois au précalcul (voir Studio.bake) : un vrai flou, et non des copies décalées qui
// feraient de fines bandes ; le reflet est plus marqué quand le regard rase le sol, comme sur un sol de plateau ciré.
const MIRROR = {
  name: 'RefletSol',
  uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null }, strength: { value: 0.5 } },
  vertexShader: `uniform mat4 textureMatrix; varying vec4 vUv; varying vec3 vWorld;
void main() { vUv = textureMatrix * vec4(position, 1.0); vWorld = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: `uniform sampler2D tDiffuse; uniform float strength; varying vec4 vUv; varying vec3 vWorld;
void main() {
  vec3 c = texture2DProj(tDiffuse, vUv).rgb;
  float graze = 1.0 - clamp(normalize(cameraPosition - vWorld).y, 0.0, 1.0);
  gl_FragColor = vec4(min(c, vec3(3.0)) * strength * mix(0.3, 1.0, graze * graze), 1.0);
}`,
};
// plan réfléchissant horizontal à la hauteur y (geo : forme du plan, dans le plan XY)
function mirror(geo, y, strength, parent) {
  const m = new Reflector(geo, { textureWidth: 960, textureHeight: 540, multisample: 0, shader: MIRROR, clipBias: 0.003 });
  m.material.uniforms.strength.value = strength;
  Object.assign(m.material, { transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
  m.rotation.x = -Math.PI / 2; m.position.y = y; m.visible = false; parent.add(m);
  // le rendu du reflet est déclenché par Studio.bake (pour pouvoir le rendre flou avant de dessiner le sol), et non
  // automatiquement au moment où le sol est dessiné
  m.renderReflet = m.onBeforeRender; m.onBeforeRender = () => {};
  return m;
}

// personnages stylisés de chaque décor
const LOOKS = {
  claire: { skin: 0xe8b796, jacket: 0x9c2440, shirt: 0xf3efe8, trouser: 0x20222a, hair: 0x4a2a1c, lips: 0xb9444e, style: 'bob' },
  marc: { skin: 0xd9a47e, jacket: 0x24406e, shirt: 0xdfe7f2, trouser: 0x2a2c33, hair: 0x2b2622, lips: 0xa8685c, style: 'short', beard: true, glasses: true },
  julien: { skin: 0xe2ad8a, jacket: 0x1f2f45, shirt: 0xf4f1ea, trouser: 0x1c1f26, hair: 0x3a2a20, lips: 0xb0675e, style: 'short' },
  lea: { skin: 0xeab99a, jacket: 0x2f5d7c, shirt: 0xf0e6d6, trouser: 0x24262c, hair: 0x6b4a2e, lips: 0xb8505a, style: 'bob' },
};
const CAST = { pleincadre: { A: 'claire', B: 'marc' }, horschamp: { A: 'julien', C: 'lea' } };

export class Studio {
  // opts.set : décor ('pleincadre' par défaut, ou 'horschamp')
  constructor(opts = {}) {
    this.setName = SETS[opts.set] ? opts.set : 'pleincadre';
    this.only = opts.cam || 0; // page d'une seule caméra (cam.html) : 0 = toutes (interface)
    this.opts = { showName: THEMES[this.setName].name, ...opts };
    const S = this.def = setOf(this.setName);
    // décor : rendu seulement au précalcul
    const scene = this.scene = new THREE.Scene();
    scene.background = new THREE.Color(0x05060a);
    const set = buildSet(scene, this.opts.showName, this.setName);
    this.backdrop = set.backdrop;
    // reflets : dessinés seulement avec la version soignée du décor ; noDepth : couches lumineuses (halos au sol,
    // faisceaux) qui ne doivent rien masquer, donc absentes de la profondeur du décor
    this.reflectors = set.reflectors; this.noDepth = set.noDepth; this.soft = set.soft; this.fx = false;
    // personnages : rendus à chaque image
    const live = this.live = new THREE.Scene();

    const cast = CAST[this.setName];
    this.keys = Object.keys(cast); // personnes du décor : A et B (Plein Cadre), A et C (Hors Champ)
    this.people = {};
    for (const k of this.keys) this.people[k] = new Person(k, S.people[k], LOOKS[cast[k]]);
    for (const p of Object.values(this.people)) { scene.add(p.fixed); live.add(p.root); }
    // personnages réalistes (bibliothèque Rocketbox) : chargés seulement si on les demande, voir setPeopleStyle
    this.avatars = {};
    for (const k of this.keys) this.avatars[k] = new Avatar(k, S.people[k], STAGE.desk.h + 0.025, AVATAR_CFG[cast[k]]);
    for (const a of Object.values(this.avatars)) live.add(a.root);
    this.real = false; this.wantReal = false; this.avatarsReady = false; this.avatarsLoad = null;

    // mêmes projecteurs dans les deux scènes ; seul le décor reçoit des ombres (calculées une fois)
    const lights = (target, shadows) => {
      target.add(new THREE.HemisphereLight(0xa9b8e0, 0x1a1a22, 0.55));
      // les personnages n'ont pas les reflets d'ambiance du décor : une lumière diffuse les remplace
      if (!shadows) target.add(this.liveAmbient = new THREE.AmbientLight(0xf0f2ff, 1.15));
      const key = new THREE.DirectionalLight(0xfff0dd, 2.3); key.position.set(-3.2, 5.2, 5.5); key.target.position.set(0, 1, 0);
      const fill = new THREE.DirectionalLight(0xdfe8ff, 1.25); fill.position.set(3.6, 4.2, 5.0); fill.target.position.set(0, 1, 0);
      const rimL = new THREE.DirectionalLight(0x7fa8ff, 1.5); rimL.position.set(-3, 4.5, -3.5); rimL.target.position.set(0, 1.1, 0);
      const rimR = new THREE.DirectionalLight(0xc59bff, 1.5); rimR.position.set(3, 4.5, -3.5); rimR.target.position.set(0, 1.1, 0);
      for (const l of [key, fill, rimL, rimR]) { target.add(l, l.target); l.layers.enableAll(); }
      if (!shadows) this.liveKey = key;
      if (shadows) {
        key.castShadow = true; key.shadow.mapSize.set(2048, 2048);
        Object.assign(key.shadow.camera, { left: -3.5, right: 3.5, top: 3, bottom: -1.5, near: 1, far: 16 }); key.shadow.bias = -0.0004; key.shadow.normalBias = 0.02; key.shadow.radius = 4;
      }
      return key;
    };
    this.key = lights(scene, true); lights(live, false);

    // quadrilatère plein écran pour recopier le décor précalculé
    this.quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.blitMat = new THREE.ShaderMaterial({ uniforms: { tColor: { value: null }, tDepth: { value: null } }, vertexShader: BLIT_VS, fragmentShader: BLIT_FS,
      depthTest: true, depthFunc: THREE.AlwaysDepth, depthWrite: true, toneMapped: false });
    this.brightMat = new THREE.ShaderMaterial({ uniforms: { tColor: { value: null }, texel: { value: new THREE.Vector2() }, threshold: { value: BLOOM.threshold }, knee: { value: BLOOM.knee } },
      vertexShader: BLIT_VS, fragmentShader: BRIGHT_FS, depthTest: false, depthWrite: false, toneMapped: false });
    this.blurMat = new THREE.ShaderMaterial({ uniforms: { tColor: { value: null }, dir: { value: new THREE.Vector2() } }, vertexShader: BLIT_VS, fragmentShader: BLUR_FS, depthTest: false, depthWrite: false, toneMapped: false });
    this.toneLite = new THREE.ShaderMaterial({ uniforms: { tColor: { value: null }, tBloom: { value: null }, bloom: { value: 0 }, exposure: { value: EXPOSURE } }, vertexShader: BLIT_VS, fragmentShader: TONE_FS,
      depthTest: false, depthWrite: false, toneMapped: false });
    this.toneMat = new THREE.ShaderMaterial({ defines: { SOIGNE: 1 }, uniforms: { tColor: { value: null }, tBloom: { value: null }, bloom: { value: 0 }, exposure: { value: EXPOSURE } }, vertexShader: BLIT_VS, fragmentShader: TONE_FS,
      depthTest: false, depthWrite: false, toneMapped: false });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.blitMat); this.quad.frustumCulled = false;
    this.quadScene = new THREE.Scene(); this.quadScene.add(this.quad);
    this.depthOnly = new THREE.MeshBasicMaterial({ colorWrite: false, side: THREE.DoubleSide });
    // image pleine de la caméra du duplex (sommaire) : recopiée telle quelle, sans décor ni personnage
    this.stillMat = new THREE.ShaderMaterial({ uniforms: { tColor: { value: null } }, vertexShader: BLIT_VS,
      fragmentShader: 'uniform sampler2D tColor; varying vec2 vUv; void main() { gl_FragColor = vec4(texture2D(tColor, vUv).rgb, 1.0); }',
      depthTest: false, depthWrite: false, toneMapped: false });
    this.images = []; this.stills = {}; this.still = null; this.stillOn = {}; this.onAir = [];

    this.cams = {}; this.models = {}; this.views = {}; this.hdrDraft = null; this.rev = 0; this.bakes = 0; this.lastMove = -1e9;
    this.layout = null; this.layoutKey = '';
    this.scenario = null;
    this._last = 0; this._look = {}; for (const k of this.keys) this._look[k] = new THREE.Vector3(); this._size = new THREE.Vector2();
    this._frustum = new THREE.Frustum(); this._pm = new THREE.Matrix4(); this._sphere = new THREE.Sphere(); this._c4 = new THREE.Vector4();
    this.setLayout(JSON.parse(JSON.stringify(DEFAULT_LAYOUTS[this.setName])));
    this.lastMove = -1e9;
  }

  // Peut être rappelée avec un nouveau rendu (changement d'anticrénelage, contexte graphique restauré) :
  // les ressources liées à l'ancien contexte sont libérées et recréées.
  attachRenderer(renderer) {
    this.disposeGpu();
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = EXPOSURE;
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // les ombres ne dépendent que des projecteurs : elles sont calculées au premier précalcul, puis réutilisées
    renderer.shadowMap.autoUpdate = false; this.shadowReady = false;
    renderer.autoClear = false; renderer.sortObjects = false; // l'image du décor recouvre tout : inutile d'effacer ou de trier
    const pm = new THREE.PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    this.envRT = pm.fromScene(room, 0.04); this.scene.environment = this.envRT.texture; this.scene.environmentIntensity = 0.32;
    pm.dispose(); room.dispose();
    const gl = renderer.getContext();
    this.hdrType = gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float') ? THREE.HalfFloatType : THREE.UnsignedByteType;
    this.maxSamples = Math.min(4, renderer.capabilities.maxSamples || 0);
    this.fx = this.hdrType === THREE.HalfFloatType; // reflets et halos demandent des images en lumière linéaire
  }

  disposeGpu() {
    // la cible entière (et pas seulement sa texture), sinon il en reste un morceau à chaque retour du football
    if (this.envRT) { this.envRT.dispose(); this.envRT = null; this.scene.environment = null; }
    if (this.key.shadow.map) { this.key.shadow.map.dispose(); this.key.shadow.map = null; }
    for (const v of Object.values(this.views)) { v.rt.depthTexture.dispose(); v.rt.dispose(); }
    this.views = {};
    if (this.hdrDraft) { this.hdrDraft.dispose(); this.hdrDraft = null; }
    for (const r of this.reflectors) r.getRenderTarget().dispose();
    for (const a of Object.values(this.avatars)) a.releaseGpu(); // pendant le football, les personnages du plateau ne gardent rien sur la carte graphique
    for (const t of Object.values(this.stills)) { if (t.tex) t.tex.dispose(); t.gpu = false; }
    if (this.backdrop && this.backdrop.material.map) this.backdrop.material.map.dispose();
  }

  // Abandon définitif (changement de décor) : tout ce qui est sur la carte graphique est rendu
  dispose() {
    this.disposeGpu();
    const seen = new Set();
    const free = (o) => o.traverse((m) => {
      if (m.geometry && !seen.has(m.geometry)) { seen.add(m.geometry); m.geometry.dispose(); }
      for (const mat of [].concat(m.material || [])) if (!seen.has(mat)) { seen.add(mat); if (mat.map) mat.map.dispose(); if (mat.emissiveMap) mat.emissiveMap.dispose(); mat.dispose(); }
    });
    free(this.scene); free(this.live);
    this.quad.geometry.dispose();
    for (const m of [this.blitMat, this.brightMat, this.blurMat, this.toneLite, this.toneMat, this.stillMat, this.depthOnly]) m.dispose();
    for (const t of Object.values(this.stills)) t.dead = true;
    this.backdrop = null; this.dead = true;
  }

  // Place d'une caméra dans la scène : la caméra du duplex est comptée depuis la correspondante
  place(c) { return c.id === this.def.duplexCam ? DUPLEX_AT : ORIGIN; }

  setShadows() { /* conservé pour compatibilité : les ombres sont désormais précalculées avec le décor */ }

  setLayout(layout) {
    if (layout.set && layout.set !== this.setName) return; // plan d'un autre décor (arrivé avant le changement d'émission)
    const key = JSON.stringify(layout.cameras);
    this.layout = layout;
    if (key === this.layoutKey) return; // rien n'a bougé : le décor précalculé reste valable
    this.layoutKey = key; this.rev++; this.lastMove = performance.now();
    for (const c of layout.cameras) {
      let cam = this.cams[c.id];
      if (!cam) {
        cam = this.cams[c.id] = new THREE.PerspectiveCamera(30, 16 / 9, 0.15, 60);
        cam.layers.enableAll(); cam.layers.disable(c.id);
        const m = this.models[c.id] = buildCameraModel(c.id); this.scene.add(m.g);
      }
      const o = this.place(c);
      cam.fov = fovFromFocal(c.focal); cam.position.set(c.x + o.x, c.h, c.z + o.z); cam.lookAt(c.tx + o.x, c.th, c.tz + o.z); cam.updateProjectionMatrix(); cam.updateMatrixWorld();
      const m = this.models[c.id];
      m.g.position.set(c.x + o.x, 0, c.z + o.z);
      m.col.scale.y = Math.max(0.2, c.h - 0.25); m.col.position.y = 0.1 + (c.h - 0.25) / 2;
      m.headG.position.set(0, c.h, 0); m.headG.quaternion.copy(cam.quaternion);
    }
  }

  // Ce dont dépend l'image du décor pour une caméra : son propre réglage, et celui des autres caméras
  // seulement si elles sont dans son champ. Déplacer la CAM 1 ne fait donc pas recalculer la CAM 2
  // si la CAM 1 n'y est pas visible.
  viewKey(camId) {
    const cam = this.cams[camId];
    this._frustum.setFromProjectionMatrix(this._pm.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    let key = '';
    for (const c of this.layout.cameras) {
      if (c.id === camId) { key += JSON.stringify(c); continue; }
      const o = this.place(c);
      this._sphere.center.set(c.x + o.x, c.h * 0.55, c.z + o.z); this._sphere.radius = Math.max(0.9, c.h * 0.6);
      let seen = this._frustum.intersectsSphere(this._sphere);
      if (!seen && this.fx) { this._sphere.center.y = -this._sphere.center.y; seen = this._frustum.intersectsSphere(this._sphere); } // son reflet dans le sol
      key += seen ? JSON.stringify(c) : '|-';
    }
    return key;
  }

  // style des personnages : 'real' (avatars Rocketbox) ou 'simple' (personnages stylisés, les plus légers).
  // Les avatars ne sont téléchargés qu'à la première demande ; en attendant, ou si leur chargement échoue,
  // les personnages stylisés restent à l'image. Renvoie une promesse tenue quand l'image est à jour.
  setPeopleStyle(style) {
    this.wantReal = style === 'real';
    if (this.wantReal && !this.avatarsLoad) {
      // trois essais espacés de 5 s (un fichier arrivé incomplet au démarrage ne condamne pas la séance) ; après
      // quoi les personnages stylisés restent à l'image
      const attempt = (left) => Promise.all(Object.values(this.avatars).map((a) => (a.ready ? a : a.load()))).then(
        () => { this.avatarsReady = true; this.applyPeople(); },
        (e) => {
          console.warn(`Personnages réalistes : chargement impossible (${(e && e.message) || e}) — ${left > 0 ? 'nouvel essai dans 5 s' : 'personnages stylisés conservés'}.`);
          if (left > 0) return new Promise((res) => setTimeout(res, 5000)).then(() => attempt(left - 1));
          return null;
        });
      this.avatarsLoad = attempt(2);
    }
    this.applyPeople();
    return this.wantReal ? this.avatarsLoad : Promise.resolve();
  }

  applyPeople() {
    const real = this.wantReal && this.avatarsReady;
    if (real === this.real) return;
    this.real = real;
    for (const k of this.keys) { this.people[k].root.visible = !real; this.people[k].legs.visible = !real; this.avatars[k].root.visible = real; }
    // visages réalistes : moins de lumière diffuse et un projecteur principal plus marqué, pour donner du modelé
    this.liveAmbient.intensity = real ? 0.72 : 1.15; this.liveKey.intensity = real ? 2.9 : 2.3;
    // les jambes stylisées font partie du décor précalculé : il faut le refaire pour chaque caméra
    this.rev++; this.lastMove = -1e9; for (const v of Object.values(this.views)) v.key = null;
  }

  // les personnages à l'image en ce moment
  actors() { return this.real ? this.avatars : this.people; }

  setScenario(sc) {
    this.scenario = sc;
    this.lines = sc ? sc.items.filter((i) => i.type === 'line') : [];
    this.medias = sc ? sc.items.filter((i) => i.type === 'media') : [];
    // images pleines de la caméra du duplex (sommaire) et fond du duplex : dans le dossier de l'émission
    // (seulement pour la page de cette caméra, ou pour l'interface : les autres caméras ne voient pas le duplex)
    const dup = this.def.duplexCam, mine = dup && (!this.only || this.only === dup);
    this.images = mine && sc ? sc.items.filter((i) => i.type === 'image') : [];
    const dir = sc ? `/medias/${encodeURIComponent(sc.id)}/` : '';
    for (const im of this.images) if (!this.stills[im.file]) this.loadStill(im.file, dir + encodeURIComponent(im.file) + '.jpg');
    const bg = sc && sc.duplex && sc.duplex.background;
    if (mine && this.backdrop && bg && this.backdropUrl !== dir + bg) {
      this.backdropUrl = dir + bg;
      new THREE.TextureLoader().load(this.backdropUrl, (t) => {
        if (this.dead || !this.backdrop) { t.dispose(); return; }
        t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; backdropTex(t);
        const old = this.backdrop.material.map; this.backdrop.material.map = t; this.backdrop.material.needsUpdate = true; if (old) old.dispose();
        // seule la vue du duplex est à refaire (les autres gardent leur clé et ne sont pas recalculées)
        this.rev++; this.lastMove = -1e9; if (this.views[dup]) this.views[dup].key = null;
      }, undefined, () => console.warn('Fond du duplex introuvable : ' + this.backdropUrl));
    }
    // moments où la correspondante est « à l'antenne » : de la question qui la lance à sa dernière réponse
    this.onAir = [];
    for (const l of this.lines) {
      if (l.who !== 'C') continue;
      const last = this.onAir[this.onAir.length - 1];
      if (last && l.start - last[1] < 25) last[1] = l.start + l.dur + 2.5; else this.onAir.push([l.start - 10, l.start + l.dur + 2.5]);
    }
  }

  loadStill(file, url) {
    const st = this.stills[file] = { tex: null, gpu: false };
    new THREE.TextureLoader().load(url, (t) => {
      if (st.dead) { t.dispose(); return; }
      // recopiée sans conversion : l'image est déjà prête à afficher
      t.colorSpace = THREE.NoColorSpace; t.minFilter = THREE.LinearFilter; t.generateMipmaps = false; st.tex = t;
    }, undefined, () => console.warn('Image du sommaire introuvable : ' + url));
  }

  camPos(id, out) { const c = this.layout.cameras.find((k) => k.id === id) || this.layout.cameras[0], o = this.place(c); return out.set(c.x + o.x, c.h, c.z + o.z); }

  // t : temps de l'émission (s) ; live : l'émission tourne ; wall : horloge du PC (s)
  update(t, live, wall) {
    const dt = Math.min(0.1, Math.max(0.001, wall - (this._last || wall - 0.02))); this._last = wall;
    let cur = null, inMedia = false;
    if (this.scenario && live) {
      for (const l of this.lines) { if (t >= l.start - 0.25 && t < l.start + l.dur + 0.15) { cur = l; break; } }
      for (const m of this.medias) if (t >= m.start && t < m.start + m.dur) inMedia = true;
    }
    const actors = this.actors(), camOf = this.def.camOf;
    // image pleine du sommaire sur la caméra du duplex
    this.still = null;
    // (aussi à l'arrêt ou en pause : la caméra montre ce qui est à l'antenne à l'instant affiché)
    if (this.scenario) for (const im of this.images) if (t >= im.start && t < im.start + im.dur) this.still = im;
    for (const key of this.keys) {
      const p = actors[key], tgt = this._look[key];
      let speak = 0, speaking = false, mode = 'idle';
      if (cur && cur.who === key) {
        mode = cur.look; speaking = t >= cur.start && t < cur.start + cur.dur;
        if (speaking) { const f = (t - cur.start) * 50, i = Math.floor(f), e = cur.env; const a = +(e[i] || 0), b = +(e[i + 1] || 0); speak = (a + (b - a) * (f - i)) / 9; }
      } else if (this.def.duplexCam) mode = this.soloMode(key, p, t, live, inMedia, cur, wall);
      else if (cur) mode = cur.look === 'cam' || cur.look === 'wide' ? (noise(wall * 0.25, p.seed + 60) > 0.2 ? 'cam1' : 'other') : 'other';
      else if (live && !inMedia) mode = 'other';
      else { const k = hash(Math.floor(wall / 4.5 + p.seed * 0.5) + p.seed * 31); mode = k < 0.45 ? 'notes' : k < 0.8 ? 'other' : 'cam1'; }
      if (mode === 'other') { tgt.copy(actors[key === 'A' ? 'B' : 'A'].headWorld); if (!speaking && noise(wall * 0.21, p.seed + 70) > 0.62) mode = 'notes'; }
      if (mode === 'cam') this.camPos(camOf[key], tgt);
      else if (mode === 'wide' || mode === 'cam1') this.camPos(1, tgt);
      else if (mode === 'monitor') { this.camPos(2, tgt); tgt.x += 0.9; tgt.y -= 0.15; } // écran de retour, à côté de la caméra
      else if (mode === 'port') { // la correspondante regarde le port autour d'elle
        const a = noise(wall * 0.11, p.seed + 80) * 1.1 + (noise(wall * 0.05, p.seed + 90) > 0 ? 0.5 : -0.5);
        tgt.set(p.def.x + Math.sin(a) * 4, 1.4, p.def.z + Math.cos(a) * 4);
      }
      if (mode === 'notes') tgt.set(p.def.x + Math.sin(p.def.yaw) * 0.45, STAGE.desk.h, p.def.z + Math.cos(p.def.yaw) * 0.45);
      p.animate(dt, wall, tgt, speak, speaking, key === 'A' ? 0.55 : key === 'C' ? 0.8 : 1);
    }
  }

  // Hors Champ, personne qui n'a pas la parole. Le présentateur suit le duplex sur l'écran de retour, regarde sa
  // caméra ou ses notes ; la correspondante écoute (regard caméra) tant qu'elle est à l'antenne, sinon elle attend
  // en regardant le port, avec de temps en temps un coup d'œil vers la caméra.
  soloMode(key, p, t, live, inMedia, cur, wall) {
    const k = hash(Math.floor(wall / 4.5 + p.seed * 0.5) + p.seed * 31);
    if (key === 'C') {
      if (live && this.onAir.some(([a, b]) => t >= a && t < b)) return 'cam';
      return k < 0.7 ? 'port' : 'cam';
    }
    if (cur && cur.who === 'C') return noise(wall * 0.2, p.seed + 60) > 0.45 ? 'notes' : 'monitor';
    if (live && !inMedia) return k < 0.6 ? 'cam' : 'notes';
    return k < 0.55 ? 'notes' : k < 0.8 ? 'cam' : 'cam1';
  }

  // Zones de l'écran où les personnages peuvent se trouver : deux rectangles par personne (tête, buste et bras),
  // en pixels, origine en bas à gauche. Renvoie { rects, union } ou { full } ou { empty }.
  peopleRects(cam, w, h) {
    const m = this._pm.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse), v = this._c4, rects = [];
    // boîtes englobantes autour de chaque personne (mètres, repère du plateau) : [dx, y0, y1, z0, z1]
    // (personnages réalistes : un peu plus grands. Leurs jambes, sous la table, ne bougent jamais : elles sont
    // dessinées avec l'image complète qui suit chaque précalcul du décor, puis laissées telles quelles.)
    const BOXES = this.real ? [[0.3, 1.02, 1.62, -0.32, 0.36], [0.58, 0.62, 1.3, -0.38, 0.72]]
      : [[0.27, 1.08, 1.52, -0.28, 0.3], [0.52, 0.5, 1.24, -0.32, 0.72]];
    const LEGS = [0.32, 0.08, 0.74, -0.3, 0.86];
    // debout (correspondante) : buste et tête plus hauts, main gauche le long du corps, micro devant la bouche
    const STAND = [[0.3, 1.28, 1.88, -0.32, 0.4], [0.5, 0.75, 1.5, -0.38, 0.62]], STAND_LEGS = [0.3, 0, 1.0, -0.3, 0.35];
    // rectangle d'une boîte à l'écran : null si elle est hors champ, 'cross' si elle traverse le plan de la caméra
    // (au-delà de la portée de la caméra : invisible. Hors Champ : le présentateur, vu de la caméra du duplex.)
    const project = (p, [dx, ya, yb, za, zb]) => {
      let bx0 = 1e9, by0 = 1e9, bx1 = -1e9, by1 = -1e9, behind = 0, far = 0;
      for (let k = 0; k < 8; k++) {
        v.set(p.def.x + (k & 1 ? dx : -dx), k & 2 ? yb : ya, p.def.z + (k & 4 ? zb : za), 1).applyMatrix4(m);
        if (v.w > cam.far) far++;
        if (v.w <= 0.05) { behind++; continue; }
        const px = (v.x / v.w * 0.5 + 0.5) * w, py = (v.y / v.w * 0.5 + 0.5) * h;
        bx0 = Math.min(bx0, px); bx1 = Math.max(bx1, px); by0 = Math.min(by0, py); by1 = Math.max(by1, py);
      }
      if (behind === 8 || far === 8) return null; // derrière la caméra, ou trop loin
      if (behind > 0) return 'cross';             // à cheval sur le plan de la caméra : on ne prend pas de risque
      const x0 = Math.max(0, Math.floor(bx0) - 20), y0 = Math.max(0, Math.floor(by0) - 20), x1 = Math.min(w, Math.ceil(bx1) + 20), y1 = Math.min(h, Math.ceil(by1) + 20);
      return x1 <= x0 || y1 <= y0 ? null : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }; // null : hors champ
    };
    // seen : cette caméra voit-elle au moins une partie de la personne (jambes comprises) ? Un personnage
    // réaliste entièrement hors champ n'est pas envoyé à la carte graphique (plans serrés sur l'autre personne).
    const seen = {};
    for (const [key, p] of Object.entries(this.people)) {
      seen[key] = false;
      for (const box of p.def.stand ? STAND : BOXES) {
        const r = project(p, box);
        if (r === 'cross') { for (const k of this.keys) seen[k] = true; return { full: true, seen }; }
        if (r) { rects.push(r); seen[key] = true; }
      }
      if (!seen[key] && this.real) seen[key] = !!project(p, p.def.stand ? STAND_LEGS : LEGS);
    }
    if (!rects.length) return { empty: true, seen };
    let area = 0, ux0 = 1e9, uy0 = 1e9, ux1 = 0, uy1 = 0;
    for (const r of rects) { area += r.w * r.h; ux0 = Math.min(ux0, r.x); uy0 = Math.min(uy0, r.y); ux1 = Math.max(ux1, r.x + r.w); uy1 = Math.max(uy1, r.y + r.h); }
    if (area > 0.9 * w * h) return { full: true, seen }; // presque tout l'écran : autant tout recopier d'un coup
    return { rects, union: { x: ux0, y: uy0, w: ux1 - ux0, h: uy1 - uy0 }, seen };
  }

  // Précalcule le décor vu par une caméra : image finale + profondeur.
  // draft : version rapide pendant qu'on déplace une caméra (sans anticrénelage) ; la version soignée suit dès qu'on lâche.
  bake(renderer, camId, w, h, draft) {
    let v = this.views[camId];
    if (v && (v.w !== w || v.h !== h)) { v.rt.depthTexture.dispose(); v.rt.dispose(); v = null; }
    if (!v) {
      const dt = new THREE.DepthTexture(w, h); dt.minFilter = dt.magFilter = THREE.NearestFilter;
      // l'image est recopiée pixel pour pixel : filtrage « au plus proche », le moins coûteux
      const rt = new THREE.WebGLRenderTarget(w, h, { depthBuffer: true, depthTexture: dt, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
      rt.texture.colorSpace = THREE.NoColorSpace;
      // cam : la caméra telle qu'elle était au moment du précalcul ; les personnages sont dessinés avec elle,
      // pour rester exactement à leur place dans l'image du décor même si la caméra est en train de bouger
      v = this.views[camId] = { rt, w, h, lastDraft: 0, cam: new THREE.PerspectiveCamera() };
    }
    let hdr;
    if (draft) { // version rapide : moitié de la définition, agrandie
      const dw = Math.ceil(w / 2), dh = Math.ceil(h / 2);
      if (!this.hdrDraft || this.hdrDraft.width !== dw || this.hdrDraft.height !== dh) {
        if (this.hdrDraft) this.hdrDraft.dispose();
        this.hdrDraft = new THREE.WebGLRenderTarget(dw, dh, { type: this.hdrType, depthBuffer: true, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false });
      }
      hdr = this.hdrDraft;
    } else {
      hdr = new THREE.WebGLRenderTarget(w, h, { type: this.hdrType, samples: this.maxSamples, depthBuffer: true, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
    }
    const cam = this.cams[camId];
    cam.aspect = w / h; cam.updateProjectionMatrix();
    // ombres : recalculées à la version soignée qui suit un déplacement (les autres caméras portent une ombre)
    if (!this.shadowReady || (!draft && this.shadowRev !== this.rev)) { renderer.shadowMap.needsUpdate = true; this.shadowReady = true; this.shadowRev = this.rev; }
    // 1) décor complet en lumière linéaire (anticrénelé pour la version soignée) ; les reflets du sol demandent
    //    un second rendu du décor par plan réfléchissant : seulement pour la version soignée
    const fx = !draft && this.fx, refl = fx && camId !== this.def.duplexCam; // (le duplex est loin du sol du plateau)
    const pass = (mat, src, dst) => { mat.uniforms.tColor.value = src.texture; this.quad.material = mat; renderer.setRenderTarget(dst); renderer.render(this.quadScene, this.quadCam); };
    for (const o of this.soft) o.visible = !draft;
    for (const r of this.reflectors) r.visible = false;
    if (refl) {
      // image de chaque reflet : à la moitié de la définition de la vue (inutile de faire plus : elle est rendue
      // floue), avec les autres caméras du plateau ; flou plus large en hauteur, comme sur un sol brillant
      const rw = Math.ceil(w / 2), rh = Math.ceil(h / 2);
      const tmpR = new THREE.WebGLRenderTarget(rw, rh, { type: this.hdrType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false });
      for (const r of this.reflectors) {
        const rt = r.getRenderTarget(); rt.setSize(rw, rh);
        r.camera.layers.mask = cam.layers.mask;
        r.renderReflet(renderer, this.scene, cam); r.visible = false;
        for (const step of [1, 2.2]) {
          this.blurMat.uniforms.dir.value.set(0.6 * step / rw, 0); pass(this.blurMat, rt, tmpR);
          this.blurMat.uniforms.dir.value.set(0, step / rh); pass(this.blurMat, tmpR, rt);
        }
      }
      tmpR.dispose();
      for (const r of this.reflectors) r.visible = true;
    }
    renderer.setRenderTarget(hdr); renderer.clear();
    renderer.render(this.scene, cam);
    // 2) profondeur seule (sans les silhouettes d'ombre ni les couches lumineuses, qui ne doivent rien masquer)
    for (const p of Object.values(this.people)) p.shadow.visible = false;
    for (const o of this.noDepth) o.visible = false;
    for (const r of this.reflectors) r.visible = false;
    this.scene.overrideMaterial = this.depthOnly;
    renderer.setRenderTarget(v.rt); renderer.clear();
    renderer.render(this.scene, cam);
    this.scene.overrideMaterial = null;
    for (const p of Object.values(this.people)) p.shadow.visible = true;
    for (const o of this.noDepth) o.visible = true;
    // 2 bis) halos des sources lumineuses (version soignée) : à demi-définition, deux flous successifs
    let glow = null, tmp = null;
    if (fx) {
      const bw = Math.ceil(w / 2), bh = Math.ceil(h / 2), opt = { type: this.hdrType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false };
      glow = new THREE.WebGLRenderTarget(bw, bh, opt); tmp = new THREE.WebGLRenderTarget(bw, bh, opt);
      this.brightMat.uniforms.texel.value.set(1 / w, 1 / h); pass(this.brightMat, hdr, glow);
      for (const step of [1, 2.2, 4.5]) {
        this.blurMat.uniforms.dir.value.set(step / bw, 0); pass(this.blurMat, glow, tmp);
        this.blurMat.uniforms.dir.value.set(0, step / bh); pass(this.blurMat, tmp, glow);
      }
    }
    // 3) conversion en image prête à afficher, dans la cible de la vue (la profondeur n'est pas touchée)
    const tone = glow ? this.toneMat : this.toneLite;
    this.quad.material = tone; tone.uniforms.tColor.value = hdr.texture;
    tone.uniforms.tBloom.value = glow ? glow.texture : null; tone.uniforms.bloom.value = glow ? BLOOM.strength : 0;
    renderer.setRenderTarget(v.rt);
    renderer.render(this.quadScene, this.quadCam);
    renderer.setRenderTarget(null);
    // les cibles intermédiaires (décor en lumière linéaire, halos, reflets) ne servent qu'ici : on les libère
    if (glow) { glow.dispose(); tmp.dispose(); }
    if (refl) for (const r of this.reflectors) r.getRenderTarget().dispose();
    if (!draft) { hdr.dispose(); if (this.hdrDraft) { this.hdrDraft.dispose(); this.hdrDraft = null; } }
    v.key = this.viewKey(camId); v.keyRev = this.rev; v.draft = !!draft; v.lastDraft = performance.now();
    v.cam.copy(cam); v.cam.updateMatrixWorld();
    v.zones = this.peopleRects(cam, w, h); v.rect = v.zones.union || v.zones; v.fresh = true; this.bakes++;
    return v;
  }

  // partial : le canevas garde son contenu d'une image à l'autre (preserveDrawingBuffer) ; on ne redessine
  // alors que la zone où se trouvent les personnages. À n'utiliser que si le canevas sert à une seule caméra.
  render(renderer, camId, partial) {
    renderer.getDrawingBufferSize(this._size);
    const w = this._size.x, h = this._size.y, now = performance.now();
    let v = this.views[camId];
    if (v && v.w === w && v.h === h && v.keyRev !== this.rev) {
      if (v.key === this.viewKey(camId)) v.keyRev = this.rev; // rien de visible n'a changé pour cette caméra
    }
    if (!v || v.w !== w || v.h !== h) v = this.bake(renderer, camId, w, h, false);
    else if (v.keyRev !== this.rev) {
      // une caméra bouge : précalcul rapide, au plus 5 fois par seconde ; entre deux, on garde l'image précédente
      if (now - this.lastMove >= 300) v = this.bake(renderer, camId, w, h, false);
      else if (now - v.lastDraft > 200) v = this.bake(renderer, camId, w, h, true);
    } else if (v.draft && now - this.lastMove >= 300) v = this.bake(renderer, camId, w, h, false);

    // image pleine (sommaire) sur la caméra du duplex : elle remplace tout ; au retour, l'image entière est refaite
    if (camId === this.def.duplexCam) {
      const st = this.still && this.stills[this.still.file];
      if (st && st.tex) {
        this.quad.material = this.stillMat; this.stillMat.uniforms.tColor.value = st.tex;
        renderer.render(this.quadScene, this.quadCam);
        this.stillOn[camId] = true; return;
      }
      if (this.stillOn[camId]) { this.stillOn[camId] = false; v.fresh = true; }
      // images du sommaire envoyées à la carte graphique dès leur arrivée (une par image), pas à leur passage à
      // l'antenne : sinon décodage et envoi (1920x1080) font sauter une ou deux trames juste quand on prend la CAM 3
      for (const s of Object.values(this.stills)) if (s.tex && !s.gpu) { renderer.initTexture(s.tex); s.gpu = true; break; }
    }
    // un personnage réaliste hors du champ de cette caméra n'est pas envoyé à la carte graphique
    if (this.real) for (const k of this.keys) this.avatars[k].root.visible = v.zones.seen[k];
    this.quad.material = this.blitMat;
    this.blitMat.uniforms.tColor.value = v.rt.texture; this.blitMat.uniforms.tDepth.value = v.rt.depthTexture;
    const z = v.zones, clip = partial && !v.fresh && !z.full;
    v.fresh = false;
    if (!clip) {
      renderer.render(this.quadScene, this.quadCam); // décor : image et profondeur recopiées d'un seul trait
      renderer.render(this.live, v.cam);              // personnages
      return;
    }
    if (z.empty) return; // aucun personnage dans le champ : l'image du décor est déjà à l'écran
    renderer.setScissorTest(true);
    for (const r of z.rects) { renderer.setScissor(r.x, r.y, r.w, r.h); renderer.render(this.quadScene, this.quadCam); }
    renderer.setScissor(z.union.x, z.union.y, z.union.w, z.union.h);
    renderer.render(this.live, v.cam);
    renderer.setScissorTest(false);
  }
}
