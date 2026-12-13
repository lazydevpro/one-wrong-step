// One Wrong Step — 3D gameplay (three.js).
// The board here is generated locally as a stand-in; in the real game it is generated and
// stored encrypted onchain with FHE.randEuint* and each step is checked under encryption.
import * as THREE from 'three';
import { createRenderer, createSky, createLights, createComposer } from './look.js';
import * as S from './audio.js';
import * as A from './assets.js';
import { loadWeapons, makeWeapon } from './weapons.js';
import * as R from './rules.js';

const { COLS, ROWS } = R;
const TILE = 1.6, GAP = 0.16, STEP = TILE + GAP;
const TRAP_TYPES = ['lightning', 'spikes', 'cannon', 'gauntlet', 'bullets',
  'anvil', 'saw', 'bomb', 'boulder', 'axe', 'hammer', 'arrows'];
const TRAP_LABEL = {
  lightning: 'LIGHTNING!', spikes: 'SPEAR!', cannon: 'CANNON!', gauntlet: 'GAUNTLET!', bullets: 'BULLETS!',
  anvil: 'ANVIL!', saw: 'BUZZ SAW!', bomb: 'KABOOM!', boulder: 'BOULDER!', axe: 'PENDULUM!', hammer: 'BONK!', arrows: 'ARROWS!',
};
const GRAVITY = 20;

// GLB props (Fable's chest/glove + the weapon models) must be ready before the scene is built.
await Promise.all([A.preloadAssets?.(), loadWeapons()]);

// ---------- renderer / scene ----------
const renderer = createRenderer();
const scene = new THREE.Scene();
createSky(scene);
const { hemi, sun } = createLights(scene, renderer);
const BASE_HEMI = hemi.intensity, BASE_SUN = sun.intensity, BASE_EXPOSURE = renderer.toneMappingExposure;
// Effect light that lives in the scene from the start at intensity 0. Never add/remove lights mid-game: a changed
// light count recompiles every shader (the lightning trap used to freeze the page for seconds).
const fxLight = new THREE.PointLight(0xbfe4ff, 0, 14, 1.5);
scene.add(fxLight);
const camera = new THREE.PerspectiveCamera(52, innerWidth / innerHeight, 0.1, 900);
const { composer } = createComposer(renderer, scene, camera);
// Phones held upright get a front view down the bridge (start at the bottom, chest at the top) with a wider lens.
const isPortrait = () => camera.aspect < 0.85;
let camMode = 'auto'; // debug override: 'auto' | 'side' | 'front'
const frontView = () => camMode === 'front' || (camMode === 'auto' && isPortrait());
function fitCamera() {
  camera.aspect = innerWidth / innerHeight;
  camera.fov = frontView() ? 58 : 52;
  camera.updateProjectionMatrix();
  document.body.classList.toggle('portrait', isPortrait());
}
fitCamera();
addEventListener('resize', () => {
  fitCamera();
  renderer.setSize(innerWidth, innerHeight);
});

// ---------- layout ----------
const colX = (c) => (c - (COLS - 1) / 2) * STEP;
const rowZ = (r) => -r * STEP;
const START_D = 3.0, FINISH_D = 4.2;
const bridgeW = COLS * STEP - GAP;
const startZ = rowZ(0) + TILE / 2 + GAP + START_D / 2;
const finishZ = rowZ(ROWS - 1) - TILE / 2 - GAP - FINISH_D / 2;
const midZ = (startZ + finishZ) / 2;
sun.position.set(10, 20, midZ + 10);
sun.target.position.set(0, 0, midZ);

const updaters = []; // objects with update(t)
const track = (o) => { if (o && o.update) updaters.push(o); return o; };

const startIsland = A.createIsland({ width: bridgeW + 0.4, depth: START_D, label: 'START' });
startIsland.position.set(0, 0, startZ);
const finishIsland = A.createIsland({ width: bridgeW + 0.8, depth: FINISH_D, label: 'FINISH' });
finishIsland.position.set(0, 0, finishZ);
scene.add(startIsland, finishIsland);

// Friends cheering from a little island behind the start.
const friendsIsland = A.createIsland({ width: 3.0, depth: 2.2 });
friendsIsland.position.set(-bridgeW / 2 - 1.3, -0.35, startZ + 0.6);
scene.add(friendsIsland);
const friends = [A.createFriend('pink'), A.createFriend('yellow')];
friends[0].root.position.set(-bridgeW / 2 - 1.8, -0.35, startZ + 0.2);
friends[1].root.position.set(-bridgeW / 2 - 0.9, -0.35, startZ + 1.1);
// Friends face the camera (characters' front is -Z).
friends.forEach((f) => { f.setMood?.('happy'); f.root.scale.setScalar(1.6); f.root.rotation.y = Math.atan2(-10, -8); scene.add(f.root); track(f); });

// Flag on a rock pillar off the left edge of the bridge.
const flagPillar = A.createRockPillar({ height: 3 });
flagPillar.position.set(-bridgeW / 2 - 1.5, 0.6, rowZ(1.5));
const flag = track(A.createFlag());
flag.root.position.copy(flagPillar.position);
scene.add(flagPillar, flag.root);

// Finish dressing: crown banners, torch on a pillar, the treasure chest.
const banners = [A.createBanner(), A.createBanner()];
banners[0].root.position.set(-2.4, 0, finishZ - 1.1);
banners[1].root.position.set(2.4, 0, finishZ - 0.2);
banners.forEach((b) => { scene.add(b.root); track(b); });
const torchPillar = A.createRockPillar({ height: 3, width: 0.9 });
torchPillar.position.set(bridgeW / 2 + 0.95, -0.6, finishZ + 1.3);
const torch = track(A.createTorch());
torch.root.position.copy(torchPillar.position);
scene.add(torchPillar, torch.root);
const chest = A.createChest();
chest.root.position.set(0, 0, finishZ - 0.6);
scene.add(chest.root);

// Clouds drifting below and around the bridge.
const clouds = [];
// Kept below the bridge and far behind it so they frame the scene without covering the board.
const cloudSpots = [
  [-10, -7, 6, 2.4], [8, -9, 10, 2.8], [-14, -8, -12, 2.6], [14, -10, -18, 3], [-8, -11, -26, 3],
  [-26, 2, -34, 3], [-30, 6, -10, 2.6], [-22, -2, 14, 2.6], [4, -12, -4, 3.4], [-18, 8, -46, 3.2],
];
for (const [x, y, z, s] of cloudSpots) {
  const c = A.createCloud({ scale: s });
  c.position.set(x, y, z);
  c.userData.drift = 0.2 + Math.random() * 0.25;
  scene.add(c);
  clouds.push(c);
}

// ---------- tiles ----------
const tiles = [];
const hitToTile = new Map();
for (let r = 0; r < ROWS; r++) {
  tiles.push([]);
  for (let c = 0; c < COLS; c++) {
    const t = A.createTile();
    t.root.position.set(colX(c), 0, rowZ(r));
    t.r = r; t.c = c; t.state = 'hidden'; t.home = t.root.position.clone();
    scene.add(t.root);
    tiles[r].push(t);
    hitToTile.set(t.hit, t);
  }
}
const allTiles = tiles.flat();
const finishTarget = { finish: true, hit: finishIsland };
const paint = (t, state, pulse = 0) => { t.state = state; t.setState(state, pulse); };

// ---------- hero ----------
const hero = A.createHero();
const HERO_SCALE = 1.8; // reference hero stands ~1.8 tiles tall
hero.root.scale.setScalar(HERO_SCALE);
scene.add(hero.root);
track(hero);
const HERO_H = new THREE.Box3().setFromObject(hero.root).getSize(new THREE.Vector3()).y;

// ---------- tween / effects ----------
// ---------- Detective clues ----------
// Detective mode: before each row the player privately learns how many traps sit in the next row next to the hero
// (columns c-1..c+1, clipped at the edges). Onchain the contract counts them under FHE and only the player can
// decrypt the number; practice uses rules.hintFor on the local board. Shown as a badge floating over the hero's
// tile plus an outline around the next-row tiles it counts, coloured by how dangerous that stretch is.
const CLUE_COLORS = ['#2fbf71', '#f5c02e', '#ff8a3d', '#e5484d']; // share of the window trapped: none … all
const clueColor = (n, width) => (n === null ? '#8a96aa' : CLUE_COLORS[n === 0 ? 0 : n >= width ? 3 : n / width <= 0.34 ? 1 : 2]);
const clueCanvas = document.createElement('canvas');
clueCanvas.width = clueCanvas.height = 256;
const clueTex = new THREE.CanvasTexture(clueCanvas);
clueTex.colorSpace = THREE.SRGBColorSpace;
const clueBadge = new THREE.Sprite(new THREE.SpriteMaterial({ map: clueTex, depthTest: false, depthWrite: false, fog: false }));
clueBadge.renderOrder = 10;
clueBadge.scale.setScalar(1.4);
clueBadge.visible = false;
const bandCanvas = document.createElement('canvas');
const bandTex = new THREE.CanvasTexture(bandCanvas);
bandTex.colorSpace = THREE.SRGBColorSpace;
const clueBand = new THREE.Mesh(
  new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
  new THREE.MeshBasicMaterial({ map: bandTex, transparent: true, depthWrite: false, fog: false }),
);
clueBand.renderOrder = 3;
clueBand.visible = false;
scene.add(clueBadge, clueBand);
let clueJob = 0;

function drawClueBadge(n, color) {
  const g = clueCanvas.getContext('2d'), W = 256;
  g.clearRect(0, 0, W, W);
  g.beginPath(); g.arc(W / 2, W / 2 - 6, 96, 0, Math.PI * 2);
  g.fillStyle = '#1b2440'; g.fill();
  g.beginPath(); g.arc(W / 2, W / 2 - 12, 92, 0, Math.PI * 2);
  g.fillStyle = color; g.fill();
  g.lineWidth = 10; g.strokeStyle = '#fff'; g.stroke();
  g.font = '400 128px "Lilita One", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.lineWidth = 14; g.strokeStyle = 'rgba(27,36,64,.75)'; g.lineJoin = 'round';
  const txt = n === null ? '?' : String(n);
  g.strokeText(txt, W / 2, W / 2 - 4); g.fillStyle = '#fff'; g.fillText(txt, W / 2, W / 2 - 4);
  // Little magnifier: this is a clue, not a result.
  g.save(); g.translate(W / 2 + 70, W / 2 + 62);
  g.beginPath(); g.arc(0, 0, 30, 0, Math.PI * 2); g.fillStyle = '#fff'; g.fill();
  g.lineWidth = 7; g.strokeStyle = '#1b2440';
  g.beginPath(); g.arc(-3, -3, 12, 0, Math.PI * 2); g.stroke();
  g.lineCap = 'round'; g.beginPath(); g.moveTo(6, 6); g.lineTo(16, 16); g.stroke();
  g.restore();
  clueTex.needsUpdate = true;
}

function drawClueBand(width, color) {
  const px = 128, w = Math.round(px * (width * STEP - GAP) / TILE), h = px;
  bandCanvas.width = w; bandCanvas.height = h;
  const g = bandCanvas.getContext('2d');
  g.clearRect(0, 0, w, h);
  g.fillStyle = color; g.globalAlpha = 0.16;
  g.beginPath(); g.roundRect(6, 6, w - 12, h - 12, 18); g.fill();
  g.globalAlpha = 1; g.lineWidth = 9; g.strokeStyle = color; g.setLineDash([22, 12]);
  g.beginPath(); g.roundRect(8, 8, w - 16, h - 16, 18); g.stroke();
  bandTex.needsUpdate = true;
}

/**
 * Show a clue about `row` centred on column `col` (the hero stands there, or on the start island for row 0).
 * `n` is the trap count, or a promise of it (onchain decryption); a pending clue shows "?" until it lands.
 */
function showClue(row, col, n) {
  const job = ++clueJob;
  const lo = Math.max(0, col - 1), hi = Math.min(COLS - 1, col + 1), width = hi - lo + 1;
  const draw = (v) => {
    if (job !== clueJob) return;
    const color = clueColor(v, width);
    drawClueBadge(v, color);
    drawClueBand(width, color);
    clueBand.scale.set(width * STEP - GAP, 1, TILE);
    clueBand.position.set((colX(lo) + colX(hi)) / 2, 0.03, rowZ(row));
    const z = row === 0 ? startZ - 0.2 : rowZ(row - 1);
    clueBadge.position.set(colX(col), HERO_H + 0.75, z);
    clueBadge.visible = clueBand.visible = true;
  };
  if (typeof n?.then !== 'function') { draw(n); return; }
  draw(null);
  n.then((v) => {
    if (job !== clueJob || !state.alive || state.done) return;
    if (v === null || v === undefined) return hideClue();
    draw(v.n);
    state.clues.push({ r: v.row, c: v.col, n: v.n });
    S.sfx.peek();
    if (!state.busy) updateHud(clueText(v.n, width));
  }, () => { if (job === clueJob) { drawClueBadge(null, '#8a96aa'); updateHud('CLUE UNAVAILABLE<br>(DECRYPTION FAILED)'); } });
}
const hideClue = () => { clueJob++; clueBadge.visible = clueBand.visible = false; };
const clueText = (n, width) => (n === 0
  ? `CLUE: NO TRAPS IN THE ${width}<br>TILES AHEAD OF YOU`
  : `CLUE: ${n} TRAP${n > 1 ? 'S' : ''} AMONG THE ${width}<br>TILES AHEAD OF YOU`);
/** Practice: the clue for `row` around `col`, straight from the local board. */
function practiceClue(row, col) {
  const n = R.hintFor(board.masks[row], col);
  state.clues.push({ r: row, c: col, n });
  showClue(row, col, n);
  if (row === 0) updateHud(clueText(n, 3)); // opening clue (the hero starts in the middle)
  return n;
}

const tweens = [];
// A tween chained with `await` starts one frame late; `carry` hands it the previous tween's
// overflow so long sequences don't drift (and feel snappier).
let carry = 0;
const tween = (dur, fn) => new Promise((res) => tweens.push({ t: carry, dur, fn, res }));
const wait = (s) => tween(s, () => {});
const temp = [];
const addTemp = (o) => { scene.add(o); temp.push(o); return o; };
const tempUpdaters = []; // {update(t, dt)}
const particles = [];
const ease = {
  in: (k) => k * k * k,
  out: (k) => 1 - (1 - k) ** 3,
  inOut: (k) => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2),
  back: (k) => 1 + 2.7 * (k - 1) ** 3 + 1.7 * (k - 1) ** 2, // overshoot
};

