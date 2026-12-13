import { useCallback, useEffect, useRef, useState } from 'react';
import { CharacterShowroom } from './components/CharacterShowroom';
import { EnvironmentShowcase } from './components/EnvironmentShowcase';
import { Hud } from './components/Hud';
import { Lobby } from './components/Lobby';
import { NewPacksShowcase } from './components/NewPacksShowcase';
import { ArenaEngine } from './game/ArenaEngine';
import { soundFX } from './game/sound';
import {
  checkEntryStatus,
  createMatchEntry,
  fetchHealth,
  simulateEntryPayment,
} from './services/api';
import type {
  HealthStatus,
  KillFeedEvent,
  MatchMode,
  MatchSnapshot,
  PlayerState,
  ServerMessage,
  FiberEntryResponse,
  WeaponId,
} from './shared/types';

export default function App() {
  if (window.location.search.includes('showroom')) {
    return <CharacterShowroom />;
  }
  if (window.location.search.includes('newpacks')) {
    return <NewPacksShowcase />;
  }
  if (window.location.search.includes('showcase')) {
    return <EnvironmentShowcase />;
  }

  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<ArenaEngine | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const playerIdRef = useRef<string | null>(null);

  const [screen, setScreen] = useState<'lobby' | 'playing'>('lobby');
  const [matchMode, setMatchMode] = useState<MatchMode>('free');
  const [name, setName] = useState('Ghost-01');
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [entry, setEntry] = useState<FiberEntryResponse | null>(null);
  const [entryPaid, setEntryPaid] = useState(false);
  const [loadingEntry, setLoadingEntry] = useState(false);

  const [snapshot, setSnapshot] = useState<MatchSnapshot | null>(null);
  const [killFeed, setKillFeed] = useState<KillFeedEvent[]>([]);
  const [ammoState, setAmmoState] = useState({
    ammo: 30,
    maxAmmo: 30,
    reloading: false,
    weapon: 'ar' as WeaponId,
  });
  const [locked, setLocked] = useState(() => window.location.search.includes('autodeploy'));
  const [sniperScope, setSniperScope] = useState(false);
  const [hitmarker, setHitmarker] = useState<'normal' | 'headshot' | null>(null);
  const [damageFlash, setDamageFlash] = useState(false);
  const [killBanner, setKillBanner] = useState<string | null>(null);
  const [showBoard, setShowBoard] = useState(false);
  const [arenaLoading, setArenaLoading] = useState(true);
  const isTouch =
    typeof window !== 'undefined' &&
    ('ontouchstart' in window || navigator.maxTouchPoints > 0 || window.matchMedia?.('(pointer: coarse)').matches);
  const [matchResult, setMatchResult] = useState<{
    winnerName: string;
    payoutCkb: number;
    leaderboard: PlayerState[];
  } | null>(null);

  useEffect(() => {
    void fetchHealth().then(setHealth);
    if (window.location.search.includes('autodeploy')) {
      setScreen('playing');
    }
  }, []);

  useEffect(() => {
    if (!entry || entryPaid) return;
    const timer = setInterval(async () => {
      const status = await checkEntryStatus(entry.paymentHash);
      if (status.paid) {
        setEntryPaid(true);
        clearInterval(timer);
      }
    }, 1200);
    return () => clearInterval(timer);
  }, [entry, entryPaid]);

  useEffect(() => {
    const onTab = (e: KeyboardEvent) => {
      if (e.code === 'Tab' && screen === 'playing') {
        e.preventDefault();
        setShowBoard(e.type === 'keydown');
      }
    };
    window.addEventListener('keydown', onTab);
    window.addEventListener('keyup', onTab);
    return () => {
      window.removeEventListener('keydown', onTab);
      window.removeEventListener('keyup', onTab);
    };
  }, [screen]);

  const handleCreateEntry = async () => {
    setLoadingEntry(true);
    try {
      const data = await createMatchEntry(name, health?.stakeCkb ?? 50);
      setEntry(data);
      setEntryPaid(false);
    } finally {
      setLoadingEntry(false);
    }
  };

  const handleSimulatePay = async () => {
    if (!entry) return;
    await simulateEntryPayment(entry.paymentHash);
    setEntryPaid(true);
  };

  const joinMatch = (mode: MatchMode) => {
    setMatchMode(mode);
    setScreen('playing');
  };

  const handleDismissResult = useCallback(() => setMatchResult(null), []);
  const handleRequestLock = useCallback(() => {
    if (isTouch) engineRef.current?.enableTouchPlay();
    else engineRef.current?.requestLock();
  }, [isTouch]);
  const handleTouchMove = useCallback((x: number, y: number) => engineRef.current?.setTouchMove(x, y), []);
  const handleTouchLook = useCallback((dx: number, dy: number) => engineRef.current?.addTouchLook(dx, dy), []);
  const handleTouchFire = useCallback((active: boolean) => engineRef.current?.setTouchFire(active), []);
  const handleTouchJump = useCallback(() => engineRef.current?.triggerJump(), []);
  const handleTouchReload = useCallback(() => engineRef.current?.triggerReload(), []);
  const handleTouchToggleAds = useCallback(() => engineRef.current?.toggleAds(), []);
  const handleTouchToggleWeapon = useCallback(() => engineRef.current?.toggleWeapon(), []);
  const handleTouchSlide = useCallback(() => engineRef.current?.triggerSlide(), []);

  useEffect(() => {
    if (screen !== 'playing' || !mountRef.current) return;

    const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${protocol}://${window.location.host}/ws`);
    wsRef.current = ws;

    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'join', name, mode: matchMode, paymentHash: entry?.paymentHash }));
    };

    ws.onmessage = (evt) => {
      const msg = JSON.parse(evt.data as string) as ServerMessage;
      if (msg.type === 'welcome') {
        playerIdRef.current = msg.playerId;
      } else if (msg.type === 'snapshot') {
        setSnapshot(msg.snapshot);
        const me = msg.snapshot.players.find((p) => p.id === playerIdRef.current);
        engineRef.current?.syncLocalPlayer(me);
        engineRef.current?.syncRemotePlayers(msg.snapshot.players, playerIdRef.current);
      } else if (msg.type === 'shot_fx') {
        engineRef.current?.spawnShotEffects(
          msg.origin,
          msg.end,
          msg.weapon,
          msg.shooterId === playerIdRef.current ? undefined : msg.shooterId,
        );
      } else if (msg.type === 'hit') {
        if (msg.killerId === playerIdRef.current) {
          soundFX.playHitmarker(msg.killed, msg.headshot);
          setHitmarker(msg.headshot ? 'headshot' : 'normal');
          setTimeout(() => setHitmarker(null), 130);
          if (msg.killed) {
            setKillBanner(msg.headshot ? 'HEADSHOT ELIMINATION +5 CKB' : 'ELIMINATED +5 CKB');
            setTimeout(() => setKillBanner(null), 1400);
          }
        } else if (msg.targetId === playerIdRef.current) {
          soundFX.playDamage();
          setDamageFlash(true);
          setTimeout(() => setDamageFlash(false), 180);
        }
      } else if (msg.type === 'kill_feed') {
        setKillFeed((prev) => [msg.event, ...prev].slice(0, 5));
      } else if (msg.type === 'match_end') {
        document.exitPointerLock?.();
        setMatchResult({
          winnerName: msg.winnerName,
          payoutCkb: msg.payoutCkb,
          leaderboard: msg.leaderboard,
        });
      }
    };

    const engine = new ArenaEngine(mountRef.current, {
      onStateSync: (position, yaw, pitch, weapon) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'state', position, yaw, pitch, weapon }));
        }
      },
      onShoot: (origin, direction, weapon) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'shoot', origin, direction, weapon }));
        }
      },
      onAmmoChange: (ammo, maxAmmo, reloading, weapon) => {
        setAmmoState({ ammo, maxAmmo, reloading, weapon });
      },
      onPointerLockChange: setLocked,
      onAdsChange: setSniperScope,
      onLoadingChange: setArenaLoading,
    });

    engineRef.current = engine;
    return () => {
      engine.dispose();
      engineRef.current = null;
      ws.close();
      if (wsRef.current === ws) wsRef.current = null;
    };
  }, [screen, matchMode]);

  if (screen === 'lobby') {
    return (
      <Lobby
        name={name}
        onNameChange={setName}
        health={health}
        entry={entry}
        entryPaid={entryPaid}
        loadingEntry={loadingEntry}
        onCreateEntry={handleCreateEntry}
        onSimulatePay={handleSimulatePay}
        onJoinMatch={joinMatch}
      />
    );
  }

  return (
    <div className="arena-root">
      <div ref={mountRef} className="arena-canvas" />
      {arenaLoading && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 50,
            background: '#090b0f',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '14px',
            color: '#f8fafc',
            fontFamily: 'system-ui, sans-serif',
          }}
        >
          <div style={{ fontSize: '20px', fontWeight: 800, letterSpacing: '0.18em' }}>
            LOADING GHOST TOWN
          </div>
          <div style={{ fontSize: '12px', color: '#94a3b8', letterSpacing: '0.08em' }}>
            Preparing weapons, props, and map assets...
          </div>
        </div>
      )}
      <Hud
        snapshot={snapshot}
        localId={playerIdRef.current}
        killFeed={killFeed}
        ammoState={ammoState}
        locked={locked}
        isTouch={isTouch}
        sniperScope={sniperScope}
        hitmarker={hitmarker}
        damageFlash={damageFlash}
        killBanner={killBanner}
        showBoard={showBoard}
        matchResult={matchResult}
        onDismissResult={handleDismissResult}
        onRequestLock={handleRequestLock}
        onTouchMove={handleTouchMove}
        onTouchLook={handleTouchLook}
        onTouchFire={handleTouchFire}
        onTouchJump={handleTouchJump}
        onTouchReload={handleTouchReload}
        onTouchToggleAds={handleTouchToggleAds}
        onTouchToggleWeapon={handleTouchToggleWeapon}
        onTouchSlide={handleTouchSlide}
      />
    </div>
  );
}
