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
  skinIndex?: number;
  stance?: 'stand' | 'crouch' | 'sprint' | 'reload';
  stakeRemaining?: number;
  knockedOut?: boolean;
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
  expiresAt: number;
}

export interface FiberSettlementStatus {
  paid: boolean;
  paymentHash: string;
}

export interface BountyStreamItem {
  id: string;
  amountCkb: number;
  paymentHash?: string;
  explorerUrl?: string;
  error?: string;
  timestamp: number;
}

export interface WalletState {
  walletId: string;
  recoveryCode?: string;
  balanceCkb: number;
  depositedCkb: number;
  wonCkb: number;
  cashedOutCkb: number;
  hasCashedOut?: boolean;
  depositAddress: string;
  nodePubkey?: string;
  fiberOnline: boolean;
  faucetPoolCkb?: number;
  botTreasuryCkb?: number;
  faucetAddress?: string;
  botTreasuryAddress?: string;
}

export interface WalletAirdropResponse {
  ok: boolean;
  creditedCkb?: number;
  faucetPoolCkb?: number;
  wallet?: WalletState;
  error?: string;
}

export interface WalletRestoreResponse {
  ok: boolean;
  walletId?: string;
  wallet?: WalletState;
  error?: string;
}

export interface WalletDepositInvoice {
  walletId: string;
  amountCkb: number;
  invoiceAddress: string;
  paymentHash: string;
}

export interface WalletDepositStatus {
  paid: boolean;
  status: string;
  amountCkb?: number;
  wallet?: WalletState;
  error?: string;
}

export interface WalletClaimTxResponse {
  ok: boolean;
  creditedCkb?: number;
  txHash?: string;
  explorerUrl?: string;
  wallet?: WalletState;
  error?: string;
}

export interface WalletCashoutResponse {
  ok: boolean;
  method?: 'fiber' | 'ckb_l1';
  amountCkb?: number;
  paymentHash?: string;
  txHash?: string;
  explorerUrl?: string;
  wallet?: WalletState;
  error?: string;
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
  | { type: 'join'; name: string; mode: MatchMode; walletId?: string; paymentHash?: string; payoutPubkey?: string }
  | { type: 'state'; position: Vec3; yaw: number; pitch: number; weapon: WeaponId }
  | { type: 'shoot'; origin: Vec3; direction: Vec3; weapon: WeaponId }
  | { type: 'respawn' }
  | { type: 'leave' };

export type ServerMessage =
  | { type: 'welcome'; playerId: string; matchId: string; mode: MatchMode; rejoined?: boolean; walletBalanceCkb?: number }
  | { type: 'snapshot'; snapshot: MatchSnapshot }
  | { type: 'hit'; targetId: string; damage: number; headshot: boolean; killed: boolean; killerId: string }
  | { type: 'kill_feed'; event: KillFeedEvent }
  | {
      type: 'bounty_claimed';
      playerId: string;
      amountCkb: number;
      totalBountyCkb: number;
      walletBalanceCkb?: number;
      paymentHash?: string;
      explorerUrl?: string;
      error?: string;
    }
  | { type: 'shot_fx'; shooterId: string; origin: Vec3; end: Vec3; weapon: WeaponId }
  | {
      type: 'match_end';
      winnerId: string;
      winnerName: string;
      mode: MatchMode;
      payoutCkb: number;
      walletBalanceCkb?: number;
      paymentHash?: string;
      explorerUrl?: string;
      leaderboard: PlayerState[];
    };
