const getFiberRpcUrl = () => process.env.FIBER_RPC_URL || 'http://127.0.0.1:8227';
const getExplorerBase = () => process.env.CKB_EXPLORER_URL || 'https://pudge.explorer.nervos.org';

function ckbToShannons(amountCkb: number): bigint {
  if (!Number.isFinite(amountCkb) || amountCkb <= 0) {
    throw new Error('Invalid CKB amount');
  }
  return BigInt(Math.round(amountCkb * 100)) * 1_000_000n;
}

export async function callFiberRpc<T>(method: string, params: unknown[], timeoutMs = 4000): Promise<T> {
  const res = await fetch(getFiberRpcUrl(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`Fiber RPC HTTP ${res.status}`);
  const data = (await res.json()) as { result?: T; error?: { message: string } };
  if (data.error) throw new Error(data.error.message);
  if (data.result === undefined) throw new Error('Empty Fiber RPC result');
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
    if (outpoint?.startsWith('0x') && outpoint.length >= 66) {
      return `${getExplorerBase()}/transaction/${outpoint.slice(0, 66)}`;
    }
  } catch {
    // node offline or no channels open
  }
  return undefined;
}

export async function sendCkbPayout(
  recipient: string,
  amountCkb = 5,
): Promise<{ ok: boolean; paymentHash?: string; explorerUrl?: string; error?: string }> {
  const target = recipient.trim();
  if (!target) return { ok: false, error: 'Missing Fiber pubkey or invoice' };

  try {
    const isInvoice = /^fib[tb]1/i.test(target);
    if (isInvoice) {
      const parsed = await callFiberRpc<{ invoice?: { amount?: string } }>('parse_invoice', [{ invoice: target }], 4000);
      const invHex = parsed?.invoice?.amount;
      if (invHex && BigInt(invHex) !== ckbToShannons(amountCkb)) {
        return {
          ok: false,
          error: `Invoice amount (${Number(BigInt(invHex)) / 1e8} CKB) does not match ${amountCkb} CKB`,
        };
      }
    }

    const params = isInvoice
      ? [{ invoice: target }]
      : [{ target_pubkey: target, amount: `0x${ckbToShannons(amountCkb).toString(16)}`, keysend: true }];

    const res = await callFiberRpc<{ payment_hash?: string; status?: string; failed_error?: string }>(
      'send_payment',
      params,
      15000,
    );
    if (res.status === 'Failed' || res.failed_error) {
      throw new Error(res.failed_error || 'Fiber payment failed');
    }

    const explorerUrl = (await getActiveChannelExplorerUrl()) || `${getExplorerBase()}/`;
    return { ok: true, paymentHash: res.payment_hash, explorerUrl };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Fiber payment failed' };
  }
}
