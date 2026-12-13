// Synthesized audio for One Wrong Step: every sound effect and the music loop are generated live with the
// Web Audio API — no sound files to download or license, and each effect fires exactly on its animation beat.
//
//   import * as S from './audio.js';
//   S.sfx.hop();  S.music.start();  S.music.setLevel(2);  S.music.muffle(true);
//
// Browsers only allow audio after a user gesture, so the context is created on the first pointer/key press.

let ctx = null;
let master, sfxBus, musicBus, musicFilter, verbSend, noiseBuf;
const store = (() => { try { return window.localStorage; } catch { return null; } })();
const prefs = { music: store?.getItem('ows_music') !== '0', sfx: store?.getItem('ows_sfx') !== '0' };
const listeners = new Set();
const MUSIC_VOL = 0.32;

function init() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  ctx = new AC({ latencyHint: 'interactive' });
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -16; comp.knee.value = 10; comp.ratio.value = 4; comp.attack.value = 0.004; comp.release.value = 0.2;
  master = ctx.createGain(); master.gain.value = 0.9;
  master.connect(comp).connect(ctx.destination);
  sfxBus = ctx.createGain(); sfxBus.gain.value = prefs.sfx ? 1 : 0; sfxBus.connect(master);
  musicFilter = ctx.createBiquadFilter(); musicFilter.type = 'lowpass'; musicFilter.frequency.value = 18000; musicFilter.Q.value = 0.8;
  musicBus = ctx.createGain(); musicBus.gain.value = prefs.music ? MUSIC_VOL : 0;
  musicFilter.connect(musicBus).connect(master);
  // Small generated room reverb shared by everything (gives the synth sounds some space).
  noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const nd = noiseBuf.getChannelData(0);
  for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
  const ir = ctx.createBuffer(2, ctx.sampleRate * 1.6, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length) ** 3.2;
  }
  const verb = ctx.createConvolver(); verb.buffer = ir;
  verbSend = ctx.createGain(); verbSend.gain.value = 0.22;
  verbSend.connect(verb).connect(master);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) ctx.suspend(); else if (unlocked) ctx.resume();
  });
}

let unlocked = false;
export function unlock() {
  if (!ctx) init();
  if (!ctx) return;
  if (ctx.state === 'suspended') ctx.resume();
  if (!unlocked) { unlocked = true; if (prefs.music) music.start(); }
}
for (const ev of ['pointerdown', 'keydown', 'touchstart']) addEventListener(ev, unlock, { capture: true, passive: true });

// ───────────────────────── building blocks ─────────────────────────
const now = () => ctx.currentTime;
const live = () => ctx && unlocked && prefs.sfx && ctx.state === 'running';
const mtof = (m) => 440 * 2 ** ((m - 69) / 12);
const rand = (a, b) => a + Math.random() * (b - a);

// Attack/decay envelope on a gain param; returns the end time.
function env(g, t, { a = 0.005, peak = 1, hold = 0, d = 0.2 } = {}) {
  g.cancelScheduledValues(t);
  g.setValueAtTime(0.0001, t);
  g.linearRampToValueAtTime(peak, t + a);
  g.setValueAtTime(peak, t + a + hold);
  g.exponentialRampToValueAtTime(0.0001, t + a + hold + d);
  return t + a + hold + d;
}

