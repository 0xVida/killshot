import crypto from 'node:crypto';
import { getActiveChannelExplorerUrl } from './fiber';
import { creditWallet, debitWallet, ensureBotFunded, getWalletRecord } from './wallet';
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
const STAKE_CKB = Number(process.env.MATCH_STAKE_CKB || 50);
const KILL_BOUNTY_CKB = Number(process.env.KILL_BOUNTY_CKB || 5);
const TARGET_BOT_COUNT = 4;
const RECONNECT_GRACE_MS = 60_000;

type BotPersonality = 'rusher' | 'flanker' | 'cover' | 'marksman';

const BOT_WAYPOINTS: Vec3[] = [
  { x: 0, y: 0, z: -26 },
  { x: -12, y: 0, z: -26 },
  { x: 12, y: 0, z: -26 },
  { x: -9, y: 0, z: -9 },
  { x: 9, y: 0, z: -9 },
  { x: 0, y: 0, z: 0 },
  { x: -11, y: 0, z: 9 },
  { x: 11, y: 0, z: 9 },
  { x: -24, y: 0, z: -12 },
  { x: 24, y: 0, z: -12 },
  { x: -24, y: 0, z: 12 },
  { x: 24, y: 0, z: 12 },
  { x: 0, y: 0, z: 26 },
  { x: -13, y: 0, z: 26 },
  { x: 13, y: 0, z: 26 },
  { x: 18, y: 0, z: 3 },
];

interface InternalPlayer extends PlayerState {
  ws?: WebSocket;
  lastShotAt: number;
  respawnAt: number;
  botTargetYaw: number;
  botNextTurnAt: number;
  botPersonality?: BotPersonality;
  botWaypoint?: Vec3;
  botBurstCount?: number;
  botPauseUntil?: number;
  botLastHitAt?: number;
  botSpottedAt?: number;
  botTargetId?: string;
  botMagAmmo?: number;
  botReloadUntil?: number;
  botCheckPos?: Vec3;
  botCheckAt?: number;
  lastDamageAt?: number;
  lastRegenAt?: number;
  walletId?: string;
  disconnectedAt?: number;
}

export class ArenaRoom {
  private matchId = crypto.randomUUID().slice(0, 8);
  private mode: MatchMode = 'free';
  private timeRemainingSec = MATCH_DURATION_SEC;
  private potCkb = 0;
  private players = new Map<string, InternalPlayer>();
  private tickInterval?: NodeJS.Timeout;
  private secondInterval?: NodeJS.Timeout;
  private endingMatch = false;

  constructor() {
    this.syncBots();
    this.tickInterval = setInterval(() => this.tick(), 50);
    this.secondInterval = setInterval(() => this.onSecond(), 1000);
  }

  public dispose() {
    if (this.tickInterval) clearInterval(this.tickInterval);
    if (this.secondInterval) clearInterval(this.secondInterval);
  }

  public refundAllStakes() {
    if (this.mode !== 'staked') return;
    for (const p of this.players.values()) {
      if ((p.stakeRemaining || 0) > 0 && p.walletId) {
        creditWallet(p.walletId, p.stakeRemaining!, 'refund', 'server_shutdown_refund', this.matchId);
        p.stakeRemaining = 0;
      }
    }
    this.potCkb = 0;
    this.mode = 'free';
  }

