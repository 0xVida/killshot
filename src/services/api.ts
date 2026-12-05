import type { HealthStatus, SuiEntryResponse, SuiSettlementStatus } from '../shared/types';

export async function fetchHealth(): Promise<HealthStatus | null> {
  try {
    const res = await fetch('/api/health');
    if (!res.ok) return null;
    return (await res.json()) as HealthStatus;
  } catch {
    return null;
  }
}

export async function createMatchEntry(playerName: string, amountLofi: number): Promise<SuiEntryResponse> {
  const res = await fetch('/api/sui/entry', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ playerName, amountLofi }),
  });
  return (await res.json()) as SuiEntryResponse;
}

export async function checkEntryStatus(paymentHash: string): Promise<SuiSettlementStatus> {
  const res = await fetch(`/api/sui/entry/${encodeURIComponent(paymentHash)}`);
  return (await res.json()) as SuiSettlementStatus;
}

export async function simulateEntryPayment(paymentHash: string): Promise<void> {
  await fetch('/api/sui/simulate-pay', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paymentHash }),
  });
}

export async function requestSuiPayout(
  recipient: string,
): Promise<{ ok: boolean; simulated: boolean; txHash?: string; error?: string }> {
  const res = await fetch('/api/sui/payout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ recipient }),
  });
  return (await res.json()) as { ok: boolean; simulated: boolean; txHash?: string; error?: string };
}