// Camera shake + hit-stop: the two cheapest ways to make an impact feel heavy.
let shakeAmt = 0, freeze = 0;
const shake = (a) => { shakeAmt = Math.max(shakeAmt, a); };
// Cinematic tempo (separate from the debug timeScale): deaths play like a cut scene. The world runs a little
// slower, every hit drops into bullet time for a moment, then eases back.
const cine = { base: 1, target: 1, dip: 0, dipLen: 1, used: false };
const cinematic = (on) => { cine.target = on ? 0.8 : 1; cine.used = false; };
const bulletTime = (s = 0.95) => { if (s > cine.dip) { cine.dip = s; cine.dipLen = s; } };
const hitStop = (s) => {
  freeze = Math.max(freeze, s);
  if (cine.target < 1 && !cine.used) { cine.used = true; bulletTime(); } // the first hit of a death sequence
};

// Particles: one generic system for dust, smoke, sparks, fireballs, coins and confetti.
const GEO = {
  puff: new THREE.IcosahedronGeometry(1, 1),
  spark: new THREE.BoxGeometry(1, 1, 1),
  chip: new THREE.PlaneGeometry(1, 1.8),
  coin: new THREE.CylinderGeometry(1, 1, 0.25, 14),
  star: (() => {
    const s = new THREE.Shape();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 ? 0.45 : 1, a = (i / 10) * Math.PI * 2 + Math.PI / 2;
      s[i ? 'lineTo' : 'moveTo'](Math.cos(a) * r, Math.sin(a) * r);
    }
    return new THREE.ExtrudeGeometry(s, { depth: 0.35, bevelEnabled: false }).center();
  })(),
};
function emit(n, o) {
  for (let i = 0; i < n; i++) {
    const mat = new THREE.MeshStandardMaterial({
      color: Array.isArray(o.color) ? o.color[i % o.color.length] : o.color ?? 0xffffff,
      emissive: o.emissive ?? 0x000000, emissiveIntensity: o.emissiveIntensity ?? 1,
      roughness: o.roughness ?? 0.9, metalness: o.metalness ?? 0,
      transparent: o.fade !== false, opacity: o.opacity ?? 1, depthWrite: o.fade === false,
      side: THREE.DoubleSide,
    });
    const m = new THREE.Mesh(o.geo ?? GEO.puff, mat);
    m.position.copy(o.pos);
    if (o.jitter) m.position.add(new THREE.Vector3((Math.random() - 0.5) * o.jitter, Math.random() * o.jitter * 0.3, (Math.random() - 0.5) * o.jitter));
    const size = (o.size ?? 0.2) * (0.7 + Math.random() * 0.6);
    m.scale.setScalar(size);
    m.castShadow = !!o.shadow;
    scene.add(m);
    let v;
    if (o.ring) { // radial burst in the XZ plane
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.3;
      v = new THREE.Vector3(Math.cos(a), 0, Math.sin(a)).multiplyScalar(o.speed ?? 3);
      v.y = (o.up ?? 0.6) * (0.6 + Math.random() * 0.8);
    } else {
      v = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize()
        .multiplyScalar((o.speed ?? 3) * (0.4 + Math.random() * 0.6));
      v.y += o.up ?? 0;
    }
    if (o.dir) v.add(o.dir);
    const life = (o.life ?? 0.8) * (0.7 + Math.random() * 0.6);
    particles.push({
      m, v, life, max: life, size, baseOpacity: o.opacity ?? 1,
      gravity: o.gravity ?? 0, drag: o.drag ?? 0.9, grow: o.grow ?? 0, fade: o.fade !== false,
      spin: o.spin ? new THREE.Vector3(Math.random(), Math.random(), Math.random()).multiplyScalar(o.spin) : null,
      stretch: !!o.stretch,
    });
  }
}
const fx = {
  dust: (pos, n = 10, s = 1) => emit(n, { pos, ring: true, speed: 2.6 * s, up: 0.8, size: 0.28 * s, grow: 1.6, life: 0.7, drag: 0.86, color: [0xf6efe4, 0xe9dccb], opacity: 0.85 }),
  smoke: (pos, n = 10, s = 1) => emit(n, { pos, jitter: 0.6 * s, speed: 1.2 * s, up: 1.6 * s, size: 0.45 * s, grow: 1.8, life: 1.3, drag: 0.93, color: [0x5b5f66, 0x7a7e85, 0x3f4247], opacity: 0.8 }),
  sparks: (pos, n = 16, s = 1, dir) => emit(n, { pos, dir, speed: 7 * s, up: 2, size: 0.07, life: 0.4, gravity: 14, drag: 0.97, color: 0xffe08a, emissive: 0xffb02e, emissiveIntensity: 4, stretch: true }),
  stars: (pos, n = 7) => emit(n, { geo: GEO.star, pos, ring: true, speed: 2.4, up: 3.5, size: 0.22, life: 0.9, gravity: 6, drag: 0.95, spin: 9, color: 0xffd23a, emissive: 0xffb81c, emissiveIntensity: 1.8 }),
  coins: (pos, n = 24) => emit(n, { geo: GEO.coin, pos, speed: 3, up: 7, size: 0.16, life: 2, gravity: 14, drag: 0.99, spin: 12, fade: false, color: 0xffcf3a, emissive: 0xc98a00, emissiveIntensity: 0.6, metalness: 0.8, roughness: 0.25, shadow: true }),
  fireball(pos, s = 1) {
    emit(1, { pos, speed: 0, size: 0.5 * s, grow: 3.2, life: 0.28, color: 0xfff1b8, emissive: 0xffc04d, emissiveIntensity: 2.2, opacity: 0.9 });
    emit(9, { pos, jitter: 0.8, speed: 4 * s, up: 1.5, size: 0.55 * s, grow: 2.2, life: 0.5, drag: 0.85, color: 0xff9a3c, emissive: 0xff6a1a, emissiveIntensity: 1.8 });
  },
};

// Brief scale "punch" so every hit visibly lands on the character.
const punch = (sx, sy, dur = 0.18) => tween(dur, (k) => {
  const q = Math.sin(Math.PI * k) * (1 - k * 0.3);
  hero.body.scale.set(1 + (sx - 1) * q, 1 + (sy - 1) * q, 1 + (sx - 1) * q);
});
function impact(pos, { shakeBy = 0.35, stop = 0.08, dust = 0, sparks = 0, stars = false } = {}) {
  shake(shakeBy); hitStop(stop);
  if (dust) fx.dust(pos, dust);
  if (sparks) fx.sparks(pos, sparks);
  if (stars) fx.stars(pos.clone().add(new THREE.Vector3(0, 0.6, 0)));
  snapSoon();
}

// ---------- share card: grab the rendered frame right after the hit lands ----------
// The grab happens in the render loop straight after composer.render(), so no preserveDrawingBuffer is needed.
const shot = { armed: false, pending: false, grab: false, has: false, delay: 0.12, frame: document.createElement('canvas'), focus: new THREE.Vector3(), cx: 0.5, cy: 0.5 };
function snapSoon(delay = shot.delay) {
  if (!shot.armed) return;
  shot.armed = false; shot.pending = true;
  camUi.finder.classList.add('on'); // frame it…
  wait(delay).then(() => { shot.grab = true; }); // sim time, so hit-stop and slow-mo are respected
}
// …then the shutter: a white flash + click. Both are DOM/audio only, so they never end up in the grabbed frame.
const camUi = { finder: document.getElementById('viewfinder'), flash: document.getElementById('flash') };
function cameraFlash() {
  camUi.finder.classList.remove('on');
  camUi.flash.classList.remove('on'); void camUi.flash.offsetWidth; camUi.flash.classList.add('on');
  S.sfx.shutter();
}
function grabFrame() {
  shot.grab = false; shot.pending = false;
  const src = renderer.domElement;
  shot.frame.width = src.width; shot.frame.height = src.height;
  shot.frame.getContext('2d').drawImage(src, 0, 0);
  const p = shot.focus.clone().project(camera);
  shot.cx = THREE.MathUtils.clamp((p.x + 1) / 2, 0, 1);
  shot.cy = THREE.MathUtils.clamp((1 - p.y) / 2, 0, 1);
  shot.has = true;
  cameraFlash();
}

// ---------- state + UI ----------
let board, state;
const $ = (id) => document.getElementById(id);
const ui = {
  row: $('row'), mult: $('mult'), status: $('status'), cashout: $('cashout'), peek: $('peek'), trapPill: $('trapPill'),
  overlay: $('overlay'), ovText: $('ovText'), verify: $('verify'), retry: $('retry'),
};

// Practice board: same rules as the contract (chain/contracts/OneWrongStep.sol), from rules.js: each row is a
// 5-bit trap mask, p = 25% per tile on rows 1-4 and 50% after, never all five; any tile of the next row may be chosen.
const randomTrap = () => TRAP_TYPES[Math.floor(Math.random() * TRAP_TYPES.length)];
function makeBoard() {
  const masks = R.makeBoardMasks();
  const traps = masks.map((mask) => Array.from({ length: COLS }, (_, c) => (R.isTrap(mask, c) ? randomTrap() : null)));
  return { masks, traps };
}

// ---------- onchain mode (Sepolia) ----------
let MODE = 'practice';
// Game rules on top of the mode: 'classic' (pure nerve) or 'detective' (private FHE clues, lower multipliers).
let GAME = (() => { try { return localStorage.getItem('ows_game') === 'detective' ? 'detective' : 'classic'; } catch { return 'classic'; } })();
const detective = () => GAME === 'detective';
let menuOpen = !new URLSearchParams(location.search).has('debug'); // start menu up until a mode is picked
let chainApi = null; // ./chain.js, loaded lazily so practice mode never depends on web3
let chainGameId = 0n;
// Blocking chain work (connect, faucet, start round, cash out…) shows a centered loading card; in-round waits
// use the top-center status banner instead, so the board and the decrypt animation stay visible.
const busyUi = { root: $('busy'), text: $('busyText'), on: false };
const setBusy = (on, msg) => { busyUi.on = on; busyUi.root.hidden = !on; if (msg) busyUi.text.textContent = msg; };
const stage = (msg) => { if (busyUi.on) busyUi.text.textContent = String(msg); updateHud(String(msg).toUpperCase()); };
const errText = (e) => {
  const m = e?.shortMessage || e?.reason || e?.info?.error?.message || e?.message || String(e);
  return /reject|denied|ACTION_REJECTED/i.test(m) ? 'TRANSACTION CANCELLED' : m.slice(0, 140);
};

function reset() {
  board = makeBoard();
  state = { row: -1, col: 2, alive: true, busy: false, done: false, mult: 1, peeks: 1, peeking: false, started: MODE === 'practice' && !menuOpen, path: [], pendingTile: null, clues: [] };
  hideClue();
  tweens.length = 0; // stale death/win sequences never resume
  hemi.intensity = BASE_HEMI;
  renderer.toneMappingExposure = BASE_EXPOSURE; sun.intensity = BASE_SUN;
  fxLight.intensity = 0;
  shakeAmt = 0; freeze = 0;
  S.music.setLevel(0);
  S.music.start();
  deathCam.on = false;
  skipDeath = null;
  cine.target = cine.base = 1; cine.dip = 0;
  lastResult = null; shot.armed = false; shot.pending = false; shot.grab = false;
  ui.overlay.classList.remove('landed', 'loading', 'verified');
  camUi.finder.classList.remove('on');
  for (const t of allTiles) { paint(t, 'hidden'); t.root.position.copy(t.home); t.root.rotation.set(0, 0, 0); t.root.scale.setScalar(1); }
  introJob++; // cancel a rise still running
  for (const t of allTiles) t.root.visible = !!state.started && NO_INTRO;
  for (const o of temp.splice(0)) o.removeFromParent(); // includes arrows stuck in the hero
  tempUpdaters.length = 0;
  for (const p of particles.splice(0)) scene.remove(p.m);
  hero.root.position.set(colX(2), 0, startZ - 0.2);
  hero.root.rotation.set(0, 0, 0);
  hero.root.scale.setScalar(HERO_SCALE);
  hero.body.scale.set(1, 1, 1);
  hero.body.rotation.set(0, 0, 0);
  hero.setCharred(false);
  hero.setMood('idle');
  hero.root.visible = true;
  chest.setOpen(0);
  ui.overlay.style.display = 'none';
  document.body.classList.remove('result');
  ui.trapPill.classList.remove('show');
  setVerify('Verify');
  ui.verify.disabled = false;
  chainGameId = 0n;
  revealProof = null;
  syncWalletUi();
  updateHud(state.started ? 'TRAPS ARE EVERYWHERE!<br>CAN YOU MAKE IT?' : 'STAKE CUSDT<br>TO START A ROUND');
  if (state.started) riseTiles().then(() => { if (MODE === 'practice' && detective() && state.row < 0 && state.alive) practiceClue(0, R.START_COL); });
}

// ---------- intro: the board rises out of the clouds when a round starts ----------
const NO_INTRO = new URLSearchParams(location.search).has('debug'); // the debug gallery needs the board right away
let introJob = 0;
async function riseTiles() {
  if (NO_INTRO) { for (const t of allTiles) t.root.visible = true; return; }
  hideClue(); // tiles are moving: the clue comes back once they have landed
  const job = ++introJob, st = state;
  st.intro = true;
  const DEPTH = 7, D = 0.62; // fall depth below the bridge, rise time per tile
  const jit = allTiles.map(() => Math.random());
  const delayOf = (t, i) => t.r * 0.085 + Math.abs(t.c - 2) * 0.045 + jit[i] * 0.06; // front rows first, centre out
  const total = Math.max(...allTiles.map(delayOf)) + D;
  for (const t of allTiles) { t.root.visible = false; t.root.position.y = t.home.y - DEPTH; }
  S.sfx.rise(total);
  await tween(total, (k) => {
    const time = k * total;
    allTiles.forEach((t, i) => {
      const q = THREE.MathUtils.clamp((time - delayOf(t, i)) / D, 0, 1);
      const wob = 1 - ease.out(q);
      t.root.visible = q > 0;
      t.root.position.y = t.home.y - DEPTH * (1 - ease.back(q));
      t.root.rotation.set(wob * (jit[i] - 0.5) * 1.3, wob * (jit[i] - 0.5) * 0.6, wob * (0.5 - jit[i]) * 0.9);
    });
  });
  if (job !== introJob) return;
  for (const t of allTiles) { t.root.position.copy(t.home); t.root.rotation.set(0, 0, 0); t.root.visible = true; }
  await wait(0.12);
  // Then the tiles you can pick light up blue one by one with a little pop.
  st.intro = false;
  const next = validTargets().filter((t) => t.root);
  st.intro = true;
  await Promise.all(next.map((t, i) => wait(i * 0.07).then(() => {
    if (job !== introJob) return;
    S.sfx.blip();
    return tween(0.32, (k) => {
      t.setState(k < 0.45 ? 'hover' : 'valid', k < 0.45 ? 1 : 0.55 + 0.45 * (1 - k));
      t.root.scale.setScalar(1 + Math.sin(Math.PI * Math.min(1, k * 1.6)) * 0.1);
      t.root.position.y = t.home.y + Math.sin(Math.PI * Math.min(1, k * 1.6)) * 0.12;
    });
  })));
  if (job !== introJob) return;
  for (const t of next) { t.root.scale.setScalar(1); t.root.position.copy(t.home); }
  st.intro = false;
}