// One oscillator voice with a pitch glide; `to` sets the end frequency, `vib` adds vibrato.
function tone(freq, { type = 'sine', t = now(), a = 0.005, hold = 0, d = 0.2, peak = 0.3, to = null, glide = null,
  vib = 0, vibRate = 6, detune = 0, out = sfxBus, verb = 0.15, filter = null } = {}) {
  const o = ctx.createOscillator();
  o.type = type; o.detune.value = detune;
  o.frequency.setValueAtTime(freq, t);
  if (to) o.frequency.exponentialRampToValueAtTime(Math.max(1, to), t + (glide ?? a + hold + d));
  const g = ctx.createGain();
  let node = o;
  if (filter) {
    const f = ctx.createBiquadFilter();
    f.type = filter.type ?? 'lowpass'; f.frequency.value = filter.f ?? 2000; f.Q.value = filter.q ?? 0.7;
    if (filter.to) f.frequency.exponentialRampToValueAtTime(filter.to, t + (filter.dur ?? a + hold + d));
    node.connect(f); node = f;
  }
  node.connect(g);
  g.connect(out);
  if (verb) { const s = ctx.createGain(); s.gain.value = verb; g.connect(s).connect(verbSend); }
  if (vib) {
    const lfo = ctx.createOscillator(), lg = ctx.createGain();
    lfo.frequency.value = vibRate; lg.gain.value = vib;
    lfo.connect(lg).connect(o.frequency); lfo.start(t); lfo.stop(t + a + hold + d + 0.05);
  }
  const end = env(g.gain, t, { a, peak, hold, d });
  o.start(t); o.stop(end + 0.05);
  o.gainNode = g;
  return o;
}

// Filtered white noise burst (whooshes, hiss, crackle, thunder, splats).
function noise({ t = now(), a = 0.005, hold = 0, d = 0.3, peak = 0.3, type = 'bandpass', f = 1200, to = null, q = 1,
  glide = null, out = sfxBus, verb = 0.15, rate = 1 } = {}) {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf; src.loop = true; src.playbackRate.value = rate;
  const flt = ctx.createBiquadFilter();
  flt.type = type; flt.frequency.setValueAtTime(f, t); flt.Q.value = q;
  if (to) flt.frequency.exponentialRampToValueAtTime(Math.max(20, to), t + (glide ?? a + hold + d));
  const g = ctx.createGain();
  src.connect(flt).connect(g).connect(out);
  if (verb) { const s = ctx.createGain(); s.gain.value = verb; g.connect(s).connect(verbSend); }
  const end = env(g.gain, t, { a, peak, hold, d });
  src.start(t, Math.random() * 1.5); src.stop(end + 0.05);
  return { src, flt, g };
}

// Metallic hit: a handful of inharmonic sine partials with staggered decays.
function metal(base, { t = now(), peak = 0.25, d = 1.2, ratios = [1, 2.76, 5.4, 8.93, 13.3], verb = 0.35 } = {}) {
  ratios.forEach((r, i) => tone(base * r, { t, peak: peak / (1 + i * 0.6), d: d / (1 + i * 0.5), verb }));
}

// Low "thud" body for heavy impacts.
function thud(t = now(), { f = 120, to = 40, peak = 0.7, d = 0.35 } = {}) {
  tone(f, { t, to, peak, d, verb: 0.05 });
  noise({ t, type: 'lowpass', f: 900, to: 120, peak: peak * 0.6, d: d * 0.7, verb: 0.05 });
}

