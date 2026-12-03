// Personnages réalistes du plateau : avatars de la bibliothèque Microsoft Rocketbox (licence MIT), convertis
// par content/avatars/build_avatars.js en un maillage articulé d'environ 8 000 triangles (pas plus que les
// personnages stylisés qu'ils remplacent), 3 textures et 8 formes du visage.
//
// Ils sont dessinés comme les personnages stylisés : par-dessus l'image précalculée du décor, avec un éclairage
// calculé aux sommets (une seule lecture de texture par pixel). L'animation est la même que celle des
// personnages stylisés (regard, hochements, gestes des mains, bouche d'après l'enveloppe de la voix), appliquée
// au squelette : colonne et tête, yeux, bras (cinématique inverse à deux segments), formes de la bouche.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshGouraudMaterial } from 'three/examples/jsm/materials/MeshGouraudMaterial.js';

function hash(n) { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); }
function noise(t, seed) { const i = Math.floor(t), f = t - i, u = f * f * (3 - 2 * f); return (hash(i + seed * 57.3) * (1 - u) + hash(i + 1 + seed * 57.3) * u) * 2 - 1; }
const damp = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-rate * dt));
const clamp = THREE.MathUtils.clamp;
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _d = new THREE.Vector3();
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion(), _e = new THREE.Euler();

// Les avatars fournis. hip : hauteur et recul du bassin une fois assis (m, repère de la personne) ;
// scale : taille (Marc est un peu réduit pour rester dans le cadre des plans par défaut) ; stand : debout, micro à
// la main (correspondante en duplex, Hors Champ).
export const AVATAR_CFG = {
  claire: { file: 'claire', scale: 1, hipY: 0.6, hipZ: -0.07, smile: 0.22 },
  marc: { file: 'marc', scale: 0.95, hipY: 0.6, hipZ: -0.07, smile: 0.1 },
  julien: { file: 'julien', scale: 1, hipY: 0.6, hipZ: -0.07, smile: 0.16 },
  lea: { file: 'lea', scale: 1, stand: true, smile: 0.2, mic: [-0.05, 1.17, 0.25], rest: [0.19, 0.86, 0.13] },
};
export const AVATARS = { A: AVATAR_CFG.claire, B: AVATAR_CFG.marc }; // Plein Cadre
const SEEDS = { A: 1, B: 2, C: 3 };
// Os animés de la colonne. Le premier os de la colonne (Bip01_Spine) ne bouge pas : les cuisses en dépendent, et
// les jambes doivent rester parfaitement immobiles (elles ne sont pas redessinées à chaque image, voir scene.js).
const SPINE = ['Bip01_Spine1', 'Bip01_Spine2', 'Bip01_Neck', 'Bip01_Head'];
const MORPHS = ['aa', 'oh', 'ee', 'pp', 'blink', 'smile', 'browUp', 'browDown'];

// micro à main (même dessin que celui des personnages stylisés, scene.js) ; x, y, z : place de la main qui le tient
function makeMic(x, y, z) {
  const m = new THREE.Group(); m.position.set(x, y, z); m.rotation.x = -0.35;
  const part = (geo, color, py) => { const o = new THREE.Mesh(geo, new MeshGouraudMaterial({ color })); o.position.y = py; m.add(o); };
  part(new THREE.CylinderGeometry(0.016, 0.012, 0.17, 12), 0x15161a, 0.04);
  part(new THREE.SphereGeometry(0.03, 14, 10), 0x3a3d44, 0.15);
  part(new THREE.BoxGeometry(0.048, 0.04, 0.048), 0xff7a2f, 0.1);
  return m;
}

export class Avatar {
  // def : { x, z, yaw } (place sur le plateau) ; deskTop : hauteur du dessus de la table (m) ; cfg : avatar
  // (AVATAR_CFG ; par défaut celui de Plein Cadre pour cette place)
  constructor(key, def, deskTop, cfg) {
    this.key = key; this.def = def; this.cfg = cfg || AVATARS[key]; this.deskTop = deskTop; this.seed = SEEDS[key] || 1;
    if (this.cfg.stand) this.deskTop = this.cfg.rest[1] - 0.03; // debout : « repos » des mains le long du corps
    this.root = new THREE.Group(); this.root.position.set(def.x, 0, def.z); this.root.rotation.y = def.yaw; this.root.visible = false;
    this.root.updateMatrixWorld(true);
    this.rootQ = this.root.quaternion.clone(); this.rootQi = this.rootQ.clone().invert();
    this.ready = false; this.R = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
    this.state = { yaw: 0, pitch: 0, mouth: 0, energy: 0, init: false };
    this.headWorld = new THREE.Vector3(def.x, this.cfg.stand ? 1.55 : 1.3, def.z);
    this.hands = [-1, 1].map((s) => ({ s, cur: new THREE.Vector3(s * 0.15, this.deskTop + 0.03, 0.31) }));
    // micro à main : posé dans le repère de la personne, là où la main droite le tient (voir animate)
    if (this.cfg.mic) { this.mic = makeMic(...this.cfg.mic); this.root.add(this.mic); }
  }

