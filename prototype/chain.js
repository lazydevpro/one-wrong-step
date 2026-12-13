// Onchain adapter for One Wrong Step (Sepolia + Zama relayer SDK). The 3D game (main.js) calls these;
// everything confidential happens here: encrypted stake input, KMS public decryption of each step,
// user decryption of balance / peek / payout, and the post-game board reveal.
//
// Two contracts share this adapter: Classic (OneWrongStep) and Detective (OneWrongStepDetective, which adds private
// FHE-computed clues). useMode() picks one; both use the same cUSDT, session key and decryption grants.
//
// One wallet prompt per game: the browser keeps a small "session key" per player. startGame names it and tops
// up its gas in the same transaction; after that the session key sends every step, KMS result, peek, cash out
// and board record by itself. It can only act on games that name it, and payouts always go to the player.
import { BrowserProvider, Contract, JsonRpcProvider, Wallet, ZeroHash, formatEther, formatUnits, parseEther, parseUnits } from 'ethers';
import { initSDK, createInstance, SepoliaConfig } from './node_modules/@zama-fhe/relayer-sdk/bundle/relayer-sdk-js.js';
import { CHAIN } from './chain-config.js';

const SEPOLIA_HEX = '0xaa36a7';
// The bundle resolves its WASM at the site root by default; point it at the copies next to the bundle.
const SDK_DIR = new URL('./node_modules/@zama-fhe/relayer-sdk/bundle/', import.meta.url);
export const loadSDK = () => initSDK({
  tfheParams: new URL('tfhe_bg.wasm', SDK_DIR),
  kmsParams: new URL('kms_lib_bg.wasm', SDK_DIR),
});
const TOKEN_ABI = [
  'function underlying() view returns (address)',
  'function wrap(address to, uint256 amount)',
  'function setOperator(address operator, uint48 until)',
  'function isOperator(address holder, address spender) view returns (bool)',
  'function confidentialBalanceOf(address) view returns (bytes32)',
];
const USDT_ABI = ['function mint(address to, uint256 amount)', 'function approve(address, uint256) returns (bool)'];
const FAUCET_ABI = ['function drip()'];
export const STATUS = ['None', 'Active', 'Lost', 'CashedOut', 'Won'];
const ROWS = 9;
export const DECIMALS = 6;
export const MAX_STAKE = 1000; // matches the contract's maxStake (it caps larger stakes)
export const toUnits = (v) => parseUnits(String(v), DECIMALS);
export const fmt = (v) => Number(formatUnits(v, DECIMALS)).toLocaleString(undefined, { maximumFractionDigits: 2 });

// Gas the session key needs for a whole round. Measured on Sepolia (FHE calls cost ~3× the local mock): step
// ~0.45M, result ~0.38M, peek ~0.68M, cash out / winning result ~2.4M, board record ~0.52M → ≈ 11M for nine rows,
// plus headroom. Only the shortfall is sent, so later rounds usually top up nothing.
const ROUND_GAS = 16_000_000n;
const MAX_TOP_UP = parseEther('0.05');

// Game contracts per mode. Detective is optional: until it is deployed, chain-config.js has no `detective` entry and
// the menu keeps onchain Detective switched off.
const MODES = {
  classic: { game: CHAIN.game, abi: CHAIN.abi, deployBlock: CHAIN.deployBlock },
  detective: CHAIN.detective?.game ? CHAIN.detective : null,
};
const GAME_ADDRS = Object.values(MODES).filter(Boolean).map((m) => m.game);
let cfg = MODES.classic;

