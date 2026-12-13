# One Wrong Step

**A 3D trap-bridge game where nobody, not even the house, knows where the traps are.**
Built for the Zama Developer Program, Season 5: Confidential Gaming.

[![CI](https://github.com/lazydevpro/one-wrong-step/actions/workflows/ci.yml/badge.svg)](https://github.com/lazydevpro/one-wrong-step/actions/workflows/ci.yml)
![Network: Sepolia](https://img.shields.io/badge/network-Sepolia-6b7cff)
![Zama FHEVM](https://img.shields.io/badge/Zama-FHEVM-ffd208)
![Token: ERC--7984](https://img.shields.io/badge/token-ERC--7984%20cUSDT-2b6de8)
![License: MIT](https://img.shields.io/badge/license-MIT-green)

|                        |                                                                                                                                                                                                                                               |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Play**               | **<https://one-wrong-step.vercel.app>** (Practice needs nothing; onchain needs a Sepolia wallet)                                                                                                                                              |
| **Demo video (3 min)** | VIDEO_LINK                                                                                                                                                                                                                                    |
| **X thread**           | X_THREAD_LINK                                                                                                                                                                                                                                 |
| **Odds & house edge**  | **<https://one-wrong-step.vercel.app/odds.html>**: exact odds, payouts and the proof that no strategy beats the 3% edge                                                                                                                       |
| **Game contract**      | [`0xaaA7Fe16558e4A383ee167F787aEa50ABBF351a6`](https://sepolia.etherscan.io/address/0xaaA7Fe16558e4A383ee167F787aEa50ABBF351a6) on Sepolia · [verified source](https://repo.sourcify.dev/11155111/0xaaA7Fe16558e4A383ee167F787aEa50ABBF351a6) |

![Gameplay: the hero mid-bridge, glowing tiles are the next row's choices](docs/media/gameplay.png)

Cross a 9-row bridge one tile at a time. Every row hides traps: anvils, buzz saws, bombs, a pendulum axe and
eight more. Each safe tile grows your multiplier at fair odds minus a flat 3%, up to **92.06×** for clearing all nine rows. Cash out
whenever you like, or risk it for more. One wrong step and your stake is gone.

The trap layout is **generated and stored encrypted onchain** with Zama FHEVM. The contract checks each step
against the encrypted board and reveals **one bit**: trap or safe. Stakes and payouts are **confidential
ERC-7984 cUSDT**. When the round ends, the whole board becomes publicly decryptable, so anyone can prove it
was fixed before the first move.

---

## Contents

1. [Why this game needs FHE](#1-why-this-game-needs-fhe)
2. [How a round works](#2-how-a-round-works)
3. [Confidentiality design](#3-confidentiality-design)
4. [Fairness and verifiable randomness](#4-fairness-and-verifiable-randomness)
5. [Gameplay and UX](#5-gameplay-and-ux)
6. [Live on Sepolia](#6-live-on-sepolia)
7. [Architecture](#7-architecture)
8. [Run, test, deploy](#8-run-test-deploy)
9. [Testing and code quality](#9-testing-and-code-quality)
10. [Trust model and design decisions](#10-trust-model-and-design-decisions)
11. [Roadmap](#11-roadmap)
12. [Credits and license](#12-credits-and-license)

---

## 1. Why this game needs FHE

A trap-bridge game ("pick the safe tile") is one of the simplest games of chance. It is also impossible to
run fairly on a transparent chain. Every standard approach breaks:

| Where the trap layout lives                 | What goes wrong                                                                                                                                                                   |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Plain contract storage**                  | Anyone reads the storage slot (or simulates the call) and walks the safe path. Every player wins 92×; the bankroll is drained in one block.                                    |
| **On the house's server**                   | You trust the house completely. It sees your choice and can "find" a trap under it, and you can never prove otherwise.                                                            |
| **Commit-reveal by the house**              | The house still picks the layout, so it can choose a nasty one or pre-play it. It must stay online to reveal, and it can simply not reveal rounds it is losing.                   |
| **`block.prevrandao` / blockhash**          | The value is public the moment it exists, so the board is readable before you move. Validators can also bias it.                                                                  |
| **One encrypted value, decrypted per step** | Works for one hidden bit, but a whole board needs a secret that persists across many transactions and is computed on without anyone seeing it. That is exactly what FHE provides. |

**With Zama FHEVM**, the board is a set of encrypted random numbers created by the protocol inside
`startGame` (`FHE.randEuint8`). Nobody ever holds the plaintext: not the player, not the house, not the
contract owner, not validators. The contract computes `isTrap = (row >> col) & 1` **on ciphertexts**, and only
that single bit is decrypted, by Zama's threshold KMS, with a signature the contract verifies. The private
**scout peek** is a real power-up for the same reason: it is decrypted for one player only, which a
transparent chain cannot do.

> Remove the encryption and the game is not just less private: it stops being a game. Either everyone can
> read the safe path, or everyone must trust the house.

## 2. How a round works

```mermaid
sequenceDiagram
    autonumber
    actor P as Player (browser)
    participant G as OneWrongStep.sol
    participant T as cUSDT (ERC-7984)
    participant K as Zama relayer and KMS

    P->>G: startGame(encrypted stake, proof, session key) - the only wallet prompt
    G->>T: confidentialTransferFrom(player to game, encrypted stake)
    G->>G: 9 x FHE.randEuint8 = encrypted trap masks, handles emitted (board committed)
    loop Each row, sent by the session key
        P->>G: step(col)
        G->>G: isTrap = bit col of the encrypted row, only that bit made publicly decryptable
        P->>K: publicDecrypt(isTrap)
        K-->>P: cleartext bit + KMS signature
        P->>G: resolveStep(bit, signature), checked by FHE.checkSignatures
        G-->>P: safe = next row and a bigger multiplier, trap = round lost
    end
    P->>G: cashOut(), or clear row 9 for an automatic payout
    G->>T: confidentialTransfer(game to player, stake x multiplier computed under FHE)
    Note over G: Round over, all 9 rows become publicly decryptable
    P->>K: publicDecrypt(all 9 rows)
    P->>G: publishBoard(board, signature) emits BoardVerified (anyone can call)
```

**One wallet confirmation per round.** The browser keeps a small session key per player address. `startGame`
names it, in the same transaction that takes the encrypted stake, and tops up its Sepolia gas if needed. The
session key then sends every step, peek, cash-out and board record by itself. It can act only on rounds that
name it, and payouts always go to the player's wallet.

**First-time setup** is two quick confirmations: "+100 test cUSDT" (one transaction through the `Faucet`
contract: it mints Zama's mock USDT and wraps it into confidential cUSDT) and a one-year cUSDT operator
approval for the game, requested automatically before the first stake.

**Latency.** A step takes about 10–16 s on Sepolia: one block for `step`, then the KMS decryption. The result
is shown as soon as the signed bit arrives; `resolveStep` is relayed in the background, and the next move is
pipelined behind it. While a tile decrypts, it trembles and the music muffles, so the wait reads as suspense.

## 3. Confidentiality design

| Value                                  | Type         | Who can decrypt                                             | When                                                           |
| -------------------------------------- | ------------ | ----------------------------------------------------------- | -------------------------------------------------------------- |
| Trap board (9 rows)                    | `euint8` × 9 | **Nobody**: the game contract may only compute on it        | While the round runs                                           |
|                                        |              | **Everyone** (public decryption)                            | After the round ends, for verification                         |
| Result of one step                     | `ebool`      | Everyone                                                    | Right after that step: **only that tile's bit**                |
| Scout peek result                      | `ebool`      | **The player and their session key only** (ACL `FHE.allow`) | Immediately                                                    |
| Stake                                  | `euint64`    | The player and their session key                            | Always                                                         |
| Payout (`stake × multiplier`)          | `euint64`    | The player and their session key                            | After cash-out or a win                                        |
| cUSDT balances                         | `euint64`    | The balance owner (ERC-7984)                                | Always                                                         |
| Row reached, column chosen, multiplier | plaintext    | Everyone                                                    | By design: they reveal nothing about unplayed tiles or amounts |

Key points:

- **The house has no backdoor.** The contract owner's only privileged functions are `withdraw` (bankroll) and
  `setMaxStake`. Nothing grants anyone ACL access to the board. A test asserts that the owner cannot decrypt
  it.
- **Minimal disclosure per move.** `step` marks one `ebool` publicly decryptable. Neighbouring tiles, other
  rows and the row masks stay sealed. This is tested too.
- **Amounts stay private end to end.** The stake is encrypted in the browser (`createEncryptedInput`), capped
  under FHE (`FHE.min(stake, maxStake)`), and the payout is computed under FHE (`FHE.div(FHE.mul(stake,
multiplierBps), 10000)`). Explorers only ever show ciphertext handles.
- **Private reads use the right primitive.** The peek, stake and payout use user decryption with an EIP-712
  grant, signed locally by the session key, so the player sees no extra prompt. The step bit and the
  post-game board use public decryption with KMS signatures, because those must be provable to everyone.
- **Safety check on encrypted transfers.** An ERC-7984 transfer with too little balance silently moves 0.
  After `startGame`, the session key privately decrypts the stake that actually arrived; if it is 0, the
  round is closed automatically and the player is pointed to the faucet.

Players see the same model in plain words in the first-visit How-to-play panel:

![How-to-play panel with the "What's confidential" section](docs/media/how-to-play.png)

## 4. Fairness and verifiable randomness

**Randomness is generated onchain, encrypted.** Each row is `FHE.randEuint8()` (rows 1–4: `a & b`, so each
tile is a trap with p = 25 %; rows 5–9: `a`, p = 50 %), masked to 5 bits. If all five tiles roll as traps,
one tile is cleared, chosen uniformly under FHE (`FHE.rem(FHE.randEuint8(), 5)`), so every row is crossable.

**The board is committed before the first move.** `startGame` emits the 9 ciphertext handles in
`GameStarted`. Every later step is evaluated against those exact handles, and every result carries a KMS
signature checked onchain by `FHE.checkSignatures`. A result cannot be forged or replayed: `pending` is
cleared on use, and a test replays a proof to confirm the revert.

**After the round, anyone can audit it.** `_end` makes all 9 rows publicly decryptable. Three ways to check:

1. **In the game:** press **Verify** on the result screen. The browser decrypts the board, paints every trap,
   checks that each of your step results matches it, then records it onchain with `publishBoard` (a
   `BoardVerified` event).
   ![The Verify screen: revealed traps in red, the message "Board matches all 5 of your steps"](docs/media/verify.png)
2. **From a terminal, trusting nothing in our frontend:** run
   `npx hardhat --network sepolia ows:verify --game <id>` in `chain/`. It is read-only (no transaction) and
   checks the following:
   - The handles in `GameStarted` are the handles the game used.
   - The KMS decryption of those handles gives the board.
   - Every `StepResolved` result onchain matches that board.
   - The `BoardVerified` record, if there is one, matches it too.

   **Every Sepolia round audited so far passes** (the 12 rounds on the first contract version, and the rounds on
   the current one). Sample output from the current contract, a round that used the scout peek:

   ```text
   Game 1 · player 0xE37F…83F4 · CashedOut · multiplier 1.0342x
   ✓ board committed in block 12331253, before the first step
   ✓ row 1, tile 4: safe onchain
   ✓ BoardVerified record matches the KMS decryption
   Board (X = trap, o = your safe step, ! = the trap you hit):
      row 1: . X X o X
      row 2: . . . . .
      ...
   FAIR: every result matches the board fixed at the start.
   ```

3. **By hand:** read `boardHandles(id)` and decrypt it with Zama's relayer SDK (`publicDecrypt`), then compare
   with the `StepResolved` events.

**Transparent odds: a constant 3% house edge, for every strategy.** Payouts are fair odds minus 3%, taken
once: after `k` safe rows the multiplier is `0.97 / P(reaching row k)`. Cashing out at any row therefore returns
97% of the stake on average. Each row's factor is `1 / P(safe)`, where `P(safe) = (1 − p) + p⁵/5` (an all-trap
row gets one tile cleared): ×1.3329 on rows 1–4 (×1.2929 on row 1, which carries the edge) and ×1.9753 on rows
5–9.

| Rows cleared          | 1      | 2      | 3      | 4      | 5      | 6      | 7      | 8      | 9          |
| --------------------- | ------ | ------ | ------ | ------ | ------ | ------ | ------ | ------ | ---------- |
| Multiplier            | 1.29×  | 1.72×  | 2.30×  | 3.06×  | 6.05×  | 11.95× | 23.60× | 46.61× | **92.06×** |
| Chance to get there   | 75.0%  | 56.3%  | 42.2%  | 31.7%  | 16.0%  | 8.1%   | 4.1%   | 2.1%   | 1.05%      |
| Average return        | 97.0%  | 97.0%  | 97.0%  | 97.0%  | 97.0%  | 97.0%  | 97.0%  | 97.0%  | 97.0%      |

**The scout peek is priced, so it can't beat the house.** A peeked row is much safer (`1 − p² + 2p⁵/5`: 76% instead
of 51% on rows 5–9), so it pays its own fair factor instead (×1.0662 / ×1.3114), and the player must step on that
row before cashing out. Otherwise "peek, then quit on a trap" would be a free option. An exact solve over every
strategy (when to cash out, which tiles, whether and where to peek, including the 52/256 vs 51/256 bias of the
cleared tile) gives a **best possible return of 97.06%**. The full math, a live simulator and a comparison with
casino games (3% sits next to European roulette's 2.7%) are on the
[odds page](https://one-wrong-step.vercel.app/odds.html). Basis-point factors are rounded down, identical in the
contract and the frontend, and tested on both sides.

## 5. Gameplay and UX

![Start menu: Practice or Play onchain](docs/media/menu.png)

- **Two modes, one game.** _Practice_ is free and plays instantly on a local board with the same rules
  (shared `rules.js`, tested against the contract's math). _Play onchain_ is the real thing on Sepolia.
- **Confidentiality that feels effortless.**
  - One wallet confirmation per round.
  - The balance shows as `•••• cUSDT` until you choose to reveal it (one signature, remembered for a day).
  - A centred status card explains each chain step in plain words ("Encrypting your stake…", "Decrypting tile
    via Zama KMS…").
  - Rounds survive a reload: an open round resumes when you reconnect.
- **Tension by design.** The hero gulps, the tile trembles for exactly as long as the encrypted check takes,
  then 12 hand-animated traps land in slow motion: lightning, spear, cannon, gauntlet, bullets, anvil, buzz
  saw, bomb, boulder, pendulum axe, hammer, arrows. Tap, click, Enter or Esc skips a death.
- **Risk decisions every row.**
  - Cash out any time.
  - One private _scout peek_ per round shows whether a tile of the next row is safe, and only you learn the
    answer. It makes that row safer, so the row pays less and commits you to stepping.
  - Rows 5–9 double the trap odds and pay ×1.98 per row instead of ×1.33.
  - The menu shows what a full clear wins for your stake; the HUD shows what the next safe tile pays; the
    cash-out button shows its live value.
- **Shareable moments.**
  - The result screen is a 1200×675 card grabbed from the exact frame of your fate, with a camera-flash effect.
  - It shares to X or the system share sheet.

  ![Result screen: the share card plus X, Share, Play again, Verify, Home](docs/media/result-screen.png)

  | Death card                                                          | Win card                                                           |
  | ------------------------------------------------------------------- | ------------------------------------------------------------------ |
  | ![Death card: SAWED IN HALF, row 5 of 9](docs/media/card-death.png) | ![Win card: TREASURE, all 9 rows](docs/media/card-win.png) |

- **Sound.** Synthesized SFX for every trap plus an adaptive music loop that builds as you go deeper. Both are
  generated live with Web Audio, so there are no audio files. Music and SFX toggles are remembered.
- **Accessibility and reach.**
  - Keyboard play: **1–5** pick a tile, **P** peek, **C** cash out, **M** music, **Enter/Esc** skip.
  - Labelled buttons.
  - A first-visit How-to-play panel that explains what is confidential.
  - A portrait phone layout with a front camera and safe-area insets.

<p align="center"><img src="docs/media/phone.png" alt="Phone layout, portrait" width="260"></p>

## 6. Live on Sepolia

| Contract                             | Address                                                                                                                         | Source                                                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| OneWrongStep                         | [`0xaaA7Fe16558e4A383ee167F787aEa50ABBF351a6`](https://sepolia.etherscan.io/address/0xaaA7Fe16558e4A383ee167F787aEa50ABBF351a6) | [Sourcify, exact match](https://repo.sourcify.dev/11155111/0xaaA7Fe16558e4A383ee167F787aEa50ABBF351a6) |
| Faucet (mint + wrap in one tx)       | [`0x85eC6A7Ebdd42C4AE886Ef52aeFFFC645A60AEfF`](https://sepolia.etherscan.io/address/0x85eC6A7Ebdd42C4AE886Ef52aeFFFC645A60AEfF) | [Sourcify, exact match](https://repo.sourcify.dev/11155111/0x85eC6A7Ebdd42C4AE886Ef52aeFFFC645A60AEfF) |
| cUSDT: Zama's `cUSDTMock` (ERC-7984) | `0x4E7B06D78965594eB5EF5414c357ca21E1554491`                                                                                    | Zama                                                                                                   |
| USDT mock (underlying)               | `0xa7dA08FafDC9097Cc0E7D4f113A61e31d7e8e9b0`                                                                                    | Zama                                                                                                   |

The game uses **Zama's own Sepolia cUSDT**, so stakes and payouts run through real ERC-7984 plumbing
(`setOperator`, `confidentialTransferFrom`, `confidentialTransfer`). The bankroll was seeded with 1,000,000
cUSDT, and stakes are capped at 1,000 cUSDT.

**End to end, for real.** Full rounds have been played on this contract from the browser with MetaMask and
with the scripted `ows:smoke` task. They covered start → steps → peek → cash out → verify → record board, and
deaths. The first contract version (`0x3cA90F5808971C8AEa4493b1dCF59dE8a49e7208`, 3% edge per row, free peek)
played 12 rounds: 3 cash-outs and 9 deaths, all passing `ows:verify`. The current version (constant 3% edge,
priced peek) passed the same smoke round with a peek and its audit. The
automatic payout for clearing all nine rows has the same code path as cash-out and is covered by the contract
tests; a win can't be staged on Sepolia, because nobody can see the board.

Gas measured on Sepolia (FHE operations cost more there than on the local mock):

| Call                                                   | Gas used (Sepolia)                                                                                    |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `startGame` (stake transfer + 9 encrypted random rows) | ~5.2 M                                                                                                |
| `step`                                                 | ~356 k                                                                                                |
| `resolveStep`                                          | ~382 k for a safe tile · ~1.47 M for a trap (it ends the round and opens all 9 rows for verification) |
| `peek`                                                 | ~677 k                                                                                                |
| `cashOut`                                              | ~2.39 M                                                                                               |
| `publishBoard`                                         | ~521 k                                                                                                |

## 7. Architecture

```
chain/                       Hardhat + FHEVM
  contracts/OneWrongStep.sol   the game (one contract, 352 lines, NatSpec-documented)
  contracts/Faucet.sol         test-token faucet: mint mock USDT + wrap to cUSDT in one tx
  contracts/mocks/             local stand-ins for Zama's Sepolia USDT / cUSDT (tests only)
  test/OneWrongStep.ts         20 tests on the FHEVM mock (HCU limits enforced)
  tasks/OneWrongStep.ts        ows:smoke (real round on Sepolia), ows:verify (fairness audit)
  deploy/deploy.ts             deploys game + faucet, seeds bankroll, writes prototype/chain-config.js
  deployments/sepolia/         deployment records + exact solc input (used for Sourcify verification)
prototype/                   the game client: plain ES modules, no bundler
  index.html                   UI shell: menu, HUD, result screen, How-to-play
  main.js                      three.js scene, game loop, animations, UI flow
  rules.js                     pure game rules shared with the contract (odds, multiplier, verify check)
  odds.js + odds.html          exact odds, house-edge proof (solves every strategy) and simulator page
  chain.js                     ethers + Zama relayer SDK: encrypt, decrypt, session key, tx pipelining
  audio.js                     synthesized SFX + adaptive music (Web Audio)
  assets.js, weapons.js, look.js   procedural models, trap props, renderer/lighting
  test/rules.test.mjs          9 unit tests (node --test)
  scripts/build-site.mjs       static build: traces imports, ships only what's loaded, adds COOP/COEP
docs/plans/                  design specs: contracts.md (rules, token, acceptance), one-signature.md
docs/media/                  screenshots used in this README
```

**Contract API** (`chain/contracts/OneWrongStep.sol`):

| Function                                                                                 | Who               | What                                                                                                                                         |
| ---------------------------------------------------------------------------------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `startGame(externalEuint64 stake, bytes proof, address session)` payable                 | player            | Takes the encrypted stake (capped at `maxStake`), generates the encrypted board, names the session key and forwards any ETH sent as its gas. |
| `step(id, col)`                                                                          | player or session | FHE trap check on the next row; exposes only that bit.                                                                                       |
| `resolveStep(id, cleartexts, kmsProof)`                                                  | anyone            | Verifies the KMS signature, then advances, ends the round, or pays out on row 9.                                                             |
| `cashOut(id)`                                                                            | player or session | Encrypted payout `stake × multiplierBps / 10000`, always to the player.                                                                      |
| `peek(id, col)`                                                                          | player or session | Once per round; the result is decryptable by the player (and session) only. That row pays the peek factor and must be stepped.               |
| `forfeit(id)`                                                                            | player or session | Gives up an active round.                                                                                                                    |
| `publishBoard(id, cleartexts, kmsProof)`                                                 | anyone            | After the round, records the KMS-verified board (`BoardVerified`).                                                                           |
| `withdraw`, `setMaxStake`                                                                | owner             | Bankroll and stake cap. No access to the board.                                                                                              |
| `getGame`, `boardHandles`, `revealedBoard`, `multiplierAfter`, `nextMultiplier`, …        | view              |                                                                                                                                              |

**Frontend chain layer** (`prototype/chain.js`):

- It loads the relayer SDK and encrypts the stake in the browser (WASM threads, enabled by COOP/COEP
  headers).
- It reads every handle from transaction receipts rather than from RPC state, which avoids stale reads.
- Session-key transactions are pipelined with local nonces and fixed gas limits, so the next move is sent
  before the previous one is mined.

## 8. Run, test, deploy

**Play locally** (Node ≥ 20):

```bash
cd prototype && npm install && npm run dev        # http://localhost:5173
```

Practice mode works with no wallet. `http://localhost:5173/?debug` opens a death-animation gallery, available
on localhost only. It plays any trap on any tile at ½× or ¼× speed, freezes frames, and switches between the
side and phone views.

**Contracts:**

```bash
cd chain && npm install
npm test               # 20 tests on the FHEVM mock
npm run coverage       # solidity-coverage
npm run lint           # solhint + eslint + prettier
npx hardhat --network sepolia ows:verify --game 1    # audit any finished Sepolia round (read-only)
```

**Deploy your own** (Sepolia). Keys are stored by Hardhat's `vars`, never in the repo:

```bash
npx hardhat vars set PRIVATE_KEY          # funded Sepolia deployer
npm run deploy:sepolia                    # game + faucet, seeds 1,000,000 cUSDT bankroll, writes prototype/chain-config.js
npx hardhat --network sepolia ows:smoke   # plays a real round through Zama's relayer + KMS
npm run verify:sourcify -- <address> OneWrongStep
```

**Host the frontend:** `cd prototype && npm run build` writes a static site to `deploy/one-wrong-step/` with
`vercel.json` (COOP/COEP headers for the SDK's WASM threads). Deploy that folder to any static host
(`vercel deploy --prod`).

## 9. Testing and code quality

|                                   |                                                                                                        |
| --------------------------------- | ------------------------------------------------------------------------------------------------------ |
| **Contract tests**                | 20 Hardhat tests on the FHEVM mock with HCU limits enforced (`chain/test/OneWrongStep.ts`)             |
| **Coverage** (`OneWrongStep.sol`) | **100 %** statements · **100 %** functions · **100 %** lines · **98 %** branches (`Faucet.sol`: 100 %) |
| **Frontend tests**                | 12 unit tests for the shared rules and the exact house-edge solve (`prototype/test/rules.test.mjs`)    |
| **Lint**                          | solhint (0 warnings), ESLint, Prettier, `tsc --noEmit`: all clean                                      |
| **CI**                            | GitHub Actions runs lint + contract tests + frontend tests on every push                               |
| **Live audit**                    | `ows:verify` passes on every Sepolia round audited (12 on v1, plus the current contract's rounds)      |

What the contract tests cover:

- **Confidentiality.** The board is unreadable by the player, the owner and the public during a round; a step
  reveals only its own bit; peek results are visible to the player only.
- **Fairness.** The board is published and verified after a round. Replayed KMS proofs are rejected. Odds are
  statistically checked over 12 generated boards. The multiplier table equals the frontend's, every cash-out
  row returns 97%, and a peeked row pays its peek factor and blocks cash-out until stepped.
- **Money flows.**
  - Encrypted stake, with the cap enforced.
  - Cash-out of `stake × multiplier`, and automatic payout after row 9.
  - The faucet mints and wraps in one transaction; only the owner can withdraw.
- **Session keys.**
  - One wallet confirmation per round.
  - Strangers are rejected.
  - Gas money is forwarded, or refunded when there is no session key.
  - If forwarding fails, the whole start reverts.
- **Misuse.** Bad columns, early `publishBoard`, acting on finished rounds, and double peeks all revert.

Design specs and acceptance criteria live in [`docs/plans/`](docs/plans/).

## 10. Trust model and design decisions

These are deliberate choices, stated so they can be judged:

- **Free movement:** any tile of the next row can be chosen. An "adjacent tiles only" rule would need an
  encrypted drifting safe path, about 5 M HCU of sequential FHE depth, which is too close to the per-transaction
  limit. Free movement keeps every step one cheap FHE check.
- **The multiplier is public.** It reveals how far a player got, never how much they staked or won.
- **Session key scope.**
  - It lives in the browser's localStorage and can play only rounds that name it.
  - It can never redirect a payout: payouts are hard-coded to the player.
  - It holds a small gas allowance: the shortfall against a 16 M-gas round budget at current fees, capped at
    0.05 ETH. Leftovers carry over to the next round.
  - Rounds started in another browser still work, with a wallet prompt per move.
- **House bankroll.**
  - The owner can withdraw it, which is the normal custody of a house bankroll.
  - The owner cannot read or change any board, or alter a round in progress.
  - ERC-7984 transfers move 0 on insufficient balance, so the bankroll must stay funded. It was seeded with
    1,000,000 cUSDT against a 1,000 cUSDT stake cap (a full clear pays at most 92,064).
- **Stake cap (`maxStake`, 1,000 cUSDT)** keeps `stake × multiplier` inside `uint64`.
- **The trap animation is cosmetic.** Whether a tile is a trap is decided onchain; which of the 12 animations
  plays is chosen by the client.

## 11. Roadmap

- **Race mode:** several players on one encrypted board, each with private peeks.
- **Mainnet:** deploy against Zama's mainnet confidential tokens.

## 12. Credits and license

**3D models** from [Poly Pizza](https://poly.pizza) (full list: `prototype/models/vendor/CREDITS.md`):

- **Boxing Gloves** and **Anvil** by **Zsky**, [CC-BY 3.0](https://creativecommons.org/licenses/by/3.0/):
  <https://poly.pizza/m/l2S6HNEpey>, <https://poly.pizza/m/l14TsgNmIT>.
- Chest, saw blade, bomb, rock, axe and arrow by **Quaternius**; saw platform by **KelecikDev**; mallet by
  **CreativeTrio**. All CC0.

**Built with:**

- [Zama FHEVM](https://docs.zama.org/protocol) and the relayer SDK
- [OpenZeppelin Confidential Contracts](https://github.com/OpenZeppelin/openzeppelin-confidential-contracts)
  (ERC-7984)
- [three.js](https://threejs.org)
- [ethers](https://docs.ethers.org)

**License.** The game code is [MIT](LICENSE). `chain/` started from Zama's
[fhevm-hardhat-template](https://github.com/zama-ai/fhevm-hardhat-template); its original BSD-3-Clause-Clear
license is kept in `chain/LICENSE.zama-template`. Third-party models keep their own licenses (above).