function updateHud(msg) {
  ui.row.innerHTML = `Row <b>${Math.max(0, state.row + 1)}</b> / ${ROWS}`;
  ui.mult.innerHTML = `Multiplier <b>${state.mult.toFixed(2)}x</b>`;
  const off = state.busy || !state.alive || state.done || !state.started || !!state.pendingTile;
  // Onchain, clearing row 9 already paid out automatically, so there is nothing left to cash out.
  ui.cashout.disabled = off || state.row < 0 || (MODE === 'chain' && state.row === ROWS - 1);
  ui.peek.disabled = off || state.peeks < 1 || state.row >= ROWS - 1;
  ui.peek.textContent = state.peeking ? 'Cancel peek' : `Scout peek (${state.peeks})`;
  if (msg) {
    ui.status.innerHTML = msg;
    ui.status.classList.toggle('wait', /(…|\.\.\.)\s*$/.test(msg)); // spinner while waiting on the chain
  }
}

function showTrapPill(text) {
  ui.trapPill.textContent = text;
  ui.trapPill.classList.add('show');
}

function validTargets() {
  if (!state.alive || state.busy || state.done || !state.started || state.intro) return [];
  if (state.pendingTile) return state.peeking ? [] : [state.pendingTile];
  if (state.row === ROWS - 1) return state.peeking ? [] : [finishTarget];
  return tiles[state.row + 1].filter((t) => !(state.peeking && t.state !== 'hidden'));
}

// ---------- movement ----------
const faceAngle = (dx, dz) => Math.atan2(-dx, -dz); // characters face -Z
let targetYaw = 0;

async function hop(to) {
  const from = hero.root.position.clone();
  targetYaw = faceAngle(to.x - from.x, to.z - from.z);
  // Anticipation: crouch and lean back.
  await tween(0.13, (k) => {
    const e = ease.out(k);
    hero.body.scale.set(1 + 0.16 * e, 1 - 0.22 * e, 1 + 0.16 * e);
    hero.body.rotation.x = 0.12 * e;
  });
  fx.dust(from.clone(), 6, 0.6);
  S.sfx.hop();
  // Jump: stretch on the way up, lean into the hop, ease back to round at the apex.
  await tween(0.42, (k) => {
    hero.root.position.lerpVectors(from, to, ease.inOut(k));
    hero.root.position.y = Math.sin(Math.PI * k) * 1.25;
    const s = Math.cos(Math.PI * k); // +1 rising, -1 falling
    hero.body.scale.set(1 - 0.1 * Math.abs(s), 1 + 0.16 * Math.abs(s), 1 - 0.1 * Math.abs(s));
    hero.body.rotation.x = -0.18 * s;
  });
  hero.root.position.copy(to);
  fx.dust(to.clone(), 9, 0.8);
  S.sfx.land();
  shake(0.05);
  // Land: squash, then a small springy overshoot.
  await tween(0.24, (k) => {
    const q = Math.sin(Math.PI * Math.min(1, k * 1.6)) * (k < 0.62 ? 1 : 0);
    const o = k >= 0.62 ? Math.sin(Math.PI * (k - 0.62) / 0.38) * 0.35 : 0;
    hero.body.scale.set(1 + 0.22 * q - 0.06 * o, 1 - 0.28 * q + 0.08 * o, 1 + 0.22 * q - 0.06 * o);
    hero.body.rotation.x *= 0.8;
  });
  hero.body.scale.set(1, 1, 1);
  hero.body.rotation.x = 0;
}

// "Decrypting" suspense: a short tremble, a calm wait for the onchain (FHE check + KMS decryption) result, then a
// final drum-roll right before the reveal. Practice mode passes a fixed duration instead of a promise, so its
// timing is exact (debug captures rely on it).
async function suspense(t, promise) {
  // The tile trembles for exactly as long as the result takes: it starts on landing and stops the moment the
  // decryption is in (no extra shake afterwards). Practice uses a fixed short wait.
  let age = 0, settled = false;
  const shakeFor = (dur) => tween(dur, (k, dt) => {
    age += dt;
    const s = age / 0.55;
    t.root.position.x = t.home.x + Math.sin(s * 35) * 0.04;
    t.setState('valid', 0.6 + 0.4 * Math.sin(s * 10));
    hero.body.scale.x = 1 + Math.sin(s * 45) * 0.03;
  });
  const roll = S.sfx.tension(typeof promise === 'number' ? promise : null);
  S.music.muffle(true);
  if (typeof promise === 'number') {
    await shakeFor(promise);
    promise = null;
  } else {
    promise.then(() => { settled = true; }, () => { settled = true; });
    while (!settled) await shakeFor(0.05); // checked every ~3 frames
  }
  roll.stop();
  S.music.muffle(false);
  t.root.position.copy(t.home);
  hero.body.scale.set(1, 1, 1);
  return promise;
}

async function stepTo(target) {
  state.busy = true; updateHud('HOP!');
  hideClue();
  if (target === finishTarget) {
    await hop(new THREE.Vector3(-1.9, 0, finishZ + 0.5)); // beside the chest, not in front of it
    return win();
  }
  const t = target;
  const from = hero.root.position.clone();
  // A step already recorded onchain whose result never got applied: just fetch + apply it again.
  const retrying = t === state.pendingTile;
  state.pendingTile = null;
  // Onchain: send the step now (wallet prompt) while the hero hops onto the tile.
  const result = MODE !== 'chain' ? null
    : retrying ? chainApi.resolvePending(chainGameId, stage) : chainApi.step(chainGameId, t.c, stage);
  result?.catch(() => {}); // handled below, after the hop
  if (!retrying) await hop(new THREE.Vector3(colX(t.c), 0, rowZ(t.r)));
  updateHud('DECRYPTING TILE…');
  let trap, nextClue = null;
  if (result) {
    try {
      const res = await suspense(t, result);
      nextClue = res.clue ?? null;
      trap = res.trap ? randomTrap() : null; // which trap animation is cosmetic; trap vs safe is onchain
      if (!res.trap) state.mult = res.game.multiplier;
    } catch (e) {
      state.busy = false;
      if (retrying || e.stepSent) { // the step is onchain; only its result is missing — stay on the tile
        state.pendingTile = t;
        updateHud(`${errText(e)}<br>CLICK YOUR TILE TO REVEAL THE RESULT`);
        return;
      }
      await hop(from); // step never happened onchain: hop back
      updateHud(`${errText(e)}<br>PICK A TILE TO TRY AGAIN`);
      return;
    }
  } else {
    await suspense(t, 0.75);
    trap = board.traps[t.r][t.c];
    if (!trap) state.mult = R.multiplierAfter(t.r + 1, GAME); // integer bps math, identical to the contract
  }
  state.path.push({ r: t.r, c: t.c, trap: !!trap });
  if (trap) return die(trap, t);
  paint(t, 'safe');
  S.sfx.safe();
  S.music.setLevel(t.r >= 4 ? 2 : 1);
  state.row = t.r; state.col = t.c;
  state.busy = false;
  if (t.r === ROWS - 1) return updateHud('LAST ROW CLEARED!<br>GRAB THE TREASURE!');
  if (detective() && MODE === 'practice') {
    const width = Math.min(COLS - 1, t.c + 1) - Math.max(0, t.c - 1) + 1;
    return updateHud(`SAFE! ${clueText(practiceClue(t.r + 1, t.c), width)}`);
  }
  if (nextClue) { showClue(t.r + 1, t.c, nextClue); return updateHud('SAFE! DECRYPTING YOUR<br>PRIVATE CLUE…'); }
  updateHud('SAFE! KEEP GOING<br>OR CASH OUT');
}

// ---------- traps ----------
// Ragdoll-ish launch: spin, squash-stretch along the velocity and a puff trail.
function fly(v, spin = 8, dur = 1.8, { smoke = false, goo: wounds = null } = {}) {
  const pos = hero.root.position;
  const vel = v.clone();
  const axis = new THREE.Vector3(Math.random() - 0.5, 0.3, Math.random() - 0.5).normalize();
  let trail = 0;
  S.sfx.slideUp();
  return tween(dur, (k, dt) => {
    vel.y -= GRAVITY * dt;
    pos.addScaledVector(vel, dt);
    hero.root.rotateOnAxis(axis, spin * dt * (1 - k * 0.4));
    const sp = Math.min(1, vel.length() / 14);
    hero.body.scale.set(1 - 0.12 * sp, 1 + 0.2 * sp, 1 - 0.12 * sp);
    if (wounds && (trail -= dt) <= 0 && k < 0.7) {
      trail = 0.035;
      const w = wounds[Math.floor(Math.random() * wounds.length)];
      goo(w ? w.getWorldPosition(new THREE.Vector3()) : heroMid(), 1, { speed: 0.4, size: 0.08, life: 0.6 });
    } else if (!wounds && (trail -= dt) <= 0 && k < 0.7) {
      trail = 0.045;
      emit(1, smoke
        ? { pos: pos.clone().add(new THREE.Vector3(0, HERO_H * 0.4, 0)), speed: 0.3, up: 0.8, size: 0.32, grow: 1.6, life: 0.7, color: 0x4a4d52, opacity: 0.7 }
        : { pos: pos.clone().add(new THREE.Vector3(0, HERO_H * 0.4, 0)), speed: 0.2, size: 0.2, grow: 1.2, life: 0.4, color: 0xffffff, opacity: 0.55 });
    }
  });
}
const lerpX = (obj, fromX, toX, dur, e = (k) => k) => tween(dur, (k) => { obj.position.x = THREE.MathUtils.lerp(fromX, toX, e(k)); });
const flash = (dur = 0.35, peak = 4) => tween(dur, (k) => { hemi.intensity = BASE_HEMI + peak * (1 - k); });
const popIn = (obj, dur = 0.22) => tween(dur, (k) => obj.scale.setScalar(Math.max(0.001, ease.back(k))));
const heroMid = () => hero.root.position.clone().add(new THREE.Vector3(0, HERO_H * 0.5, 0));
const tileBump = (t, depth = 0.18) => tween(0.3, (k) => { t.root.position.y = t.home.y - Math.sin(Math.PI * k) * depth * (1 - k); });

// Flattened like a cartoon pancake; stays on the tile while dizzy stars circle.
async function pancake(t, { sx = 1.55, sy = 0.14 } = {}) {
  hero.body.scale.set(sx, sy, sx);
  const ring = new THREE.Group();
  ring.position.copy(hero.root.position).add(new THREE.Vector3(0, 0.55, 0));
  for (let i = 0; i < 4; i++) {
    const s = new THREE.Mesh(GEO.star, new THREE.MeshStandardMaterial({ color: 0xffd23a, emissive: 0xffb81c, emissiveIntensity: 1.6 }));
    s.scale.setScalar(0.2);
    s.position.set(Math.cos((i / 4) * Math.PI * 2) * 0.8, 0, Math.sin((i / 4) * Math.PI * 2) * 0.8);
    ring.add(s);
  }
  addTemp(ring);
  tempUpdaters.push({ update: (_, dt) => { ring.rotation.y += dt * 5; ring.children.forEach((s) => { s.rotation.y += dt * 6; }); } });
  if (t) tileBump(t, 0.12);
  S.sfx.dizzy();
  await tween(1.0, (k) => { // jelly wobble while flat
    const w = Math.sin(k * 26) * 0.12 * (1 - k);
    hero.body.scale.set(sx + w, sy, sx - w);
  });
  return 'keep';
}

// ---------- slice (buzz saw + pendulum) ----------
// Cuts the jelly hero in two at the waist with clipping planes: the top half tumbles away trailing goo, the
// legs stay standing with a green goo cross-section and a single cartoon bone poking out.
renderer.localClippingEnabled = true;
const CUT_Y = 0.52; // body-local: just above the legs, below the face
const CUT_R = hero.R(CUT_Y);
hero.body.children[0].userData.slice = 'clip'; // only the torso is actually cut
for (const a of hero.arms) a.traverse((o) => { o.userData.slice = 'top'; }); // arms go with the top half
const gooMat = new THREE.MeshStandardMaterial({ color: 0x84e83f, emissive: 0x2f8a10, emissiveIntensity: 0.6, roughness: 0.2 });
const boneMat = new THREE.MeshStandardMaterial({ color: 0xfbf4e2, emissive: 0x3a3020, emissiveIntensity: 0.2, roughness: 0.5 });
const puddleMat = new THREE.MeshStandardMaterial({
  color: 0x6fd52f, emissive: 0x2a7d0c, emissiveIntensity: 0.45, roughness: 0.12,
  polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
});
const SLICE_GEO = {
  cap: new THREE.SphereGeometry(1, 28, 12),
  shaft: new THREE.CylinderGeometry(0.06, 0.068, 0.46, 12).translate(0, 0.23, 0),
  knob: new THREE.SphereGeometry(0.085, 14, 10),
};
const mesh = (geo, mat, x = 0, y = 0, z = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); return m; };
const goo = (pos, n, o = {}) => emit(n, {
  pos, color: [0x84e83f, 0x6bd52c, 0xa8f46c], emissive: 0x2f8a10, emissiveIntensity: 0.5, roughness: 0.2,
  fade: false, size: 0.09, grow: -0.7, life: 0.75, gravity: 16, drag: 0.98, speed: 2.5, ...o,
});
const clipMat = (m, plane) => {
  const c = m.clone();
  c.onBeforeCompile = m.onBeforeCompile; // the jelly shader hook isn't copied by clone()
  c.clippingPlanes = [plane];
  c.clipShadows = true;
  return c;
};

// Goo that flows over a tile like spilled liquid: a sheet spreads across the top, runs roll over the edges and
// down the sides, and drops bead at their tips and fall into the void like a leaky tap (until the next reset).
const TILE_HALF = 0.77; // half the tile's width (assets.js TILE_W / 2); the tile top sits at local y = 0
const SPILL_GEO = {
  sheet: (() => { // rounded square with a slightly wobbly edge
    const s = new THREE.Shape();
    const N = 80, a = 0.7;
    for (let i = 0; i <= N; i++) {
      const th = (i / N) * Math.PI * 2, c = Math.cos(th), sn = Math.sin(th);
      const r = 1 + 0.035 * Math.sin(th * 5 + 1.3) + 0.02 * Math.sin(th * 11);
      s[i ? 'lineTo' : 'moveTo'](a * r * Math.sign(c) * Math.abs(c) ** (1 / 3), a * r * Math.sign(sn) * Math.abs(sn) ** (1 / 3));
    }
    return new THREE.ShapeGeometry(s).rotateX(-Math.PI / 2);
  })(),
  run: new THREE.CapsuleGeometry(0.5, 1, 4, 12).translate(0, -1, 0), // top at 0, 2 tall before scaling
  blob: new THREE.SphereGeometry(1, 14, 10),
};

