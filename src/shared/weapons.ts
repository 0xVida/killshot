export type WeaponId = 'ar' | 'sniper';

export interface WeaponSpec {
  id: WeaponId;
  name: string;
  slot: string;
  damage: number;
  headshotMultiplier: number;
  range: number;
  fireRateMs: number;
  reloadMs: number;
  maxAmmo: number;
  adsFov: number;
  recoilKick: number;
  automatic: boolean;
}

export const WEAPONS: Record<WeaponId, WeaponSpec> = {
  ar: {
    id: 'ar',
    name: 'M4-KILLSHOT',
    slot: '1',
    damage: 24,
    headshotMultiplier: 1.5,
    range: 70,
    fireRateMs: 110,
    reloadMs: 1300,
    maxAmmo: 30,
    adsFov: 56,
    recoilKick: 0.028,
    automatic: true,
  },
  sniper: {
    id: 'sniper',
    name: 'DLQ-ZERO',
    slot: '2',
    damage: 85,
    headshotMultiplier: 1.5,
    range: 120,
    fireRateMs: 850,
    reloadMs: 1700,
    maxAmmo: 5,
    adsFov: 30,
    recoilKick: 0.085,
    automatic: false,
  },
};
