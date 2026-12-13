// Shared visual setup used by BOTH the game (main.js) and the asset showcase (assets.html),
// so assets are judged under the exact lighting they will ship with.
// Target look: reference/design.png — soft pastel sky, warm sunlight, glossy toy-like materials.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

export const PALETTE = {
  skyTop: 0x8cc6ee,
  skyHorizon: 0xd9ecf6,
  skyBottom: 0xf3e3d3,
  fog: 0xe3eef4,
};

export function createRenderer(canvasParent = document.body) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.25)); // bloom at full retina res is too heavy
  renderer.setSize(innerWidth, innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.88;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  canvasParent.appendChild(renderer.domElement);
  return renderer;
}

// Screen-space backdrop like the reference painting: blue at the top of the frame, pale blue
// through the middle, warm peach toward the bottom. (A world-space dome only showed its beige
// underside because the game camera looks down.)
export const SKY_STOPS = [
  [0.0, '#6fb4e6'], [0.35, '#a6d2f0'], [0.6, '#d8e9f2'], [0.82, '#f3d9bd'], [1.0, '#f0c497'],
];
export function createSky(scene) {
  const canvas = document.createElement('canvas');
  canvas.width = 4; canvas.height = 512;
  const g = canvas.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 0, 512);
  for (const [o, c] of SKY_STOPS) grad.addColorStop(o, c);
  g.fillStyle = grad;
  g.fillRect(0, 0, 4, 512);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  scene.background = tex;
  scene.backgroundIntensity = 1;
  scene.fog = new THREE.Fog(PALETTE.fog, 90, 260);
  return tex;
}

// Soft image-based lighting (for glossy jelly / gold reflections) + warm key light with soft shadows.
export function createLights(scene, renderer) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.45;

  const hemi = new THREE.HemisphereLight(0xe3f2ff, 0xf5d7bd, 0.85);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xfff1e0, 2.3);
  sun.position.set(10, 18, 8);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.radius = 6;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  Object.assign(sun.shadow.camera, { left: -18, right: 18, top: 18, bottom: -18, near: 1, far: 70 });
  scene.add(sun, sun.target);
  return { hemi, sun };
}

// Light bloom so glowing tiles, gold and flames get the soft halo from the reference.
export function createComposer(renderer, scene, camera) {
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.45, 0.6, 1.4);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  addEventListener('resize', () => {
    composer.setSize(innerWidth, innerHeight);
    bloom.setSize(innerWidth, innerHeight);
  });
  return { composer, bloom };
}