let provider, signer, me, game, token, usdt, fhe;
let sdkReady = null;
let decryptSession = null; // player's keypair + EIP-712 signature for balance decryption (cached for a day)
let rpc, sess, sessGame, sessDecrypt = null; // session key: wallet, game contract bound to it, its decrypt grant
let auto = false; // the current game names our session key, so actions are sent without wallet prompts
// Session-key transactions are *sent* one at a time with nonces counted here, so a move goes out at once instead
// of waiting a Sepolia block for the previous one (e.g. the last step's result) to be mined; nonce order keeps
// them in sequence onchain. `mined` resolves once everything sent so far has been mined.
let lane = Promise.resolve();
let mined = Promise.resolve();
let sessNonce = null;
const resetLane = () => { lane = Promise.resolve(); mined = Promise.resolve(); }; // nonce kept: we're the only sender
// Fixed gas limits (~1.6x measured Sepolia gas) for calls that may be sent while the previous transaction is
// still pending, where an estimate would run against stale state (StepPending) and revert.
const FIXED_GAS = { step: 750_000n, peek: 1_100_000n, cashOut: 3_800_000n };
// A small tip so block builders don't pass over auto-play moves (Sepolia's base fee is a few wei; ~0.0006 ETH/round).
const TIP = parseUnits('0.1', 'gwei');
let feeCache = { at: 0, max: 0n };
async function sessFees() {
  if (Date.now() - feeCache.at > 15_000) {
    const f = await rpc.getFeeData();
    feeCache = { at: Date.now(), max: (f.maxFeePerGas ?? f.gasPrice ?? parseUnits('1', 'gwei')) + TIP };
  }
  return { maxPriorityFeePerGas: TIP, maxFeePerGas: feeCache.max };
}

export const isConfigured = () => !!(CHAIN && CHAIN.game);
export const hasWallet = () => typeof window !== 'undefined' && !!window.ethereum;
export const account = () => me;
export const gameAddress = () => cfg.game;
export const hasMode = (m) => !!MODES[m];
export const mode = () => (cfg === MODES.detective ? 'detective' : 'classic');

/** Play Classic or Detective. Before connect() it only picks the contract; after, it rebinds the game contracts. */
export function useMode(m) {
  if (!MODES[m]) throw new Error(`${m} mode is not deployed on Sepolia yet`);
  if (cfg === MODES[m]) return;
  cfg = MODES[m];
  auto = false;
  resetLane();
  payoutHandles.clear();
  clues.clear();
  if (signer) bindGame();
}
function bindGame() {
  game = new Contract(cfg.game, cfg.abi, signer);
  sessGame = padGas(new Contract(cfg.game, cfg.abi, sess));
}

/** Active round in either mode (to resume after a reload): { mode, id } or null. */
export async function findActiveGame() {
  for (const [m, c] of Object.entries(MODES)) {
    if (!c) continue;
    const id = await new Contract(c.game, c.abi, provider).activeGame(me);
    if (id !== 0n) return { mode: m, id };
  }
  return null;
}
export const autoPlay = () => auto;

/** Connect the wallet, switch to Sepolia, and boot the FHE SDK (WASM). */
export async function connect(onStage = () => {}) {
  if (!hasWallet()) throw new Error('No wallet found — install MetaMask (or any EIP-1193 wallet).');
  if (!isConfigured()) throw new Error('Game contract not deployed yet (chain-config.js has no address).');
  onStage('Connecting wallet…');
  await window.ethereum.request({ method: 'eth_requestAccounts' });
  const chainId = await window.ethereum.request({ method: 'eth_chainId' });
  if (chainId !== SEPOLIA_HEX) {
    onStage('Switching to Sepolia…');
    try {
      await window.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: SEPOLIA_HEX }] });
    } catch (e) {
      if (e.code !== 4902) throw e;
      await window.ethereum.request({
        method: 'wallet_addEthereumChain',
        params: [{ chainId: SEPOLIA_HEX, chainName: 'Sepolia', nativeCurrency: { name: 'Sepolia ETH', symbol: 'ETH', decimals: 18 }, rpcUrls: ['https://ethereum-sepolia-rpc.publicnode.com'], blockExplorerUrls: ['https://sepolia.etherscan.io'] }],
      });
    }
  }
  provider = new BrowserProvider(window.ethereum);
  provider.pollingInterval = 1000; // ethers polls receipts every 4 s by default; Sepolia blocks are 12 s
  signer = await provider.getSigner();
  me = await signer.getAddress();
  token = new Contract(CHAIN.cUSDT, TOKEN_ABI, signer);
  usdt = new Contract(CHAIN.USDT, USDT_ABI, signer);
  rpc = new JsonRpcProvider(CHAIN.rpc ?? 'https://ethereum-sepolia-rpc.publicnode.com', 11155111, { staticNetwork: true });
  rpc.pollingInterval = 1000;
  sess = sessionKey(me).connect(rpc);
  bindGame();
  sessDecrypt = null;
  decryptSession = loadDecryptSession();
  onStage('Loading Zama FHE SDK…');
  sdkReady ??= loadSDK().then(() => createInstance({ ...SepoliaConfig, network: window.ethereum }));
  fhe = await sdkReady;
  window.ethereum.on?.('accountsChanged', () => location.reload());
  window.ethereum.on?.('chainChanged', () => location.reload());
  return me;
}