// ───────────────────────── sound effects ─────────────────────────
let lastDrip = 0;
const SFX = {
  click() { tone(1400, { type: 'triangle', peak: 0.12, d: 0.04, verb: 0 }); },
  hop() {
    const t = now();
    tone(240, { t, to: 620, type: 'sine', peak: 0.28, a: 0.01, d: 0.16 });
    tone(480, { t, to: 1240, type: 'triangle', peak: 0.06, d: 0.12 });
    noise({ t, type: 'highpass', f: 3000, peak: 0.05, d: 0.06, verb: 0 });
  },
  land() {
    const t = now();
    tone(170, { t, to: 70, peak: 0.5, d: 0.12, verb: 0.05 });
    noise({ t, type: 'lowpass', f: 1400, to: 300, peak: 0.18, d: 0.1, verb: 0 });
  },
  // Drumroll + rising drone while the tile "decrypts"; returns a stopper.
  tension(dur = null) {
    if (!live()) return { stop() {} };
    const t0 = now();
    const drone = tone(mtof(41), { t: t0, type: 'sawtooth', a: 0.25, hold: 60, d: 0.2, peak: 0.07, to: mtof(53), glide: dur ?? 6,
      filter: { f: 300, to: 1400, dur: dur ?? 6 }, verb: 0.1 });
    let alive = true, n = 0;
    const roll = () => {
      if (!alive) return;
      const k = Math.min(1, n / 40);
      noise({ type: 'bandpass', f: 1800, q: 0.9, peak: 0.05 + 0.13 * k, d: 0.05, verb: 0.05 });
      if (n % 4 === 0) tone(mtof(41), { type: 'sine', peak: 0.12 + 0.1 * k, d: 0.12, verb: 0 });
      n++;
      setTimeout(roll, Math.max(38, 85 - n * 2.5));
    };
    roll();
    const stop = () => {
      if (!alive) return;
      alive = false;
      const g = drone.gainNode.gain, t = now();
      g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.setTargetAtTime(0.0001, t, 0.06);
      try { drone.stop(t + 0.4); } catch { /* already stopped */ }
    };
    if (dur) setTimeout(stop, dur * 1000);
    return { stop };
  },
  // The board rising out of the clouds: an airy swell with a soft low rumble, settling as the tiles land.
  rise(dur = 1.4) {
    const t = now();
    noise({ t, type: 'bandpass', f: 260, to: 1400, q: 0.8, a: dur * 0.6, d: dur * 0.5, peak: 0.13, verb: 0.3 });
    tone(55, { t, to: 82, type: 'sine', a: dur * 0.5, d: dur * 0.6, peak: 0.14, verb: 0.1 });
    for (let i = 0; i < 5; i++) tone(mtof(72 + [0, 4, 7, 12, 16][i]), { t: t + 0.35 + i * dur * 0.13, type: 'triangle', peak: 0.035, d: 0.18, verb: 0.3 });
  },
  // Camera shutter for the result snapshot: two quick mechanical clicks with a short whir between.
  shutter() {
    const t = now();
    noise({ t, type: 'highpass', f: 2400, peak: 0.22, d: 0.025, verb: 0.05 });
    tone(2100, { t, type: 'square', peak: 0.04, d: 0.015, verb: 0 });
    noise({ t: t + 0.02, type: 'bandpass', f: 900, q: 1.5, peak: 0.06, a: 0.01, d: 0.06, verb: 0 });
    noise({ t: t + 0.09, type: 'highpass', f: 1800, peak: 0.16, d: 0.03, verb: 0.08 });
  },
  // Soft "data" blip while the tile decrypts onchain: quiet enough to loop for half a minute.
  blip() {
    const t = now();
    const m = [84, 88, 91, 96][Math.floor(Math.random() * 4)];
    tone(mtof(m), { t, type: 'sine', peak: 0.03, d: 0.07, verb: 0.15 });
    tone(mtof(m + 7), { t: t + 0.05, type: 'sine', peak: 0.018, d: 0.05, verb: 0.15 });
  },
  safe() {
    const t = now();
    [72, 76, 79, 84].forEach((m, i) => {
      tone(mtof(m), { t: t + i * 0.07, type: 'triangle', peak: 0.18, d: 0.35 });
      tone(mtof(m + 12), { t: t + i * 0.07, type: 'sine', peak: 0.06, d: 0.25 });
    });
    SFX.coin(t + 0.3);
  },
  coin(t = now()) {
    tone(mtof(88), { t, type: 'square', peak: 0.07, d: 0.08, verb: 0.1, filter: { f: 6000 } });
    tone(mtof(95), { t: t + 0.07, type: 'square', peak: 0.07, d: 0.35, verb: 0.2, filter: { f: 6000 } });
  },
  trap() { // dramatic "dun-DUN" sting as the tile flips red
    const t = now();
    for (const [m, dt, len] of [[45, 0, 0.18], [44, 0.22, 0.6]]) {
      tone(mtof(m), { t: t + dt, type: 'sawtooth', peak: 0.22, hold: len * 0.5, d: len, filter: { f: 900 }, verb: 0.25 });
      tone(mtof(m - 12), { t: t + dt, type: 'square', peak: 0.16, hold: len * 0.5, d: len, filter: { f: 400 }, verb: 0.1 });
    }
    thud(t + 0.22, { f: 90, to: 35, peak: 0.6 });
  },
  whoosh({ t = now(), d = 0.35, f = 500, to = 3000, peak = 0.3 } = {}) {
    noise({ t, type: 'bandpass', f, to, q: 1.6, a: d * 0.6, d: d * 0.5, peak, verb: 0.1 });
  },
  slideUp() { // cartoon slide whistle as the hero gets launched
    tone(500, { type: 'sine', to: 1700, glide: 0.55, a: 0.03, hold: 0.4, d: 0.2, peak: 0.13, vib: 18, vibRate: 9, verb: 0.2 });
  },
  squelch({ t = now(), size = 1 } = {}) { // goo!
    noise({ t, type: 'bandpass', f: 1600, to: 220, q: 4, d: 0.25 * size, peak: 0.75, verb: 0.08 });
    noise({ t, type: 'lowpass', f: 700, to: 150, d: 0.18 * size, peak: 0.5, verb: 0 });
    for (let i = 0; i < 4; i++) {
      const f = rand(260, 520);
      tone(f, { t: t + 0.05 + i * rand(0.04, 0.08), to: f * 2.2, type: 'sine', peak: 0.14, d: 0.07, verb: 0.15 });
    }
  },
  drip() { // single "plip" of a goo drop letting go
    if (!live() || now() - lastDrip < 0.28) return;
    lastDrip = now();
    const f = rand(700, 1100);
    tone(f, { to: f * 2.1, type: 'sine', a: 0.002, d: 0.06, peak: 0.05, verb: 0.4 });
  },
  dizzy() { // birdies tweeting around the flattened hero
    const t = now();
    for (let i = 0; i < 6; i++) {
      const s = t + 0.15 + i * 0.16;
      tone(rand(2600, 3200), { t: s, to: rand(3400, 4000), type: 'sine', d: 0.06, peak: 0.1, verb: 0.3 });
      tone(rand(2600, 3000), { t: s + 0.07, to: 2200, type: 'sine', d: 0.05, peak: 0.08, verb: 0.3 });
    }
  },
  twinkle(t = now()) { // stars bursting from a hit
    for (let i = 0; i < 5; i++) tone(mtof(rand(88, 100) | 0), { t: t + i * 0.045, type: 'sine', d: 0.18, peak: 0.06, verb: 0.4 });
  },
  gameOver() { // wah-wah-wah-waaah
    const t = now() + 0.15;
    [[55, 0.32], [54, 0.32], [53, 0.32], [52, 1.2]].forEach(([m, len], i) => {
      const s = t + i * 0.38;
      tone(mtof(m), { t: s, type: 'sawtooth', a: 0.03, hold: len * 0.6, d: len * 0.5, peak: 0.13,
        vib: i === 3 ? 7 : 2, vibRate: i === 3 ? 7 : 5, to: i === 3 ? mtof(m - 0.6) : null, filter: { f: 1200 }, verb: 0.25 });
      tone(mtof(m - 12), { t: s, type: 'triangle', a: 0.03, hold: len * 0.6, d: len * 0.5, peak: 0.12, verb: 0.1 });
    });
  },
  win() { // fanfare + coin shower
    const t = now();
    [[72, 0, 0.12], [76, 0.13, 0.12], [79, 0.26, 0.12], [84, 0.39, 0.9]].forEach(([m, dt, len]) => {
      tone(mtof(m), { t: t + dt, type: 'square', hold: len * 0.7, d: len * 0.6, peak: 0.1, filter: { f: 3500 }, verb: 0.3 });
      tone(mtof(m), { t: t + dt, type: 'triangle', hold: len * 0.7, d: len * 0.6, peak: 0.12, detune: 6 });
    });
    [60, 64, 67].forEach((m) => tone(mtof(m), { t: t + 0.39, type: 'sawtooth', hold: 0.6, d: 0.6, peak: 0.06, filter: { f: 1800 }, verb: 0.3 }));
    for (let i = 0; i < 14; i++) SFX.coin(t + 0.5 + i * rand(0.05, 0.11));
  },
  cashOut() {
    const t = now();
    noise({ t, type: 'highpass', f: 4000, d: 0.15, peak: 0.2 });
    metal(1320, { t, peak: 0.18, d: 0.8, ratios: [1, 2, 3.01, 4.2] });
    for (let i = 0; i < 8; i++) SFX.coin(t + 0.12 + i * 0.07);
  },
  peek() { // magic shimmer
    const t = now();
    [79, 83, 86, 91, 95].forEach((m, i) => tone(mtof(m), { t: t + i * 0.05, type: 'sine', d: 0.5, peak: 0.07, verb: 0.6 }));
    noise({ t, type: 'highpass', f: 6000, a: 0.15, d: 0.4, peak: 0.05, verb: 0.5 });
  },
  chestRattle() {
    const t = now();
    for (let i = 0; i < 7; i++) noise({ t: t + i * 0.06, type: 'bandpass', f: rand(500, 900), q: 6, d: 0.04, peak: 0.6, verb: 0.05 });
  },

  // ---- traps ----
  charge() { // static building before the lightning strike
    tone(80, { type: 'sawtooth', to: 320, a: 0.3, d: 0.08, peak: 0.08, filter: { f: 600, to: 3000 }, verb: 0.1 });
  },
  thunder() {
    const t = now();
    noise({ t, type: 'highpass', f: 1800, d: 0.12, peak: 0.9, verb: 0.3 }); // crack
    tone(55, { t, type: 'sawtooth', hold: 0.6, d: 0.3, peak: 0.12, vib: 25, vibRate: 31, filter: { f: 900 }, verb: 0.05 }); // zap buzz
    const r = noise({ t: t + 0.05, type: 'lowpass', f: 380, to: 90, a: 0.05, hold: 0.3, d: 1.9, peak: 0.85, verb: 0.4, rate: 0.5 });
    const lfo = ctx.createOscillator(), lg = ctx.createGain(); // rolling rumble
    lfo.frequency.value = 7; lg.gain.value = 0.35; lfo.connect(lg).connect(r.g.gain); lfo.start(t); lfo.stop(t + 2.4);
  },
  spikes() {
    const t = now();
    noise({ t, type: 'highpass', f: 5000, d: 0.14, peak: 0.45, verb: 0.2 }); // shing
    metal(1900, { t, peak: 0.12, d: 0.45 });
    SFX.squelch({ t: t + 0.03, size: 1.3 });
  },
  cannonFire() {
    const t = now();
    thud(t, { f: 130, to: 32, peak: 0.95, d: 0.7 });
    noise({ t, type: 'lowpass', f: 1500, to: 120, d: 0.8, peak: 0.6, verb: 0.35 });
    noise({ t, type: 'highpass', f: 2500, d: 0.08, peak: 0.4, verb: 0.2 });
  },
  punch() { // THWACK
    const t = now();
    noise({ t, type: 'lowpass', f: 2500, to: 400, d: 0.14, peak: 1, verb: 0.15 });
    tone(180, { t, to: 55, d: 0.22, peak: 0.9, verb: 0.05 });
    SFX.twinkle(t + 0.1);
  },
  shot() { // pew + ricochet
    const t = now();
    tone(1700, { t, to: 260, type: 'square', d: 0.1, peak: 0.14, filter: { f: 3500 }, verb: 0.1 });
    noise({ t, type: 'bandpass', f: 2600, d: 0.05, peak: 0.4, verb: 0.05 });
    if (Math.random() < 0.5) tone(rand(2600, 3400), { t: t + 0.04, to: rand(800, 1100), type: 'sine', d: 0.22, peak: 0.05, verb: 0.3 });
  },
  fallWhistle(dur = 0.75) { // classic falling-object whistle
    tone(2100, { type: 'sine', to: 380, glide: dur, a: 0.04, hold: dur - 0.08, d: 0.06, peak: 0.12, vib: 10, vibRate: 7, verb: 0.2 });
  },
  clang() { // anvil
    const t = now();
    metal(196, { t, peak: 0.32, d: 1.6 });
    thud(t, { f: 110, to: 38, peak: 0.85, d: 0.4 });
  },
  sawWhine(dur = 0.7) {
    const t = now();
    for (const [m, det] of [[0, 0], [7, 12]]) {
      tone(mtof(57 + m), { t, type: 'sawtooth', to: mtof(64 + m), glide: dur, a: 0.06, hold: dur, d: 0.25, peak: 0.1, detune: det,
        vib: 30, vibRate: 43, filter: { type: 'highpass', f: 700 }, verb: 0.1 });
    }
    noise({ t, type: 'bandpass', f: 3500, q: 2, a: 0.1, hold: dur, d: 0.2, peak: 0.2, verb: 0.05 }); // grinding
  },
  slice() { // the cut: shhk + goo
    const t = now();
    noise({ t, type: 'highpass', f: 3000, to: 9000, d: 0.14, peak: 0.85, verb: 0.2 });
    tone(2400, { t, to: 900, type: 'sawtooth', d: 0.1, peak: 0.05, filter: { f: 5000 } });
    SFX.squelch({ t: t + 0.02, size: 1.5 });
  },
  fuse(dur = 1.1) {
    const t = now();
    const n = noise({ t, type: 'highpass', f: 5000, a: 0.05, hold: dur, d: 0.05, peak: 0.12, verb: 0.05 });
    const lfo = ctx.createOscillator(), lg = ctx.createGain(); // crackle
    lfo.type = 'square'; lfo.frequency.value = 23; lg.gain.value = 0.06; lfo.connect(lg).connect(n.g.gain); lfo.start(t); lfo.stop(t + dur + 0.1);
    for (let i = 0; i < 6; i++) { // ticking, speeding up
      const s = t + dur * (1 - (1 - i / 6) ** 1.6);
      tone(1800, { t: s, type: 'square', d: 0.03, peak: 0.05, verb: 0, filter: { f: 3000 } });
    }
  },
  explosion() {
    const t = now();
    thud(t, { f: 150, to: 28, peak: 1, d: 0.9 });
    noise({ t, type: 'lowpass', f: 2600, to: 90, d: 1.5, peak: 0.85, verb: 0.45 });
    noise({ t, type: 'highpass', f: 1500, d: 0.25, peak: 0.45, verb: 0.2 });
    for (let i = 0; i < 10; i++) noise({ t: t + 0.15 + i * rand(0.03, 0.09), type: 'bandpass', f: rand(1500, 4000), q: 3, d: 0.04, peak: 0.12, verb: 0.2 });
  },
  rumble(dur = 1.0) {
    const t = now();
    noise({ t, type: 'lowpass', f: 160, to: 320, a: dur * 0.9, d: 0.2, peak: 0.7, verb: 0.15, rate: 0.6 });
    tone(42, { t, type: 'sine', a: dur * 0.9, d: 0.2, peak: 0.35, vib: 6, vibRate: 11, verb: 0 });
  },
  bonk() { // hammer
    const t = now();
    tone(520, { t, to: 300, type: 'sine', d: 0.14, peak: 0.5, verb: 0.15 });
    tone(1210, { t, type: 'triangle', d: 0.06, peak: 0.18, verb: 0.1 });
    thud(t, { f: 95, to: 35, peak: 0.8, d: 0.35 });
  },
  creak() { tone(140, { type: 'sawtooth', to: 95, a: 0.08, hold: 0.15, d: 0.1, peak: 0.05, vib: 20, vibRate: 25, filter: { f: 900, q: 6 } }); },
  fwip() { SFX.whoosh({ d: 0.12, f: 2000, to: 6000, peak: 0.2 }); },
  thunk(hero = false) {
    const t = now();
    tone(hero ? 300 : 650, { t, to: hero ? 140 : 380, type: 'triangle', d: 0.08, peak: 0.4, verb: 0.1 });
    noise({ t, type: 'bandpass', f: hero ? 900 : 2200, q: 2, d: 0.05, peak: 0.2, verb: 0.05 });
    if (hero) SFX.squelch({ t: t + 0.01, size: 0.6 });
  },
};

