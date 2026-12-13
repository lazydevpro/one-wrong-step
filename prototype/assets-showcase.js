// Asset showcase: renders every assets.js factory under the shared look.js lighting.
// ?focus=<name> frames one asset; &view=front|back|side|top overrides the camera side; &nav=0 hides the links.
import * as THREE from 'three';
import { createRenderer, createSky, createLights, createComposer } from './look.js';
import * as A from './assets.js';

await A.preloadAssets();
const q = new URLSearchParams(location.search);
const focus = q.get('focus');
const renderer = createRenderer();
const scene = new THREE.Scene();
createSky(scene);
createLights(scene, renderer);
const camera = new THREE.PerspectiveCamera(32, innerWidth / innerHeight, 0.1, 500);
const { composer, bloom } = createComposer(renderer, scene, camera);
// Optional look overrides for prototyping look.js recommendations: &thr= &str= &rad= &exp=
if (q.has('thr')) bloom.threshold = parseFloat(q.get('thr'));
if (q.has('str')) bloom.strength = parseFloat(q.get('str'));
if (q.has('rad')) bloom.radius = parseFloat(q.get('rad'));
if (q.has('exp')) renderer.toneMappingExposure = parseFloat(q.get('exp'));
const updaters = [];
const V = (x, y, z) => new THREE.Vector3(x, y, z);

// Each entry returns a Group; `front: true` means "look at it from -Z" (characters face -Z).
const stage = (w, d, obj) => { const g = new THREE.Group(); g.add(A.createIsland({ width: w, depth: d, rockHeight: 1.6 }), obj); g.userData.subject = obj; return g; };
const row = (items, gap) => { const g = new THREE.Group(); items.forEach((o, i) => { o.position.x = (i - (items.length - 1) / 2) * gap; g.add(o); }); return g; };

const entries = {
  hero: { front: true, build() {
    const moods = ['idle', 'happy', 'shocked'].map((m) => { const h = A.createHero(); h.setMood(m); updaters.push(h.update); return h; });
    const burnt = A.createHero(); burnt.setCharred(true);
    return stage(7.4, 2.4, row([...moods.map((h) => h.root), burnt.root].reverse(), 1.7));
  } },
  hero1: { front: true, build() { const h = A.createHero(); updaters.push(h.update); return stage(2.6, 2.4, h.root); } },
  friends: { front: true, build() {
    const list = [];
    for (const k of ['pink', 'yellow']) for (const m of ['idle', 'happy', 'shocked']) { const f = A.createFriend(k); f.setMood(m); updaters.push(f.update); list.push(f.root); }
    return stage(7.4, 2.2, row(list.reverse(), 1.1));
  } },
  tiles: { build() {
    const states = ['hidden', 'valid', 'hover', 'safe', 'trap', 'peekSafe', 'peekTrap', 'revealSafe', 'revealTrap'];
    const g = new THREE.Group();
    states.forEach((s, i) => { const t = A.createTile(); t.setState(s, 0.6); t.root.position.set((i - 4) * 1.78, 0, 0); g.add(t.root); });
    for (let r = 1; r < 3; r++) for (let c = 0; c < 9; c++) { const t = A.createTile(); if ((r === 1 && (c === 3 || c === 4)) || (r === 2 && c === 4)) t.setState('safe'); t.root.position.set((c - 4) * 1.78, 0, -r * 1.78); g.add(t.root); }
    return g;
  }, fit: 0.62, dir: V(0.62, 0.62, 0.72) },
  island: { build() {
    const g = new THREE.Group();
    const a = A.createIsland({ width: 6, depth: 3, label: 'START' }); a.position.x = -4;
    const b = A.createIsland({ width: 6, depth: 3.6, label: 'FINISH' }); b.position.x = 4;
    const p = A.createRockPillar({ height: 3 }); p.position.set(0, 0, 0);
    g.add(a, b, p);
    return g;
  } },
  chest: { build() {
    const c0 = A.createChest(); c0.setOpen(0); const c1 = A.createChest(); c1.setOpen(1); updaters.push(c1.update);
    return stage(8.4, 3.4, row([c0.root, c1.root], 3.8));
  } },
  banner: { build() { const b = A.createBanner(); updaters.push(b.update); return stage(2.2, 2, b.root); } },
  flag: { build() { const f = A.createFlag(); updaters.push(f.update); const g = new THREE.Group(); g.add(A.createRockPillar({ height: 2.5 }), f.root); return g; } },
  torch: { build() { const t = A.createTorch(); updaters.push(t.update); const g = new THREE.Group(); g.add(A.createRockPillar({ height: 2.5 }), t.root); return g; } },
  cloud: { build() { return row([A.createCloud({ scale: 1 }), A.createCloud({ scale: 0.7 }), A.createCloud({ scale: 1.2 })], 6); } },
  spikes: { build() {
    const g = new THREE.Group();
    [0, 0.5, 1].forEach((k, i) => { const t = A.createTile(); if (i === 2) t.setState('trap'); const s = A.createSpikes(); s.setRise(k); const c = new THREE.Group(); c.add(t.root, s.root); c.position.x = (i - 1) * 1.78; g.add(c); });
    return g;
  } },
  cannon: { build() { const b = A.createCannonball(); b.position.set(1.6, 1.1, 0); const g = new THREE.Group(); g.add(A.createCannon(), b); return stage(4.4, 2.4, g); } },
  gauntlet: { build() { const g = A.createGauntlet(); g.position.y = 0.8; return g; } },
  bullet: { build() { const g = new THREE.Group(); [0, 1, 2].forEach((i) => { const b = A.createBullet(); b.position.set(-i * 0.25, 0.5 + i * 0.22, i * 0.2); g.add(b); }); return g; } },
  lightning: { build() {
    const l = A.createLightning(V(1.5, 7, -1), V(0, 1.3, 0)); updaters.push(l.update);
    const h = A.createHero(); h.setMood('shocked');
    const g = new THREE.Group(); g.add(A.createTile().root, h.root, l.root);
    return g;
  }, front: true },
};