// ------------------------------------------------------------------ session key

/** The browser's session key for this player (created once, kept in localStorage). */
function sessionKey(player) {
  const k = `ows_session_${player.toLowerCase()}`;
  let pk = null;
  try { pk = localStorage.getItem(k); } catch { /* private mode: a fresh key per visit */ }
  if (pk) return new Wallet(pk);
  const w = Wallet.createRandom();
  try { localStorage.setItem(k, w.privateKey); } catch { /* ignore */ }
  return new Wallet(w.privateKey);
}

/**
 * Wallets add a safety margin to gas estimates; a raw key doesn't. FHE gas on Sepolia can exceed the estimate
 * (a step ran out of gas at the estimated 350k and needed 454k), so every session-key call gets 1.5× + 50k.
 */
function padGas(contract) {
  return new Proxy(contract, {
    get(target, name) {
      const fn = target[name];
      if (typeof name !== 'string' || typeof fn?.estimateGas !== 'function') return fn;
      return async (...args) => {
        try {
          const [nonce, fees, gasLimit] = await Promise.all([
            sessNonce ?? rpc.getTransactionCount(sess.address, 'pending'),
            sessFees(),
            FIXED_GAS[name] ?? fn.estimateGas(...args).then((est) => (est * 3n) / 2n + 50_000n),
          ]);
          sessNonce = nonce;
          const tx = await fn(...args, { gasLimit, nonce, ...fees });
          sessNonce += 1;
          return tx;
        } catch (e) { sessNonce = null; throw e; } // re-read the nonce from the chain next time
      };
    },
  });
}

/** Session key address + its gas balance (for the wallet panel). */
export async function sessionInfo() {
  return { address: sess.address, gas: formatEther(await rpc.getBalance(sess.address)) };
}

/** ETH to send with startGame so the session key can play a whole round (0 if it already has enough). */
async function gasTopUp() {
  const fee = await provider.getFeeData();
  const price = (fee.maxFeePerGas ?? fee.gasPrice ?? parseUnits('20', 'gwei')) + TIP;
  let need = ROUND_GAS * price;
  if (need > MAX_TOP_UP) need = MAX_TOP_UP;
  const have = await rpc.getBalance(sess.address);
  return have >= need ? 0n : need - have;
}

const isGasError = (e) => e?.code === 'INSUFFICIENT_FUNDS' || /insufficient funds/i.test(e?.message ?? '');
const notMined = (e) => !e?.receipt && !e?.transaction?.hash && e?.code !== 'INSUFFICIENT_FUNDS';

/**
 * Send a game transaction without a wallet prompt (session key), or with one when this game has no session
 * key or it ran out of gas. `build(contract)` returns the tx promise for the given contract binding.
 */
