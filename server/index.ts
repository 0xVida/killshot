import http from 'node:http';
import cors from 'cors';
import express from 'express';
import { WebSocketServer } from 'ws';
import { ArenaRoom } from './arena';
import {
  checkFiberNodeStatus,
  createCkbMatchEntry,
  getEntryStatus,
  markSimulatedEntryPaid,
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
  const amountCkb = Number(req.body?.amountCkb || STAKE_CKB);
  const playerName = String(req.body?.playerName || 'Ghost');
  const entry = await createCkbMatchEntry(amountCkb, `KILLSHOT Match Entry (${playerName})`);
  res.json(entry);
});

app.get('/api/fiber/entry/:paymentHash', async (req, res) => {
  const status = await getEntryStatus(req.params.paymentHash);
  res.json(status);
});

app.post('/api/fiber/simulate-pay', (req, res) => {
  const paymentHash = String(req.body?.paymentHash || '');
  const ok = markSimulatedEntryPaid(paymentHash);
  res.json({ ok, paymentHash });
});

app.post('/api/fiber/payout', async (req, res) => {
  const recipient = String(req.body?.recipient || '');
  const result = await sendCkbPayout(recipient);
  res.json(result);
});

wss.on('connection', (ws) => {
  let playerId: string | null = null;

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString()) as ClientMessage;
      if (msg.type === 'join' && !playerId) {
        playerId = room.addClient(ws, msg.name, msg.mode);
      } else if (playerId) {
        room.handleMessage(playerId, msg);
      }
    } catch {
      // Ignore malformed client packets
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
