// Exact odds of One Wrong Step, for the odds page and the tests. Pure functions over rules.js.
//
// The contract builds each row from encrypted random bytes: every tile is a trap with the row's odds p, and if all
// five come up traps, one tile is cleared (picked by a random byte mod 5, so tile 0 is 52/256 and the rest 51/256).
// rowDistribution() is that exact probability for each of the 32 row masks; everything else follows from it.
import * as R from './rules.js';

const CLEAR_WEIGHT = [52 / 256, 51 / 256, 51 / 256, 51 / 256, 51 / 256];

/** Probability of each 5-bit trap mask on row r, exactly as the contract generates it. */
export function rowDistribution(r) {
  const p = R.trapOdds(r);
  const d = new Array(32).fill(0);
  for (let m = 0; m < 32; m++) {
    let pr = 1;
    for (let c = 0; c < R.COLS; c++) pr *= (m >> c) & 1 ? p : 1 - p;
    d[m] = pr;
  }
  const all = d[31];
  d[31] = 0;
  for (let c = 0; c < R.COLS; c++) d[31 ^ (1 << c)] += all * CLEAR_WEIGHT[c];
  return d;
}

const prob = (r, f) => rowDistribution(r).reduce((s, pr, m) => s + (f(m) ? pr : 0), 0);
const safe = (m, c) => !R.isTrap(m, c);

/** Best single-tile safe chance on row r (any column) and best peek-then-step chance (any pair of columns). */
export function rowChances(r) {
  let step = 0, peek = 0;
  for (let a = 0; a < R.COLS; a++) {
    step = Math.max(step, prob(r, (m) => safe(m, a)));
    for (let b = 0; b < R.COLS; b++) if (a !== b) peek = Math.max(peek, prob(r, (m) => safe(m, a)) + prob(r, (m) => !safe(m, a) && safe(m, b)));
  }
  return { step, peek };
}

/**
 * The best average return any player can get, over every possible strategy: when to cash out, which tiles to
 * pick (including the slightly favoured tile 0), whether and where to use the peek. Exact (dynamic programming).
 * The peek commits you to stepping on that row, as the contract enforces.
 */
export function bestPossibleReturn({ allowPeek = true } = {}) {
  const ch = Array.from({ length: R.ROWS }, (_, r) => rowChances(r));
  const memo = new Map();
  const V = (r, m, pk) => {
    const key = `${r}|${m}|${pk}`;
    if (memo.has(key)) return memo.get(key);
    let v;
    if (r === R.ROWS) v = m;
    else {
      const cash = r > 0 ? m : 0;
      const step = ch[r].step * V(r + 1, R.nextMultiplierBps(m, r, false), pk);
      const peek = pk ? ch[r].peek * V(r + 1, R.nextMultiplierBps(m, r, true), false) : 0;
      v = Math.max(cash, step, peek);
    }
    memo.set(key, v);
    return v;
  };
  return V(0, R.BPS, allowPeek) / R.BPS;
}

/** Per cash-out row: multiplier, chance to get there, and average return (stake = 1), without the peek. */
export function cashOutTable() {
  return Array.from({ length: R.ROWS }, (_, i) => {
    const rows = i + 1;
    const mult = R.multiplierAfter(rows);
    const chance = R.reachChance(rows);
    return { rows, mult, chance, rtp: mult * chance };
  });
}
