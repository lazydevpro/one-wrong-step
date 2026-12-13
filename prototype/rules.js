// Game rules shared by the practice board and the fairness check. Pure functions, no DOM, no three.js,
// so they run in Node for unit tests (test/rules.test.mjs).
//
// They mirror chain/contracts/OneWrongStep.sol (Classic) and OneWrongStepDetective.sol exactly: same grid, same
// trap odds, same integer basis-point multiplier math, same Detective clue count. The onchain game never uses
// makeBoard; there the board comes from FHE.randEuint8 and stays encrypted.

export const ROWS = 9;
export const COLS = 5;
export const EASY_ROWS = 4; // rows [0, 4) roll each tile as a trap with p = 25 %, later rows with p = 50 %
export const BPS = 10_000;
export const EASY_FACTOR_BPS = 12_933; // 0.97 / 0.75, a 3 % edge per row
export const HARD_FACTOR_BPS = 19_400; // 0.97 / 0.50
// Detective mode (chain/contracts/OneWrongStepDetective.sol): private clues raise a careful player's survival to
// ~86 % on easy rows and ~63 % on hard rows (greedy clue-follower, simulated), so the factors are priced at
// 0.97 / survival to keep the same 3 % edge. They are the contract's constructor values.
export const DETECTIVE_EASY_FACTOR_BPS = 11_222;
export const DETECTIVE_HARD_FACTOR_BPS = 15_353;
export const START_COL = 2; // the hero starts in front of the middle tile; the opening clue is centred there
const ALL_TRAPS = (1 << COLS) - 1; // 0b11111

/** Trap probability of each tile on row `r` (0-based). */
export const trapOdds = (r) => (r < EASY_ROWS ? 0.25 : 0.5);

/**
 * Multiplier in basis points after clearing `rows` rows: the same truncating math as multiplierAfter() in that
 * mode's contract ('classic' or 'detective').
 */
export function multiplierAfterBps(rows, mode = 'classic') {
  const [easy, hard] = mode === 'detective'
    ? [DETECTIVE_EASY_FACTOR_BPS, DETECTIVE_HARD_FACTOR_BPS]
    : [EASY_FACTOR_BPS, HARD_FACTOR_BPS];
  let m = BPS;
  for (let r = 0; r < rows; r++) m = Math.floor((m * (r < EASY_ROWS ? easy : hard)) / BPS);
  return m;
}

/** Multiplier as a number (10_000 bps = 1.0×). */
export const multiplierAfter = (rows, mode = 'classic') => multiplierAfterBps(rows, mode) / BPS;

/** Is tile `col` a trap in a row's 5-bit mask (bit c set = trap)? Same test as the contract's FHE check. */
export const isTrap = (mask, col) => ((mask >> col) & 1) === 1;

/** Detective clue window when standing on `col`: bit c set = column c is counted (col-1..col+1, clipped). */
export function hintWindow(col) {
  if (!Number.isInteger(col) || col < 0 || col >= COLS) throw new RangeError(`column ${col}`);
  const lo = Math.max(0, col - 1), hi = Math.min(COLS - 1, col + 1);
  return (1 << (hi + 1)) - (1 << lo);
}

/** Detective clue: traps in a row mask next to `col` (0..3). The contract computes the same count under FHE. */
export function hintFor(mask, col) {
  let n = 0;
  for (let v = mask & hintWindow(col); v; v &= v - 1) n++;
  return n;
}

/**
 * Fairness check for Detective clues: does the revealed board reproduce every clue the player decrypted?
 * `clues` is [{ r, c, n }]: n traps in row r around column c.
 */
export function cluesMatchBoard(masks, clues) {
  if (!Array.isArray(masks) || masks.length !== ROWS) return false;
  const onBoard = (h) => Number.isInteger(h.r) && Number.isInteger(h.c) && h.r >= 0 && h.r < ROWS && h.c >= 0 && h.c < COLS;
  return clues.every((h) => onBoard(h) && hintFor(masks[h.r], h.c) === h.n);
}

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
