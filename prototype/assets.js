// "One Wrong Step" — 3D asset library. Target look: reference/design.png.
// Conventions: world units, floor tile = 1.6 x 1.6, characters face -Z with feet at y = 0.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

// ───────────────────────── vendor GLBs ─────────────────────────
// chest_gold.glb (Quaternius, CC0) and glove.glb (Zsky, CC-BY 3.0) — see models/vendor/CREDITS.md.
const GLB = {};
let preloadPromise = null;
/** Loads the GLBs used by createChest()/createGauntlet(). Await once before building the scene; factories stay synchronous
 *  (and fall back to procedural versions if a file is missing). */
export function preloadAssets() {
  if (preloadPromise) return preloadPromise;
  const loader = new GLTFLoader();
  const load = (key, url) => loader.loadAsync(new URL(url, import.meta.url).href)
    .then((g) => { GLB[key] = g.scene; })
    .catch((e) => console.warn(`[assets] could not load ${url}; using procedural fallback`, e));
  preloadPromise = Promise.all([load('chest', './models/vendor/chest_gold.glb'), load('glove', './models/vendor/glove.glb')]).then(() => {});
  return preloadPromise;
}

// ───────────────────────── helpers ─────────────────────────
const { clamp, lerp } = THREE.MathUtils;
const TAU = Math.PI * 2;

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shadows(root, cast = true, receive = true) {
  root.traverse((o) => {
    if (o.isMesh && !o.userData.noShadow) { o.castShadow = cast; o.receiveShadow = receive; }
  });
  return root;
}

function M(geo, mat, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  return m;
}

// Sample a list of [t, hex] colour stops (interpolated in linear space).
function makeRamp(stops) {
  const cs = stops.map(([t, hex]) => [t, new THREE.Color().setHex(hex, THREE.LinearSRGBColorSpace)]); // keep sRGB values, blend, then linearise
  const out = new THREE.Color();
  return (t) => {
    if (t <= cs[0][0]) return out.copy(cs[0][1]).convertSRGBToLinear();
    for (let i = 1; i < cs.length; i++) {
      if (t <= cs[i][0]) {
        const k = (t - cs[i - 1][0]) / (cs[i][0] - cs[i - 1][0]);
        return out.copy(cs[i - 1][1]).lerp(cs[i][1], k * k * (3 - 2 * k)).convertSRGBToLinear();
      }
    }
    return out.copy(cs[cs.length - 1][1]).convertSRGBToLinear();
  };
}

// Bake per-vertex colours: fn(x, y, z, colorOut) or a ramp over y (+ yOffset).
function paint(geo, fn) {
  const p = geo.attributes.position;
  const col = new Float32Array(p.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    const r = fn(p.getX(i), p.getY(i), p.getZ(i), c) || c;
    col[i * 3] = r.r; col[i * 3 + 1] = r.g; col[i * 3 + 2] = r.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

// Glossy "jelly toy" material: vertex-colour gradient, clearcoat, a little self-illumination
// (keeps the saturated illustrated look under ACES) and a soft pale fresnel rim.
function jellyMaterial({ glow = 0.17, rim = 0.2, warm = 0.45, roughness = 0.34, vertexColors = true, color = 0xe6e6e6 } = {}) {
  const m = new THREE.MeshPhysicalMaterial({
    color, vertexColors, roughness, metalness: 0, clearcoat: 0.9, clearcoatRoughness: 0.28,
  });
  const u = { uGlow: { value: glow }, uRim: { value: rim }, uWarm: { value: warm } };
  m.userData.u = u;
  m.onBeforeCompile = (s) => {
    s.uniforms.uGlow = u.uGlow; s.uniforms.uRim = u.uRim; s.uniforms.uWarm = u.uWarm;
    s.fragmentShader = 'uniform float uGlow;\nuniform float uRim;\nuniform float uWarm;\n' + s.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>
       float jf = pow(1.0 - clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0), 2.6);
       totalEmissiveRadiance += diffuseColor.rgb * uGlow + mix(diffuseColor.rgb, vec3(1.0), 0.3) * jf * uRim;
       #ifdef USE_COLOR
       totalEmissiveRadiance += diffuseColor.rgb * uWarm * smoothstep(0.05, 0.55, vColor.r - vColor.b);
       #endif`,
    );
  };
  return m;
}

function canvasTex(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

function rrect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// HDR colour (values > 1 so it clears the bloom threshold).
const hdr = (r, g, b) => new THREE.Color().setRGB(r, g, b, THREE.LinearSRGBColorSpace);

// ───────────────────────── shared materials ─────────────────────────
const lazy = (make) => { let v; return () => (v ??= make()); };

const goldMat = lazy(() => new THREE.MeshPhysicalMaterial({
  color: 0xe89a18, metalness: 0.3, roughness: 0.34, clearcoat: 0.5, clearcoatRoughness: 0.25,
  emissive: 0xc46a00, emissiveIntensity: 0.22,
}));
const goldDarkMat = lazy(() => new THREE.MeshPhysicalMaterial({
  color: 0xcc7a14, metalness: 0.3, roughness: 0.4, emissive: 0x9a4a00, emissiveIntensity: 0.2,
}));
const coinMat = lazy(() => new THREE.MeshPhysicalMaterial({
  color: 0xf0a81c, metalness: 0.35, roughness: 0.26, clearcoat: 0.7, clearcoatRoughness: 0.2,
  emissive: 0xd07a00, emissiveIntensity: 0.25,
}));
const poleMat = lazy(() => new THREE.MeshStandardMaterial({ color: 0x85522f, roughness: 0.6 }));
const knobMat = lazy(() => new THREE.MeshStandardMaterial({ color: 0x9a6a3c, roughness: 0.45 }));
const creamMat = lazy(() => new THREE.MeshStandardMaterial({ color: 0xe4d9cc, roughness: 0.85 }));
const creamShadedMat = lazy(() => new THREE.MeshStandardMaterial({ color: 0xe4d9cc, roughness: 0.85, vertexColors: true }));
const rockMat = lazy(() => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, flatShading: true, side: THREE.DoubleSide }));
const ironMat = lazy(() => new THREE.MeshPhysicalMaterial({
  color: 0x555a68, metalness: 0.55, roughness: 0.42, clearcoat: 0.5, clearcoatRoughness: 0.35,
}));
const steelMat = lazy(() => new THREE.MeshPhysicalMaterial({
  color: 0xd3d8e2, metalness: 0.6, roughness: 0.22, clearcoat: 0.5, emissive: 0x7f8794, emissiveIntensity: 0.3,
}));
const darkMat = lazy(() => new THREE.MeshStandardMaterial({ color: 0x1b1a22, roughness: 0.6 }));

const woodTex = lazy(() => {
  const t = canvasTex(256, 256, (g, w, h) => {
    g.fillStyle = '#7a3f20'; g.fillRect(0, 0, w, h);
    const r = rng(7);
    for (let i = 0; i < 4; i++) {
      const y = (i * h) / 4;
      g.fillStyle = ['#7e4424', '#733a1e', '#844a28', '#6e371c'][i];
      g.fillRect(0, y, w, h / 4);
      g.fillStyle = 'rgba(50,22,8,0.6)'; g.fillRect(0, y, w, 6);
      g.fillStyle = 'rgba(255,220,170,0.18)'; g.fillRect(0, y + 5, w, 4);
      for (let k = 0; k < 7; k++) {
        g.fillStyle = `rgba(80,40,20,${0.06 + r() * 0.1})`;
        g.fillRect(r() * w, y + 12 + r() * (h / 4 - 22), 30 + r() * 90, 2);
      }
    }
  });
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
});
const woodMat = lazy(() => new THREE.MeshStandardMaterial({ map: woodTex(), roughness: 0.7, side: THREE.DoubleSide }));

const starTex = lazy(() => canvasTex(128, 128, (g, w, h) => {
  g.translate(w / 2, h / 2);
  const grd = g.createRadialGradient(0, 0, 0, 0, 0, 60);
  grd.addColorStop(0, 'rgba(255,255,255,0.9)'); grd.addColorStop(0.25, 'rgba(255,250,220,0.25)'); grd.addColorStop(1, 'rgba(255,240,200,0)');
  g.fillStyle = grd; g.fillRect(-64, -64, 128, 128);
  g.fillStyle = '#fff';
  g.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4, rr = i % 2 ? 7 : 58;
    g.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
  }
  g.closePath(); g.fill();
}));
const softTex = lazy(() => canvasTex(128, 128, (g) => {
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, 'rgba(255,255,255,1)'); grd.addColorStop(0.4, 'rgba(255,255,255,0.35)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd; g.fillRect(0, 0, 128, 128);
}));

// ───────────────────────── characters ─────────────────────────
// Gumdrop profile: radius as a function of height. Bottom-heavy superellipse with a domed top.
function bodyProfile({ y0, y1, wBot, wTop, pBot = 3.2, pTop = 2.2 }) {
  return (y) => {
    const t = clamp((y - y0) / (y1 - y0), 0, 1);
    const w = lerp(wBot, wTop, t * t * (3 - 2 * t));
    const u = Math.abs(2 * t - 1);
    const p = t < 0.5 ? pBot : pTop;
    return w * Math.pow(Math.max(0, 1 - Math.pow(u, p)), 1 / p);
  };
}

function latheFromProfile(R, y0, y1, n = 96, seg = 56) {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const u = i / n, t = lerp(u, 0.5 - 0.5 * Math.cos(Math.PI * u), 0.6); // denser at the caps, still fine in the middle
    const y = lerp(y0, y1, t);
    pts.push(new THREE.Vector2(i === 0 || i === n ? 0.0001 : R(y), y));
  }
  return new THREE.LatheGeometry(pts, seg);
}

const eyeMat = lazy(() => new THREE.MeshPhysicalMaterial({ color: 0x16131c, roughness: 0.15, clearcoat: 1 }));
const whiteMat = lazy(() => new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3, emissive: 0xffffff, emissiveIntensity: 0.35 }));
const mouthMat = lazy(() => new THREE.MeshStandardMaterial({ color: 0x7c2430, roughness: 0.5 }));
const tongueMat = lazy(() => new THREE.MeshStandardMaterial({ color: 0xff7f8f, roughness: 0.5 }));
const cheekMat = lazy(() => new THREE.MeshBasicMaterial({ color: 0xff6f8a, transparent: true, opacity: 0.5, depthWrite: false, map: softTex() }));
const unitSphere = lazy(() => new THREE.SphereGeometry(1, 24, 16));

