import crypto from 'node:crypto';
import type { SuiEntryResponse, SuiSettlementStatus } from '../src/shared/types';

const SUI_RPC_URL = process.env.SUI_RPC_URL || 'https://fullnode.mainnet.sui.io:443';
const LOFI_COIN_TYPE =
  process.env.LOFI_COIN_TYPE ||
  '0xf22da9a24ad027cccb5f2d496cbe91de953d5b51135d8ec9931103c7a77288c7::lofi::LOFI';

interface SimulatedEntry {
  paymentHash: string;
  amountLofi: number;
  paid: boolean;
  expiresAt: number;
}

const simulatedEntries = new Map<string, SimulatedEntry>();

async function callSuiRpc<T>(method: string, params: unknown[]): Promise<T> {
  const res = await fetch(SUI_RPC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
    signal: AbortSignal.timeout(3500),
  });
  if (!res.ok) {
    throw new Error(`Sui RPC HTTP ${res.status}`);
  }
  const data = (await res.json()) as { result?: T; error?: { message: string } };
  if (data.error) {
    throw new Error(data.error.message);
  }
  if (data.result === undefined) {
    throw new Error('Empty Sui RPC result');
  }
  return data.result;
}

export async function checkSuiNodeStatus(): Promise<{ connected: boolean; rpcUrl: string; chainId?: string }> {
  try {
    const chainId = await callSuiRpc<string>('sui_getChainIdentifier', []);
    return { connected: true, rpcUrl: SUI_RPC_URL, chainId };
  } catch {
    return { connected: false, rpcUrl: SUI_RPC_URL };
  }
}

export async function createLofiMatchEntry(amountLofi: number, _description: string): Promise<SuiEntryResponse> {
  const paymentHash = `0x${crypto.randomBytes(32).toString('hex')}`;
  const expiresAt = Date.now() + 10 * 60 * 1000;
  const ticket = `sui:pay?coin=${LOFI_COIN_TYPE}&amount=${amountLofi}&ref=${paymentHash.slice(2, 18)}`;

  simulatedEntries.set(paymentHash, { paymentHash, amountLofi, paid: false, expiresAt });
  const status = await checkSuiNodeStatus();

  return {
    ticket,
    paymentHash,
    amountLofi,
    simulated: !status.connected,
    expiresAt,
  };
}

export async function getEntryStatus(paymentHash: string): Promise<SuiSettlementStatus> {
  const sim = simulatedEntries.get(paymentHash);
  if (sim) {
    return { paid: sim.paid, simulated: true, paymentHash };
  }
  try {
    const tx = await callSuiRpc<{ effects?: { status?: { status?: string } } }>('sui_getTransactionBlock', [
      paymentHash,
      { showEffects: true },
    ]);
    return {
      paid: tx.effects?.status?.status === 'success',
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

export async function sendSuiLofiPayout(
  recipient: string,
): Promise<{ ok: boolean; simulated: boolean; txHash?: string; error?: string }> {
  const clean = recipient.trim();
  if (!clean || !clean.startsWith('0x') || clean.length < 42) {
    return {
      ok: true,
      simulated: true,
      txHash: `0x${crypto.randomBytes(32).toString('hex')}`,
    };
  }

  // Return demo settlement receipt when no server signer is configured
  return {
    ok: true,
    simulated: true,
    txHash: `0x${crypto.randomBytes(32).toString('hex')}`,
  };
}