  public addClient(ws: WebSocket, name: string, mode: MatchMode, walletId?: string): string {
    const cleanWalletId = walletId?.trim() || undefined;
    if (cleanWalletId) {
      const existing = Array.from(this.players.values()).find(
        (p) => !p.isBot && p.walletId === cleanWalletId && p.disconnectedAt,
      );
      if (existing) {
        existing.ws = ws;
        existing.disconnectedAt = undefined;
        if (typeof name === 'string' && name.trim()) {
          existing.name = name.trim().slice(0, 18);
        }
        const walletBalanceCkb = getWalletRecord(cleanWalletId).balanceCkb;
        this.send(ws, {
          type: 'welcome',
          playerId: existing.id,
          matchId: this.matchId,
          mode: this.mode,
          rejoined: true,
          walletBalanceCkb,
        });
        this.broadcastSnapshot();
        return existing.id;
      }
    }

    const id = `p_${crypto.randomUUID().slice(0, 6)}`;
    const spawn = this.pickSpawn(id);
    let effectiveMode: MatchMode = 'free';
    let stakeRemaining = 0;
    if (mode === 'staked' && walletId && debitWallet(walletId, STAKE_CKB, 'match_entry', this.matchId).ok) {
      this.mode = 'staked';
      effectiveMode = 'staked';
      stakeRemaining = STAKE_CKB;
      this.potCkb += STAKE_CKB;
    }

    const safeName = typeof name === 'string' ? name.trim().slice(0, 18) : '';
    const player: InternalPlayer = {
      id,
      name: safeName || 'Operator',
      isBot: false,
      position: { ...spawn },
      yaw: Math.atan2(spawn.x, spawn.z),
      pitch: 0,
      hp: 100,
      maxHp: 100,
      kills: 0,
      deaths: 0,
      streak: 0,
      bountyCkb: 0,
      weapon: 'ar',
      alive: true,
      stakeRemaining,
      knockedOut: false,
      ws,
      walletId: walletId?.trim() || undefined,
      lastShotAt: 0,
      respawnAt: 0,
      botTargetYaw: 0,
      botNextTurnAt: 0,
    };

    this.players.set(id, player);
    if (this.mode === 'staked') {
      this.fundBotsForStakedMatch();
    }
    this.syncBots();

    const walletBalanceCkb = walletId ? getWalletRecord(walletId).balanceCkb : undefined;
    this.send(ws, {
      type: 'welcome',
      playerId: id,
      matchId: this.matchId,
      mode: effectiveMode,
      walletBalanceCkb,
    });
    this.broadcastSnapshot();
    return id;
  }

  public removeClient(playerId: string, forceLeave = false) {
    const p = this.players.get(playerId);
    if (!p) return;
    if (!forceLeave && this.mode === 'staked' && !p.isBot && p.walletId && (p.stakeRemaining || 0) > 0) {
      p.ws = undefined;
      p.disconnectedAt = Date.now();
      this.broadcastSnapshot();
      return;
    }
    if (this.mode === 'staked' && (p.stakeRemaining || 0) > 0 && p.walletId) {
      creditWallet(p.walletId, p.stakeRemaining!, 'refund', 'match_leave_refund', this.matchId);
      this.potCkb = Math.max(0, this.potCkb - p.stakeRemaining!);
    }
    this.players.delete(playerId);
    const hasHumans = Array.from(this.players.values()).some((pl) => !pl.isBot);
    if (!hasHumans && this.mode === 'staked') {
      void this.endMatch();
      return;
    }
    this.syncBots();
    this.broadcastSnapshot();
  }

  public handleMessage(playerId: string, msg: ClientMessage) {
    const player = this.players.get(playerId);
    if (!player) return;

    if (msg.type === 'state') {
      if (!player.alive || !msg.position || typeof msg.position !== 'object') return;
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
      if (!player.alive && !player.knockedOut && Date.now() >= player.respawnAt) {
        this.respawnPlayer(player);
      }
    } else if (msg.type === 'leave') {
      this.removeClient(playerId, true);
    }
  }