// Public SFX API: every call is a no-op until audio is unlocked (and while effects are muted).
export const sfx = Object.fromEntries(Object.entries(SFX).map(([k, fn]) => [k, (...a) => {
  if (!live()) return k === 'tension' ? { stop() {} } : undefined;
  try { return fn(...a); } catch (e) { console.warn('sfx', k, e); }
}]));

// ───────────────────────── music ─────────────────────────
// A bouncy original loop in F major (I–vi–IV–V), 116 bpm, scheduled with a lookahead timer.
// Levels add layers: 0 = bass + chords + melody, 1 = + kick/snare, 2 = + hats.
const BPM = 116, STEP = 60 / BPM / 2; // eighth notes
const CHORDS = [[53, 57, 60], [50, 53, 57], [46, 50, 53], [48, 52, 55]]; // F, Dm, Bb, C
const ROOTS = [41, 38, 34, 36];
const _ = null, H = -1; // rest / hold
const MELODY = [
  [72, H, 69, 72, 77, H, 76, 74], [74, H, 69, H, 65, 69, 74, 72], [70, H, 74, 77, 79, H, 77, 74], [76, H, 72, H, 79, 77, 76, 72],
  [77, 76, 77, 72, 69, H, 72, _], [74, 72, 74, 77, 81, H, 77, _], [79, 77, 74, 70, 74, H, 77, 79], [81, H, 79, H, 76, 74, 72, _],
];
let level = 0, playing = false, nextT = 0, step = 0, timer = null, leadDelay = null;

