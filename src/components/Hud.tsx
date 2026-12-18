import { useEffect, useState } from 'react';
import { WEAPONS } from '../shared/weapons';
import type { BountyStreamItem, KillFeedEvent, MatchSnapshot, PlayerState, WeaponId } from '../shared/types';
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
  crouched: boolean;
  hitmarker: 'normal' | 'headshot' | null;
  damageFlash: boolean;
  killBanner: string | null;
  bountyStream: BountyStreamItem[];
  showBoard: boolean;
  stakeCkb?: number;
  matchResult: {
    winnerId?: string;
    winnerName: string;
    mode?: 'free' | 'staked';
    payoutCkb: number;
    paymentHash?: string;
    explorerUrl?: string;
    leaderboard: PlayerState[];
  } | null;
  onDismissResult: () => void;
  onReturnToLobby: () => void;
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
  crouched,
  hitmarker,
  damageFlash,
  killBanner,
  bountyStream,
  showBoard,
  stakeCkb = 50,
  matchResult,
  onDismissResult,
  onReturnToLobby,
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

  const [respawnMs, setRespawnMs] = useState(3000);
  const [deathKey, setDeathKey] = useState(0);

  useEffect(() => {
    if (!me || me.alive) {
      setRespawnMs(3000);
      return;
    }
    const start = performance.now();
    setDeathKey(start);
    setRespawnMs(3000);
    const id = window.setInterval(() => {
      const rem = Math.max(0, 3000 - (performance.now() - start));
      setRespawnMs(rem);
    }, 100);
    return () => window.clearInterval(id);
  }, [me?.alive]);

  const lastDeath = killFeed.find((k) => k.victimId === localId);
  const latestBounty = bountyStream[0] ?? null;
  const sortedPlayers = snapshot
    ? [...snapshot.players].sort((a, b) => b.kills - a.kills || a.deaths - b.deaths || b.bountyCkb - a.bountyCkb)
    : [];

  const resultSorted = matchResult
    ? [...matchResult.leaderboard].sort((a, b) => b.kills - a.kills || a.deaths - b.deaths)
    : [];
  const myPlaceIdx = resultSorted.findIndex((p) => p.id === localId);
  const placeLabel =
    myPlaceIdx === 0 ? '1ST PLACE' : myPlaceIdx === 1 ? '2ND PLACE' : myPlaceIdx === 2 ? '3RD PLACE' : `${myPlaceIdx + 1}TH PLACE`;

  return (
    <div className="hud-overlay">
      {damageFlash && <div className="damage-vignette" />}
      {snapshot && <Minimap players={snapshot.players} localId={localId} />}
      <div className="ks-top-center">
        <div className="match-bar">
          <span className="match-timer">
            {mins}:{secs}
          </span>
          <span className="match-pot">
            {snapshot?.mode === 'staked' ? `STAKE: ${me?.stakeRemaining ?? 0} CKB` : 'PRACTICE'}
          </span>
          {snapshot?.mode === 'staked' && (
            <span className="match-bounty">+{me?.bountyCkb ?? 0} CKB</span>
          )}
        </div>
        {latestBounty && (
          <div key={latestBounty.id} className={`ks-fiber-chip ${latestBounty.error ? 'is-err' : 'is-ok'}`}>
            {latestBounty.error ? (
              <span>FIBER ERR · {latestBounty.error}</span>
            ) : (
              <a
                href={latestBounty.explorerUrl || 'https://pudge.explorer.nervos.org/'}
                target="_blank"
                rel="noreferrer"
                className="ks-bounty-link"
              >
                <span className="ks-bounty-amt">⚡ +{latestBounty.amountCkb} CKB SETTLED</span>
                <span className="ks-bounty-hash">{(latestBounty.paymentHash || '').slice(0, 10)}… ↗</span>
              </a>
            )}
          </div>
        )}
      </div>
      <div className="ks-killfeed">
        {killFeed.slice(0, 4).map((k) => {
          const isMine = k.killerId === localId;
          const isMeVictim = k.victimId === localId;
          return (
            <div
              key={k.id}
              className={`ks-kf-row ${isMine ? 'is-mine' : isMeVictim ? 'is-victim' : ''}`}
            >
              <span className="ks-kf-killer">{k.killerName}</span>
              <span className="ks-kf-wpn">
                [{k.weapon === 'sniper' ? 'SR' : 'AR'}
                {k.headshot ? '·HS' : ''}]
              </span>
              <span className="ks-kf-victim">{k.victimName}</span>
              {isMine && <span className="ks-kf-ckb">+{k.bountyCkb}</span>}
            </div>
          );
        })}
      </div>
      {locked && (me ? me.alive : true) && !sniperScope && (
        <div className={`crosshair ${crouched ? 'is-crouched' : ''}`}>
          <span className="ch-tick ch-t" />
          <span className="ch-tick ch-b" />
          <span className="ch-tick ch-l" />
          <span className="ch-tick ch-r" />
          <span className="ch-dot" />
        </div>
      )}
      {locked && sniperScope && ammoState.weapon === 'sniper' && (
        <div className="sniper-scope" aria-hidden="true">
          <div className="sniper-scope-ring">
            <svg viewBox="0 0 280 280" width="280" height="280" className="sniper-scope-svg">
              <circle cx="140" cy="140" r="136" fill="none" stroke="rgba(248, 250, 252, 0.72)" strokeWidth="1.5" />
              <circle cx="140" cy="140" r="132" fill="none" stroke="rgba(16, 185, 129, 0.28)" strokeWidth="0.75" />
              <line x1="6" y1="140" x2="128" y2="140" stroke="rgba(248, 250, 252, 0.78)" strokeWidth="1" />
              <line x1="152" y1="140" x2="274" y2="140" stroke="rgba(248, 250, 252, 0.78)" strokeWidth="1" />
              <line x1="140" y1="6" x2="140" y2="128" stroke="rgba(248, 250, 252, 0.78)" strokeWidth="1" />
              <line x1="140" y1="152" x2="140" y2="274" stroke="rgba(248, 250, 252, 0.78)" strokeWidth="1" />
              <line x1="92" y1="136" x2="92" y2="144" stroke="rgba(248, 250, 252, 0.65)" strokeWidth="1" />
              <line x1="112" y1="137" x2="112" y2="143" stroke="rgba(248, 250, 252, 0.65)" strokeWidth="1" />
              <line x1="168" y1="137" x2="168" y2="143" stroke="rgba(248, 250, 252, 0.65)" strokeWidth="1" />
              <line x1="188" y1="136" x2="188" y2="144" stroke="rgba(248, 250, 252, 0.65)" strokeWidth="1" />
              <line x1="136" y1="92" x2="144" y2="92" stroke="rgba(248, 250, 252, 0.65)" strokeWidth="1" />
              <line x1="137" y1="112" x2="143" y2="112" stroke="rgba(248, 250, 252, 0.65)" strokeWidth="1" />
              <line x1="137" y1="168" x2="143" y2="168" stroke="rgba(248, 250, 252, 0.65)" strokeWidth="1" />
              <line x1="136" y1="188" x2="144" y2="188" stroke="rgba(248, 250, 252, 0.65)" strokeWidth="1" />
              <line x1="140" y1="4" x2="140" y2="14" stroke="#10b981" strokeWidth="1.5" />
              <line x1="140" y1="266" x2="140" y2="276" stroke="#10b981" strokeWidth="1.5" />
              <line x1="4" y1="140" x2="14" y2="140" stroke="#10b981" strokeWidth="1.5" />
              <line x1="266" y1="140" x2="276" y2="140" stroke="#10b981" strokeWidth="1.5" />
            </svg>
            <span className="sniper-scope-dot" />
          </div>
        </div>
      )}
      {locked && sniperScope && ammoState.weapon === 'ar' && (
        <div className="ks-ar-ads">
          <div className="ks-ar-reddot" />
        </div>
      )}
      {hitmarker && <div className={`hitmarker ${hitmarker === 'headshot' ? 'headshot' : ''}`} />}
      {killBanner && (
        <div className="ks-medal-pop">
          <div className="ks-medal-icon">✦</div>
          <div className="ks-medal-label">{killBanner}</div>
        </div>
      )}
      <div className="hud-panel hud-health">
        <div className="hud-meta">
          HP {hp} / {maxHp} · K/D {me?.kills ?? 0}/{me?.deaths ?? 0} · STREAK {me?.streak ?? 0}
        </div>
        <div className="hp-track">
          <div className={`hp-fill ${hp <= 35 ? 'low' : ''}`} style={{ width: `${hp}%` }} />
        </div>
      </div>
      <div className="ks-hud-right">
        {!isTouch && (
          <div className="ks-hud-actions interactive">
            <button
              type="button"
              className={`ks-act-btn ${sniperScope ? 'is-active' : ''}`}
              onClick={onTouchToggleAds}
              title="Zoom Aim (Right-Click or Q)"
            >
              [Q] {sniperScope ? 'ZOOMED' : 'AIM'}
            </button>
            <button
              type="button"
              className={`ks-act-btn ${crouched ? 'is-active' : ''}`}
              onClick={onTouchSlide}
              title="Toggle Crouch (C) or Slide (Shift+C)"
            >
              [C] {crouched ? 'CROUCHED' : 'CROUCH'}
            </button>
            <button
              type="button"
              className={`ks-act-btn ${ammoState.reloading ? 'is-active' : ''}`}
              onClick={onTouchReload}
              title="Reload Weapon (R)"
            >
              [R] {ammoState.reloading ? 'RELOADING' : 'RELOAD'}
            </button>
          </div>
        )}
        <div className="hud-panel hud-ammo">
          <div className="weapon-name">
            [{WEAPONS[ammoState.weapon].slot}] {WEAPONS[ammoState.weapon].name}
          </div>
          <div className="ammo-count">
            {ammoState.reloading ? 'RELOADING...' : `${ammoState.ammo} / ${ammoState.maxAmmo}`}
          </div>
        </div>
      </div>
      {isTouch && locked && !matchResult && (
        <TouchControls
          weapon={ammoState.weapon}
          ads={sniperScope}
          crouched={crouched}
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
      {me && !me.alive && !matchResult && (
        <div className="eliminated-overlay">
          <div className="ks-elim-banner">
            <div className="ks-elim-tag">{me.knockedOut ? 'KNOCKED OUT · 0 CKB STAKE LEFT' : 'ELIMINATED'}</div>
            {lastDeath && (
              <div className="ks-elim-by">
                BY <strong>{lastDeath.killerName}</strong> · [{WEAPONS[lastDeath.weapon].name}
                {lastDeath.headshot ? ' · HEADSHOT' : ''}]
              </div>
            )}
            {me.knockedOut ? (
              <button type="button" className="ks-btn ks-btn--stake interactive" onClick={onReturnToLobby}>
                RETURN TO LOBBY
              </button>
            ) : (
              <>
                <div className="ks-elim-timer">REDEPLOYING IN {(respawnMs / 1000).toFixed(1)}S</div>
                <div className="ks-respawn-track">
                  <div key={deathKey} className="ks-respawn-fill" />
                </div>
              </>
            )}
          </div>
        </div>
      )}
      {!locked && !matchResult && !me?.knockedOut && (
        <div
          className="interactive lock-backdrop"
          role="button"
          tabIndex={0}
          onClick={(e) => {
            if ((e.target as HTMLElement).closest('button')) return;
            onRequestLock();
          }}
          onPointerUp={(e) => {
            if (e.pointerType !== 'mouse' && !(e.target as HTMLElement).closest('button')) {
              onRequestLock();
            }
          }}
          onTouchEnd={(e) => {
            if ((e.target as HTMLElement).closest('button')) return;
            e.preventDefault();
            onRequestLock();
          }}
        >
          <div className="ks-modal lock-card">
            <div className="ks-modal-tag">
              {snapshot?.mode === 'staked' ? `STAKED ARENA · ${me?.stakeRemaining ?? 0} CKB LEFT` : 'FREE PRACTICE'}
            </div>
            <svg viewBox="0 0 40 40" width="38" height="38" aria-hidden="true">
              <circle cx="20" cy="20" r="14" fill="none" stroke="#10b981" strokeWidth="1.5" strokeDasharray="6 4" />
              <line x1="20" y1="2" x2="20" y2="10" stroke="#f8fafc" strokeWidth="1.6" />
              <line x1="20" y1="30" x2="20" y2="38" stroke="#f8fafc" strokeWidth="1.6" />
              <line x1="2" y1="20" x2="10" y2="20" stroke="#f8fafc" strokeWidth="1.6" />
              <line x1="30" y1="20" x2="38" y2="20" stroke="#f8fafc" strokeWidth="1.6" />
              <circle cx="20" cy="20" r="2.2" fill="#10b981" />
            </svg>
            <h2 className="ks-modal-title">{isTouch ? 'TAP TO ENGAGE' : 'CLICK TO DEPLOY'}</h2>
            {!isTouch && (
              <div className="ks-kbd-inline">
                <kbd>ARROWS</kbd> Move · <kbd>CLICK</kbd> Fire · <kbd>RMB</kbd> ADS · <kbd>R</kbd> Reload · <kbd>1/2</kbd> Swap
              </div>
            )}
            <div className="ks-lock-cta">▸ {isTouch ? 'TAP SCREEN' : 'CLICK ANYWHERE'}</div>
            <button
              type="button"
              className="ks-copy-btn"
              onPointerUp={(e) => e.stopPropagation()}
              onTouchEnd={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onReturnToLobby();
              }}
            >
              LEAVE MATCH
            </button>
          </div>
        </div>
      )}
      {showBoard && snapshot && (
        <div className="modal-backdrop">
          <div className="ks-modal scoreboard-card">
            <div className="ks-board-head">
              <h3>TACTICAL SCOREBOARD</h3>
              <span className="ks-board-meta">
                {snapshot.mode.toUpperCase()} · {snapshot.potCkb} CKB POT · {mins}:{secs}
              </span>
            </div>
            <table className="scoreboard-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>OPERATOR</th>
                  <th>K / D</th>
                  <th className="ks-hide-sm">RATIO</th>
                  <th className="ks-hide-sm">STREAK</th>
                  <th>CKB</th>
                </tr>
              </thead>
              <tbody>
                {sortedPlayers.map((p, idx) => (
                  <tr key={p.id} className={`${p.id === localId ? 'is-me' : ''} ${!p.alive ? 'is-dead' : ''}`}>
                    <td className={`ks-rank ks-rank--${idx + 1}`}>#{idx + 1}</td>
                    <td>
                      <span className={p.alive ? 'ks-dot-live' : 'ks-dot-off'} />
                      {p.name}
                      {p.id === localId && <span className="ks-badge-you">YOU</span>}
                      {p.isBot && <span className="ks-badge-bot">BOT</span>}
                    </td>
                    <td>
                      {p.kills} / {p.deaths}
                    </td>
                    <td className="ks-hide-sm">{(p.kills / Math.max(1, p.deaths)).toFixed(2)}</td>
                    <td className="ks-hide-sm">{p.streak >= 2 ? `${p.streak}x` : '-'}</td>
                    <td className="bounty-cell">+{p.bountyCkb}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {matchResult && (
        <div className="interactive modal-backdrop ks-postmatch-backdrop">
          <div className="ks-modal payout-card">
            <div className="ks-tri-wrap">
              <div className="ks-tri-glow" />
              <div className={`ks-place-title ${myPlaceIdx === 0 ? 'is-first' : ''}`}>
                {myPlaceIdx >= 0 ? placeLabel : `${matchResult.winnerName} WINS`}
              </div>
              <div className="ks-place-ribbon">
                KILLSHOT · GHOST TOWN · {matchResult.winnerName.toUpperCase()} VICTORY
              </div>
            </div>

            <div className="ks-podium">
              {resultSorted.slice(0, 3).map((p, idx) => (
                <div key={p.id} className={`ks-podium-slot ks-podium--${idx + 1} ${p.id === localId ? 'is-me' : ''}`}>
                  <div className="ks-podium-rank">#{idx + 1}</div>
                  <div className="ks-podium-name">{p.name}</div>
                  <div className="ks-podium-kd">
                    {p.kills}K / {p.deaths}D
                  </div>
                  <div className="ks-podium-ckb">+{p.bountyCkb} CKB</div>
                </div>
              ))}
            </div>

            <div className="ks-postmatch-board">
              <table className="ks-board-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>OPERATOR</th>
                    <th>KILLS</th>
                    <th>DEATHS</th>
                    {matchResult.mode === 'staked' && <th>NET</th>}
                  </tr>
                </thead>
                <tbody>
                  {resultSorted.map((p, idx) => {
                    const isStaked = matchResult.mode === 'staked';
                    const lost = isStaked ? Math.max(0, stakeCkb - (p.stakeRemaining ?? stakeCkb)) : 0;
                    const net = p.bountyCkb - lost;
                    return (
                      <tr key={p.id} className={p.id === localId ? 'is-me' : ''}>
                        <td>{idx + 1}</td>
                        <td>{p.name}</td>
                        <td>{p.kills}</td>
                        <td>{p.deaths}</td>
                        {isStaked && (
                          <td className={net > 0 ? 'ks-net-pos' : net < 0 ? 'ks-net-neg' : ''}>
                            {net > 0 ? '+' : ''}
                            {net} CKB
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {(() => {
              const myRow = resultSorted.find((p) => p.id === localId);
              const isStaked = matchResult.mode === 'staked';
              const myLost = isStaked && myRow ? Math.max(0, stakeCkb - (myRow.stakeRemaining ?? stakeCkb)) : 0;
              const myWon = myRow?.bountyCkb ?? 0;
              const myNet = myWon - myLost;
              return (
                <div className="ks-settlement">
                  <div>
                    <div className="ks-tel-k">
                      {isStaked ? `YOUR NET RESULT (WON +${myWon} · LOST -${myLost})` : 'PRACTICE SESSION'}
                    </div>
                    <div
                      className={`ks-settlement-amt ${
                        isStaked ? (myNet > 0 ? 'ks-net-pos' : myNet < 0 ? 'ks-net-neg' : '') : ''
                      }`}
                    >
                      {isStaked ? `${myNet > 0 ? '+' : ''}${myNet} CKB` : '0 CKB'}
                    </div>
                  </div>
                  {matchResult.explorerUrl && (
                    <a
                      href={matchResult.explorerUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="ks-explorer-btn"
                    >
                      NERVOS EXPLORER ↗
                    </a>
                  )}
                </div>
              );
            })()}

            <div className="ks-postmatch-actions">
              <button type="button" className="ks-btn ks-btn--menu" onClick={onReturnToLobby}>
                MAIN SCREEN
              </button>
              <button type="button" className="ks-btn ks-btn--deploy" onClick={onDismissResult}>
                <span className="ks-btn-main">DEPLOY NEXT MATCH</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