  private syncBots() {
    const bots = Array.from(this.players.values()).filter((p) => p.isBot);
    const botRoster: Array<{ name: string; personality: BotPersonality; weapon: WeaponId; skinIndex: number }> = [
      { name: 'Viper', personality: 'rusher', weapon: 'ar', skinIndex: 0 },
      { name: 'Reaper', personality: 'flanker', weapon: 'ar', skinIndex: 1 },
      { name: 'Kestrel', personality: 'cover', weapon: 'ar', skinIndex: 2 },
      { name: 'Nomad', personality: 'marksman', weapon: 'sniper', skinIndex: 3 },
    ];

    while (bots.length < TARGET_BOT_COUNT) {
      const idx = bots.length;
      const spec = botRoster[idx % botRoster.length];
      const id = `bot_${idx + 1}`;
      const spawn = this.pickSpawn(id);
      const botWalletId = `bot_${spec.name.toLowerCase()}`;
      let stakeRemaining = 0;
      let knockedOut = false;
      if (this.mode === 'staked') {
        const funded = ensureBotFunded(botWalletId, STAKE_CKB);
        if (funded.ok) {
          const debit = debitWallet(botWalletId, STAKE_CKB, 'match_entry', this.matchId);
          if (debit.ok) {
            stakeRemaining = STAKE_CKB;
            this.potCkb += STAKE_CKB;
          } else {
            knockedOut = true;
          }
        } else {
          knockedOut = true;
        }
      }
      const bot: InternalPlayer = {
        id,
        name: spec.name,
        isBot: true,
        walletId: botWalletId,
        position: { ...spawn },
        yaw: Math.atan2(spawn.x, spawn.z),
        pitch: 0,
        hp: 100,
        maxHp: 100,
        kills: 0,
        deaths: 0,
        streak: 0,
        bountyCkb: 0,
        weapon: spec.weapon,
        alive: !knockedOut,
        stakeRemaining,
        knockedOut,
        skinIndex: spec.skinIndex,
        lastShotAt: 0,
        respawnAt: 0,
        botTargetYaw: Math.random() * Math.PI * 2,
        botNextTurnAt: Date.now() + 1200,
        botPersonality: spec.personality,
        botWaypoint: BOT_WAYPOINTS[Math.floor(Math.random() * BOT_WAYPOINTS.length)],
        botBurstCount: 0,
        botPauseUntil: 0,
        botLastHitAt: 0,
        botSpottedAt: 0,
        botTargetId: undefined,
        botMagAmmo: WEAPONS[spec.weapon].maxAmmo,
        botReloadUntil: 0,
        botCheckPos: { ...spawn },
        botCheckAt: Date.now() + 500,
      };
      this.players.set(id, bot);
      bots.push(bot);
    }
  }

