import crypto from 'node:crypto';
import type { WebSocket } from 'ws';
import { ARENA_BOXES, ARENA_HALF_SIZE, PLAYER_EYE_HEIGHT, SPAWN_POINTS, intersectRayBox } from '../src/shared/map';
import { WEAPONS } from '../src/shared/weapons';
import type {
  ClientMessage,
  KillFeedEvent,
  MatchMode,
  MatchSnapshot,
  PlayerState,
  ServerMessage,
  Vec3,
  WeaponId,
} from '../src/shared/types';

const MATCH_DURATION_SEC = 180;
const STAKE_LOFI = Number(process.env.MATCH_STAKE_LOFI || 50);
const KILL_BOUNTY_LOFI = Number(process.env.KILL_BOUNTY_LOFI || 5);
const TARGET_BOT_COUNT = 0;

interface InternalPlayer extends PlayerState {
  ws?: WebSocket;
  lastShotAt: number;
  respawnAt: number;
  botTargetYaw: number;
  botNextTurnAt: number;
}

export class ArenaRoom {
  private matchId = crypto.randomUUID().slice(0, 8);
  private mode: MatchMode = 'free';
  private timeRemainingSec = MATCH_DURATION_SEC;
  private potLofi = 0;
  private players = new Map<string, InternalPlayer>();
  private tickInterval?: NodeJS.Timeout;
  private secondInterval?: NodeJS.Timeout;

  constructor() {
    this.syncBots();
    this.tickInterval = setInterval(() => this.tick(), 50);
    this.secondInterval = setInterval(() => this.onSecond(), 1000);
  }

  public dispose() {
    if (this.tickInterval) clearInterval(this.tickInterval);
    if (this.secondInterval) clearInterval(this.secondInterval);
  }

  public addClient(ws: WebSocket, name: string, mode: MatchMode): string {
    const id = `p_${crypto.randomUUID().slice(0, 6)}`;
    const spawn = this.pickSpawn();
    if (mode === 'staked') {
      this.mode = 'staked';
      this.potLofi += STAKE_LOFI;
    }

    const player: InternalPlayer = {
      id,
      name: name.trim().slice(0, 18) || 'Operator',
      isBot: false,
      position: { ...spawn },
      yaw: 0,
      pitch: 0,
      hp: 100,
      maxHp: 100,
      kills: 0,
      deaths: 0,
      streak: 0,
      bountyLofi: 0,
      weapon: 'ar',
      alive: true,
      ws,
      lastShotAt: 0,
      respawnAt: 0,
      botTargetYaw: 0,
      botNextTurnAt: 0,
    };

    this.players.set(id, player);
    this.syncBots();

    this.send(ws, { type: 'welcome', playerId: id, matchId: this.matchId, mode: this.mode });
    this.broadcastSnapshot();
    return id;
  }

  public removeClient(playerId: string) {
    this.players.delete(playerId);
    this.syncBots();
    this.broadcastSnapshot();
  }

  public handleMessage(playerId: string, msg: ClientMessage) {
    const player = this.players.get(playerId);
    if (!player) return;

    if (msg.type === 'state') {
      if (!player.alive) return;
      if (!Number.isFinite(msg.position.x) || !Number.isFinite(msg.position.y) || !Number.isFinite(msg.position.z)) {
        return;
      }
      player.position = {
        x: Math.max(-ARENA_HALF_SIZE + 0.6, Math.min(ARENA_HALF_SIZE - 0.6, msg.position.x)),
        y: Math.max(0, Math.min(4, msg.position.y)),
        z: Math.max(-ARENA_HALF_SIZE + 0.6, Math.min(ARENA_HALF_SIZE - 0.6, msg.position.z)),
      };
      player.yaw = Number.isFinite(msg.yaw) ? msg.yaw : player.yaw;
      player.pitch = Number.isFinite(msg.pitch) ? msg.pitch : player.pitch;
      player.weapon = msg.weapon in WEAPONS ? msg.weapon : player.weapon;
    } else if (msg.type === 'shoot') {
      if (msg.weapon in WEAPONS) {
        this.processShot(player, msg.origin, msg.direction, msg.weapon);
      }
    } else if (msg.type === 'respawn') {
      if (!player.alive && Date.now() >= player.respawnAt) {
        this.respawnPlayer(player);
      }
    }
  }

  private syncBots() {
    const bots = Array.from(this.players.values()).filter((p) => p.isBot);
    const botNames = ['Ghost-AI', 'Soap-Bot', 'Price-Unit'];

    while (bots.length < TARGET_BOT_COUNT) {
      const idx = bots.length;
      const id = `bot_${idx + 1}`;
      const spawn = SPAWN_POINTS[(idx + 1) % SPAWN_POINTS.length];
      const bot: InternalPlayer = {
        id,
        name: botNames[idx % botNames.length],
        isBot: true,
        position: { ...spawn },
        yaw: Math.random() * Math.PI * 2,
        pitch: 0,
        hp: 100,
        maxHp: 100,
        kills: 0,
        deaths: 0,
        streak: 0,
        bountyLofi: 0,
        weapon: 'ar',
        alive: true,
        lastShotAt: 0,
        respawnAt: 0,
        botTargetYaw: Math.random() * Math.PI * 2,
        botNextTurnAt: Date.now() + 1500,
      };
      this.players.set(id, bot);
      bots.push(bot);
    }
  }

