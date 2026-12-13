import { FhevmType } from "@fhevm/hardhat-plugin";
import { task } from "hardhat/config";

// End-to-end round against the deployed game through Zama's real relayer + KMS:
//   npx hardhat --network sepolia ows:smoke [--stake 1] [--detective]
// --detective plays OneWrongStepDetective and also decrypts the private clues, then checks them against the board.
task(
  "ows:smoke",
  "Play one real round with a session key: one player tx, then step → resolve → peek → cash out → verify board",
)
  .addOptionalParam("stake", "stake in cUSDT", "1")
  .addFlag("detective", "play Detective mode (private FHE clues)")
  .setAction(async ({ stake, detective }, hre) => {
    const { ethers, deployments, fhevm } = hre;
    await fhevm.initializeCLIApi();
    const [me] = await ethers.getSigners();
    const name = detective ? "OneWrongStepDetective" : "OneWrongStep";
    const d = await deployments.get(name);
    // Both contracts share every function used here; Detective adds the clue fields to getGame.
    const game = await ethers.getContractAt("OneWrongStepDetective", d.address);
    const tokenAddr = await game.token();
    const token = new ethers.Contract(
      tokenAddr,
      [
        "function underlying() view returns (address)",
        "function wrap(address,uint256) returns (bytes32)",
        "function setOperator(address,uint48)",
        "function isOperator(address,address) view returns (bool)",
        "function confidentialBalanceOf(address) view returns (bytes32)",
      ],
      me,
    );
    const amount = ethers.parseUnits(stake, 6);
    const log = (...a: unknown[]) => console.log("•", ...a);

    // 1. Test cUSDT for the player: one faucet transaction (mint mock USDT + wrap).
    const faucet = await ethers.getContractAt("Faucet", (await deployments.get("Faucet")).address);
    await (await faucet.drip()).wait();
    const balance = async () =>
      fhevm.userDecryptEuint(FhevmType.euint64, await token.confidentialBalanceOf(me.address), tokenAddr, me);
    log("cUSDT balance", ethers.formatUnits(await balance(), 6));
    if (!(await token.isOperator(me.address, d.address))) {
      await (await token.setOperator(d.address, Math.floor(Date.now() / 1000) + 365 * 86400)).wait();
    }

    // 2. The player's only game transaction: encrypted stake + a session key + its gas money.
    const left = await game.activeGame(me.address);
    if (left !== 0n) await (await game.forfeit(left)).wait();
    const session = ethers.Wallet.createRandom().connect(ethers.provider);
    const gas = ethers.parseEther("0.004");
    const enc = await fhevm.createEncryptedInput(d.address, me.address).add64(amount).encrypt();
    await (await game.startGame(enc.handles[0], enc.inputProof, session.address, { value: gas })).wait();
    const id = await game.activeGame(me.address);
    log(
      "game",
      id.toString(),
      "started; stake hidden onchain; session key",
      session.address,
      "funded",
      ethers.formatEther(await ethers.provider.getBalance(session.address)),
      "ETH",
    );
    const asSession = game.connect(session);
    const clues: { row: number; col: number; n: number }[] = [];
    const readClue = async () => {
      const g = await game.getGame(id);
      const n = Number(await fhevm.userDecryptEuint(FhevmType.euint8, g.hint, d.address, session));
      clues.push({ row: Number(g.hintRow), col: Number(g.hintCol), n });
      log(`private clue: ${n} trap(s) in row ${Number(g.hintRow) + 1} around tile ${Number(g.hintCol) + 1}`);
    };
    if (detective) await readClue();
    const staked = await fhevm.userDecryptEuint(FhevmType.euint64, (await game.getGame(id)).stake, d.address, session);
    log("session key sees stake", ethers.formatUnits(staked, 6));

    // 3. Everything below is signed by the session key: scout peek, step on tile 2, relay the KMS result.
    await (await asSession.peek(id, 2)).wait();
    const peeked = await fhevm.userDecryptEbool((await game.getGame(id)).peekResult, d.address, session);
    log("scout peek on tile 2:", peeked ? "TRAP" : "SAFE");
    await (await asSession.step(id, 2)).wait();
    const { pendingTrap } = await game.getGame(id);
    const res = await fhevm.publicDecrypt([pendingTrap]);
    await (await asSession.resolveStep(id, res.abiEncodedClearValues, res.decryptionProof)).wait();
    const g = await game.getGame(id);
    log("step result:", g.status === 1n ? "SAFE" : "TRAP", "multiplier", Number(g.multiplierBps) / 1e4);
    if (detective && g.status === 1n) await readClue();

    // 4. Cash out if still alive (paid to the player, decryptable by the session key).
    if (g.status === 1n) {
      await (await asSession.cashOut(id)).wait();
      const payout = await fhevm.userDecryptEuint(
        FhevmType.euint64,
        (await game.getGame(id)).payout,
        d.address,
        session,
      );
      log("cashed out", ethers.formatUnits(payout, 6), "cUSDT");
    }
    log("cUSDT balance", ethers.formatUnits(await balance(), 6));

    // 5. Fairness: decrypt the whole board publicly and record it onchain.
    const handles = [...(await game.boardHandles(id))];
    const pub = await fhevm.publicDecrypt(handles);
    await (await asSession.publishBoard(id, pub.abiEncodedClearValues, pub.decryptionProof)).wait();
    log("session key gas left", ethers.formatEther(await ethers.provider.getBalance(session.address)), "ETH");
    const board = (await game.revealedBoard(id)).map(Number);
    log("verified board (bit = trap):");
    board.forEach((m, r) =>
      console.log(`   row ${r + 1}: ${[0, 1, 2, 3, 4].map((c) => ((m >> c) & 1 ? "X" : ".")).join(" ")}`),
    );
    for (const c of clues) {
      const win = Number(await game.hintWindow(c.col));
      const truth = [0, 1, 2, 3, 4].filter((k) => board[c.row] & win & (1 << k)).length;
      log(`${truth === c.n ? "✓" : "✗"} clue for row ${c.row + 1} matches the published board (${truth})`);
      if (truth !== c.n) process.exitCode = 1;
    }
  });

