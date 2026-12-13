# Spec — One Wrong Step onchain (Zama FHEVM, Sepolia)

## What & why
The 3D prototype runs on a local stand-in board. For the hackathon (judged on confidentiality, fairness,
functionality) the board, the stake and the payout must live onchain under FHE:
- **Nobody** (player, house, other players, validators) can read the trap layout while a game runs.
- The layout is **fixed before the first step** and **publicly decryptable after the game**, so anyone can
  check that the house didn't move traps.
- Stakes and payouts are **confidential cUSDT** (ERC-7984): amounts are never visible onchain.

## Game rules (onchain)
- Board: 9 rows × 5 tiles. Each row is an encrypted 5-bit trap mask (`euint8`), all generated in `startGame`
  with `FHE.randEuint8`.
- Difficulty: rows 1–4 each tile is a trap with p = 25 % (`a & b`), rows 5–9 p = 50 % (`a`).
  Every row is guaranteed at least one safe tile (if all 5 bits are set, one random bit is cleared).
- **Movement:** each step goes to *any* tile of the next row (prototype allowed only ±1 column; the
  ±1 rule would need an encrypted drifting safe path, ~5 M HCU of sequential depth — too close to the
  per-tx limit). ⚠️ decision: free movement.
- Step = choose a column (public). The contract computes `isTrap` under FHE, makes **only that bit**
  publicly decryptable, and anyone relays the KMS-signed result back (`resolveStep`, verified with
  `FHE.checkSignatures`). Trap → game lost, stake kept by the house. Safe → row advances.
- Multiplier (public, basis points) is fair odds minus a constant 3% (v2): `0.97 / P(reach row k)`, factors `1 / P(safe)` = ×1.3329 (p 25 %), ×1.9753
  (p 50 %); a peeked row pays `1 / P(safe with peek)` and must be stepped. Clearing all 9 rows pays 92.06× automatically.
- **Cash out** any time after ≥1 safe row and with no step pending: payout = `stake × multiplier`
  computed under FHE and sent as an encrypted cUSDT transfer.
- **Scout peek** (1 per game): privately reveals one tile of the next row to the player only
  (ACL `FHE.allow` + user decryption). Nobody else learns it.
- **Verify board:** after the game the 9 masks are made publicly decryptable; anyone may call
  `publishBoard` with the KMS proof to record the cleartext board onchain (`BoardVerified` event).

## Token
- Constructor takes any ERC-7984 token. Sepolia: Zama's **cUSDTMock** `0x4E7B06D78965594eB5EF5414c357ca21E1554491`
  (underlying USDT mock `0xa7dA08…e9b0` has public `mint`), so players get test cUSDT by mint → approve → wrap.
  ⚠️ decision: use Zama's token rather than our own, so the demo uses real cUSDT plumbing.
- Player approves the game once via `setOperator(game, until)`; stake moves with `confidentialTransferFrom`.
- Stake is capped (`FHE.min`) at `maxStake` to keep `stake × multiplier` inside `uint64`.
- House bankroll = the game's own cUSDT balance (owner tops it up by transfer, withdraws with
  `withdraw`). ⚠️ ERC-7984 transfers silently move 0 when the balance is short, so an under-funded
  bankroll pays 0 — the owner must keep it funded (documented, not solved).

## Out of scope (now)
Race/multiplayer mode, a resolver bot. (Session keys shipped: see one-signature.md.)

## Acceptance criteria
1. Hardhat tests on the FHEVM mock: start with an encrypted stake; board masks are not readable by the
   player; safe step advances + multiplier; trap step ends the game; cash-out credits `stake × mult`;
   peek decrypts for the player only; post-game board reveal + `publishBoard` verifies; replays rejected.
2. Deployed and verified on Sepolia; one full round (start → steps → cash out) works from the browser.
3. Frontend: wallet connect, get test cUSDT, encrypted stake input, step/resolve with pending UI,
   peek, cash-out, verify-board panel; local "practice mode" keeps working with no wallet.
