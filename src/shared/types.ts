import type { WeaponId } from './weapons';

export type { WeaponId } from './weapons';

export type MatchMode = 'free' | 'staked';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface PlayerState {
  id: string;
  name: string;
  isBot: boolean;
  position: Vec3;
  yaw: number;
  pitch: number;
  hp: number;
  maxHp: number;
  kills: number;
  deaths: number;
  streak: number;
  bountyCkb: number;
  weapon: WeaponId;
  alive: boolean;
}

export interface KillFeedEvent {
  id: string;
  killerId: string;
  killerName: string;
  victimId: string;
  victimName: string;
  weapon: WeaponId;
  headshot: boolean;
  bountyCkb: number;
  timestamp: number;
}

export interface MatchSnapshot {
  matchId: string;
  mode: MatchMode;
  timeRemainingSec: number;
  potCkb: number;
  players: PlayerState[];
}

export interface FiberEntryResponse {
  ticket: string;
  paymentHash: string;
  amountCkb: number;
  simulated: boolean;
  expiresAt: number;
}

export interface FiberSettlementStatus {
  paid: boolean;
  simulated: boolean;
  paymentHash: string;
}

export interface HealthStatus {
  ok: boolean;
  stakeCkb: number;
  fiber: {
    connected: boolean;
    rpcUrl: string;
    nodeId?: string;
  };
}

export type ClientMessage =
  | { type: 'join'; name: string; mode: MatchMode; paymentHash?: string }
  | { type: 'state'; position: Vec3; yaw: number; pitch: number; weapon: WeaponId }
  | { type: 'shoot'; origin: Vec3; direction: Vec3; weapon: WeaponId }
  | { type: 'respawn' };

export type ServerMessage =
  | { type: 'welcome'; playerId: string; matchId: string; mode: MatchMode }
  | { type: 'snapshot'; snapshot: MatchSnapshot }
  | { type: 'hit'; targetId: string; damage: number; headshot: boolean; killed: boolean; killerId: string }
  | { type: 'kill_feed'; event: KillFeedEvent }
  | { type: 'shot_fx'; shooterId: string; origin: Vec3; end: Vec3; weapon: WeaponId }
  | { type: 'match_end'; winnerId: string; winnerName: string; payoutCkb: number; leaderboard: PlayerState[] };