// ── face painter ──
// Styles: 'hero' (tall glossy oval eyes, no mouth when idle), 'pink' (round eyes + open smile), 'yellow' (happy closed eyes).
const FACE_MOODS = ['idle', 'happy', 'shocked'];
const FACE_W = 512, FACE_H = 360;
const FACE_STYLE = {
  hero: { ex: 94, ey: 170, rx: 39, ry: 68, my: 292, mw: 40, blush: 0 },
  pink: { ex: 64, ey: 150, rx: 30, ry: 37, my: 236, mw: 40, blush: 1 },
  yellow: { ex: 64, ey: 150, rx: 30, ry: 37, my: 236, mw: 42, blush: 1 },
};
// which moods have open eyes (and can therefore blink)
const FACE_OPEN = {
  hero: { idle: true, shocked: true }, pink: { idle: true, shocked: true }, yellow: { shocked: true },
};
const faceCache = {};
function faceTex(style, key) {
  const id = style + ':' + key;
  if (faceCache[id]) return faceCache[id];
  const st = FACE_STYLE[style], cx = FACE_W / 2;
  const blink = key.endsWith('Blink'), mood = blink ? key.slice(0, -5) : key;
  const eyesClosed = mood === 'happy' || (style === 'yellow' && mood === 'idle');
  const t = canvasTex(FACE_W, FACE_H, (g) => {
    g.clearRect(0, 0, FACE_W, FACE_H);
    g.lineCap = g.lineJoin = 'round';
    const ell = (x, y, rx, ry) => { g.beginPath(); g.ellipse(x, y, rx, ry, 0, 0, TAU); };
    if (st.blush) for (const sgn of [-1, 1]) {
      const bx = cx + sgn * (st.ex + 62), by = st.ey + 52;
      const grd = g.createRadialGradient(bx, by, 2, bx, by, 40);
      grd.addColorStop(0, 'rgba(255,105,130,0.62)'); grd.addColorStop(0.6, 'rgba(255,110,135,0.34)'); grd.addColorStop(1, 'rgba(255,120,140,0)');
      g.save(); g.translate(bx, by); g.scale(1, 0.62); g.translate(-bx, -by);
      g.fillStyle = grd; ell(bx, by, 40, 40); g.fill(); g.restore();
    }
    for (const sgn of [-1, 1]) {
      const x = cx + sgn * st.ex, y = st.ey, { rx, ry } = st;
      if (blink) {                                   // closed lid: gentle downward curve
        g.strokeStyle = '#1b1620'; g.lineWidth = 9;
        g.beginPath(); g.moveTo(x - rx * 0.95, y + 2); g.quadraticCurveTo(x, y + ry * 0.32, x + rx * 0.95, y + 2); g.stroke();
      } else if (eyesClosed) {                       // happy ∩ arcs
        g.strokeStyle = '#1b1620'; g.lineWidth = 11;
        g.beginPath(); g.moveTo(x - rx * 1.05, y + 10); g.quadraticCurveTo(x, y - Math.min(ry, 36) * 1.15, x + rx * 1.05, y + 10); g.stroke();
      } else if (mood === 'shocked') {               // wide white eye, small pupil
        g.fillStyle = '#ffffff'; g.strokeStyle = '#1b1620'; g.lineWidth = 5;
        ell(x, y, rx * 1.2, Math.max(ry, rx * 1.3) * 1.02); g.fill(); g.stroke();
        g.fillStyle = '#1b1620'; ell(x, y + 2, rx * 0.42, rx * 0.5); g.fill();
        g.fillStyle = '#ffffff'; ell(x + rx * 0.14, y - rx * 0.16, rx * 0.13, rx * 0.13); g.fill();
      } else {                                       // big glossy black oval with two specular dots
        const grd = g.createRadialGradient(x - rx * 0.2, y - ry * 0.3, 2, x, y, ry * 1.1);
        grd.addColorStop(0, '#2a2433'); grd.addColorStop(0.55, '#15121b'); grd.addColorStop(1, '#0b090f');
        g.fillStyle = grd; ell(x, y, rx, ry); g.fill();
        g.fillStyle = 'rgba(120,150,255,0.28)';      // soft cool reflection along the bottom
        g.save(); ell(x, y, rx, ry); g.clip(); ell(x, y + ry * 0.95, rx * 0.9, ry * 0.42); g.fill(); g.restore();
        g.fillStyle = '#ffffff';
        ell(x + rx * 0.22, y - ry * 0.46, rx * 0.36, Math.min(ry, rx * 1.4) * 0.3); g.fill();
        ell(x - rx * 0.34, y + ry * 0.36, rx * 0.15, rx * 0.15); g.fill();
      }
    }
    // mouth
    const mx = cx, my = st.my, w = st.mw;
    if (mood === 'shocked') {
      g.fillStyle = '#7a2030'; ell(mx, my + 4, w * 0.5, w * 0.62); g.fill();
      g.save(); ell(mx, my + 4, w * 0.5, w * 0.62); g.clip(); g.fillStyle = '#ff8a96'; ell(mx, my + w * 0.62, w * 0.42, w * 0.34); g.fill(); g.restore();
    } else if (mood === 'happy' || style !== 'hero') {
      const k = mood === 'happy' ? 1.15 : 0.9, ww = w * k;
      g.beginPath();
      g.moveTo(mx - ww, my - 6); g.quadraticCurveTo(mx, my + 4, mx + ww, my - 6);
      g.bezierCurveTo(mx + ww * 0.95, my + ww * 1.05, mx - ww * 0.95, my + ww * 1.05, mx - ww, my - 6);
      g.closePath();
      g.fillStyle = '#7a2030'; g.fill();
      g.save(); g.clip(); g.fillStyle = '#ff8a96'; ell(mx, my + ww * 0.82, ww * 0.62, ww * 0.42); g.fill(); g.restore();
      g.strokeStyle = '#5e1724'; g.lineWidth = 4; g.stroke();
    }
  });
  return (faceCache[id] = t);
}

