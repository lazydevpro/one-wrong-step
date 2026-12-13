// Unit tests for the shared game rules (node --test). Run: npm test (in prototype/).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as R from '../rules.js';
import * as O from '../odds.js';

// multiplierAfter(0..9) as returned by the deployed contract (chain/test/OneWrongStep.ts asserts the same table).
const CONTRACT_TABLE_BPS = [10000, 12929, 17233, 22969, 30615, 60473, 119452, 235953, 466077, 920641];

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
  assert.equal(R.multiplierAfter(9), 92.0641);
});

test('factors are 1 / P(safe), rounded down, and P(safe) matches the exact board distribution', () => {
  assert.equal(R.FAIR_EASY_BPS, Math.floor(R.BPS / R.safeChance(0)));
  assert.equal(R.FAIR_HARD_BPS, Math.floor(R.BPS / R.safeChance(8)));
  assert.equal(R.PEEK_EASY_BPS, Math.floor(R.BPS / R.peekSafeChance(0)));
  assert.equal(R.PEEK_HARD_BPS, Math.floor(R.BPS / R.peekSafeChance(8)));
  // The closed forms agree with the exact 32-mask distribution (averaged over columns).
  for (const r of [0, 8]) {
    const d = O.rowDistribution(r);
    const avgSafe = [0, 1, 2, 3, 4].reduce((s, c) => s + d.reduce((t, pr, m) => t + (R.isTrap(m, c) ? 0 : pr), 0), 0) / 5;
    assert.ok(Math.abs(avgSafe - R.safeChance(r)) < 1e-12, `row ${r}`);
  }
});

test('constant 3% edge: cashing out after any row returns 97% on average', () => {
  for (const { rows, rtp } of O.cashOutTable()) assert.ok(rtp > 0.969 && rtp <= 0.97, `rows ${rows}: ${rtp}`);
});

test('the house wins against every strategy, peek included (exact optimum over all strategies)', () => {
  const best = O.bestPossibleReturn();
  assert.ok(best < 0.971 && best > 0.969, `best possible return ${best}`);
  assert.ok(O.bestPossibleReturn({ allowPeek: false }) < 0.971);
});

test('a peeked row pays its smaller peek factor', () => {
  assert.equal(R.nextMultiplierBps(12929, 1, true), Math.floor((12929 * R.PEEK_EASY_BPS) / R.BPS));
  assert.ok(R.multiplierAfter(9, 4) < R.multiplierAfter(9));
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
