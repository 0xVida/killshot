import type { FiberEntryResponse, FiberSettlementStatus, HealthStatus } from '../shared/types';

const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');

export async function fetchHealth(): Promise<HealthStatus | null> {
  try {
    const res = await fetch(`${API_BASE}/api/health`);
    if (!res.ok) return null;
    return (await res.json()) as HealthStatus;
  } catch {
    return null;
  }
}

export async function createMatchEntry(playerName: string, amountCkb: number): Promise<FiberEntryResponse> {
  const res = await fetch(`${API_BASE}/api/fiber/entry`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ playerName, amountCkb }),
  });
  const data = (await res.json()) as FiberEntryResponse & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Failed to create Fiber invoice (${res.status})`);
  }
  return data;
}

export async function checkEntryStatus(paymentHash: string): Promise<FiberSettlementStatus> {
  const res = await fetch(`${API_BASE}/api/fiber/entry/${encodeURIComponent(paymentHash)}`);
  return (await res.json()) as FiberSettlementStatus;
}

export async function requestFiberPayout(
  recipient: string,
  amountCkb = 5,
): Promise<{ ok: boolean; paymentHash?: string; explorerUrl?: string; error?: string }> {
  const res = await fetch(`${API_BASE}/api/fiber/payout`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ recipient, amountCkb }),
  });
  return (await res.json()) as { ok: boolean; paymentHash?: string; explorerUrl?: string; error?: string };
}