function act(build, label, onStage) {
  if (!auto) return send(build(game), onStage, label);
  const sent = lane.then(async () => {
    for (let i = 0; ; i++) {
      try {
        onStage(`${label}…`);
        return await build(sessGame);
      } catch (e) {
        if (isGasError(e)) return null; // out of gas money: the player can still act directly
        // The public RPC can lag a block behind the wallet's node, so a fresh state can fail gas estimation.
        if (i < 4 && notMined(e)) { await new Promise((r) => setTimeout(r, 1500)); continue; }
        throw e;
      }
    }
  });
  lane = sent.catch(() => {});
  const run = sent.then((tx) => {
    if (!tx) {
      onStage('Auto-play is out of gas — confirm this one in your wallet');
      return send(build(game), onStage, label);
    }
    onStage(`${label}: waiting for Sepolia…`);
    return tx.wait();
  });
  const prev = mined;
  mined = run.then(() => prev, () => prev);
  return run;
}

/**
 * Read an event straight from a transaction receipt. Session-key transactions go through a public RPC while
 * reads go through the wallet's node, which can be a block behind; re-reading state right after a transaction
 * could return the previous value (an empty handle, or the last row's result). The receipt can't be stale.
 */
function eventIn(receipt, name) {
  for (const log of receipt?.logs ?? []) {
    try { const e = game.interface.parseLog(log); if (e?.name === name) return e.args; } catch { /* other contract */ }
  }
  return null;
}
const payoutHandles = new Map(); // gameId → payout handle seen in a GameEnded event
const clues = new Map(); // gameId → latest Detective clue seen in a HintReady event: { row, col, handle }
function noteClue(id, rc) {
  const h = eventIn(rc, 'HintReady');
  if (h) clues.set(String(id), { row: Number(h.row), col: Number(h.col), handle: h.hintHandle });
  return h ? clues.get(String(id)) : null;
}

/** Read the game until `ready(g)` holds (the wallet's node catching up), for paths without a fresh receipt. */
async function gameWhen(id, ready, tries = 20) {
  let g;
  for (let i = 0; i < tries; i++) {
    g = await game.getGame(id);
    if (ready(g)) return g;
    await new Promise((r) => setTimeout(r, 1500));
  }
  return g;
}

/** Wait until every queued session-key transaction is mined (e.g. a step result sent in the background). */
export const settled = () => mined;

// ------------------------------------------------------------------ decryption helpers

/** One wallet signature per day authorises user decryption of the player's balance / game values. */
async function userSession() {
  if (decryptSession) return decryptSession;
  const keypair = fhe.generateKeypair();
  const contracts = [...GAME_ADDRS, CHAIN.cUSDT];
  const start = Math.floor(Date.now() / 1000);
  const days = 1;
  const eip712 = fhe.createEIP712(keypair.publicKey, contracts, start, days);
  const signature = await signer.signTypedData(
    eip712.domain,
    { UserDecryptRequestVerification: eip712.types.UserDecryptRequestVerification },
    eip712.message,
  );
  decryptSession = { keypair, contracts, start, days, signature };
  try { localStorage.setItem(`ows_decrypt_${me.toLowerCase()}`, JSON.stringify(decryptSession)); } catch { /* ignore */ }
  return decryptSession;
}
function loadDecryptSession() {
  try {
    const s = JSON.parse(localStorage.getItem(`ows_decrypt_${me.toLowerCase()}`));
    const contracts = (s?.contracts ?? []).map((c) => c.toLowerCase());
    const fresh = s && s.start + s.days * 86400 - 600 > Date.now() / 1000;
    return fresh && GAME_ADDRS.every((g) => contracts.includes(g.toLowerCase())) ? s : null;
  } catch { return null; }
}

