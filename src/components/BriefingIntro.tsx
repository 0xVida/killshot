import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ARENA_BOXES, ARENA_HALF_SIZE } from '../shared/map';
import type { MatchMode, PlayerState } from '../shared/types';

interface BriefingIntroProps {
  players: PlayerState[];
  localId: string | null;
  mode: MatchMode;
  stakeCkb: number;
  fiberConnected: boolean;
  onComplete: (userGesture: boolean) => void;
}

interface RosterSlot {
  id: string;
  name: string;
  isLocal: boolean;
  isBot: boolean;
}

const FALLBACK_OPPONENTS = ['Viper', 'Reaper', 'Kestrel', 'Nomad'] as const;
const DURATION_MS = 4200;

export function BriefingIntro({
  players,
  localId,
  mode,
  stakeCkb,
  fiberConnected,
  onComplete,
}: BriefingIntroProps) {
  const [elapsed, setElapsed] = useState(0);
  const completedRef = useRef(false);

  const finish = useCallback(
    (userGesture: boolean) => {
      if (completedRef.current) return;
      completedRef.current = true;
      onComplete(userGesture);
    },
    [onComplete],
  );

  useEffect(() => {
    completedRef.current = false;
    const start = performance.now();
    let raf = 0;
    const step = () => {
      if (completedRef.current) return;
      const ms = performance.now() - start;
      if (ms >= DURATION_MS) {
        setElapsed(DURATION_MS);
        finish(false);
        return;
      }
      setElapsed(ms);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [finish]);

  const { leftRoster, rightRoster } = useMemo(() => {
    const slots: RosterSlot[] =
      players.length > 0
        ? players.map((p) => ({
            id: p.id,
            name: p.id === localId ? 'YOU' : p.name,
            isLocal: p.id === localId,
            isBot: p.isBot,
          }))
        : [
            { id: 'local', name: 'YOU', isLocal: true, isBot: false },
            ...FALLBACK_OPPONENTS.map((botName, i) => ({
              id: `bot-${i}`,
              name: botName,
              isLocal: false,
              isBot: true,
            })),
          ];

    const localFirst = [...slots].sort((a, b) => Number(b.isLocal) - Number(a.isLocal));
    const left: RosterSlot[] = [];
    const right: RosterSlot[] = [];
    localFirst.forEach((slot, idx) => {
      if (idx % 2 === 0) left.push(slot);
      else right.push(slot);
    });
    return { leftRoster: left.slice(0, 3), rightRoster: right.slice(0, 3) };
  }, [players, localId]);

  const progress = Math.min(1, elapsed / DURATION_MS);
  const scale = 100 / (ARENA_HALF_SIZE * 2);
  const toSvg = (v: number) => (v + ARENA_HALF_SIZE) * scale;

  return (
    <div className="ks-briefing ks-briefing--codm">
      <div className="ks-brief-grid-bg" aria-hidden="true" />

      {/* Top Status Strip */}
      <div className="ks-brief-topbar">
        <div className="ks-brief-mission-pill">
          <span className="ks-brief-pill-tag">GHOST TOWN · SECTOR 04</span>
          <span className="ks-brief-pill-mode">
            {mode === 'staked' ? `STAKED ARENA · ${stakeCkb} CKB` : 'FREE PRACTICE · 0 CKB'}
          </span>
        </div>
        <div className="ks-brief-fiber-pill">
          <span className={fiberConnected ? 'ks-dot-live' : 'ks-dot-off'} />
          <span>{fiberConnected ? 'FIBER LIVE' : 'FIBER OFFLINE'}</span>
        </div>
      </div>

      {/* Center Stage: Left Roster | Glowing Blueprint | Right Roster */}
      <div className="ks-brief-stage">
        <div className="ks-roster-col ks-roster-col--left">
          {leftRoster.map((slot) => (
            <div key={slot.id} className={`ks-roster-chip ${slot.isLocal ? 'is-local' : ''}`}>
              <div className="ks-roster-avatar" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="18" height="18">
                  <circle cx="12" cy="8" r="4" fill="currentColor" opacity="0.85" />
                  <path d="M5 20c0-3.8 3.1-6 7-6s7 2.2 7 6" fill="currentColor" opacity="0.6" />
                </svg>
              </div>
              <div className="ks-roster-meta">
                <span className="ks-roster-name">{slot.name}</span>
                <span className="ks-roster-role">{slot.isLocal ? 'OPERATOR' : slot.isBot ? 'HOSTILE' : 'RIVAL'}</span>
              </div>
              <span className="ks-roster-ready">{slot.isLocal ? '100%' : 'RDY'}</span>
            </div>
          ))}
        </div>

        <div className="ks-blueprint-center">
          <div className="ks-blueprint-frame">
            <svg viewBox="0 0 100 100" className="ks-blueprint-svg" aria-label="Ghost Town tactical blueprint">
              <defs>
                <filter id="ksGlow" x="-20%" y="-20%" width="140%" height="140%">
                  <feGaussianBlur stdDeviation="1.1" result="blur" />
                  <feMerge>
                    <feMergeNode in="blur" />
                    <feMergeNode in="SourceGraphic" />
                  </feMerge>
                </filter>
              </defs>
              {/* Subtle blueprint grid lines */}
              <g stroke="rgba(148, 197, 255, 0.14)" strokeWidth="0.35">
                <line x1="25" y1="0" x2="25" y2="100" />
                <line x1="50" y1="0" x2="50" y2="100" />
                <line x1="75" y1="0" x2="75" y2="100" />
                <line x1="0" y1="25" x2="100" y2="25" />
                <line x1="0" y1="50" x2="100" y2="50" />
                <line x1="0" y1="75" x2="100" y2="75" />
              </g>
              {ARENA_BOXES.filter((b) => b.y < 3.4).map((b) => (
                <rect
                  key={b.id}
                  x={toSvg(b.x - b.w / 2)}
                  y={toSvg(b.z - b.d / 2)}
                  width={Math.max(1.4, b.w * scale)}
                  height={Math.max(1.4, b.d * scale)}
                  fill="rgba(125, 185, 255, 0.22)"
                  stroke="rgba(165, 216, 255, 0.72)"
                  strokeWidth="0.45"
                  filter="url(#ksGlow)"
                />
              ))}
              {/* Central objective marker */}
              <circle cx="50" cy="50" r="4.2" fill="none" stroke="#10b981" strokeWidth="0.7" />
              <circle cx="50" cy="50" r="1.4" fill="#10b981" />
            </svg>
          </div>
          <div className="ks-blueprint-caption">
            <span className="ks-blueprint-title">GHOST TOWN</span>
            <span className="ks-blueprint-sub">HOLD CENTRAL AVENUE · COLLECT INSTANT FIBER BOUNTIES</span>
          </div>
        </div>

        <div className="ks-roster-col ks-roster-col--right">
          {rightRoster.map((slot) => (
            <div key={slot.id} className={`ks-roster-chip ks-roster-chip--right ${slot.isLocal ? 'is-local' : ''}`}>
              <span className="ks-roster-ready">{slot.isLocal ? '100%' : 'RDY'}</span>
              <div className="ks-roster-meta">
                <span className="ks-roster-name">{slot.name}</span>
                <span className="ks-roster-role">{slot.isLocal ? 'OPERATOR' : slot.isBot ? 'HOSTILE' : 'RIVAL'}</span>
              </div>
              <div className="ks-roster-avatar" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="18" height="18">
                  <circle cx="12" cy="8" r="4" fill="currentColor" opacity="0.85" />
                  <path d="M5 20c0-3.8 3.1-6 7-6s7 2.2 7 6" fill="currentColor" opacity="0.6" />
                </svg>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Bottom Edge Progress & Skip CTA */}
      <div className="ks-brief-bottom">
        <div className="ks-brief-bottom-row">
          <span className="ks-brief-loading-label">DEPLOYING SQUAD TO SECTOR 04...</span>
          <button
            type="button"
            className="ks-btn ks-btn--skip interactive"
            onClick={() => finish(true)}
            onTouchStart={(e) => {
              e.preventDefault();
              finish(true);
            }}
          >
            SKIP BRIEFING ▸
          </button>
        </div>
        <div className="ks-brief-edge-bar">
          <div className="ks-brief-edge-fill" style={{ width: `${progress * 100}%` }} />
        </div>
      </div>
    </div>
  );
}