function gooSpill(t, { delay = 0, runs = 7 } = {}) {
  const g = new THREE.Group();
  t.root.add(g);
  temp.push(g);
  const sheet = mesh(SPILL_GEO.sheet, puddleMat, 0, 0.012, 0);
  sheet.rotation.y = Math.floor(Math.random() * 4) * Math.PI / 2; // keep the square aligned with the tile
  sheet.scale.setScalar(0.001);
  sheet.receiveShadow = true;
  g.add(sheet);
  // Edge runs, spread over all four sides.
  const list = [];
  for (let i = 0; i < runs; i++) {
    const side = i % 4, theta = [0, Math.PI, -Math.PI / 2, Math.PI / 2][side]; // local +x = outward normal
    const u = (Math.random() - 0.5) * 1.1;
    const run = new THREE.Group();
    run.position.set(TILE_HALF, 0, u).applyAxisAngle(UP, theta);
    run.rotation.y = theta;
    const w = 0.13 + Math.random() * 0.1;
    const lip = mesh(SPILL_GEO.blob, gooMat, -0.04, -0.025, 0); // rolls over the rounded edge
    lip.scale.set(0.075, 0.05, w * 0.75);
    const stream = mesh(SPILL_GEO.run, gooMat, 0.012, 0, 0);
    const drop = mesh(SPILL_GEO.blob, gooMat);
    run.add(lip, stream, drop);
    run.visible = false;
    g.add(run);
    list.push({
      run, lip, stream, drop, w,
      start: delay + 0.45 + Math.random() * 0.7, // after the sheet reaches the edge
      grow: 0.7 + Math.random() * 0.6, len: 0.4 + Math.random() * 0.5,
      phase: 'flow', bead: 0.3 + Math.random() * 0.4, k: 0, vy: 0, jiggle: 0,
    });
  }
  let time = 0;
  tempUpdaters.push({ update: (_, dt) => {
    time += dt;
    sheet.scale.setScalar(Math.max(0.001, ease.out(THREE.MathUtils.clamp((time - delay) / 0.8, 0, 1))));
    for (const r of list) {
      const e = time - r.start;
      if (e < 0) continue;
      r.run.visible = true;
      const f = ease.out(Math.min(1, e / r.grow)); // goo creeps down the side, slowing as it goes
      const len = r.len * f;
      r.jiggle = Math.max(0, r.jiggle - dt * 3);
      r.stream.scale.set(0.085, Math.max(0.001, len / 2) * (1 + 0.12 * r.jiggle * Math.sin(time * 40)), r.w);
      r.lip.scale.y = 0.05 * Math.min(1, e / 0.2);
      const tip = -len - 0.01;
      if (r.phase === 'flow') { // the first bead forms while the run is still flowing
        r.drop.scale.setScalar(0.001);
        if (f >= 0.85) { r.phase = 'bead'; r.k = 0; }
      } else if (r.phase === 'bead') { // a drop swells and sags at the tip, then lets go
        r.k = Math.min(1, r.k + dt / r.bead);
        const rad = (r.w * 0.38 + 0.03) * ease.out(r.k);
        r.drop.scale.set(rad, rad * (1 + 0.5 * r.k), rad);
        r.drop.position.set(0.012, tip - rad * (0.6 + 0.6 * r.k), 0);
        if (r.k >= 1) { r.phase = 'fall'; r.vy = 0; r.jiggle = 1; S.sfx.drip(); }
      } else { // falls, stretching with speed, then the next drop starts beading
        r.vy -= GRAVITY * dt;
        r.drop.position.y += r.vy * dt;
        const st = Math.min(1.6, -r.vy * 0.09);
        const rad = r.drop.scale.x;
        r.drop.scale.set(rad, rad * (1.2 + st), rad);
        if (r.drop.position.y < -10) { r.phase = 'bead'; r.k = 0; r.bead = 0.45 + Math.random() * 0.7; }
      }
    }
  } });
  return g;
}

// One half of the hero, cloned from its body; side +1 keeps what's above the cut, -1 what's below.
// pivotY (body-local) is the point the half spins around.
function makeHalf(side, pivotY) {
  const hs = hero.root.scale.x;
  const group = new THREE.Group();
  group.position.copy(hero.root.position).add(new THREE.Vector3(0, pivotY * hs, 0));
  group.quaternion.copy(hero.root.quaternion);
  group.scale.setScalar(hs);
  const body = hero.body.clone();
  body.position.set(0, -pivotY, 0); body.rotation.set(0, 0, 0); body.scale.set(1, 1, 1);
  group.add(body);
  group.updateMatrixWorld(true);
  const toBody = body.matrixWorld.clone().invert();
  const local = new THREE.Plane(new THREE.Vector3(0, side, 0), -side * CUT_Y);
  const plane = local.clone();
  const drop = [];
  body.traverse((o) => {
    if (!o.isMesh) return;
    let keep;
    if (o.userData.slice === 'clip') { keep = true; o.material = clipMat(o.material, plane); }
    else if (o.userData.slice === 'top') keep = side > 0;
    else {
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      const c = o.geometry.boundingBox.getCenter(new THREE.Vector3()).applyMatrix4(toBody.clone().multiply(o.matrixWorld));
      keep = (c.y > CUT_Y) === (side > 0);
    }
    if (!keep) drop.push(o);
  });
  for (const o of drop) o.removeFromParent();
  // Goo cross-section: a flat lens filling the cut (half of it bulges out of the wound).
  const cap = new THREE.Mesh(SLICE_GEO.cap, gooMat);
  cap.position.y = CUT_Y;
  cap.scale.set(CUT_R * 0.96, 0.06, CUT_R * 0.96 * 0.94);
  cap.castShadow = true;
  body.add(cap);
  let bone = null;
  if (side < 0) { // one cartoon bone sticking out of the legs
    bone = new THREE.Group();
    bone.position.set(0.07, CUT_Y + 0.02, 0.05);
    bone.rotation.set(0.18, 0, -0.32);
    bone.add(mesh(SLICE_GEO.shaft, boneMat));
    for (const s of [-1, 1]) bone.add(mesh(SLICE_GEO.knob, boneMat, s * 0.068, 0.46, 0));
    bone.traverse((o) => { o.castShadow = true; });
    body.add(bone);
  }
  // Clipping planes live in world space, so they follow the half every frame.
  const sync = () => { body.updateWorldMatrix(true, false); plane.copy(local).applyMatrix4(body.matrixWorld); };
  sync();
  tempUpdaters.push({ update: sync });
  addTemp(group);
  return { group, body, bone };
}

// dir: the blade's travel direction (the top half is flung along it); vel: the top half's launch velocity.
async function slice(t, { dir, vel, spin = 11 }) {
  const hs = hero.root.scale.x;
  const base = hero.root.position.clone();
  const cut = base.clone().setY(base.y + CUT_Y * hs);
  hero.root.visible = false;
  S.sfx.slice();
  const top = makeHalf(1, CUT_Y + 0.3);
  const bot = makeHalf(-1, 0);
  goo(cut, 30, { speed: 3.5, up: 2.5, jitter: 0.3, dir: dir.clone().multiplyScalar(2.5) });
  gooSpill(t);
  // The bone pops out of the goo right after the cut.
  bot.bone.scale.setScalar(0.001);
  tween(0.3, (k) => bot.bone.scale.setScalar(Math.max(0.001, ease.back(k))));
  // Legs: jelly wobble, a goo fountain and a spreading puddle.
  let ooze = 0;
  tween(1.8, (k, dt) => {
    if ((ooze -= dt) <= 0 && k < 0.85) {
      ooze = 0.045;
      goo(cut.clone().setY(cut.y + 0.08), 2, { speed: 0.9, up: 4.4 * (1 - k * 0.7), size: 0.075 * (1 - k * 0.4), life: 0.6 });
    }
    const w = Math.sin(k * 24) * 0.09 * (1 - k);
    bot.body.scale.set(1 + w, 1 - w * 0.6, 1 + w);
  });
  // Top half: tumbles away along the blade, dripping goo.
  const v = vel.clone();
  const axis = new THREE.Vector3().crossVectors(UP, dir).normalize();
  const wound = new THREE.Vector3();
  let drip = 0;
  await tween(1.8, (k, dt) => {
    v.y -= GRAVITY * dt;
    top.group.position.addScaledVector(v, dt);
    top.group.rotateOnWorldAxis(axis, spin * dt * (1 - k * 0.4));
    if ((drip -= dt) <= 0 && k < 0.6) {
      drip = 0.035;
      goo(top.body.localToWorld(wound.set(0, CUT_Y, 0)), 1, { speed: 0.4, size: 0.08, life: 0.6 });
    }
  });
  return 'keep';
}