function leadOut() {
  if (leadDelay) return leadDelay;
  const d = ctx.createDelay(1); d.delayTime.value = STEP * 1.5;
  const fb = ctx.createGain(); fb.gain.value = 0.28;
  const wet = ctx.createGain(); wet.gain.value = 0.3;
  d.connect(fb).connect(d); d.connect(wet).connect(musicFilter);
  leadDelay = ctx.createGain(); leadDelay.connect(musicFilter); leadDelay.connect(d);
  return leadDelay;
}

function scheduleStep(s, t) {
  const bar = Math.floor(s / 8) % 8, beat = s % 8, ci = bar % 4;
  const out = musicFilter;
  // Bass: oom-pah, root on the beat, fifth on the off-beat.
  if (beat % 2 === 0) {
    const m = ROOTS[ci] + (beat % 4 === 2 ? 7 : 0);
    tone(mtof(m), { t, type: 'triangle', d: STEP * 1.6, peak: 0.5, out, verb: 0 });
  }
  // Chord stabs on the off-beats (skank).
  if (beat % 2 === 1) {
    for (const m of CHORDS[ci]) tone(mtof(m + 12), { t, type: 'square', d: STEP * 0.7, peak: 0.05, out, verb: 0, filter: { f: 1600 } });
  }
  if (level >= 1) { // drums
    if (beat === 0 || beat === 4) { tone(150, { t, to: 45, d: 0.22, peak: 0.6, out, verb: 0 }); }
    if (beat === 2 || beat === 6) {
      noise({ t, type: 'bandpass', f: 1900, q: 0.8, d: 0.13, peak: 0.28, out, verb: 0 });
      tone(210, { t, to: 160, type: 'triangle', d: 0.07, peak: 0.15, out, verb: 0 });
    }
  }
  if (level >= 2) noise({ t, type: 'highpass', f: 8000, d: beat % 2 ? 0.03 : 0.05, peak: beat % 2 ? 0.06 : 0.1, out, verb: 0 });
  {
    const note = MELODY[bar][beat];
    if (note && note > 0) {
      let len = 1;
      for (let k = beat + 1; k < 8 && MELODY[bar][k] === H; k++) len++;
      tone(mtof(note), { t, type: 'square', a: 0.008, hold: STEP * len * 0.55, d: STEP * len * 0.5, peak: 0.07,
        vib: len > 1 ? 4 : 0, vibRate: 6, out: leadOut(), verb: 0, filter: { f: 2600 } });
      tone(mtof(note + 12), { t, type: 'sine', a: 0.008, d: STEP * len * 0.6, peak: 0.025, out: leadOut(), verb: 0 });
    }
  }
}