// A mini version of the reference composition, to judge everything at game scale.
entries.scene = { build() {
  const world = new THREE.Group(), g = new THREE.Group(), STEP = 1.78, COLS = 5, ROWS = 9;
  world.add(g); world.userData.subject = g;
  const safe = ['0,1', '1,1', '1,2', '2,2', '2,3', '3,3', '4,3', '4,2', '5,2', '5,1', '6,1', '7,1', '7,2', '8,2'];
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    const t = A.createTile(); if (safe.includes(`${r},${c}`) && r < 7) t.setState('safe');
    t.root.position.set((c - 2) * STEP, 0, -(r - 4) * STEP); g.add(t.root);
  }
  const bw = COLS * STEP + 0.4, z0 = 4 * STEP + 0.9;
  const s = A.createIsland({ width: bw, depth: 3, label: 'START' }); s.position.set(0, 0, z0 + 1.5); g.add(s);
  const f = A.createIsland({ width: bw, depth: 4, label: 'FINISH' }); f.position.set(0, 0, -z0 - 2); g.add(f);
  const hero = A.createHero(); hero.root.position.set(0.6, 0, z0 + 1.3); hero.root.rotation.y = Math.PI * 0.9; g.add(hero.root);
  const chest = A.createChest(); chest.setOpen(1); updaters.push(chest.update); chest.root.position.set(0, 0, -z0 - 2.6); chest.root.rotation.y = 0.25; g.add(chest.root);
  for (const sx of [-1, 1]) { const b = A.createBanner(); updaters.push(b.update); b.root.position.set(sx * 2.6, 0, -z0 - 2.6); g.add(b.root); }
  const pl = A.createRockPillar({ height: 3 }); pl.position.set(-bw / 2 - 1.3, 0.3, -z0 + 0.5); g.add(pl);
  const fl = A.createFlag(); updaters.push(fl.update); fl.root.position.copy(pl.position); g.add(fl.root);
  const pt = A.createRockPillar({ height: 3 }); pt.position.set(bw / 2 + 1.2, -1.2, -z0 + 3); g.add(pt);
  const tc = A.createTorch(); updaters.push(tc.update); tc.root.position.copy(pt.position); g.add(tc.root);
  const fi = A.createIsland({ width: 3.2, depth: 2.4, rockHeight: 2 }); fi.position.set(-bw / 2 - 1.4, 0.3, z0 + 0.6); g.add(fi);
  const p1 = A.createFriend('pink'), p2 = A.createFriend('yellow'); updaters.push(p1.update, p2.update);
  p1.root.position.set(-bw / 2 - 1.9, 0.3, z0 + 0.9); p2.root.position.set(-bw / 2 - 0.9, 0.3, z0 + 0.3);
  p1.root.rotation.y = p2.root.rotation.y = Math.PI; g.add(p1.root, p2.root);
  [[-14, 2, -16, 1.6], [-4, 5, -24, 1.4], [-16, -3, 2, 2], [8, -5, -18, 2.2], [13, -4, 6, 1.8]].forEach(([x, y, z, sc]) => { const c = A.createCloud({ scale: sc }); c.position.set(x, y, z); world.add(c); });
  return world;
}, dir: V(0.62, 0.55, 0.72), fit: 0.78 };