const TRAPS = {
  async lightning(t) {
    const p = hero.root.position;
    // Anticipation: hairs-on-end tremble and a dark cloud flicker before the strike.
    S.sfx.charge();
    await tween(0.35, (k) => { hero.body.scale.set(1 - 0.05 * k, 1 + 0.08 * k, 1 - 0.05 * k); });
    const bolt = A.createLightning(new THREE.Vector3(p.x + 1.5, 14, p.z - 1), new THREE.Vector3(p.x, 1.2, p.z), fxLight);
    addTemp(bolt.root); tempUpdaters.push(bolt);
    const glow = fxLight; // bolt.update flickers it; the strike below drives the big flash
    glow.color.set(0xbfe4ff); glow.distance = 14;
    glow.position.set(p.x, 3, p.z);
    hero.setCharred(true);
    S.sfx.thunder();
    impact(heroMid(), { shakeBy: 0.45, stop: 0.1, sparks: 26 });
    tileBump(t, 0.1);
    // Storm dims the whole scene (like the reference's dark lightning card) so the blue bolt pops.
    await tween(0.9, (k) => {
      const dim = k < 0.75 ? 1 : 1 - (k - 0.75) / 0.25;
      renderer.toneMappingExposure = BASE_EXPOSURE * (1 - 0.55 * dim);
      sun.intensity = BASE_SUN * (1 - 0.7 * dim);
      hero.body.scale.setScalar(1 + Math.sin(k * 80) * 0.07 * (1 - k * 0.5));
      bolt.root.visible = k < 0.75 && Math.sin(k * 60) > -0.6;
      glow.intensity = 80 * (1 - k);
    });
    renderer.toneMappingExposure = BASE_EXPOSURE; sun.intensity = BASE_SUN;
    fxLight.intensity = 0;
    hero.body.scale.setScalar(1);
    fx.smoke(heroMid(), 8, 0.7);
    await wait(0.25);
    await fly(new THREE.Vector3(0.5, 5, 0.3), 3, 1.8, { smoke: true });
  },
  async spikes(t) {
    const spikes = A.createSpikes();
    spikes.root.position.copy(t.home);
    addTemp(spikes.root);
    // Anticipation: the tile rattles and the spikes peek out before shooting up.
    S.sfx.chestRattle();
    await tween(0.3, (k) => {
      t.root.position.x = t.home.x + Math.sin(k * 90) * 0.04;
      spikes.setRise(0.25 * ease.out(k));
    });
    t.root.position.copy(t.home);
    await tween(0.08, (k) => spikes.setRise(0.25 + 0.75 * k));
    S.sfx.spikes();
    impact(heroMid(), { shakeBy: 0.35, stop: 0.09, sparks: 6, dust: 3 });
    flash(0.25, 1.5);
    punch(0.8, 1.35, 0.12);
    // Goo squirts out where the spikes go in, up through the hero and over the spikes.
    const base = hero.root.position.clone();
    goo(base.clone().setY(0.35), 40, { speed: 3, up: 5.5, jitter: 0.5, size: 0.13, life: 0.9 });
    goo(heroMid(), 14, { speed: 3.5, up: 2.5, size: 0.08 });
    gooSpill(t);
    let squirt = 0;
    tween(0.9, (k, dt) => {
      if ((squirt -= dt) > 0) return;
      squirt = 0.05;
      goo(base.clone().setY(0.3), 2, { speed: 1.2, up: 4 * (1 - k * 0.6), jitter: 0.6, size: 0.07 });
    });
    await fly(new THREE.Vector3((Math.random() - 0.5) * 3, 11, 2.5), 10, 2, { goo: [] });
  },
  async cannon() {
    const p = hero.root.position.clone();
    const cannon = addTemp(A.createCannon());
    cannon.position.set(-bridgeW / 2 - 1.6, 0, p.z);
    cannon.scale.setScalar(0.001);
    await popIn(cannon);
    fx.dust(cannon.position.clone(), 8, 0.7);
    await wait(0.25);
    const muzzle = cannon.position.clone().add(cannon.userData.muzzle ?? new THREE.Vector3(1, 0.85, 0));
    const ball = addTemp(A.createCannonball());
    ball.position.copy(muzzle);
    // Fire: recoil, muzzle flash + smoke.
    fx.fireball(muzzle, 0.5);
    fx.smoke(muzzle, 8, 0.6);
    S.sfx.cannonFire();
    shake(0.2);
    tween(0.35, (k) => { cannon.position.x = -bridgeW / 2 - 1.6 - Math.sin(Math.PI * k) * 0.45 * (1 - k * 0.5); });
    const y0 = muzzle.y, y1 = HERO_H * 0.45;
    await tween(0.3, (k) => { ball.position.x = THREE.MathUtils.lerp(muzzle.x, p.x, k); ball.position.y = THREE.MathUtils.lerp(y0, y1, k) + Math.sin(Math.PI * k) * 0.4; });
    S.sfx.punch();
    impact(heroMid(), { shakeBy: 0.55, stop: 0.12, sparks: 18, stars: true });
    flash(0.25, 2);
    punch(0.6, 1.2, 0.1);
    lerpX(ball, p.x, p.x + 16, 0.5);
    await fly(new THREE.Vector3(10, 6, -1), 12);
  },
  async gauntlet() {
    const p = hero.root.position.clone();
    const fist = addTemp(A.createGauntlet());
    fist.position.set(14, 0.9, p.z);
    // Slide in, wind up (pull back + squash), then a very fast jab.
    await lerpX(fist, 14, p.x + 4, 0.28, ease.out);
    await tween(0.22, (k) => { fist.position.x = p.x + 4 + 1.4 * ease.out(k); fist.scale.set(1 - 0.15 * k, 1 + 0.12 * k, 1 + 0.12 * k); });
    S.sfx.whoosh({ d: 0.12, f: 400, to: 2500 });
    await tween(0.08, (k) => { fist.position.x = THREE.MathUtils.lerp(p.x + 5.4, p.x + 0.8, ease.in(k)); fist.scale.set(1.25, 0.9, 0.9); });
    fist.scale.set(1, 1, 1);
    S.sfx.punch();
    impact(heroMid(), { shakeBy: 0.5, stop: 0.12, stars: true, sparks: 10 });
    flash(0.25, 2);
    punch(0.55, 1.15, 0.1);
    tween(0.6, (k) => { fist.position.x = THREE.MathUtils.lerp(p.x + 0.8, p.x + 6, ease.inOut(k)); });
    await fly(new THREE.Vector3(-11, 6, 0), 12);
  },
  async bullets() {
    const p = hero.root.position.clone();
    const shots = [];
    for (let i = 0; i < 5; i++) {
      const b = addTemp(A.createBullet());
      b.position.set(-14 - i * 2.5, 0.5 + Math.random() * 1.4, p.z + (Math.random() - 0.5) * 0.6);
      const dur = 0.6 + i * 0.08;
      let hit = false;
      shots.push(tween(dur, (k) => {
        b.position.x = THREE.MathUtils.lerp(-14 - i * 2.5, 16, k);
        if (!hit && b.position.x > p.x - 0.4) {
          hit = true;
          S.sfx.shot();
          fx.sparks(b.position.clone(), 8, 0.7);
          shake(0.15);
          punch(0.92, 1.06, 0.08);
        }
      }));
    }
    await wait(0.3);
    snapSoon(0);
    hitStop(0.06);
    flash(0.2, 1.5);
    await fly(new THREE.Vector3(7, 3, 0), 14);
    await Promise.all(shots);
  },

  // ---- new weapons (downloaded models, see models/vendor/CREDITS.md) ----
  async anvil(t) {
    const p = hero.root.position.clone();
    const shadow = addTemp(new THREE.Mesh(new THREE.CircleGeometry(1, 32),
      new THREE.MeshBasicMaterial({ color: 0x1b2333, transparent: true, opacity: 0, depthWrite: false })));
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.set(p.x, 0.03, p.z);
    const anvil = addTemp(makeWeapon('anvil'));
    anvil.position.set(p.x, 18, p.z);
    anvil.rotation.y = 0.4;
    // A whistle of anticipation: shadow grows, hero looks up and trembles.
    S.sfx.fallWhistle(0.77);
    await tween(0.45, (k) => {
      shadow.scale.setScalar(0.3 + 0.5 * k);
      shadow.material.opacity = 0.35 * k;
      hero.body.rotation.x = 0.25 * ease.out(k);
      hero.body.position.x = Math.sin(k * 60) * 0.02;
    });
    hero.body.position.x = 0;
    await tween(0.32, (k) => {
      const y = 18 * (1 - ease.in(k));
      anvil.position.y = y;
      shadow.scale.setScalar(0.8 + 0.4 * k);
      shadow.material.opacity = 0.35 + 0.3 * k;
      // Squash the hero as the anvil reaches head height.
      if (y < HERO_H) {
        const sy = Math.max(0.14, y / HERO_H);
        hero.body.scale.set(1 + (1 - sy) * 0.55, sy, 1 + (1 - sy) * 0.55);
      }
    });
    anvil.position.y = 0.12;
    hero.body.rotation.x = 0;
    S.sfx.clang();
    impact(p.clone(), { shakeBy: 0.8, stop: 0.14, dust: 16 });
    fx.dust(p.clone(), 10, 1.5);
    // Bounce off to the side so the flattened hero is visible.
    tween(0.55, (k) => {
      anvil.position.x = p.x + 1.5 * ease.out(k);
      anvil.position.y = 0.12 + Math.sin(Math.PI * k) * 1.1;
      anvil.rotation.z = -0.5 * ease.out(k);
      if (k === 1) fx.dust(anvil.position.clone().setY(0), 6, 0.6);
    });
    return pancake(t);
  },
  async saw(t) {
    const p = hero.root.position.clone();
    // The disc slices across the tile along `dir`, always sideways to the camera so it's never hidden behind
    // the hero: along the path (toward the camera) in the side view, left→right in the phone front view.
    const front = frontView();
    const dir = front ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
    const holder = addTemp(new THREE.Group());
    holder.rotation.y = front ? 0 : Math.PI / 2;
    const saw = makeWeapon('saw');
    holder.add(saw);
    const r = 0.95, s0 = -TILE * 0.55;
    const at = (s, y) => holder.position.copy(p).addScaledVector(dir, s).setY(y);
    at(s0, -r - 0.2);
    tempUpdaters.push({ update: (_, dt) => { saw.rotation.z += dt * (front ? -28 : 28); } });
    let sparkT = 0, along = s0;
    S.sfx.sawWhine(0.72);
    const sparkle = (dt) => {
      if ((sparkT -= dt) > 0) return;
      sparkT = 0.03;
      fx.sparks(p.clone().addScaledVector(dir, along - r * 0.6).setY(0.05), 3, 0.6, dir.clone().multiplyScalar(-2).setY(1.5));
    };
    await tween(0.35, (k, dt) => { at(s0, THREE.MathUtils.lerp(-r - 0.2, 0.35, ease.out(k))); t.root.position.x = t.home.x + Math.sin(k * 80) * 0.03; sparkle(dt); });
    t.root.position.copy(t.home);
    await wait(0.15);
    await tween(0.2, (k, dt) => { along = THREE.MathUtils.lerp(s0, -0.15, ease.in(k)); at(along, 0.35); sparkle(dt); });
    impact(heroMid(), { shakeBy: 0.45, stop: 0.1, sparks: 18 });
    flash(0.2, 1.5);
    tween(0.6, (k) => at(THREE.MathUtils.lerp(-0.15, 3.2, k), 0.35 - 1.6 * ease.in(k)));
    return slice(t, { dir, vel: front ? new THREE.Vector3(4.5, 9, 1.2) : new THREE.Vector3(1.2, 9, 4.5), spin: 12 });
  },
  async bomb(t) {
    const p = hero.root.position.clone();
    const bomb = addTemp(makeWeapon('bomb'));
    const spot = new THREE.Vector3(p.x + 0.85, 0, p.z + 0.35);
    bomb.position.set(spot.x, 12, spot.z);
    // Drop in with two bounces.
    await tween(0.45, (k) => { bomb.position.y = 12 * (1 - ease.in(k)); });
    fx.dust(spot.clone(), 8, 0.7); shake(0.12); S.sfx.land();
    await tween(0.28, (k) => { bomb.position.y = Math.sin(Math.PI * k) * 0.7; bomb.scale.set(1 + 0.1 * Math.cos(Math.PI * k), 1 - 0.1 * Math.cos(Math.PI * k), 1); });
    await tween(0.16, (k) => { bomb.position.y = Math.sin(Math.PI * k) * 0.2; });
    bomb.scale.set(1, 1, 1);
    // Lit fuse: sparks fizz, the bomb swells and flushes red, the hero panics.
    const mats = [];
    bomb.traverse((o) => { if (o.isMesh) { o.material = o.material.clone(); mats.push(o.material); } });
    let fuse = 0;
    S.sfx.fuse(1.1);
    await tween(1.1, (k, dt) => {
      if ((fuse -= dt) <= 0) { fuse = 0.04; fx.sparks(spot.clone().add(new THREE.Vector3(0, 1.2, 0)), 2, 0.4); }
      const pulse = 1 + 0.12 * k + Math.sin(k * k * 60) * 0.06 * k;
      bomb.scale.setScalar(pulse);
      for (const m of mats) { m.emissive.setRGB(1, 0.15, 0.05); m.emissiveIntensity = Math.max(0, Math.sin(k * k * 40)) * 1.2 * k; }
      hero.body.position.x = Math.sin(k * 70) * 0.03;
    });
    hero.body.position.x = 0;
    bomb.visible = false;
    const c = spot.clone().add(new THREE.Vector3(0, 0.5, 0));
    S.sfx.explosion();
    fx.fireball(c, 1.4);
    fx.smoke(c, 16, 1.3);
    fx.sparks(c, 30, 1.2);
    impact(c, { shakeBy: 0.9, stop: 0.13, dust: 14 });
    flash(0.3, 1.8);
    tileBump(t, 0.25);
    hero.setCharred(true);
    punch(1.3, 0.7, 0.1);
    await fly(new THREE.Vector3(-2.5, 15, 1), 9, 2.2, { smoke: true });
  },
  async boulder(t) {
    const p = hero.root.position.clone();
    const boulder = addTemp(makeWeapon('boulder'));
    const R = 1.3;
    const z0 = p.z - 16;
    boulder.position.set(p.x, R, z0);
    // Rumbling roll down the hero's column, kicking up dust, growing camera shake.
    let dustT = 0;
    S.sfx.rumble(1.0);
    await tween(1.0, (k, dt) => {
      const z = THREE.MathUtils.lerp(z0, p.z - 0.6, ease.in(k) * 0.55 + k * 0.45);
      boulder.rotation.x += (z - boulder.position.z) / R;
      boulder.position.z = z;
      boulder.position.y = R + Math.abs(Math.sin(k * 18)) * 0.25 * (1 - k);
      shake(0.08 + 0.15 * k);
      if ((dustT -= dt) <= 0) { dustT = 0.06; fx.dust(new THREE.Vector3(p.x, 0, z + R * 0.6), 3, 0.7); }
      hero.body.position.x = Math.sin(k * 50) * 0.02 * k;
    });
    hero.body.position.x = 0;
    S.sfx.punch();
    impact(heroMid(), { shakeBy: 0.7, stop: 0.12, dust: 12, stars: true });
    punch(1.25, 0.75, 0.12);
    tween(1.2, (k) => {
      const z = THREE.MathUtils.lerp(p.z - 0.6, p.z + 14, k);
      boulder.rotation.x += (z - boulder.position.z) / R;
      boulder.position.z = z;
      boulder.position.y = R - Math.max(0, z - (startZ + START_D / 2)) ** 2 * 0.3;
    });
    await fly(new THREE.Vector3(1.5, 9, 8), 11);
  },
  async axe(t) {
    const p = hero.root.position.clone();
    const pivot = addTemp(new THREE.Group());
    pivot.position.set(p.x, 6.6, p.z);
    const axe = makeWeapon('axe');
    pivot.add(axe);
    const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 20, 8), new THREE.MeshStandardMaterial({ color: 0x8a6a45, roughness: 0.9 }));
    rope.position.y = 10; // hangs from far above the frame
    pivot.add(rope);
    const A0 = -1.45;
    pivot.rotation.z = A0;
    pivot.scale.setScalar(0.001);
    await popIn(pivot, 0.2);
    S.sfx.creak();
    await wait(0.25);
    // Gravity swing: accelerate into the bottom of the arc.
    S.sfx.whoosh({ d: 0.45, f: 250, to: 1400, peak: 0.4 });
    await tween(0.45, (k) => { pivot.rotation.z = A0 * Math.cos(k * Math.PI / 2); });
    impact(heroMid(), { shakeBy: 0.55, stop: 0.12, sparks: 10 });
    flash(0.2, 1.5);
    tween(1.6, (k) => { pivot.rotation.z = -A0 * Math.sin(k * Math.PI * 1.5) * (1 - k * 0.55); });
    return slice(t, { dir: new THREE.Vector3(1, 0, 0), vel: new THREE.Vector3(7, 7.5, 0.6), spin: 10 });
  },
  async hammer(t) {
    const p = hero.root.position.clone();
    const pivot = addTemp(new THREE.Group());
    pivot.position.set(p.x - 4.0, 0.35, p.z);
    const hammer = makeWeapon('hammer');
    pivot.add(hammer);
    pivot.scale.setScalar(0.001);
    await popIn(pivot, 0.22);
    // Big wind-up away from the hero, hold, then slam.
    S.sfx.creak();
    await tween(0.4, (k) => { pivot.rotation.z = 0.5 * ease.out(k); });
    await wait(0.12);
    S.sfx.whoosh({ d: 0.15, f: 300, to: 2000 });
    await tween(0.15, (k) => {
      pivot.rotation.z = THREE.MathUtils.lerp(0.5, -Math.PI / 2, ease.in(k));
      if (k > 0.75) { const sy = Math.max(0.14, 1 - (k - 0.75) * 4); hero.body.scale.set(1 + (1 - sy) * 0.55, sy, 1 + (1 - sy) * 0.55); }
    });
    S.sfx.bonk();
    impact(p.clone(), { shakeBy: 0.85, stop: 0.14, dust: 18 });
    fx.dust(p.clone(), 10, 1.6);
    tween(0.4, (k) => { pivot.rotation.z = -Math.PI / 2 + Math.sin(Math.PI * k) * 0.22 * (1 - k); });
    await wait(0.4);
    tween(0.5, (k) => { pivot.rotation.z = -Math.PI / 2 + 1.2 * ease.inOut(k); });
    return pancake(t);
  },
  async arrows(t) {
    const p = hero.root.position.clone();
    const X = new THREE.Vector3(1, 0, 0);
    const volley = [];
    const wounds = []; // markers riding on the hero where arrows went in
    for (let i = 0; i < 14; i++) {
      const hitsHero = i % 4 === 1;
      const end = hitsHero
        ? p.clone().add(new THREE.Vector3((Math.random() - 0.5) * 0.5, HERO_H * (0.3 + Math.random() * 0.5), (Math.random() - 0.5) * 0.4))
        : p.clone().add(new THREE.Vector3((Math.random() - 0.5) * 2.8, 0.05, (Math.random() - 0.5) * 2.8));
      const start = end.clone().add(new THREE.Vector3(-9 - Math.random() * 3, 9 + Math.random() * 2, -5 - Math.random() * 2));
      const arrow = addTemp(makeWeapon('arrow'));
      arrow.visible = false;
      const delay = i * 0.045;
      const prev = start.clone();
      volley.push(tween(0.75 + delay, (k) => {
        const kk = Math.max(0, (k * (0.75 + delay) - delay) / 0.75);
        if (kk <= 0) return;
        if (!arrow.visible && i % 2 === 0) S.sfx.fwip();
        arrow.visible = true;
        const pos = start.clone().lerp(end, kk);
        pos.y += Math.sin(Math.PI * kk) * 2.5;
        const d = pos.clone().sub(prev);
        if (d.lengthSq() > 1e-6) arrow.quaternion.setFromUnitVectors(X, d.normalize());
        arrow.position.copy(pos); prev.copy(pos);
        if (kk >= 1 && !arrow.userData.stuck) {
          arrow.userData.stuck = true;
          S.sfx.thunk(hitsHero);
          // Bury the tip a little, then quiver.
          arrow.position.addScaledVector(new THREE.Vector3(1, 0, 0).applyQuaternion(arrow.quaternion), 0.35);
          if (hitsHero) {
            hero.root.attach(arrow); punch(0.9, 1.08, 0.08); shake(0.12);
            // Goo spurts from the entry hole and from the exit hole where the tip pokes out of the body.
            const fwd = X.clone().applyQuaternion(arrow.quaternion).setY(0).normalize();
            const hs = hero.root.scale.x;
            const R = hero.R(THREE.MathUtils.clamp((end.y - p.y) / hs, 0.3, 1.3)) * hs;
            for (const side of [1, -1]) {
              const hole = p.clone().setY(end.y).addScaledVector(fwd, side * R);
              goo(hole, side > 0 ? 12 : 6, { speed: 1.6, size: 0.08, life: 0.6, dir: fwd.clone().multiplyScalar(side * 2.4).setY(1.4) });
              const w = new THREE.Object3D();
              w.position.copy(hole);
              hero.root.attach(w);
              wounds.push(w);
            }
          }
          else fx.dust(end.clone().setY(0), 3, 0.4);
        }
      }));
    }
    await Promise.all(volley);
    snapSoon(0.1);
    hitStop(0.06);
    gooSpill(t, { runs: 6 });
    let dribble = 0;
    await tween(0.35, (k, dt) => {
      hero.root.rotation.z = Math.sin(k * 30) * 0.08 * (1 - k);
      if ((dribble -= dt) > 0) return;
      dribble = 0.04;
      for (const w of wounds) goo(w.getWorldPosition(new THREE.Vector3()), 1, { speed: 0.6, size: 0.06, life: 0.5 });
    });
    await fly(new THREE.Vector3(-3, 7, 3), 6, 1.8, { goo: wounds });
  },
};

