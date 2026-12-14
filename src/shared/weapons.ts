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
    damage: 17,
    headshotMultiplier: 1.6,
    range: 70,
    fireRateMs: 110,
    reloadMs: 1850,
    maxAmmo: 30,
    adsFov: 44,
    recoilKick: 0.022,
    automatic: true,
  },
  sniper: {
    id: 'sniper',
    name: 'DLQ-ZERO',
    slot: '2',
    damage: 50,
    headshotMultiplier: 2.0,
    range: 120,
    fireRateMs: 850,
    reloadMs: 2100,
    maxAmmo: 5,
    adsFov: 24,
    recoilKick: 0.085,
    automatic: false,
  },
};
