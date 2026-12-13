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
export const EASY_FACTOR_BPS = 12_933; // 0.97 / 0.75, a 3 % edge per row
export const HARD_FACTOR_BPS = 19_400; // 0.97 / 0.50
const ALL_TRAPS = (1 << COLS) - 1; // 0b11111

/** Trap probability of each tile on row `r` (0-based). */
export const trapOdds = (r) => (r < EASY_ROWS ? 0.25 : 0.5);

/** Multiplier in basis points after clearing `rows` rows. Same truncating math as multiplierAfter(). */
export function multiplierAfterBps(rows) {
  let m = BPS;
  for (let r = 0; r < rows; r++) m = Math.floor((m * (r < EASY_ROWS ? EASY_FACTOR_BPS : HARD_FACTOR_BPS)) / BPS);
  return m;
}

/** Multiplier as a number (10_000 bps = 1.0×). */
export const multiplierAfter = (rows) => multiplierAfterBps(rows) / BPS;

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