let skipDeath = null; // set while a death plays; a tap / click / Enter / Esc jumps straight to the result card
const TAP = matchMedia('(pointer: coarse)').matches ? 'TAP' : 'CLICK';
async function die(trap, t) {
  state.alive = false;
  hideClue();
  const round = state;
  paint(t, 'trap');
  deathCam.target.copy(t.home).setY(HERO_H * 0.42);
  deathCam.on = true;
  cinematic(true);
  shot.has = false; shot.armed = true; shot.delay = SHOT_DELAY[trap] ?? 0.12;
  shot.focus.copy(deathCam.target);
  S.music.stop(0.25);
  S.sfx.trap();
  hero.setMood('shocked');
  showTrapPill(TRAP_LABEL[trap]);
  updateHud(`${TAP} TO SKIP`); // the trap name is already on the big pill
  // Reveal beat: the tile flips red with a jolt before the trap fires.
  shake(0.12);
  await punch(1.12, 0.88, 0.14);
  // Anticipation: the hero realises what's coming (a gulp) while the camera pushes in.
  await tween(0.45, (k) => { const q = Math.sin(Math.PI * k); hero.body.scale.set(1 + 0.07 * q, 1 - 0.09 * q, 1 + 0.07 * q); });
  hero.body.scale.set(1, 1, 1);
  if (state !== round) return;
  // The animation keeps playing behind the card if skipped; it only hides a launched hero once it's done.
  let skipped = false;
  const skip = new Promise((res) => { skipDeath = () => { skipped = true; res(); }; });
  const anim = TRAPS[trap](t).then((keep) => { if (keep !== 'keep' && state === round) hero.root.visible = false; });
  await Promise.race([anim, skip]);
  if (!skipped && state === round) await Promise.race([wait(0.7), skip]); // let the goo and dust settle
  skipDeath = null;
  if (state !== round) return; // reset mid-death
  lastResult = { kind: 'death', trap, row: t.r, mult: state.mult };
  updateHud(TRAP_LABEL[trap]);
  S.sfx.gameOver();
  showOverlay(); // the card says it all
}

async function win() {
  state.done = true;
  hideClue();
  targetYaw = 0;
  hero.setMood('happy');
  showTrapPill('WIN THE REWARD!');
  updateHud('TREASURE!');
  const top = chest.root.position.clone().add(new THREE.Vector3(0, 1.2, 0));
  deathCam.target.copy(chest.root.position).lerp(hero.root.position, 0.5).setY(HERO_H * 0.6); deathCam.on = true; // push in on the payoff
  S.music.stop(0.3);
  // Chest rattles, then bursts open with coins, sparkles and confetti.
  S.sfx.chestRattle();
  await tween(0.45, (k) => { chest.root.rotation.z = Math.sin(k * 50) * 0.04 * k; });
  chest.root.rotation.z = 0;
  tween(0.7, (k) => chest.setOpen(ease.back(Math.min(1, k * 1.15))));
  await wait(0.18);
  shake(0.25);
  S.sfx.win();
  fx.coins(top, 30);
  emit(24, { pos: top, speed: 3, up: 3, size: 0.06, life: 1.2, gravity: 2, color: 0xfff3b0, emissive: 0xffd56b, emissiveIntensity: 5 });
  confetti(top.clone().add(new THREE.Vector3(0, 0.3, 0)));
  shot.has = false; shot.armed = true; shot.focus.copy(deathCam.target);
  snapSoon(0.69); // hero back on the ground between hops, confetti in the air
  for (let i = 0; i < 2; i++) {
    await tween(0.12, (k) => hero.body.scale.set(1 + 0.15 * k, 1 - 0.2 * k, 1 + 0.15 * k));
    await tween(0.45, (k) => {
      hero.root.position.y = Math.sin(Math.PI * k) * 1.4;
      hero.body.scale.set(0.92, 1.12, 0.92);
    });
    hero.body.scale.set(1, 1, 1);
    fx.dust(hero.root.position.clone(), 6, 0.6);
  }
  await wait(0.4);
  let paid = '';
  if (MODE === 'chain') {
    try { paid = `+${chainApi.fmt(await chainApi.payout(chainGameId, stage))} cUSDT to your encrypted balance`; } catch { /* the card shows the multiplier */ }
  }
  lastResult = { kind: 'win', row: ROWS - 1, mult: state.mult };
  showOverlay(paid);
  refreshBalance();
}

async function cashOut() {
  if (ui.cashout.disabled) return;
  let paid = '';
  if (MODE === 'chain') {
    state.busy = true; updateHud(); setBusy(true, 'Cashing out…');
    try {
      paid = `+${chainApi.fmt(await chainApi.cashOut(chainGameId, stage))} cUSDT to your encrypted balance`;
    } catch (e) {
      state.busy = false; setBusy(false);
      return updateHud(errText(e));
    }
    state.busy = false; setBusy(false);
    refreshBalance();
  }
  state.done = true;
  hideClue();
  hero.setMood('happy');
  S.sfx.cashOut();
  deathCam.target.copy(hero.root.position).setY(HERO_H * 0.5); deathCam.on = true;
  shot.has = false; shot.armed = true; shot.focus.copy(deathCam.target);
  snapSoon(0.7); // once the camera has pushed in
  updateHud('CASHED OUT');
  lastResult = { kind: 'cash', row: state.row, mult: state.mult };
  showOverlay(paid);
}

function confetti(origin) {
  emit(160, { geo: GEO.chip, pos: origin, speed: 7, up: 8, size: 0.12, life: 3.2, gravity: 9, drag: 0.985, spin: 9, fade: false,
    color: [0xffd23a, 0x5fc4ff, 0xff6b8b, 0x7fe0a0, 0xb18cff, 0xff8a4d], roughness: 0.5 });
}

// Share the result on X (prefilled post; the player edits and posts it themselves).
const SITE_URL = 'https://one-wrong-step.vercel.app';
let lastResult = null;
const DEATH_LINE = {
  lightning: 'got zapped by lightning ⚡', spikes: 'got skewered by spikes', cannon: 'took a cannonball to the face 💥',
  gauntlet: 'got KO\'d by a giant boxing glove 🥊', bullets: 'got peppered with bullets', anvil: 'got flattened by an anvil',
  saw: 'got sawed in half by a buzz saw 🦴', bomb: 'got blown sky-high 💣', boulder: 'got steamrolled by a boulder',
  axe: 'got chopped in half by a pendulum 🦴', hammer: 'got bonked flat by a hammer 🔨', arrows: 'got turned into a pincushion 🏹',
};
function shareText(r) {
  const m = r.mult.toFixed(2);
  const line = r.kind === 'win' ? `I crossed all ${ROWS} rows of One Wrong Step and grabbed the treasure at ${m}x 🏆`
    : r.kind === 'cash' ? `I cashed out of One Wrong Step at ${m}x after ${r.row + 1} rows 💰`
    : `I ${DEATH_LINE[r.trap] ?? 'hit a trap'} on row ${r.row + 1} of One Wrong Step`;
  return `${line}\n\nThe trap board is encrypted onchain with Zama FHE: nobody can see it, not even the house. Can you do better?\n\n#Zama #FHE`;
}
// ---------- share card: the hit frame + headline + Zama strip, 1200×675 (X's large-image size) ----------
const SHOT_DELAY = { saw: 0.3, axe: 0.3, hammer: 0.75, anvil: 0.7, spikes: 0.06, gauntlet: 0.05, lightning: 0.5, }; // sim seconds after the hit
const HEADLINE = {
  lightning: 'ZAPPED!', spikes: 'SKEWERED!', cannon: 'CANNONBALLED!', gauntlet: 'KNOCKED OUT!', bullets: 'PEPPERED!',
  anvil: 'FLATTENED!', saw: 'SAWED IN HALF!', bomb: 'BLOWN UP!', boulder: 'STEAMROLLED!', axe: 'CHOPPED IN HALF!',
  hammer: 'BONKED FLAT!', arrows: 'PINCUSHIONED!',
};
const CARD_W = 1200, CARD_H = 675, RIBBON = 92;
async function frameReady() { // a death skipped before the hit, or no frame yet: grab the next rendered one
  if (shot.has) return;
  if (!shot.pending) { shot.armed = false; shot.grab = true; } // else a timed grab is on its way
  for (let i = 0; i < 150 && !shot.has; i++) await new Promise((r) => requestAnimationFrame(r));
}
function outlined(g, text, x, y, size, fill, { stroke = 12, drop = 6, font = '"Lilita One"' } = {}) {
  g.font = `${size}px ${font}, sans-serif`;
  g.lineJoin = 'round'; g.lineWidth = stroke; g.strokeStyle = '#24324d';
  g.strokeText(text, x, y + drop); g.fillStyle = '#24324d'; g.fillText(text, x, y + drop);
  g.strokeText(text, x, y); g.fillStyle = fill; g.fillText(text, x, y);
}
function fitSize(g, text, size, maxW, font = '"Lilita One"') {
  g.font = `${size}px ${font}, sans-serif`;
  const w = g.measureText(text).width;
  return w > maxW ? Math.floor(size * maxW / w) : size;
}
function pill(g, text, cx, y, size) {
  g.font = `700 ${size}px Fredoka, sans-serif`;
  const w = g.measureText(text).width + size * 1.6, h = size * 1.75;
  g.fillStyle = 'rgba(36,50,77,.22)'; g.beginPath(); g.roundRect(cx - w / 2, y + 5, w, h, h / 2); g.fill();
  g.fillStyle = '#fff'; g.beginPath(); g.roundRect(cx - w / 2, y, w, h, h / 2); g.fill();
  g.fillStyle = '#1f3350'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, cx, y + h / 2 + 1);
}
function lock(g, x, y, s) { // little padlock icon (no emoji in canvas: font support varies)
  g.fillStyle = '#ffd23a'; g.strokeStyle = '#ffd23a'; g.lineWidth = s * 0.16;
  g.beginPath(); g.arc(x + s / 2, y + s * 0.42, s * 0.28, Math.PI, 0); g.stroke();
  g.beginPath(); g.roundRect(x + s * 0.1, y + s * 0.42, s * 0.8, s * 0.58, s * 0.12); g.fill();
  g.fillStyle = '#1f3a5c'; g.beginPath(); g.arc(x + s / 2, y + s * 0.68, s * 0.09, 0, Math.PI * 2); g.fill();
}
async function makeCard(r) {
  await frameReady();
  await Promise.all([document.fonts.load('80px "Lilita One"'), document.fonts.load('700 30px Fredoka')]).catch(() => {});
  const c = document.createElement('canvas'); c.width = CARD_W; c.height = CARD_H;
  const g = c.getContext('2d');
  const f = shot.frame, H = CARD_H - RIBBON;
  if (shot.has && f.width) { // cover-crop the frame around the hit, a touch zoomed in
    const s = Math.max(CARD_W / f.width, H / f.height) * 1.08;
    const sw = CARD_W / s, sh = H / s;
    const sx = THREE.MathUtils.clamp(shot.cx * f.width - sw / 2, 0, f.width - sw);
    const sy = THREE.MathUtils.clamp(shot.cy * f.height - sh * 0.58, 0, f.height - sh);
    g.drawImage(f, sx, sy, sw, sh, 0, 0, CARD_W, H);
  } else {
    const sky = g.createLinearGradient(0, 0, 0, H); sky.addColorStop(0, '#9fd3f5'); sky.addColorStop(1, '#e8f5ff');
    g.fillStyle = sky; g.fillRect(0, 0, CARD_W, H);
  }
  // Legibility: darken the top behind the headline, plus a soft vignette.
  const top = g.createLinearGradient(0, 0, 0, 260); top.addColorStop(0, 'rgba(20,28,44,.55)'); top.addColorStop(1, 'rgba(20,28,44,0)');
  g.fillStyle = top; g.fillRect(0, 0, CARD_W, 260);
  const vig = g.createRadialGradient(CARD_W / 2, H * 0.55, H * 0.35, CARD_W / 2, H * 0.55, CARD_W * 0.75);
  vig.addColorStop(0, 'rgba(20,28,44,0)'); vig.addColorStop(1, 'rgba(20,28,44,.35)');
  g.fillStyle = vig; g.fillRect(0, 0, CARD_W, H);

  const m = `${r.mult.toFixed(2)}x`;
  const head = r.kind === 'win' ? 'TREASURE!' : r.kind === 'cash' ? 'CASHED OUT!' : HEADLINE[r.trap] ?? 'GAME OVER!';
  const sub = r.kind === 'win' ? `ALL ${ROWS} ROWS CROSSED  ·  ${m}`
    : r.kind === 'cash' ? `WALKED AWAY AFTER ${r.row + 1} ROWS  ·  ${m}`
    : r.row === 0 ? `ROW 1 OF ${ROWS}  ·  THE VERY FIRST STEP` : `ROW ${r.row + 1} OF ${ROWS}  ·  ${m} LOST`;
  g.textAlign = 'center'; g.textBaseline = 'alphabetic';
  const size = fitSize(g, head, 112, CARD_W - 120);
  outlined(g, head, CARD_W / 2, 40 + size * 0.86, size, r.kind === 'death' ? '#ff6a4d' : '#ffd23a', { stroke: size * 0.15, drop: size * 0.07 });
  pill(g, sub, CARD_W / 2, 52 + size * 0.86, 26);

  // Bottom ribbon: logo, the confidentiality line, and the URL.
  g.fillStyle = '#1f3a5c'; g.fillRect(0, H, CARD_W, RIBBON);
  g.fillStyle = '#ffd23a'; g.fillRect(0, H, CARD_W, 5);
  g.textAlign = 'left'; g.textBaseline = 'middle';
  outlined(g, 'ONE WRONG STEP', 30, H + RIBBON / 2 + 4, 44, '#ffd23a', { stroke: 8, drop: 3 });
  g.font = '44px "Lilita One", sans-serif';
  const x0 = 30 + g.measureText('ONE WRONG STEP').width + 34;
  lock(g, x0, H + 22, 30);
  g.font = '700 22px Fredoka, sans-serif'; g.fillStyle = '#fff';
  g.fillText('Trap board encrypted onchain with Zama FHE', x0 + 42, H + 34);
  g.fillStyle = '#ffd23a';
  g.fillText(SITE_URL.replace('https://', ''), x0 + 42, H + 64);
  return c;
}

