import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
try {
  process.loadEnvFile();
} catch {
}
import cors from 'cors';
import express from 'express';
import { WebSocketServer } from 'ws';
import { ArenaRoom } from './arena';
import {
  checkFiberNodeStatus,
  createCkbMatchEntry,
  getEntryStatus,
  sendCkbPayout,
} from './fiber';
import {
  cashOutWallet,
  checkFiberDeposit,
  createFiberDeposit,
  getPoolsSummary,
  getWalletOverview,
  requestUserAirdrop,
  verifyL1TxDeposit,
} from './wallet';
import type { ClientMessage } from '../src/shared/types';

const PORT = Number(process.env.PORT || 8080);
const STAKE_CKB = Number(process.env.MATCH_STAKE_CKB || 50);

const app = express();
app.use(cors());
app.use(express.json());

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
const room = new ArenaRoom();

app.get('/api/health', async (_req, res) => {
  const fiber = await checkFiberNodeStatus();
  res.json({ ok: true, fiber, stakeCkb: STAKE_CKB });
});

app.post('/api/fiber/entry', async (req, res) => {
  try {
    const amountCkb = Number(req.body?.amountCkb || STAKE_CKB);
    const playerName = String(req.body?.playerName || 'Ghost');
    const entry = await createCkbMatchEntry(amountCkb, `KILLSHOT Match Entry (${playerName})`);
    res.json(entry);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Fiber invoice error' });
  }
});

app.get('/api/fiber/entry/:paymentHash', async (req, res) => {
  try {
    const status = await getEntryStatus(req.params.paymentHash);
    res.json(status);
  } catch (err) {
    res.status(502).json({ paid: false, paymentHash: req.params.paymentHash, error: err instanceof Error ? err.message : 'Fiber invoice lookup error' });
  }
});

app.post('/api/fiber/payout', async (req, res) => {
  const adminKey = process.env.ADMIN_API_KEY;
  if (!adminKey || req.headers['x-admin-key'] !== adminKey) {
    res.status(403).json({ ok: false, error: 'forbidden' });
    return;
  }
  const recipient = String(req.body?.recipient || '');
  const amountCkb = Number(req.body?.amountCkb || 5);
  const result = await sendCkbPayout(recipient, amountCkb);
  res.json(result);
});

app.get('/api/wallet/:walletId', async (req, res) => {
  try {
    const overview = await getWalletOverview(req.params.walletId);
    res.json(overview);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'wallet lookup failed' });
  }
});

app.post('/api/wallet/deposit', async (req, res) => {
  try {
    const walletId = String(req.body?.walletId || 'default');
    const amountCkb = Number(req.body?.amountCkb || STAKE_CKB);
    const deposit = await createFiberDeposit(walletId, amountCkb);
    res.json(deposit);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'deposit invoice failed' });
  }
});

app.get('/api/wallet/deposit/:paymentHash', async (req, res) => {
  try {
    const status = await checkFiberDeposit(req.params.paymentHash);
    res.json(status);
  } catch (err) {
    res.status(502).json({ paid: false, status: 'Error', error: err instanceof Error ? err.message : 'deposit check failed' });
  }
});

app.post('/api/wallet/claim-tx', async (req, res) => {
  try {
    const walletId = String(req.body?.walletId || 'default');
    const txHash = String(req.body?.txHash || '');
    const result = await verifyL1TxDeposit(walletId, txHash);
    res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'tx claim failed' });
  }
});

app.post('/api/wallet/cashout', async (req, res) => {
  try {
    const walletId = String(req.body?.walletId || 'default');
    const destination = String(req.body?.destination || '');
    const amountCkb = Number(req.body?.amountCkb || 0);
    const result = await cashOutWallet(walletId, destination, amountCkb);
    res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'cashout failed' });
  }
});

app.post('/api/wallet/airdrop', (req, res) => {
  try {
    const walletId = String(req.body?.walletId || 'default');
    const result = requestUserAirdrop(walletId, STAKE_CKB);
    res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'airdrop failed' });
  }
});

app.get('/api/pools', (_req, res) => {
  res.json(getPoolsSummary());
});

const distDir = path.resolve(process.cwd(), 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

wss.on('connection', (ws) => {
  let playerId: string | null = null;

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString()) as ClientMessage;
      if (msg.type === 'join' && !playerId) {
        playerId = room.addClient(ws, msg.name, msg.mode, msg.payoutPubkey, msg.walletId);
      } else if (playerId) {
        room.handleMessage(playerId, msg);
      }
    } catch {
    }
  });

  ws.on('close', () => {
    if (playerId) {
      room.removeClient(playerId);
    }
  });
});

function shutdown() {
  room.dispose();
  wss.close();
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(PORT, () => {
  console.log(`[KILLSHOT] Server listening on http://localhost:${PORT}`);
});