// Builds the body family shared by the hero and the friends.
function buildCharacter(cfg) {
  const { prof, zs = 0.94, ramp, legH, legR, legX, armY, armLen, armR } = cfg;
  const R = bodyProfile(prof);
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const mat = jellyMaterial(cfg.mat);
  const tint = (yOff = 0) => (x, y) => ramp(y + yOff);

  const torso = M(paint(latheFromProfile(R, prof.y0, prof.y1), tint()), mat);
  torso.scale.z = zs;
  body.add(torso);

  // legs: short rounded stubs
  for (const s of [-1, 1]) {
    const g = new THREE.CapsuleGeometry(legR, legH, 8, 20);
    g.translate(0, legR + legH / 2, 0);
    body.add(M(paint(g, tint()), mat, s * legX, 0, 0.01));
  }

  // arms: stubby ellipsoids on shoulder pivots (rotation.z swings them out / up)
  const arms = [];
  for (const s of [-1, 1]) {
    const pivot = new THREE.Group();
    pivot.position.set(s * (R(armY) - armR * 0.55), armY, 0);
    const g = new THREE.SphereGeometry(1, 20, 14);
    g.scale(armR, armLen / 2, armR);
    g.translate(0, -armLen * 0.36, 0);
    pivot.add(M(paint(g, tint(armY)), mat));
    pivot.rotation.z = s * cfg.armOut;
    pivot.userData.side = s;
    body.add(pivot);
    arms.push(pivot);
  }

  // surface anchor: local +Z = outward normal, +Y = up. a = azimuth (0 = front / -Z).
  const anchor = (a, y, lift = 0) => {
    const g = new THREE.Group();
    const r = R(y) + lift;
    g.position.set(r * Math.sin(a), y, -r * Math.cos(a) * zs);
    const slope = (R(y + 0.01) - R(y - 0.01)) / 0.02;
    g.rotation.order = 'YXZ';
    g.rotation.y = Math.PI - a;
    g.rotation.x = Math.atan(slope);
    body.add(g);
    return g;
  };

  // ── face: 2D-canvas texture on a thin shell that follows the body surface (flush, no floating parts) ──
  const f = cfg.face;
  const A = f.arc ?? 1.0, seg = 28, rows = 14, lift = 0.004;
  const pos = [], nor = [], uv = [], idx = [];
  for (let j = 0; j <= rows; j++) {
    const y = lerp(f.y0, f.y1, j / rows), r = R(y) + lift;
    const slope = (R(y + 0.01) - R(y - 0.01)) / 0.02;
    for (let i = 0; i <= seg; i++) {
      const a = lerp(-A, A, i / seg), sn = Math.sin(a), cs = Math.cos(a);
      pos.push(r * sn, y, -r * cs * zs);
      const n = new THREE.Vector3(sn, -slope, -cs).normalize();
      nor.push(n.x, n.y, n.z);
      uv.push(1 - i / seg, j / rows);
    }
  }
  for (let j = 0; j < rows; j++) for (let i = 0; i < seg; i++) {
    const a = j * (seg + 1) + i, b = a + 1, c = a + seg + 1, d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  const faceGeo = new THREE.BufferGeometry();
  faceGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  faceGeo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  faceGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  faceGeo.setIndex(idx);
  const faceMat = new THREE.MeshPhysicalMaterial({
    map: faceTex(f.style, 'idle'), transparent: true, depthWrite: false, roughness: 0.25, clearcoat: 0.6,
    emissive: 0xffffff, emissiveMap: faceTex(f.style, 'idle'), emissiveIntensity: 0.3,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  const face = M(faceGeo, faceMat);
  face.userData.noShadow = true; face.renderOrder = 1;
  body.add(face);

  let mood = 'idle', shown = '';
  const show = (key) => {
    if (key === shown) return;
    shown = key;
    faceMat.map = faceMat.emissiveMap = faceTex(f.style, key);
  };
  const setMood = (m) => { mood = FACE_MOODS.includes(m) ? m : 'idle'; show(mood); };
  const blinkPhase = (buildCharacter.n = (buildCharacter.n || 0) + 1) * 1.37;
  const updateFace = (t) => {
    // quick blink every ~3.6 s (two frames' worth), only for open-eyed moods
    const k = (t + blinkPhase) % 3.6;
    show(k < 0.13 && FACE_OPEN[f.style][mood] ? mood + 'Blink' : mood);
  };
  setMood('idle');
  return { root, body, mat, arms, anchor, R, setMood, updateFace, getMood: () => mood };  return { root, body, mat, arms, anchor, R, setMood, getMood: () => mood };
}

const heroRamp = makeRamp([
  [0.0, 0xf45a2e], [0.22, 0xff7a3a], [0.36, 0xff8248], [0.45, 0xf2848e], [0.52, 0xc48ee0],
  [0.61, 0x6aa6ee], [0.72, 0x4aa8f0], [1.4, 0x58b8f6],
]);

function buildHat() {
  // Bucket hat: yellow dome + wide, slightly drooping brim; soft green→teal tint only near the top of the dome.
  const p = [];
  const v = (r, y) => p.push(new THREE.Vector2(r, y));
  v(0.25, -0.015); v(0.36, -0.034); v(0.435, -0.056); v(0.465, -0.062); v(0.484, -0.043); v(0.478, -0.015);
  v(0.445, 0.004); v(0.39, 0.03); v(0.352, 0.054); v(0.338, 0.08);
  const cr = 0.33, ch = 0.37, y0 = 0.08;
  for (let i = 1; i <= 20; i++) {
    const a = (i / 20) * (Math.PI / 2);
    v(Math.max(0.0001, cr * Math.pow(Math.cos(a), 0.6)), y0 + (ch - y0) * Math.sin(a));
  }
  const geo = new THREE.LatheGeometry(p, 56);
  const dome = makeRamp([[0, 0xf7c23a], [0.45, 0xf3c83e], [0.7, 0xc4cf55], [0.88, 0x86c98a], [1, 0x5fc0b4]]);
  const under = new THREE.Color(0xe39a26).convertSRGBToLinear();
  paint(geo, (x, y, z, c) => {
    const r = Math.hypot(x, z);
    const g = clamp((y - y0) / (ch - y0) + (x / cr) * 0.14 - (z / cr) * 0.06, 0, 1);
    c.copy(dome(g));
    return y < -0.01 && r < 0.465 ? c.copy(under) : c;
  });
  const mat = jellyMaterial({ glow: 0.4, rim: 0.1, warm: 0.1, roughness: 0.5, color: 0xdcdcdc });
  mat.clearcoat = 0.35; mat.side = THREE.DoubleSide;
  const hat = M(geo, mat);
  return { hat, mat };
}

export function createHero() {
  const ch = buildCharacter({
    prof: { y0: 0.25, y1: 1.38, wBot: 0.385, wTop: 0.315, pBot: 5.5, pTop: 2.6 },
    ramp: heroRamp, legH: 0.24, legR: 0.118, legX: 0.175, mat: { glow: 0.42, rim: 0.22, warm: 0.25 },
    armY: 0.66, armLen: 0.36, armR: 0.095, armOut: 0.32,
    face: { style: 'hero', y0: 0.64, y1: 1.08, arc: 0.95 },
  });
  const { hat, mat: hatMat } = buildHat();
  hat.position.set(0, 1.1, 0.03);
  hat.rotation.set(0.13, 0, -0.05);
  ch.body.add(hat);
  shadows(ch.root);

  const mats = [ch.mat, hatMat];
  const base = mats.map((m) => ({ color: m.color.getHex(), glow: m.userData.u.uGlow.value, rim: m.userData.u.uRim.value, rough: m.roughness, cc: m.clearcoat }));
  let charred = false;
  function setCharred(on) {
    charred = !!on;
    mats.forEach((m, i) => {
      m.color.set(on ? 0x2a2523 : base[i].color);
      m.userData.u.uGlow.value = on ? 0.05 : base[i].glow;
      m.userData.u.uRim.value = on ? 0.08 : base[i].rim;
      m.roughness = on ? 0.9 : base[i].rough;
      m.clearcoat = on ? 0.05 : base[i].cc;
    });
    if (on) ch.setMood('shocked');
  }
  return { root: ch.root, body: ch.body, hat, arms: ch.arms, R: ch.R, setCharred, setMood: ch.setMood, update: ch.updateFace, isCharred: () => charred };
}

const FRIENDS = {
  pink: {
    ramp: makeRamp([[0, 0xf49cbe], [0.35, 0xf8aecc], [0.75, 0xf8b0ce], [1.1, 0xfbc2da]]),
    scale: 0.92, idleEyes: 'open', armUp: [2.25, 2.05],
  },
  yellow: {
    ramp: makeRamp([[0, 0xf5cf56], [0.35, 0xf9dd6a], [0.75, 0xf9dd6a], [1.1, 0xfbe686]]),
    scale: 1.0, idleEyes: 'arc', armUp: [0.5, 2.5],
  },
};

export function createFriend(kind = 'pink') {
  const k = FRIENDS[kind] || FRIENDS.pink;
  const ch = buildCharacter({
    prof: { y0: 0.15, y1: 1.06, wBot: 0.3, wTop: 0.265, pBot: 5, pTop: 2.5 },
    ramp: k.ramp, legH: 0.13, legR: 0.095, legX: 0.135,
    armY: 0.56, armLen: 0.3, armR: 0.078, armOut: 0.5,
    mat: { glow: 0.4, rim: 0.2, warm: 0.1, color: 0xf0f0f0 },
    face: { style: kind === 'yellow' ? 'yellow' : 'pink', y0: 0.48, y1: 0.92, arc: 1.05 },
  });
  ch.root.scale.setScalar(k.scale);
  shadows(ch.root);
  const [l, r] = ch.arms; // l: -X side, r: +X side
  const pose = (t) => {
    l.rotation.z = -k.armUp[0] - (k.armUp[0] > 1 ? Math.sin(t * 7) * 0.22 : Math.sin(t * 2) * 0.05);
    r.rotation.z = k.armUp[1] + Math.sin(t * 7 + 0.8) * 0.25;
  };
  const update = (t) => { pose(t); ch.updateFace(t); };
  pose(0);
  return { root: ch.root, body: ch.body, arms: ch.arms, setMood: ch.setMood, update };
}

// ───────────────────────── tiles ─────────────────────────
const TILE_W = 1.54, TILE_H = 0.64;
// baked soft shading: lighter top, cooler/darker sides fading toward the bottom (like the reference)
function shadeBox(geo, h, side = [0.6, 0.6, 0.72], bottom = 0.78) {
  const n = geo.attributes.normal;
  return paint(geo, (x, y, z, c) => {
    const i = shadeBox.i++;
    const up = clamp(n.getY(i) * 1.6, 0, 1), d = lerp(bottom, 1, clamp((y + h / 2) / h, 0, 1));
    return c.setRGB(lerp(side[0] * d, 1, up), lerp(side[1] * d, 1, up), lerp(side[2] * d, 1, up));
  });
}
shadeBox.i = 0;
const tileGeo = lazy(() => { shadeBox.i = 0; return shadeBox(new RoundedBoxGeometry(TILE_W, TILE_H, TILE_W, 6, 0.15), TILE_H); });
const plateGeo = lazy(() => new THREE.PlaneGeometry(TILE_W, TILE_W).rotateX(-Math.PI / 2));
// white glow plate: soft fill + bright rounded rim (tinted per state)
const plateTex = lazy(() => canvasTex(256, 256, (g, w) => {
  const grd = g.createRadialGradient(w / 2, w / 2, 10, w / 2, w / 2, w * 0.62);
  grd.addColorStop(0, 'rgba(255,255,255,0.12)'); grd.addColorStop(0.55, 'rgba(255,255,255,0.03)'); grd.addColorStop(1, 'rgba(255,255,255,0.1)');
  rrect(g, 16, 16, w - 32, w - 32, 34); g.fillStyle = grd; g.fill();
  g.shadowColor = '#fff'; g.shadowBlur = 14; g.strokeStyle = 'rgba(255,255,255,0.95)'; g.lineWidth = 7;
  rrect(g, 26, 26, w - 52, w - 52, 28); g.stroke(); g.stroke();
}));
const TILE_SHADES = [0xbab5b3, 0xaeaaac, 0xc2bcb7, 0xa6a3aa, 0xb5b0af];
let tileCount = 0;

// state → [body colour, emissive, emissiveIntensity, plate tint (hex), plate strength]
const TILE_STATES = {
  hidden: [null, 0x000000, 0, 0x000000, 0],
  // Selectable tiles glow cyan like the reference's highlighted tiles; hover is brighter still.
  valid: [null, 0x10a8ff, 0.14, 0x5fd0ff, 1.7],
  hover: [0x3fb0f0, 0x10b0ff, 0.32, 0x7fe3ff, 2.8],
  safe: [0x1f9ae6, 0x10b0ff, 0.3, 0x5fd8ff, 2.3],
  trap: [0xdc4a34, 0xff1a0a, 0.2, 0xff7a5a, 3.0],
  peekSafe: [0x3fb866, 0x18c060, 0.3, 0x6dffa8, 2.0],
  peekTrap: [0x6e1c1c, 0x8a0f10, 0.3, 0xff4a3a, 1.4],
  revealSafe: [0x6f96c4, 0x2f7fd0, 0.1, 0x6fc0ff, 0.6],
  revealTrap: [0xb07068, 0xc04030, 0.1, 0xff7a60, 0.6],
};

export function createTile() {
  const baseHex = TILE_SHADES[(tileCount * 7 + ((tileCount / 5) | 0) * 3) % TILE_SHADES.length];
  tileCount++;
  const root = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: baseHex, roughness: 0.72, metalness: 0, vertexColors: true });
  const hit = M(tileGeo(), mat, 0, -TILE_H / 2, 0);
  hit.castShadow = true; hit.receiveShadow = true;
  const plateMat = new THREE.MeshBasicMaterial({
    map: plateTex(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
  });
  const plate = M(plateGeo(), plateMat, 0, 0.004, 0);
  plate.visible = false; plate.renderOrder = 2;
  root.add(hit, plate);
  const tint = new THREE.Color();
  let state = 'hidden';

  function setState(s, pulse = 0) {
    state = TILE_STATES[s] ? s : 'hidden';
    const [body, em, ei, pt, ps] = TILE_STATES[state];
    const p = clamp(pulse, 0, 1);
    mat.color.set(body ?? baseHex);
    mat.emissive.set(em);
    let k = ps, e = ei;
    if (state === 'valid') { k = ps * (0.7 + 0.3 * p); e = ei + 0.12 * p; mat.color.set(baseHex).lerp(tint.set(0x4fb4f0), 0.6 + 0.25 * p); }
    else if (state === 'safe' || state === 'trap') { k = ps * (1 + 0.15 * p); e = ei * (1 + 0.15 * p); }
    mat.emissiveIntensity = e;
    mat.roughness = state === 'safe' || state === 'trap' ? 0.35 : 0.72;
    plate.visible = k > 0.001;
    plateMat.color.set(pt).multiplyScalar(k);
  }
  setState('hidden');
  return { root, hit, setState, getState: () => state };
}

// ───────────────────────── islands & rocks ─────────────────────────
// Floating-island underside: stacked, tapering low-poly strata (top at y = 0) in varied warm tan / gray tones.
const ROCK_TONES = [0xd6a680, 0xc79872, 0xbf957c, 0xb3876a, 0xab8d7c, 0xcaa184];
function rockGeometry(w, d, h, { seed = 1, taper = 0.2, layers = 4 } = {}) {
  const r = rng(seed * 131 + 7);
  const pos = [], col = [];
  const tri = (a, b, c, color) => { pos.push(...a, ...b, ...c); for (let k = 0; k < 3; k++) col.push(color.r, color.g, color.b); };
  const tone = new THREE.Color(), cf = new THREE.Color();
  let yTop = 0, sPrev = 1;
  const hs = Array.from({ length: layers }, (_, i) => (1.25 - i * 0.16) * (0.85 + r() * 0.3));
  const hSum = hs.reduce((a, b) => a + b, 0);
  for (let L = 0; L < layers; L++) {
    const last = L === layers - 1;
    const lh = (hs[L] / hSum) * h;
    const sTop = L === 0 ? 1 : sPrev * (1.02 + r() * 0.05);              // slight ledge over the layer above's bottom
    const sBot = last ? taper * 0.5 : lerp(1, taper, Math.pow((L + 1) / layers, 1.25)) * (0.95 + r() * 0.1);
    const seg = Math.max(7, 12 - L * 2 + Math.floor(r() * 2));
    const off = r() * TAU, ox = L ? (r() - 0.5) * w * 0.07 : 0, oz = L ? (r() - 0.5) * d * 0.07 : 0;
    const ex = lerp(4.5, 2.2, L / layers);
    const ring = (sc, y, jit) => Array.from({ length: seg }, (_, i) => {
      const a = off + (i / seg) * TAU + (r() - 0.5) * 0.25, ca = Math.cos(a), sa = Math.sin(a);
      const rad = Math.pow(Math.pow(Math.abs(ca), ex) + Math.pow(Math.abs(sa), ex), -1 / ex) * sc * (1 + (r() - 0.5) * jit);
      return [ox + ca * rad * w / 2, y + (r() - 0.5) * lh * 0.12 * (jit > 0 ? 1 : 0), oz + sa * rad * d / 2];
    });
    const rings = [ring(sTop, yTop, L ? 0.1 : 0), ring(lerp(sTop, sBot, 0.45) * 1.03, yTop - lh * 0.5, 0.16), ring(sBot, yTop - lh, 0.16)];
    tone.setHex(ROCK_TONES[(seed + L * 2 + Math.floor(r() * 2)) % ROCK_TONES.length]);
    const shade = (k = 1) => cf.copy(tone).multiplyScalar(k * (0.93 + r() * 0.14));
    for (let k = 0; k < 2; k++) for (let i = 0; i < seg; i++) {
      const a = rings[k][i], b = rings[k][(i + 1) % seg], c = rings[k + 1][i], e = rings[k + 1][(i + 1) % seg];
      const dark = k === 1 ? 0.86 : 1;                 // lower half of each stratum leans under → darker
      if ((i + k) % 2) { tri(a, b, c, shade(dark)); tri(b, e, c, shade(dark)); } else { tri(a, b, e, shade(dark)); tri(a, e, c, shade(dark)); }
    }
    const cTop = [ox, yTop, oz], cBot = [ox + (r() - 0.5) * w * 0.05, yTop - lh * (last ? 1.25 : 1.04), oz + (r() - 0.5) * d * 0.05];
    for (let i = 0; i < seg; i++) {
      tri(rings[0][i], cTop, rings[0][(i + 1) % seg], shade(1.06));            // ledge top
      tri(rings[2][i], rings[2][(i + 1) % seg], cBot, shade(0.74));            // underside
    }
    yTop -= lh; sPrev = sBot;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

// A few small stones hanging in the air below / beside the main rock.
function rockDanglers(w, d, h, seed, count = 4) {
  const r = rng(seed * 977 + 3), g = new THREE.Group();
  for (let i = 0; i < count; i++) {
    const size = (0.2 + r() * 0.26) * clamp(Math.min(w, d) / 3, 0.6, 1.5);
    const geo = new THREE.IcosahedronGeometry(size, 0);
    const p = geo.attributes.position;
    for (let k = 0; k < p.count; k++) p.setXYZ(k, p.getX(k) * (0.8 + r() * 0.5), p.getY(k) * (1.0 + r() * 0.6), p.getZ(k) * (0.8 + r() * 0.5));
    const tone = new THREE.Color(ROCK_TONES[Math.floor(r() * ROCK_TONES.length)]), cf = new THREE.Color();
    const col = [];
    for (let k = 0; k < p.count; k += 3) { cf.copy(tone).multiplyScalar(0.82 + r() * 0.22); for (let q = 0; q < 3; q++) col.push(cf.r, cf.g, cf.b); }
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.computeVertexNormals();
    const a = r() * TAU, depth = 0.4 + r() * 0.65, rad = lerp(0.85, 0.3, depth) + r() * 0.12;
    const m = M(geo, rockMat(), Math.cos(a) * rad * w * 0.5, -h * depth - size, Math.sin(a) * rad * d * 0.5);
    m.rotation.set(r() * 0.6, r() * TAU, r() * 0.6);
    g.add(m);
  }
  return g;
}

function labelDecal(text, width) {
  const tex = canvasTex(1024, 256, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    g.font = 'italic 900 190px "Arial Black", "Trebuchet MS", Arial, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.setTransform(1, 0, -0.12, 1, w / 2 + 14, h / 2 + 8);
    g.fillStyle = 'rgba(255,252,246,0.7)'; g.fillText(text, 3, 6);   // lower highlight = engraved lip
    g.fillStyle = 'rgba(96,86,84,1)'; g.fillText(text, 0, 0);
  });
  const mat = new THREE.MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.9, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(width, width / 4).rotateX(-Math.PI / 2), mat);
  m.receiveShadow = true; m.userData.noShadow = true; m.renderOrder = 1;
  return m;
}

let islandSeed = 11;
/** Floating island. Top surface at y = 0, centred on the origin. Label reads along +X near the +Z edge. */
export function createIsland({ width = 9, depth = 3, label = '', rockHeight, labelX = 0, labelZ, labelRot = 0.0, labelWidth, slab = 0.62 } = {}) {
  const g = new THREE.Group();
  shadeBox.i = 0;
  const top = M(shadeBox(new RoundedBoxGeometry(width, slab, depth, 6, Math.min(0.22, slab / 2 - 0.01)), slab, [0.86, 0.8, 0.78], 0.86), creamShadedMat(), 0, -slab / 2, 0);
  g.add(top);
  const h = rockHeight ?? clamp(Math.min(width, depth) * 0.9, 1.8, 4);
  const sd = islandSeed++;
  // the cream slab overhangs the rock a little on every side
  const rw = width - Math.min(0.9, width * 0.14), rd = depth - Math.min(0.9, depth * 0.16);
  const rock = M(rockGeometry(rw, rd, h, { seed: sd, taper: 0.26, layers: 3 }), rockMat(), 0, -slab + 0.08, 0);
  const stones = rockDanglers(rw, rd, h, sd, Math.round(clamp(width * 0.6, 3, 6)));
  stones.position.y = -slab;
  g.add(rock, stones);
  shadows(g);
  if (label) {
    const lw = labelWidth ?? Math.min(width * 0.7, depth * 1.6, 4.4);
    const d = labelDecal(label, lw);
    d.position.set(labelX, 0.006, labelZ ?? depth * 0.5 - lw / 8 - 0.38);
    d.rotation.y = labelRot;
    g.add(d);
  }
  return g;
}

// wavy cream "drip" skirt under a cap, as on the reference pillars
function dripSkirt(w, d, y, depthAmt, seed) {
  const seg = 64, r = rng(seed), pos = [], idx = [];
  const ph = r() * TAU, ph2 = r() * TAU;
  for (let i = 0; i <= seg; i++) {
    const a = (i / seg) * TAU, c = Math.cos(a), s = Math.sin(a), ex = 5;
    const rad = Math.pow(Math.pow(Math.abs(c), ex) + Math.pow(Math.abs(s), ex), -1 / ex);
    const x = c * rad * (w / 2), z = s * rad * (d / 2);
    const drop = depthAmt * (0.35 + 0.65 * Math.pow(0.5 + 0.5 * Math.sin(a * 6 + ph), 1.5) * (0.7 + 0.3 * Math.sin(a * 2 + ph2)));
    pos.push(x, y, z, x * 0.985, y - Math.max(0.03, drop), z * 0.985, x * 0.86, y - Math.max(0.03, drop) * 0.6, z * 0.86);
  }
  for (let i = 0; i < seg; i++) {
    const a = i * 3;
    idx.push(a, a + 3, a + 1, a + 1, a + 3, a + 4, a + 1, a + 4, a + 2, a + 2, a + 4, a + 5);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, creamMat().clone());
  m.material.side = THREE.DoubleSide;
  return m;
}

/** Small cream-topped rock column (top at y = 0). */
export function createRockPillar({ height = 3, width = 1.5 } = {}) {
  const g = new THREE.Group();
  const cap = 0.42;
  shadeBox.i = 0;
  g.add(M(shadeBox(new RoundedBoxGeometry(width, cap, width, 5, 0.14), cap, [0.88, 0.82, 0.8], 0.9), creamShadedMat(), 0, -cap / 2, 0));
  g.add(dripSkirt(width * 0.985, width * 0.985, -cap + 0.12, 0.3, islandSeed++));
  const sd = islandSeed++, ph = Math.max(0.5, height - cap);
  g.add(M(rockGeometry(width * 0.84, width * 0.84, ph, { seed: sd, taper: 0.42, layers: 3 }), rockMat(), 0, -cap + 0.05, 0));
  const stones = rockDanglers(width * 0.84, width * 0.84, ph, sd, 2);
  stones.position.y = -cap;
  g.add(stones);
  return shadows(g);
}

// ───────────────────────── flag / banner / torch ─────────────────────────
function poleWithBase(height, r = 0.045) {
  const g = new THREE.Group();
  g.add(M(new THREE.CylinderGeometry(r * 0.9, r, height, 12), poleMat(), 0, height / 2, 0));
  const base = M(new THREE.SphereGeometry(0.17, 20, 10, 0, TAU, 0, Math.PI / 2), knobMat());
  base.scale.y = 0.5;
  g.add(base);
  g.add(M(new THREE.TorusGeometry(0.06, 0.025, 8, 16).rotateX(Math.PI / 2), knobMat(), 0, 0.1, 0));
  g.add(M(new THREE.SphereGeometry(0.085, 16, 12), knobMat(), 0, height + 0.05, 0));
  return g;
}

/** Wooden pole (base at y = 0, ~2.6 tall) with a waving coral pennant flying toward +X. */
export function createFlag() {
  const root = poleWithBase(2.55);
  const L = 1.2, H = 0.66;
  const geo = new THREE.PlaneGeometry(L, H, 16, 6);
  geo.translate(L / 2, 0, 0);
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const u = clamp(p.getX(i) / L, 0, 1);
    // pennant: tapers to a point, with a gentle swallow curve on the lower edge
    p.setY(i, p.getY(i) * (1 - 0.86 * Math.pow(u, 1.25)) - 0.06 * Math.sin(u * Math.PI));
  }
  const rest = p.array.slice();
  const ramp = makeRamp([[0, 0xd8402e], [1, 0xe66248]]);
  paint(geo, (x) => ramp(x / L));
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.65 });
  const flag = M(geo, mat, 0.03, 2.22, 0);
  root.add(flag);
  shadows(root);
  function update(t) {
    for (let i = 0; i < p.count; i++) {
      const x = rest[i * 3], u = clamp(x / L, 0, 1);
      p.setZ(i, Math.sin(u * 5.2 - t * 5) * 0.09 * u + Math.sin(u * 9 - t * 7.3) * 0.02 * u);
      p.setY(i, rest[i * 3 + 1] + Math.sin(u * 4 - t * 4) * 0.035 * u);
    }
    p.needsUpdate = true;
    geo.computeVertexNormals();
  }
  update(0);
  return { root, update };
}