// Independent fairness audit of any finished round, read-only (no transaction, no wallet prompt):
//   npx hardhat --network sepolia ows:verify --game 12 [--detective]
// 1. The 9 encrypted row handles emitted in GameStarted (before the first step) are the ones the game used.
// 2. Zama's KMS publicly decrypts those rows (possible only once the round is over).
// 3. Every StepResolved result onchain matches the decrypted board, and so does BoardVerified if recorded.
task("ows:verify", "Audit a finished round: decrypt its committed board and check every step result against it")
  .addOptionalParam("game", "game id (default: the latest game)")
  .addFlag("detective", "audit a Detective-mode round")
  .setAction(async ({ game: gameArg, detective }, hre) => {
    const { ethers, deployments, fhevm } = hre;
    await fhevm.initializeCLIApi();
    const d = await deployments.get(detective ? "OneWrongStepDetective" : "OneWrongStep");
    // Same events in both; getGame's struct differs, so decode with the matching ABI.
    const game = await ethers.getContractAt(
      (detective ? "OneWrongStepDetective" : "OneWrongStep") as "OneWrongStep",
      d.address,
    );
    const id = gameArg ? BigInt(gameArg) : await game.gameCount();
    const STATUS = ["None", "Active", "Lost", "CashedOut", "Won"];
    const g = await game.getGame(id);
    const status = STATUS[Number(g.status)];
    console.log(`Game ${id} · player ${g.player} · ${status} · multiplier ${Number(g.multiplierBps) / 1e4}x`);
    if (status === "None" || status === "Active") throw new Error("The board stays encrypted until the round is over.");

    const fromBlock = d.receipt?.blockNumber ?? 0;
    const [started] = await game.queryFilter(game.filters.GameStarted(id), fromBlock);
    if (!started) throw new Error("GameStarted event not found");
    const handles = [...(await game.boardHandles(id))];
    const committed = started.args.board.every((h: string, r: number) => h === handles[r]);
    console.log(`${committed ? "✓" : "✗"} board committed in block ${started.blockNumber}, before the first step`);

    const pub = await fhevm.publicDecrypt(handles);
    const masks = handles.map((h) => Number(pub.clearValues[h as `0x${string}`]));
    const steps = await game.queryFilter(game.filters.StepResolved(id), fromBlock);
    let consistent = committed;
    const picked = new Map<number, number>();
    for (const e of steps) {
      const row = Number(e.args.row);
      const col = Number(e.args.col);
      const trap = Boolean((masks[row] >> col) & 1);
      const ok = trap === e.args.trap;
      consistent &&= ok;
      picked.set(row, col);
      console.log(`${ok ? "✓" : "✗"} row ${row + 1}, tile ${col + 1}: ${e.args.trap ? "TRAP" : "safe"} onchain`);
    }
    if (g.boardVerified) {
      const recorded = (await game.revealedBoard(id)).map(Number);
      const same = recorded.every((m: number, r: number) => m === masks[r]);
      consistent &&= same;
      console.log(`${same ? "✓" : "✗"} BoardVerified record matches the KMS decryption`);
    }
    console.log("Board (X = trap, o = your safe step, ! = the trap you hit):");
    masks.forEach((m, r) => {
      const row = [0, 1, 2, 3, 4].map((c) => {
        const trap = (m >> c) & 1;
        if (picked.get(r) === c) return trap ? "!" : "o";
        return trap ? "X" : ".";
      });
      console.log(`   row ${r + 1}: ${row.join(" ")}`);
    });
    console.log(consistent ? "FAIR: every result matches the board fixed at the start." : "MISMATCH: see ✗ above.");
    if (!consistent) process.exitCode = 1;
  });
