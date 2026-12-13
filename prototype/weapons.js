// Death-trap weapons built from downloaded CC0 / CC-BY models (see models/vendor/CREDITS.md).
// Each model is normalised once at load: rotated into a canonical orientation, scaled to a target
// size and re-pivoted, so gameplay code can treat them as simple props.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// rot: Euler (radians) applied before measuring; size: largest dimension after rotation;
// anchor: point of the bounding box (0..1 per axis) that becomes the prop's origin.
// Canonical orientations (what gameplay code assumes):
//   anvil   upright, bottom-centre origin
//   saw     disc in the XY plane (spins about Z), centre origin
//   bomb    fuse up, bottom-centre origin
//   boulder centre origin
//   axe     hanging: handle top at origin, blade at -Y, edge facing +X
//   hammer  standing: handle end at origin, head at +Y, striking face toward +X
//   arrow   tip toward +X, centre origin
export const WEAPON_DEFS = {
  anvil:   { file: 'anvil.glb',   size: 1.9, rot: [0, 0, 0],               anchor: [0.5, 0, 0.5] },
  saw:     { file: 'saw.glb',     size: 1.9, rot: [0, 0, 0],     anchor: [0.5, 0.5, 0.5] },
  bomb:    { file: 'bomb.glb',    size: 1.4, rot: [0, 0, 0],               anchor: [0.5, 0, 0.5] },
  boulder: { file: 'boulder.glb', size: 2.6, rot: [0, 0, 0],               anchor: [0.5, 0.5, 0.5] },
  axe:     { file: 'axe.glb',     size: 5.2, rot: [0, 0, Math.PI],         anchor: [0.5, 1, 0.5] },
  hammer:  { file: 'hammer.glb',  size: 4.6, rot: [Math.PI / 2, 0, 0],               anchor: [0.5, 0, 0.5] },
  arrow:   { file: 'arrow.glb',   size: 2.4, rot: [0, 0, -Math.PI / 2],               anchor: [0.5, 0.5, 0.5] },
};

const cache = {};
let loading = null;

// Brighten the (dark, low-poly) source colours a little and give them the glossy toy finish
// used by the rest of the scene.
function restyle(root) {
  root.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    const out = mats.map((m) => {
      const n = m.clone();
      if (!n.map) n.color.multiplyScalar(1.35);
      n.roughness = Math.min(n.roughness ?? 0.6, 0.5);
      const name = (m.name || '').toLowerCase();
      if (/metal|steel|blade|grey|gray|anvil/.test(name)) { n.metalness = 0.55; n.roughness = 0.35; }
      return n;
    });
    o.material = Array.isArray(o.material) ? out : out[0];
  });
}

function normalise(gltfScene, def) {
  const inner = gltfScene.clone(true);
  const rotGroup = new THREE.Group();
  rotGroup.rotation.set(...def.rot);
  rotGroup.add(inner);
  rotGroup.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(rotGroup);
  const size = box.getSize(new THREE.Vector3());
  const s = def.size / Math.max(size.x, size.y, size.z);
  const anchor = new THREE.Vector3(
    box.min.x + size.x * def.anchor[0], box.min.y + size.y * def.anchor[1], box.min.z + size.z * def.anchor[2]);
  rotGroup.position.copy(anchor).multiplyScalar(-1);
  const scaleGroup = new THREE.Group();
  scaleGroup.scale.setScalar(s);
  scaleGroup.add(rotGroup);
  const root = new THREE.Group();
  root.add(scaleGroup);
  return root;
}

export function loadWeapons(base = './models/vendor/') {
  if (loading) return loading;
  const loader = new GLTFLoader();
  loading = Promise.all(Object.entries(WEAPON_DEFS).map(async ([name, def]) => {
    try {
      const gltf = await loader.loadAsync(base + def.file);
      restyle(gltf.scene);
      cache[name] = normalise(gltf.scene, def);
    } catch (e) {
      console.warn('weapon failed to load', name, e);
    }
  }));
  return loading;
}

// Fresh instance of a loaded weapon (materials shared; geometry shared).
export function makeWeapon(name) {
  const src = cache[name];
  if (!src) {
    // Fallback so a failed download never breaks a death sequence.
    const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0x888888 }));
    const g = new THREE.Group(); g.add(m); return g;
  }
  return src.clone(true);
}
