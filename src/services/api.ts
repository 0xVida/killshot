import type {
  HealthStatus,
  WalletAirdropResponse,
  WalletCashoutResponse,
  WalletClaimTxResponse,
  WalletDepositInvoice,
  WalletDepositStatus,
  WalletRestoreResponse,
  WalletState,
} from '../shared/types';

const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');

async function requestJson<T>(path: string, opts?: { body?: unknown; timeoutMs?: number }): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: opts?.body !== undefined ? 'POST' : 'GET',
    headers: opts?.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
    signal: AbortSignal.timeout(opts?.timeoutMs ?? 8000),
  });
  const text = await res.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(res.ok ? 'Invalid server response' : `Server error (${res.status})`);
  }
}

export async function fetchHealth(): Promise<HealthStatus | null> {
  try {
    return await requestJson<HealthStatus>('/api/health', { timeoutMs: 5000 });
  } catch {
    return null;
  }
}

export async function fetchWallet(walletId: string): Promise<WalletState | null> {
  try {
    return await requestJson<WalletState>(`/api/wallet/${encodeURIComponent(walletId)}`, { timeoutMs: 5000 });
  } catch {
    return null;
  }
}

export async function createWalletDeposit(walletId: string, amountCkb: number): Promise<WalletDepositInvoice> {
  const data = await requestJson<WalletDepositInvoice & { error?: string }>('/api/wallet/deposit', {
    body: { walletId, amountCkb },
  });
  if (data.error) throw new Error(data.error);
  return data;
}

export const checkWalletDeposit = (paymentHash: string) =>
  requestJson<WalletDepositStatus>(`/api/wallet/deposit/${encodeURIComponent(paymentHash)}`, { timeoutMs: 5000 });

export const checkWalletL1Deposit = (walletId: string) =>
  requestJson<WalletClaimTxResponse>('/api/wallet/check-deposit', { body: { walletId }, timeoutMs: 10000 });

export const cashOutWalletApi = (walletId: string, destination: string, amountCkb: number) =>
  requestJson<WalletCashoutResponse>('/api/wallet/cashout', {
    body: { walletId, destination, amountCkb },
    timeoutMs: 16000,
  });

export const requestWalletAirdrop = (walletId: string) =>
  requestJson<WalletAirdropResponse>('/api/wallet/airdrop', { body: { walletId }, timeoutMs: 5000 });

export const restoreWalletByCode = (code: string) =>
  requestJson<WalletRestoreResponse>('/api/wallet/restore', { body: { code }, timeoutMs: 5000 });