const bannerTex = lazy(() => canvasTex(256, 512, (g, w, h) => {
  const shape = (inset) => {
    g.beginPath();
    g.moveTo(inset, inset); g.lineTo(w - inset, inset); g.lineTo(w - inset, h - 120 - inset * 0.45);
    g.lineTo(w / 2, h - inset * 1.5); g.lineTo(inset, h - 120 - inset * 0.45); g.closePath();
  };
  g.clearRect(0, 0, w, h);
  shape(4); g.fillStyle = '#e8c184'; g.fill();              // light border
  shape(20);
  const grd = g.createLinearGradient(0, 0, 0, h);
  grd.addColorStop(0, '#d9463a'); grd.addColorStop(1, '#c93a36');
  g.fillStyle = grd; g.fill();
  g.lineJoin = 'round'; g.strokeStyle = 'rgba(150,30,36,0.6)'; g.lineWidth = 5; shape(34); g.stroke();
  // crown emblem
  const cx = w / 2, cy = 215, s = 58;
  g.fillStyle = '#f2b422'; g.strokeStyle = '#c47c14'; g.lineWidth = 6;
  g.beginPath();
  g.moveTo(cx - s, cy + s * 0.55); g.lineTo(cx - s * 1.05, cy - s * 0.5); g.lineTo(cx - s * 0.48, cy);
  g.lineTo(cx, cy - s * 0.78); g.lineTo(cx + s * 0.48, cy); g.lineTo(cx + s * 1.05, cy - s * 0.5); g.lineTo(cx + s, cy + s * 0.55);
  g.closePath(); g.stroke(); g.fill();
  g.fillStyle = '#f8cc4a';
  for (const [dx, dy] of [[-1.05, -0.5], [0, -0.78], [1.05, -0.5]]) { g.beginPath(); g.arc(cx + dx * s, cy + dy * s, 9, 0, TAU); g.fill(); }
  g.fillStyle = '#d8901a'; g.fillRect(cx - s, cy + s * 0.32, s * 2, s * 0.24);
}));

