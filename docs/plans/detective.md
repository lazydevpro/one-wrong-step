# Spec — Detective mode (FHE-computed private hints)

## What & why

Classic One Wrong Step is pure luck plus one scout peek. Judges score gameplay and "how meaningfully
confidentiality shapes the game". Detective mode adds deduction: after every safe step the contract computes,
**under FHE on the encrypted board**, how many traps sit in the next row next to the hero, and only the player can
decrypt that number. This is a second private-decryption mechanic, used on every step rather than once a game.

## Rules

- Same board as Classic: 9 × 5 tiles, encrypted 5-bit row masks from `FHE.randEuint8`, 25 % traps on rows 1–4,
  50 % after that, never a full row. Moves, steps, peek, cash out and board reveal work exactly as in Classic.
- **Hint:** standing on column `c`, the hint is the number of traps in the **next row** among columns
  `c-1, c, c+1` (clipped at the edges, so 2 tiles at columns 1 and 5). It ranges from 0 to 3.
  - **Opening hint:** `startGame` computes the hint for row 1 around column 3. The hero starts in the middle.
  - **After each safe step** on row `r`, column `c`, `resolveStep` computes the hint for row `r+1` around `c`.
    There is none after the last row.
- **Privacy:** the hint is ACL-granted to the contract, the player and the session key only. It is never made
  publicly decryptable: the house, other players and relayers can't read it. After the game the board is public,
  so anyone can recompute and audit every hint.
- **Payout:** hints make survival far likelier. A greedy hint-follower survives easy rows ~86 % of the time
  (Classic: 75 %) and hard rows ~63 % (Classic: 50 %). Clearing all 9 rows goes from 1 % to ~5.6 %. With
  Classic's multipliers the house would lose 12–23 % per row. ⚠️ decision: Detective multipliers are constructor
  immutables. The default is the calibrated 3 % edge against a greedy detective, `0.97 / survival`:
  ×1.1222 easy, ×1.5353 hard, 13.53× max. Classic's table (×1.2933 / ×1.94) is the alternative.

## FHE cost

Hint = `v - (v >> 1) - (v >> 2)` with `v = (row & window) >> lo`, the popcount of a value of 3 bits or fewer.
That is 1 scalar `and`, 3 scalar `shr` and 2 encrypted `sub` on `euint8`. It adds a little HCU to `resolveStep`
and to `startGame`, and stays inside the per-tx HCU limits. The FHEVM mock enforces those limits in the tests.

## Contract

`chain/contracts/OneWrongStepDetective.sol` is a new contract. `OneWrongStep.sol` stays untouched: it is deployed
and Sourcify-verified. Nothing in it is `virtual` and its state is `private`, so it can't be extended. The new
contract is a copy with these changes:

- `Game` gains `euint8 hint`, `uint8 hintRow` and `uint8 hintCol`. `GameView` exposes them.
- New event `HintReady(gameId, row, col, handle)`, emitted from `startGame` and from safe `resolveStep`s.
- `easyFactorBps` and `hardFactorBps` are immutables. `multiplierAfter` becomes `view`.

## Acceptance criteria

1. Mock tests: every hint, decrypted by the player, equals the popcount of the next row's window on the
   mock-decrypted board. This holds for the opening hint, for every safe step through a full win, and at both edge
   columns.
2. The hint is private: the player and the session key can decrypt it, while another player, the house and public
   decryption cannot.
3. Post-game verification still works: `publishBoard` records the board, and the revealed board reproduces every
   `HintReady` value (via `rules.js` `hintFor`).
4. The new contract passes the HCU limits in the mock, and Classic's 18 tests still pass unchanged.
5. `prototype/rules.js`: `hintWindow`, `hintFor` and the Detective multiplier table, with unit tests.
6. Frontend: a Classic ⇄ Detective toggle in the start menu. In both practice and onchain, the hint number shows on
   the hero's tile after each safe step and on the start platform. Onchain Detective is hidden until
   `chain-config.js` has a Detective address.
7. README section and TODO update. `npm run lint` and `npm test` pass in `chain/` and `prototype/`.
8. After the user approves: deploy to Sepolia, seed the bankroll, run a smoke round with a decrypted hint, play it
   in the browser, and verify the source on Sourcify.
