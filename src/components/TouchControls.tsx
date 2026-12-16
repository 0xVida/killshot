import { memo, useRef } from 'react';
import type { WeaponId } from '../shared/types';

interface TouchControlsProps {
  weapon: WeaponId;
  ads: boolean;
  crouched: boolean;
  onMove: (x: number, y: number) => void;
  onLook: (dx: number, dy: number) => void;
  onFire: (active: boolean) => void;
  onJump: () => void;
  onReload: () => void;
  onToggleAds: () => void;
  onToggleWeapon: () => void;
  onSlide: () => void;
}

export const TouchControls = memo(function TouchControls({
  weapon,
  ads,
  crouched,
  onMove,
  onLook,
  onFire,
  onJump,
  onReload,
  onToggleAds,
  onToggleWeapon,
  onSlide,
}: TouchControlsProps) {
  const joyRef = useRef<HTMLDivElement | null>(null);
  const knobRef = useRef<HTMLDivElement | null>(null);
  const joyOrigin = useRef<{ cx: number; cy: number; maxRadius: number }>({ cx: 0, cy: 0, maxRadius: 42 });
  const joyTouchId = useRef<number | null>(null);
  const lookTouch = useRef<{ id: number; x: number; y: number } | null>(null);
  const fireTouch = useRef<{ id: number; x: number; y: number } | null>(null);

  const updateJoystick = (clientX: number, clientY: number) => {
    const { cx, cy, maxRadius } = joyOrigin.current;
    let dx = clientX - cx;
    let dy = clientY - cy;
    const dist = Math.hypot(dx, dy);
    if (dist > maxRadius && dist > 0) {
      dx = (dx / dist) * maxRadius;
      dy = (dy / dist) * maxRadius;
    }
    if (knobRef.current) {
      knobRef.current.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
    }
    const norm = Math.min(1, dist / maxRadius);
    if (norm <= 0.14 || dist === 0) {
      onMove(0, 0);
      return;
    }
    const scaled = Math.pow((norm - 0.14) / 0.86, 1.35);
    const ux = dx / dist;
    const uy = -dy / dist;
    onMove(ux * scaled, uy * scaled);
  };

  const resetJoystick = () => {
    joyTouchId.current = null;
    if (knobRef.current) {
      knobRef.current.style.transform = 'translate3d(0px, 0px, 0)';
    }
    onMove(0, 0);
  };

  return (
    <>
      {/* Full-screen touch look zone behind controls (supports simultaneous multi-touch with left joystick) */}
      <div
        className="touch-look-zone"
        onTouchStart={(e) => {
          if (lookTouch.current !== null) return;
          for (let i = 0; i < e.changedTouches.length; i++) {
            const t = e.changedTouches[i];
            if (t.identifier !== joyTouchId.current && t.identifier !== fireTouch.current?.id) {
              lookTouch.current = { id: t.identifier, x: t.clientX, y: t.clientY };
              break;
            }
          }
        }}
        onTouchMove={(e) => {
          if (!lookTouch.current) return;
          for (let i = 0; i < e.changedTouches.length; i++) {
            const t = e.changedTouches[i];
            if (t.identifier === lookTouch.current.id) {
              const dx = t.clientX - lookTouch.current.x;
              const dy = t.clientY - lookTouch.current.y;
              lookTouch.current.x = t.clientX;
              lookTouch.current.y = t.clientY;
              onLook(dx, dy);
              break;
            }
          }
        }}
        onTouchEnd={(e) => {
          if (!lookTouch.current) return;
          for (let i = 0; i < e.changedTouches.length; i++) {
            if (e.changedTouches[i].identifier === lookTouch.current.id) {
              lookTouch.current = null;
              break;
            }
          }
        }}
        onTouchCancel={() => {
          lookTouch.current = null;
        }}
      />

      {/* Left Virtual Movement Joystick */}
      <div
        ref={joyRef}
        className="touch-joystick"
        onContextMenu={(e) => e.preventDefault()}
        onTouchStart={(e) => {
          e.stopPropagation();
          if (joyTouchId.current !== null) return;
          const t = e.changedTouches[0];
          const el = joyRef.current;
          if (!t || !el) return;
          const rect = el.getBoundingClientRect();
          joyOrigin.current = {
            cx: rect.left + rect.width / 2,
            cy: rect.top + rect.height / 2,
            maxRadius: rect.width * 0.35,
          };
          joyTouchId.current = t.identifier;
          updateJoystick(t.clientX, t.clientY);
        }}
        onTouchMove={(e) => {
          e.stopPropagation();
          if (joyTouchId.current === null) return;
          for (let i = 0; i < e.changedTouches.length; i++) {
            const t = e.changedTouches[i];
            if (t.identifier === joyTouchId.current) {
              updateJoystick(t.clientX, t.clientY);
              break;
            }
          }
        }}
        onTouchEnd={(e) => {
          e.stopPropagation();
          for (let i = 0; i < e.changedTouches.length; i++) {
            if (e.changedTouches[i].identifier === joyTouchId.current) {
              resetJoystick();
              break;
            }
          }
        }}
        onTouchCancel={(e) => {
          e.stopPropagation();
          for (let i = 0; i < e.changedTouches.length; i++) {
            if (e.changedTouches[i].identifier === joyTouchId.current) {
              resetJoystick();
              break;
            }
          }
        }}
      >
        <div className="touch-sprint-chevron">▲</div>
        <div ref={knobRef} className="touch-joystick-knob" />
      </div>

      {/* Right Ergonomic Arc Action Buttons */}
      <div className="touch-arc" onContextMenu={(e) => e.preventDefault()}>
        <button
          type="button"
          aria-label="Aim"
          className={`touch-circle touch-ads ${ads ? 'active' : ''}`}
          onTouchStart={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onToggleAds();
          }}
          onTouchEnd={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <svg viewBox="0 0 32 32" className="touch-icon">
            <circle cx="16" cy="16" r="9" fill="none" stroke="currentColor" strokeWidth="2.2" />
            <line x1="16" y1="3" x2="16" y2="11" stroke="currentColor" strokeWidth="2.2" />
            <line x1="16" y1="21" x2="16" y2="29" stroke="currentColor" strokeWidth="2.2" />
            <line x1="3" y1="16" x2="11" y2="16" stroke="currentColor" strokeWidth="2.2" />
            <line x1="21" y1="16" x2="29" y2="16" stroke="currentColor" strokeWidth="2.2" />
            <circle cx="16" cy="16" r="1.8" fill="currentColor" />
          </svg>
        </button>

        {/* Primary Big Shoot Button (with drag-to-aim) */}
        <button
          type="button"
          aria-label="Shoot"
          className="touch-circle touch-fire-main"
          onTouchStart={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (fireTouch.current !== null) return;
            const t = e.changedTouches[0];
            if (t) fireTouch.current = { id: t.identifier, x: t.clientX, y: t.clientY };
            onFire(true);
          }}
          onTouchMove={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!fireTouch.current) return;
            for (let i = 0; i < e.changedTouches.length; i++) {
              const t = e.changedTouches[i];
              if (t.identifier === fireTouch.current.id) {
                const dx = t.clientX - fireTouch.current.x;
                const dy = t.clientY - fireTouch.current.y;
                fireTouch.current.x = t.clientX;
                fireTouch.current.y = t.clientY;
                onLook(dx, dy);
                break;
              }
            }
          }}
          onTouchEnd={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!fireTouch.current) return;
            for (let i = 0; i < e.changedTouches.length; i++) {
              if (e.changedTouches[i].identifier === fireTouch.current.id) {
                fireTouch.current = null;
                onFire(false);
                break;
              }
            }
          }}
          onTouchCancel={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!fireTouch.current) return;
            for (let i = 0; i < e.changedTouches.length; i++) {
              if (e.changedTouches[i].identifier === fireTouch.current.id) {
                fireTouch.current = null;
                onFire(false);
                break;
              }
            }
          }}
        >
          <svg viewBox="0 0 48 48" className="touch-icon-lg">
            <g transform="rotate(-45 24 24)">
              <path d="M18 38h12v4H18z" fill="currentColor" />
              <path d="M19 19h10v16H19z" fill="currentColor" />
              <path d="M19 19c0-7 2.5-12 5-15 2.5 3 5 8 5 15z" fill="currentColor" />
            </g>
          </svg>
        </button>

        <button
          type="button"
          aria-label="Swap Weapon"
          className="touch-circle touch-swap"
          onTouchStart={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onToggleWeapon();
          }}
          onTouchEnd={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <svg viewBox="0 0 32 32" className="touch-icon">
            <path d="M4 17h18l3-3h3v4h-3l-2 2h-4l-1 4h-3l1-4H9l-2 3H4z" fill="currentColor" />
            <text x="16" y="10" textAnchor="middle" fontSize="8" fontWeight="800" fill="currentColor">
              {weapon === 'ar' ? 'AR' : 'SR'}
            </text>
          </svg>
        </button>

        <button
          type="button"
          aria-label="Jump"
          className="touch-circle touch-jump"
          onTouchStart={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onJump();
          }}
          onTouchEnd={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <svg viewBox="0 0 32 32" className="touch-icon">
            <circle cx="17" cy="7" r="3" fill="currentColor" />
            <path d="M15 11l-4 5 3 2 2-3 3 4-4 6h3l4-7-2-5 4-2-2-3-7 3z" fill="currentColor" />
            <path d="M9 26h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeDasharray="3 2" />
          </svg>
        </button>

        <button
          type="button"
          aria-label="Reload"
          className="touch-circle touch-reload"
          onTouchStart={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onReload();
          }}
          onTouchEnd={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <svg viewBox="0 0 32 32" className="touch-icon">
            <g transform="rotate(-30 16 16)">
              <rect x="8" y="11" width="3.5" height="12" rx="1" fill="currentColor" />
              <path d="M8 11l1.75-4 1.75 4z" fill="currentColor" />
              <rect x="14.2" y="11" width="3.5" height="12" rx="1" fill="currentColor" />
              <path d="M14.2 11l1.75-4 1.75 4z" fill="currentColor" />
              <rect x="20.4" y="11" width="3.5" height="12" rx="1" fill="currentColor" />
              <path d="M20.4 11l1.75-4 1.75 4z" fill="currentColor" />
            </g>
          </svg>
        </button>

        <button
          type="button"
          aria-label="Crouch or Slide"
          className={`touch-circle touch-slide ${crouched ? 'active' : ''}`}
          onTouchStart={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onSlide();
          }}
          onTouchEnd={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <svg viewBox="0 0 32 32" className="touch-icon">
            <circle cx="19" cy="9" r="2.8" fill="currentColor" />
            <path d="M17 13l-6 4 2 3 5-2 4 6h4l-4-8-5-3z" fill="currentColor" />
            <line x1="6" y1="25" x2="14" y2="25" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
          </svg>
        </button>
      </div>
    </>
  );
});
