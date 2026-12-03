// Exploration d'un FBX Rocketbox (maillages, os, formes du visage). Voir inspect.js.
import * as THREE from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
window.inspect = async (url) => {
  const mgr = new THREE.LoadingManager(); mgr.setURLModifier((u) => (/\.fbx$/i.test(u) ? u : 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='));
  const buf = await (await fetch(url)).arrayBuffer();
  const root = new FBXLoader(mgr).parse(buf, '');
  const out = { meshes: [], bones: [], anims: root.animations.map((a) => [a.name, a.duration, a.tracks.length]) };
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    if (o.isMesh) {
      const g = o.geometry; g.computeBoundingBox();
      const mats = (Array.isArray(o.material) ? o.material : [o.material]).map((m) => `${m.name}[${m.type}${m.transparent ? ',transp' : ''}${m.map ? ',map:' + (m.map.name || '?') : ''}]`);
      out.meshes.push({ name: o.name, skinned: !!o.isSkinnedMesh, verts: g.attributes.position.count, tris: (g.index ? g.index.count : g.attributes.position.count) / 3, groups: g.groups.length, mats,
        morphs: o.morphTargetDictionary ? Object.keys(o.morphTargetDictionary) : [], bones: o.skeleton ? o.skeleton.bones.length : 0, visible: o.visible,
        bbox: [g.boundingBox.min.toArray().map((v) => +v.toFixed(1)), g.boundingBox.max.toArray().map((v) => +v.toFixed(1))], parent: o.parent && o.parent.name, scale: o.getWorldScale(new THREE.Vector3()).toArray() });
    }
    if (o.isBone) { const p = o.getWorldPosition(new THREE.Vector3()); out.bones.push(`${o.name} <- ${o.parent ? o.parent.name : ''} @ ${p.toArray().map((v) => v.toFixed(1)).join(',')}`); }
  });
  out.rootScale = root.scale.toArray(); out.children = root.children.map((c) => `${c.name}:${c.type}`);
  return out;
};
