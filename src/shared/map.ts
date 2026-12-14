import type { Vec3 } from './types';

export interface ArenaBox {
  id: string;
  x: number;
  y: number;
  z: number;
  w: number;
  h: number;
  d: number;
  color: string;
}

export type MapId = 'downtown-block';

export interface MapConfig {
  id: MapId;
  label: string;
  halfSize: number;
  boxes: ArenaBox[];
  spawns: Vec3[];
}

export const ARENA_HALF_SIZE = 34;
export const PLAYER_RADIUS = 0.45;
export const PLAYER_EYE_HEIGHT = 1.65;
export const PLAYER_HEIGHT = 1.8;

const makeEnterableCityBuildingBoxes = (
  prefix: string,
  cx: number,
  cz: number,
  colorWall: string,
  colorTrim: string,
): ArenaBox[] => {
  // 10m x 10m 2-story building: Ground floor (0..3.6m) + Second floor (3.6..7.2m)
  const streetX = cx < 0 ? cx + 5 : cx - 5;
  const backX = cx < 0 ? cx - 5 : cx + 5;
  const alleyZ = cz < 0 ? cz + 5 : cz - 5;
  const outerZ = cz < 0 ? cz - 5 : cz + 5;
  return [
    // Ground floor (y=0..3.6, center y=1.8)
    { id: `${prefix}-g-st-n`, x: streetX, y: 1.8, z: cz - 3.3, w: 0.45, h: 3.6, d: 3.4, color: colorWall },
    { id: `${prefix}-g-st-s`, x: streetX, y: 1.8, z: cz + 3.3, w: 0.45, h: 3.6, d: 3.4, color: colorWall },
    { id: `${prefix}-g-bk`, x: backX, y: 1.8, z: cz, w: 0.45, h: 3.6, d: 10.0, color: colorTrim },
    { id: `${prefix}-g-al-w`, x: cx - 3.3, y: 1.8, z: alleyZ, w: 3.4, h: 3.6, d: 0.45, color: colorWall },
    { id: `${prefix}-g-al-e`, x: cx + 3.3, y: 1.8, z: alleyZ, w: 3.4, h: 3.6, d: 0.45, color: colorWall },
    { id: `${prefix}-g-al-sill`, x: cx, y: 0.5, z: alleyZ, w: 3.2, h: 1.0, d: 0.45, color: colorTrim },
    { id: `${prefix}-g-out`, x: cx, y: 1.8, z: outerZ, w: 10.0, h: 3.6, d: 0.45, color: colorTrim },

    // Second floor (y=3.6..7.2, center y=5.4) with street & alley window cutouts
    { id: `${prefix}-f2-st-n`, x: streetX, y: 5.4, z: cz - 3.3, w: 0.45, h: 3.6, d: 3.4, color: colorWall },
    { id: `${prefix}-f2-st-s`, x: streetX, y: 5.4, z: cz + 3.3, w: 0.45, h: 3.6, d: 3.4, color: colorWall },
    { id: `${prefix}-f2-st-sill`, x: streetX, y: 4.1, z: cz, w: 0.45, h: 1.0, d: 3.2, color: colorTrim },
    { id: `${prefix}-f2-bk`, x: backX, y: 5.4, z: cz, w: 0.45, h: 3.6, d: 10.0, color: colorTrim },
    { id: `${prefix}-f2-al-w`, x: cx - 3.3, y: 5.4, z: alleyZ, w: 3.4, h: 3.6, d: 0.45, color: colorWall },
    { id: `${prefix}-f2-al-e`, x: cx + 3.3, y: 5.4, z: alleyZ, w: 3.4, h: 3.6, d: 0.45, color: colorWall },
    { id: `${prefix}-f2-al-sill`, x: cx, y: 4.1, z: alleyZ, w: 3.2, h: 1.0, d: 0.45, color: colorTrim },
    { id: `${prefix}-f2-out`, x: cx, y: 5.4, z: outerZ, w: 10.0, h: 3.6, d: 0.45, color: colorTrim },
  ];
};

