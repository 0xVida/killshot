import type {
  FiberEntryResponse,
  FiberSettlementStatus,
  HealthStatus,
  WalletAirdropResponse,
  WalletCashoutResponse,
  WalletClaimTxResponse,
  WalletDepositInvoice,
  WalletDepositStatus,
  WalletState,
} from '../shared/types';

const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');

async function safeJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(res.ok ? 'Invalid server response' : `Server error (${res.status})`);
  }
}

export async function fetchHealth(): Promise<HealthStatus | null> {
  try {
    const res = await fetch(`${API_BASE}/api/health`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    return await safeJson<HealthStatus>(res);
  } catch {
    return null;
  }
}

export async function createMatchEntry(playerName: string, amountCkb: number): Promise<FiberEntryResponse> {
  const res = await fetch(`${API_BASE}/api/fiber/entry`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ playerName, amountCkb }),
    signal: AbortSignal.timeout(8000),
  });
  const data = await safeJson<FiberEntryResponse & { error?: string }>(res);
  if (!res.ok) {
    throw new Error(data.error || `Failed to create Fiber invoice (${res.status})`);
  }
  return data;
}

export async function checkEntryStatus(paymentHash: string): Promise<FiberSettlementStatus> {
  const res = await fetch(`${API_BASE}/api/fiber/entry/${encodeURIComponent(paymentHash)}`, {
    signal: AbortSignal.timeout(5000),
  });
  return await safeJson<FiberSettlementStatus>(res);
}

export async function requestFiberPayout(
  recipient: string,
  amountCkb = 5,
): Promise<{ ok: boolean; paymentHash?: string; explorerUrl?: string; error?: string }> {
  const res = await fetch(`${API_BASE}/api/fiber/payout`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ recipient, amountCkb }),
    signal: AbortSignal.timeout(10000),
  });
  return await safeJson<{ ok: boolean; paymentHash?: string; explorerUrl?: string; error?: string }>(res);
}

export async function fetchWallet(walletId: string): Promise<WalletState | null> {
  try {
    const res = await fetch(`${API_BASE}/api/wallet/${encodeURIComponent(walletId)}`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    return await safeJson<WalletState>(res);
  } catch {
    return null;
  }
}

export async function createWalletDeposit(walletId: string, amountCkb: number): Promise<WalletDepositInvoice> {
  const res = await fetch(`${API_BASE}/api/wallet/deposit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ walletId, amountCkb }),
    signal: AbortSignal.timeout(8000),
  });
  const data = await safeJson<WalletDepositInvoice & { error?: string }>(res);
  if (!res.ok) throw new Error(data.error || 'Failed to create deposit invoice');
  return data;
}

export async function checkWalletDeposit(paymentHash: string): Promise<WalletDepositStatus> {
  const res = await fetch(`${API_BASE}/api/wallet/deposit/${encodeURIComponent(paymentHash)}`, {
    signal: AbortSignal.timeout(5000),
  });
  return await safeJson<WalletDepositStatus>(res);
}

export async function claimWalletL1Tx(walletId: string, txHash: string): Promise<WalletClaimTxResponse> {
  const res = await fetch(`${API_BASE}/api/wallet/claim-tx`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ walletId, txHash }),
    signal: AbortSignal.timeout(10000),
  });
  return await safeJson<WalletClaimTxResponse>(res);
}

export async function cashOutWalletApi(
  walletId: string,
  destination: string,
  amountCkb: number,
): Promise<WalletCashoutResponse> {
  const res = await fetch(`${API_BASE}/api/wallet/cashout`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ walletId, destination, amountCkb }),
    signal: AbortSignal.timeout(16000),
  });
  return await safeJson<WalletCashoutResponse>(res);
}

export async function requestWalletAirdrop(walletId: string): Promise<WalletAirdropResponse> {
  const res = await fetch(`${API_BASE}/api/wallet/airdrop`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ walletId }),
    signal: AbortSignal.timeout(5000),
  });
  return await safeJson<WalletAirdropResponse>(res);
}