  // direction donnée dans le repère de la personne (X à sa gauche, Y en haut, Z devant elle) -> repère du plateau
  dir(x, y, z, out = new THREE.Vector3()) { return out.set(x, y, z).normalize().applyQuaternion(this.rootQ); }

  // oriente un os pour que son extrémité (l'os enfant) parte dans la direction voulue (repère du plateau)
  aim(bone, child, d) {
    bone.getWorldPosition(_a); child.getWorldPosition(_b); _b.sub(_a).normalize();
    _q.setFromUnitVectors(_b, d);
    bone.getWorldQuaternion(_q2); bone.parent.getWorldQuaternion(_q3);
    bone.quaternion.copy(_q3.invert()).multiply(_q).multiply(_q2);
    bone.updateMatrixWorld(true);
  }

  async load(base = 'avatars/') {
    const cfg = this.cfg, gl = new GLTFLoader(), tl = new THREE.TextureLoader();
    // (les coordonnées de texture de la bibliothèque débordent parfois de l'image : elle doit se répéter)
    // Filtrage : une seule réduction (mipmap) lue par pixel, au lieu de deux mélangées : presque aussi beau, et
    // nettement moins coûteux quand l'image est calculée sans carte graphique.
    const tex = async (n) => { const t = await tl.loadAsync(base + cfg.file + n); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapNearestFilter; return t; };
    const [gltf, body, head, hair] = await Promise.all([gl.loadAsync(base + cfg.file + '.glb'), tex('_body.jpg'), tex('_head.jpg'), tex('_hair.webp')]);
    // éclairage aux sommets (comme les personnages stylisés) : une lecture de texture par pixel, rien d'autre
    const mats = this.mats = { body: new MeshGouraudMaterial({ map: body }), head: new MeshGouraudMaterial({ map: head }),
      // cheveux et cils : mèches fondues sur ce qui est derrière (dessinées après le corps et la tête), mais inscrites
      // dans la profondeur pour qu'un objet plus lointain ne repasse pas par-dessus
      opacity: new MeshGouraudMaterial({ map: hair, transparent: true, alphaTest: 0.06, depthWrite: true, side: THREE.DoubleSide }) };
    const model = this.model = gltf.scene; model.scale.setScalar(0.01 * cfg.scale); // la bibliothèque est en centimètres
    this.meshes = []; this.morphed = [];
    model.traverse((o) => {
      if (!o.isSkinnedMesh) return;
      o.material = mats[o.material.name] || mats.body; o.frustumCulled = false; this.meshes.push(o);
      // une pièce dont aucun sommet n'est déplacé par les formes du visage (le corps) n'a pas à les calculer à
      // chaque image (les trois pièces partagent les mêmes tableaux : on ne regarde que les sommets de celle-ci)
      const mp = o.geometry.morphAttributes.position, ix = o.geometry.index;
      const moves = mp && mp.some((a) => { for (let i = 0; i < ix.count; i++) { const v = ix.getX(i); if (Math.abs(a.getX(v)) > 0.02 || Math.abs(a.getY(v)) > 0.02 || Math.abs(a.getZ(v)) > 0.02) return true; } return false; });
      if (moves) { this.morphed.push(o); delete o.geometry.morphAttributes.normal; } else { o.geometry.morphAttributes = {}; o.morphTargetInfluences = undefined; o.morphTargetDictionary = undefined; }
    });
    this.idx = {}; if (this.morphed[0]) for (const n of MORPHS) this.idx[n] = this.morphed[0].morphTargetDictionary[n];
    this.root.add(model); this.root.updateMatrixWorld(true);
    const bone = (n) => { const b = model.getObjectByName(n); if (!b) throw new Error('os absent : ' + n); return b; };

    // ----- pose assise (une fois pour toutes) ; debout : la pose d'origine de la bibliothèque -----
    const bip = bone('Bip01'), pelvis = bone('Bip01_Pelvis');
    if (!cfg.stand) {
      pelvis.getWorldPosition(_a); bip.getWorldPosition(_b);
      _c.set(0, cfg.hipY, cfg.hipZ).applyMatrix4(this.root.matrixWorld).sub(_a).add(_b); // nouvelle place de l'os racine
      bip.position.copy(bip.parent.worldToLocal(_c)); bip.updateMatrixWorld(true);
    }
    for (const [S, s] of (cfg.stand ? [] : [['L', 1], ['R', -1]])) {
      const thigh = bone(`Bip01_${S}_Thigh`), calf = bone(`Bip01_${S}_Calf`), foot = bone(`Bip01_${S}_Foot`), toe = bone(`Bip01_${S}_Toe0`);
      foot.getWorldPosition(_a); toe.getWorldPosition(_d).sub(_a).normalize(); const flat = _d.clone(); // pied à plat : on garde sa direction debout
      this.aim(thigh, calf, this.dir(s * 0.1, -0.04, 1));   // cuisses à l'horizontale, vers l'avant
      this.aim(calf, foot, this.dir(s * 0.02, -0.86, 0.5)); // jambes vers le bas, pieds un peu avancés (le praticable est haut)
      this.aim(foot, toe, flat);
    }
    // ----- os animés -----
    pelvis.updateMatrixWorld(true);
    this.spineQ = bone('Bip01_Spine').getWorldQuaternion(new THREE.Quaternion());
    this.spine = SPINE.map((n) => { const b = bone(n); return { b, rest: b.quaternion.clone(), wq: new THREE.Quaternion() }; });
    this.eyes = ['Bip01_LEye', 'Bip01_REye'].map((n) => { const b = bone(n); return { b, rest: b.quaternion.clone() }; });
    this.arms = [['L', 1], ['R', -1]].map(([S, s], i) => {
      const up = bone(`Bip01_${S}_UpperArm`), fo = bone(`Bip01_${S}_Forearm`), hand = bone(`Bip01_${S}_Hand`), mid = bone(`Bip01_${S}_Finger2`), clav = bone(`Bip01_${S}_Clavicle`);
      const l1 = up.getWorldPosition(_a).distanceTo(fo.getWorldPosition(_b)), l2 = fo.getWorldPosition(_a).distanceTo(hand.getWorldPosition(_b));
      // doigts légèrement repliés, pour une main posée plutôt que tendue
      // (main qui tient le micro : doigts refermés autour du manche)
      const grip = cfg.mic && s < 0 ? 1.05 : 0.16;
      for (let f = 1; f <= 4; f++) for (const k of ['', '1', '2']) { const fb = model.getObjectByName(`Bip01_${S}_Finger${f}${k}`); if (fb) this.curl(fb, grip); }
      return { s, up, fo, hand, mid, clav, l1, l2, rUp: up.quaternion.clone(), rFo: fo.quaternion.clone(), rHand: hand.quaternion.clone(), h: this.hands[s < 0 ? 0 : 1],
        pole: new THREE.Vector3(), E: new THREE.Vector3(), H: new THREE.Vector3(), S: new THREE.Vector3(), d: new THREE.Vector3(), t: new THREE.Vector3() };
    });
    this.headBone = bone('Bip01_Head');
    this.ready = true;
    this.animate(0.02, 0, this.headWorld.clone().add(this.dir(0, 0, 1)), 0, false, 0);
    return this;
  }