/** The session key's own decryption grant: signed locally, no wallet prompt. */
async function sessionGrant() {
  if (sessDecrypt) return sessDecrypt;
  const keypair = fhe.generateKeypair();
  const contracts = [...GAME_ADDRS];
  const start = Math.floor(Date.now() / 1000);
  const days = 1;
  const eip712 = fhe.createEIP712(keypair.publicKey, contracts, start, days);
  const signature = await sess.signTypedData(
    eip712.domain,
    { UserDecryptRequestVerification: eip712.types.UserDecryptRequestVerification },
    eip712.message,
  );
  sessDecrypt = { keypair, contracts, start, days, signature, user: sess.address };
  return sessDecrypt;
}

/** Privately decrypt handles. Game values go through the session key when it has access (no prompt). */
async function userDecrypt(pairs, { viaSession = auto } = {}) {
  const s = viaSession ? await sessionGrant() : { ...(await userSession()), user: me };
  const res = await retry(() => fhe.userDecrypt(
    pairs, s.keypair.privateKey, s.keypair.publicKey, s.signature.replace('0x', ''), s.contracts, s.user, s.start, s.days,
  ));
  return pairs.map((p) => res[p.handle]);
}

/** KMS public decryption (with the signed proof the contract verifies). Retries while the coprocessor catches up. */
const publicDecrypt = (handles) => retry(() => fhe.publicDecrypt(handles), 60, 1000); // ~1 min, retried every second

async function retry(fn, tries = 12, delay = 2500) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e) { last = e; await new Promise((r) => setTimeout(r, delay)); }
  }
  throw last;
}

const send = async (txPromise, onStage, label) => {
  onStage(`Confirm “${label}” in your wallet…`);
  const tx = await txPromise;
  onStage(`${label}: waiting for Sepolia…`);
  return tx.wait();
};

// ------------------------------------------------------------------ token

export async function balance() {
  const h = await token.confidentialBalanceOf(me);
  if (h === ZeroHash) return 0n;
  const [v] = await userDecrypt([{ handle: h, contractAddress: CHAIN.cUSDT }], { viaSession: false });
  return BigInt(v);
}
export const balanceUnlocked = () => !!decryptSession;

/** Test faucet: one transaction (mint mock USDT + wrap into cUSDT) when the faucet contract is deployed. */
export async function faucet(amount = 100, onStage = () => {}) {
  if (CHAIN.faucet) return send(new Contract(CHAIN.faucet, FAUCET_ABI, signer).drip(), onStage, 'Get 100 test cUSDT');
  const amt = parseUnits(String(amount), DECIMALS);
  await send(usdt.mint(me, amt), onStage, 'Mint test USDT');
  await send(usdt.approve(CHAIN.cUSDT, amt), onStage, 'Approve wrap');
  await send(token.wrap(me, amt), onStage, 'Wrap into cUSDT');
}

async function ensureOperator(onStage) {
  if (await token.isOperator(me, cfg.game)) return;
  await send(token.setOperator(cfg.game, Math.floor(Date.now() / 1000) + 365 * 86400), onStage, 'One-time: allow the game to take stakes');
}

// ------------------------------------------------------------------ game

export async function activeGameId() {
  return game.activeGame(me);
}

export async function getGame(id) {
  const g = await game.getGame(id);
  return {
    id, status: STATUS[Number(g.status)], row: Number(g.row), pending: g.pending, pendingCol: Number(g.pendingCol),
    peekUsed: g.peekUsed, peekCol: Number(g.peekCol), multiplier: Number(g.multiplierBps) / 1e4,
    stake: g.stake, payout: g.payout, pendingTrap: g.pendingTrap, peekResult: g.peekResult, boardVerified: g.boardVerified,
    session: g.session,
    // Detective only: the latest private clue (row it is about, column it is centred on, encrypted count).
    hintRow: g.hintRow === undefined ? null : Number(g.hintRow), hintCol: g.hintCol === undefined ? null : Number(g.hintCol),
    hint: g.hint ?? null,
  };
}

