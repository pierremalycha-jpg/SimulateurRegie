// Conversion d'un avatar Rocketbox (FBX « _facial ») en GLB léger pour le simulateur. Voir build_avatars.js.
// On garde : le maillage « hipoly » (≈ 8 000 triangles), le squelette, et une poignée de formes du visage
// (bouche, clignement, sourcils) sur les 175 du fichier. Les textures sont livrées à part (jpg / webp).
import * as THREE from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// formes gardées : nom dans le simulateur -> nom Rocketbox
const MORPHS = { aa: 'AA_VI_10_aa', oh: 'AA_VI_13_O', ee: 'AA_VI_11_E', pp: 'AA_VI_01_PP', blink: 'AU_45_Blink', smile: 'HB_07_MouthSmile', browUp: 'AU_01_InnerBrowRaiser', browDown: 'AU_04_BrowLowerer' };
const PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

window.convert = async (url, drop) => {
  const mgr = new THREE.LoadingManager(); mgr.setURLModifier((u) => (/\.fbx$/i.test(u) ? u : PX));
  const root = new FBXLoader(mgr).parse(await (await fetch(url)).arrayBuffer(), '');
  let src = null; root.traverse((o) => { if (o.isSkinnedMesh && (!src || o.geometry.attributes.position.count > src.geometry.attributes.position.count)) src = o; });
  if (!src) throw new Error('aucun maillage articulé');
  const g = src.geometry, mats = Array.isArray(src.material) ? src.material : [src.material];
  // pièces par matière : « m009_body » -> « body » ; on peut en écarter (lunettes)
  const kind = (m) => m.name.replace(/^[a-z]\d+_/, '');
  const keep = g.groups.filter((gr) => !(drop || []).includes(kind(mats[gr.materialIndex])));
  // nouvelle géométrie : seulement les triangles gardés, rangés par matière
  const kinds = [...new Set(keep.map((gr) => kind(mats[gr.materialIndex])))];
  const order = []; const groups = [];
  for (const k of kinds) { const start = order.length; for (const gr of keep) if (kind(mats[gr.materialIndex]) === k) for (let i = gr.start; i < gr.start + gr.count; i++) order.push(g.index ? g.index.getX(i) : i); groups.push({ start, count: order.length - start, k }); }
  const pick = (attr) => { const a = new attr.array.constructor(order.length * attr.itemSize); for (let i = 0; i < order.length; i++) for (let c = 0; c < attr.itemSize; c++) a[i * attr.itemSize + c] = attr.array[order[i] * attr.itemSize + c]; return new THREE.BufferAttribute(a, attr.itemSize, attr.normalized); };
  let ng = new THREE.BufferGeometry();
  for (const n of ['position', 'normal', 'uv', 'skinIndex', 'skinWeight']) ng.setAttribute(n, pick(g.attributes[n]));
  const dict = src.morphTargetDictionary, names = Object.keys(MORPHS), stats = {};
  ng.morphAttributes.position = names.map((n) => {
    const key = Object.keys(dict).find((k) => k.endsWith(MORPHS[n])); if (!key) throw new Error('forme absente : ' + MORPHS[n]);
    const a = pick(g.morphAttributes.position[dict[key]]); a.name = n;
    let moved = 0, max = 0; for (let i = 0; i < a.count; i++) { const d = Math.hypot(a.getX(i), a.getY(i), a.getZ(i)); if (d > 1e-4) moved++; if (d > max) max = d; }
    stats[n] = [moved, +max.toFixed(2)]; return a;
  });
  ng.morphTargetsRelative = g.morphTargetsRelative;
  const before = ng.attributes.position.count;
  ng = mergeVertices(ng, 1e-5); // sommets partagés : 3 fois moins de sommets à animer
  ng.clearGroups(); groups.forEach((gr, i) => ng.addGroup(gr.start, gr.count, i));
  const mesh = new THREE.SkinnedMesh(ng, kinds.map((k) => { const m = new THREE.MeshBasicMaterial(); m.name = k; return m; }));
  mesh.name = 'avatar'; mesh.morphTargetDictionary = {}; names.forEach((n, i) => { mesh.morphTargetDictionary[n] = i; }); mesh.morphTargetInfluences = names.map(() => 0);
  mesh.bind(src.skeleton, src.bindMatrix); mesh.position.copy(src.position); mesh.quaternion.copy(src.quaternion); mesh.scale.copy(src.scale);
  const out = new THREE.Group(); out.name = 'rocketbox';
  const bip = root.children.find((c) => c.isBone); out.add(bip); out.add(mesh);
  out.updateMatrixWorld(true);
  const glb = await new GLTFExporter().parseAsync(out, { binary: true, onlyVisible: false });
  const u8 = new Uint8Array(glb); let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  const pos = (n) => { const b = src.skeleton.bones.find((k) => k.name === n); return b ? b.getWorldPosition(new THREE.Vector3()).toArray().map((v) => +v.toFixed(1)) : null; };
  return { b64: btoa(s), info: { kinds, tris: ng.index.count / 3, verts: ng.attributes.position.count, vertsBefore: before, bones: src.skeleton.bones.length, morphs: stats, bytes: u8.length,
    eye: pos('Bip01_LEye'), head: pos('Bip01_Head'), pelvis: pos('Bip01_Pelvis') } };
};
