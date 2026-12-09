import { ACTIVE_MAP, ARENA_BOXES, ARENA_HALF_SIZE } from '../shared/map';
import type { PlayerState } from '../shared/types';

interface MinimapProps {
  players: PlayerState[];
  localId: string | null;
}

const SIZE = 136;

export function Minimap({ players, localId }: MinimapProps) {
  const toMap = (val: number) => ((val + ARENA_HALF_SIZE) / (ARENA_HALF_SIZE * 2)) * SIZE;

  return (
    <div className="minimap">
      <svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`}>
        <rect width={SIZE} height={SIZE} fill="rgba(9, 13, 22, 0.85)" rx={8} />
        {ARENA_BOXES.map((b) => {
          const w = (b.w / (ARENA_HALF_SIZE * 2)) * SIZE;
          const d = (b.d / (ARENA_HALF_SIZE * 2)) * SIZE;
          return (
            <rect
              key={b.id}
              x={toMap(b.x) - w / 2}
              y={toMap(b.z) - d / 2}
              width={w}
              height={d}
              fill="rgba(148, 163, 184, 0.32)"
              rx={1}
            />
          );
        })}
        {players.map((p) => {
          if (!p.alive) return null;
          const cx = toMap(p.position.x);
          const cy = toMap(p.position.z);
          const isMe = p.id === localId;
          return (
            <circle
              key={p.id}
              cx={cx}
              cy={cy}
              r={isMe ? 4 : 3.2}
              fill={isMe ? '#fbbf24' : '#ef4444'}
              stroke="#09090b"
              strokeWidth={1}
            />
          );
        })}
      </svg>
      <span className="minimap-label">{ACTIVE_MAP.label}</span>
    </div>
  );
}
