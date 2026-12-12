import type { FiberEntryResponse, FiberSettlementStatus, HealthStatus } from '../shared/types';

export async function fetchHealth(): Promise<HealthStatus | null> {
  try {
    const res = await fetch('/api/health');
    if (!res.ok) return null;
    return (await res.json()) as HealthStatus;
  } catch {
    return null;
  }
}

export async function createMatchEntry(playerName: string, amountCkb: number): Promise<FiberEntryResponse> {
  const res = await fetch('/api/fiber/entry', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ playerName, amountCkb }),
  });
  return (await res.json()) as FiberEntryResponse;
}

export async function checkEntryStatus(paymentHash: string): Promise<FiberSettlementStatus> {
  const res = await fetch(`/api/fiber/entry/${encodeURIComponent(paymentHash)}`);
  return (await res.json()) as FiberSettlementStatus;
}

export async function simulateEntryPayment(paymentHash: string): Promise<void> {
  await fetch('/api/fiber/simulate-pay', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paymentHash }),
  });
}

export async function requestFiberPayout(
  recipient: string,
): Promise<{ ok: boolean; simulated: boolean; txHash?: string; error?: string }> {
  const res = await fetch('/api/fiber/payout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ recipient }),
  });
  return (await res.json()) as { ok: boolean; simulated: boolean; txHash?: string; error?: string };
}