/** Pole (base at y = 0) with crossbar and a hanging coral crown banner facing ±Z. */
export function createBanner() {
  const root = poleWithBase(2.5, 0.05);
  const barY = 2.28, W = 0.86, H = 1.5;
  const bar = M(new THREE.CylinderGeometry(0.04, 0.04, W + 0.3, 10).rotateZ(Math.PI / 2), poleMat(), 0, barY, 0.06);
  root.add(bar);
  for (const s of [-1, 1]) root.add(M(new THREE.SphereGeometry(0.07, 12, 10), knobMat(), s * (W / 2 + 0.16), barY, 0.06));
  const geo = new THREE.PlaneGeometry(W, H, 6, 14);
  geo.translate(0, -H / 2, 0);
  const p = geo.attributes.position, rest = p.array.slice();
  const mat = new THREE.MeshStandardMaterial({ map: bannerTex(), alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.7 });
  const cloth = M(geo, mat, 0, barY + 0.03, 0.11);
  cloth.customDepthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: bannerTex(), alphaTest: 0.5 });
  root.add(cloth);
  shadows(root);
  function update(t) {
    for (let i = 0; i < p.count; i++) {
      const v = -rest[i * 3 + 1] / H, x = rest[i * 3];
      p.setZ(i, (Math.sin(t * 2.1 + v * 3) * 0.07 + Math.sin(t * 3.7 + x * 4) * 0.015) * v * v + 0.02 * Math.sin(v * Math.PI));
    }
    p.needsUpdate = true;
    geo.computeVertexNormals();
  }
  update(0);
  return { root, update };
}

function teardrop(w, h, seg = 20) {
  const pts = [];
  for (let i = 0; i <= 24; i++) {
    const t = i / 24;
    pts.push(new THREE.Vector2(Math.max(0.0001, w * 2.6 * Math.sqrt(t) * Math.pow(1 - t, 1.15)), t * h));
  }
  return new THREE.LatheGeometry(pts, seg);
}

/** Tapered torch (base at y = 0, flame tip ≈ 2.4) with a flickering stylised flame and warm light. */
export function createTorch() {
  const root = new THREE.Group();
  const wood = new THREE.MeshStandardMaterial({ color: 0x7a4a2e, roughness: 0.6 });
  const cupMat = new THREE.MeshPhysicalMaterial({ color: 0x8a7566, roughness: 0.45, metalness: 0.25, clearcoat: 0.3 });
  root.add(M(new THREE.CylinderGeometry(0.125, 0.045, 0.86, 16), wood, 0, 0.43, 0));
  root.add(M(new THREE.SphereGeometry(0.05, 12, 8), wood, 0, 0.03, 0));
  const cup = new THREE.LatheGeometry([[0.12, 0.8], [0.15, 0.84], [0.21, 0.92], [0.255, 1.04], [0.275, 1.1], [0.25, 1.12], [0.2, 1.08], [0.0001, 1.06]].map(([r, y]) => new THREE.Vector2(r, y)), 24);
  root.add(M(cup, cupMat));
  root.add(M(new THREE.TorusGeometry(0.262, 0.03, 10, 28).rotateX(Math.PI / 2), goldMat(), 0, 1.1, 0));
  root.add(M(new THREE.TorusGeometry(0.135, 0.028, 10, 24).rotateX(Math.PI / 2), goldMat(), 0, 0.82, 0));
  root.add(M(new THREE.TorusGeometry(0.075, 0.02, 8, 20).rotateX(Math.PI / 2), goldMat(), 0, 0.3, 0));
  shadows(root);

  const flame = new THREE.Group();
  flame.position.y = 1.06;
  const layer = (w, h, color, opacity, order, y = 0, x = 0) => {
    const m = M(teardrop(w, h), new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, fog: false }), x, y, 0);
    m.renderOrder = order; m.userData.noShadow = true;
    flame.add(m);
    return m;
  };
  const layers = [
    layer(0.2, 0.72, hdr(1.55, 0.3, 0.04), 0.95, 3),
    layer(0.145, 0.52, hdr(1.75, 0.62, 0.06), 1, 4, 0.02),
    layer(0.09, 0.33, hdr(1.9, 1.15, 0.16), 1, 5, 0.03),
    layer(0.07, 0.34, hdr(1.7, 0.45, 0.08), 0.9, 3, 0.05, 0.13),   // side licks
    layer(0.06, 0.28, hdr(1.7, 0.5, 0.08), 0.9, 3, 0.05, -0.12),
  ];
  const ember = new THREE.Sprite(new THREE.SpriteMaterial({ map: softTex(), color: hdr(0.7, 0.22, 0.04), transparent: true, opacity: 0.3, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }));
  ember.scale.setScalar(1.3); ember.position.y = 0.3; ember.renderOrder = 2;
  flame.add(ember);
  root.add(flame);
  const light = new THREE.PointLight(0xffa040, 4, 7, 1.6);
  light.position.y = 1.45;
  root.add(light);

  function update(t) {
    const n = Math.sin(t * 11) * 0.5 + Math.sin(t * 17.3 + 1.3) * 0.3 + Math.sin(t * 29.1 + 0.4) * 0.2;
    layers.forEach((l, i) => {
      const k = Math.sin(t * (9 + i * 2.3) + i * 1.7);
      l.scale.set(1 + k * 0.06, 1 + n * 0.09 + k * 0.05, 1 + k * 0.06);
      l.rotation.z = Math.sin(t * 5.1 + i) * 0.07 + (i === 3 ? -0.3 : i === 4 ? 0.3 : 0);
      l.rotation.x = Math.sin(t * 4.3 + i * 2) * 0.05;
    });
    light.intensity = 4 + n * 0.9;
    ember.material.opacity = 0.28 + n * 0.05;
  }
  update(0);
  const outer = new THREE.Group();
  root.scale.setScalar(1.35);
  outer.add(root);
  return { root: outer, update, light };
}