// Share sheet: native share (phones), copy, download, or open an X post with the card on the clipboard.
const shareUi = { modal: $('overlay'), img: $('shareImg'), native: $('shareNative'), x: $('shareX'), note: $('shareNote') };
let card = null, cardJob = null; // card: { result, blob, url } for the current result
const SHARE_NOTE = ''; // feedback appears only after a share action
function cardFor(r) {
  if (card?.result === r) return Promise.resolve(card);
  if (cardJob?.result === r) return cardJob.p;
  const p = makeCard(r).then((c) => new Promise((res) => c.toBlob(res, 'image/png'))).then((blob) => {
    if (card?.url) URL.revokeObjectURL(card.url);
    card = { result: r, blob, url: URL.createObjectURL(blob) };
    return card;
  });
  cardJob = { result: r, p };
  return p;
}
const cardFile = (k) => new File([k.blob], 'one-wrong-step.png', { type: 'image/png' });
async function copyCard(k) {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') return false;
  try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': k.blob })]); return true; } catch { return false; }
}
// The result screen shows the card itself; it "lands" like a fresh photo once rendered.
function showCard() {
  shareUi.note.textContent = SHARE_NOTE;
  shareUi.img.removeAttribute('src');
  shareUi.modal.classList.remove('landed');
  shareUi.modal.classList.add('loading');
  const r = lastResult;
  if (!r) return;
  cardFor(r).then((k) => {
    if (lastResult !== r) return;
    shareUi.img.src = k.url;
    shareUi.modal.classList.remove('loading');
    void shareUi.modal.offsetWidth; shareUi.modal.classList.add('landed');
  }).catch((e) => console.error(e));
}
// One share button: the system share sheet (save / copy / apps) where the browser has one; otherwise the image
// is copied to the clipboard, or downloaded if copying is blocked.
shareUi.native.onclick = async () => {
  if (!card) return;
  const file = cardFile(card);
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], text: shareText(card.result), url: SITE_URL }); } catch { /* cancelled */ }
    return;
  }
  if (await copyCard(card)) { shareUi.note.textContent = 'Image copied: paste it anywhere.'; return; }
  const a = document.createElement('a'); a.href = card.url; a.download = 'one-wrong-step.png'; a.click();
  shareUi.note.textContent = 'Image downloaded.';
};
shareUi.x.onclick = async () => {
  if (!card) return;
  const xWin = window.open('', '_blank'); // open now, inside the click, so popup blockers allow it
  const copied = await copyCard(card);
  const q = `text=${encodeURIComponent(shareText(card.result))}&url=${encodeURIComponent(SITE_URL)}`;
  const href = `https://x.com/intent/post?${q}`;
  if (xWin) { xWin.opener = null; xWin.location.href = href; } else window.open(href, '_blank', 'noopener');
  shareUi.note.textContent = copied ? 'Card copied: paste it into your post (Ctrl/Cmd + V).' : 'Save the card with the share button, then attach it to your post.';
};

function showOverlay(text = '') { // onchain payouts get one short line; everything else is on the card
  document.body.classList.add('result'); // the result card owns the center; hide the status banner
  ui.ovText.textContent = text;
  ui.overlay.style.display = 'flex';
  updateHud();
  showCard();
}

const setVerify = (txt) => { ui.verify.querySelector('span').textContent = txt; }; // keeps the shield icon
// Post-round fairness check: reveal the whole board. Onchain this is a KMS public decryption of the
// 9 encrypted rows that were committed in startGame — before the first step.
let revealProof = null;
async function revealBoard() {
  if (MODE === 'chain' && revealProof) { // second click: record the verified board onchain
    ui.verify.disabled = true;
    try { await chainApi.publishBoard(chainGameId, revealProof, stage); setVerify('Recorded onchain ✓'); }
    catch (e) { ui.verify.disabled = false; ui.ovText.textContent = errText(e); }
    return;
  }
  let masks = board.masks;
  if (MODE === 'chain') {
    ui.verify.disabled = true; setVerify('Decrypting…');
    try {
      const r = await chainApi.revealBoard(chainGameId, stage);
      masks = r.masks; revealProof = r.proof;
    } catch (e) {
      ui.verify.disabled = false; setVerify('Verify');
      ui.ovText.textContent = errText(e);
      return;
    }
  }
  for (const t of allTiles) {
    if (t.state === 'safe' || t.state === 'trap') continue;
    paint(t, R.isTrap(masks[t.r], t.c) ? 'revealTrap' : 'revealSafe');
  }
  ui.overlay.classList.add('verified'); // tuck the card away so the revealed board is visible
  const consistent = R.boardMatchesPath(masks, state.path);
  const cluesOk = R.cluesMatchBoard(masks, state.clues);
  const clueNote = state.clues.length ? ` Your ${state.clues.length} private clue${state.clues.length > 1 ? 's' : ''} match it too.` : '';
  ui.ovText.textContent = !consistent ? '⚠ Board does not match your steps!'
    : !cluesOk ? '⚠ Board does not match your clues!'
      : `✓ Board matches all ${state.path.length} of your steps: it was fixed before your first move.${clueNote}`;
  if (MODE === 'chain' && chainApi.autoPlay()) { // the session key records it: no wallet prompt
    setVerify('Recording…');
    try { await chainApi.publishBoard(chainGameId, revealProof, stage); setVerify('Recorded onchain ✓'); }
    catch (e) { ui.verify.disabled = false; setVerify('Record onchain'); console.error(e); }
  } else if (MODE === 'chain') { ui.verify.disabled = false; setVerify('Record onchain'); }
  else { ui.verify.disabled = true; setVerify('Verified ✓'); }
}

// ---------- input ----------
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2(9, 9);
let hovered = null;
function pick() {
  const valid = validTargets();
  raycaster.setFromCamera(pointer, camera);
  const hit = raycaster.intersectObjects(valid.map((v) => v.hit), true)[0];
  if (!hit) return null;
  let o = hit.object;
  while (o) {
    const t = hitToTile.get(o);
    if (t) return t;
    if (o === finishIsland) return finishTarget;
    o = o.parent;
  }
  return null;
}
addEventListener('pointermove', (e) => pointer.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1));
renderer.domElement.addEventListener('click', (e) => {
  if (skipDeath) return skipDeath();
  pointer.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  hovered = pick();
  if (!hovered) return;
  if (state.peeking && hovered !== finishTarget) return scout(hovered);
  stepTo(hovered);
});
async function scout(t) {
  state.peeking = false;
  let trap;
  if (MODE === 'chain') {
    state.busy = true; updateHud();
    try { trap = await chainApi.peek(chainGameId, t.c, stage); }
    catch (e) { state.busy = false; return updateHud(errText(e)); }
    state.busy = false;
  } else trap = !!board.traps[t.r][t.c];
  state.peeks -= 1;
  S.sfx.peek();
  paint(t, trap ? 'peekTrap' : 'peekSafe');
  updateHud(trap ? 'SCOUT SAYS: TRAP!<br>AVOID THE RED TILE' : 'SCOUT SAYS:<br>THAT TILE IS SAFE');
}
ui.cashout.onclick = cashOut;
// Keyboard play: 1-5 step on that tile of the next row (any of them walks onto the finish once the last row is
// cleared), P toggles the scout peek, C cashes out. Same rules as clicking: only glowing tiles respond.
addEventListener('keydown', (e) => {
  if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || e.metaKey || e.ctrlKey || e.altKey || skipDeath || !help.hidden) return;
  const n = Number(e.key);
  if (Number.isInteger(n) && n >= 1 && n <= COLS) {
    const t = validTargets().find((v) => v === finishTarget || v.c === n - 1);
    if (!t) return;
    e.preventDefault();
    if (state.peeking && t !== finishTarget) scout(t);
    else stepTo(t);
  } else if (e.key === 'c' || e.key === 'C') {
    if (!ui.cashout.disabled) ui.cashout.click();
  } else if ((e.key === 'p' || e.key === 'P') && !ui.peek.disabled) ui.peek.click();
});
ui.peek.onclick = () => {
  state.peeking = !state.peeking;
  updateHud(state.peeking ? 'SCOUT PEEK: CLICK A TILE<br>TO SECRETLY CHECK IT' : 'PICK A GLOWING TILE');
};
ui.retry.onclick = reset; // practice: straight into a new round; onchain: back to the stake menu
$('toMenu').onclick = () => { menuOpen = MODE === 'practice'; reset(); };
// How to play + what's confidential. Opens once on the first visit (not in the debug gallery).
const help = $('help');
const openHelp = (on) => { help.hidden = !on; if (!on) { try { localStorage.setItem('ows_help_seen', '1'); } catch { /* private mode */ } } };
$('helpBtn').onclick = () => openHelp(true);
$('helpClose').onclick = () => openHelp(false);
help.addEventListener('click', (e) => { if (e.target === help) openHelp(false); });
addEventListener('keydown', (e) => { if (e.key === 'Escape' && !help.hidden) openHelp(false); });
try { if (!localStorage.getItem('ows_help_seen') && !new URLSearchParams(location.search).has('debug')) openHelp(true); } catch { /* private mode */ }
// Sound toggles (music / effects), remembered across visits; M toggles music. Every button gets a soft click.
for (const [id, kind] of [['musicBtn', 'music'], ['sfxBtn', 'sfx']]) $(id).onclick = () => S.settings.toggle(kind);
S.settings.onChange((p) => { $('musicBtn').classList.toggle('off', !p.music); $('sfxBtn').classList.toggle('off', !p.sfx); });
addEventListener('keydown', (e) => {
  if (/INPUT|TEXTAREA/.test(e.target.tagName)) return;
  if (e.key === 'm' || e.key === 'M') S.settings.toggle('music');
  if (skipDeath && (e.key === 'Enter' || e.key === 'Escape' || e.key === ' ')) { e.preventDefault(); skipDeath(); }
});
document.addEventListener('click', (e) => { if (e.target.closest('button')) S.sfx.click(); }, true);
ui.verify.onclick = revealBoard;

// ---------- start menu (centered) ----------
// Before a round the menu covers the scene: pick Practice or Play onchain; onchain it holds the wallet, balance,
// faucet and stake. During a round only a small mode chip stays under the title.
const w = {
  menu: $('menu'), home: $('menuHome'), chain: $('menuChain'), err: $('menuErr'),
  connect: $('connect'), addr: $('menuAddr'), bal: $('bal'), reveal: $('revealBal'), faucet: $('faucet'),
  stake: $('stake'), start: $('startBtn'), practice: $('practiceBtn'), practiceGo: $('practiceGo'),
  chipMode: $('chipMode'), chipWallet: $('chipWallet'), chipAddr: $('addr'), chipBal: $('chipBal'),
};
let balanceShown = false;
function syncWalletUi() {
  const chainOn = MODE === 'chain';
  const show = menuOpen || (chainOn && !state?.started);
  w.menu.hidden = !show;
  document.body.classList.toggle('menu-open', show);
  w.home.hidden = chainOn;
  w.chain.hidden = !chainOn;
  w.chipMode.textContent = (chainOn ? 'SEPOLIA' : 'PRACTICE') + (detective() ? ' · DETECTIVE' : '');
  syncModeToggle();
  w.chipWallet.hidden = !chainOn;
}
const menuError = (msg) => { w.err.textContent = msg || ''; w.err.hidden = !msg; };