export function getFloorElevation(
  x: number,
  z: number,
  currentY: number,
  mapId: MapId,
  disabledBoxIds?: Set<string>,
): number {
  let floorY = 0;

  if (mapId === 'downtown-block') {
    const centers: Array<[number, number]> = [
      [-18, -16],
      [18, -16],
      [-18, 16],
      [18, 16],
    ];
    for (const [cx, cz] of centers) {
      if (Math.abs(x - cx) <= 4.8 && Math.abs(z - cz) <= 4.8) {
        const stairX = cx < 0 ? cx - 3.4 : cx + 3.4;
        const inStairX = Math.abs(x - stairX) <= 1.25;
        const inStairZ = z >= cz - 3.0 && z <= cz + 3.0;
        if (inStairX && inStairZ) {
          const t = (z - (cz - 3.0)) / 6.0;
          const stairY = Math.max(0, Math.min(3.6, t * 3.6));
          // Only snap onto the stair ramp if within step-up height (prevents teleporting up from underneath)
          if (stairY <= currentY + 0.65) {
            floorY = Math.max(floorY, stairY);
          }
        } else if (currentY >= 2.95) {
          floorY = Math.max(floorY, 3.6);
        }
      }
      // Exterior 2nd-floor balcony extension on street side
      const dir = cx < 0 ? 1 : -1;
      const balcCenterX = cx + dir * 5.5;
      if (currentY >= 2.95 && Math.abs(x - balcCenterX) <= 0.9 && Math.abs(z - cz) <= 1.75) {
        floorY = Math.max(floorY, 3.6);
      }
    }
  }

  // Allow jumping and standing on top of crates, tables, chairs, planters, window sills, etc.
  const boxes = MAPS[mapId]?.boxes ?? [];
  for (const b of boxes) {
    if (disabledBoxIds?.has(b.id)) continue;
    const boxTop = b.y + b.h / 2;
    if (boxTop > 3.2) continue;
    if (
      currentY >= boxTop - 0.25 &&
      Math.abs(x - b.x) < b.w / 2 + 0.25 &&
      Math.abs(z - b.z) < b.d / 2 + 0.25
    ) {
      floorY = Math.max(floorY, boxTop);
    }
  }

  return floorY;
}

export const MAPS: Record<MapId, MapConfig> = {
  'downtown-block': {
    id: 'downtown-block',
    label: 'GHOST TOWN',
    halfSize: 34,
    boxes: [
      ...makeEnterableCityBuildingBoxes('dt-nw', -18, -16, '#8c5239', '#6e402c'),
      { id: 'dt-nw-desk', x: -19.5, y: 0.5, z: -16, w: 2.0, h: 1.0, d: 1.2, color: '#5c4028' },
      ...makeEnterableCityBuildingBoxes('dt-ne', 18, -16, '#64748b', '#475569'),
      { id: 'dt-ne-sofa', x: 19.5, y: 0.5, z: -16, w: 1.4, h: 1.0, d: 2.8, color: '#475569' },
      ...makeEnterableCityBuildingBoxes('dt-sw', -18, 16, '#8c5239', '#6e402c'),
      { id: 'dt-sw-book', x: -19.5, y: 1.0, z: 16, w: 1.2, h: 2.0, d: 2.4, color: '#5c4028' },
      ...makeEnterableCityBuildingBoxes('dt-se', 18, 16, '#64748b', '#475569'),
      // Enterable 1-Story Gable House (at x=-27, z=0, 6.4m x 7.2m) + Tank + Cars + Showcase props
      { id: 'dt-gab-e-n', x: -23.8, y: 1.8, z: -2.4, w: 0.4, h: 3.6, d: 2.4, color: '#b5a288' },
      { id: 'dt-gab-e-s', x: -23.8, y: 1.8, z: 2.4, w: 0.4, h: 3.6, d: 2.4, color: '#b5a288' },
      { id: 'dt-gab-w', x: -30.2, y: 1.8, z: 0, w: 0.4, h: 3.6, d: 7.2, color: '#a8947a' },
      { id: 'dt-gab-n-w', x: -28.9, y: 1.8, z: -3.6, w: 2.6, h: 3.6, d: 0.4, color: '#b5a288' },
      { id: 'dt-gab-n-e', x: -25.1, y: 1.8, z: -3.6, w: 2.6, h: 3.6, d: 0.4, color: '#b5a288' },
      { id: 'dt-gab-n-sill', x: -27, y: 0.5, z: -3.6, w: 1.19, h: 1.0, d: 0.4, color: '#a8947a' },
      { id: 'dt-gab-s-w', x: -28.9, y: 1.8, z: 3.6, w: 2.6, h: 3.6, d: 0.4, color: '#b5a288' },
      { id: 'dt-gab-s-e', x: -25.1, y: 1.8, z: 3.6, w: 2.6, h: 3.6, d: 0.4, color: '#b5a288' },
      { id: 'dt-gab-s-sill', x: -27, y: 0.5, z: 3.6, w: 1.19, h: 1.0, d: 0.4, color: '#a8947a' },
      { id: 'dt-tank-1', x: 0, y: 1.4, z: 0, w: 4.8, h: 2.8, d: 6.0, color: '#5c5346' },
      { id: 'car-dt-1', x: -2.8, y: 0.85, z: -12, w: 2.2, h: 1.7, d: 4.4, color: '#475569' },
      { id: 'car-dt-2', x: 2.8, y: 0.85, z: 12, w: 2.2, h: 1.7, d: 4.4, color: '#524942' },
      { id: 'car-dt-3', x: -2.8, y: 0.85, z: 20, w: 2.2, h: 1.7, d: 4.4, color: '#4b5563' },
      { id: 'car-dt-4', x: 2.8, y: 0.85, z: -20, w: 2.2, h: 1.7, d: 4.4, color: '#57534e' },
      { id: 'dt-planter-1', x: -8.5, y: 0.6, z: -4, w: 2.2, h: 1.2, d: 2.2, color: '#57534e' },
      { id: 'dt-planter-2', x: 8.5, y: 0.6, z: 4, w: 2.2, h: 1.2, d: 2.2, color: '#57534e' },
      { id: 'dt-crate-1', x: 26, y: 0.8, z: -2, w: 1.8, h: 1.6, d: 1.8, color: '#6b4f35' },
      { id: 'dt-crate-2', x: 26, y: 0.8, z: 2, w: 1.8, h: 1.6, d: 1.8, color: '#6b4f35' },
      { id: 'dt-barrel-1', x: -10, y: 0.7, z: 6, w: 1.2, h: 1.4, d: 1.2, color: '#475569' },
      { id: 'dt-barrel-2', x: 10, y: 0.7, z: -6, w: 1.2, h: 1.4, d: 1.2, color: '#475569' },
      { id: 'dt-barricade-1', x: -5.5, y: 0.6, z: 5, w: 2.6, h: 1.2, d: 0.8, color: '#786248' },
      { id: 'dt-barricade-2', x: 5.5, y: 0.6, z: -5, w: 2.6, h: 1.2, d: 0.8, color: '#786248' },
      { id: 'dt-rock-1', x: 26, y: 0.9, z: -26, w: 2.6, h: 1.8, d: 2.4, color: '#7a6855' },
      { id: 'dt-wall-1', x: 26, y: 1.3, z: 25, w: 4.0, h: 2.6, d: 0.8, color: '#525960' },
    ],
    spawns: [
      // outer corners
      { x: -28, y: 0, z: -28 },
      { x: 28, y: 0, z: -28 },
      { x: -28, y: 0, z: 28 },
      { x: 28, y: 0, z: 28 },
      // inside houses (ground floor, clear of furniture & stairs)
      { x: -15.5, y: 0, z: -16 },
      { x: 15.5, y: 0, z: -16 },
      { x: -15.5, y: 0, z: 16 },
      { x: 15.5, y: 0, z: 16 },
      { x: -26.8, y: 0, z: 0 },
      // sheltered behind houses
      { x: -26.5, y: 0, z: -16 },
      { x: 26.5, y: 0, z: -16 },
      { x: -26.5, y: 0, z: 16 },
      { x: 26.5, y: 0, z: 16 },
    ],
  },
};