  // replie un doigt autour de l'axe de la paume (approximation : rotation dans le plan os -> os suivant / bas)
  curl(b, a) {
    const child = b.children.find((c) => c.isBone); if (!child) return;
    b.getWorldPosition(_a); child.getWorldPosition(_b); _b.sub(_a).normalize();
    _c.copy(_b).applyAxisAngle(_d.crossVectors(_b, _c.set(0, -1, 0)).normalize(), a);
    this.aim(b, child, _c.clone());
  }

  // Même signature que Person.animate (scene.js). target : point regardé ; speak : 0..1 ; speaking : a la parole.
  animate(dt, wall, target, speak, speaking, gestures) {
    if (!this.ready) return;
    const st = this.state, sd = this.seed;
    _a.copy(target).sub(this.headWorld);
    let yaw = Math.atan2(_a.x, _a.z) - this.def.yaw; yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
    const pitch = -Math.atan2(_a.y, Math.hypot(_a.x, _a.z));
    const tyaw = clamp(yaw, -1.25, 1.25), tpitch = clamp(pitch, -0.5, 0.6);
    if (!st.init) { st.yaw = tyaw; st.pitch = tpitch; st.init = true; }
    st.yaw = damp(st.yaw, tyaw, 5.5, dt); st.pitch = damp(st.pitch, tpitch, 5.5, dt);
    st.mouth = damp(st.mouth, speak, speak > st.mouth ? 38 : 20, dt);
    st.energy = damp(st.energy, speaking ? 0.35 + speak * 0.65 : 0, speaking ? 3 : 2, dt);

    // ----- colonne, cou, tête : rotations exprimées dans le repère de la personne, réparties le long de la colonne -----
    const breath = Math.sin(wall * 1.55 + sd * 2.1);
    const emph = st.energy * (Math.sin(wall * 7.3 + sd) * 0.02 + noise(wall * 2.3, sd + 2) * 0.05);
    const nodGate = Math.max(0, noise(wall * 0.33, sd + 20) - 0.45) * 1.8; // hochements d'écoute
    const nod = speaking ? 0 : nodGate * Math.sin(wall * 9.5) * 0.07;
    const lean = 0.045 + st.energy * 0.035 + noise(wall * 0.31, sd + 9) * 0.012 + breath * 0.004;
    const sway = noise(wall * 0.19, sd + 4) * 0.018, tw = st.yaw * 0.16 + noise(wall * 0.23, sd) * 0.03;
    const R = this.R; // (tableaux réutilisés : aucune allocation mémoire dans cette fonction)
    R[0][0] = lean * 0.6; R[0][1] = tw * 0.5; R[0][2] = sway * 0.6;
    R[1][0] = lean * 0.4 - breath * 0.006; R[1][1] = tw * 0.5; R[1][2] = sway * 0.4;
    R[2][0] = st.pitch * 0.25 + nod * 0.4; R[2][1] = st.yaw * 0.22; R[2][2] = 0;
    R[3][0] = st.pitch * 0.47 + emph + nod * 0.6 + noise(wall * 0.41, sd + 5) * 0.02;
    R[3][1] = st.yaw * 0.4 + noise(wall * 0.37, sd + 6) * 0.03 + st.energy * noise(wall * 1.3, sd + 7) * 0.06;
    R[3][2] = noise(wall * 0.29, sd + 8) * 0.03 + st.energy * noise(wall * 1.1, sd + 3) * 0.04;
    let pw = this.spineQ; // orientation du parent dans le repère du plateau, propagée le long de la chaîne
    for (let i = 0; i < this.spine.length; i++) {
      const sp = this.spine[i], r = R[i];
      _q.setFromEuler(_e.set(r[0], r[1], r[2], 'YXZ')); _q2.copy(this.rootQ).multiply(_q).multiply(this.rootQi); // rotation voulue, repère du plateau
      sp.wq.copy(pw).multiply(sp.rest).premultiply(_q2);
      sp.b.quaternion.copy(_q3.copy(pw).invert()).multiply(sp.wq);
      pw = sp.wq;
    }
    // yeux : complètent la rotation de la tête
    const ex = clamp(st.yaw * 0.22, -0.4, 0.4), ey = clamp(st.pitch * 0.25, -0.25, 0.25);
    _q.setFromEuler(_e.set(ey, ex, 0, 'YXZ')); _q2.copy(this.rootQ).multiply(_q).multiply(this.rootQi);
    for (const eye of this.eyes) { _q.copy(pw).multiply(eye.rest).premultiply(_q2); eye.b.quaternion.copy(_q3.copy(pw).invert()).multiply(_q); }
    this.spine[0].b.updateMatrixWorld(true);
    this.headBone.getWorldPosition(this.headWorld); this.headWorld.y += 0.08;

    // ----- visage -----
    const win = 3.4, k = Math.floor(wall / win + sd * 0.37), bt = (wall + sd * 0.37 * win) - k * win - (0.4 + hash(k + sd * 13) * (win - 0.8));
    const blink = bt > 0 && bt < 0.13 ? Math.sin((bt / 0.13) * Math.PI) : 0;
    const m = st.mouth, v = noise(wall * 5.5, sd + 11); // v : variation de la forme de la bouche pendant la parole
    const I = this.idx, smile = this.cfg.smile * (1 - m * 0.6) + (speaking ? 0 : nodGate * 0.12);
    for (const o of this.morphed) {
      const f = o.morphTargetInfluences;
      // (ouverture modérée : à pleine valeur, ces formes donnent une bouche grande ouverte, pas une bouche qui parle)
      f[I.aa] = clamp(m * (0.36 + 0.16 * Math.max(0, -v)), 0, 1); f[I.oh] = clamp(m * 0.34 * Math.max(0, v), 0, 1); f[I.ee] = clamp(m * 0.3 * Math.max(0, -v), 0, 1);
      f[I.pp] = 0; f[I.blink] = blink; f[I.smile] = clamp(smile, 0, 1);
      f[I.browUp] = clamp(st.energy * Math.max(0, noise(wall * 1.7, sd + 15)) * 0.9, 0, 1); f[I.browDown] = 0;
    }

    // ----- bras : mains posées sur la table, gestes quand la personne parle -----
    const rest = this.deskTop + 0.03;
    if (this.cfg.stand) { // debout : micro dans la main droite, main gauche le long du corps (gestes en parlant)
      const M = this.cfg.mic, Rr = this.cfg.rest;
      for (const a of this.arms) {
        const g = st.energy * gestures, h = a.h.cur;
        // (main droite : le poignet un peu à côté du manche, la paume et les doigts l'entourent)
        const tx = a.s < 0 ? M[0] - 0.075 : Rr[0] + g * noise(wall * 1.25, sd + 31) * 0.05;
        const ty = a.s < 0 ? M[1] + 0.03 : Rr[1] + g * Math.max(0, 0.35 + noise(wall * 0.95, sd + 41)) * 0.22;
        const tz = a.s < 0 ? M[2] + 0.02 : Rr[2] + g * Math.max(0, noise(wall * 1.05, sd + 51)) * 0.1;
        h.x = damp(h.x, tx, 7, dt); h.y = damp(h.y, ty, 7, dt); h.z = damp(h.z, tz, 7, dt);
        this.solveArm(a);
      }
      return;
    }
    for (const a of this.arms) {
      const s = a.s, g = st.energy * gestures, h = a.h.cur;
      const tx = s * 0.15 + g * (noise(wall * 1.25, sd + 30 + s) * 0.09 + s * 0.05);
      const lift = g * Math.max(0, 0.35 + noise(wall * 0.95, sd + 40 + s)) * 0.17;
      const tz = 0.31 + g * noise(wall * 1.05, sd + 50 + s) * 0.05;
      h.x = damp(h.x, tx, 7, dt); h.y = damp(h.y, rest + lift, 7, dt); h.z = damp(h.z, tz, 7, dt);
      this.solveArm(a);
    }
  }

