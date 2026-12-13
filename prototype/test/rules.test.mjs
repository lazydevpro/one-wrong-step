// Unit tests for the shared game rules (node --test). Run: npm test (in prototype/).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as R from '../rules.js';

// multiplierAfter(0..9) as returned by the deployed contract (chain/test/OneWrongStep.ts asserts the same table).
const CONTRACT_TABLE_BPS = [10000, 12933, 16726, 21631, 27975, 54271, 105285, 204252, 396248, 768721];

// Small deterministic PRNG (mulberry32) so the statistical tests are reproducible.
function seeded(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('grid and odds match the contract constants', () => {
  assert.equal(R.ROWS, 9);
  assert.equal(R.COLS, 5);
  assert.equal(R.EASY_ROWS, 4);
  assert.deepEqual([0, 3, 4, 8].map(R.trapOdds), [0.25, 0.25, 0.5, 0.5]);
});

test('multiplier uses the same truncating basis-point math as multiplierAfter()', () => {
  assert.deepEqual(CONTRACT_TABLE_BPS.map((_, rows) => R.multiplierAfterBps(rows)), CONTRACT_TABLE_BPS);
  assert.equal(R.multiplierAfter(9), 76.8721);
});

test('each row keeps a 3% house edge: factor × survival probability = 0.97', () => {
  for (let r = 0; r < R.ROWS; r++) {
    const factor = (r < R.EASY_ROWS ? R.EASY_FACTOR_BPS : R.HARD_FACTOR_BPS) / R.BPS;
    assert.ok(Math.abs(factor * (1 - R.trapOdds(r)) - 0.97) < 1e-4, `row ${r}`);
  }
});

test('isTrap reads bit c of the row mask', () => {
  assert.equal(R.isTrap(0b00001, 0), true);
  assert.equal(R.isTrap(0b00001, 1), false);
  assert.equal(R.isTrap(0b10100, 2), true);
  assert.equal(R.isTrap(0b10100, 4), true);
  assert.equal(R.isTrap(0b10100, 3), false);
});

test('a row is never all traps; the cleared tile can be any of the five', () => {
  // Every tile rolls as a trap (rand() = 0 for the 5 rolls), then the 6th draw picks the column to clear.
  const forced = (pick) => {
    const draws = [0, 0, 0, 0, 0, pick];
    return () => draws.shift();
  };
  const clearedCols = [0.0, 0.2, 0.4, 0.6, 0.8].map((pick) => 31 ^ R.randomRowMask(8, forced(pick + 0.01)));
  assert.deepEqual(clearedCols, [1, 2, 4, 8, 16]);
  const rand = seeded(7);
  for (let i = 0; i < 20000; i++) {
    const m = R.randomRowMask(8, rand);
    assert.ok(m >= 0 && m < 31, `mask ${m}`);
  }
});

test('trap frequency per tile matches the row odds (25% easy, 50% hard)', () => {
  const rand = seeded(42);
  const N = 40000;
  for (const r of [0, 8]) {
    let traps = 0;
    for (let i = 0; i < N; i++) {
      const m = R.randomRowMask(r, rand);
      for (let c = 0; c < R.COLS; c++) traps += R.isTrap(m, c) ? 1 : 0;
    }
    const rate = traps / (N * R.COLS);
    // The "never all five" rule lowers the hard-row rate a little (by 1/32 × 1/5 ≈ 0.6%).
    const expected = r < R.EASY_ROWS ? 0.25 : 0.5 - 1 / 32 / 5;
    assert.ok(Math.abs(rate - expected) < 0.01, `row ${r}: ${rate}`);
  }
});

test('makeBoardMasks returns nine 5-bit masks', () => {
  const masks = R.makeBoardMasks(seeded(1));
  assert.equal(masks.length, 9);
  for (const m of masks) assert.ok(Number.isInteger(m) && m >= 0 && m < 31);
});

test('boardMatchesPath accepts the true board and rejects a tampered one', () => {
  const masks = [0b00001, 0b00010, 0b00100, 0b01000, 0b10000, 0b00011, 0b00110, 0b01100, 0b11000];
  const path = [
    { r: 0, c: 2, trap: false },
    { r: 1, c: 3, trap: false },
    { r: 2, c: 2, trap: true },
  ];
  assert.equal(R.boardMatchesPath(masks, path), true);
  assert.equal(R.boardMatchesPath(masks, []), true);
  const moved = [...masks];
  moved[2] = 0b00001; // the trap the player hit "moved" after the fact
  assert.equal(R.boardMatchesPath(moved, path), false);
  const cleared = [...masks];
  cleared[0] = 0b00100; // a safe step that would have been a trap
  assert.equal(R.boardMatchesPath(cleared, path), false);
});

test('boardMatchesPath rejects malformed input', () => {
  const masks = new Array(9).fill(0);
  assert.equal(R.boardMatchesPath(masks.slice(0, 8), []), false);
  assert.equal(R.boardMatchesPath(null, []), false);
  assert.equal(R.boardMatchesPath(masks, [{ r: 0, c: 5, trap: false }]), false);
  assert.equal(R.boardMatchesPath(masks, [{ r: 9, c: 0, trap: false }]), false);
});

// ---------------------------------------------------------------- Detective mode

// Detective multipliers as returned by OneWrongStepDetective deployed with 11_222 / 15_353
// (chain/test/OneWrongStepDetective.ts asserts the same table).
const DETECTIVE_TABLE_BPS = [10000, 11222, 12593, 14131, 15857, 24345, 37376, 57383, 88100, 135259];

test('Detective multipliers use the same truncating math with the calibrated factors', () => {
  assert.deepEqual(DETECTIVE_TABLE_BPS.map((_, rows) => R.multiplierAfterBps(rows, 'detective')), DETECTIVE_TABLE_BPS);
  assert.equal(R.multiplierAfter(9, 'detective'), 13.5259);
  assert.equal(R.multiplierAfter(9, 'classic'), R.multiplierAfter(9)); // classic stays the default
});

test('clue windows cover the column and its neighbours, clipped at the edges (same as hintWindow() onchain)', () => {
  assert.deepEqual([0, 1, 2, 3, 4].map(R.hintWindow), [0b00011, 0b00111, 0b01110, 0b11100, 0b11000]);
  for (const bad of [-1, 5, 1.5, '2']) assert.throws(() => R.hintWindow(bad), RangeError);
});

test('hintFor counts the traps next to the column in a row mask', () => {
  assert.equal(R.hintFor(0b00000, 2), 0);
  assert.equal(R.hintFor(0b11111, 2), 3);
  assert.equal(R.hintFor(0b10001, 2), 0); // the outer tiles are not in the window
  assert.equal(R.hintFor(0b01010, 2), 2);
  assert.equal(R.hintFor(0b00111, 0), 2); // edge: only columns 1-2 count
  assert.equal(R.hintFor(0b11100, 4), 2);
  assert.equal(R.hintFor(0b00100, 4), 0);
  // Exhaustive: the bit trick the contract uses under FHE (v - (v >> 1) - (v >> 2)) gives the same count.
  for (let mask = 0; mask < 32; mask++) {
    for (let c = 0; c < R.COLS; c++) {
      const lo = Math.max(0, c - 1);
      const v = (mask & R.hintWindow(c)) >> lo;
      assert.equal(R.hintFor(mask, c), v - (v >> 1) - (v >> 2), `mask ${mask} col ${c}`);
    }
  }
});

test('cluesMatchBoard accepts the true board and rejects one that contradicts a clue', () => {
  const masks = [0b00100, 0b00011, 0b01000, 0, 0, 0, 0, 0, 0];
  const clues = [{ r: 0, c: 2, n: 1 }, { r: 1, c: 0, n: 2 }, { r: 2, c: 4, n: 1 }];
  assert.equal(R.cluesMatchBoard(masks, clues), true);
  assert.equal(R.cluesMatchBoard(masks, []), true);
  const moved = [...masks];
  moved[1] = 0b11000; // the two traps next to column 1 "moved" after the clue
  assert.equal(R.cluesMatchBoard(moved, clues), false);
  assert.equal(R.cluesMatchBoard(masks.slice(1), clues), false);
  assert.equal(R.cluesMatchBoard(masks, [{ r: 0, c: 5, n: 0 }]), false);
});

test('Detective factors keep a ~3% edge against a player who always follows the clue', () => {
  // Greedy detective: inside the clue window each tile is a trap with p = n / width, outside with the row odds;
  // step on the least likely trap (ties go to the middle). The expected return per row should be ~0.97.
  const rand = seeded(2026);
  const ones = (x) => { let n = 0; for (; x; x &= x - 1) n++; return n; };
  const tries = [0, 0], safe = [0, 0];
  for (let game = 0; game < 30000; game++) {
    const masks = R.makeBoardMasks(rand);
    let col = R.START_COL;
    for (let r = 0; r < R.ROWS; r++) {
      const w = R.hintWindow(col), pIn = R.hintFor(masks[r], col) / ones(w);
      let best = null, bestP = 2;
      for (const c of [2, 1, 3, 0, 4]) {
        const p = (w >> c) & 1 ? pIn : R.trapOdds(r);
        if (p < bestP - 1e-9) { bestP = p; best = c; }
      }
      const hard = r >= R.EASY_ROWS ? 1 : 0;
      tries[hard]++;
      if (R.isTrap(masks[r], best)) break;
      safe[hard]++;
      col = best;
    }
  }
  const easyReturn = (safe[0] / tries[0]) * (R.DETECTIVE_EASY_FACTOR_BPS / R.BPS);
  const hardReturn = (safe[1] / tries[1]) * (R.DETECTIVE_HARD_FACTOR_BPS / R.BPS);
  assert.ok(Math.abs(easyReturn - 0.97) < 0.01, `easy ${easyReturn}`);
  assert.ok(Math.abs(hardReturn - 0.97) < 0.015, `hard ${hardReturn}`);
  // With Classic's factors the same player would beat the house by >10% per row: why Detective prices clues in.
  assert.ok((safe[0] / tries[0]) * (R.EASY_FACTOR_BPS / R.BPS) > 1.1);
});