export const MAP_LIST: MapConfig[] = Object.values(MAPS);

export function getActiveMapId(): MapId {
  return 'downtown-block';
}

export function getMapConfig(id: MapId = getActiveMapId()): MapConfig {
  return MAPS[id] ?? MAPS['downtown-block'];
}

export const ACTIVE_MAP = getMapConfig();
export const ARENA_BOXES: ArenaBox[] = ACTIVE_MAP.boxes;
export const SPAWN_POINTS: Vec3[] = ACTIVE_MAP.spawns;

// ray-aabb intersection test, returns distance along ray or null
export function intersectRayBox(origin: Vec3, dir: Vec3, box: ArenaBox, maxDist: number): number | null {
  const minX = box.x - box.w / 2;
  const maxX = box.x + box.w / 2;
  const minY = box.y - box.h / 2;
  const maxY = box.y + box.h / 2;
  const minZ = box.z - box.d / 2;
  const maxZ = box.z + box.d / 2;

  let tmin = 0;
  let tmax = maxDist;

  const axes: Array<[number, number, number, number]> = [
    [origin.x, dir.x, minX, maxX],
    [origin.y, dir.y, minY, maxY],
    [origin.z, dir.z, minZ, maxZ],
  ];

  for (const [o, d, minB, maxB] of axes) {
    if (Math.abs(d) < 1e-8) {
      if (o < minB || o > maxB) return null;
    } else {
      let t1 = (minB - o) / d;
      let t2 = (maxB - o) / d;
      if (t1 > t2) [t1, t2] = [t2, t1];
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
      if (tmin > tmax) return null;
    }
  }

  return tmin >= 0 ? tmin : null;
}