// ───────────────────────── treasure chest ─────────────────────────
function keyPlate(w, h) {
  const g = new THREE.Group();
  g.add(M(new RoundedBoxGeometry(w, h, 0.09, 4, 0.04), goldMat()));
  g.add(M(new RoundedBoxGeometry(w * 0.72, h * 0.76, 0.1, 4, 0.03), goldDarkMat(), 0, 0, 0.004));
  const hole = M(new THREE.CircleGeometry(w * 0.15, 16), darkMat(), 0, h * 0.08, 0.056);
  const slot = M(new THREE.PlaneGeometry(w * 0.13, h * 0.3), darkMat(), 0, -h * 0.1, 0.056);
  hole.userData.noShadow = slot.userData.noShadow = true;
  g.add(hole, slot);
  return g;
}

// Quaternius "Chest with Gold" restyled: glossy wood panels, gold frame + lock, emissive coin pile. Lid hinged at the back edge.
function createChestGLB() {
  const outer = new THREE.Group(), root = new THREE.Group();
  outer.add(root);
  const model = GLB.chest.clone(true);
  const woodGloss = new THREE.MeshPhysicalMaterial({ color: 0x8a4a26, roughness: 0.42, clearcoat: 0.7, clearcoatRoughness: 0.3 });
  const pile = new THREE.MeshPhysicalMaterial({
    color: 0xeb9c14, metalness: 0.4, roughness: 0.28, clearcoat: 0.7, emissive: 0xd07800, emissiveIntensity: 0.25,
  });
  const mats = { DarkWood: goldMat(), Wood: woodGloss, Metal: goldDarkMat(), Gold: pile };
  model.traverse((o) => { if (o.isMesh) { o.material = mats[o.material.name] || woodGloss; } });
  const lid = model.getObjectByName('Chest_Top');
  const closedX = -Math.PI / 2;                       // lid mesh shares the base's Z-up frame
  root.add(model);
  // a few gems nestled in the coin pile
  const gemGeo = new THREE.OctahedronGeometry(0.055, 0);
  [[0xff3b5c, -0.26, 0.5, 0.1], [0x35c8ff, 0.2, 0.52, 0.05], [0x4be06a, -0.02, 0.55, -0.1], [0xb46bff, 0.34, 0.48, 0.16], [0xff3b5c, 0.05, 0.5, 0.22], [0x35c8ff, -0.36, 0.47, -0.08]].forEach(([c, x, y, z], i) => {
    const gem = M(gemGeo, new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.08, metalness: 0.1, clearcoat: 1, emissive: c, emissiveIntensity: 0.55, flatShading: true }), x, y, z);
    gem.rotation.set(0.4 + i, i * 1.3, 0.3 * i); gem.scale.set(1, 1.25, 1);
    root.add(gem);
  });
  shadows(root);
  const S = 2.15;                                     // ≈ 2.5 wide, like the reference (1.6 tiles)
  root.scale.setScalar(S);
  const H = 0.53;

  const glow = new THREE.PointLight(0xffc860, 0, 7, 1.8);
  glow.position.set(0, H + 0.4, 0.05);
  root.add(glow);
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: softTex(), color: hdr(1.2, 0.8, 0.3), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }));
  halo.position.set(0, H + 0.35, 0); halo.scale.set(1.5, 1.1, 1); halo.renderOrder = 3;
  root.add(halo);
  const sparkles = [];
  [[-0.62, 0.8, 0.2, 0.22], [0.6, 1.05, -0.1, 0.27], [-0.42, 1.2, -0.2, 0.17], [0.7, 0.55, 0.3, 0.17], [0.12, 1.3, -0.1, 0.15], [-0.72, 0.45, 0.35, 0.13]].forEach(([x, y, z, sz], i) => {
    const m = new THREE.Sprite(new THREE.SpriteMaterial({ map: starTex(), color: hdr(2.2, 2.0, 1.4), transparent: true, opacity: 0, depthWrite: false, fog: false }));
    m.position.set(x, y, z); m.userData.s = sz; m.userData.ph = i * 1.7; m.renderOrder = 4;
    root.add(m); sparkles.push(m);
  });
  let open = 0, time = 0;
  const apply = () => {
    lid.rotation.x = closedX - open * 1.85;           // swings ~106° back about the rear hinge
    glow.intensity = 2.2 * open;
    halo.material.opacity = 0.16 * open;
    pile.emissiveIntensity = 0.25 + 0.45 * open;        // coins glow (and bloom) once the lid is up
    sparkles.forEach((sp) => {
      const tw = 0.7 + 0.3 * Math.sin(time * 3 + sp.userData.ph);
      sp.material.opacity = open * tw;
      sp.scale.setScalar(sp.userData.s * (0.75 + 0.35 * tw));
      sp.material.rotation = Math.sin(time * 0.9 + sp.userData.ph) * 0.25;
    });
  };
  const setOpen = (k) => { open = clamp(k, 0, 1); apply(); };
  const update = (t) => { time = t; apply(); };
  setOpen(0);
  return { root: outer, lid, setOpen, update };
}

/** Wooden chest with gold trim (base at y = 0, front toward +Z, ~2.5 wide x 1.7 deep). setOpen(0..1) swings the lid back on its rear hinge. */
export function createChest() {
  if (GLB.chest) return createChestGLB();
  const root = new THREE.Group();
  const W = 1.7, H = 0.78, D = 1.12, T = 0.17; // T: trim thickness
  const gold = goldMat(), wood = woodMat();

  // body
  const box = M(new RoundedBoxGeometry(W - 0.1, H - 0.04, D - 0.1, 3, 0.04), wood, 0, H / 2, 0);
  root.add(box);
  const rb = (w, h, d, x, y, z, mat = gold, r = 0.05) => { const m = M(new RoundedBoxGeometry(w, h, d, 3, Math.min(r, w / 2 - 0.005, h / 2 - 0.005, d / 2 - 0.005)), mat, x, y, z); root.add(m); return m; };
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    rb(T + 0.05, H + 0.02, T + 0.05, sx * (W / 2 - T / 2), H / 2, sz * (D / 2 - T / 2));      // corner posts
    rb(T + 0.1, 0.13, T + 0.1, sx * (W / 2 - T / 2), 0.065, sz * (D / 2 - T / 2), goldDarkMat()); // feet
  }
  for (const sz of [-1, 1]) {
    rb(W, T * 0.85, T * 0.7, 0, T * 0.42, sz * (D / 2 - T * 0.3));
    rb(W, T * 0.85, T * 0.7, 0, H - T * 0.42, sz * (D / 2 - T * 0.3));
  }
  for (const sx of [-1, 1]) {
    rb(T * 0.7, T * 0.85, D, sx * (W / 2 - T * 0.3), T * 0.42, 0);
    rb(T * 0.7, T * 0.85, D, sx * (W / 2 - T * 0.3), H - T * 0.42, 0);
  }
  const plate = keyPlate(0.34, 0.4);
  plate.position.set(0, H - 0.26, D / 2 + 0.03);
  root.add(plate);

  // dark interior + coins
  const inside = M(new THREE.PlaneGeometry(W - 0.3, D - 0.3).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x5a3018, roughness: 0.9 }), 0, H - 0.2, 0);
  root.add(inside);
  const coins = new THREE.Group();
  const mound = M(new THREE.SphereGeometry(1, 24, 12, 0, TAU, 0, Math.PI / 2), coinMat(), 0, H - 0.2, 0);
  mound.scale.set(W / 2 - 0.2, 0.36, D / 2 - 0.17);
  coins.add(mound);
  const coinGeo = new THREE.CylinderGeometry(0.14, 0.14, 0.045, 20);
  const coinRim = new THREE.TorusGeometry(0.118, 0.022, 8, 20).rotateX(Math.PI / 2);
  const r = rng(42);
  for (let i = 0; i < 34; i++) {
    const c = new THREE.Group();
    c.add(M(coinGeo, coinMat()), M(coinRim, gold, 0, 0.012, 0), M(coinRim, gold, 0, -0.012, 0));
    const a = r() * TAU, rad = Math.sqrt(r()) * 0.92;
    const x = Math.cos(a) * rad * (W / 2 - 0.3), z = Math.sin(a) * rad * (D / 2 - 0.27);
    const hgt = Math.sqrt(Math.max(0, 1 - rad * rad)) * 0.36;
    c.position.set(x, H - 0.2 + hgt + 0.02 + r() * 0.05, z);
    c.rotation.set((r() - 0.5) * 1.5 + 0.35, r() * TAU, (r() - 0.5) * 1.3);
    coins.add(c);
  }
  root.add(coins);

  // lid, hinged along the back top edge
  const lid = new THREE.Group();
  lid.position.set(0, H, -D / 2);
  const Rl = D / 2;
  const lidC = new THREE.Group();          // centred on the lid's axis
  lidC.position.set(0, 0, Rl);
  lid.add(lidC);
  const barrel = new THREE.CylinderGeometry(Rl - 0.045, Rl - 0.045, W - 0.14, 28, 1, false, 0, Math.PI);
  barrel.rotateZ(Math.PI / 2);             // axis → X, arc now spans +Y after the next rotation
  barrel.rotateX(Math.PI / 2);
  // fix UVs so planks run along the lid
  const uv = barrel.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getY(i) * 1.0, uv.getX(i) * 3);
  lidC.add(M(barrel, wood));
  const arch = new THREE.Shape();
  arch.absarc(0, 0, Rl + 0.03, 0, Math.PI, false);
  arch.absarc(0, 0, Rl - 0.2, Math.PI, 0, true);
  const archGeo = new THREE.ExtrudeGeometry(arch, { depth: T + 0.04, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.03, bevelSegments: 3, curveSegments: 28 });
  archGeo.translate(0, 0, -(T + 0.04) / 2);
  archGeo.rotateY(Math.PI / 2);
  for (const sx of [-1, 1]) lidC.add(M(archGeo, gold, sx * (W / 2 - T / 2), 0, 0));
  for (const sz of [-1, 1]) lidC.add(M(new RoundedBoxGeometry(W, T * 0.8, T * 0.75, 3, 0.05), gold, 0, T * 0.4, sz * (Rl - T * 0.32)));
  const lidPlate = keyPlate(0.32, 0.34);
  lidPlate.position.set(0, 0.16, Rl + 0.035);
  lidPlate.rotation.x = -0.12;
  lidC.add(lidPlate);
  root.add(lid);
  shadows(root);
  inside.castShadow = false;

  // glow + sparkles (only when open)
  const glow = new THREE.PointLight(0xffc860, 0, 6, 1.8);
  glow.position.set(0, H + 0.55, 0.1);
  root.add(glow);
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: softTex(), color: hdr(1.2, 0.8, 0.3), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }));
  halo.position.set(0, H + 0.75, 0); halo.scale.set(2.8, 2.2, 1); halo.renderOrder = 3;
  root.add(halo);
  const sparkles = [];
  const sp = [[-1.05, 1.5, 0.2, 0.42], [1.0, 1.95, -0.1, 0.5], [-0.75, 2.15, -0.3, 0.3], [1.15, 0.95, 0.4, 0.3], [0.2, 2.3, -0.2, 0.26], [-1.2, 0.85, 0.5, 0.22]];
  sp.forEach(([x, y, z, s], i) => {
    const m = new THREE.Sprite(new THREE.SpriteMaterial({ map: starTex(), color: hdr(2.2, 2.0, 1.4), transparent: true, opacity: 0, depthWrite: false, fog: false }));
    m.position.set(x, y, z); m.userData.s = s; m.userData.ph = i * 1.7; m.scale.setScalar(s); m.renderOrder = 4;
    root.add(m); sparkles.push(m);
  });

  let open = 0, time = 0;
  function apply() {
    lid.rotation.x = -open * 1.92;
    glow.intensity = 1.6 * open;
    halo.material.opacity = 0.22 * open;
    sparkles.forEach((s) => {
      const tw = 0.7 + 0.3 * Math.sin(time * 3 + s.userData.ph);
      s.material.opacity = open * tw;
      s.scale.setScalar(s.userData.s * (0.75 + 0.35 * tw));
      s.material.rotation = Math.sin(time * 0.9 + s.userData.ph) * 0.25;
    });
  }
  function setOpen(k) { open = clamp(k, 0, 1); apply(); }
  function update(t) { time = t; apply(); }
  setOpen(0);
  // reference chest is ~1.6 tiles wide
  const outer = new THREE.Group();
  root.scale.setScalar(1.45);
  outer.add(root);
  return { root: outer, lid, setOpen, update };
}

