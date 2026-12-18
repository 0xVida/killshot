import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ccc } from '@ckb-ccc/core';
import { callFiberRpc, checkFiberNodeStatus, getActiveChannelExplorerUrl, sendCkbPayout } from './fiber';

const DATA_DIR = path.resolve(process.env.FIBER_DATA_DIR || path.join(process.cwd(), '.data'));
const WALLET_FILE = path.join(DATA_DIR, 'wallets.json');
const KEYS_FILE = path.join(DATA_DIR, 'keys.json');
const CKB_RPC_URL = process.env.CKB_RPC_URL || 'https://testnet.ckb.dev/rpc';

const DEFAULT_USER_FAUCET_CKB = Number(process.env.USER_FAUCET_POOL_CKB || 500);
const DEFAULT_BOT_TREASURY_CKB = Number(process.env.BOT_TREASURY_POOL_CKB || 1000);
const SECP256K1_CODE_HASH = '0x9bd7e06f3ecf4be0f2fcd2188b23f1b9fcc88e5d4b65a8637b17723bbda3cce8';
const getExplorerBase = () => process.env.CKB_EXPLORER_URL || 'https://pudge.explorer.nervos.org';

const BLAKE2B_IV = [
  0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
  0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n,
];
const BLAKE2B_SIGMA = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
  [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
  [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
  [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
  [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
  [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
  [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
  [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
  [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
];
const MASK64 = 0xffffffffffffffffn;
function rotr64(x: bigint, n: number): bigint {
  return ((x >> BigInt(n)) | (x << BigInt(64 - n))) & MASK64;
}
function ckbBlake160(data: Buffer): Buffer {
  const param = Buffer.alloc(64);
  param[0] = 32;
  param[1] = 0;
  param[2] = 1;
  param[3] = 1;
  Buffer.from('ckb-default-hash', 'utf8').copy(param, 48);
  const h = BLAKE2B_IV.map((iv, i) => iv ^ param.readBigUInt64LE(i * 8));
  const block = Buffer.alloc(128);
  data.copy(block, 0, 0, Math.min(data.length, 128));
  const m = Array.from({ length: 16 }, (_, i) => block.readBigUInt64LE(i * 8));
  const v = [...h, ...BLAKE2B_IV];
  v[12] ^= BigInt(data.length);
  v[14] ^= MASK64;
  const G = (a: number, b: number, c: number, d: number, x: bigint, y: bigint) => {
    v[a] = (v[a] + v[b] + x) & MASK64;
    v[d] = rotr64(v[d] ^ v[a], 32);
    v[c] = (v[c] + v[d]) & MASK64;
    v[b] = rotr64(v[b] ^ v[c], 24);
    v[a] = (v[a] + v[b] + y) & MASK64;
    v[d] = rotr64(v[d] ^ v[a], 16);
    v[c] = (v[c] + v[d]) & MASK64;
    v[b] = rotr64(v[b] ^ v[c], 63);
  };
  for (let r = 0; r < 12; r++) {
    const s = BLAKE2B_SIGMA[r % 10];
    G(0, 4, 8, 12, m[s[0]], m[s[1]]);
    G(1, 5, 9, 13, m[s[2]], m[s[3]]);
    G(2, 6, 10, 14, m[s[4]], m[s[5]]);
    G(3, 7, 11, 15, m[s[6]], m[s[7]]);
    G(0, 5, 10, 15, m[s[8]], m[s[9]]);
    G(1, 6, 11, 12, m[s[10]], m[s[11]]);
    G(2, 7, 8, 13, m[s[12]], m[s[13]]);
    G(3, 4, 9, 14, m[s[14]], m[s[15]]);
  }
  const out = Buffer.alloc(32);
  for (let i = 0; i < 4; i++) {
    out.writeBigUInt64LE((h[i] ^ v[i] ^ v[i + 8]) & MASK64, i * 8);
  }
  return out.subarray(0, 20);
}

interface WalletRecord {
  walletId: string;
  balanceCkb: number;
  depositedCkb: number;
  creditedL1Ckb?: number;
  wonCkb: number;
  cashedOutCkb: number;
  hasCashedOut?: boolean;
  updatedAt: number;
}

interface LedgerTransfer {
  id: string;
  from: string;
  to: string;
  amountCkb: number;
  reason: string;
  matchId?: string;
  timestamp: number;
}

interface PendingInvoice {
  paymentHash: string;
  walletId: string;
  amountCkb: number;
  invoiceAddress: string;
  credited: boolean;
  createdAt: number;
}

interface LockScript {
  code_hash: string;
  hash_type: string;
  args: string;
}

interface PoolKeyPair {
  privateKeyHex: string;
  publicKeyHex: string;
  address: string;
  lockScript: LockScript;
}

interface KeysStore {
  user_faucet: PoolKeyPair;
  bot_treasury: PoolKeyPair;
  deposit_master_seed?: string;
}

interface WalletStore {
  wallets: Record<string, WalletRecord>;
  pools: {
    user_faucet: number;
    bot_treasury: number;
  };
  transfers: LedgerTransfer[];
  invoices: Record<string, PendingInvoice>;
  claimedTxHashes: string[];
}

const BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32M_CONST = 0x2bc830a3;

function bech32Polymod(values: number[]): number {
  const gen = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) {
      if ((top >>> i) & 1) chk ^= gen[i];
    }
  }
  return chk;
}

function hrpExpand(hrp: string): number[] {
  const ret: number[] = [];
  for (let i = 0; i < hrp.length; i++) ret.push(hrp.charCodeAt(i) >>> 5);
  ret.push(0);
  for (let i = 0; i < hrp.length; i++) ret.push(hrp.charCodeAt(i) & 31);
  return ret;
}

function convertBits(data: number[], fromBits: number, toBits: number, pad: boolean): number[] {
  let acc = 0;
  let bits = 0;
  const ret: number[] = [];
  const maxv = (1 << toBits) - 1;
  for (const value of data) {
    acc = (acc << fromBits) | value;
    bits += fromBits;
    while (bits >= toBits) {
      bits -= toBits;
      ret.push((acc >>> bits) & maxv);
    }
  }
  if (pad && bits > 0) {
    ret.push((acc << (toBits - bits)) & maxv);
  }
  return ret;
}

function lockScriptToCkbAddress(lock: LockScript, isMainnet = false): string {
  const hrp = isMainnet ? 'ckb' : 'ckt';
  const hashTypeMap: Record<string, number> = {
    data: 0x00,
    type: 0x01,
    data1: 0x02,
    data2: 0x04,
  };
  const codeHashBytes = Buffer.from(lock.code_hash.replace(/^0x/, ''), 'hex');
  const argsBytes = Buffer.from(lock.args.replace(/^0x/, ''), 'hex');
  const hashTypeByte = hashTypeMap[lock.hash_type] ?? 0x01;
  const payload = Buffer.concat([Buffer.from([0x00]), codeHashBytes, Buffer.from([hashTypeByte]), argsBytes]);
  const words = convertBits([...payload], 8, 5, true);
  const polymod = bech32Polymod([...hrpExpand(hrp), ...words, 0, 0, 0, 0, 0, 0]) ^ BECH32M_CONST;
  const checksum: number[] = [];
  for (let i = 0; i < 6; i++) {
    checksum.push((polymod >>> (5 * (5 - i))) & 31);
  }
  return `${hrp}1${[...words, ...checksum].map((d) => BECH32_CHARSET[d]).join('')}`;
}

function keyPairFromPrivate(privateKeyInput?: string, isMainnet = false): PoolKeyPair {
  const ecdh = crypto.createECDH('secp256k1');
  const cleanHex = privateKeyInput?.trim().replace(/^0x/, '');
  if (cleanHex && /^[0-9a-fA-F]{64}$/.test(cleanHex)) {
    ecdh.setPrivateKey(Buffer.from(cleanHex, 'hex'));
  } else {
    ecdh.generateKeys();
  }
  const privateKeyHex = `0x${ecdh.getPrivateKey('hex')}`;
  const compressed = ecdh.getPublicKey(null, 'compressed');
  const publicKeyHex = `0x${compressed.toString('hex')}`;
  const blakeArgs = ckbBlake160(compressed);
  const lockScript: LockScript = {
    code_hash: SECP256K1_CODE_HASH,
    hash_type: 'type',
    args: `0x${blakeArgs.toString('hex')}`,
  };
  const address = lockScriptToCkbAddress(lockScript, isMainnet);
  return { privateKeyHex, publicKeyHex, address, lockScript };
}

function loadOrCreateKeys(): KeysStore {
  const isMainnet = (process.env.FIBER_CURRENCY || 'Fibt') === 'Fibb';
  const envFaucet = process.env.USER_FAUCET_PRIVATE_KEY;
  const envBot = process.env.BOT_TREASURY_PRIVATE_KEY;
  const envMasterSeed = process.env.DEPOSIT_MASTER_SEED;
  let existingSeed: string | undefined = envMasterSeed;
  let existingFile: Partial<KeysStore> | null = null;
  try {
    if (fs.existsSync(KEYS_FILE)) {
      existingFile = JSON.parse(fs.readFileSync(KEYS_FILE, 'utf8'));
      if (!existingSeed && existingFile?.deposit_master_seed) {
        existingSeed = existingFile.deposit_master_seed;
      }
    }
  } catch {
  }
  if (!existingSeed) {
    existingSeed = crypto.randomBytes(32).toString('hex');
  }
  const keys: KeysStore = {
    user_faucet: envFaucet
      ? keyPairFromPrivate(envFaucet, isMainnet)
      : existingFile?.user_faucet?.privateKeyHex
        ? keyPairFromPrivate(existingFile.user_faucet.privateKeyHex, isMainnet)
        : keyPairFromPrivate(undefined, isMainnet),
    bot_treasury: envBot
      ? keyPairFromPrivate(envBot, isMainnet)
      : existingFile?.bot_treasury?.privateKeyHex
        ? keyPairFromPrivate(existingFile.bot_treasury.privateKeyHex, isMainnet)
        : keyPairFromPrivate(undefined, isMainnet),
    deposit_master_seed: existingSeed,
  };
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(KEYS_FILE, JSON.stringify(keys, null, 2));
  } catch {
  }
  return keys;
}

const poolKeys = loadOrCreateKeys();

function deriveUserDepositWallet(walletId: string): PoolKeyPair {
  const id = normalizeWalletId(walletId);
  const isMainnet = (process.env.FIBER_CURRENCY || 'Fibt') === 'Fibb';
  const seed = process.env.DEPOSIT_MASTER_SEED || poolKeys.deposit_master_seed || 'killshot_default_seed';
  const privHex = crypto.createHmac('sha256', seed).update(`ckb-deposit:${id}`).digest('hex');
  return keyPairFromPrivate(privHex, isMainnet);
}

function loadStore(): WalletStore {
  try {
    if (fs.existsSync(WALLET_FILE)) {
      const raw = JSON.parse(fs.readFileSync(WALLET_FILE, 'utf8'));
      return {
        wallets: raw.wallets || {},
        pools: {
          user_faucet: typeof raw.pools?.user_faucet === 'number' ? raw.pools.user_faucet : DEFAULT_USER_FAUCET_CKB,
          bot_treasury: typeof raw.pools?.bot_treasury === 'number' ? raw.pools.bot_treasury : DEFAULT_BOT_TREASURY_CKB,
        },
        transfers: Array.isArray(raw.transfers) ? raw.transfers : [],
        invoices: raw.invoices || {},
        claimedTxHashes: Array.isArray(raw.claimedTxHashes) ? raw.claimedTxHashes : [],
      };
    }
  } catch {
  }
  return {
    wallets: {},
    pools: {
      user_faucet: DEFAULT_USER_FAUCET_CKB,
      bot_treasury: DEFAULT_BOT_TREASURY_CKB,
    },
    transfers: [],
    invoices: {},
    claimedTxHashes: [],
  };
}

let store: WalletStore = loadStore();

function saveStore() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (store.transfers.length > 500) {
      store.transfers = store.transfers.slice(-500);
    }
    const tmp = `${WALLET_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2));
    fs.renameSync(tmp, WALLET_FILE);
  } catch (err) {
    console.error('[WALLET] Failed to save store:', err);
  }
}

function roundCkb(val: number): number {
  return Math.round(val * 100) / 100;
}

function recordTransfer(from: string, to: string, amountCkb: number, reason: string, matchId?: string) {
  if (amountCkb <= 0) return;
  store.transfers.push({
    id: crypto.randomUUID().slice(0, 10),
    from,
    to,
    amountCkb: roundCkb(amountCkb),
    reason,
    matchId,
    timestamp: Date.now(),
  });
}

function normalizeWalletId(walletId: string): string {
  const clean = walletId.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  return clean || 'default';
}

export function getWalletRecord(walletId: string): WalletRecord {
  const id = normalizeWalletId(walletId);
  if (!store.wallets[id]) {
    store.wallets[id] = {
      walletId: id,
      balanceCkb: 0,
      depositedCkb: 0,
      wonCkb: 0,
      cashedOutCkb: 0,
      hasCashedOut: false,
      updatedAt: Date.now(),
    };
    saveStore();
  }
  return store.wallets[id];
}

export function creditWallet(
  walletId: string,
  amountCkb: number,
  kind: 'deposit' | 'win' | 'refund' = 'win',
  reason?: string,
  matchId?: string,
): WalletRecord {
  const wallet = getWalletRecord(walletId);
  if (!Number.isFinite(amountCkb) || amountCkb <= 0) return wallet;
  const amt = roundCkb(amountCkb);
  wallet.balanceCkb = roundCkb(wallet.balanceCkb + amt);
  if (kind === 'deposit') wallet.depositedCkb = roundCkb(wallet.depositedCkb + amt);
  if (kind === 'win') wallet.wonCkb = roundCkb(wallet.wonCkb + amt);
  wallet.updatedAt = Date.now();
  if (reason) recordTransfer(kind === 'deposit' ? 'external' : `match:${matchId || 'arena'}`, wallet.walletId, amt, reason, matchId);
  saveStore();
  return wallet;
}

export function debitWallet(
  walletId: string,
  amountCkb: number,
  reason?: string,
  matchId?: string,
): { ok: boolean; wallet: WalletRecord; error?: string } {
  const wallet = getWalletRecord(walletId);
  if (!Number.isFinite(amountCkb) || amountCkb < 0) {
    return { ok: false, wallet, error: 'invalid amount' };
  }
  const amt = roundCkb(amountCkb);
  if (amt === 0) return { ok: true, wallet };
  if (wallet.balanceCkb < amt) {
    return {
      ok: false,
      wallet,
      error: `insufficient balance (${wallet.balanceCkb} CKB available, ${amt} CKB needed)`,
    };
  }
  wallet.balanceCkb = roundCkb(wallet.balanceCkb - amt);
  wallet.updatedAt = Date.now();
  if (reason) recordTransfer(wallet.walletId, `match:${matchId || 'arena'}`, amt, reason, matchId);
  saveStore();
  return { ok: true, wallet };
}

export function ensureBotFunded(botWalletId: string, minStakeCkb = 50): { ok: boolean; wallet: WalletRecord } {
  const wallet = getWalletRecord(botWalletId);
  if (wallet.balanceCkb >= minStakeCkb) {
    return { ok: true, wallet };
  }
  const needed = roundCkb(minStakeCkb - wallet.balanceCkb);
  if (store.pools.bot_treasury < needed) {
    return { ok: false, wallet };
  }
  store.pools.bot_treasury = roundCkb(store.pools.bot_treasury - needed);
  wallet.balanceCkb = roundCkb(wallet.balanceCkb + needed);
  wallet.updatedAt = Date.now();
  recordTransfer('pool:bot_treasury', wallet.walletId, needed, 'bot_airdrop');
  saveStore();
  return { ok: true, wallet };
}

export function requestUserAirdrop(walletId: string, targetCkb = 50) {
  const id = normalizeWalletId(walletId);
  const wallet = getWalletRecord(id);
  if (wallet.hasCashedOut) {
    return {
      ok: false,
      error: 'Airdrops are disabled after your first cashout to prevent pool drain. Fund externally via Fiber or CKB L1.',
      wallet,
    };
  }
  if (wallet.balanceCkb >= targetCkb) {
    return {
      ok: false,
      error: `Balance is ${wallet.balanceCkb} CKB, airdrop is only available when below ${targetCkb} CKB.`,
      wallet,
    };
  }
  const topUp = roundCkb(targetCkb - wallet.balanceCkb);
  if (store.pools.user_faucet < topUp) {
    return {
      ok: false,
      error: 'User airdrop pool is empty.',
      wallet,
    };
  }
  store.pools.user_faucet = roundCkb(store.pools.user_faucet - topUp);
  wallet.balanceCkb = roundCkb(wallet.balanceCkb + topUp);
  wallet.updatedAt = Date.now();
  recordTransfer('pool:user_faucet', wallet.walletId, topUp, 'user_airdrop');
  saveStore();
  return {
    ok: true,
    creditedCkb: topUp,
    wallet,
    faucetPoolCkb: store.pools.user_faucet,
  };
}

let cachedFundingLock: LockScript | null = null;
let cachedDepositAddress = process.env.CKB_DEPOSIT_ADDRESS || '';

async function getServerDepositInfo(): Promise<{
  depositAddress: string;
  fundingLock: LockScript | null;
  nodePubkey?: string;
  fiberOnline: boolean;
}> {
  const status = await checkFiberNodeStatus();
  if ((!cachedFundingLock || !cachedDepositAddress) && status.connected) {
    try {
      const info = await callFiberRpc<any>('node_info', []);
      if (info?.default_funding_lock_script?.code_hash && info?.default_funding_lock_script?.args) {
        cachedFundingLock = info.default_funding_lock_script as LockScript;
        if (!cachedDepositAddress) {
          const isMainnet = (process.env.FIBER_CURRENCY || 'Fibt') === 'Fibb';
          cachedDepositAddress = lockScriptToCkbAddress(cachedFundingLock, isMainnet);
        }
      }
    } catch {
    }
  }
  return {
    depositAddress: cachedDepositAddress,
    fundingLock: cachedFundingLock,
    nodePubkey: status.nodeId,
    fiberOnline: status.connected,
  };
}

function recoverySig(walletId: string): string {
  const seed = process.env.DEPOSIT_MASTER_SEED || poolKeys.deposit_master_seed || 'killshot_default_seed';
  return crypto.createHmac('sha256', seed).update(`recovery:${walletId}`).digest('hex').slice(0, 16);
}

export function getRecoveryCode(walletId: string): string {
  const id = normalizeWalletId(walletId);
  return `ks_${id}_${recoverySig(id)}`;
}

export async function restoreWalletByCode(codeRaw: string) {
  const match = codeRaw.trim().match(/^ks_([a-zA-Z0-9_-]+)_([0-9a-f]{16})$/);
  if (!match) return { ok: false, error: 'invalid recovery code' };
  const [, rawId, sig] = match;
  const id = normalizeWalletId(rawId);
  const expected = Buffer.from(recoverySig(id), 'hex');
  const provided = Buffer.from(sig, 'hex');
  if (expected.length !== provided.length || !crypto.timingSafeEqual(expected, provided)) {
    return { ok: false, error: 'invalid recovery code' };
  }
  return {
    ok: true,
    walletId: id,
    wallet: await getWalletOverview(id),
  };
}

export async function getWalletOverview(walletId: string) {
  const wallet = getWalletRecord(walletId);
  const info = await getServerDepositInfo();
  const userDeposit = deriveUserDepositWallet(wallet.walletId);
  return {
    ...wallet,
    recoveryCode: getRecoveryCode(wallet.walletId),
    hasCashedOut: Boolean(wallet.hasCashedOut),
    depositAddress: userDeposit.address,
    nodePubkey: info.nodePubkey,
    fiberOnline: info.fiberOnline,
    faucetPoolCkb: store.pools.user_faucet,
    botTreasuryCkb: store.pools.bot_treasury,
    faucetAddress: poolKeys.user_faucet.address,
    botTreasuryAddress: poolKeys.bot_treasury.address,
  };
}

export function getPoolsSummary() {
  const bots = ['bot_viper', 'bot_reaper', 'bot_kestrel', 'bot_nomad'].map((id) => getWalletRecord(id));
  return {
    pools: {
      userFaucet: {
        balanceCkb: store.pools.user_faucet,
        address: poolKeys.user_faucet.address,
      },
      botTreasury: {
        balanceCkb: store.pools.bot_treasury,
        address: poolKeys.bot_treasury.address,
      },
      vaultAddress: cachedDepositAddress,
    },
    bots,
    recentTransfers: store.transfers.slice(-25).reverse(),
  };
}

const inFlightInvoices = new Set<string>();
const inFlightTxClaims = new Set<string>();
const inFlightCashouts = new Set<string>();

export async function createFiberDeposit(walletId: string, amountCkb: number) {
  const id = normalizeWalletId(walletId);
  if (!Number.isFinite(amountCkb) || amountCkb < 1) {
    throw new Error('minimum deposit is 1 CKB');
  }
  const amt = Math.round(amountCkb);
  getWalletRecord(id);
  const currency = process.env.FIBER_CURRENCY || 'Fibt';
  const amountHex = `0x${(BigInt(amt) * 100_000_000n).toString(16)}`;
  const paymentPreimage = `0x${crypto.randomBytes(32).toString('hex')}`;

  const result = await callFiberRpc<any>('new_invoice', [
    {
      amount: amountHex,
      currency,
      description: `Killshot wallet deposit (${amt} CKB)`,
      expiry: '0xe10',
      payment_preimage: paymentPreimage,
    },
  ]);

  const invoiceAddress = result.invoice_address as string;
  const paymentHash = result.invoice?.data?.payment_hash as string;
  if (!invoiceAddress || !paymentHash) {
    throw new Error('Fiber node returned incomplete invoice');
  }

  store.invoices[paymentHash] = {
    paymentHash,
    walletId: id,
    amountCkb: amt,
    invoiceAddress,
    credited: false,
    createdAt: Date.now(),
  };
  saveStore();

  return {
    walletId: id,
    amountCkb: amt,
    invoiceAddress,
    paymentHash,
  };
}

export async function checkFiberDeposit(paymentHash: string) {
  const pending = store.invoices[paymentHash];
  if (!pending) {
    return { paid: false, status: 'NotFound', error: 'unknown deposit invoice' };
  }
  if (pending.credited) {
    return {
      paid: true,
      status: 'Paid',
      amountCkb: pending.amountCkb,
      wallet: getWalletRecord(pending.walletId),
    };
  }
  if (inFlightInvoices.has(paymentHash)) {
    return { paid: false, status: 'Checking', amountCkb: pending.amountCkb, wallet: getWalletRecord(pending.walletId) };
  }

  inFlightInvoices.add(paymentHash);
  try {
    const res = await callFiberRpc<any>('get_invoice', [{ payment_hash: paymentHash }]);
    const status = String(res?.status || 'Open');
    if (status === 'Paid' && !pending.credited) {
      pending.credited = true;
      const wallet = creditWallet(pending.walletId, pending.amountCkb, 'deposit', 'fiber_deposit');
      saveStore();
      return {
        paid: true,
        status,
        amountCkb: pending.amountCkb,
        wallet,
      };
    }

    return {
      paid: false,
      status,
      amountCkb: pending.amountCkb,
      wallet: getWalletRecord(pending.walletId),
    };
  } finally {
    inFlightInvoices.delete(paymentHash);
  }
}

async function callCkbRpc(method: string, params: unknown[]) {
  const resp = await fetch(CKB_RPC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
    signal: AbortSignal.timeout(8000),
  });
  const data = (await resp.json()) as any;
  if (data.error) throw new Error(data.error.message || 'CKB RPC error');
  return data.result;
}

export async function checkL1DepositBalance(walletId: string) {
  const id = normalizeWalletId(walletId);
  if (inFlightTxClaims.has(`addr:${id}`)) {
    return { ok: false, error: 'already checking your deposit address' };
  }
  const userDeposit = deriveUserDepositWallet(id);
  const wallet = getWalletRecord(id);
  inFlightTxClaims.add(`addr:${id}`);
  try {
    const result = await callCkbRpc('get_cells_capacity', [{ script: userDeposit.lockScript, script_type: 'lock' }]);
    const rawCap = result?.capacity;
    if (!rawCap) {
      return { ok: false, error: 'no deposit found yet, wait for confirmation and retry' };
    }
    const onChainCkb = Number((BigInt(rawCap) * 100n) / 100_000_000n) / 100;
    const alreadyCredited = wallet.creditedL1Ckb || 0;
    const delta = roundCkb(onChainCkb - alreadyCredited);
    if (delta <= 0) {
      return {
        ok: false,
        onChainCkb,
        error: onChainCkb > 0 ? `no new deposit (${onChainCkb} CKB already credited)` : 'no deposit found yet',
        wallet,
      };
    }
    wallet.creditedL1Ckb = onChainCkb;
    const updated = creditWallet(id, delta, 'deposit', 'l1_auto_deposit');
    return {
      ok: true,
      creditedCkb: delta,
      onChainCkb,
      wallet: updated,
      explorerUrl: `${getExplorerBase()}/address/${userDeposit.address}`,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'CKB RPC error' };
  } finally {
    inFlightTxClaims.delete(`addr:${id}`);
  }
}

export async function verifyL1TxDeposit(walletId: string, txHashInput: string) {
  const id = normalizeWalletId(walletId);
  const txHash = txHashInput.trim().toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(txHash)) {
    return { ok: false, error: 'invalid CKB transaction hash (expected 0x + 64 hex chars)' };
  }
  if (store.claimedTxHashes.includes(txHash) || inFlightTxClaims.has(txHash)) {
    return { ok: false, error: 'this transaction was already claimed or is being verified' };
  }

  const userDeposit = deriveUserDepositWallet(id);
  const targetLock = userDeposit.lockScript;

  inFlightTxClaims.add(txHash);
  try {
    const resp = await fetch(CKB_RPC_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: Date.now(),
        method: 'get_transaction',
        params: [txHash],
      }),
      signal: AbortSignal.timeout(8000),
    });
    const data = (await resp.json()) as any;
    if (data.error) {
      return { ok: false, error: data.error.message || 'CKB RPC error' };
    }
    const txStatus = data.result?.tx_status?.status;
    if (txStatus !== 'committed') {
      return { ok: false, error: `transaction status is "${txStatus || 'unknown'}", wait for confirmation` };
    }

    const outputs = data.result?.transaction?.outputs || [];
    let matchedShannons = 0n;
    for (const out of outputs) {
      if (
        out?.lock &&
        out.lock.code_hash?.toLowerCase() === targetLock.code_hash.toLowerCase() &&
        out.lock.hash_type === targetLock.hash_type &&
        out.lock.args?.toLowerCase() === targetLock.args.toLowerCase()
      ) {
        matchedShannons += BigInt(out.capacity);
      }
    }

    const creditedCkb = Number((matchedShannons * 100n) / 100_000_000n) / 100;
    if (creditedCkb <= 0) {
      return { ok: false, error: 'no confirmed output in this transaction matches your unique deposit address' };
    }

    store.claimedTxHashes.push(txHash);
    const w = getWalletRecord(id);
    w.creditedL1Ckb = roundCkb((w.creditedL1Ckb || 0) + creditedCkb);
    const wallet = creditWallet(id, creditedCkb, 'deposit', 'l1_deposit');
    saveStore();

    return {
      ok: true,
      creditedCkb,
      txHash,
      wallet,
      explorerUrl: `${getExplorerBase()}/transaction/${txHash}`,
    };
  } finally {
    inFlightTxClaims.delete(txHash);
  }
}

export async function cashOutWallet(walletId: string, destinationRaw: string, amountCkbInput: number) {
  const id = normalizeWalletId(walletId);
  const destination = destinationRaw.trim();
  const amountCkb = roundCkb(amountCkbInput);

  if (!destination) {
    return { ok: false, error: 'enter a Fiber invoice, Fiber pubkey, or CKB address' };
  }
  if (!Number.isFinite(amountCkb) || amountCkb < 1) {
    return { ok: false, error: 'minimum cash out is 1 CKB' };
  }

  if (inFlightCashouts.has(id)) {
    return { ok: false, error: 'a cashout is already in progress for this wallet' };
  }

  const debit = debitWallet(id, amountCkb, 'cashout');
  if (!debit.ok) {
    return { ok: false, error: debit.error, wallet: debit.wallet };
  }

  const prevHasCashedOut = Boolean(debit.wallet.hasCashedOut);
  debit.wallet.hasCashedOut = true;
  inFlightCashouts.add(id);

  const isFiberInvoice = /^fib[tb]1/i.test(destination);
  const isFiberPubkey = /^(02|03)[0-9a-fA-F]{64}$/.test(destination);
  const isCkbAddress = /^(ckt1|ckb1)/i.test(destination);

  const refund = (error: string) => {
    const refunded = creditWallet(id, amountCkb, 'refund', 'cashout_refund');
    refunded.hasCashedOut = prevHasCashedOut;
    saveStore();
    return { ok: false, error, wallet: refunded };
  };

  try {
    if (isFiberInvoice || isFiberPubkey) {
      const payout = await sendCkbPayout(destination, amountCkb);
      if (!payout.ok) return refund(payout.error || 'Fiber payout failed');
      const wallet = getWalletRecord(id);
      wallet.cashedOutCkb = roundCkb(wallet.cashedOutCkb + amountCkb);
      wallet.updatedAt = Date.now();
      saveStore();
      return {
        ok: true,
        method: 'fiber',
        amountCkb,
        paymentHash: payout.paymentHash,
        explorerUrl: payout.explorerUrl || (await getActiveChannelExplorerUrl()),
        wallet,
      };
    }

    if (isCkbAddress) {
      if (amountCkb < 61) {
        return refund('CKB L1 minimum withdrawal is 61 CKB (use a Fiber invoice for smaller amounts)');
      }
      const privKey = process.env.L1_PAYOUT_PRIVATE_KEY || poolKeys.user_faucet.privateKeyHex;
      if (!privKey) return refund('L1 payout key not configured');
      try {
        const isMainnet = (process.env.FIBER_CURRENCY || 'Fibt') === 'Fibb';
        const client = isMainnet
          ? new ccc.ClientPublicMainnet()
          : new ccc.ClientPublicTestnet({ url: CKB_RPC_URL });
        const signer = new ccc.SignerCkbPrivateKey(client, privKey);
        const { script: toLock } = await ccc.Address.fromString(destination, client);
        const tx = ccc.Transaction.from({
          outputs: [{ lock: toLock, capacity: ccc.fixedPointFrom(String(amountCkb)) }],
        });
        await tx.completeInputsByCapacity(signer);
        await tx.completeFeeBy(signer, 1000);
        const txHash = await signer.sendTransaction(tx);
        const wallet = getWalletRecord(id);
        wallet.cashedOutCkb = roundCkb(wallet.cashedOutCkb + amountCkb);
        wallet.updatedAt = Date.now();
        saveStore();
        return {
          ok: true,
          method: 'ckb_l1',
          amountCkb,
          txHash,
          explorerUrl: `${getExplorerBase()}/transaction/${txHash}`,
          wallet,
        };
      } catch (err) {
        return refund(err instanceof Error ? err.message : 'CKB L1 withdrawal failed');
      }
    }

    return refund('unrecognized destination (use a fibt... invoice, 02/03... pubkey, or ckt1... address)');
  } finally {
    inFlightCashouts.delete(id);
  }
}
