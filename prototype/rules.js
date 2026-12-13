// Game rules shared by the practice board and the fairness check. Pure functions, no DOM, no three.js,
// so they run in Node for unit tests (test/rules.test.mjs).
//
// They mirror chain/contracts/OneWrongStep.sol exactly: same grid, same trap odds, same integer
// basis-point multiplier math. The onchain game never uses makeBoard; there the board comes from
// FHE.randEuint8 and stays encrypted.

export const ROWS = 9;
export const COLS = 5;
export const EASY_ROWS = 4; // rows [0, 4) roll each tile as a trap with p = 25 %, later rows with p = 50 %
export const BPS = 10_000;
// Fair odds minus one constant 3% edge: after k safe rows the multiplier is 0.97 / P(reaching row k), so every
// strategy returns 97% on average. Factors are 1 / P(safe) rounded down (see safeChance / peekSafeChance).
export const EDGE_BPS = 300;
export const FAIR_EASY_BPS = 13_329; // 1 / 0.7501953125
export const FAIR_HARD_BPS = 19_753; // 1 / 0.50625
export const PEEK_EASY_BPS = 10_662; // 1 / 0.937890625 (a row played with the scout peek)
export const PEEK_HARD_BPS = 13_114; // 1 / 0.7625
const ALL_TRAPS = (1 << COLS) - 1; // 0b11111

/** Trap probability of each tile on row `r` (0-based). */
export const trapOdds = (r) => (r < EASY_ROWS ? 0.25 : 0.5);

/** Chance that the tile you pick on row `r` is safe: (1 - p) + p^5 / 5 (an all-trap row gets one tile cleared). */
export const safeChance = (r) => { const p = trapOdds(r); return 1 - p + p ** 5 / 5; };

/** Same, playing the row with the scout peek (peek a tile, step there if safe, else on another): 1 - p^2 + 2p^5/5. */
export const peekSafeChance = (r) => { const p = trapOdds(r); return 1 - p * p + (2 * p ** 5) / 5; };

/** Chance of clearing the first `rows` rows without the peek. */
export const reachChance = (rows) => { let s = 1; for (let r = 0; r < rows; r++) s *= safeChance(r); return s; };

/** Multiplier (bps) after safely clearing `row` from `m`. Same truncating math as the contract's nextMultiplier(). */
export function nextMultiplierBps(m, row, peeked = false) {
  let f = row < EASY_ROWS ? (peeked ? PEEK_EASY_BPS : FAIR_EASY_BPS) : (peeked ? PEEK_HARD_BPS : FAIR_HARD_BPS);
  if (row === 0) f = Math.floor((f * (BPS - EDGE_BPS)) / BPS); // the 3% edge, taken once
  return Math.floor((m * f) / BPS);
}

/** Multiplier in basis points after clearing `rows` rows (`peekRow`: the row played with the peek, or -1). */
export function multiplierAfterBps(rows, peekRow = -1) {
  let m = BPS;
  for (let r = 0; r < rows; r++) m = nextMultiplierBps(m, r, r === peekRow);
  return m;
}

/** Multiplier as a number (10_000 bps = 1.0×). */
export const multiplierAfter = (rows, peekRow = -1) => multiplierAfterBps(rows, peekRow) / BPS;

/** Is tile `col` a trap in a row's 5-bit mask (bit c set = trap)? Same test as the contract's FHE check. */
export const isTrap = (mask, col) => ((mask >> col) & 1) === 1;

/**
 * One row mask: each tile is a trap with the row's odds; if all five roll as traps, one tile chosen
 * uniformly is cleared, so every row has a safe tile (the contract does the same under FHE).
 */
export function randomRowMask(r, rand = Math.random) {
  const p = trapOdds(r);
  let mask = 0;
  for (let c = 0; c < COLS; c++) if (rand() < p) mask |= 1 << c;
  if (mask === ALL_TRAPS) mask ^= 1 << Math.floor(rand() * COLS);
  return mask;
}

/** A practice board: ROWS trap masks. `rand` is injectable for tests. */
export const makeBoardMasks = (rand = Math.random) => Array.from({ length: ROWS }, (_, r) => randomRowMask(r, rand));

/**
 * Fairness check after a round: does the revealed board agree with every step result the player saw?
 * `path` is [{ r, c, trap }], one entry per step taken; every tile must be on the board.
 */
export function boardMatchesPath(masks, path) {
  if (!Array.isArray(masks) || masks.length !== ROWS) return false;
  const onBoard = (p) => Number.isInteger(p.r) && Number.isInteger(p.c) && p.r >= 0 && p.r < ROWS && p.c >= 0 && p.c < COLS;
  return path.every((p) => onBoard(p) && isTrap(masks[p.r], p.c) === Boolean(p.trap));
}
