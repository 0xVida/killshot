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
}: TouchControlsProps) {
  const [knob, setKnob] = useState({ x: 0, y: 0 });
  const joyRef = useRef<HTMLDivElement | null>(null);
  const joyTouchId = useRef<number | null>(null);
  const lookTouch = useRef<{ id: number; x: number; y: number } | null>(null);
  const fireTouch = useRef<{ id: number; x: number; y: number } | null>(null);

  const maxRadius = 42;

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
    // Screen Y down is backward (-Y in movement)
    onMove(dx / maxRadius, -dy / maxRadius);
  };

  const resetJoystick = () => {
    joyTouchId.current = null;
    setKnob({ x: 0, y: 0 });
    onMove(0, 0);
  };

  return (
    <>
      {/* Full-screen touch look zone behind buttons/joystick (supports simultaneous multi-touch with left joystick) */}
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
        <div
          className="touch-joystick-knob"
          style={{ transform: `translate(${knob.x}px, ${knob.y}px)` }}
        />
      </div>

      {/* Right Action Buttons (drag on SHOOT also aims camera simultaneously) */}
      <div className="touch-actions">
        <button
          type="button"
          className="touch-btn touch-btn-small"
          onTouchStart={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onToggleWeapon();
          }}
        >
          {weapon === 'ar' ? 'SNIPER' : 'AR'}
        </button>
        <button
          type="button"
          className="touch-btn touch-btn-small"
          onTouchStart={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onReload();
          }}
        >
          RELOAD
        </button>
        <button
          type="button"
          className={`touch-btn touch-btn-small ${ads ? 'active' : ''}`}
          onTouchStart={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onToggleAds();
          }}
        >
          ADS
        </button>
        <button
          type="button"
          className="touch-btn touch-btn-jump"
          onTouchStart={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onJump();
          }}
        >
          JUMP
        </button>
        <button
          type="button"
          className="touch-btn touch-btn-fire"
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
          SHOOT
        </button>
      </div>
    </>
  );
}