  private tick() {
    const now = Date.now();
    const humans = Array.from(this.players.values()).filter((p) => !p.isBot && p.alive);

    for (const p of this.players.values()) {
      if (!p.alive && now >= p.respawnAt) {
        this.respawnPlayer(p);
        continue;
      }
      if (!p.isBot || !p.alive) continue;

      // Tactical bot patrol + flank engagement
      const nearest = this.findNearestTarget(p, humans);
      let moveAngle = p.yaw;
      if (nearest && nearest.dist < 25) {
        const dx = nearest.player.position.x - p.position.x;
        const dz = nearest.player.position.z - p.position.z;
        p.yaw = Math.atan2(-dx, -dz);

        if (now > p.botNextTurnAt) {
          p.botTargetYaw = Math.random() > 0.5 ? 1 : -1;
          p.botNextTurnAt = now + 3000 + Math.random() * 2500;
        }
        const strafeSign = p.botTargetYaw >= 0 ? 1 : -1;
        moveAngle = nearest.dist < 8 ? p.yaw + (Math.PI / 2) * strafeSign : p.yaw + (Math.PI / 6) * strafeSign;

        if (now - p.lastShotAt > 680) {
          const origin: Vec3 = {
            x: p.position.x,
            y: p.position.y + PLAYER_EYE_HEIGHT,
            z: p.position.z,
          };
          const dir = this.normalize({
            x: dx + (Math.random() - 0.5) * 1.5,
            y: nearest.player.position.y + PLAYER_EYE_HEIGHT - origin.y + (Math.random() - 0.5) * 0.65,
            z: dz + (Math.random() - 0.5) * 1.5,
          });
          this.processShot(p, origin, dir, 'ar');
        }
      } else {
        if (now > p.botNextTurnAt) {
          p.botTargetYaw = p.yaw + (Math.random() - 0.5) * Math.PI;
          p.botNextTurnAt = now + 1500 + Math.random() * 2000;
        }
        p.yaw += (p.botTargetYaw - p.yaw) * 0.1;
        moveAngle = p.yaw;
      }

      const speed = 0.14;
      const nx = p.position.x - Math.sin(moveAngle) * speed;
      const nz = p.position.z - Math.cos(moveAngle) * speed;
      if (!this.collidesWithArena(nx, nz, p.id)) {
        p.position.x = nx;
        p.position.z = nz;
      } else {
        p.botTargetYaw = p.yaw + Math.PI * 0.75;
      }
    }

    this.broadcastSnapshot();
  }

  private onSecond() {
    this.timeRemainingSec -= 1;
    if (this.timeRemainingSec <= 0) {
      this.endMatch();
    }
  }

  private endMatch() {
    const leaderboard = this.getPublicPlayers().sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
    const winner = leaderboard[0];
    const payoutLofi = this.mode === 'staked' ? Math.max(this.potLofi, STAKE_LOFI) : 0;

    if (winner) {
      this.broadcast({
        type: 'match_end',
        winnerId: winner.id,
        winnerName: winner.name,
        payoutLofi,
        leaderboard,
      });
    }

    this.matchId = crypto.randomUUID().slice(0, 8);
    this.timeRemainingSec = MATCH_DURATION_SEC;
    this.potLofi = this.mode === 'staked' ? STAKE_LOFI : 0;
    for (const p of this.players.values()) {
      p.kills = 0;
      p.deaths = 0;
      p.streak = 0;
      p.bountyLofi = 0;
      this.respawnPlayer(p);
    }
  }

