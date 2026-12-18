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
import { checkFiberNodeStatus, sendCkbPayout } from './fiber';
import {
  cashOutWallet,
  checkFiberDeposit,
  checkL1DepositBalance,
  createFiberDeposit,
  getPoolsSummary,
  getWalletOverview,
  requestUserAirdrop,
  restoreWalletByCode,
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

const errMsg = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

app.get('/api/health', async (_req, res) => {
  const fiber = await checkFiberNodeStatus();
  res.json({ ok: true, fiber, stakeCkb: STAKE_CKB });
});

app.post('/api/fiber/payout', async (req, res) => {
  const adminKey = process.env.ADMIN_API_KEY;
  if (!adminKey || req.headers['x-admin-key'] !== adminKey) {
    res.status(403).json({ ok: false, error: 'forbidden' });
    return;
  }
  const result = await sendCkbPayout(String(req.body?.recipient || ''), Number(req.body?.amountCkb || 5));
  res.json(result);
});

app.get('/api/wallet/:walletId', async (req, res) => {
  try {
    res.json(await getWalletOverview(req.params.walletId));
  } catch (err) {
    res.status(500).json({ error: errMsg(err, 'wallet lookup failed') });
  }
});

app.post('/api/wallet/deposit', async (req, res) => {
  try {
    const walletId = String(req.body?.walletId || 'default');
    const amountCkb = Number(req.body?.amountCkb || STAKE_CKB);
    res.json(await createFiberDeposit(walletId, amountCkb));
  } catch (err) {
    res.status(502).json({ error: errMsg(err, 'deposit invoice failed') });
  }
});

app.get('/api/wallet/deposit/:paymentHash', async (req, res) => {
  try {
    res.json(await checkFiberDeposit(req.params.paymentHash));
  } catch (err) {
    res.status(502).json({ paid: false, status: 'Error', error: errMsg(err, 'deposit check failed') });
  }
});

app.post('/api/wallet/check-deposit', async (req, res) => {
  try {
    const result = await checkL1DepositBalance(String(req.body?.walletId || 'default'));
    res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: errMsg(err, 'deposit check failed') });
  }
});

app.post('/api/wallet/cashout', async (req, res) => {
  try {
    const result = await cashOutWallet(
      String(req.body?.walletId || 'default'),
      String(req.body?.destination || ''),
      Number(req.body?.amountCkb || 0),
    );
    res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: errMsg(err, 'cashout failed') });
  }
});

app.post('/api/wallet/airdrop', (req, res) => {
  try {
    const result = requestUserAirdrop(String(req.body?.walletId || 'default'), STAKE_CKB);
    res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: errMsg(err, 'airdrop failed') });
  }
});

app.post('/api/wallet/restore', async (req, res) => {
  try {
    const result = await restoreWalletByCode(String(req.body?.code || ''));
    res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    res.status(500).json({ ok: false, error: errMsg(err, 'restore failed') });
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
        playerId = room.addClient(ws, msg.name, msg.mode, msg.walletId);
      } else if (playerId) {
        room.handleMessage(playerId, msg);
      }
    } catch {
    }
  });

  ws.on('close', () => {
    if (playerId) room.removeClient(playerId);
  });
});

function shutdown() {
  room.refundAllStakes();
  room.dispose();
  wss.close();
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(PORT, () => {
  console.log(`[KILLSHOT] Server listening on http://localhost:${PORT}`);
});
