import { useState } from 'react';
import type { FiberEntryResponse, HealthStatus, MatchMode, WeaponId } from '../shared/types';

interface LobbyProps {
  name: string;
  onNameChange: (name: string) => void;
  payoutPubkey: string;
  onPayoutPubkeyChange: (pubkey: string) => void;
  health: HealthStatus | null;
  entry: FiberEntryResponse | null;
  entryPaid: boolean;
  entryError: string | null;
  loadingEntry: boolean;
  skinIndex: number;
  weapon: WeaponId;
  onSelectLoadout: (skinIndex: number, weapon: WeaponId) => void;
  onCreateEntry: () => void;
  onJoinMatch: (mode: MatchMode) => void;
}

const SKIN_SLOTS = [0, 1, 2, 3] as const;

export function Lobby({
  name,
  onNameChange,
  payoutPubkey,
  onPayoutPubkeyChange,
  health,
  entry,
  entryPaid,
  entryError,
  loadingEntry,
  skinIndex,
  weapon,
  onSelectLoadout,
  onCreateEntry,
  onJoinMatch,
}: LobbyProps) {
  const [selectedMode, setSelectedMode] = useState<MatchMode>('free');
  const [showKeyDrawer, setShowKeyDrawer] = useState(false);
  const [copied, setCopied] = useState(false);

  const fiberConnected = Boolean(health?.fiber.connected);
  const stakeCkb = health?.stakeCkb ?? 50;
  const drawerOpen = selectedMode === 'staked' || showKeyDrawer;

  const copyTicket = () => {
    if (!entry) return;
    void navigator.clipboard?.writeText(entry.ticket);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const handleDeploy = () => {
    if (selectedMode === 'free') {
      onJoinMatch('free');
      return;
    }
    if (entryPaid) {
      onJoinMatch('staked');
      return;
    }
    if (!entry && fiberConnected && !loadingEntry) {
      onCreateEntry();
    }
  };

  const deployDisabled =
    selectedMode === 'staked' && !entryPaid && (Boolean(entry) || !fiberConnected || loadingEntry);

  const deploySub =
    selectedMode === 'free'
      ? 'FREE FOR ALL · +5 CKB BOUNTY'
      : entryPaid
        ? `STAKED ${stakeCkb} CKB · READY`
        : entry
          ? 'AWAITING FIBER PAYMENT'
          : !fiberConnected
            ? 'FIBER OFFLINE'
            : `STAKE ${stakeCkb} CKB TO DEPLOY`;

  return (
    <div className="ks-lobby ks-lobby--codm">
      {/* Top Strip: Brand + Inline Callsign (left) | Fiber Status (right) */}
      <header className="ks-codm-top">
        <div className="ks-codm-brand-group">
          <div className="ks-codm-brand">
            <span className="ks-brand-tag">GHOST TOWN · SECTOR 04</span>
            <h1 className="ks-brand-title">KILLSHOT</h1>
          </div>
          <div className="ks-codm-callsign">
            <span className="ks-input-prefix">OP</span>
            <input
              className="ks-input"
              value={name}
              onChange={(e) => onNameChange(e.target.value)}
              placeholder="Ghost-01"
              maxLength={18}
              aria-label="Operator callsign"
            />
          </div>
        </div>

        <div className="ks-codm-status">
          <span className={fiberConnected ? 'ks-dot-live' : 'ks-dot-off'} />
          <span>{fiberConnected ? 'FIBER LIVE' : 'FIBER OFFLINE'}</span>
          <span className="ks-min-sep">|</span>
          <span className="ks-mono-amber">+5 CKB/KILL</span>
        </div>
      </header>

      {/* Bottom-Left Loadout Strip */}
      <aside className="ks-codm-loadout" aria-label="Operator loadout">
        <div className="ks-loadout-row">
          <span className="ks-loadout-label">OP SKIN</span>
          <div className="ks-loadout-pills">
            {SKIN_SLOTS.map((idx) => (
              <button
                key={idx}
                type="button"
                className={`ks-loadout-btn ${skinIndex === idx ? 'is-active' : ''}`}
                onClick={() => onSelectLoadout(idx, weapon)}
              >
                0{idx + 1}
              </button>
            ))}
          </div>
        </div>
        <div className="ks-loadout-row">
          <span className="ks-loadout-label">PRIMARY</span>
          <div className="ks-loadout-pills">
            <button
              type="button"
              className={`ks-loadout-btn ks-loadout-btn--wide ${weapon === 'ar' ? 'is-active' : ''}`}
              onClick={() => onSelectLoadout(skinIndex, 'ar')}
            >
              AR
            </button>
            <button
              type="button"
              className={`ks-loadout-btn ks-loadout-btn--wide ${weapon === 'sniper' ? 'is-active' : ''}`}
              onClick={() => onSelectLoadout(skinIndex, 'sniper')}
            >
              SNIPER
            </button>
          </div>
        </div>
      </aside>

      {/* Right Rail Mode Stack + Bottom-Right Primary CTA */}
      <aside className="ks-codm-right">
        <div className="ks-rail-stack">
          <div className="ks-rail-spine" aria-hidden="true" />

          <button
            type="button"
            className={`ks-mode-card ${selectedMode === 'free' ? 'is-active' : ''}`}
            onClick={() => setSelectedMode('free')}
          >
            {selectedMode === 'free' && (
              <span className="ks-mode-chevron" aria-hidden="true">
                ◀
              </span>
            )}
            <div className="ks-mode-copy">
              <span className="ks-mode-title">FREE FOR ALL</span>
              <span className="ks-mode-sub">+5 CKB / ELIMINATION</span>
            </div>
            <span className="ks-mode-hex">FFA</span>
          </button>

          <button
            type="button"
            className={`ks-mode-card ${selectedMode === 'staked' ? 'is-active' : ''}`}
            onClick={() => setSelectedMode('staked')}
          >
            {selectedMode === 'staked' && (
              <span className="ks-mode-chevron" aria-hidden="true">
                ◀
              </span>
            )}
            <div className="ks-mode-copy">
              <span className="ks-mode-title">STAKED {stakeCkb} CKB</span>
              <span className="ks-mode-sub">HIGH-STAKES POT MATCH</span>
            </div>
            <span className="ks-mode-hex">{stakeCkb}C</span>
          </button>
        </div>

        <div className="ks-rail-tools">
          <button
            type="button"
            className="ks-key-toggle"
            onClick={() => setShowKeyDrawer((v) => !v)}
          >
            {drawerOpen && selectedMode === 'free' ? 'HIDE PAYOUT KEY ▴' : 'PAYOUT KEY ▾'}
          </button>
        </div>

        {drawerOpen && (
          <div className="ks-codm-drawer">
            <div className="ks-input-wrap">
              <span className="ks-input-prefix">PK</span>
              <input
                className="ks-input ks-input--mono"
                value={payoutPubkey}
                onChange={(e) => onPayoutPubkeyChange(e.target.value)}
                placeholder="Optional Fiber payout pubkey"
              />
            </div>

            {selectedMode === 'staked' && (
              <>
                {entryError && <div className="ks-error-strip">{entryError}</div>}

                {!entry ? (
                  <button
                    type="button"
                    className="ks-btn ks-btn--stake"
                    disabled={loadingEntry || !fiberConnected}
                    onClick={onCreateEntry}
                  >
                    {loadingEntry ? 'CREATING INVOICE...' : `CREATE ${stakeCkb} CKB INVOICE`}
                  </button>
                ) : !entryPaid ? (
                  <div className="ks-invoice-term">
                    <div className="ks-invoice-code">{entry.ticket}</div>
                    <div className="ks-invoice-foot">
                      <span className="ks-awaiting">AWAITING PAYMENT...</span>
                      <button type="button" className="ks-copy-btn" onClick={copyTicket}>
                        {copied ? 'COPIED' : 'COPY'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="ks-paid-chip">STAKE CONFIRMED · {stakeCkb} CKB LOCKED</div>
                )}
              </>
            )}
          </div>
        )}

        <button
          type="button"
          className="ks-codm-deploy"
          disabled={deployDisabled}
          onClick={handleDeploy}
        >
          <span className="ks-deploy-pip" aria-hidden="true">
            ◆
          </span>
          <span className="ks-deploy-main">DEPLOY</span>
          <span className="ks-deploy-sub">{deploySub}</span>
        </button>
      </aside>
    </div>
  );
}
