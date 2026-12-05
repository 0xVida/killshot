import http from 'node:http';
import cors from 'cors';
import express from 'express';
import { WebSocketServer } from 'ws';
import { ArenaRoom } from './arena';
import {
  checkSuiNodeStatus,
  createLofiMatchEntry,
  getEntryStatus,
  markSimulatedEntryPaid,
  sendSuiLofiPayout,
} from './sui';
import type { ClientMessage } from '../src/shared/types';

const PORT = Number(process.env.PORT || 8080);
const STAKE_LOFI = Number(process.env.MATCH_STAKE_LOFI || 50);

const app = express();
app.use(cors());
app.use(express.json());

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
const room = new ArenaRoom();

app.get('/api/health', async (_req, res) => {
  const sui = await checkSuiNodeStatus();
  res.json({ ok: true, sui, stakeLofi: STAKE_LOFI });
});

app.post('/api/sui/entry', async (req, res) => {
  const amountLofi = Number(req.body?.amountLofi || STAKE_LOFI);
  const playerName = String(req.body?.playerName || 'Yeti');
  const entry = await createLofiMatchEntry(amountLofi, `KILLSHOT x LOFI Match Entry (${playerName})`);
  res.json(entry);
});

app.get('/api/sui/entry/:paymentHash', async (req, res) => {
  const status = await getEntryStatus(req.params.paymentHash);
  res.json(status);
});

app.post('/api/sui/simulate-pay', (req, res) => {
  const paymentHash = String(req.body?.paymentHash || '');
  const ok = markSimulatedEntryPaid(paymentHash);
  res.json({ ok, paymentHash });
});

app.post('/api/sui/payout', async (req, res) => {
  const recipient = String(req.body?.recipient || '');
  const result = await sendSuiLofiPayout(recipient);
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