  // cinématique inverse à deux segments (épaule -> coude -> poignet), le coude vers le bas et l'extérieur
  solveArm(a) {
    a.up.quaternion.copy(a.rUp); a.fo.quaternion.copy(a.rFo); a.hand.quaternion.copy(a.rHand);
    a.clav.updateMatrixWorld(true);
    // (aucune allocation mémoire ici : cette fonction tourne 100 fois par seconde)
    const S = a.up.getWorldPosition(a.S), H = a.H.copy(a.h.cur).applyMatrix4(this.root.matrixWorld);
    const dir = a.d.subVectors(H, S); let dist = dir.length(); dir.normalize();
    const maxd = a.l1 + a.l2 - 0.004; if (dist > maxd) { dist = maxd; H.copy(S).addScaledVector(dir, dist); }
    const a1 = Math.acos(clamp((a.l1 * a.l1 + dist * dist - a.l2 * a.l2) / (2 * a.l1 * dist), -1, 1));
    this.dir(a.s * 0.75, -1, -0.3, a.pole); a.pole.addScaledVector(dir, -a.pole.dot(dir)).normalize();
    a.E.copy(S).addScaledVector(dir, Math.cos(a1) * a.l1).addScaledVector(a.pole, Math.sin(a1) * a.l1);
    this.aim(a.up, a.fo, a.t.subVectors(a.E, S).normalize());
    this.aim(a.fo, a.hand, a.t.subVectors(H, a.E).normalize());
    // main à plat, doigts vers l'avant et légèrement vers l'intérieur ; main qui tient le micro : doigts autour du manche
    const lift = Math.max(0, a.h.cur.y - this.deskTop - 0.03);
    if (this.cfg.mic && a.s < 0) this.aim(a.hand, a.mid, this.dir(0.95, 0.1, 0.3, a.t));
    else this.aim(a.hand, a.mid, this.dir(-a.s * 0.35, -0.1 + lift * 2.2, 1, a.t));
  }

  // Libère la mémoire de la carte graphique (maillages, textures, squelette) sans rien oublier côté page : tout est
  // renvoyé à la carte au prochain affichage. Sert quand le plateau cède la place au football.
  releaseGpu() {
    if (this.mic) this.mic.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    if (!this.model) return;
    for (const o of this.meshes) { o.geometry.dispose(); if (o.skeleton) o.skeleton.dispose(); }
    for (const m of Object.values(this.mats)) m.map.dispose();
  }
}