function pump() {
  if (!playing || !ctx) return;
  while (nextT < ctx.currentTime + 0.15) {
    if (ctx.state === 'running') scheduleStep(step, nextT);
    nextT += STEP; step++;
  }
}

function fadeMusic(to, dur = 0.3) {
  if (!ctx) return;
  const g = musicBus.gain;
  g.cancelScheduledValues(now()); g.setValueAtTime(g.value, now()); g.linearRampToValueAtTime(to, now() + dur);
}

export const music = {
  start() {
    if (!ctx || !unlocked || playing || !prefs.music) return;
    playing = true; step = 0; nextT = now() + 0.08;
    fadeMusic(prefs.music ? MUSIC_VOL : 0, 0.4);
    timer = setInterval(pump, 25); pump();
  },
  stop(fade = 0.4) {
    if (!playing) return;
    playing = false; clearInterval(timer);
    fadeMusic(0, fade);
  },
  setLevel(n) { level = n; },
  // Muffled + ducked while a tile decrypts, so the drumroll owns the moment.
  muffle(on) {
    if (!ctx) return;
    const f = musicFilter.frequency, t = now();
    f.cancelScheduledValues(t); f.setValueAtTime(f.value, t);
    f.exponentialRampToValueAtTime(on ? 420 : 18000, t + (on ? 0.25 : 0.4));
    if (playing && prefs.music) fadeMusic(on ? MUSIC_VOL * 0.55 : MUSIC_VOL, 0.25);
  },
};

