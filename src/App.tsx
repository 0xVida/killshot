import { useCallback, useEffect, useRef, useState } from 'react';
import { BriefingIntro } from './components/BriefingIntro';
import { Hud } from './components/Hud';
import { Lobby } from './components/Lobby';
import { ArenaEngine } from './game/ArenaEngine';
import { soundFX } from './game/sound';
import { fetchHealth, fetchWallet } from './services/api';
import type {
  BountyStreamItem,
  HealthStatus,
  KillFeedEvent,
  MatchMode,
  MatchSnapshot,
  PlayerState,
  ServerMessage,
  WalletState,
  WeaponId,
} from './shared/types';

export default function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<ArenaEngine | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const playerIdRef = useRef<string | null>(null);
  const matchEndedRef = useRef(false);
  const matchModeRef = useRef<MatchMode>('free');
  const weaponRef = useRef<WeaponId>('ar');

  const isAutoDeploy = window.location.search.includes('autodeploy');
  const [screen, setScreen] = useState<'lobby' | 'briefing' | 'playing'>(() =>
    isAutoDeploy ? 'playing' : 'lobby',
  );
  const [matchMode, setMatchMode] = useState<MatchMode>('free');
  const [skinIndex, setSkinIndex] = useState(0);
  const [weapon, setWeapon] = useState<WeaponId>('ar');
  const [name, setName] = useState('Ghost-01');
  const [walletId, setWalletId] = useState(() => {
    const saved = localStorage.getItem('killshot_wallet_id');
    if (saved) return saved;
    const next = `w_${Math.random().toString(36).slice(2, 12)}`;
    localStorage.setItem('killshot_wallet_id', next);
    return next;
  });
  const [wallet, setWallet] = useState<WalletState | null>(null);
  const [health, setHealth] = useState<HealthStatus | null>(null);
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
    mode?: MatchMode;
    payoutCkb: number;
    paymentHash?: string;
    explorerUrl?: string;
    leaderboard: PlayerState[];
  } | null>(null);

  useEffect(() => {
    void fetchHealth().then(setHealth);
    void fetchWallet(walletId).then(setWallet);
  }, [walletId]);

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
          walletId,
        }),
      );
    };

    ws.onmessage = (evt) => {
      let msg: ServerMessage;
      try {
        msg = JSON.parse(evt.data as string) as ServerMessage;
      } catch {
        return;
      }
      if (msg.type === 'welcome') {
        playerIdRef.current = msg.playerId;
        matchModeRef.current = msg.mode;
        setMatchMode(msg.mode);
        if (typeof msg.walletBalanceCkb === 'number') {
          setWallet((prev) => (prev ? { ...prev, balanceCkb: msg.walletBalanceCkb! } : prev));
        } else {
          void fetchWallet(walletId).then(setWallet);
        }
      } else if (msg.type === 'snapshot') {
        if (matchEndedRef.current) return;
        setSnapshot(msg.snapshot);
        const me = msg.snapshot.players.find((p) => p.id === playerIdRef.current);
        engineRef.current?.syncLocalPlayer(me);
        engineRef.current?.syncRemotePlayers(msg.snapshot.players, playerIdRef.current);
      } else if (msg.type === 'shot_fx') {
        if (matchEndedRef.current) return;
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
            const suffix = matchModeRef.current === 'staked' ? ' +5 CKB' : '';
            setKillBanner(msg.headshot ? `HEADSHOT ELIMINATION${suffix}` : `ELIMINATED${suffix}`);
            setTimeout(() => setKillBanner(null), 1400);
          }
        } else if (msg.targetId === playerIdRef.current) {
          soundFX.playDamage();
          setDamageFlash(true);
          setTimeout(() => setDamageFlash(false), 180);
        }
      } else if (msg.type === 'kill_feed') {
        if (matchEndedRef.current) return;
        setKillFeed((prev) => [msg.event, ...prev].slice(0, 5));
      } else if (msg.type === 'bounty_claimed') {
        if (typeof msg.walletBalanceCkb === 'number') {
          setWallet((prev) => (prev ? { ...prev, balanceCkb: msg.walletBalanceCkb! } : prev));
        }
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
        if (matchEndedRef.current) return;
        document.exitPointerLock?.();
        matchEndedRef.current = true;
        engineRef.current?.setMatchEnded(true);
        if (typeof msg.walletBalanceCkb === 'number') {
          setWallet((prev) => (prev ? { ...prev, balanceCkb: msg.walletBalanceCkb! } : prev));
        }
        setMatchResult({
          winnerId: msg.winnerId,
          winnerName: msg.winnerName,
          mode: msg.mode,
          payoutCkb: msg.payoutCkb,
          paymentHash: msg.paymentHash,
          explorerUrl: msg.explorerUrl,
          leaderboard: msg.leaderboard,
        });
      }
    };

    ws.onerror = () => {
      if (wsRef.current === ws) {
        setScreen('lobby');
      }
    };

    return () => {
      ws.close();
      if (wsRef.current === ws) wsRef.current = null;
    };
  }, [screen === 'lobby' ? 'lobby' : 'active']);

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
      setScreen('playing');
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
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'leave' }));
    }
    matchEndedRef.current = false;
    engineRef.current?.setMatchEnded(false);
    setMatchResult(null);
    setSnapshot(null);
    setKillFeed([]);
    setBountyStream([]);
    setLocked(false);
    setScreen('lobby');
    void fetchWallet(walletId).then(setWallet);
  }, [walletId]);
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
      <div className="ks-rotate-gate" aria-hidden="true">
        <div className="ks-loading-grid" aria-hidden="true" />
        <div className="ks-loading-lockup">
          <span className="ks-loading-tag">GHOST TOWN · SECTOR 04</span>
          <h1 className="ks-loading-brand">KILLSHOT</h1>
        </div>
        <div className="ks-rotate-body">
          <svg viewBox="0 0 64 64" width="46" height="46" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
            <rect x="20" y="10" width="24" height="44" rx="4" />
            <circle cx="32" cy="46" r="1.5" fill="currentColor" />
            <path d="M49 20a20 20 0 0 1 0 24" />
            <polyline points="50 15 49 21 55 20" />
          </svg>
          <div className="ks-rotate-title">ROTATE TO LANDSCAPE</div>
          <div className="ks-rotate-sub">Turn your phone sideways to play</div>
        </div>
        <div className="ks-rotate-tip">
          ADD TO HOME SCREEN FOR FULLSCREEN PLAY
        </div>
      </div>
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
          walletId={walletId}
          wallet={wallet}
          onWalletUpdate={setWallet}
          onWalletRestore={(nextId, nextWallet) => {
            localStorage.setItem('killshot_wallet_id', nextId);
            setWalletId(nextId);
            setWallet(nextWallet);
          }}
          health={health}
          skinIndex={skinIndex}
          weapon={weapon}
          onSelectLoadout={handleSelectLoadout}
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
          stakeCkb={health?.stakeCkb ?? 50}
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