// ───────────────────────── clouds ─────────────────────────
let cloudSeed = 3;
const cloudMat = lazy(() => {
  const m = new THREE.MeshStandardMaterial({ color: 0xdcdde2, vertexColors: true, roughness: 1, metalness: 0, envMapIntensity: 0.5 });
  return m;
});
/** Soft fluffy cloud cluster, roughly 4 x 1.6 x 2 units at scale 1, centred on the origin. */
export function createCloud({ scale = 1, seed } = {}) {
  const r = rng(seed ?? cloudSeed++);
  const g = new THREE.Group();
  const n = 6 + Math.floor(r() * 3);
  const ramp = makeRamp([[-1, 0xbcc8de], [-0.45, 0xd0d9ea], [0.0, 0xf4f6fa], [1, 0xffffff]]);
  for (let i = 0; i < n; i++) {
    const u = n === 1 ? 0 : (i / (n - 1)) * 2 - 1;
    const rad = lerp(0.95, 0.5, Math.abs(u) ** 1.3) * (0.85 + r() * 0.3);
    const geo = new THREE.SphereGeometry(rad, 24, 16);
    geo.translate(u * 1.55 + (r() - 0.5) * 0.25, rad * 0.62 + (r() - 0.5) * 0.2 + (i % 2 ? 0.22 : 0), (r() - 0.5) * 0.8);
    paint(geo, (x, y) => ramp((y - 0.5) / 1.0));
    g.add(M(geo, cloudMat()));
  }
  // flat-ish base puffs
  for (let i = 0; i < 4; i++) {
    const geo = new THREE.SphereGeometry(0.6, 20, 12);
    geo.scale(1.5, 0.55, 1.2); geo.translate((i - 1.5) * 0.95, 0.12, (r() - 0.5) * 0.3);
    paint(geo, (x, y) => ramp((y - 0.5) / 1.0));
    g.add(M(geo, cloudMat()));
  }
  g.scale.setScalar(scale);
  g.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.receiveShadow = false; } });
  return g;
}

// ───────────────────────── traps ─────────────────────────
/** Metal spike cluster for one tile. setRise(0) hides it below (tips ≈ -0.9), setRise(1) tips ≈ +0.9. */
export function createSpikes() {
  const root = new THREE.Group();
  const inner = new THREE.Group();
  root.add(inner);
  const defs = [[0, 0.02, 0.9], [-0.44, -0.34, 0.74], [0.42, -0.4, 0.8], [-0.36, 0.42, 0.66], [0.46, 0.34, 0.72], [0.02, -0.52, 0.56], [0.04, 0.54, 0.5]];
  const ramp = makeRamp([[0, 0xa4abba], [0.5, 0xe2e6ee], [1, 0xffffff]]);
  for (const [x, z, h] of defs) {
    const rad = h * 0.21;
    const geo = new THREE.ConeGeometry(rad, h, 24, 6);
    geo.translate(0, h / 2, 0);
    paint(geo, (px, py) => ramp(py / h));
    const mat = steelMat().clone(); mat.vertexColors = true;
    inner.add(M(geo, mat, x, 0, z));
    inner.add(M(new THREE.TorusGeometry(rad * 0.98, 0.03, 8, 20).rotateX(Math.PI / 2), ironMat(), x, 0.015, z));
  }
  shadows(root);
  function setRise(k) {
    k = clamp(k, 0, 1);
    inner.position.y = lerp(-1.8, 0, k);
    inner.visible = k > 0.001;
  }
  setRise(0);
  return { root, setRise };
}

/** Black iron cannon on a wooden carriage. Base at y = 0, barrel points toward +X (muzzle ≈ x +0.95, y 0.85). */
export function createCannon() {
  const root = new THREE.Group();
  const iron = ironMat();
  const prof = [[0.0001, -0.78], [0.07, -0.77], [0.095, -0.72], [0.07, -0.66], [0.06, -0.62], [0.2, -0.58], [0.3, -0.5], [0.335, -0.38],
    [0.335, -0.3], [0.31, -0.26], [0.305, 0.1], [0.33, 0.13], [0.33, 0.19], [0.285, 0.22], [0.25, 0.6], [0.3, 0.64], [0.31, 0.74], [0.27, 0.78], [0.2, 0.78], [0.19, 0.5], [0.0001, 0.48]];
  const barrelGeo = new THREE.LatheGeometry(prof.map(([r, y]) => new THREE.Vector2(r, y)), 32);
  barrelGeo.rotateZ(-Math.PI / 2); // +Y → +X
  const barrel = new THREE.Group();
  barrel.add(M(barrelGeo, iron));
  const bore = M(new THREE.CircleGeometry(0.2, 24).rotateY(Math.PI / 2), darkMat(), 0.7, 0, 0);
  barrel.add(bore);
  // fuse + spark
  const fuse = M(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([new THREE.Vector3(-0.42, 0.3, 0), new THREE.Vector3(-0.46, 0.42, 0.02), new THREE.Vector3(-0.54, 0.5, 0)]), 8, 0.018, 6), new THREE.MeshStandardMaterial({ color: 0x6b5a48, roughness: 0.8 }));
  barrel.add(fuse);
  const spark = new THREE.Sprite(new THREE.SpriteMaterial({ map: starTex(), color: hdr(3, 2.2, 0.6), transparent: true, depthWrite: false, fog: false }));
  spark.scale.setScalar(0.3); spark.position.set(-0.56, 0.53, 0);
  barrel.add(spark);
  barrel.position.set(0.05, 0.66, 0);
  barrel.rotation.z = 0.3;
  root.add(barrel);

  // carriage: two rounded wooden cheeks with an arch cut-out, a base plank and trunnion
  const wood = new THREE.MeshStandardMaterial({ color: 0xb5651f, roughness: 0.6 });
  const woodDark = new THREE.MeshStandardMaterial({ color: 0x8a4a18, roughness: 0.65 });
  const s = new THREE.Shape();
  s.moveTo(-0.62, 0); s.lineTo(-0.5, 0.42); s.quadraticCurveTo(-0.42, 0.68, -0.18, 0.72); s.lineTo(0.12, 0.72);
  s.quadraticCurveTo(0.3, 0.7, 0.36, 0.5); s.lineTo(0.5, 0); s.lineTo(0.2, 0);
  s.quadraticCurveTo(-0.05, 0.42, -0.32, 0); s.closePath();
  const cheekGeo = new THREE.ExtrudeGeometry(s, { depth: 0.12, bevelEnabled: true, bevelThickness: 0.025, bevelSize: 0.025, bevelSegments: 3, curveSegments: 14 });
  cheekGeo.translate(0, 0, -0.06);
  for (const sz of [-1, 1]) root.add(M(cheekGeo, wood, -0.05, 0, sz * 0.4));
  root.add(M(new RoundedBoxGeometry(1.0, 0.1, 0.8, 3, 0.04), woodDark, -0.08, 0.06, 0));
  root.add(M(new THREE.CylinderGeometry(0.07, 0.07, 1.02, 14).rotateX(Math.PI / 2), iron, 0.0, 0.62, 0));
  for (const sz of [-1, 1]) root.add(M(new THREE.CylinderGeometry(0.11, 0.11, 0.05, 16).rotateX(Math.PI / 2), goldDarkMat(), 0, 0.62, sz * 0.5));
  root.userData.barrel = barrel;
  root.userData.muzzle = new THREE.Vector3(0.05 + Math.cos(0.3) * 0.8, 0.66 + Math.sin(0.3) * 0.8, 0);
  return shadows(root);
}

export function createCannonball() {
  const m = new THREE.Mesh(new THREE.SphereGeometry(0.2, 24, 16), new THREE.MeshPhysicalMaterial({ color: 0x3b3e4a, metalness: 0.6, roughness: 0.35, clearcoat: 0.5 }));
  m.castShadow = true;
  return m;
}

