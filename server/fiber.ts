import type { FiberEntryResponse, FiberSettlementStatus } from '../src/shared/types';

const getFiberRpcUrl = () => process.env.FIBER_RPC_URL || 'http://127.0.0.1:8227';
const getDefaultRecipient = () => process.env.FIBER_PAYOUT_PUBKEY || '';
const getExplorerBase = () => process.env.CKB_EXPLORER_URL || 'https://pudge.explorer.nervos.org';

function ckbToHexShannons(amountCkb: number): string {
  if (!Number.isFinite(amountCkb) || amountCkb <= 0) {
    throw new Error('Invalid CKB amount');
  }
  const shannons = BigInt(Math.round(amountCkb * 100)) * 1_000_000n;
  return `0x${shannons.toString(16)}`;
}

export async function callFiberRpc<T>(method: string, params: unknown[], timeoutMs = 4000): Promise<T> {
  const res = await fetch(getFiberRpcUrl(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
    signal: AbortSignal.timeout(timeoutMs),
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
  const rpcUrl = getFiberRpcUrl();
  try {
    const info = await callFiberRpc<{ pubkey?: string; node_id?: string }>('node_info', []);
    return { connected: true, rpcUrl, nodeId: info?.pubkey || info?.node_id };
  } catch {
    return { connected: false, rpcUrl };
  }
}

export async function getActiveChannelExplorerUrl(): Promise<string | undefined> {
  try {
    const data = await callFiberRpc<{ channels?: Array<{ channel_outpoint?: string }> }>('list_channels', [{}]);
    const outpoint = data.channels?.[0]?.channel_outpoint;
    if (outpoint && outpoint.startsWith('0x') && outpoint.length >= 66) {
      const fundingTxHash = outpoint.slice(0, 66);
      return `${getExplorerBase()}/transaction/${fundingTxHash}`;
    }
  } catch {
  }
  return undefined;
}

export async function createCkbMatchEntry(amountCkb: number, description: string): Promise<FiberEntryResponse> {
  const expiresAt = Date.now() + 10 * 60 * 1000;
  const inv = await callFiberRpc<{ invoice_address?: string; invoice?: { data?: { payment_hash?: string } } }>(
    'new_invoice',
    [
      {
        amount: ckbToHexShannons(amountCkb),
        currency: process.env.FIBER_CURRENCY || 'Fibt',
        description,
        expiry: '0x258',
      },
    ],
  );

  const paymentHash = inv.invoice?.data?.payment_hash;
  if (!inv.invoice_address || !paymentHash) {
    throw new Error('Fiber new_invoice returned incomplete invoice');
  }

  return {
    ticket: inv.invoice_address,
    paymentHash,
    amountCkb,
    expiresAt,
  };
}

export async function getEntryStatus(paymentHash: string): Promise<FiberSettlementStatus> {
  const inv = await callFiberRpc<{ status?: string }>('get_invoice', [{ payment_hash: paymentHash }]);
  return {
    paid: inv.status === 'Paid',
    paymentHash,
  };
}

export async function sendCkbPayout(
  recipient: string,
  amountCkb = 5,
): Promise<{ ok: boolean; paymentHash?: string; explorerUrl?: string; error?: string }> {
  const target = (recipient || getDefaultRecipient()).trim();
  if (!target) {
    return { ok: false, error: 'Missing Fiber payout pubkey or invoice' };
  }

  try {
    const isInvoice = /^fib[tb]1/i.test(target);
    if (isInvoice) {
      try {
        const parsed = await callFiberRpc<{ invoice?: { amount?: string } }>('parse_invoice', [{ invoice: target }], 4000);
        const invAmountHex = parsed?.invoice?.amount;
        if (invAmountHex) {
          const invShannons = BigInt(invAmountHex);
          const expectedShannons = BigInt(Math.round(amountCkb * 100)) * 1_000_000n;
          if (invShannons !== expectedShannons) {
            return {
              ok: false,
              error: `Invoice amount (${Number(invShannons) / 1e8} CKB) does not match requested cashout (${amountCkb} CKB)`,
            };
          }
        }
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Invalid Fiber invoice',
        };
      }
    }
    const params = isInvoice
      ? [{ invoice: target }]
      : [{ target_pubkey: target, amount: ckbToHexShannons(amountCkb), keysend: true }];
    const res = await callFiberRpc<{ payment_hash?: string; status?: string; failed_error?: string }>(
      'send_payment',
      params,
      15000,
    );
    if (res.status === 'Failed' || res.failed_error) {
      return {
        ok: false,
        error: res.failed_error || 'Fiber send_payment failed',
      };
    }
    const explorerUrl = (await getActiveChannelExplorerUrl()) || `${getExplorerBase()}/`;
    return {
      ok: true,
      paymentHash: res.payment_hash,
      explorerUrl,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Fiber send_payment failed',
    };
  }
}
