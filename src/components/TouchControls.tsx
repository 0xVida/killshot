import { useRef, useState } from 'react';
import type { WeaponId } from '../shared/types';

interface TouchControlsProps {
  weapon: WeaponId;
  ads: boolean;
  onMove: (x: number, y: number) => void;
  onLook: (dx: number, dy: number) => void;
  onFire: (active: boolean) => void;
  onJump: () => void;
  onReload: () => void;
  onToggleAds: () => void;
  onToggleWeapon: () => void;
  onSlide: () => void;
}

export function TouchControls({
  weapon,
  ads,
  onMove,
  onLook,
  onFire,
  onJump,
  onReload,
  onToggleAds,
  onToggleWeapon,
  onSlide,
}: TouchControlsProps) {
  const [knob, setKnob] = useState({ x: 0, y: 0 });
  const joyRef = useRef<HTMLDivElement | null>(null);
  const joyTouchId = useRef<number | null>(null);
  const lookTouch = useRef<{ id: number; x: number; y: number } | null>(null);
  const fireTouch = useRef<{ id: number; x: number; y: number } | null>(null);

  const maxRadius = 46;

  const updateJoystick = (clientX: number, clientY: number) => {
    const el = joyRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    let dx = clientX - cx;
    let dy = clientY - cy;
    const dist = Math.hypot(dx, dy);
    if (dist > maxRadius) {
      dx = (dx / dist) * maxRadius;
      dy = (dy / dist) * maxRadius;
    }
    setKnob({ x: dx, y: dy });
    onMove(dx / maxRadius, -dy / maxRadius);
  };

  const resetJoystick = () => {
    joyTouchId.current = null;
    setKnob({ x: 0, y: 0 });
    onMove(0, 0);
  };

  return (
    <>
      {/* Full-screen touch look zone behind controls */}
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
        onTouchStart={(e) => {
          e.stopPropagation();
          if (joyTouchId.current !== null) return;
          const t = e.changedTouches[0];
          if (!t) return;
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
        onTouchCancel={resetJoystick}
      >
        <div className="touch-sprint-chevron">▲</div>
        <div
          className="touch-joystick-knob"
          style={{ transform: `translate(${knob.x}px, ${knob.y}px)` }}
        />
      </div>

      {/* Right Ergonomic Arc Action Buttons */}
      <div className="touch-arc">
        {/* ADS / Scope Reticle */}
        <button
          type="button"
          aria-label="Aim"
          className={`touch-circle touch-ads ${ads ? 'active' : ''}`}
          onTouchStart={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onToggleAds();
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
            fireTouch.current = null;
            onFire(false);
          }}
          onTouchCancel={() => {
            fireTouch.current = null;
            onFire(false);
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

        {/* Swap Weapon */}
        <button
          type="button"
          aria-label="Swap Weapon"
          className="touch-circle touch-swap"
          onTouchStart={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onToggleWeapon();
          }}
        >
          <svg viewBox="0 0 32 32" className="touch-icon">
            <path d="M4 17h18l3-3h3v4h-3l-2 2h-4l-1 4h-3l1-4H9l-2 3H4z" fill="currentColor" />
            <text x="16" y="10" textAnchor="middle" fontSize="8" fontWeight="800" fill="currentColor">
              {weapon === 'ar' ? 'AR' : 'SR'}
            </text>
          </svg>
        </button>

        {/* Jump */}
        <button
          type="button"
          aria-label="Jump"
          className="touch-circle touch-jump"
          onTouchStart={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onJump();
          }}
        >
          <svg viewBox="0 0 32 32" className="touch-icon">
            <circle cx="17" cy="7" r="3" fill="currentColor" />
            <path d="M15 11l-4 5 3 2 2-3 3 4-4 6h3l4-7-2-5 4-2-2-3-7 3z" fill="currentColor" />
            <path d="M9 26h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeDasharray="3 2" />
          </svg>
        </button>

        {/* Reload (3-bullet clip icon) */}
        <button
          type="button"
          aria-label="Reload"
          className="touch-circle touch-reload"
          onTouchStart={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onReload();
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

        {/* Crouch / Slide */}
        <button
          type="button"
          aria-label="Slide"
          className="touch-circle touch-slide"
          onTouchStart={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onSlide();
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
}
