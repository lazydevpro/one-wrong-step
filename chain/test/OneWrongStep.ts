import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { FhevmType } from "@fhevm/hardhat-plugin";
import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import { Faucet, MockConfidentialUSDT, MockUSDT, OneWrongStep } from "../types";

const USDT = (n: number) => BigInt(Math.round(n * 1e6));
const MAX_STAKE = USDT(1000);

describe("OneWrongStep", function () {
  let house: HardhatEthersSigner, alice: HardhatEthersSigner, bob: HardhatEthersSigner, carol: HardhatEthersSigner;
  let usdt: MockUSDT, cusdt: MockConfidentialUSDT, game: OneWrongStep;
  let gameAddr: string, tokenAddr: string;

  before(async function () {
    [house, alice, bob, carol] = await ethers.getSigners(); // carol plays the role of a session key
  });

  beforeEach(async function () {
    if (!fhevm.isMock) this.skip();
    usdt = await (await ethers.getContractFactory("MockUSDT")).deploy();
    cusdt = await (await ethers.getContractFactory("MockConfidentialUSDT")).deploy(await usdt.getAddress());
    tokenAddr = await cusdt.getAddress();
    game = await (await ethers.getContractFactory("OneWrongStep")).deploy(tokenAddr, MAX_STAKE);
    gameAddr = await game.getAddress();

    // Bankroll for the house, wallets for the players (mint USDT → wrap into cUSDT).
    for (const [who, amount, to] of [
      [house, USDT(1_000_000), gameAddr],
      [alice, USDT(10_000), alice.address],
      [bob, USDT(10_000), bob.address],
    ] as const) {
      await usdt.mint(who.address, amount);
      await usdt.connect(who).approve(tokenAddr, amount);
      await cusdt.connect(who).wrap(to, amount);
    }
    const until = (await ethers.provider.getBlock("latest"))!.timestamp + 86_400;
    await cusdt.connect(alice).setOperator(gameAddr, until);
    await cusdt.connect(bob).setOperator(gameAddr, until);
  });

  // ---------------------------------------------------------------- helpers
  async function balanceOf(who: HardhatEthersSigner) {
    const h = await cusdt.confidentialBalanceOf(who.address);
    return fhevm.userDecryptEuint(FhevmType.euint64, h, tokenAddr, who);
  }

  async function start(who: HardhatEthersSigner, stake: bigint, session = ethers.ZeroAddress, value = 0n) {
    const enc = await fhevm.createEncryptedInput(gameAddr, who.address).add64(stake).encrypt();
    await (await game.connect(who).startGame(enc.handles[0], enc.inputProof, session, { value })).wait();
    return game.activeGame(who.address);
  }

  /** Test oracle: read the encrypted board through the mock debugger (impossible on a real network). */
  async function board(gameId: bigint) {
    const handles = await game.boardHandles(gameId);
    const out: number[] = []; // sequential: the mock coprocessor can't serve parallel queries
    for (const h of handles) out.push(Number(await fhevm.debugger.decryptEuint(FhevmType.euint8, h)));
    return out;
  }
  const safeCol = (mask: number) => [0, 1, 2, 3, 4].find((c) => !(mask & (1 << c)))!;
  const trapCol = (mask: number) => [0, 1, 2, 3, 4].find((c) => mask & (1 << c));

  async function stepAndResolve(who: HardhatEthersSigner, gameId: bigint, col: number) {
    await (await game.connect(who).step(gameId, col)).wait();
    const { pendingTrap } = await game.getGame(gameId);
    const res = await fhevm.publicDecrypt([pendingTrap]);
    // Anyone can relay the result — use bob to prove it.
    await (await game.connect(bob).resolveStep(gameId, res.abiEncodedClearValues, res.decryptionProof)).wait();
    return res;
  }

  /** Find a game whose board has at least one trap in row 0 (re-rolls otherwise). */
  async function startWithTrapInRow(who: HardhatEthersSigner, row: number, stake = USDT(10)) {
    for (let i = 0; i < 20; i++) {
      const id = await start(who, stake);
      const b = await board(id);
      if (trapCol(b[row]) !== undefined) return { id, b };
      await (await game.connect(who).forfeit(id)).wait();
    }
    throw new Error("no trap generated in 20 boards");
  }

  // ---------------------------------------------------------------- tests
  it("starts a game with an encrypted stake and an encrypted board", async function () {
    const id = await start(alice, USDT(25));
    expect(id).to.eq(1n);
    expect(await balanceOf(alice)).to.eq(USDT(10_000 - 25));

    const g = await game.getGame(id);
    expect(g.status).to.eq(1); // Active
    expect(g.multiplierBps).to.eq(10_000n);
    expect(await fhevm.userDecryptEuint(FhevmType.euint64, g.stake, gameAddr, alice)).to.eq(USDT(25));

    const b = await board(id);
    for (const mask of b) {
      expect(mask).to.be.lessThan(32);
      expect(mask).to.not.eq(31); // always at least one safe tile
    }
    // The player has no ACL on the board: user decryption must fail.
    const handles = await game.boardHandles(id);
    await expect(fhevm.userDecryptEuint(FhevmType.euint8, handles[0], gameAddr, alice)).to.be.rejected;
  });

  it("caps the stake at maxStake", async function () {
    const id = await start(alice, USDT(5_000));
    const g = await game.getGame(id);
    expect(await fhevm.userDecryptEuint(FhevmType.euint64, g.stake, gameAddr, alice)).to.eq(MAX_STAKE);
    expect(await balanceOf(alice)).to.eq(USDT(10_000) - MAX_STAKE);
  });

  it("advances on a safe tile and grows the multiplier", async function () {
    const id = await start(alice, USDT(10));
    const b = await board(id);
    await stepAndResolve(alice, id, safeCol(b[0]));
    const g = await game.getGame(id);
    expect(g.row).to.eq(1);
    expect(g.pending).to.eq(false);
    expect(g.multiplierBps).to.eq(12_929n); // 0.97 / P(safe), the 3% edge taken on the first row
    expect(g.status).to.eq(1);
  });

  it("ends the game on a trap, then reveals and verifies the whole board", async function () {
    const { id, b } = await startWithTrapInRow(alice, 0);
    await expect(game.connect(alice).step(id, trapCol(b[0])!)).to.emit(game, "StepRequested");
    const { pendingTrap } = await game.getGame(id);
    const res = await fhevm.publicDecrypt([pendingTrap]);
    const before = await balanceOf(alice);
    await expect(game.resolveStep(id, res.abiEncodedClearValues, res.decryptionProof))
      .to.emit(game, "GameEnded")
      .withArgs(id, 2, 10_000n, ethers.ZeroHash);

    expect((await game.getGame(id)).status).to.eq(2); // Lost
    expect(await game.activeGame(alice.address)).to.eq(0n);
    expect(await balanceOf(alice)).to.eq(before); // stake stays with the house, nothing paid

    // Anyone can now public-decrypt the board and record it onchain.
    const handles = [...(await game.boardHandles(id))];
    const pub = await fhevm.publicDecrypt(handles);
    await expect(game.connect(bob).publishBoard(id, pub.abiEncodedClearValues, pub.decryptionProof)).to.emit(
      game,
      "BoardVerified",
    );
    expect((await game.revealedBoard(id)).map(Number)).to.deep.eq(b);
    await expect(game.publishBoard(id, pub.abiEncodedClearValues, pub.decryptionProof)).to.be.revertedWithCustomError(
      game,
      "AlreadyVerified",
    );
  });

  it("cashes out stake × multiplier as an encrypted transfer", async function () {
    const id = await start(alice, USDT(100));
    const b = await board(id);
    await stepAndResolve(alice, id, safeCol(b[0]));
    await stepAndResolve(alice, id, safeCol(b[1]));
    const mult = (await game.getGame(id)).multiplierBps;
    expect(mult).to.eq(await game.multiplierAfter(2));

    await expect(game.connect(alice).cashOut(id)).to.emit(game, "GameEnded");
    const expected = (USDT(100) * mult) / 10_000n;
    expect(await balanceOf(alice)).to.eq(USDT(10_000 - 100) + expected);

    const g = await game.getGame(id);
    expect(g.status).to.eq(3); // CashedOut
    expect(await fhevm.userDecryptEuint(FhevmType.euint64, g.payout, gameAddr, alice)).to.eq(expected);
    // Bob cannot read Alice's payout.
    await expect(fhevm.userDecryptEuint(FhevmType.euint64, g.payout, gameAddr, bob)).to.be.rejected;
  });

  it("pays out automatically after clearing all 9 rows", async function () {
    const id = await start(alice, USDT(10));
    const b = await board(id);
    for (let r = 0; r < 9; r++) await stepAndResolve(alice, id, safeCol(b[r]));
    const g = await game.getGame(id);
    expect(g.status).to.eq(4); // Won
    expect(g.multiplierBps).to.eq(await game.multiplierAfter(9));
    const expected = (USDT(10) * g.multiplierBps) / 10_000n;
    expect(await balanceOf(alice)).to.eq(USDT(10_000 - 10) + expected);
  });

  it("scout peek reveals one tile to the player only, once per game", async function () {
    const id = await start(alice, USDT(10));
    const b = await board(id);
    for (const col of [safeCol(b[0]), trapCol(b[0])].filter((c) => c !== undefined) as number[]) {
      const fresh =
        col === safeCol(b[0])
          ? id
          : await (async () => {
              await (await game.connect(alice).forfeit(id)).wait();
              return start(alice, USDT(10));
            })();
      const fb = await board(fresh);
      await (await game.connect(alice).peek(fresh, col)).wait();
      const { peekResult, peekCol } = await game.getGame(fresh);
      expect(peekCol).to.eq(col);
      expect(await fhevm.userDecryptEbool(peekResult, gameAddr, alice)).to.eq(Boolean(fb[0] & (1 << col)));
      await expect(fhevm.userDecryptEbool(peekResult, gameAddr, bob)).to.be.rejected;
      await expect(game.connect(alice).peek(fresh, 0)).to.be.revertedWithCustomError(game, "PeekAlreadyUsed");
    }
  });

  it("keeps the board secret from everyone while the game runs; a step reveals only its own bit", async function () {
    const id = await start(alice, USDT(10));
    const b = await board(id);
    const handles = [...(await game.boardHandles(id))];
    // Nobody holds an ACL grant on the board: not the player, not the house (contract owner).
    await expect(fhevm.userDecryptEuint(FhevmType.euint8, handles[0], gameAddr, alice)).to.be.rejected;
    await expect(fhevm.userDecryptEuint(FhevmType.euint8, handles[0], gameAddr, house)).to.be.rejected;
    // Nor is it publicly decryptable before the game ends.
    await expect(fhevm.publicDecrypt(handles)).to.be.rejected;

    // A step makes exactly one bit public; the rows themselves stay sealed.
    await stepAndResolve(alice, id, safeCol(b[0]));
    await expect(fhevm.publicDecrypt([handles[0]])).to.be.rejected;
    await expect(fhevm.publicDecrypt([handles[1]])).to.be.rejected;

    // Once the game is over, the whole board opens up for verification.
    await (await game.connect(alice).forfeit(id)).wait();
    const pub = await fhevm.publicDecrypt(handles);
    expect(handles.map((h) => Number(pub.clearValues[h as `0x${string}`]))).to.deep.eq(b);
  });

  it("uses the same multiplier table as the frontend (prototype/rules.js)", async function () {
    const table = [10000n, 12929n, 17233n, 22969n, 30615n, 60473n, 119452n, 235953n, 466077n, 920641n];
    for (let rows = 0; rows <= 9; rows++) expect(await game.multiplierAfter(rows)).to.eq(table[rows]);
  });

  it("prices every row at fair odds with one constant 3% edge, including a peeked row", async function () {
    // 1 / P(safe), rounded down. P(safe) = (1 - p) + p^5/5; with the peek, 1 - p^2 + 2p^5/5.
    const fair = (p: number) => 1 - p + p ** 5 / 5;
    const peeked = (p: number) => 1 - p * p + (2 * p ** 5) / 5;
    expect(await game.FAIR_EASY_BPS()).to.eq(BigInt(Math.floor(10_000 / fair(0.25))));
    expect(await game.FAIR_HARD_BPS()).to.eq(BigInt(Math.floor(10_000 / fair(0.5))));
    expect(await game.PEEK_EASY_BPS()).to.eq(BigInt(Math.floor(10_000 / peeked(0.25))));
    expect(await game.PEEK_HARD_BPS()).to.eq(BigInt(Math.floor(10_000 / peeked(0.5))));
    // Cashing out after k rows returns 97% of the stake on average, for every k (within rounding).
    let reach = 1;
    for (let k = 1; k <= 9; k++) {
      reach *= fair(k <= 4 ? 0.25 : 0.5);
      const rtp = (Number(await game.multiplierAfter(k)) / 10_000) * reach;
      expect(rtp).to.be.within(0.969, 0.97);
    }
  });

  it("a peek commits the player to that row and pays its (smaller) peek factor", async function () {
    const id = await start(alice, USDT(10));
    const b = await board(id);
    await stepAndResolve(alice, id, safeCol(b[0]));
    const before = (await game.getGame(id)).multiplierBps;
    await (await game.connect(alice).peek(id, safeCol(b[1]))).wait();
    expect((await game.getGame(id)).peekRow).to.eq(1);
    // "Peek, and cash out if it shows a trap" would be a free option, so cashing out waits for the step.
    await expect(game.connect(alice).cashOut(id)).to.be.revertedWithCustomError(game, "PeekCommitted");
    await stepAndResolve(alice, id, safeCol(b[1]));
    const after = (await game.getGame(id)).multiplierBps;
    expect(after).to.eq(await game.nextMultiplier(before, 1, true));
    expect(after).to.eq((before * (await game.PEEK_EASY_BPS())) / 10_000n);
    await expect(game.connect(alice).cashOut(id)).to.emit(game, "GameEnded");
  });

  it("rolls boards with the advertised odds: 25% traps on rows 1-4, 50% after, never a full row", async function () {
    let easyTraps = 0,
      hardTraps = 0;
    const games = 12;
    for (let i = 0; i < games; i++) {
      const id = await start(alice, USDT(1));
      const b = await board(id);
      b.forEach((mask, r) => {
        expect(mask).to.be.within(0, 30);
        const traps = [0, 1, 2, 3, 4].filter((c) => mask & (1 << c)).length;
        if (r < 4) easyTraps += traps;
        else hardTraps += traps;
      });
      await (await game.connect(alice).forfeit(id)).wait();
    }
    const easyRate = easyTraps / (games * 4 * 5);
    const hardRate = hardTraps / (games * 5 * 5);
    expect(easyRate).to.be.within(0.12, 0.38); // p = 0.25, 240 tiles
    expect(hardRate).to.be.within(0.37, 0.63); // p ≈ 0.49, 300 tiles
    expect(easyRate).to.be.lessThan(hardRate);
  });

  it("rejects invalid sequences and replayed proofs", async function () {
    await expect(game.connect(alice).step(1, 0)).to.be.revertedWithCustomError(game, "NoActiveGame");
    const id = await start(alice, USDT(10));
    const b = await board(id);
    await expect(start(alice, USDT(10))).to.be.revertedWithCustomError(game, "GameInProgress");
    await expect(game.connect(alice).cashOut(id)).to.be.revertedWithCustomError(game, "NothingToCashOut");
    await expect(game.connect(alice).step(id, 5)).to.be.revertedWithCustomError(game, "BadColumn");
    await expect(game.publishBoard(id, "0x", "0x")).to.be.revertedWithCustomError(game, "GameNotOver");

    const first = await stepAndResolve(alice, id, safeCol(b[0]));
    // Resolving again without a pending step fails.
    await expect(
      game.resolveStep(id, first.abiEncodedClearValues, first.decryptionProof),
    ).to.be.revertedWithCustomError(game, "NoPendingStep");

    await (await game.connect(alice).step(id, safeCol(b[1]))).wait();
    await expect(game.connect(alice).step(id, 0)).to.be.revertedWithCustomError(game, "StepPending");
    await expect(game.connect(alice).cashOut(id)).to.be.revertedWithCustomError(game, "StepPending");
    await expect(game.connect(alice).peek(id, 0)).to.be.revertedWithCustomError(game, "StepPending");
    // An old proof (for row 0's handle) cannot resolve the new pending step.
    await expect(game.resolveStep(id, first.abiEncodedClearValues, first.decryptionProof)).to.be.reverted;
    // Nor can a forged cleartext with the right handle's proof.
    const { pendingTrap } = await game.getGame(id);
    const real = await fhevm.publicDecrypt([pendingTrap]);
    const forged = ethers.AbiCoder.defaultAbiCoder().encode(["bool"], [true]);
    await expect(game.resolveStep(id, forged, real.decryptionProof)).to.be.reverted;
    await (await game.resolveStep(id, real.abiEncodedClearValues, real.decryptionProof)).wait();
    expect((await game.getGame(id)).row).to.eq(2);
  });

  it("lets a session key play the whole round for the player with one wallet confirmation", async function () {
    const gas = ethers.parseEther("0.01");
    const carolBefore = await ethers.provider.getBalance(carol.address);
    const id = await start(alice, USDT(100), carol.address, gas);
    expect(await ethers.provider.getBalance(carol.address)).to.eq(carolBefore + gas); // gas money forwarded
    expect(await ethers.provider.getBalance(gameAddr)).to.eq(0n);
    const g0 = await game.getGame(id);
    expect(g0.session).to.eq(carol.address);
    // The session key can check the stake landed (an ERC-7984 transfer moves 0 on insufficient balance).
    expect(await fhevm.userDecryptEuint(FhevmType.euint64, g0.stake, gameAddr, carol)).to.eq(USDT(100));

    const b = await board(id);
    await stepAndResolve(carol, id, safeCol(b[0]));
    // Scout peek through the session key: readable by the session key and the player, nobody else.
    await (await game.connect(carol).peek(id, 0)).wait();
    const { peekResult } = await game.getGame(id);
    expect(await fhevm.userDecryptEbool(peekResult, gameAddr, carol)).to.eq(Boolean(b[1] & 1));
    expect(await fhevm.userDecryptEbool(peekResult, gameAddr, alice)).to.eq(Boolean(b[1] & 1));
    await expect(fhevm.userDecryptEbool(peekResult, gameAddr, bob)).to.be.rejected;
    await stepAndResolve(carol, id, safeCol(b[1])); // a peek commits the player to stepping on that row

    await (await game.connect(carol).cashOut(id)).wait();
    const g = await game.getGame(id);
    const expected = (USDT(100) * g.multiplierBps) / 10_000n;
    expect(await balanceOf(alice)).to.eq(USDT(10_000 - 100) + expected); // paid to the player
    expect(await cusdt.confidentialBalanceOf(carol.address)).to.eq(ethers.ZeroHash); // never to the session key
    expect(await fhevm.userDecryptEuint(FhevmType.euint64, g.payout, gameAddr, carol)).to.eq(expected);
  });

  it("rejects callers that are neither the player nor their session key", async function () {
    const id = await start(alice, USDT(10), carol.address);
    await expect(game.connect(bob).step(id, 0)).to.be.revertedWithCustomError(game, "NotYourGame");
    await expect(game.connect(bob).peek(id, 0)).to.be.revertedWithCustomError(game, "NotYourGame");
    await expect(game.connect(bob).forfeit(id)).to.be.revertedWithCustomError(game, "NotYourGame");
    await expect(game.connect(bob).cashOut(id)).to.be.revertedWithCustomError(game, "NotYourGame");
    // Carol is only Alice's session key: she cannot touch Bob's game.
    const bobGame = await start(bob, USDT(10));
    await expect(game.connect(carol).step(bobGame, 0)).to.be.revertedWithCustomError(game, "NotYourGame");
    // The player keeps full control alongside the session key.
    await (await game.connect(alice).forfeit(id)).wait();
    expect((await game.getGame(id)).status).to.eq(2);
    await expect(game.connect(carol).step(id, 0)).to.be.revertedWithCustomError(game, "NoActiveGame");
  });

  it("refunds gas money to the player when no session key is named", async function () {
    const enc = await fhevm.createEncryptedInput(gameAddr, alice.address).add64(USDT(10)).encrypt();
    const value = ethers.parseEther("0.5");
    const before = await ethers.provider.getBalance(alice.address);
    const rc = await (
      await game.connect(alice).startGame(enc.handles[0], enc.inputProof, ethers.ZeroAddress, { value })
    ).wait();
    const fee = rc!.gasUsed * rc!.gasPrice;
    expect(await ethers.provider.getBalance(alice.address)).to.eq(before - fee);
    expect(await ethers.provider.getBalance(gameAddr)).to.eq(0n);
  });

  it("faucet mints and wraps 100 cUSDT in one transaction", async function () {
    const faucet: Faucet = await (await ethers.getContractFactory("Faucet")).deploy(await usdt.getAddress(), tokenAddr);
    const before = await balanceOf(bob);
    await (await faucet.connect(bob).drip()).wait();
    expect(await balanceOf(bob)).to.eq(before + USDT(100));
  });

  it("lets the owner withdraw bankroll and nobody else", async function () {
    const enc = await fhevm.createEncryptedInput(gameAddr, house.address).add64(USDT(500)).encrypt();
    await (await game.connect(house).withdraw(enc.handles[0], enc.inputProof)).wait();
    expect(await balanceOf(house)).to.eq(USDT(500));
    const enc2 = await fhevm.createEncryptedInput(gameAddr, alice.address).add64(USDT(1)).encrypt();
    await expect(game.connect(alice).withdraw(enc2.handles[0], enc2.inputProof)).to.be.revertedWithCustomError(
      game,
      "OwnableUnauthorizedAccount",
    );
  });

  it("lets only the owner change the stake cap, and new rounds honour it", async function () {
    await expect(game.connect(alice).setMaxStake(USDT(5))).to.be.revertedWithCustomError(
      game,
      "OwnableUnauthorizedAccount",
    );
    await (await game.connect(house).setMaxStake(USDT(5))).wait();
    expect(await game.maxStake()).to.eq(USDT(5));
    const id = await start(alice, USDT(50));
    const g = await game.getGame(id);
    expect(await fhevm.userDecryptEuint(FhevmType.euint64, g.stake, gameAddr, alice)).to.eq(USDT(5));
  });

  it("reverts misuse with explicit errors", async function () {
    const id = await start(alice, USDT(10));
    const b = await board(id);
    await expect(game.connect(alice).peek(id, 5)).to.be.revertedWithCustomError(game, "BadColumn");
    await expect(game.publishBoard(id, "0x", "0x")).to.be.revertedWithCustomError(game, "GameNotOver");
    await expect(game.publishBoard(999, "0x", "0x")).to.be.revertedWithCustomError(game, "GameNotOver");
    await stepAndResolve(alice, id, safeCol(b[0]));
    await (await game.connect(alice).cashOut(id)).wait();
    await expect(game.resolveStep(id, "0x", "0x")).to.be.revertedWithCustomError(game, "NoActiveGame");
    // Gas money forwarded to a session that refuses ETH reverts the whole start, so no stake is taken.
    const enc = await fhevm.createEncryptedInput(gameAddr, bob.address).add64(USDT(1)).encrypt();
    await expect(
      game.connect(bob).startGame(enc.handles[0], enc.inputProof, await usdt.getAddress(), { value: 1n }),
    ).to.be.revertedWithCustomError(game, "GasForwardFailed");
    expect(await game.activeGame(bob.address)).to.eq(0n);
  });
});