// ───────────────────────── preferences ─────────────────────────
// Debug: output level meter (RMS of the last ~20 ms) and engine state.
let meter = null;
export function debugState() {
  if (!ctx) return { ctx: 'none' };
  if (!meter) { meter = ctx.createAnalyser(); meter.fftSize = 1024; master.connect(meter); }
  const buf = new Float32Array(meter.fftSize);
  meter.getFloatTimeDomainData(buf);
  const rms = Math.sqrt(buf.reduce((a, v) => a + v * v, 0) / buf.length);
  return { ctx: ctx.state, unlocked, playing, level, rms: +rms.toFixed(4), prefs: { ...prefs } };
}

export const settings = {
  get music() { return prefs.music; },
  get sfx() { return prefs.sfx; },
  toggle(kind) {
    prefs[kind] = !prefs[kind];
    store?.setItem(`ows_${kind}`, prefs[kind] ? '1' : '0');
    unlock();
    if (ctx) {
      if (kind === 'sfx') sfxBus.gain.setTargetAtTime(prefs.sfx ? 1 : 0, now(), 0.02);
      else if (prefs.music) music.start(); else music.stop(0.2);
    }
    for (const fn of listeners) fn(prefs);
  },
  onChange(fn) { listeners.add(fn); fn(prefs); },
};
