import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { FhevmType } from "@fhevm/hardhat-plugin";
import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import { MockConfidentialUSDT, MockUSDT, OneWrongStepDetective } from "../types";

const USDT = (n: number) => BigInt(Math.round(n * 1e6));
const MAX_STAKE = USDT(1000);
// Calibrated so a player who follows the clues still faces a 3 % edge (see docs/plans/detective.md).
const EASY_FACTOR = 11_222n;
const HARD_FACTOR = 15_353n;

// Columns a clue covers when standing on column c (c-1..c+1, clipped). prototype/rules.js asserts the same table.
const WINDOWS = [0b00011, 0b00111, 0b01110, 0b11100, 0b11000];
const popcount = (x: number) => [0, 1, 2, 3, 4].filter((c) => x & (1 << c)).length;
const expectedHint = (mask: number, col: number) => popcount(mask & WINDOWS[col]);

describe("OneWrongStepDetective", function () {
  let house: HardhatEthersSigner, alice: HardhatEthersSigner, bob: HardhatEthersSigner, carol: HardhatEthersSigner;
  let usdt: MockUSDT, cusdt: MockConfidentialUSDT, game: OneWrongStepDetective;
  let gameAddr: string, tokenAddr: string;

  before(async function () {
    [house, alice, bob, carol] = await ethers.getSigners(); // carol plays the role of a session key
  });

  beforeEach(async function () {
    if (!fhevm.isMock) this.skip();
    usdt = await (await ethers.getContractFactory("MockUSDT")).deploy();
    cusdt = await (await ethers.getContractFactory("MockConfidentialUSDT")).deploy(await usdt.getAddress());
    tokenAddr = await cusdt.getAddress();
    game = await (
      await ethers.getContractFactory("OneWrongStepDetective")
    ).deploy(tokenAddr, MAX_STAKE, EASY_FACTOR, HARD_FACTOR);
    gameAddr = await game.getAddress();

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

  async function start(who: HardhatEthersSigner, stake: bigint, session = ethers.ZeroAddress) {
    const enc = await fhevm.createEncryptedInput(gameAddr, who.address).add64(stake).encrypt();
    await (await game.connect(who).startGame(enc.handles[0], enc.inputProof, session)).wait();
    return game.activeGame(who.address);
  }

  /** Test oracle: read the encrypted board through the mock debugger (impossible on a real network). */
  async function board(gameId: bigint) {
    const out: number[] = [];
    for (const h of await game.boardHandles(gameId)) {
      out.push(Number(await fhevm.debugger.decryptEuint(FhevmType.euint8, h)));
    }
    return out;
  }
  const safeCols = (mask: number) => [0, 1, 2, 3, 4].filter((c) => !(mask & (1 << c)));

  /** The player's current clue, privately decrypted (as `who`, the player or their session key). */
  async function hint(gameId: bigint, who: HardhatEthersSigner) {
    const g = await game.getGame(gameId);
    const value = await fhevm.userDecryptEuint(FhevmType.euint8, g.hint, gameAddr, who);
    return { row: Number(g.hintRow), col: Number(g.hintCol), value: Number(value), handle: g.hint };
  }

  async function stepAndResolve(who: HardhatEthersSigner, gameId: bigint, col: number) {
    await (await game.connect(who).step(gameId, col)).wait();
    const { pendingTrap } = await game.getGame(gameId);
    const res = await fhevm.publicDecrypt([pendingTrap]);
    // Anyone can relay the result: bob does it, the clue still goes to the player only.
    return (await game.connect(bob).resolveStep(gameId, res.abiEncodedClearValues, res.decryptionProof)).wait();
  }

  // ---------------------------------------------------------------- tests
  it("exposes the clue windows and the Detective multiplier table (same as prototype/rules.js)", async function () {
    for (let c = 0; c < 5; c++) expect(await game.hintWindow(c)).to.eq(WINDOWS[c]);
    await expect(game.hintWindow(5)).to.be.revertedWithCustomError(game, "BadColumn");
    expect(await game.easyFactorBps()).to.eq(EASY_FACTOR);
    expect(await game.hardFactorBps()).to.eq(HARD_FACTOR);
    const table = [10000n, 11222n, 12593n, 14131n, 15857n, 24345n, 37376n, 57383n, 88100n, 135259n];
    for (let rows = 0; rows <= 9; rows++) expect(await game.multiplierAfter(rows)).to.eq(table[rows]);
  });

  it("rejects multiplier factors that would pay below 1x or overflow the payout", async function () {
    const f = await ethers.getContractFactory("OneWrongStepDetective");
    for (const [easy, hard] of [
      [10_000n, HARD_FACTOR],
      [EASY_FACTOR, 9_000n],
      [20_001n, HARD_FACTOR],
      [EASY_FACTOR, 30_000n],
    ]) {
      await expect(f.deploy(tokenAddr, MAX_STAKE, easy, hard)).to.be.revertedWithCustomError(game, "BadFactor");
    }
  });

  it("gives an opening clue about row 1 around the middle tile, readable by the player", async function () {
    const id = await start(alice, USDT(10));
    const b = await board(id);
    const h = await hint(id, alice);
    expect(h.row).to.eq(0);
    expect(h.col).to.eq(2);
    expect(h.value).to.eq(expectedHint(b[0], 2));
  });

  it("after every safe step, the clue counts the traps next to the hero in the next row, through a full win", async function () {
    const id = await start(alice, USDT(10));
    const b = await board(id);
    const clues: number[] = [(await hint(id, alice)).value];
    for (let r = 0; r < 9; r++) {
      // Walk a zig-zag of safe tiles so clues are checked at many columns, edges included when possible.
      const safe = safeCols(b[r]);
      const col = safe[r % safe.length];
      const rc = await stepAndResolve(alice, id, col);
      const events = rc!.logs.map((l) => game.interface.parseLog(l)).filter((e) => e?.name === "HintReady");
      if (r === 8) {
        expect(events).to.have.length(0); // no clue after the last row: the round is won
        break;
      }
      expect(events).to.have.length(1);
      const h = await hint(id, alice);
      expect([h.row, h.col]).to.deep.eq([r + 1, col]);
      expect(events[0]!.args.hintHandle).to.eq(h.handle);
      expect(h.value).to.eq(expectedHint(b[r + 1], col), `row ${r + 2} around column ${col + 1}`);
      clues.push(h.value);
    }
    const g = await game.getGame(id);
    expect(g.status).to.eq(4); // Won
    expect(g.multiplierBps).to.eq(135_259n);
    const expected = (USDT(10) * 135_259n) / 10_000n;
    expect(await balanceOf(alice)).to.eq(USDT(10_000 - 10) + expected);
    expect(clues).to.have.length(9);
  });

  it("clips the clue window at both edge columns", async function () {
    // Re-roll until row 1 has a safe tile at an edge, then check the clue there covers only two tiles.
    for (const edge of [0, 4]) {
      let checked = false;
      for (let i = 0; i < 20 && !checked; i++) {
        const id = await start(alice, USDT(1));
        const b = await board(id);
        if (b[0] & (1 << edge)) {
          await (await game.connect(alice).forfeit(id)).wait();
          continue;
        }
        await stepAndResolve(alice, id, edge);
        const h = await hint(id, alice);
        expect([h.row, h.col]).to.deep.eq([1, edge]);
        expect(h.value).to.eq(expectedHint(b[1], edge));
        expect(h.value).to.be.at.most(2);
        await (await game.connect(alice).forfeit(id)).wait();
        checked = true;
      }
      expect(checked, `no board with a safe edge tile ${edge}`).to.eq(true);
    }
  });

  it("keeps every clue private to the player and their session key, even after the round", async function () {
    const id = await start(alice, USDT(10), carol.address);
    const b = await board(id);
    const opening = await hint(id, alice);
    expect((await hint(id, carol)).value).to.eq(opening.value); // the session key may read it too
    // Not another player, not the house (contract owner), and never public.
    await expect(fhevm.userDecryptEuint(FhevmType.euint8, opening.handle, gameAddr, bob)).to.be.rejected;
    await expect(fhevm.userDecryptEuint(FhevmType.euint8, opening.handle, gameAddr, house)).to.be.rejected;
    await expect(fhevm.publicDecrypt([opening.handle])).to.be.rejected;

    // Bob relays the step result, yet the new clue is granted to Alice and Carol only.
    const col = safeCols(b[0])[0];
    await stepAndResolve(carol, id, col);
    const next = await hint(id, carol);
    expect(next.value).to.eq(expectedHint(b[1], col));
    expect((await hint(id, alice)).value).to.eq(next.value);
    await expect(fhevm.userDecryptEuint(FhevmType.euint8, next.handle, gameAddr, bob)).to.be.rejected;

    // The board turns public when the game ends; the clue handles themselves never do.
    await (await game.connect(carol).cashOut(id)).wait();
    await expect(fhevm.publicDecrypt([opening.handle])).to.be.rejected;
    await expect(fhevm.publicDecrypt([next.handle])).to.be.rejected;
  });

  it("gives no clue after a trap, and the published board reproduces every clue the player got", async function () {
    let done = false;
    for (let i = 0; i < 20 && !done; i++) {
      const id = await start(alice, USDT(10));
      const b = await board(id);
      // Need a safe tile on row 1 and a trap on row 2 to play: safe step, then hit the trap.
      const trapCol = [0, 1, 2, 3, 4].find((c) => b[1] & (1 << c));
      if (trapCol === undefined) {
        await (await game.connect(alice).forfeit(id)).wait();
        continue;
      }
      await stepAndResolve(alice, id, safeCols(b[0])[0]);
      const rc = await stepAndResolve(alice, id, trapCol);
      const names = rc!.logs.map((l) => game.interface.parseLog(l)?.name);
      expect(names).to.include("GameEnded");
      expect(names).to.not.include("HintReady");
      expect((await game.getGame(id)).status).to.eq(2); // Lost

      // Post-game audit: publish the KMS-decrypted board, then recompute each clue from it.
      const handles = [...(await game.boardHandles(id))];
      const pub = await fhevm.publicDecrypt(handles);
      await expect(game.connect(bob).publishBoard(id, pub.abiEncodedClearValues, pub.decryptionProof)).to.emit(
        game,
        "BoardVerified",
      );
      const revealed = (await game.revealedBoard(id)).map(Number);
      expect(revealed).to.deep.eq(b);
      const clues = await game.queryFilter(game.filters.HintReady(id));
      expect(clues).to.have.length(2); // opening clue + the one after the safe step
      for (const e of clues) {
        const value = await fhevm.userDecryptEuint(FhevmType.euint8, e.args.hintHandle, gameAddr, alice);
        expect(Number(value)).to.eq(expectedHint(revealed[Number(e.args.row)], Number(e.args.col)));
      }
      done = true;
    }
    expect(done, "no board with a trap on row 2").to.eq(true);
  });

  it("keeps Classic's rules: auth, peek once, cash out, replay protection", async function () {
    const id = await start(alice, USDT(100), carol.address);
    const b = await board(id);
    await expect(game.connect(bob).step(id, 0)).to.be.revertedWithCustomError(game, "NotYourGame");
    await expect(game.connect(alice).cashOut(id)).to.be.revertedWithCustomError(game, "NothingToCashOut");
    await expect(game.connect(alice).step(id, 5)).to.be.revertedWithCustomError(game, "BadColumn");

    await (await game.connect(carol).peek(id, 1)).wait();
    const { peekResult } = await game.getGame(id);
    expect(await fhevm.userDecryptEbool(peekResult, gameAddr, alice)).to.eq(Boolean(b[0] & 2));
    await expect(fhevm.userDecryptEbool(peekResult, gameAddr, bob)).to.be.rejected;
    await expect(game.connect(alice).peek(id, 0)).to.be.revertedWithCustomError(game, "PeekAlreadyUsed");

    await (await game.connect(carol).step(id, safeCols(b[0])[0])).wait();
    await expect(game.connect(carol).step(id, 0)).to.be.revertedWithCustomError(game, "StepPending");
    const { pendingTrap } = await game.getGame(id);
    const res = await fhevm.publicDecrypt([pendingTrap]);
    await (await game.resolveStep(id, res.abiEncodedClearValues, res.decryptionProof)).wait();
    await expect(game.resolveStep(id, res.abiEncodedClearValues, res.decryptionProof)).to.be.revertedWithCustomError(
      game,
      "NoPendingStep",
    );

    await (await game.connect(carol).cashOut(id)).wait();
    const g = await game.getGame(id);
    expect(g.status).to.eq(3); // CashedOut
    const expected = (USDT(100) * EASY_FACTOR) / 10_000n;
    expect(await balanceOf(alice)).to.eq(USDT(10_000 - 100) + expected);
    expect(await fhevm.userDecryptEuint(FhevmType.euint64, g.payout, gameAddr, carol)).to.eq(expected);
  });
});