  private processShot(shooter: InternalPlayer, origin: Vec3, rawDir: Vec3, weapon: WeaponId) {
    if (!shooter.alive) return;
    const now = Date.now();
    const spec = WEAPONS[weapon];
    if (now - shooter.lastShotAt < spec.fireRateMs * 0.75) return;
    shooter.lastShotAt = now;

    const dir = this.normalize(rawDir);

    let maxDist = spec.range;
    for (const box of ARENA_BOXES) {
      const d = intersectRayBox(origin, dir, box, maxDist);
      if (d !== null && d < maxDist) {
        maxDist = d;
      }
    }

    let hitPlayer: InternalPlayer | null = null;
    let hitDist = maxDist;
    let headshot = false;

    for (const target of this.players.values()) {
      if (target.id === shooter.id || !target.alive) continue;
      const result = this.intersectRayPlayer(origin, dir, target.position, hitDist);
      if (result && result.dist < hitDist) {
        hitDist = result.dist;
        hitPlayer = target;
        headshot = result.headshot;
      }
    }

    const end: Vec3 = {
      x: origin.x + dir.x * hitDist,
      y: origin.y + dir.y * hitDist,
      z: origin.z + dir.z * hitDist,
    };

    this.broadcast({ type: 'shot_fx', shooterId: shooter.id, origin, end, weapon });

    if (hitPlayer) {
      // Temporary testing god-mode: human players don't take damage
      if (!hitPlayer.isBot) return;

      const damage = Math.round(spec.damage * (headshot ? spec.headshotMultiplier : 1));
      hitPlayer.hp = Math.max(0, hitPlayer.hp - damage);
      const killed = hitPlayer.hp === 0;

      if (killed) {
        hitPlayer.alive = false;
        hitPlayer.deaths += 1;
        hitPlayer.streak = 0;
        hitPlayer.respawnAt = now + 3000;

        shooter.kills += 1;
        shooter.streak += 1;
        shooter.bountyLofi += KILL_BOUNTY_LOFI;
        this.potLofi += KILL_BOUNTY_LOFI;

        const event: KillFeedEvent = {
          id: crypto.randomUUID().slice(0, 8),
          killerId: shooter.id,
          killerName: shooter.name,
          victimId: hitPlayer.id,
          victimName: hitPlayer.name,
          weapon,
          headshot,
          bountyLofi: KILL_BOUNTY_LOFI,
          timestamp: now,
        };
        this.broadcast({ type: 'kill_feed', event });
      }

      this.broadcast({
        type: 'hit',
        targetId: hitPlayer.id,
        damage,
        headshot,
        killed,
        killerId: shooter.id,
      });
    }
  }

  private intersectRayPlayer(
    origin: Vec3,
    dir: Vec3,
    pos: Vec3,
    maxDist: number,
  ): { dist: number; headshot: boolean } | null {
    const headDist = intersectRayBox(
      origin,
      dir,
      { id: 'head', x: pos.x, y: pos.y + 1.6, z: pos.z, w: 0.45, h: 0.42, d: 0.45, color: '' },
      maxDist,
    );
    const bodyDist = intersectRayBox(
      origin,
      dir,
      { id: 'body', x: pos.x, y: pos.y + 0.75, z: pos.z, w: 0.82, h: 1.38, d: 0.82, color: '' },
      maxDist,
    );

    if (headDist !== null && (bodyDist === null || headDist <= bodyDist)) {
      return { dist: headDist, headshot: true };
    }
    if (bodyDist !== null) {
      return { dist: bodyDist, headshot: false };
    }
    return null;
  }

  private collidesWithArena(x: number, z: number, excludeId?: string): boolean {
    if (Math.abs(x) > ARENA_HALF_SIZE - 1 || Math.abs(z) > ARENA_HALF_SIZE - 1) return true;
    for (const b of ARENA_BOXES) {
      const halfW = b.w / 2 + 0.6;
      const halfD = b.d / 2 + 0.6;
      if (Math.abs(x - b.x) < halfW && Math.abs(z - b.z) < halfD) return true;
    }
    for (const other of this.players.values()) {
      if (other.id === excludeId || !other.alive) continue;
      if (Math.hypot(x - other.position.x, z - other.position.z) < 0.95) return true;
    }
    return false;
  }

  private findNearestTarget(
    from: InternalPlayer,
    candidates: InternalPlayer[],
  ): { player: InternalPlayer; dist: number } | null {
    let best: { player: InternalPlayer; dist: number } | null = null;
    for (const c of candidates) {
      const dist = Math.hypot(c.position.x - from.position.x, c.position.z - from.position.z);
      if (!best || dist < best.dist) {
        best = { player: c, dist };
      }
    }
    return best;
  }

  private respawnPlayer(p: InternalPlayer) {
    p.position = { ...this.pickSpawn() };
    p.hp = p.maxHp;
    p.alive = true;
  }

  private pickSpawn(): Vec3 {
    return SPAWN_POINTS[Math.floor(Math.random() * SPAWN_POINTS.length)];
  }

  private normalize(v: Vec3): Vec3 {
    const len = Math.hypot(v.x, v.y, v.z) || 1;
    return { x: v.x / len, y: v.y / len, z: v.z / len };
  }

  private getPublicPlayers(): PlayerState[] {
    return Array.from(this.players.values()).map(
      ({ ws: _ws, lastShotAt: _l, respawnAt: _r, botTargetYaw: _y, botNextTurnAt: _n, ...rest }) => rest,
    );
  }

  private broadcastSnapshot() {
    const snapshot: MatchSnapshot = {
      matchId: this.matchId,
      mode: this.mode,
      timeRemainingSec: this.timeRemainingSec,
      potLofi: this.potLofi,
      players: this.getPublicPlayers(),
    };
    this.broadcast({ type: 'snapshot', snapshot });
  }

  private send(ws: WebSocket, msg: ServerMessage) {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }

  private broadcast(msg: ServerMessage) {
    const payload = JSON.stringify(msg);
    for (const p of this.players.values()) {
      if (p.ws && p.ws.readyState === p.ws.OPEN) {
        p.ws.send(payload);
      }
    }
  }
}