// Classic ⇄ Detective toggle at the top of the menu (applies to practice and onchain; remembered across visits).
const modeBtns = [...document.querySelectorAll('.modeToggle button')];
const MODE_NOTE = {
  classic: `Pure nerve · ×1.29 / ×1.94 per row · up to ${R.multiplierAfter(ROWS).toFixed(2)}×`,
  detective: `A private FHE clue before every row · ×1.12 / ×1.54 · up to ${R.multiplierAfter(ROWS, 'detective').toFixed(2)}×`,
};
const detectiveOffline = () => MODE === 'chain' && detective() && !!chainApi && !chainApi.hasMode('detective');
function syncModeToggle() {
  for (const b of modeBtns) b.setAttribute('aria-checked', String(b.dataset.mode === GAME));
  $('modeNote').textContent = detectiveOffline() ? 'Detective is not on Sepolia yet: try it in Practice.' : MODE_NOTE[GAME];
  w.start.disabled = detectiveOffline();
}
for (const b of modeBtns) {
  b.onclick = () => {
    if (state.busy) return;
    GAME = b.dataset.mode;
    try { localStorage.setItem('ows_game', GAME); } catch { /* private mode */ }
    if (MODE === 'chain' && chainApi.hasMode(GAME)) chainApi.useMode(GAME);
    menuError('');
    syncWalletUi();
  };
}
async function refreshBalance(strict = false) {
  if (MODE !== 'chain' || !balanceShown) return null;
  try {
    const bal = await chainApi.balance();
    w.bal.textContent = w.chipBal.textContent = `${chainApi.fmt(bal)} cUSDT`;
    w.reveal.hidden = true;
    return bal;
  } catch (e) { if (strict) throw e; return null; } // background refresh: keep the last value
}
const guard = (fn, label = 'Working…') => async () => {
  if (state.busy) return;
  state.busy = true; updateHud(); menuError(''); setBusy(true, label);
  try { await fn(); } catch (e) {
    console.error(e);
    if (w.menu.hidden) updateHud(errText(e)); else menuError(errText(e));
  }
  state.busy = false; setBusy(false); updateHud(); syncWalletUi();
};
w.practiceGo.onclick = () => { MODE = 'practice'; menuOpen = false; menuError(''); reset(); };
$('menuHelp').onclick = () => openHelp(true);
for (const b of document.querySelectorAll('[data-stake]')) b.onclick = () => { w.stake.value = b.dataset.stake; };
w.connect.onclick = guard(async () => {
  chainApi ??= await import('./chain.js');
  if (chainApi.hasMode(GAME)) chainApi.useMode(GAME);
  const addr = await chainApi.connect(stage);
  MODE = 'chain'; menuOpen = false;
  w.addr.textContent = w.chipAddr.textContent = `${addr.slice(0, 6)}…${addr.slice(-4)}`;
  w.addr.href = w.chipAddr.href = chainApi.explorer(addr);
  reset();
  if (chainApi.balanceUnlocked()) { balanceShown = true; refreshBalance(); } // decrypt grant from earlier today
  const open = await chainApi.findActiveGame(); // a round left open in either mode
  if (open) {
    GAME = open.mode;
    chainApi.useMode(GAME);
    syncWalletUi();
    await resumeGame(open.id);
  }
}, 'Connecting wallet…');
w.practice.onclick = () => { MODE = 'practice'; menuOpen = true; menuError(''); reset(); };
w.reveal.onclick = guard(async () => {
  balanceShown = true;
  stage('Sign once to decrypt your balance…');
  try { await refreshBalance(true); } catch (e) { balanceShown = false; throw e; }
  stage('Balance decrypted privately');
}, 'Sign once to decrypt your balance…');
w.faucet.onclick = guard(async () => { await chainApi.faucet(100, stage); await refreshBalance(); stage('+100 test cUSDT in your encrypted balance'); }, 'Getting test cUSDT…');
w.start.onclick = guard(async () => {
  const stakeAmt = Number(w.stake.value);
  if (!(stakeAmt > 0)) throw new Error('Enter a stake above 0');
  if (stakeAmt > chainApi.MAX_STAKE) throw new Error(`Max stake is ${chainApi.MAX_STAKE} cUSDT`);
  if (!chainApi.hasMode(GAME)) throw new Error('Detective is not on Sepolia yet: try it in Practice');
  // An ERC-7984 transfer with too little balance silently moves 0. If the balance is already decrypted, check it
  // here; otherwise startGame checks the stake that actually landed (no extra wallet prompt either way).
  if (balanceShown) {
    const bal = await refreshBalance(true);
    if (bal !== null && bal < chainApi.toUnits(stakeAmt)) throw new Error(`Not enough cUSDT (you have ${chainApi.fmt(bal)}) — tap +100 test cUSDT`);
  }
  chainGameId = await chainApi.startGame(stakeAmt, stage);
  state.started = true;
  // Detective: the opening clue was computed in startGame; decrypt it (session key) while the board rises.
  const opening = detective() ? chainApi.clue(chainGameId) : null;
  opening?.catch(() => {});
  riseTiles().then(() => { if (opening && state.row < 0 && state.alive) showClue(0, R.START_COL, opening); });
  syncWalletUi();
  refreshBalance();
  stage('Board encrypted onchain. Pick a tile: no more wallet prompts this round!');
}, 'Starting your round…');
// Continue a round left open in an earlier session (e.g. after a reload).
async function resumeGame(id) {
  chainGameId = id;
  const autoOn = await chainApi.adopt(id);
  const g = await chainApi.getGame(id);
  state.started = true;
  state.row = g.row - 1;
  state.mult = g.multiplier;
  state.peeks = g.peekUsed ? 0 : 1;
  const steps = await chainApi.path(id);
  for (const p of steps) if (!p.trap) { paint(tiles[p.row][p.col], 'safe'); state.path.push({ r: p.row, c: p.col, trap: false }); }
  introJob++; state.intro = false; // mid-round: show the board as it is, no rise
  for (const t of allTiles) { t.root.visible = true; t.root.position.copy(t.home); t.root.rotation.set(0, 0, 0); }
  const last = steps.filter((p) => !p.trap).pop();
  if (last) { state.col = last.col; hero.root.position.set(colX(last.col), 0, rowZ(last.row)); }
  syncWalletUi();
  if (g.pending) { // finish the step that was waiting for its decryption
    const t = tiles[g.row][g.pendingCol];
    hero.root.position.set(colX(t.c), 0, rowZ(t.r));
    state.pendingTile = t;
    return stepTo(t);
  }
  stage(`Resumed round #${id} — row ${state.row + 1}/${ROWS}${autoOn ? '' : ' (started elsewhere: each move asks your wallet)'}`);
  // Detective: bring back the clue about the row ahead (decrypted again, privately).
  if (detective() && g.hint && g.hintRow === g.row && BigInt(g.hint) !== 0n) showClue(g.hintRow, g.hintCol, chainApi.clue(id));
}

// ---------- main loop ----------
const clock = new THREE.Clock();
const camFocus = new THREE.Vector3();
const camBase = new THREE.Vector3();
// Death cam: punches in on the trap tile when a trap fires and stays locked there, so a launched hero no longer
// drags the camera away. Eases back out on reset.
const deathCam = { on: false, target: new THREE.Vector3(), z: 0 };
const UP = new THREE.Vector3(0, 1, 0);
// Camera sits off the right side of the bridge so the path runs from lower-left (start) to upper-right (finish).
// Wide overview like the reference: the whole bridge is visible, the camera only drifts a little toward the hero.
const CAM_OFFSET = new THREE.Vector3(10, 7, 8);
let timeScale = 1;
let freezeAt = null, simT = 0; // debug: stop the simulation at an exact game time
// Front view: behind the start, looking down the bridge. Pulled back just far enough that the full bridge width
// fits the narrow horizontal field of view of a portrait screen.
const CAM_FRONT_DIR = new THREE.Vector3(0, 0.6, 0.8).normalize();
function camOffset() {
  if (frontView()) {
    const tanH = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * Math.min(camera.aspect, 0.85);
    return CAM_FRONT_DIR.clone().multiplyScalar((bridgeW / 2 + 0.9) / tanH);
  }
  return CAM_OFFSET.clone().multiplyScalar(camera.aspect < 1.4 ? Math.min(1.8, 1.4 / camera.aspect) : 1);
}
const BOARD_CENTER = new THREE.Vector3(1.2, 0, rowZ(2.5)); // framing anchor tuned against reference/design.png
function focusFor(p) {
  if (frontView()) { // centred on the bridge, a few rows ahead of the hero
    const z = THREE.MathUtils.clamp(p.z - 3.2, finishZ + 1.5, startZ - 4.5);
    return new THREE.Vector3(0, Math.max(Math.min(p.y, 0), -1), z);
  }
  return BOARD_CENTER.clone().lerp(new THREE.Vector3(p.x, Math.max(p.y, -1), p.z), 0.25);
}

function updateHover(t) {
  if (state.intro) { renderer.domElement.style.cursor = 'default'; return; } // the intro animates the tiles itself
  const valid = validTargets();
  raycaster.setFromCamera(pointer, camera);
  hovered = pick();
  for (const tile of allTiles) {
    if (tile.state !== 'hidden') continue;
    if (state.busy && tile.root.position.x !== tile.home.x) continue; // tile being decrypted
    if (valid.includes(tile)) {
      if (tile === hovered) tile.setState('hover', 1);
      else tile.setState('valid', 0.55 + 0.45 * Math.sin(t * 4));
    } else tile.setState('hidden');
  }
  renderer.domElement.style.cursor = hovered ? 'pointer' : 'default';
}

renderer.setAnimationLoop(() => {
  const raw = Math.min(clock.getDelta(), 0.05);
  // Cinematic tempo: ease toward the base speed; bullet time holds ~20% speed for 40% of its length, then eases out.
  cine.base += (cine.target - cine.base) * (1 - Math.exp(-4 * raw));
  let dipK = 0;
  if (cine.dip > 0) { cine.dip = Math.max(0, cine.dip - raw); dipK = Math.min(1, cine.dip / (cine.dipLen * 0.6)); }
  const tempo = cine.base * (1 - 0.8 * dipK * dipK * (3 - 2 * dipK));
  // Hit-stop: the world nearly freezes for a few frames on big impacts (camera shake keeps going).
  let dt = raw * timeScale * tempo;
  if (freeze > 0) { freeze -= raw; dt *= 0.04; }
  if (freezeAt !== null) { simT += dt; if (simT >= freezeAt) { dt = Math.max(0, dt - (simT - freezeAt)); freezeAt = null; timeScale = 0; } }
  const t = clock.elapsedTime;

  carry = 0;
  let overflow = 0;
  for (let i = tweens.length - 1; i >= 0; i--) {
    const tw = tweens[i];
    tw.t += dt;
    if (tw.t >= tw.dur) overflow = Math.max(overflow, tw.t - tw.dur);
    const k = Math.min(1, tw.t / tw.dur);
    tw.fn(k, dt);
    if (k >= 1) { tweens.splice(i, 1); tw.res(); }
  }
  carry = Math.min(overflow, 0.05);
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.v.y -= p.gravity * dt;
    p.v.multiplyScalar(Math.pow(p.drag, dt * 60));
    p.m.position.addScaledVector(p.v, dt);
    if (p.spin) { p.m.rotation.x += p.spin.x * dt; p.m.rotation.y += p.spin.y * dt; p.m.rotation.z += p.spin.z * dt; }
    const age = 1 - p.life / p.max;
    const s = p.size * (1 + p.grow * age);
    if (p.stretch) { // sparks streak along their velocity
      p.m.quaternion.setFromUnitVectors(UP, p.v.clone().normalize());
      p.m.scale.set(s, s * (1 + p.v.length() * 0.5), s);
    } else p.m.scale.setScalar(s);
    if (p.fade) p.m.material.opacity = p.baseOpacity * (1 - age) ** 1.5;
    if ((p.life -= dt) <= 0) { scene.remove(p.m); p.m.material.dispose(); particles.splice(i, 1); }
  }
  for (const u of updaters) u.update(t);
  for (const u of tempUpdaters) u.update(t, dt);
  for (const c of clouds) c.position.x += Math.sin(t * 0.1 + c.position.z) * c.userData.drift * dt;

  if (state.alive && !state.busy) {
    hero.body.position.y = Math.abs(Math.sin(t * 3)) * 0.05;
    if (!state.done) {
      const d = camera.position.clone().sub(hero.root.position);
      targetYaw = faceAngle(d.x, d.z);
    }
  } else hero.body.position.y = 0;
  if (state.alive) {
    let diff = targetYaw - hero.root.rotation.y;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    hero.root.rotation.y += diff * Math.min(1, dt * 10);
  }

  // Follow only while the hero is on the board; a launched hero shouldn't drag the camera away.
  deathCam.z += ((deathCam.on ? 1 : 0) - deathCam.z) * (1 - Math.exp(-(deathCam.on ? 5 : 2.5) * raw));
  const follow = hero.root.position.y > -2 && hero.root.position.y < 6 ? hero.root.position : camFocus;
  const focus = focusFor(deathCam.on ? deathCam.target : follow).lerp(deathCam.target, 0.9 * deathCam.z);
  const offset = camOffset().multiplyScalar(1 - (frontView() ? 0.42 : 0.55) * deathCam.z);
  const camRate = 1 - Math.exp(-(deathCam.on ? 6 : 3) * raw);
  camFocus.lerp(focus, camRate);
  camBase.lerp(camFocus.clone().add(offset), camRate);
  shakeAmt *= Math.exp(-7 * raw);
  const j = shakeAmt * 0.6;
  camera.position.copy(camBase).add(new THREE.Vector3((Math.random() - 0.5) * j, (Math.random() - 0.5) * j, (Math.random() - 0.5) * j));
  camera.lookAt(camFocus);
  camera.rotateZ((Math.random() - 0.5) * shakeAmt * 0.05);

  updateHover(t);
  composer.render();
  if (shot.grab) grabFrame();
});

// Debug handle for scripted testing in the console.
const TRAP_START = 0.13 + 0.42 + 0.24 + 1.1 + 0.14 + 0.45; // hop + decrypt + reveal beat + anticipation
window.game = {
  audio: S,
  get lastResult() { return lastResult; }, get shot() { return shot; },
  async cardDataUrl() { const k = await cardFor(lastResult); return new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(k.blob); }); },
  get board() { return board; }, get state() { return state; },
  step: (r, c) => stepTo(r === ROWS ? finishTarget : tiles[r][c]),
  scout: (r, c) => scout(tiles[r][c]),
  decryptDemo: (r = 0, c = 2, sec = 6) => suspense(tiles[r][c], new Promise((res) => setTimeout(res, sec * 1000))), // preview the onchain wait
  forceTrap: (r, c, type) => { board.traps[r][c] = type; board.masks[r] = type ? board.masks[r] | (1 << c) : board.masks[r] & ~(1 << c); },
  slowmo: (s) => { timeScale = s; },
  TRAP_TYPES, hero,
  // capture(type, sec): restart, die on (0,2) to `type`, and freeze the world `sec` after the trap fires.
  capture(type, sec) { reset(); board.traps[0][2] = type; timeScale = 1; simT = 0; freezeAt = TRAP_START + sec; stepTo(tiles[0][2]); },
  resume() { timeScale = 1; freezeAt = null; },
  get frozen() { return timeScale === 0; }, get simT() { return simT; },
  reset: () => reset(),
  camera, scene, CAM_OFFSET, BOARD_CENTER, renderer,
  // Debug gallery helpers (debug.js): play one death / the win from any tile, switch camera framing.
  playTrap(type, r = 0, c = 2) {
    placeHero(r, c);
    board.traps[r][c] = type; board.masks[r] |= 1 << c;
    return stepTo(tiles[r][c]);
  },
  playWin(c = 2) { placeHero(ROWS, c); return stepTo(finishTarget); },
  setCamMode(mode) { camMode = mode; fitCamera(); snapCamera(); },
  get camMode() { return camMode; },
  get timeScale() { return timeScale; },
  hideOverlay() { ui.overlay.style.display = 'none'; },
  ROWS, COLS,
};
// Fresh round with the hero already standing on row r-1, column c (row 0 = start island).
function placeHero(r, c) {
  reset();
  freezeAt = null;
  for (let i = 0; i < r; i++) { paint(tiles[i][c], 'safe'); state.path.push({ r: i, c, trap: false }); }
  if (r > 0) { state.row = r - 1; state.col = c; hero.root.position.set(colX(c), 0, rowZ(r - 1)); }
  snapCamera();
}
function snapCamera() {
  camFocus.copy(focusFor(hero.root.position));
  camBase.copy(camFocus).add(camOffset());
}
if (new URLSearchParams(location.search).has('debug') && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) {
  import('./debug.js').then((d) => d.mount(window.game));
}

reset();
camFocus.copy(focusFor(hero.root.position));
camBase.copy(camFocus).add(camOffset());
camera.position.copy(camBase);