  private tick() {
    const now = Date.now();
    const alivePlayers = Array.from(this.players.values()).filter((p) => p.alive && !p.disconnectedAt);

    for (const p of this.players.values()) {
      if (!p.alive && !p.knockedOut && now >= p.respawnAt) {
        this.respawnPlayer(p);
        continue;
      }
      if (p.alive && p.hp < p.maxHp && now - (p.lastDamageAt || 0) >= 4000 && now - (p.lastRegenAt || 0) >= 100) {
        p.hp = Math.min(p.maxHp, p.hp + 1);
        p.lastRegenAt = now;
      }
      if (!p.isBot || !p.alive) continue;

      const others = alivePlayers.filter((o) => o.id !== p.id);
      const personality = p.botPersonality || 'flanker';
      const isMarksman = personality === 'marksman';
      const idealDist = personality === 'rusher' ? 7 : personality === 'flanker' ? 11 : personality === 'cover' ? 14 : 20;
      const recentlyHit = now - (p.botLastHitAt || 0) < 2500;

      let visibleTarget: { player: InternalPlayer; dist: number } | null = null;
      let nearestAny: { player: InternalPlayer; dist: number } | null = null;

      for (const other of others) {
        const dx = other.position.x - p.position.x;
        const dz = other.position.z - p.position.z;
        const dist = Math.hypot(dx, dz);
        if (!nearestAny || dist < nearestAny.dist) {
          nearestAny = { player: other, dist };
        }
        if (dist < 36) {
          const angleToTarget = Math.atan2(-dx, -dz);
          const angleDiff = Math.abs(((angleToTarget - p.yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
          const inFov = recentlyHit || dist < 6.5 || angleDiff < 1.22;
          if (inFov && this.hasLineOfSight(p.position, other.position)) {
            if (!visibleTarget || dist < visibleTarget.dist) {
              visibleTarget = { player: other, dist };
            }
          }
        }
      }

      const lowHp = p.hp <= (personality === 'cover' ? 50 : 35);

      let moveAngle = p.yaw;
      let speed = 0.14;

      if (lowHp && (visibleTarget || recentlyHit)) {
        p.stance = 'crouch';
        speed = 0.16;
        if (!p.botWaypoint || now > p.botNextTurnAt) {
          p.botWaypoint = this.pickCoverWaypoint(p.position, visibleTarget?.player.position || nearestAny?.player.position);
          p.botNextTurnAt = now + 2000;
        }
        moveAngle = Math.atan2(-(p.botWaypoint.x - p.position.x), -(p.botWaypoint.z - p.position.z));
        p.yaw = this.lerpAngle(p.yaw, moveAngle, 0.16);
      } else if (visibleTarget) {
        p.stance =
          p.botReloadUntil && now < p.botReloadUntil
            ? 'reload'
            : personality === 'marksman' || personality === 'cover'
              ? 'crouch'
              : 'stand';
        if (p.botTargetId !== visibleTarget.player.id) {
          p.botTargetId = visibleTarget.player.id;
          p.botSpottedAt = now + 280 + Math.random() * 170;
        }

        const dx = visibleTarget.player.position.x - p.position.x;
        const dz = visibleTarget.player.position.z - p.position.z;
        const aimYaw = Math.atan2(-dx, -dz);
        p.yaw = this.lerpAngle(p.yaw, aimYaw, isMarksman ? 0.14 : 0.18);

        if (now > p.botNextTurnAt) {
          p.botTargetYaw = Math.random() > 0.5 ? 1 : -1;
          p.botNextTurnAt = now + 1100 + Math.random() * 1400;
        }
        const strafeSign = p.botTargetYaw >= 0 ? 1 : -1;

        if (visibleTarget.dist > idealDist + 2) {
          moveAngle = aimYaw + strafeSign * (personality === 'flanker' ? 0.55 : 0.25);
          speed = personality === 'rusher' ? 0.15 : 0.125;
        } else if (visibleTarget.dist < idealDist - 2) {
          moveAngle = aimYaw + (Math.PI / 2) * strafeSign;
          speed = 0.11;
        } else {
          moveAngle = aimYaw + (Math.PI / 2) * strafeSign;
          speed = isMarksman ? 0.05 : 0.11;
        }

        const spec = WEAPONS[p.weapon];
        if (p.botReloadUntil && now >= p.botReloadUntil) {
          p.botMagAmmo = spec.maxAmmo;
          p.botReloadUntil = 0;
        }

        const fireCooldown = isMarksman ? 2100 : 380;
        const pauseUntil = Math.max(p.botPauseUntil || 0, p.botSpottedAt || 0, p.botReloadUntil || 0);
        const yawErr = Math.abs(((aimYaw - p.yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI);

        if (now >= pauseUntil && yawErr < 0.35 && now - p.lastShotAt > fireCooldown) {
          const origin: Vec3 = {
            x: p.position.x,
            y: p.position.y + PLAYER_EYE_HEIGHT,
            z: p.position.z,
          };
          const angSpread = isMarksman ? 0.045 : 0.11;
          const shotYaw = p.yaw + (Math.random() - 0.5) * angSpread * 2;
          const horizDist = Math.max(1, visibleTarget.dist);
          const dy = visibleTarget.player.position.y + 1.15 - origin.y + (Math.random() - 0.5) * (isMarksman ? 0.35 : 0.75);
          const dir = this.normalize({
            x: -Math.sin(shotYaw) * horizDist,
            y: dy,
            z: -Math.cos(shotYaw) * horizDist,
          });
          this.processShot(p, origin, dir, p.weapon);
          p.botMagAmmo = (p.botMagAmmo ?? spec.maxAmmo) - 1;
          if (p.botMagAmmo <= 0) {
            p.botReloadUntil = now + spec.reloadMs;
          } else {
            p.botBurstCount = (p.botBurstCount || 0) + 1;
            if (!isMarksman && p.botBurstCount >= 2 + Math.floor(Math.random() * 2)) {
              p.botBurstCount = 0;
              p.botPauseUntil = now + 750 + Math.random() * 550;
            }
          }
        }
      } else {
        p.botTargetId = undefined;
        p.stance =
          p.botReloadUntil && now < p.botReloadUntil
            ? 'reload'
            : personality === 'rusher' || nearestAny
              ? 'sprint'
              : 'stand';
        const wp = p.botWaypoint || BOT_WAYPOINTS[0];
        const distToWp = Math.hypot(wp.x - p.position.x, wp.z - p.position.z);

        if (distToWp < 2.2 || now > p.botNextTurnAt) {
          if (nearestAny && Math.random() < 0.65) {
            p.botWaypoint = this.pickSeekWaypoint(p.position, nearestAny.player.position);
          } else {
            p.botWaypoint = BOT_WAYPOINTS[Math.floor(Math.random() * BOT_WAYPOINTS.length)];
          }
          p.botNextTurnAt = now + 2600 + Math.random() * 1800;
        }

        const targetWp = p.botWaypoint!;
        moveAngle = Math.atan2(-(targetWp.x - p.position.x), -(targetWp.z - p.position.z));
        p.yaw = this.lerpAngle(p.yaw, moveAngle, 0.14);
        speed = personality === 'rusher' ? 0.16 : 0.14;
      }

      const vx = -Math.sin(moveAngle) * speed;
      const vz = -Math.cos(moveAngle) * speed;
      let moved = false;
      if (!this.collidesWithArena(p.position.x + vx, p.position.z + vz, p.id, p.position.y)) {
        p.position.x += vx;
        p.position.z += vz;
        moved = true;
      } else {
        if (!this.collidesWithArena(p.position.x + vx, p.position.z, p.id, p.position.y)) {
          p.position.x += vx;
          moved = true;
        }
        if (!this.collidesWithArena(p.position.x, p.position.z + vz, p.id, p.position.y)) {
          p.position.z += vz;
          moved = true;
        }
      }

      if (!p.botCheckAt || now >= p.botCheckAt) {
        const prev = p.botCheckPos || p.position;
        const progress = Math.hypot(p.position.x - prev.x, p.position.z - prev.z);
        p.botCheckPos = { ...p.position };
        p.botCheckAt = now + 500;
        if (!moved || progress < 0.35) {
          p.botWaypoint = BOT_WAYPOINTS[Math.floor(Math.random() * BOT_WAYPOINTS.length)];
          p.botNextTurnAt = now + 1800;
          p.botTargetYaw = (p.botTargetYaw || 1) * -1;
        }
      }
    }

    this.broadcastSnapshot();
  }

  private onSecond() {
    this.timeRemainingSec -= 1;
    if (this.timeRemainingSec <= 0 && !this.endingMatch) {
      void this.endMatch();
      return;
    }
    const now = Date.now();
    for (const p of Array.from(this.players.values())) {
      if (p.disconnectedAt && now - p.disconnectedAt >= RECONNECT_GRACE_MS) {
        this.removeClient(p.id, true);
      }
    }
  }

  private fundBotsForStakedMatch() {
    for (const p of this.players.values()) {
      if (!p.isBot || !p.walletId || (p.stakeRemaining || 0) > 0) continue;
      const funded = ensureBotFunded(p.walletId, STAKE_CKB);
      if (funded.ok) {
        const debit = debitWallet(p.walletId, STAKE_CKB, 'match_entry', this.matchId);
        if (debit.ok) {
          p.stakeRemaining = STAKE_CKB;
          p.knockedOut = false;
          p.alive = true;
          this.potCkb += STAKE_CKB;
          continue;
        }
      }
      p.stakeRemaining = 0;
      p.knockedOut = true;
      p.alive = false;
    }
  }

  private async endMatch() {
    if (this.endingMatch) return;
    this.endingMatch = true;
    try {
      const wasStaked = this.mode === 'staked';
      const leaderboard = this.getPublicPlayers().sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
      if (wasStaked) {
        for (const p of this.players.values()) {
          if ((p.stakeRemaining || 0) > 0 && p.walletId) {
            creditWallet(p.walletId, p.stakeRemaining!, 'refund', 'match_end_refund', this.matchId);
            p.stakeRemaining = 0;
          }
        }
      }

      const winner = leaderboard[0];
      const payoutCkb = wasStaked && winner ? winner.bountyCkb : 0;

      let walletBalanceCkb: number | undefined;
      if (winner && !winner.isBot) {
        const winnerInternal = this.players.get(winner.id);
        if (winnerInternal?.walletId) {
          walletBalanceCkb = getWalletRecord(winnerInternal.walletId).balanceCkb;
        }
      }

      this.matchId = crypto.randomUUID().slice(0, 8);
      this.timeRemainingSec = MATCH_DURATION_SEC;
      this.mode = 'free';
      this.potCkb = 0;
      for (const p of this.players.values()) {
        p.kills = 0;
        p.deaths = 0;
        p.streak = 0;
        p.bountyCkb = 0;
        p.stakeRemaining = 0;
        p.knockedOut = false;
        this.respawnPlayer(p);
      }

      const explorerUrl = wasStaked ? await getActiveChannelExplorerUrl() : undefined;

      if (winner) {
        this.broadcast({
          type: 'match_end',
          winnerId: winner.id,
          winnerName: winner.name,
          mode: wasStaked ? 'staked' : 'free',
          payoutCkb,
          walletBalanceCkb,
          explorerUrl,
          leaderboard,
        });
      }
    } finally {
      this.endingMatch = false;
    }
  }

  private processShot(shooter: InternalPlayer, rawOrigin: Vec3, rawDir: Vec3, weapon: WeaponId) {
    if (!shooter.alive) return;
    if (
      !rawOrigin ||
      !rawDir ||
      !Number.isFinite(rawOrigin.x) ||
      !Number.isFinite(rawOrigin.y) ||
      !Number.isFinite(rawOrigin.z) ||
      !Number.isFinite(rawDir.x) ||
      !Number.isFinite(rawDir.y) ||
      !Number.isFinite(rawDir.z)
    ) {
      return;
    }
    const now = Date.now();
    const spec = WEAPONS[weapon];
    if (now - shooter.lastShotAt < spec.fireRateMs * 0.9) return;
    shooter.lastShotAt = now;

    const expectedOrigin: Vec3 = {
      x: shooter.position.x,
      y: shooter.position.y + PLAYER_EYE_HEIGHT,
      z: shooter.position.z,
    };
    const originDelta = Math.hypot(
      rawOrigin.x - expectedOrigin.x,
      rawOrigin.y - expectedOrigin.y,
      rawOrigin.z - expectedOrigin.z,
    );
    const origin = originDelta > 1.6 ? expectedOrigin : rawOrigin;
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
      if (target.id === shooter.id || !target.alive || target.disconnectedAt) continue;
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
      const damage = Math.round(spec.damage * (headshot ? spec.headshotMultiplier : 1));
      hitPlayer.hp = Math.max(0, hitPlayer.hp - damage);
      hitPlayer.lastDamageAt = now;
      if (hitPlayer.isBot) hitPlayer.botLastHitAt = now;
      const killed = hitPlayer.hp === 0;

      if (killed) {
        hitPlayer.alive = false;
        hitPlayer.deaths += 1;
        hitPlayer.streak = 0;

        let bounty = 0;
        if (this.mode === 'staked' && (shooter.stakeRemaining || 0) > 0) {
          bounty = Math.min(KILL_BOUNTY_CKB, hitPlayer.stakeRemaining || 0);
          hitPlayer.stakeRemaining = Math.max(0, (hitPlayer.stakeRemaining || 0) - bounty);
          this.potCkb = Math.max(0, this.potCkb - bounty);
          if (hitPlayer.stakeRemaining <= 0) {
            hitPlayer.knockedOut = true;
            hitPlayer.respawnAt = 0;
          } else {
            hitPlayer.respawnAt = now + 3000;
          }
        } else {
          hitPlayer.respawnAt = now + 3000;
        }

        shooter.kills += 1;
        shooter.streak += 1;
        if (bounty > 0) {
          shooter.bountyCkb += bounty;
          let walletBalanceCkb: number | undefined;
          if (shooter.walletId) {
            walletBalanceCkb = creditWallet(shooter.walletId, bounty, 'win', 'kill_bounty', this.matchId).balanceCkb;
          }
          if (!shooter.isBot && shooter.ws) {
            this.send(shooter.ws, {
              type: 'bounty_claimed',
              playerId: shooter.id,
              amountCkb: bounty,
              totalBountyCkb: shooter.bountyCkb,
              walletBalanceCkb,
            });
          }
        }

        const event: KillFeedEvent = {
          id: crypto.randomUUID().slice(0, 8),
          killerId: shooter.id,
          killerName: shooter.name,
          victimId: hitPlayer.id,
          victimName: hitPlayer.name,
          weapon,
          headshot,
          bountyCkb: bounty,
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

  private hasLineOfSight(from: Vec3, to: Vec3): boolean {
    const origin: Vec3 = { x: from.x, y: from.y + PLAYER_EYE_HEIGHT, z: from.z };
    const target: Vec3 = { x: to.x, y: to.y + PLAYER_EYE_HEIGHT, z: to.z };
    const dx = target.x - origin.x;
    const dy = target.y - origin.y;
    const dz = target.z - origin.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 0.2) return true;
    const dir: Vec3 = { x: dx / dist, y: dy / dist, z: dz / dist };
    for (const box of ARENA_BOXES) {
      const hit = intersectRayBox(origin, dir, box, dist);
      if (hit !== null && hit < dist - 0.2) return false;
    }
    return true;
  }

  private pickSeekWaypoint(from: Vec3, target: Vec3): Vec3 {
    let best = BOT_WAYPOINTS[0];
    let bestScore = Infinity;
    for (const wp of BOT_WAYPOINTS) {
      const dToTarget = Math.hypot(wp.x - target.x, wp.z - target.z);
      const dFromSelf = Math.hypot(wp.x - from.x, wp.z - from.z);
      if (dFromSelf < 2) continue;
      const score = dToTarget + dFromSelf * 0.35 + Math.random() * 5;
      if (score < bestScore) {
        bestScore = score;
        best = wp;
      }
    }
    return best;
  }

  private pickCoverWaypoint(from: Vec3, threat?: Vec3): Vec3 {
    if (!threat) return BOT_WAYPOINTS[Math.floor(Math.random() * BOT_WAYPOINTS.length)];
    let best = BOT_WAYPOINTS[0];
    let bestScore = -Infinity;
    for (const wp of BOT_WAYPOINTS) {
      const dFromSelf = Math.hypot(wp.x - from.x, wp.z - from.z);
      if (dFromSelf < 2 || dFromSelf > 22) continue;
      const dFromThreat = Math.hypot(wp.x - threat.x, wp.z - threat.z);
      const hidden = !this.hasLineOfSight(wp, threat) ? 15 : 0;
      const score = hidden + dFromThreat * 0.6 - dFromSelf * 0.3;
      if (score > bestScore) {
        bestScore = score;
        best = wp;
      }
    }
    return best;
  }

  private lerpAngle(a: number, b: number, t: number): number {
    let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
    if (diff < -Math.PI) diff += Math.PI * 2;
    return a + diff * t;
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

  private collidesWithArena(x: number, z: number, excludeId?: string, y = 0): boolean {
    if (Math.abs(x) > ARENA_HALF_SIZE - 1 || Math.abs(z) > ARENA_HALF_SIZE - 1) return true;
    for (const b of ARENA_BOXES) {
      const boxMinY = b.y - b.h / 2;
      const boxMaxY = b.y + b.h / 2;
      if (boxMinY >= y + 1.8 || boxMaxY <= y + 0.15) continue;
      const halfW = b.w / 2 + 0.58;
      const halfD = b.d / 2 + 0.58;
      if (Math.abs(x - b.x) < halfW && Math.abs(z - b.z) < halfD) return true;
    }
    for (const other of this.players.values()) {
      if (other.id === excludeId || !other.alive) continue;
      if (Math.hypot(x - other.position.x, z - other.position.z) < 0.95) return true;
    }
    return false;
  }

  private respawnPlayer(p: InternalPlayer) {
    const spawn = this.pickSpawn(p.id);
    p.position = { ...spawn };
    p.yaw = Math.atan2(spawn.x, spawn.z);
    p.hp = p.maxHp;
    p.alive = true;
  }

  private pickSpawn(excludeId?: string): Vec3 {
    const others = Array.from(this.players.values()).filter((p) => p.id !== excludeId && p.alive);
    const valid = SPAWN_POINTS.filter((s) => !this.collidesWithArena(s.x, s.z, excludeId));
    const pool = valid.length > 0 ? valid : SPAWN_POINTS;

    if (others.length === 0) {
      return pool[Math.floor(Math.random() * pool.length)];
    }

    let best = pool[0];
    let bestScore = -Infinity;

    for (const s of pool) {
      let minDist = Infinity;
      let sumDist = 0;
      let visibleCount = 0;

      for (const o of others) {
        const d = Math.hypot(s.x - o.position.x, s.z - o.position.z);
        if (d < minDist) minDist = d;
        sumDist += d;
        if (this.hasLineOfSight(s, o.position)) {
          visibleCount += 1;
        }
      }

      const avgDist = sumDist / others.length;
      const score = minDist * 2.0 + avgDist * 0.5 - visibleCount * 25 + Math.random() * 1.5;
      if (score > bestScore) {
        bestScore = score;
        best = s;
      }
    }

    return best;
  }

  private normalize(v: Vec3): Vec3 {
    const len = Math.hypot(v.x, v.y, v.z) || 1;
    return { x: v.x / len, y: v.y / len, z: v.z / len };
  }

  private getPublicPlayers(): PlayerState[] {
    return Array.from(this.players.values()).map(
      ({
        ws: _ws,
        walletId: _wi,
        disconnectedAt: _da,
        lastShotAt: _l,
        respawnAt: _r,
        botTargetYaw: _y,
        botNextTurnAt: _n,
        botPersonality: _bp,
        botWaypoint: _bw,
        botBurstCount: _bb,
        botPauseUntil: _bpu,
        botLastHitAt: _blh,
        botSpottedAt: _bsa,
        botTargetId: _bti,
        botMagAmmo: _bma,
        botReloadUntil: _bru,
        botCheckPos: _bcp,
        botCheckAt: _bca,
        lastDamageAt: _lda,
        lastRegenAt: _lra,
        ...rest
      }) => rest,
    );
  }

  private broadcastSnapshot() {
    const snapshot: MatchSnapshot = {
      matchId: this.matchId,
      mode: this.mode,
      timeRemainingSec: this.timeRemainingSec,
      potCkb: this.potCkb,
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
