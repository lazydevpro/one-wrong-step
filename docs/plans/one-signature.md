# One wallet prompt per game

## Problem
A chain round asks the wallet roughly 20 times: startGame, then two transactions per row (`step` + `resolveStep`
with the KMS proof), plus peek, cash out and "record proof". Players should approve once per game; the rest
must happen automatically.

## Approach: per-player session key
- The browser keeps a small burner key per player address (localStorage). It is **not** a custodial wallet:
  payouts always go to the player; the key can only act on games that name it.
- `startGame(encStake, proof, session)` is `payable`: the single wallet prompt also forwards a little Sepolia
  ETH to the session key (only the shortfall vs. a gas budget, so later games often send 0).
- `step / peek / cashOut / forfeit` take the `gameId` and accept `msg.sender == player || msg.sender == session`.
  `resolveStep` and `publishBoard` were already permissionless.
- ACL: peek result, stake and payout are also allowed to the session key, so the browser decrypts them with a
  locally signed EIP-712 request instead of a wallet signature.
- Each step shows its result as soon as the KMS proof arrives; `resolveStep` is sent in the background and the
  next action waits for it.
- Faucet: a tiny `Faucet` contract mints mock USDT and wraps it straight to the caller (3 prompts → 1).
- Balance pre-check before a round is skipped (it needed a decrypt signature). ERC-7984 transfers move 0 on
  insufficient funds, so after startGame the session key decrypts the stake; if it is 0 the round is forfeited
  automatically and the player is told to use the faucet.

## Prompts after the change
- First time ever: "Allow game to take stakes" (setOperator, valid 1 year).
- Faucet: 1.
- Each game: **1** (startGame, with the gas top-up).
- Optional "Reveal balance": 1 signature per day (cached).

## Acceptance
- Contract tests cover session-key steps/peek/cash-out, rejection of other callers, ETH forwarding, ACL on
  session decryption.
- On Sepolia, a full round (steps, peek, cash out, verify + record board) needs exactly one wallet prompt.
