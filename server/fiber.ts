import crypto from 'node:crypto';
import type { FiberEntryResponse, FiberSettlementStatus } from '../src/shared/types';

const FIBER_RPC_URL = process.env.FIBER_RPC_URL || 'http://127.0.0.1:8227';

interface SimulatedEntry {
  paymentHash: string;
  amountCkb: number;
  paid: boolean;
  expiresAt: number;
}

const simulatedEntries = new Map<string, SimulatedEntry>();

async function callFiberRpc<T>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(FIBER_RPC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
    signal: AbortSignal.timeout(2500),
  });
  if (!res.ok) {
    throw new Error(`Fiber RPC HTTP ${res.status}`);
  }
  const data = (await res.json()) as { result?: T; error?: { message: string } };
  if (data.error) {
    throw new Error(data.error.message);
  }
  if (data.result === undefined) {
    throw new Error('Empty Fiber RPC result');
  }
  return data.result;
}

export async function checkFiberNodeStatus(): Promise<{ connected: boolean; rpcUrl: string; nodeId?: string }> {
  try {
    const info = await callFiberRpc<{ node_id?: string }>('node_info', []);
    return { connected: true, rpcUrl: FIBER_RPC_URL, nodeId: info?.node_id };
  } catch {
    return { connected: false, rpcUrl: FIBER_RPC_URL };
  }
}

export async function createCkbMatchEntry(amountCkb: number, _description: string): Promise<FiberEntryResponse> {
  const paymentHash = `0x${crypto.randomBytes(32).toString('hex')}`;
  const expiresAt = Date.now() + 10 * 60 * 1000;
  const ticket = `fiber:pay?asset=CKB&amount=${amountCkb}&ref=${paymentHash.slice(2, 18)}`;

  simulatedEntries.set(paymentHash, { paymentHash, amountCkb, paid: false, expiresAt });
  const status = await checkFiberNodeStatus();

  return {
    ticket,
    paymentHash,
    amountCkb,
    simulated: !status.connected,
    expiresAt,
  };
}

export async function getEntryStatus(paymentHash: string): Promise<FiberSettlementStatus> {
  const sim = simulatedEntries.get(paymentHash);
  if (sim) {
    return { paid: sim.paid, simulated: true, paymentHash };
  }
  try {
    const inv = await callFiberRpc<{ status?: string }>('get_invoice', [{ payment_hash: paymentHash }]);
    return {
      paid: inv.status === 'Paid',
      simulated: false,
      paymentHash,
    };
  } catch {
    return { paid: false, simulated: false, paymentHash };
  }
}

export function markSimulatedEntryPaid(paymentHash: string): boolean {
  const sim = simulatedEntries.get(paymentHash);
  if (!sim) return false;
  sim.paid = true;
  return true;
}

export async function sendCkbPayout(
  _recipient: string,
): Promise<{ ok: boolean; simulated: boolean; txHash?: string; error?: string }> {
  return {
    ok: true,
    simulated: true,
    txHash: `0x${crypto.randomBytes(32).toString('hex')}`,
  };
}
