# TODO — One Wrong Step (Zama S5 Confidential Gaming, deadline 14 Dec 2026 23:59 AoE)

## Now
- [x] 3D assets matching `prototype/reference/design.png` (Fable agent, 2 rounds) #art
- [x] Scene, lighting, camera, HUD matching the reference #frontend
- [x] Screenshot-compare loop: composition matches; all 12 traps + win verified frame-by-frame (`game.capture(type, sec)`) #art
- [x] Round 3 feedback: friends' faces, island bottoms, chest (vendor GLB, hinged lid + gold), matte clouds, glove-model gauntlet #art
- [x] 7 new death weapons from CC0/CC-BY models (anvil, buzz saw, bomb, boulder, pendulum axe, hammer, arrows) #art
- [x] Animation polish: anticipation/squash-stretch hops, camera shake, hit-stop, dust/sparks/smoke/fireball/coins particles #art
- [x] Credits: README section + in-game credit line for CC-BY models (glove, anvil by Zsky) #submission
- [ ] Polish: hero arms longer/flipper-like, safe tiles translucency #art

- [x] Spec: `docs/plans/contracts.md` #contracts
- [x] `chain/OneWrongStep.sol` + 9 Hardhat tests on FHEVM mock (HCU limits enforced) #contracts
- [x] Deployed to Sepolia `0x477D8076f610504Bd5a9781b1dC49d8716129b68`, bankroll 1M cUSDT; `ows:smoke` real round passed (safe step → cash out 1.2933 → board published) #contracts
- [x] One wallet prompt per round: session key named in startGame (payable gas top-up), player-or-session auth on step/peek/cashOut/forfeit, session ACL on stake/peek/payout, background resolveStep, 1-tx Faucet; redeployed `0x3cA90F5808971C8AEa4493b1dCF59dE8a49e7208` + Faucet `0x85eC6A7E…AEfF` (Sourcify verified); 13 tests; Sepolia smoke + browser E2E: 1 prompt per round #contracts #frontend
- [x] Fix: stale reads after session-key txs (zero-handle decrypt error) → handles now come from tx receipts; session-key gas padded 1.5× (a step ran out of gas on Sepolia) and round budget 16M (Sepolia FHE gas ≈ 3× mock) #frontend
- [x] Onchain wait back to the plain tremble (cipher ring removed). Faster: 1 s receipt/KMS polling, moves sent without waiting for the previous tx to be mined (local nonces + fixed gas limits), 0.1 gwei tip. Sepolia: steps ≈ 10–16 s, back-to-back step ≈ 12 s (was ~24 s) #chain
- [x] Cinematic deaths: anticipation gulp, 0.8× tempo, bullet time on the first hit, 0.7 s settle before the card (deaths ≈ 6–9 s incl. hop) #art
- [x] Tremble lasts exactly as long as the decryption: shakes the whole wait, stops within a frame or two of the result (no tail shake); practice 0.75 s #art
- [x] Result screen = just the share card (lands like a photo) + one bar: X · Share (system sheet; copy/download fallback) · Play again · Verify · Home. No title/message/tip. Viewfinder + camera flash + shutter at the snapshot; card tucks away on Verify #ui
- [x] Intro: tiles hidden at the menu, rise out of the clouds row by row when a round starts, then the pickable row lights up blue #art
- [x] Centered UI: start menu (Practice / Play onchain → wallet, faucet, stake, Start), centered loading card for wallet/chain work, top-center status banner with a spinner while waiting; side wallet panel removed #ui
- [x] Played onchain rounds with real MetaMask: one-prompt flow confirmed #frontend
- [x] Source verified on Sourcify (creation + runtime match) via `chain/scripts/verify-sourcify.js` #contracts
- [ ] Optional: Etherscan "Verified" badge (needs ETHERSCAN_API_KEY, or import from Sourcify on Etherscan's verify page) #contracts
- [x] Wire frontend via relayer SDK: connect, get cUSDT, stake, step/resolve, peek, cash out, verify, resume (SDK init + real Sepolia encryption verified in browser) #frontend
- [x] Full onchain round from the browser with MetaMask after deploy #frontend
- [x] Review pass: uniform safe-tile fallback (was cols 0-3 only), no peek while a step is pending, stuck-pending-step recovery in UI, balance check before staking, strict balance reveal; redeployed + re-verified #contracts #frontend
- [x] Hosted: https://one-wrong-step.vercel.app (Vercel, COOP/COEP for SDK threads; SDK init, encryption and board decryption verified on the live site) #submission
- [x] README + credits #submission

- [x] Lightning crash: no more runtime point lights (light-count change recompiled every shader → 2 s freezes) #frontend
- [x] Phone layout: portrait front-view camera, compact HUD/wallet/overlay, safe-area insets; saw slices sideways in front view; trap call-out moved low on phones #frontend
- [x] Debug gallery `?debug` on localhost (all deaths, speed, freeze, camera mode) #frontend
- [x] Buzz saw + pendulum slice the hero in half: legs stay with goo cross-section, cartoon bone, goo fountain + puddle; top half tumbles off dripping #art
- [x] Spikes + arrows ooze goo: spike fountain + puddle, arrow entry/exit wounds that spurt and dribble, goo trail on launch #art
- [x] Goo spills like liquid: sheet spreads over the trap tile, runs roll over the edges and down the sides, drops bead and fall into the void on a loop (replaces the round puddle) #art
- [x] Sound: synthesized SFX for every trap/hop/reveal/win/cash-out/peek + adaptive music loop (drums join after the first safe tile, hats from row 5; muffled during decrypt), music/SFX toggles (M key), prefs saved #audio
- [ ] Listen through all deaths + a full round and list sound tweaks (you) #audio
- [x] Death cam: punches in on the trap tile and stays locked there (fixes the camera drifting after launched-hero deaths) #frontend
- [x] Tap / click / Enter / Esc skips a death straight to the result card (animation keeps playing behind it) #frontend
- [x] Share on X button on the result card (prefilled post per death / win / cash-out) #frontend
- [x] Image share card: grabs the frame right after the hit (tuned per trap; win/cash-out push the camera in), 1200x675 card with headline, row/multiplier, Zama FHE ribbon; share sheet with native share, Post on X (copies the card first), copy, download #frontend
- [ ] Try the share sheet on a real phone (native share into X / Messages) and desktop paste into an X post (you) #frontend
- [x] How-to-play + "what's confidential" panel (? button; opens once on first visit) #frontend
- [x] Hotfix: buzz saw + pendulum crashed after the audio change (local `S` shadowed the audio module) #frontend
- [ ] Review all deaths in the gallery (you) → list fixes #art

- [x] Submission repo: root .gitignore, MIT license, CI (lint + 18 contract tests + 9 rules tests), README rewritten for judges (why FHE, ACL table, fairness, Sepolia gas, trust model), screenshots in docs/media #submission
- [x] Shared `prototype/rules.js` (odds, integer-bps multiplier, verify check) used by practice mode; practice now shows exactly the contract's multipliers (76.87x, was 76.88x) #frontend
- [x] `ows:verify` task: read-only fairness audit of any finished round; all 12 Sepolia rounds pass #contracts
- [x] Contract tests 13 → 18 (board secrecy, odds, multiplier table, stake cap, error paths); coverage 100% statements/functions/lines, 98% branches; solhint/eslint/prettier clean #contracts
- [x] Keyboard play: 1-5 pick a tile, P peek, C cash out #frontend

## Next
- [ ] Record the 3-min video (real person): script in `submission/video-script.md` (you) #submission
- [ ] Post the X thread: draft in `submission/x-thread.md` (you) #submission
- [ ] Put the video + X links into README (replace VIDEO_LINK / X_THREAD_LINK), push, submit the form (you) #submission

## Later
- [~] **Detective mode: private FHE clues** (spec `docs/plans/detective.md`). Before every row the contract counts the traps next to the hero in the next row (cols c-1..c+1) on the encrypted board; only the player + session key can decrypt it. Sibling contract `OneWrongStepDetective.sol` (Classic untouched), calibrated ×1.1222 / ×1.5353 (3 % edge vs a greedy detective, max 13.53×) #contract #design
  - [x] Contract + 8 mock tests (clue correctness incl. edges and a full win, privacy vs stranger/house/public, post-game audit); ~309k HCU per clue #contracts
  - [x] `rules.js` hintWindow / hintFor / cluesMatchBoard + Detective multipliers, 5 new unit tests (incl. simulated 3 % edge) #frontend
  - [x] Frontend: Classic ⇄ Detective menu toggle, clue badge + dashed window outline, Verify also checks clues; practice verified in browser #frontend
  - [x] Deploy scripts versioned (`chain/deploy/`, root .gitignore narrowed to `/deploy/`), `--tags Detective`, `ows:smoke --detective` / `ows:verify --detective` (dry-run passed on a local node) #contracts
  - [x] Deployed to Sepolia `0x78F138E2f056FF0c2C89432188393a20e1303e00` (1M cUSDT bankroll), Sourcify exact match; `ows:smoke --detective` real round passed (clues 0 and 2 decrypted privately, matched the board), `ows:verify --detective` FAIR #contracts
  - [x] Site rebuilt + redeployed: one-wrong-step.vercel.app serves the Detective toggle + contract (COOP/COEP on, /.env 404) #frontend
  - [ ] Play one onchain Detective round in the browser with MetaMask (you) #frontend
- [ ] Race mode (multiplayer on one encrypted board) #stretch