const GLOVE = { scale: 400, thick: 1.4, roll: -Math.PI / 2, x: 0.2 };
/** Red boxing glove on a coiled spring. Origin = centre of the fist; glove punches toward -X, spring runs to x ≈ +2.2. */
export function createGauntlet() {
  const root = new THREE.Group();
  const red = jellyMaterial({ vertexColors: false, color: 0xcf2118, glow: 0.14, rim: 0.14, roughness: 0.28 });
  const redDark = jellyMaterial({ vertexColors: false, color: 0x8e1418, glow: 0.1, rim: 0.1, roughness: 0.35 });
  const src = GLB.glove && GLB.glove.getObjectByName('RBoxingGloves1');
  const glove = new THREE.Group();
  if (src) {
    // vendor glove: geometry-local +Z is the punch direction; weld + re-smooth the low-poly normals
    const cuffMat = new THREE.MeshPhysicalMaterial({ color: 0xf1ece2, roughness: 0.45, clearcoat: 0.4 });
    const inner = new THREE.Group();
    src.traverse((o) => {
      if (!o.isMesh) return;
      let geo = o.geometry.clone();
      geo.deleteAttribute('normal'); geo.deleteAttribute('uv');
      geo = mergeVertices(geo, 1e-6);
      // make sure faces wind outward (signed volume > 0), then re-smooth
      const p = geo.attributes.position, ix = geo.index.array, va = new THREE.Vector3(), vb = new THREE.Vector3(), vc = new THREE.Vector3();
      geo.computeBoundingBox();
      const ctr = geo.boundingBox.getCenter(new THREE.Vector3());
      let vol = 0;
      for (let i = 0; i < ix.length; i += 3) {
        va.fromBufferAttribute(p, ix[i]).sub(ctr); vb.fromBufferAttribute(p, ix[i + 1]).sub(ctr); vc.fromBufferAttribute(p, ix[i + 2]).sub(ctr);
        vol += va.dot(vb.cross(vc));
      }
      if (vol < 0) for (let i = 0; i < ix.length; i += 3) { const tmp = ix[i + 1]; ix[i + 1] = ix[i + 2]; ix[i + 2] = tmp; }
      geo.computeVertexNormals();
      inner.add(new THREE.Mesh(geo, /Lower/.test(o.material.name) ? cuffMat : red));
    });
    inner.scale.set(GLOVE.scale, GLOVE.scale * GLOVE.thick, GLOVE.scale);
    inner.rotation.y = -Math.PI / 2;                  // +Z → -X
    glove.add(inner);
    glove.rotation.x = GLOVE.roll;
    glove.position.x = GLOVE.x;
    root.add(glove);
  }
  const sph = (mat, x, y, z, sx, sy, sz) => { if (src) return null; const m = M(unitSphere(), mat, x, y, z); m.scale.set(sx, sy, sz); root.add(m); return m; };
  sph(red, -0.06, 0.0, 0, 0.64, 0.57, 0.52);              // mitt (procedural fallback from here)
  sph(red, -0.38, 0.12, 0, 0.4, 0.44, 0.5);               // knuckle bulge
  sph(red, -0.36, -0.2, 0, 0.34, 0.3, 0.46);              // curled fingers
  if (!src) {
  // thumb: fat, clearly separate, on the +Z (camera) side
  const thumb = M(new THREE.CapsuleGeometry(0.2, 0.3, 8, 18).rotateZ(Math.PI / 2), red, -0.14, -0.06, 0.47);
  thumb.rotation.y = -0.3; thumb.rotation.z = 0.18;
  root.add(thumb);
  sph(red, -0.34, -0.1, 0.52, 0.2, 0.2, 0.19);            // thumb tip
  const seam = M(new THREE.TorusGeometry(0.4, 0.02, 8, 28, Math.PI * 1.0).rotateY(Math.PI / 2), redDark, -0.2, 0.02, 0);
  seam.rotation.x = -0.6; seam.scale.set(1, 1.1, 1.18);
  root.add(seam);
  // wrist + red cuff with darker piping
  root.add(M(new THREE.CylinderGeometry(0.36, 0.4, 0.3, 28).rotateZ(Math.PI / 2), red, 0.5, 0, 0));
  root.add(M(new THREE.CylinderGeometry(0.43, 0.43, 0.3, 28).rotateZ(Math.PI / 2), red, 0.76, 0, 0));
  root.add(M(new THREE.TorusGeometry(0.43, 0.04, 10, 28).rotateY(Math.PI / 2), redDark, 0.61, 0, 0));
  root.add(M(new THREE.TorusGeometry(0.43, 0.04, 10, 28).rotateY(Math.PI / 2), redDark, 0.91, 0, 0));
  root.add(M(new THREE.CircleGeometry(0.43, 28).rotateY(Math.PI / 2), redDark, 0.91, 0, 0));
  }
  // spring
  const x0 = 0.9, x1 = 2.2, turns = 5.5, pts = [];
  for (let i = 0; i <= 140; i++) {
    const t = i / 140, a = t * turns * TAU;
    pts.push(new THREE.Vector3(lerp(x0, x1, t), Math.cos(a) * 0.2, Math.sin(a) * 0.2));
  }
  const spring = M(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 220, 0.042, 10), steelMat());
  root.add(spring);
  root.add(M(new THREE.CylinderGeometry(0.27, 0.27, 0.06, 20).rotateZ(Math.PI / 2), ironMat(), x1 + 0.02, 0, 0));
  root.userData.spring = spring;
  return shadows(root);
}

/** Brass bullet pointing +X, ~0.36 long, centred on the origin. */
export function createBullet() {
  const g = new THREE.Group();
  const brass = new THREE.MeshPhysicalMaterial({ color: 0xe0a53a, metalness: 0.7, roughness: 0.25, clearcoat: 0.6, emissive: 0x9a5a00, emissiveIntensity: 0.35 });
  const copper = new THREE.MeshPhysicalMaterial({ color: 0xd9783c, metalness: 0.7, roughness: 0.25, clearcoat: 0.6, emissive: 0x8a3a08, emissiveIntensity: 0.35 });
  const r = 0.062;
  const caseGeo = new THREE.LatheGeometry([[0.0001, -0.18], [r * 1.08, -0.18], [r * 1.08, -0.165], [r * 0.86, -0.155], [r * 0.86, -0.145], [r, -0.135], [r, 0.03], [r * 0.94, 0.04]].map(([a, b]) => new THREE.Vector2(a, b)), 20);
  const tip = [];
  for (let i = 0; i <= 12; i++) { const t = i / 12; tip.push(new THREE.Vector2(Math.max(0.0001, r * 0.94 * Math.cos(t * Math.PI / 2) ** 0.75), 0.04 + 0.14 * Math.sin(t * Math.PI / 2))); }
  const tipGeo = new THREE.LatheGeometry(tip, 20);
  caseGeo.rotateZ(-Math.PI / 2); tipGeo.rotateZ(-Math.PI / 2);
  g.add(M(caseGeo, brass), M(tipGeo, copper));
  return shadows(g, true, false);
}

/** Jagged glowing bolt between two points (world/local space of wherever root is added). */
// `light`: pass a PointLight that already lives in the scene. Adding/removing lights at runtime changes the
// light count, which recompiles every material's shader (multi-second freeze, and a likely crash on phones).
export function createLightning(from, to, light = null) {
  const root = new THREE.Group();
  const a = from.clone(), b = to.clone();
  const len = a.distanceTo(b);
  const coreMat = new THREE.MeshBasicMaterial({ color: hdr(0.75, 1.55, 2.6), fog: false });
  const haloMat = new THREE.MeshBasicMaterial({ color: hdr(0.16, 0.6, 1.5), transparent: true, opacity: 0.6, depthWrite: false, fog: false });
  const segGeo = new THREE.CylinderGeometry(1, 1, 1, 6, 1).translate(0, 0.5, 0);
  const jointGeo = new THREE.SphereGeometry(1, 8, 6);
  const N = Math.max(6, Math.round(len / 0.75)), BR = 3, BN = 3;
  const mk = (n) => Array.from({ length: n }, () => {
    const core = M(segGeo, coreMat), halo = M(segGeo, haloMat), joint = M(jointGeo, coreMat);
    halo.renderOrder = 5;
    root.add(core, halo, joint);
    return { core, halo, joint };
  });
  const main = mk(N), branches = Array.from({ length: BR }, () => mk(BN));
  const up = new THREE.Vector3(0, 1, 0), dir = new THREE.Vector3(), q = new THREE.Quaternion();
  const axis = b.clone().sub(a).normalize();
  const px = new THREE.Vector3().crossVectors(axis, Math.abs(axis.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : up).normalize();
  const pz = new THREE.Vector3().crossVectors(axis, px).normalize();
  const place = (s, p0, p1, w) => {
    dir.copy(p1).sub(p0);
    const l = dir.length();
    q.setFromUnitVectors(up, dir.normalize());
    for (const [m, k] of [[s.core, 1], [s.halo, 3.4]]) { m.position.copy(p0); m.quaternion.copy(q); m.scale.set(w * k, l, w * k); }
    s.joint.position.copy(p1); s.joint.scale.setScalar(w);
  };
  const glow = light ?? new THREE.PointLight(0x5fb8ff, 6, 9, 1.5);
  glow.position.copy(b);
  if (!light) root.add(glow);

  function build(seed) {
    const r = rng(seed * 7919 + 13);
    const pts = [a.clone()];
    for (let i = 1; i < N; i++) {
      const t = i / N, amp = len * 0.085 * Math.sin(t * Math.PI) + 0.12;
      pts.push(a.clone().lerp(b, t + (r() - 0.5) * 0.4 / N).addScaledVector(px, (r() - 0.5) * 2 * amp * (i % 2 ? 1 : -0.7)).addScaledVector(pz, (r() - 0.5) * 2 * amp));
    }
    pts.push(b.clone());
    for (let i = 0; i < N; i++) place(main[i], pts[i], pts[i + 1], lerp(0.075, 0.045, i / N));
    branches.forEach((br) => {
      let p = pts[1 + Math.floor(r() * (N - 2))].clone();
      const side = px.clone().multiplyScalar(r() - 0.5).addScaledVector(pz, r() - 0.5).normalize();
      br.forEach((s, j) => {
        const n = p.clone().addScaledVector(axis, len * 0.07 * (0.6 + r())).addScaledVector(side, len * 0.07 * (0.7 + r())).addScaledVector(pz, (r() - 0.5) * 0.3);
        place(s, p, n, 0.035 - j * 0.008);
        p = n;
      });
    });
  }
  let last = -1;
  function update(t) {
    const step = Math.floor(t / 0.07);
    if (step !== last) { last = step; build(step + 1); }
    const f = 0.75 + 0.25 * Math.sin(t * 90) * Math.sin(t * 37);
    haloMat.opacity = 0.6 * f;
    if (!light) glow.intensity = 6 * f; // a borrowed light is driven by its owner
  }
  update(0);
  return { root, update, light: glow };
}