const nav = document.getElementById('nav');
if (q.get('nav') === '0') nav.style.display = 'none';
for (const n of ['all', ...Object.keys(entries)]) {
  const a = document.createElement('a'); a.textContent = n; a.href = n === 'all' ? '?' : `?focus=${n}`;
  if (n === (focus || 'all')) a.className = 'on';
  nav.appendChild(a);
}

const target = new THREE.Vector3();
function frame(box, dir, fit = 1) {
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  const vfov = THREE.MathUtils.degToRad(camera.fov) / 2;
  const hfov = Math.atan(Math.tan(vfov) * camera.aspect);
  const dist = (sphere.radius * fit) / Math.sin(Math.min(vfov, hfov));
  target.copy(sphere.center);
  camera.position.copy(target).addScaledVector(dir.clone().normalize(), dist);
  camera.lookAt(target);
  if (scene.fog) { scene.fog.near = Math.max(40, dist * 1.6); scene.fog.far = Math.max(120, dist * 4); } // keep the showcase subject out of the fog
}
const views = { front: V(-0.42, 0.3, -1), back: V(0.5, 0.5, 1), side: V(1, 0.35, 0.15), top: V(0.02, 1, 0.25), ref: V(0.62, 0.55, 0.72) };
let frameArgs;
if (focus && entries[focus]) {
  const e = entries[focus];
  const obj = e.build();
  scene.add(obj);
  obj.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(obj.userData.subject || obj);
  if (box.min.y < -1.2) box.min.y = -1.2; // don't let rock undersides dominate the framing
  frameArgs = [box, views[q.get('view')] || e.dir || (e.front ? views.front : views.back), (e.fit || 1.0) / (parseFloat(q.get('zoom')) || 1)];
} else {
  // overview grid
  const names = Object.keys(entries).filter((n) => n !== 'scene' && n !== 'hero1');
  const all = new THREE.Group();
  names.forEach((n, i) => {
    const o = entries[n].build();
    if (entries[n].front) o.rotation.y = Math.PI;
    o.position.set(((i % 4) - 1.5) * 13, 0, (Math.floor(i / 4) - 1.5) * 9);
    all.add(o);
  });
  scene.add(all);
  frameArgs = [new THREE.Box3().setFromObject(all), V(0.25, 0.75, 1), 0.72];
}
frame(...frameArgs);
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight); frame(...frameArgs);
});

const clock = new THREE.Clock();
const fixedT = q.has('t') ? parseFloat(q.get('t')) : null;
renderer.setAnimationLoop(() => {
  const t = fixedT ?? clock.getElapsedTime();
  for (const u of updaters) u(t);
  if (q.get('bloom') === '0') renderer.render(scene, camera); else composer.render();
});
window.__showcase = { scene, camera, renderer, A };
