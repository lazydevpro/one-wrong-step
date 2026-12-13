// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title One Wrong Step — a confidential trap-bridge game on Zama FHEVM
/// @notice Cross a 9×5 bridge one row at a time. The trap layout is generated and stored encrypted
/// (FHE.randEuint8), so nobody — not the player, not the house — can read it while the game runs.
/// Each step reveals only one bit (trap / safe) through a KMS-signed public decryption. After the
/// game, the whole board becomes publicly decryptable so anyone can verify it was fixed up front.
/// Stakes and payouts are confidential ERC-7984 (cUSDT) amounts.
/// One wallet prompt per game: startGame names a session key (a burner kept in the player's browser) and can
/// fund its gas. That key may then step, peek, cash out or forfeit for this game only; payouts still go to the
/// player.
contract OneWrongStep is ZamaEthereumConfig, Ownable {
    uint8 public constant ROWS = 9;
    uint8 public constant COLS = 5;
    uint8 public constant EASY_ROWS = 4; // rows [0, 4) have 25% traps per tile, the rest 50%
    uint64 public constant BPS = 10_000;
    // Payouts are fair odds minus a constant 3% house edge, taken once: after k safe rows the multiplier is
    // 0.97 / P(reaching row k), so every strategy (any cash-out row, any tiles, with or without the peek)
    // returns 97% on average. Each factor is 1 / P(safe) for that row, rounded down:
    //   P(safe) = (1 - p) + p^5 / 5   (p = per-tile trap odds; an all-trap row gets one tile cleared)
    //   with the peek (peek a tile, step there if safe, else on another): 1 - p^2 + 2 p^5 / 5
    uint64 public constant EDGE_BPS = 300; // 3%, applied once (on the first row)
    uint64 public constant FAIR_EASY_BPS = 13_329; // 1 / 0.7501953125 (rows 1-4)
    uint64 public constant FAIR_HARD_BPS = 19_753; // 1 / 0.50625 (rows 5-9)
    uint64 public constant PEEK_EASY_BPS = 10_662; // 1 / 0.937890625, a row played with the scout peek
    uint64 public constant PEEK_HARD_BPS = 13_114; // 1 / 0.7625

    enum Status {
        None,
        Active,
        Lost,
        CashedOut,
        Won
    }

    struct Game {
        address player;
        address session; // optional key allowed to play this game for the player (never receives funds)
        Status status;
        uint8 row; // rows cleared so far (the next step is on this row)
        uint8 pendingCol; // column of the step awaiting decryption
        bool pending; // a step is waiting for resolveStep
        bool peekUsed;
        bool boardVerified;
        uint64 multiplierBps; // public payout multiplier, 10_000 = 1.00x
        euint64 stake; // encrypted stake actually transferred in
        euint64 payout; // encrypted payout (set on cash out / win)
        ebool pendingTrap; // encrypted result of the pending step
        ebool peekResult; // encrypted result of the scout peek (player-only)
        uint8 peekCol;
        uint8 peekRow; // the row the peek was used on: that row pays the peek factor and must be stepped
        euint8[ROWS] board; // encrypted 5-bit trap masks, bit c set = tile c is a trap
        uint8[ROWS] revealedBoard; // filled by publishBoard after the game
    }

    IERC7984 public immutable token;
    uint64 public maxStake;
    uint256 public gameCount;
    mapping(uint256 gameId => Game) private _games;
    mapping(address player => uint256 gameId) public activeGame;

    event GameStarted(uint256 indexed gameId, address indexed player, address session, bytes32[9] board);
    event StepRequested(uint256 indexed gameId, uint8 row, uint8 col, bytes32 trapHandle);
    event StepResolved(uint256 indexed gameId, uint8 row, uint8 col, bool trap, uint64 multiplierBps);
    event Peeked(uint256 indexed gameId, uint8 row, uint8 col, bytes32 resultHandle);
    event GameEnded(uint256 indexed gameId, Status status, uint64 multiplierBps, bytes32 payoutHandle);
    event BoardVerified(uint256 indexed gameId, uint8[9] board);

    error GameInProgress(uint256 gameId);
    error NoActiveGame();
    error StepPending();
    error NoPendingStep();
    error BadColumn();
    error NothingToCashOut();
    error PeekAlreadyUsed();
    error PeekCommitted();
    error GameNotOver();
    error AlreadyVerified();
    error NotYourGame();
    error GasForwardFailed();

    constructor(IERC7984 token_, uint64 maxStake_) Ownable(msg.sender) {
        token = token_;
        maxStake = maxStake_;
    }

    // ------------------------------------------------------------------ player actions

    /// @notice Start a game with an encrypted stake. The caller must first call
    /// `token.setOperator(address(this), until)` so the game can pull the stake.
    /// @param session Key allowed to play this game for the caller (address(0) for none). Any ETH sent is
    /// forwarded to it as gas money, so the whole round needs a single wallet confirmation.
    function startGame(
        externalEuint64 encryptedStake,
        bytes calldata inputProof,
        address session
    ) external payable returns (uint256 gameId) {
        uint256 current = activeGame[msg.sender];
        if (current != 0) revert GameInProgress(current);

        // Cap the stake so stake × multiplier always fits in uint64, then pull it in.
        euint64 amount = FHE.min(FHE.fromExternal(encryptedStake, inputProof), maxStake);
        FHE.allowTransient(amount, address(token));
        euint64 stake = token.confidentialTransferFrom(msg.sender, address(this), amount);

        gameId = ++gameCount;
        Game storage g = _games[gameId];
        g.player = msg.sender;
        g.session = session;
        g.status = Status.Active;
        g.multiplierBps = uint64(BPS);
        g.stake = stake;
        FHE.allowThis(stake);
        FHE.allow(stake, msg.sender);
        if (session != address(0)) FHE.allow(stake, session); // lets the browser check the stake landed

        bytes32[9] memory handles;
        for (uint8 r = 0; r < ROWS; r++) {
            euint8 mask = _randomRow(r);
            g.board[r] = mask;
            FHE.allowThis(mask); // only this contract may compute on the board
            handles[r] = FHE.toBytes32(mask);
        }
        activeGame[msg.sender] = gameId;
        emit GameStarted(gameId, msg.sender, session, handles);

        if (msg.value > 0) {
            // Interactions last. The session is the caller's own key; it gets gas money and nothing else.
            (bool ok, ) = payable(session == address(0) ? msg.sender : session).call{value: msg.value}("");
            if (!ok) revert GasForwardFailed();
        }
    }

    /// @notice Step on tile `col` of the next row. Only the trap bit of that tile is made publicly
    /// decryptable; the result is applied by `resolveStep` with the KMS proof.
    function step(uint256 gameId, uint8 col) external {
        Game storage g = _auth(gameId);
        if (g.pending) revert StepPending();
        if (col >= COLS) revert BadColumn();

        ebool trap = FHE.ne(FHE.and(g.board[g.row], uint8(1) << col), uint8(0));
        FHE.allowThis(trap);
        FHE.makePubliclyDecryptable(trap);
        g.pendingTrap = trap;
        g.pendingCol = col;
        g.pending = true;
        emit StepRequested(gameId, g.row, col, FHE.toBytes32(trap));
    }

    /// @notice Apply the decrypted result of a pending step. Callable by anyone holding the
    /// KMS-signed public decryption (the result is already public), so the house can also finish it.
    function resolveStep(uint256 gameId, bytes calldata abiEncodedClear, bytes calldata decryptionProof) external {
        Game storage g = _games[gameId];
        if (g.status != Status.Active) revert NoActiveGame();
        if (!g.pending) revert NoPendingStep();

        bytes32[] memory handles = new bytes32[](1);
        handles[0] = FHE.toBytes32(g.pendingTrap);
        FHE.checkSignatures(handles, abiEncodedClear, decryptionProof);
        bool trap = abi.decode(abiEncodedClear, (bool));

        uint8 row = g.row;
        uint8 col = g.pendingCol;
        g.pending = false; // replay protection: a proof can only be applied once

        if (trap) {
            emit StepResolved(gameId, row, col, true, g.multiplierBps);
            _end(gameId, g, Status.Lost);
            return;
        }
        g.row = row + 1;
        g.multiplierBps = nextMultiplier(g.multiplierBps, row, g.peekUsed && g.peekRow == row);
        emit StepResolved(gameId, row, col, false, g.multiplierBps);
        if (g.row == ROWS) _payOut(gameId, g, Status.Won);
    }

    /// @notice Leave with stake × current multiplier, paid as an encrypted cUSDT transfer.
    function cashOut(uint256 gameId) external {
        Game storage g = _auth(gameId);
        if (g.pending) revert StepPending();
        if (g.row == 0) revert NothingToCashOut();
        // A peek commits the player to stepping on that row (it is priced as a safer row). Without this,
        // "peek, then cash out if it shows a trap" would be a free option worth more than the edge.
        if (g.peekUsed && g.peekRow == g.row) revert PeekCommitted();
        _payOut(gameId, g, Status.CashedOut);
    }

    /// @notice Give up an active game (e.g. a trap result the player never resolved).
    function forfeit(uint256 gameId) external {
        Game storage g = _auth(gameId);
        _end(gameId, g, Status.Lost);
    }

    /// @notice Scout peek: privately learn whether one tile of the next row is a trap. The result is
    /// ACL-granted to the player (and their session key) only; nobody else learns it. Once per game.
    /// The peeked row pays the (smaller) peek factor, and the player must step on it before cashing out.
    function peek(uint256 gameId, uint8 col) external {
        Game storage g = _auth(gameId);
        if (g.pending) revert StepPending();
        if (g.peekUsed) revert PeekAlreadyUsed();
        if (col >= COLS) revert BadColumn();
        ebool trap = FHE.ne(FHE.and(g.board[g.row], uint8(1) << col), uint8(0));
        FHE.allowThis(trap);
        FHE.allow(trap, g.player);
        if (g.session != address(0)) FHE.allow(trap, g.session);
        g.peekUsed = true;
        g.peekResult = trap;
        g.peekCol = col;
        g.peekRow = g.row;
        emit Peeked(gameId, g.row, col, FHE.toBytes32(trap));
    }

    /// @notice After a game, record the cleartext board onchain from its KMS-signed public decryption.
    /// Anyone can call it; it lets anybody audit that the layout matched every step result.
    function publishBoard(uint256 gameId, bytes calldata abiEncodedClear, bytes calldata decryptionProof) external {
        Game storage g = _games[gameId];
        if (g.status == Status.None || g.status == Status.Active) revert GameNotOver();
        if (g.boardVerified) revert AlreadyVerified();
        bytes32[] memory handles = new bytes32[](ROWS);
        for (uint8 r = 0; r < ROWS; r++) handles[r] = FHE.toBytes32(g.board[r]);
        FHE.checkSignatures(handles, abiEncodedClear, decryptionProof);
        uint8[9] memory clear = abi.decode(abiEncodedClear, (uint8[9]));
        g.revealedBoard = clear;
        g.boardVerified = true;
        emit BoardVerified(gameId, clear);
    }

    // ------------------------------------------------------------------ house

    /// @notice Withdraw cUSDT from the bankroll (encrypted amount).
    function withdraw(externalEuint64 encryptedAmount, bytes calldata inputProof) external onlyOwner {
        euint64 amount = FHE.fromExternal(encryptedAmount, inputProof);
        FHE.allowTransient(amount, address(token));
        token.confidentialTransfer(msg.sender, amount);
    }

    function setMaxStake(uint64 maxStake_) external onlyOwner {
        maxStake = maxStake_;
    }

    // ------------------------------------------------------------------ views

    struct GameView {
        address player;
        address session;
        Status status;
        uint8 row;
        bool pending;
        uint8 pendingCol;
        bool peekUsed;
        uint8 peekCol;
        uint8 peekRow;
        bool boardVerified;
        uint64 multiplierBps;
        bytes32 stake;
        bytes32 payout;
        bytes32 pendingTrap;
        bytes32 peekResult;
    }

    function getGame(uint256 gameId) external view returns (GameView memory v) {
        Game storage g = _games[gameId];
        v = GameView({
            player: g.player,
            session: g.session,
            status: g.status,
            row: g.row,
            pending: g.pending,
            pendingCol: g.pendingCol,
            peekUsed: g.peekUsed,
            peekCol: g.peekCol,
            peekRow: g.peekRow,
            boardVerified: g.boardVerified,
            multiplierBps: g.multiplierBps,
            stake: FHE.toBytes32(g.stake),
            payout: FHE.toBytes32(g.payout),
            pendingTrap: FHE.toBytes32(g.pendingTrap),
            peekResult: FHE.toBytes32(g.peekResult)
        });
    }

    /// @notice Encrypted board handles (decryptable by anyone only after the game ends).
    function boardHandles(uint256 gameId) external view returns (bytes32[9] memory handles) {
        Game storage g = _games[gameId];
        for (uint8 r = 0; r < ROWS; r++) handles[r] = FHE.toBytes32(g.board[r]);
    }

    function revealedBoard(uint256 gameId) external view returns (uint8[9] memory) {
        return _games[gameId].revealedBoard;
    }

    /// @notice Multiplier after clearing `rows` rows without using the peek, in basis points.
    function multiplierAfter(uint8 rows) public pure returns (uint64 m) {
        m = BPS;
        for (uint8 r = 0; r < rows; r++) m = nextMultiplier(m, r, false);
    }

    /// @notice The multiplier after safely clearing `row` (0-based), from `m`. `peeked`: the row was played
    /// with the scout peek. The 3% edge is applied once, on the first row.
    function nextMultiplier(uint64 m, uint8 row, bool peeked) public pure returns (uint64) {
        uint64 f =
            row < EASY_ROWS ? (peeked ? PEEK_EASY_BPS : FAIR_EASY_BPS) : (peeked ? PEEK_HARD_BPS : FAIR_HARD_BPS);
        if (row == 0) f = (f * (BPS - EDGE_BPS)) / BPS;
        return (m * f) / BPS;
    }

    // ------------------------------------------------------------------ internals

    /// An active game the caller may act on: its player, or the session key the player named.
    function _auth(uint256 gameId) private view returns (Game storage g) {
        g = _games[gameId];
        if (g.status != Status.Active) revert NoActiveGame();
        if (msg.sender != g.player && (msg.sender != g.session || g.session == address(0))) revert NotYourGame();
    }

    /// One encrypted row: 5 random trap bits with p = 25% (a & b) or 50% (a), and never all five.
    function _randomRow(uint8 r) private returns (euint8 mask) {
        euint8 a = FHE.randEuint8();
        mask = r < EASY_ROWS ? FHE.and(a, FHE.randEuint8()) : a;
        mask = FHE.and(mask, uint8(31));
        // If every tile is a trap, clear one bit so a safe tile always exists. The column is uniform over
        // all 5 tiles (random byte mod 5: 52/256 vs 51/256, i.e. < 0.4% skew), not just a power-of-2 range.
        euint8 bit = FHE.shl(FHE.asEuint8(1), FHE.rem(FHE.randEuint8(), COLS));
        mask = FHE.select(FHE.eq(mask, uint8(31)), FHE.xor(mask, bit), mask);
    }

    function _payOut(uint256 gameId, Game storage g, Status status) private {
        euint64 amount = FHE.div(FHE.mul(g.stake, g.multiplierBps), BPS);
        FHE.allowTransient(amount, address(token));
        euint64 sent = token.confidentialTransfer(g.player, amount);
        g.payout = sent;
        FHE.allowThis(sent);
        FHE.allow(sent, g.player);
        if (g.session != address(0)) FHE.allow(sent, g.session);
        _end(gameId, g, status);
    }

    function _end(uint256 gameId, Game storage g, Status status) private {
        g.status = status;
        g.pending = false;
        delete activeGame[g.player];
        // Fairness: the full board becomes publicly decryptable once the game is over.
        for (uint8 r = 0; r < ROWS; r++) FHE.makePubliclyDecryptable(g.board[r]);
        emit GameEnded(gameId, status, g.multiplierBps, FHE.toBytes32(g.payout));
    }
}
