import { useEffect, useState } from 'react';
import {
  cashOutWalletApi,
  checkWalletDeposit,
  claimWalletL1Tx,
  createWalletDeposit,
  requestWalletAirdrop,
} from '../services/api';
import type {
  HealthStatus,
  MatchMode,
  WalletDepositInvoice,
  WalletState,
  WeaponId,
} from '../shared/types';

interface LobbyProps {
  name: string;
  onNameChange: (name: string) => void;
  walletId: string;
  wallet: WalletState | null;
  onWalletUpdate: (wallet: WalletState) => void;
  health: HealthStatus | null;
  skinIndex: number;
  weapon: WeaponId;
  onSelectLoadout: (skinIndex: number, weapon: WeaponId) => void;
  onJoinMatch: (mode: MatchMode) => void;
}

const SKIN_SLOTS = [0, 1, 2, 3] as const;

export function Lobby({
  name,
  onNameChange,
  walletId,
  wallet,
  onWalletUpdate,
  health,
  skinIndex,
  weapon,
  onSelectLoadout,
  onJoinMatch,
}: LobbyProps) {
  const [selectedMode, setSelectedMode] = useState<MatchMode>('free');
  const [showWallet, setShowWallet] = useState(false);
  const [walletTab, setWalletTab] = useState<'deposit' | 'cashout'>('deposit');
  const [depositMethod, setDepositMethod] = useState<'fiber' | 'l1'>('fiber');

  const [depositAmt, setDepositAmt] = useState(50);
  const [depositInvoice, setDepositInvoice] = useState<WalletDepositInvoice | null>(null);
  const [depositStatus, setDepositStatus] = useState<string | null>(null);
  const [depositLoading, setDepositLoading] = useState(false);

  const [txHash, setTxHash] = useState('');
  const [claimingTx, setClaimingTx] = useState(false);

  const [cashoutDest, setCashoutDest] = useState('');
  const [cashoutAmt, setCashoutAmt] = useState('50');
  const [cashingOut, setCashingOut] = useState(false);
  const [claimingAirdrop, setClaimingAirdrop] = useState(false);

  const [walletMsg, setWalletMsg] = useState<{ ok: boolean; text: string; url?: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const fiberConnected = Boolean(health?.fiber.connected);
  const stakeCkb = health?.stakeCkb ?? 50;
  const balanceCkb = wallet?.balanceCkb ?? 0;
  const canStake = balanceCkb >= stakeCkb;
  const canAirdrop = !wallet?.hasCashedOut && balanceCkb < stakeCkb;

  const cashoutNum = Number(cashoutAmt);
  const canCashout = Number.isFinite(cashoutNum) && cashoutNum >= 1 && cashoutNum <= balanceCkb && Boolean(cashoutDest.trim());

  useEffect(() => {
    if (!depositInvoice) return;
    const timer = setInterval(async () => {
      try {
        const res = await checkWalletDeposit(depositInvoice.paymentHash);
        if (res.paid && res.wallet) {
          onWalletUpdate(res.wallet);
          setDepositInvoice(null);
          setDepositStatus(null);
          setWalletMsg({ ok: true, text: `Deposited +${res.amountCkb} CKB` });
          clearInterval(timer);
        }
      } catch (err) {
        setDepositStatus(err instanceof Error ? err.message : 'Checking payment...');
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [depositInvoice, onWalletUpdate]);

  const copyText = (key: string, text: string) => {
    if (!text) return;
    void navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  const handleCreateDeposit = async () => {
    setDepositLoading(true);
    setWalletMsg(null);
    try {
      const inv = await createWalletDeposit(walletId, depositAmt);
      setDepositInvoice(inv);
      setDepositStatus('Awaiting Fiber payment...');
    } catch (err) {
      setWalletMsg({ ok: false, text: err instanceof Error ? err.message : 'Invoice error' });
    } finally {
      setDepositLoading(false);
    }
  };

  const handleClaimTx = async () => {
    if (!txHash.trim()) return;
    setClaimingTx(true);
    setWalletMsg(null);
    try {
      const res = await claimWalletL1Tx(walletId, txHash.trim());
      if (res.ok && res.wallet) {
        onWalletUpdate(res.wallet);
        setTxHash('');
        setWalletMsg({
          ok: true,
          text: `Credited +${res.creditedCkb} CKB`,
          url: res.explorerUrl,
        });
      } else {
        setWalletMsg({ ok: false, text: res.error || 'Could not verify TX' });
      }
    } catch (err) {
      setWalletMsg({ ok: false, text: err instanceof Error ? err.message : 'Could not verify TX' });
    } finally {
      setClaimingTx(false);
    }
  };

  const handleAirdrop = async () => {
    setClaimingAirdrop(true);
    setWalletMsg(null);
    try {
      const res = await requestWalletAirdrop(walletId);
      if (res.wallet) onWalletUpdate(res.wallet);
      if (res.ok) {
        setWalletMsg({ ok: true, text: `Airdropped +${res.creditedCkb} CKB (to ${stakeCkb} CKB)` });
      } else {
        setWalletMsg({ ok: false, text: res.error || 'Airdrop unavailable' });
      }
    } catch (err) {
      setWalletMsg({ ok: false, text: err instanceof Error ? err.message : 'Airdrop failed' });
    } finally {
      setClaimingAirdrop(false);
    }
  };

  const handleCashOut = async () => {
    if (!canCashout) return;
    setCashingOut(true);
    setWalletMsg(null);
    try {
      const res = await cashOutWalletApi(walletId, cashoutDest, cashoutNum);
      if (res.wallet) onWalletUpdate(res.wallet);
      if (res.ok) {
        setCashoutDest('');
        setWalletMsg({
          ok: true,
          text: `Withdrew ${res.amountCkb} CKB`,
          url: res.explorerUrl,
        });
      } else {
        setWalletMsg({ ok: false, text: res.error || 'Cashout failed' });
      }
    } catch (err) {
      setWalletMsg({ ok: false, text: err instanceof Error ? err.message : 'Cashout failed' });
    } finally {
      setCashingOut(false);
    }
  };

  const handleDeploy = () => {
    if (selectedMode === 'free') {
      onJoinMatch('free');
      return;
    }
    if (canStake) {
      onJoinMatch('staked');
      return;
    }
    setShowWallet(true);
    setWalletTab('deposit');
  };

  const deploySub =
    selectedMode === 'free'
      ? 'FREE PRACTICE · 0 CKB'
      : canStake
        ? `STAKE ${stakeCkb} CKB · READY`
        : `NEED ${stakeCkb} CKB · DEPOSIT`;

  return (
    <div className="ks-lobby ks-lobby--codm">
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

        <button
          type="button"
          className="ks-codm-wallet-btn"
          onClick={() => setShowWallet((v) => !v)}
          title="Open in-game CKB wallet"
        >
          <span className="ks-wallet-btn-bal">{balanceCkb} CKB</span>
          <span className="ks-wallet-btn-label">WALLET ▸</span>
        </button>
      </header>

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
              <span className="ks-mode-title">FREE PRACTICE</span>
              <span className="ks-mode-sub">0 CKB BUY-IN · BOT ARENA</span>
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
              <span className="ks-mode-sub">+5 CKB/KILL · WINNER POT</span>
            </div>
            <span className="ks-mode-hex">{stakeCkb}C</span>
          </button>
        </div>

        <button
          type="button"
          className="ks-codm-deploy"
          onClick={handleDeploy}
        >
          <span className="ks-deploy-pip" aria-hidden="true">
            ◆
          </span>
          <span className="ks-deploy-main">DEPLOY</span>
          <span className="ks-deploy-sub">{deploySub}</span>
        </button>
      </aside>

      {showWallet && (
        <div
          className="ks-wallet-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowWallet(false);
          }}
        >
          <aside className="ks-wallet-sidebar" role="dialog" aria-modal="true" aria-label="In-game CKB wallet">
            <div className="ks-wallet-modal-head">
              <div className="ks-tel-k">IN-GAME CKB WALLET</div>
              <button
                type="button"
                className="ks-wallet-close"
                onClick={() => setShowWallet(false)}
                aria-label="Close wallet"
              >
                ✕
              </button>
            </div>

            <div className="ks-wallet-hero">
              <div className="ks-wallet-hero-label">AVAILABLE BALANCE</div>
              <div className="ks-wallet-hero-bal">{balanceCkb} <span>CKB</span></div>
              <div className="ks-wallet-hero-stats">
                <span>WON {wallet?.wonCkb ?? 0}</span>
                <span>DEPOSITED {wallet?.depositedCkb ?? 0}</span>
                <span>CASHED {wallet?.cashedOutCkb ?? 0}</span>
              </div>
            </div>

            <div className="ks-wallet-tabs">
              <button
                type="button"
                className={`ks-wallet-tab ${walletTab === 'deposit' ? 'is-active' : ''}`}
                onClick={() => {
                  setWalletTab('deposit');
                  setWalletMsg(null);
                }}
              >
                DEPOSIT
              </button>
              <button
                type="button"
                className={`ks-wallet-tab ${walletTab === 'cashout' ? 'is-active' : ''}`}
                onClick={() => {
                  setWalletTab('cashout');
                  setWalletMsg(null);
                }}
                title="To prevent pool drain, airdrops are disabled after your first cashout. Fund externally via Fiber or CKB L1 to keep playing."
              >
                CASH OUT
              </button>
            </div>

            {walletMsg && (
              <div className={walletMsg.ok ? 'ks-paid-chip' : 'ks-error-strip'}>
                {walletMsg.text}{' '}
                {walletMsg.url && (
                  <a href={walletMsg.url} target="_blank" rel="noreferrer" className="ks-wallet-link">
                    TX
                  </a>
                )}
              </div>
            )}

            {walletTab === 'deposit' ? (
              <div className="ks-wallet-pane">
                <button
                  type="button"
                  className="ks-btn ks-btn--stake ks-wallet-full"
                  disabled={!canAirdrop || claimingAirdrop}
                  onClick={handleAirdrop}
                  title={
                    wallet?.hasCashedOut
                      ? 'Airdrops disabled after first cashout to prevent pool drain'
                      : balanceCkb >= stakeCkb
                        ? `Available when balance is below ${stakeCkb} CKB`
                        : `Refill wallet to ${stakeCkb} CKB from user airdrop pool`
                  }
                >
                  {claimingAirdrop
                    ? 'CLAIMING...'
                    : wallet?.hasCashedOut
                      ? 'AIRDROP LOCKED (CASHED OUT)'
                      : balanceCkb >= stakeCkb
                        ? `AIRDROP READY BELOW ${stakeCkb} CKB`
                        : `FREE REFILL TO ${stakeCkb} CKB`}
                </button>

                <div className="ks-wallet-subtabs">
                  <button
                    type="button"
                    className={`ks-wallet-subtab ${depositMethod === 'fiber' ? 'is-active' : ''}`}
                    onClick={() => setDepositMethod('fiber')}
                  >
                    FIBER INVOICE
                  </button>
                  <button
                    type="button"
                    className={`ks-wallet-subtab ${depositMethod === 'l1' ? 'is-active' : ''}`}
                    onClick={() => setDepositMethod('l1')}
                  >
                    CKB ADDRESS
                  </button>
                </div>

                {depositMethod === 'fiber' ? (
                  <div className="ks-wallet-section">
                    <div className="ks-wallet-pills">
                      {[50, 100, 250].map((amt) => (
                        <button
                          key={amt}
                          type="button"
                          className={`ks-loadout-btn ks-wallet-amt-btn ${depositAmt === amt ? 'is-active' : ''}`}
                          onClick={() => setDepositAmt(amt)}
                        >
                          {amt} CKB
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      className="ks-btn ks-btn--stake ks-wallet-full"
                      disabled={depositLoading || !fiberConnected}
                      onClick={handleCreateDeposit}
                    >
                      {depositLoading ? 'CREATING...' : `CREATE ${depositAmt} CKB INVOICE`}
                    </button>

                    {depositInvoice && (
                      <div className="ks-invoice-term">
                        <div className="ks-invoice-code">{depositInvoice.invoiceAddress}</div>
                        <div className="ks-invoice-foot">
                          <span className="ks-awaiting">{depositStatus}</span>
                          <div className="ks-wallet-inv-actions">
                            <button
                              type="button"
                              className="ks-copy-btn"
                              onClick={() => copyText('inv', depositInvoice.invoiceAddress)}
                            >
                              {copiedKey === 'inv' ? 'COPIED' : 'COPY'}
                            </button>
                            <button
                              type="button"
                              className="ks-copy-btn"
                              onClick={() => {
                                setDepositInvoice(null);
                                setDepositStatus(null);
                              }}
                            >
                              CANCEL
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="ks-wallet-section">
                    <div className="ks-wallet-l1-head">
                      <span>SEND CKB TO THIS TESTNET ADDRESS</span>
                      {wallet?.depositAddress && (
                        <button
                          type="button"
                          className="ks-copy-btn"
                          onClick={() => copyText('addr', wallet.depositAddress)}
                        >
                          {copiedKey === 'addr' ? 'COPIED' : 'COPY ADDR'}
                        </button>
                      )}
                    </div>
                    <div className="ks-wallet-addr">
                      {wallet?.depositAddress || 'Deposit address unavailable — check Fiber node / CKB_DEPOSIT_ADDRESS'}
                    </div>
                    <input
                      className="ks-wallet-field"
                      value={txHash}
                      onChange={(e) => setTxHash(e.target.value)}
                      placeholder="Paste confirmed TX hash (0x...)"
                    />
                    <button
                      type="button"
                      className="ks-btn ks-btn--stake ks-wallet-full"
                      disabled={claimingTx || !txHash.trim() || !wallet?.depositAddress}
                      onClick={handleClaimTx}
                    >
                      {claimingTx ? 'VERIFYING...' : 'CLAIM CKB DEPOSIT'}
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="ks-wallet-pane">
                <input
                  className="ks-wallet-field"
                  value={cashoutDest}
                  onChange={(e) => setCashoutDest(e.target.value)}
                  placeholder="Fiber invoice (fibt...) or pubkey (02/03...)"
                />
                <div className="ks-wallet-claim-row">
                  <input
                    className="ks-wallet-field"
                    type="number"
                    min={1}
                    max={Math.max(1, balanceCkb)}
                    value={cashoutAmt}
                    onChange={(e) => setCashoutAmt(e.target.value)}
                    placeholder="Amount (CKB)"
                  />
                  <button
                    type="button"
                    className="ks-copy-btn"
                    onClick={() => setCashoutAmt(String(balanceCkb))}
                  >
                    MAX
                  </button>
                </div>
                <button
                  type="button"
                  className="ks-btn ks-btn--stake ks-wallet-full"
                  disabled={cashingOut || !canCashout}
                  onClick={handleCashOut}
                  title="To prevent pool drain, airdrops are disabled after your first cashout. Fund externally via Fiber or CKB L1 to keep playing."
                >
                  {cashingOut ? 'SENDING...' : 'WITHDRAW CKB'}
                </button>
              </div>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
