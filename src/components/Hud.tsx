import { WEAPONS } from '../shared/weapons';
import type { KillFeedEvent, MatchSnapshot, PlayerState, WeaponId } from '../shared/types';
import { Minimap } from './Minimap';
import { TouchControls } from './TouchControls';

interface HudProps {
  snapshot: MatchSnapshot | null;
  localId: string | null;
  killFeed: KillFeedEvent[];
  ammoState: { ammo: number; maxAmmo: number; reloading: boolean; weapon: WeaponId };
  locked: boolean;
  isTouch: boolean;
  sniperScope: boolean;
  hitmarker: 'normal' | 'headshot' | null;
  damageFlash: boolean;
  killBanner: string | null;
  showBoard: boolean;
  matchResult: { winnerName: string; payoutLofi: number; leaderboard: PlayerState[] } | null;
  onDismissResult: () => void;
  onRequestLock: () => void;
  onTouchMove: (x: number, y: number) => void;
  onTouchLook: (dx: number, dy: number) => void;
  onTouchFire: (active: boolean) => void;
  onTouchJump: () => void;
  onTouchReload: () => void;
  onTouchToggleAds: () => void;
  onTouchToggleWeapon: () => void;
  onTouchSlide: () => void;
}

export function Hud({
  snapshot,
  localId,
  killFeed,
  ammoState,
  locked,
  isTouch,
  sniperScope,
  hitmarker,
  damageFlash,
  killBanner,
  showBoard,
  matchResult,
  onDismissResult,
  onRequestLock,
  onTouchMove,
  onTouchLook,
  onTouchFire,
  onTouchJump,
  onTouchReload,
  onTouchToggleAds,
  onTouchToggleWeapon,
  onTouchSlide,
}: HudProps) {
  const me = snapshot?.players.find((p) => p.id === localId);
  const mins = Math.floor((snapshot?.timeRemainingSec ?? 0) / 60);
  const secs = String((snapshot?.timeRemainingSec ?? 0) % 60).padStart(2, '0');
  const hp = me?.hp ?? 100;
  const maxHp = me?.maxHp ?? 100;

  return (
    <div className="hud-overlay">
      {damageFlash && <div className="damage-vignette" />}

      {/* Top Left Minimap */}
      {snapshot && <Minimap players={snapshot.players} localId={localId} />}

      {/* Top Center Match Bar */}
      <div className="match-bar">
        <span className="match-timer">
          {mins}:{secs}
        </span>
        <span className="match-pot">
          POT: {snapshot?.potLofi ?? 0} $LOFI ({snapshot?.mode === 'staked' ? 'STAKED' : 'FREE'})
        </span>
        <span className="match-bounty">BOUNTY: +{me?.bountyLofi ?? 0} $LOFI</span>
      </div>

      {/* Top Right Kill Feed */}
      <div className="kill-feed">
        {killFeed.map((k) => (
          <div key={k.id} className="kill-feed-item">
            <strong>{k.killerName}</strong> [{WEAPONS[k.weapon].name}
            {k.headshot ? ' · HS' : ''}] <strong>{k.victimName}</strong>{' '}
            <span className="kill-bounty">+{k.bountyLofi} $LOFI</span>
          </div>
        ))}
      </div>

      {/* Center Reticle & Banners */}
      {locked && (me ? me.alive : true) && !sniperScope && <div className="crosshair" />}
      {locked && sniperScope && <div className="sniper-scope" />}
      {hitmarker && <div className={`hitmarker ${hitmarker === 'headshot' ? 'headshot' : ''}`} />}
      {killBanner && <div className="kill-banner">{killBanner}</div>}

      {/* Bottom Left Health & K/D */}
      <div className="hud-panel hud-health">
        <div className="hud-meta">
          HP {hp} / {maxHp} · K/D {me?.kills ?? 0}/{me?.deaths ?? 0} · STREAK {me?.streak ?? 0}
        </div>
        <div className="hp-track">
          <div className={`hp-fill ${hp <= 35 ? 'low' : ''}`} style={{ width: `${hp}%` }} />
        </div>
      </div>

      {/* Bottom Right Weapon & Ammo */}
      <div className="hud-panel hud-ammo">
        <div className="weapon-name">
          [{WEAPONS[ammoState.weapon].slot}] {WEAPONS[ammoState.weapon].name}
        </div>
        <div className="ammo-count">
          {ammoState.reloading ? 'RELOADING...' : `${ammoState.ammo} / ${ammoState.maxAmmo}`}
        </div>
      </div>

      {/* Touchscreen Controls */}
      {isTouch && locked && !matchResult && (
        <TouchControls
          weapon={ammoState.weapon}
          ads={sniperScope}
          onMove={onTouchMove}
          onLook={onTouchLook}
          onFire={onTouchFire}
          onJump={onTouchJump}
          onReload={onTouchReload}
          onToggleAds={onTouchToggleAds}
          onToggleWeapon={onTouchToggleWeapon}
          onSlide={onTouchSlide}
        />
      )}

      {/* Eliminated Overlay */}
      {me && !me.alive && <div className="eliminated-overlay">ELIMINATED · RESPAWNING IN 3s...</div>}

      {/* Click/Tap-to-Play Prompt */}
      {!locked && !matchResult && (
        <div
          className="interactive lock-backdrop"
          onClick={onRequestLock}
          onTouchStart={(e) => {
            e.preventDefault();
            onRequestLock();
          }}
        >
          <div className="card lock-card">
            <h2>{isTouch ? 'Tap Screen to Play' : 'Click to Play'}</h2>
          </div>
        </div>
      )}

      {/* TAB Scoreboard */}
      {showBoard && snapshot && (
        <div className="modal-backdrop">
          <div className="card scoreboard-card">
            <h3>Scoreboard</h3>
            <table className="scoreboard-table">
              <thead>
                <tr>
                  <th>Player</th>
                  <th>K / D</th>
                  <th>$LOFI</th>
                </tr>
              </thead>
              <tbody>
                {[...snapshot.players]
                  .sort((a, b) => b.kills - a.kills || a.deaths - b.deaths)
                  .map((p) => (
                    <tr key={p.id} className={p.id === localId ? 'is-me' : ''}>
                      <td>{p.name}</td>
                      <td>
                        {p.kills} / {p.deaths}
                      </td>
                      <td className="bounty-cell">+{p.bountyLofi}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Match Complete Card */}
      {matchResult && (
        <div className="interactive modal-backdrop">
          <div className="card payout-card">
            <h2>{matchResult.winnerName} Wins</h2>
            <p className="payout-pot">{matchResult.payoutLofi} $LOFI</p>
            <button className="btn btn-primary" onClick={onDismissResult}>
              Next Match
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