/**
 * Detective: privately decrypt the player's current clue (traps among the next row's tiles next to the hero).
 * Returns { row, col, n } or null when this round has no clue (Classic, or none yet).
 */
export async function clue(id) {
  let c = clues.get(String(id));
  if (!c) {
    const g = await getGame(id);
    if (!g.hint || g.hint === ZeroHash) return null;
    c = { row: g.hintRow, col: g.hintCol, handle: g.hint };
  }
  const [v] = await userDecrypt([{ handle: c.handle, contractAddress: cfg.game }]);
  return { row: c.row, col: c.col, n: Number(v) };
}

/** Resuming a round: auto-play continues if it was started with this browser's session key. */
export async function adopt(id) {
  const g = await game.getGame(id);
  auto = g.session.toLowerCase() === sess.address.toLowerCase();
  resetLane();
  return auto;
}

/** Columns stepped on so far (from StepResolved events), oldest first. */
export async function path(id) {
  try {
    const ev = await game.queryFilter(game.filters.StepResolved(id), cfg.deployBlock ?? 0);
    return ev.map((e) => ({ row: Number(e.args.row), col: Number(e.args.col), trap: e.args.trap }));
  } catch { return []; }
}

/** The one wallet prompt of a round: encrypted stake + session key + its gas top-up. */
export async function startGame(stake, onStage = () => {}) {
  await ensureOperator(onStage);
  onStage('Encrypting your stake…');
  const input = fhe.createEncryptedInput(cfg.game, me);
  input.add64(parseUnits(String(stake), DECIMALS));
  const [{ handles, inputProof }, value] = await Promise.all([input.encrypt(), gasTopUp()]);
  const rc = await send(game.startGame(handles[0], inputProof, sess.address, { value }), onStage, 'Start round');
  const id = eventIn(rc, 'GameStarted')?.gameId ?? (await gameIdWhenVisible());
  noteClue(id, rc); // Detective: the opening clue is computed in the same transaction
  auto = true;
  resetLane();
  // An ERC-7984 transfer with too little balance silently moves 0. Check the stake that actually landed
  // (privately, via the session key) and give the round up if it is empty.
  onStage('Checking your encrypted stake…');
  const g = await gameWhen(id, (x) => x.stake !== ZeroHash);
  const [staked] = await userDecrypt([{ handle: g.stake, contractAddress: cfg.game }]);
  if (BigInt(staked) === 0n) {
    await act((c) => c.forfeit(id), 'Closing the empty round', onStage).catch(() => {});
    throw new Error('Not enough cUSDT for that stake — tap +100 test cUSDT');
  }
  return id;
}
async function gameIdWhenVisible() {
  for (let i = 0; i < 20; i++) {
    const id = await game.activeGame(me);
    if (id !== 0n) return id;
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error('Round started, but it is not visible yet — reload to resume it');
}

/**
 * Step on `col`: the contract computes trap/safe under FHE and makes only that bit public. We fetch the
 * KMS-signed result and show it right away; applying it onchain (resolveStep) continues in the background
 * and the next action waits for it.
 */
export async function step(id, col, onStage = () => {}) {
  const rc = await act((c) => c.step(id, col), 'Stepping onchain', onStage);
  const ev = eventIn(rc, 'StepRequested');
  try {
    return await revealPending(id, onStage, !auto, ev && { row: Number(ev.row), handle: ev.trapHandle });
  } catch (e) {
    e.stepSent = true; // the step is recorded onchain; resolvePending can be retried
    throw e;
  }
}

async function revealPending(id, onStage, wait = !auto, known = null) {
  // `known` comes from the step's own receipt; without it (resume / retry) wait for a pending step onchain.
  const { row, handle } = known ?? await gameWhen(id, (g) => g.pending && g.pendingTrap !== ZeroHash)
    .then((g) => ({ row: Number(g.row), handle: g.pendingTrap }));
  onStage('Decrypting tile via Zama KMS…');
  // Read both possible multipliers while the KMS decrypts, so the result needs no extra round-trip.
  const mults = Promise.all([game.multiplierAfter(row), game.multiplierAfter(row + 1)]);
  mults.catch(() => {});
  const res = await publicDecrypt([handle]);
  const trap = Boolean(res.clearValues[handle]);
  const applied = act((c) => c.resolveStep(id, res.abiEncodedClearValues, res.decryptionProof), trap ? 'Recording the trap' : 'Recording the safe step', wait ? onStage : () => {})
    .then((rc) => { const end = eventIn(rc, 'GameEnded'); if (end) payoutHandles.set(String(id), end.payoutHandle); noteClue(id, rc); return rc; });
  if (wait) await applied;
  else applied.catch(() => {}); // a failure resurfaces on the next action (StepPending → resolvePending)
  const multiplier = Number((await mults)[trap ? 0 : 1]) / 1e4;
  // Detective: resolveStep computes the next clue under FHE; it can be decrypted once that transaction is mined.
  const next = !trap && mode() === 'detective' && row + 1 < ROWS
    ? applied.then((rc) => (noteClue(id, rc) ? clue(id) : null))
    : null;
  next?.catch(() => {});
  return { trap, game: { multiplier, row: trap ? row : row + 1 }, clue: next };
}

/** Finish a step whose result never got applied (after a reload or a failed relay). */
export async function resolvePending(id, onStage = () => {}) {
  await mined;
  return revealPending(id, onStage, true);
}

export async function peek(id, col, onStage = () => {}) {
  const rc = await act((c) => c.peek(id, col), 'Scouting the tile', onStage);
  onStage('Privately decrypting the scouted tile…');
  const handle = eventIn(rc, 'Peeked')?.resultHandle ?? (await gameWhen(id, (g) => g.peekResult !== ZeroHash)).peekResult;
  const [v] = await userDecrypt([{ handle, contractAddress: cfg.game }]);
  return Boolean(v);
}

export async function cashOut(id, onStage = () => {}) {
  const rc = await act((c) => c.cashOut(id), 'Cashing out', onStage);
  const end = eventIn(rc, 'GameEnded');
  if (end) payoutHandles.set(String(id), end.payoutHandle);
  return payout(id, onStage);
}

export async function payout(id, onStage = () => {}) {
  await mined; // a winning last step pays out when its result is applied
  // Lost rounds have no payout; won / cashed-out ones get one in the same transaction that ends them.
  const handle = payoutHandles.get(String(id))
    ?? (await gameWhen(id, (g) => g.payout !== ZeroHash || STATUS[Number(g.status)] === 'Lost', 10)).payout;
  if (handle === ZeroHash) return 0n;
  onStage('Decrypting your payout…');
  const [v] = await userDecrypt([{ handle, contractAddress: cfg.game }]);
  return BigInt(v);
}

export async function forfeit(id, onStage = () => {}) {
  await act((c) => c.forfeit(id), 'Forfeit round', onStage);
}

/** After the game: publicly decrypt all 9 encrypted rows (anyone can do this — no wallet signature). */
export async function revealBoard(id, onStage = () => {}) {
  await mined; // the final step result must be onchain before the board is public
  onStage('Publicly decrypting the board via Zama KMS…');
  const handles = [...(await game.boardHandles(id))];
  const res = await publicDecrypt(handles);
  return { masks: handles.map((h) => Number(res.clearValues[h])), proof: res };
}

/** Record the KMS-verified board onchain (BoardVerified event) so anyone can audit the round. */
export async function publishBoard(id, proof, onStage = () => {}) {
  await act((c) => c.publishBoard(id, proof.abiEncodedClearValues, proof.decryptionProof), 'Recording the board onchain', onStage);
}

export const explorer = (addr) => `https://sepolia.etherscan.io/address/${addr}`;
