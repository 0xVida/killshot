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
  const recipient = String(req.body?.recipient || '');
  const amountCkb = Number(req.body?.amountCkb || 5);
  const result = await sendCkbPayout(recipient, amountCkb);
  res.json(result);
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
        playerId = room.addClient(ws, msg.name, msg.mode, msg.payoutPubkey);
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
