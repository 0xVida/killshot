import { useCallback, useEffect, useRef, useState } from 'react';
import { BriefingIntro } from './components/BriefingIntro';
import { CharacterShowroom } from './components/CharacterShowroom';
import { EnvironmentShowcase } from './components/EnvironmentShowcase';
import { Hud } from './components/Hud';
import { Lobby } from './components/Lobby';
import { NewPacksShowcase } from './components/NewPacksShowcase';
import { ArenaEngine } from './game/ArenaEngine';
import { soundFX } from './game/sound';
import { checkEntryStatus, createMatchEntry, fetchHealth } from './services/api';
import type {
  BountyStreamItem,
  FiberEntryResponse,
  HealthStatus,
  KillFeedEvent,
  MatchMode,
  MatchSnapshot,
  PlayerState,
  ServerMessage,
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
  const matchEndedRef = useRef(false);
  const weaponRef = useRef<WeaponId>('ar');

  const isAutoDeploy = window.location.search.includes('autodeploy');
  const [screen, setScreen] = useState<'lobby' | 'briefing' | 'playing'>(() =>
    isAutoDeploy ? 'playing' : 'lobby',
  );
  const [matchMode, setMatchMode] = useState<MatchMode>('free');
  const [skinIndex, setSkinIndex] = useState(0);
  const [weapon, setWeapon] = useState<WeaponId>('ar');
  const [name, setName] = useState('Ghost-01');
  const [payoutPubkey, setPayoutPubkey] = useState(() => localStorage.getItem('killshot_fiber_pubkey') || '');
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [entry, setEntry] = useState<FiberEntryResponse | null>(null);
  const [entryPaid, setEntryPaid] = useState(false);
  const [entryError, setEntryError] = useState<string | null>(null);
  const [loadingEntry, setLoadingEntry] = useState(false);
  const [bountyStream, setBountyStream] = useState<BountyStreamItem[]>([]);

  const [snapshot, setSnapshot] = useState<MatchSnapshot | null>(null);
  const [killFeed, setKillFeed] = useState<KillFeedEvent[]>([]);
  const [ammoState, setAmmoState] = useState({
    ammo: 30,
    maxAmmo: 30,
    reloading: false,
    weapon: 'ar' as WeaponId,
  });
  const [locked, setLocked] = useState(() => isAutoDeploy);
  const [sniperScope, setSniperScope] = useState(false);
  const [crouched, setCrouched] = useState(false);
  const [hitmarker, setHitmarker] = useState<'normal' | 'headshot' | null>(null);
  const [damageFlash, setDamageFlash] = useState(false);
  const [killBanner, setKillBanner] = useState<string | null>(null);
  const [showBoard, setShowBoard] = useState(false);
  const [arenaLoading, setArenaLoading] = useState(true);
  const [loadProgress, setLoadProgress] = useState(14);
  const isTouch =
    typeof window !== 'undefined' &&
    ('ontouchstart' in window || navigator.maxTouchPoints > 0 || window.matchMedia?.('(pointer: coarse)').matches);
  const [matchResult, setMatchResult] = useState<{
    winnerId?: string;
    winnerName: string;
    payoutCkb: number;
    paymentHash?: string;
    explorerUrl?: string;
    leaderboard: PlayerState[];
  } | null>(null);

  useEffect(() => {
    void fetchHealth().then(setHealth);
  }, []);

  useEffect(() => {
    if (!arenaLoading) {
      setLoadProgress(100);
      return;
    }
    const timer = setInterval(() => {
      setLoadProgress((prev) => (prev >= 96 ? 96 : prev + Math.max(1, Math.round((96 - prev) * 0.14))));
    }, 90);
    return () => clearInterval(timer);
  }, [arenaLoading]);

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

  useEffect(() => {
    if (!mountRef.current) return;
    const engine = new ArenaEngine(mountRef.current, {
      onStateSync: (position, yaw, pitch, weapon) => {
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'state', position, yaw, pitch, weapon }));
        }
      },
      onShoot: (origin, direction, weapon) => {
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'shoot', origin, direction, weapon }));
        }
      },
      onAmmoChange: (ammo, maxAmmo, reloading, weapon) => {
        weaponRef.current = weapon;
        setAmmoState({ ammo, maxAmmo, reloading, weapon });
      },
      onPointerLockChange: setLocked,
      onAdsChange: setSniperScope,
      onCrouchChange: setCrouched,
      onLoadingChange: setArenaLoading,
    });
    engine.setIntroMode(isAutoDeploy ? null : 'lobby');
    engineRef.current = engine;
    return () => {
      engine.dispose();
      engineRef.current = null;
    };
  }, [isAutoDeploy]);

  useEffect(() => {
    engineRef.current?.setIntroMode(screen === 'playing' ? null : screen);
  }, [screen]);

  useEffect(() => {
    if (screen === 'lobby') return;

    const envWs = import.meta.env.VITE_WS_URL as string | undefined;
    const envApi = import.meta.env.VITE_API_URL as string | undefined;
    const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const wsUrl = envWs
      ? envWs
      : envApi
        ? `${envApi.replace(/^http/, 'ws').replace(/\/+$/, '')}/ws`
        : `${protocol}://${window.location.host}/ws`;
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          type: 'join',
          name,
          mode: matchMode,
          paymentHash: entry?.paymentHash,
          payoutPubkey: payoutPubkey.trim() || undefined,
        }),
      );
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
        if (matchEndedRef.current) return;
        if (msg.killerId === playerIdRef.current) {
          if (msg.headshot && weaponRef.current === 'sniper') {
            soundFX.playSniperHeadshot();
          }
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
      } else if (msg.type === 'bounty_claimed') {
        const item: BountyStreamItem = {
          id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          amountCkb: msg.amountCkb,
          paymentHash: msg.paymentHash,
          explorerUrl: msg.explorerUrl,
          error: msg.error,
          timestamp: Date.now(),
        };
        setBountyStream((prev) => [item, ...prev].slice(0, 4));
      } else if (msg.type === 'match_end') {
        document.exitPointerLock?.();
        matchEndedRef.current = true;
        engineRef.current?.setMatchEnded(true);
        setMatchResult({
          winnerId: msg.winnerId,
          winnerName: msg.winnerName,
          payoutCkb: msg.payoutCkb,
          paymentHash: msg.paymentHash,
          explorerUrl: msg.explorerUrl,
          leaderboard: msg.leaderboard,
        });
      }
    };

    return () => {
      ws.close();
      if (wsRef.current === ws) wsRef.current = null;
    };
  }, [screen === 'lobby' ? 'lobby' : 'active', matchMode]);

  const handleCreateEntry = async () => {
    setLoadingEntry(true);
    setEntryError(null);
    try {
      const data = await createMatchEntry(name, health?.stakeCkb ?? 50);
      setEntry(data);
      setEntryPaid(false);
    } catch (err) {
      setEntryError(err instanceof Error ? err.message : 'Failed to create Fiber invoice');
    } finally {
      setLoadingEntry(false);
    }
  };

  const handlePayoutPubkeyChange = useCallback((val: string) => {
    setPayoutPubkey(val);
    localStorage.setItem('killshot_fiber_pubkey', val);
  }, []);

  const handleSelectLoadout = useCallback((nextSkin: number, nextWeapon: WeaponId) => {
    setSkinIndex(nextSkin);
    setWeapon(nextWeapon);
    engineRef.current?.setLobbyLoadout(nextSkin, nextWeapon);
  }, []);

  const joinMatch = (mode: MatchMode) => {
    setMatchMode(mode);
    setScreen('briefing');
  };

  const handleBriefingComplete = useCallback(
    (userGesture: boolean) => {
      setScreen((prev) => (prev === 'playing' ? prev : 'playing'));
      engineRef.current?.setIntroMode(null);
      if (userGesture) {
        if (isTouch) engineRef.current?.enableTouchPlay();
        else engineRef.current?.requestLock();
      }
    },
    [isTouch],
  );

  const handleDismissResult = useCallback(() => {
    matchEndedRef.current = false;
    engineRef.current?.setMatchEnded(false);
    setMatchResult(null);
  }, []);

  const handleReturnToLobby = useCallback(() => {
    matchEndedRef.current = false;
    engineRef.current?.setMatchEnded(false);
    setMatchResult(null);
    setSnapshot(null);
    setKillFeed([]);
    setBountyStream([]);
    setLocked(false);
    setScreen('lobby');
  }, []);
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

  return (
    <div className="arena-root">
      <div ref={mountRef} className="arena-canvas" />

      {arenaLoading && (
        <div className="ks-loading">
          <div className="ks-loading-grid" aria-hidden="true" />
          <div className="ks-loading-lockup">
            <span className="ks-loading-tag">GHOST TOWN · SECTOR 04</span>
            <h1 className="ks-loading-brand">KILLSHOT</h1>
          </div>
          <div className="ks-loading-bottom">
            <div className="ks-loading-meta">
              <div className="ks-loading-pct-chip">
                <span className="ks-loading-pct">{loadProgress}%</span>
                <span className="ks-loading-status">INITIALIZING</span>
              </div>
              <div className="ks-loading-telemetry">SECTOR 04 · STREAMING ASSETS</div>
            </div>
            <div className="ks-loading-edge-bar">
              <div className="ks-loading-edge-fill" style={{ width: `${loadProgress}%` }} />
            </div>
          </div>
        </div>
      )}

      {!arenaLoading && screen === 'lobby' && (
        <Lobby
          name={name}
          onNameChange={setName}
          payoutPubkey={payoutPubkey}
          onPayoutPubkeyChange={handlePayoutPubkeyChange}
          health={health}
          entry={entry}
          entryPaid={entryPaid}
          entryError={entryError}
          loadingEntry={loadingEntry}
          skinIndex={skinIndex}
          weapon={weapon}
          onSelectLoadout={handleSelectLoadout}
          onCreateEntry={handleCreateEntry}
          onJoinMatch={joinMatch}
        />
      )}

      {!arenaLoading && screen === 'briefing' && (
        <BriefingIntro
          players={snapshot?.players ?? []}
          localId={playerIdRef.current}
          mode={matchMode}
          stakeCkb={health?.stakeCkb ?? 50}
          fiberConnected={Boolean(health?.fiber.connected)}
          onComplete={handleBriefingComplete}
        />
      )}

      {screen === 'playing' && (
        <Hud
          snapshot={snapshot}
          localId={playerIdRef.current}
          killFeed={killFeed}
          ammoState={ammoState}
          locked={locked}
          isTouch={isTouch}
          sniperScope={sniperScope}
          crouched={crouched}
          hitmarker={hitmarker}
          damageFlash={damageFlash}
          killBanner={killBanner}
          bountyStream={bountyStream}
          showBoard={showBoard}
          matchResult={matchResult}
          onDismissResult={handleDismissResult}
          onReturnToLobby={handleReturnToLobby}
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
      )}
    </div>
  );
}
