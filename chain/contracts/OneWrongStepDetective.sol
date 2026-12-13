// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title One Wrong Step: Detective mode
/// @notice Same confidential trap bridge as OneWrongStep (9×5 board generated encrypted with FHE.randEuint8, one
/// KMS-signed bit per step, confidential ERC-7984 stakes and payouts, public board after the game), plus private
/// clues: after every safe step the contract counts, under FHE on the encrypted board, the traps in the next row
/// next to the hero (columns c-1..c+1). Only the player and their session key can decrypt that count, so deduction
/// beats pure luck. Multipliers are priced for a player who follows the clues (immutable, set at deploy).
/// OneWrongStep.sol is deployed and source-verified, and has no virtual hooks, so this is a sibling contract.
contract OneWrongStepDetective is ZamaEthereumConfig, Ownable {
    uint8 public constant ROWS = 9;
    uint8 public constant COLS = 5;
    uint8 public constant EASY_ROWS = 4; // rows [0, 4) have 25% traps per tile, the rest 50%
    uint8 public constant START_COL = 2; // the hero starts in front of the middle tile
    uint64 public constant BPS = 10_000;
    uint64 public immutable easyFactorBps; // per safe easy row
    uint64 public immutable hardFactorBps; // per safe hard row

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
        uint8 hintRow; // row the latest clue is about (always the next row to step on)
        uint8 hintCol; // column the latest clue is centred on (where the hero stands)
        uint64 multiplierBps; // public payout multiplier, 10_000 = 1.00x
        euint64 stake; // encrypted stake actually transferred in
        euint64 payout; // encrypted payout (set on cash out / win)
        ebool pendingTrap; // encrypted result of the pending step
        ebool peekResult; // encrypted result of the scout peek (player-only)
        euint8 hint; // encrypted clue: traps among columns hintCol-1..hintCol+1 of row hintRow (player-only)
        uint8 peekCol;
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
    /// A private clue is ready: traps in row `row` among columns col-1..col+1, decryptable by the player only.
    event HintReady(uint256 indexed gameId, uint8 row, uint8 col, bytes32 hintHandle);
    event GameEnded(uint256 indexed gameId, Status status, uint64 multiplierBps, bytes32 payoutHandle);
    event BoardVerified(uint256 indexed gameId, uint8[9] board);

    error GameInProgress(uint256 gameId);
    error NoActiveGame();
    error StepPending();
    error NoPendingStep();
    error BadColumn();
    error NothingToCashOut();
    error PeekAlreadyUsed();
    error GameNotOver();
    error AlreadyVerified();
    error NotYourGame();
    error GasForwardFailed();
    error BadFactor();

    /// @param easyFactorBps_ multiplier growth per safe row on rows 1-4, in basis points (must exceed 1.00x)
    /// @param hardFactorBps_ multiplier growth per safe row on rows 5-9, in basis points (must exceed 1.00x)
    /// The 9-row product times maxStake must fit in uint64: factors are capped at 2.00x (512x × 1,000 cUSDT).
    constructor(IERC7984 token_, uint64 maxStake_, uint64 easyFactorBps_, uint64 hardFactorBps_) Ownable(msg.sender) {
        if (easyFactorBps_ <= BPS || hardFactorBps_ <= BPS || easyFactorBps_ > 2 * BPS || hardFactorBps_ > 2 * BPS) {
            revert BadFactor();
        }
        token = token_;
        maxStake = maxStake_;
        easyFactorBps = easyFactorBps_;
        hardFactorBps = hardFactorBps_;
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
        _hint(gameId, g, 0, START_COL); // opening clue: row 1 around the middle tile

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
    /// A safe step that is not the last row also computes the player's private clue for the next row.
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
        g.multiplierBps = (g.multiplierBps * (row < EASY_ROWS ? easyFactorBps : hardFactorBps)) / BPS;
        emit StepResolved(gameId, row, col, false, g.multiplierBps);
        if (g.row == ROWS) _payOut(gameId, g, Status.Won);
        else _hint(gameId, g, g.row, col);
    }

    /// @notice Leave with stake × current multiplier, paid as an encrypted cUSDT transfer.
    function cashOut(uint256 gameId) external {
        Game storage g = _auth(gameId);
        if (g.pending) revert StepPending();
        if (g.row == 0) revert NothingToCashOut();
        _payOut(gameId, g, Status.CashedOut);
    }

    /// @notice Give up an active game (e.g. a trap result the player never resolved).
    function forfeit(uint256 gameId) external {
        Game storage g = _auth(gameId);
        _end(gameId, g, Status.Lost);
    }

    /// @notice Scout peek: privately learn whether one tile of the next row is a trap. The result is
    /// ACL-granted to the player (and their session key) only; nobody else learns it. Once per game.
    function peek(uint256 gameId, uint8 col) external {
        Game storage g = _auth(gameId);
        if (g.pending) revert StepPending();
        if (g.peekUsed) revert PeekAlreadyUsed();
        if (col >= COLS) revert BadColumn();
        ebool trap = FHE.ne(FHE.and(g.board[g.row], uint8(1) << col), uint8(0));
        _grantPlayer(g, trap);
        g.peekUsed = true;
        g.peekResult = trap;
        g.peekCol = col;
        emit Peeked(gameId, g.row, col, FHE.toBytes32(trap));
    }

    /// @notice After a game, record the cleartext board onchain from its KMS-signed public decryption.
    /// Anyone can call it; it lets anybody audit that the layout matched every step result and clue.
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
        bool boardVerified;
        uint8 hintRow;
        uint8 hintCol;
        uint64 multiplierBps;
        bytes32 stake;
        bytes32 payout;
        bytes32 pendingTrap;
        bytes32 peekResult;
        bytes32 hint;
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
            boardVerified: g.boardVerified,
            multiplierBps: g.multiplierBps,
            stake: FHE.toBytes32(g.stake),
            payout: FHE.toBytes32(g.payout),
            pendingTrap: FHE.toBytes32(g.pendingTrap),
            peekResult: FHE.toBytes32(g.peekResult),
            hintRow: g.hintRow,
            hintCol: g.hintCol,
            hint: FHE.toBytes32(g.hint)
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

    /// @notice Multiplier after clearing `rows` rows, in basis points.
    function multiplierAfter(uint8 rows) public view returns (uint64 m) {
        m = BPS;
        for (uint8 r = 0; r < rows; r++) m = (m * (r < EASY_ROWS ? easyFactorBps : hardFactorBps)) / BPS;
    }

    /// @notice The tiles a clue covers when standing on `col`: bit c set = column c counted (c-1..c+1, clipped).
    function hintWindow(uint8 col) public pure returns (uint8 mask) {
        if (col >= COLS) revert BadColumn();
        uint8 lo = col == 0 ? 0 : col - 1;
        uint8 hi = col == COLS - 1 ? col : col + 1;
        mask = uint8((1 << (hi + 1)) - (1 << lo));
    }

    // ------------------------------------------------------------------ internals

    /// An active game the caller may act on: its player, or the session key the player named.
    function _auth(uint256 gameId) private view returns (Game storage g) {
        g = _games[gameId];
        if (g.status != Status.Active) revert NoActiveGame();
        if (msg.sender != g.player && (msg.sender != g.session || g.session == address(0))) revert NotYourGame();
    }

    /// Private clue for `row` around `col`: popcount of the (at most 3-bit) window of the encrypted row mask,
    /// computed without decrypting anything. v = window bits shifted down to bit 0 (0..7); for v < 8,
    /// popcount(v) = v - (v >> 1) - (v >> 2). Six cheap euint8 ops, mostly with plaintext operands.
    function _hint(uint256 gameId, Game storage g, uint8 row, uint8 col) private {
        uint8 lo = col == 0 ? 0 : col - 1;
        euint8 v = FHE.shr(FHE.and(g.board[row], hintWindow(col)), lo);
        euint8 count = FHE.sub(FHE.sub(v, FHE.shr(v, uint8(1))), FHE.shr(v, uint8(2)));
        _grantPlayer(g, count);
        g.hint = count;
        g.hintRow = row;
        g.hintCol = col;
        emit HintReady(gameId, row, col, FHE.toBytes32(count));
    }

    /// Private result: readable by this contract, the player and their session key, nobody else.
    function _grantPlayer(Game storage g, euint8 v) private {
        FHE.allowThis(v);
        FHE.allow(v, g.player);
        if (g.session != address(0)) FHE.allow(v, g.session);
    }

    function _grantPlayer(Game storage g, ebool v) private {
        FHE.allowThis(v);
        FHE.allow(v, g.player);
        if (g.session != address(0)) FHE.allow(v, g.session);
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
