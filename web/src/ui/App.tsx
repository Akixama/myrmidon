import { ArrowDownToLine, ArrowUpRight, Check, Coins, Copy, Eye, PieChart, Download, KeyRound, Layers, Link2, LogOut, Plus, RefreshCw, Upload, Wallet } from 'lucide-react';
import { LAUNCHPADS, MONTRA_FEE_TIERS, launchpadFor, type LaunchpadId } from '@core/launchpad';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { isAddress, parseEther, type Address, type Hex } from 'viem';
import { addressUrl, client, connectedAddress, fundFromInjected, hasInjectedWallet, signWithInjected, txUrl, watchAccounts } from '../engine/chain';
import { Engine, MAX_DEV_PCT, MAX_WALLET_PCT, MAX_WALLETS, feeFor, type Draft, type LaunchState, type Preview } from '../engine/engine';
import { currentMarketCapUsd } from '../engine/marketCap';
import { SESSION_MS, clearSession, heldSession, holdSession } from '../engine/session';
import { Vault, unlockMessage, type StoredLaunch, type TakeProfitOrder } from '../engine/vault';
import { CopyText, Logo, RankList, blockFmt, hype, pctText, short } from './parts';
import { TokenList, TokenPage } from './Tokens';
import { Portfolio } from './Portfolio';
import { BundleDashboard } from './Bundle';
import { TraderPage, Traders } from './Traders';
import { go, pageOf, pathOf, useLocation, type Page } from '../route';


const errText = (e: unknown) => {
  const x = e as { shortMessage?: string; message?: string };
  const m = x?.shortMessage ?? x?.message ?? String(e);
  if (/insufficient funds/i.test(m)) return 'Not enough HYPE in the dev wallet for this plus gas';
  if (/price moved/i.test(m)) return 'The price moved more than 5%. Nothing was sold';
  if (/User rejected|denied/i.test(m)) return 'Cancelled in your wallet';
  return m.split('\n')[0]!.replace(/\.$/, '');
};

/** What the connected wallet pays for a launch: what the launch wallet is missing, plus a
 * little extra for gas prices moving between the preview and the launch. */
function payFromWallet(p: Preview): bigint {
  const shortfall = p.devNeeded > p.balance ? p.devNeeded - p.balance : 0n;
  return shortfall > 0n ? shortfall + shortfall / 100n + parseEther('0.0005') : 0n;
}

/** Where a coin was launched: its launchpad, or for a bought coin the name Agora gives it. */
const padName = (l: StoredLaunch) => (l.launchpad ? launchpadFor(l.launchpad).name : l.venue ?? 'Montra');

function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------------------------------------------------------------------------
// Entry: connect a browser wallet; its signature unlocks this account's wallets
// ---------------------------------------------------------------------------

// The unlocked app, kept while you visit the landing page and come back (engine/session.ts keeps
// it across reloads). Both expire SESSION_MS after the app was last open.
let kept: { engine: Engine; until: number } | null = null;

export function AppRoot() {
  const [engine, setEngine] = useState<Engine | null>(() => (kept && kept.until > Date.now() ? kept.engine : null));
  const [resuming, setResuming] = useState(() => !engine);

  // After a reload: reopen a held session if the same account is still connected in the wallet.
  useEffect(() => {
    if (engine) return;
    let live = true;
    void (async () => {
      try {
        const held = await heldSession();
        const eth = window.ethereum;
        if (held && eth) {
          const [a] = ((await eth.request({ method: 'eth_accounts' })) as string[]) ?? [];
          if (a && a.toLowerCase() === held.account.toLowerCase()) {
            const e = new Engine(await Vault.resume(held.account, held.key));
            if (live) setEngine(e);
          }
        }
      } catch {
        /* sign in as usual */
      } finally {
        if (live) setResuming(false);
      }
    })();
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // While the app is open, keep the session fresh; leaving starts the 15 minutes.
  useEffect(() => {
    if (!engine) return;
    const hold = () => {
      kept = { engine, until: Date.now() + SESSION_MS };
      void holdSession(engine.vault.account, engine.vault.sessionKey);
    };
    hold();
    const t = setInterval(hold, 60_000);
    // Leaving keeps it (unless Disconnect just cleared it).
    return () => { clearInterval(t); if (kept?.engine === engine) hold(); };
  }, [engine]);

  const lock = useCallback(() => {
    kept = null;
    void clearSession();
    setEngine(null);
  }, []);
  // Switching or disconnecting accounts in the wallet locks the app.
  useEffect(() => (engine ? watchAccounts(lock) : undefined), [engine, lock]);
  if (!engine && resuming) return null;
  if (!engine) return <Gate onReady={setEngine} />;
  return <Shell engine={engine} onLock={lock} />;
}

type GateStep =
  | { name: 'start' }
  | { name: 'signing'; first: boolean }
  | { name: 'move'; account: Address; signature: Hex } // old password wallets found in this browser
  | { name: 'restore'; account?: Address; signature?: Hex };

function Gate({ onReady }: { onReady: (e: Engine) => void }) {
  const [step, setStep] = useState<GateStep>({ name: 'start' });
  const [account, setAccount] = useState<Address | null>(null);
  const [pw, setPw] = useState('');
  const [file, setFile] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const hasWallet = hasInjectedWallet();

  const run = async (fn: () => Promise<void>) => {
    setErr('');
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setErr(errText(e));
      setStep((s) => (s.name === 'signing' ? { name: 'start' } : s));
    } finally {
      setBusy(false);
    }
  };

  /** Signs twice for a new account: the lock only works if the wallet signs the same way every time. */
  const signFresh = async (a: Address): Promise<Hex> => {
    const message = unlockMessage(a);
    const first = await signWithInjected(a, message);
    const second = await signWithInjected(a, message);
    if (first !== second) throw new Error("This wallet signs differently each time, so it can't lock Myrimdon. Use MetaMask or Rabby with a regular account");
    return first;
  };

  const connect = () =>
    run(async () => {
      const a = await connectedAddress();
      setAccount(a);
      if (Vault.existsFor(a)) {
        setStep({ name: 'signing', first: false });
        const signature = await signWithInjected(a, unlockMessage(a));
        onReady(new Engine(await Vault.unlock(a, signature)));
        return;
      }
      setStep({ name: 'signing', first: true });
      const signature = await signFresh(a);
      if (Vault.legacyExists()) setStep({ name: 'move', account: a, signature });
      else onReady(new Engine(await Vault.create(a, signature, Engine.newDevKey())));
    });

  // Auto-connect when arriving from the site's Connect button.
  useEffect(() => {
    if (hasWallet && new URLSearchParams(window.location.search).has('connect')) {
      window.history.replaceState(null, '', window.location.pathname);
      void connect();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const moveWallets = (s: Extract<GateStep, { name: 'move' }>) =>
    run(async () => {
      const data = await Vault.openWithPassword(pw);
      onReady(new Engine(await Vault.lockToWallet(s.account, s.signature, data)));
    });

  const startFresh = (s: Extract<GateStep, { name: 'move' }>) => run(async () => onReady(new Engine(await Vault.create(s.account, s.signature, Engine.newDevKey()))));

  const restore = () =>
    run(async () => {
      if (!file) throw new Error('Choose your backup file');
      const kind = Vault.backupKind(file);
      // Always ask the wallet: the user may have switched accounts since the last attempt.
      const a = await connectedAddress();
      setAccount(a);
      if (kind.kind === 'wallet') {
        if (kind.account.toLowerCase() !== a.toLowerCase()) throw new Error(`This backup belongs to ${short(kind.account)}. Switch to that account in your wallet, then try again`);
        const signature = await signWithInjected(a, unlockMessage(a));
        onReady(new Engine(await Vault.unlock(a, signature, file)));
      } else {
        // An old password backup: open it once, then lock it to this account.
        if (Vault.existsFor(a)) throw new Error('This account already has Myrimdon wallets here. Connect a different account to restore this backup');
        const data = await Vault.openWithPassword(pw, file);
        const signature = await signFresh(a);
        onReady(new Engine(await Vault.lockToWallet(a, signature, data)));
      }
    });

  const restoreNeedsPassword = (() => {
    if (!file) return false;
    try {
      return Vault.backupKind(file).kind === 'password';
    } catch {
      return false;
    }
  })();

  return (
    <div className="gate">
      <header className="gate-top">
        <a href="/" className="gate-logo-inline">
          <Logo />
        </a>
        <button className="btn btn-primary" disabled={busy || !hasWallet} onClick={() => void connect()}>
          {account ? short(account) : 'Connect'}
        </button>
      </header>

      <div className="card gate-card rise">
        {step.name === 'move' ? (
          <form
            className="gate-form"
            onSubmit={(e) => {
              e.preventDefault();
              void moveWallets(step);
            }}
          >
            <h1>Move your wallets</h1>
            <p className="note">
              This browser has Myrimdon wallets locked with a password. Enter it once to move them to {short(step.account)}. After this you only connect your wallet, with no password.
            </p>
            <label className="field">
              <span>Old password</span>
              <input className="input" type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" />
            </label>
            {err && <div className="error">{err}</div>}
            <button className="btn btn-primary btn-lg" disabled={busy || !pw}>
              {busy ? 'Moving…' : 'Move wallets'}
            </button>
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void startFresh(step)}>
              Start with new wallets instead
            </button>
          </form>
        ) : step.name === 'restore' ? (
          <form
            className="gate-form"
            onSubmit={(e) => {
              e.preventDefault();
              void restore();
            }}
          >
            <h1>Restore from backup</h1>
            <p className="note">Pick the backup file you downloaded. A backup only opens with the wallet account it was made with.</p>
            <label className="field">
              <span>Backup file</span>
              <input className="input" type="file" accept=".json,application/json" style={{ paddingTop: 8 }} onChange={async (e) => setFile((await e.target.files?.[0]?.text()) ?? null)} />
            </label>
            {restoreNeedsPassword && (
              <label className="field">
                <span>Password for this older backup</span>
                <input className="input" type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" />
                <small>It moves to the wallet you connect, and won't need a password again</small>
              </label>
            )}
            {err && <div className="error">{err}</div>}
            <button className="btn btn-primary btn-lg" disabled={busy || !file || (restoreNeedsPassword && !pw) || !hasWallet}>
              {busy ? 'Restoring…' : 'Connect and restore'}
            </button>
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => { setStep({ name: 'start' }); setErr(''); }}>
              Back
            </button>
          </form>
        ) : (
          <div className="gate-form">
            <h1>Connect your wallet</h1>
            <p className="note">
              Myrimdon keeps your dev wallet and launch wallets in this browser, locked by a signature from your own wallet. No password. Signing sends nothing and costs nothing.
            </p>
            {step.name === 'signing' && (
              <p className="note gate-hint">{step.first ? 'Sign the message in your wallet. The first time it asks twice, to check your wallet signs the same way each time' : 'Sign the message in your wallet to unlock'}</p>
            )}
            {!hasWallet && <div className="error">No browser wallet found. Install MetaMask or Rabby, or open this page in your wallet's browser</div>}
            {err && <div className="error">{err}</div>}
            <button className="btn btn-primary btn-lg" disabled={busy || !hasWallet} onClick={() => void connect()}>
              {busy ? 'Waiting for your wallet…' : 'Connect wallet'}
            </button>
            <div className="gate-alt">
              <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => { setStep({ name: 'restore' }); setErr(''); setPw(''); }}>
                Restore from a backup file
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------

function Shell({ engine, onLock }: { engine: Engine; onLock: () => void }) {
  // The page comes from the address bar (/tokens, /portfolio, ...); /app opens your launches, or a new one.
  const loc = useLocation();
  const page: Page = pageOf(loc.path, loc.search) ?? (engine.launches().length ? { name: 'launches' } : { name: 'new' });
  useEffect(() => {
    if (!pageOf(loc.path, loc.search)) go(pathOf(page), true);
  }, [loc.path]); // eslint-disable-line react-hooks/exhaustive-deps
  const setPage = (p: Page) => go(pathOf(p));
  const [balance, setBalance] = useState<bigint | null>(null);
  const [mainBalance, setMainBalance] = useState<bigint | null>(null);
  const [, bump] = useState(0);
  const refresh = useCallback(() => {
    engine.balance().then(setBalance, () => {});
    engine.balance(engine.payout).then(setMainBalance, () => {});
    bump((x) => x + 1);
  }, [engine]);
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 15_000);
    return () => clearInterval(t);
  }, [refresh]);

  const count = engine.launches().filter(l => !l.archived).length;
  const nav: { key: Page['name']; label: string; icon: ReactNode; meta?: string }[] = [
    { key: 'new', label: 'New launch', icon: <Plus size={16} strokeWidth={1.5} /> },
    { key: 'tokens', label: 'Tokens', icon: <Coins size={16} strokeWidth={1.5} /> },
    { key: 'portfolio', label: 'Portfolio', icon: <PieChart size={16} strokeWidth={1.5} /> },
    { key: 'traders', label: 'Traders', icon: <Eye size={16} strokeWidth={1.5} /> },
    { key: 'launches', label: 'Launches', icon: <Layers size={16} strokeWidth={1.5} />, meta: count ? String(count) : undefined },
    { key: 'wallet', label: 'Wallet', icon: <Wallet size={16} strokeWidth={1.5} /> },
  ];
  const active = page.name === 'launch' ? 'launches' : page.name === 'token' ? 'tokens' : page.name === 'trader' ? 'traders' : page.name;

  return (
    <div className="shell">
      <header className="topbar">
        <a href="/" className="top-logo" aria-label="Myrimdon home">
          <Logo />
        </a>
        <nav className="top-nav" aria-label="Pages">
          {nav.map((n) => (
            <a key={n.key} href={pathOf({ name: n.key } as Page)} className={`top-link${active === n.key ? ' active' : ''}`} aria-current={active === n.key ? 'page' : undefined}>
              {n.icon}
              <span>{n.label}</span>
              {n.meta && <span className="mono muted top-meta">{n.meta}</span>}
            </a>
          ))}
        </nav>
        <div className="top-right">
          <a href="/wallet" className="top-balance" title={`Your wallet ${hype(mainBalance ?? 0n)} HYPE · Launch wallet ${short(engine.dev.address)} ${balance === null ? '…' : hype(balance)} HYPE`}>
            <Wallet size={16} strokeWidth={1.5} />
            <span className="mono">{mainBalance === null ? '…' : hype(mainBalance, 3)}</span>
            <span className="muted">HYPE</span>
            <span className="top-balance-launch muted">
              Launch <span className="mono">{balance === null ? '…' : hype(balance, 3)}</span>
            </span>
          </a>
          <AccountChip account={engine.vault.account} />
          <button className="btn btn-secondary top-disconnect" onClick={onLock} title="Disconnect">
            <LogOut size={16} strokeWidth={1.5} />
            <span>Disconnect</span>
          </button>
        </div>
      </header>
      <main className="main">
        {page.name === 'new' && <NewLaunch engine={engine} balance={balance} mainBalance={mainBalance} onLaunched={(id) => (refresh(), setPage({ name: 'launch', id }))} goWallet={() => setPage({ name: 'wallet' })} />}
        {page.name === 'portfolio' && (
          <Portfolio
            engine={engine}
            open={(token) => {
              // A coin launched or bought here opens its own page (sell, take profit); any other its Tokens page.
              const rec = engine.launches().find((l) => !l.archived && l.token && l.token.toLowerCase() === token.toLowerCase());
              setPage(rec ? { name: 'launch', id: rec.id } : { name: 'token', address: token });
            }}
          />
        )}
        {page.name === 'traders' && <Traders openTrader={(address) => setPage({ name: 'trader', address })} />}
        {page.name === 'trader' && <TraderPage key={page.address} address={page.address} open={(address) => setPage({ name: 'token', address })} back={() => setPage({ name: 'traders' })} />}
        {page.name === 'tokens' && <TokenList open={(address, quick) => setPage({ name: 'token', address, quick })} />}
        {page.name === 'token' && <TokenPage key={page.address + (page.quick ?? '')} engine={engine} address={page.address} quick={page.quick} back={() => setPage({ name: 'tokens' })} onBought={(id) => (refresh(), setPage({ name: 'launch', id }))} />}
        {page.name === 'launches' && <Launches engine={engine} open={(id) => setPage({ name: 'launch', id })} newLaunch={() => setPage({ name: 'new' })} />}
        {page.name === 'launch' && <LaunchDetail engine={engine} id={page.id} onChange={refresh} back={() => setPage({ name: 'launches' })} />}
        {page.name === 'wallet' && <WalletPage engine={engine} balance={balance} onChange={refresh} />}
      </main>
    </div>
  );
}

/** Selling what your connected wallet bought: approved in your wallet, HYPE straight back to it. */
function OwnSell({ engine, l, onDone }: { engine: Engine; l: StoredLaunch; onDone: () => void }) {
  const [busy, setBusy] = useState<number | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; hash?: Hex } | null>(null);
  const sell = async (pct: number) => {
    setBusy(pct);
    setMsg(null);
    try {
      const r = await engine.sellOwn(l, pct);
      setMsg({ ok: true, text: `Sold ${pct}% from your wallet for about ${hype(r.received)} HYPE`, hash: r.hash });
      onDone();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="own-sell">
      <h2>Your wallet</h2>
      <p className="note">Sell what your connected wallet holds. Your wallet asks to approve it, and the HYPE goes straight back to it. Through Agora's route, which takes 0.5%</p>
      <div className="fee-presets own-sell-row" role="group" aria-label="Sell from your wallet">
        {[25, 50, 100].map((pct) => (
          <button key={pct} type="button" className="fee-preset" disabled={busy !== null} onClick={() => void sell(pct)}>{busy === pct ? 'Approve…' : `${pct}%`}</button>
        ))}
      </div>
      {msg && <p className={msg.ok ? 'note' : 'error'}>{msg.text}{msg.hash && <> <a href={txUrl(msg.hash)} target="_blank" rel="noreferrer">View</a></>}</p>}
      <hr className="hairline" />
    </div>
  );
}

/** Your connected account; click to copy its address. */
function AccountChip({ account }: { account: Address }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="account-chip"
      title={`${account} (copy)`}
      onClick={() => {
        void navigator.clipboard.writeText(account);
        setDone(true);
        setTimeout(() => setDone(false), 1400);
      }}
    >
      <i />
      <span className="mono">{short(account)}</span>
      {done ? <Check size={14} strokeWidth={1.5} /> : <Copy size={14} strokeWidth={1.5} className="muted" />}
    </button>
  );
}

function PageHead({ title, sub, right }: { title: string; sub?: ReactNode; right?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {sub && <div className="secondary" style={{ marginTop: 4 }}>{sub}</div>}
      </div>
      {right}
    </div>
  );
}

// ---------------------------------------------------------------------------
// New launch
// ---------------------------------------------------------------------------

const amountOk = (s: string) => /^\d*\.?\d+$/.test(s.trim());
const feePresets = [1, 2, 3, 5, 10] as const;

/**
 * A saved launch setup: everything but the token itself (name, ticker, image and description change every launch).
 * Kept in this browser per connected account; no keys, only settings and wallet addresses.
 */
type LaunchPreset = {
  name: string;
  launchpad: LaunchpadId;
  montraFeePct: number;
  buyFeePct: string;
  sellFeePct: string;
  devBuy: string;
  wallets: number;
  eachBuy: string;
  buyMode: 'bundle' | 'separate';
  source: 'fresh' | 'mine';
  picked: Address[];
  walletBuys: string[];
  x: string;
  telegram: string;
  website: string;
};
const presetKey = (account: string) => `myrimdon.presets.${account.toLowerCase()}`;
const readPresets = (account: string): LaunchPreset[] => {
  try { return JSON.parse(localStorage.getItem(presetKey(account)) ?? '[]'); } catch { return []; }
};
const writePresets = (account: string, list: LaunchPreset[]) => {
  try { localStorage.setItem(presetKey(account), JSON.stringify(list)); } catch { /* storage full or blocked */ }
};

function PresetBar({ account, current, onLoad, disabled }: { account: string; current: () => Omit<LaunchPreset, 'name'>; onLoad: (p: LaunchPreset) => void; disabled: boolean }) {
  const [list, setList] = useState<LaunchPreset[]>(() => readPresets(account));
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const save = () => {
    const n = name.trim();
    if (!n) return;
    const next = [...list.filter((x) => x.name.toLowerCase() !== n.toLowerCase()), { ...current(), name: n }];
    setList(next);
    writePresets(account, next);
    setNaming(false);
    setName('');
    setNote(`Saved "${n}"`);
  };
  const remove = (n: string) => {
    const next = list.filter((x) => x.name !== n);
    setList(next);
    writePresets(account, next);
    setNote(`Deleted "${n}"`);
  };
  return (
    <section className="card preset-bar">
      <div className="preset-head">
        <h2>Presets</h2>
        {!naming && (
          <button type="button" className="btn btn-secondary" disabled={disabled} onClick={() => { setNaming(true); setNote(''); }}>
            <Plus size={16} strokeWidth={1.5} /> Save this setup
          </button>
        )}
      </div>
      {naming && (
        <div className="preset-name">
          <input className="input" autoFocus maxLength={32} placeholder="Preset name, like BOXA 5 wallets" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } if (e.key === 'Escape') setNaming(false); }} />
          <button type="button" className="btn btn-primary" disabled={!name.trim()} onClick={save}>Save</button>
          <button type="button" className="btn btn-ghost" onClick={() => setNaming(false)}>Cancel</button>
        </div>
      )}
      {list.length === 0 ? (
        <p className="note">Save the launchpad, tax, buys, wallets and links you use, and load them next time in one click. The token's name, ticker and image are never saved</p>
      ) : (
        <div className="preset-list">
          {list.map((x) => (
            <span key={x.name} className="preset-chip">
              <button type="button" className="preset-load" disabled={disabled} title={`${launchpadFor(x.launchpad).name} · dev ${x.devBuy} HYPE · ${x.source === 'mine' ? x.picked.length : x.wallets} wallets`} onClick={() => { onLoad(x); setNote(`Loaded "${x.name}"`); }}>
                <b>{x.name}</b>
                <span className="muted">{launchpadFor(x.launchpad).name} · {x.source === 'mine' ? x.picked.length : x.wallets} wallets</span>
              </button>
              <button type="button" className="preset-del" aria-label={`Delete ${x.name}`} disabled={disabled} onClick={() => remove(x.name)}>×</button>
            </span>
          ))}
        </div>
      )}
      {note && <p className="note preset-note">{note}</p>}
    </section>
  );
}

function NewLaunch({ engine, balance, mainBalance, onLaunched, goWallet }: { engine: Engine; balance: bigint | null; mainBalance: bigint | null; onLaunched: (id: string) => void; goWallet: () => void }) {
  const [f, setF] = useState({ launchpad: 'montra' as LaunchpadId, name: '', symbol: '', image: '', description: '', x: '', telegram: '', website: '', devBuy: '0.5', wallets: 5, eachBuy: '0.2', buyMode: 'bundle' as 'bundle' | 'separate', montraFeePct: 1, buyFeePct: '2', sellFeePct: '2' });
  const [preview, setPreview] = useState<Preview | null>(null);
  const [state, setState] = useState<'idle' | 'simulating' | 'paying' | 'launching'>('idle');
  const [err, setErr] = useState('');
  const [sentHash, setSentHash] = useState<Hex | null>(null);
  const [source, setSource] = useState<'fresh' | 'mine'>('fresh');
  const [picked, setPicked] = useState<Address[]>([]);
  const [walletBuys, setWalletBuys] = useState<string[]>(Array(MAX_WALLETS).fill('0.2'));
  const [imageUploading, setImageUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mine = engine.wallets().filter((w) => w.address !== engine.dev.address);
  const count = source === 'mine' ? picked.length : f.wallets;
  const pad = launchpadFor(f.launchpad);
  const toggle = (a: Address) => {
    setPreview(null);
    setPicked((p) => (p.includes(a) ? p.filter((x) => x !== a) : p.length >= MAX_WALLETS ? p : [...p, a]));
  };
  const set = (k: keyof typeof f, v: string | number) => {
    setF((o) => ({ ...o, [k]: v }));
    setPreview(null);
  };
  const presetNow = (): Omit<LaunchPreset, 'name'> => ({
    launchpad: f.launchpad, montraFeePct: f.montraFeePct, buyFeePct: f.buyFeePct, sellFeePct: f.sellFeePct,
    devBuy: f.devBuy, wallets: f.wallets, eachBuy: f.eachBuy, buyMode: f.buyMode, source, picked,
    walletBuys: walletBuys.slice(), x: f.x, telegram: f.telegram, website: f.website,
  });
  const loadPreset = (p: LaunchPreset) => {
    setF((o) => ({ ...o, launchpad: p.launchpad, montraFeePct: p.montraFeePct, buyFeePct: p.buyFeePct, sellFeePct: p.sellFeePct, devBuy: p.devBuy, wallets: p.wallets, eachBuy: p.eachBuy, buyMode: p.buyMode, x: p.x, telegram: p.telegram, website: p.website }));
    // Saved wallets that were deleted since are left out
    const have = new Set(mine.map((w) => w.address.toLowerCase()));
    setSource(p.source);
    setPicked(p.picked.filter((a) => have.has(a.toLowerCase())).slice(0, MAX_WALLETS));
    setWalletBuys([...p.walletBuys, ...Array(MAX_WALLETS).fill('0.2')].slice(0, MAX_WALLETS));
    setPreview(null);
    setErr('');
  };

  // Images must have a public URL in token metadata; the server stores the file.
  const uploadImageFile = async (file: File) => {
    if (imageUploading || state !== 'idle') return;
    if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.type)) { setErr('Choose PNG, JPG, GIF or WebP'); return; }
    if (!file.size || file.size > 3 * 1024 * 1024) { setErr('Choose an image smaller than 3 MB'); return; }
    setPreview(null);
    setImageUploading(true);
    setErr('');
    try {
      const res = await fetch('/api/upload-image', { method: 'POST', headers: { 'Content-Type': file.type }, body: file });
      const data = await res.json().catch(() => ({})) as { url?: string; error?: string };
      if (!res.ok || !data.url) throw new Error(data.error ?? 'Image storage is unavailable. Please try again.');
      if (!/^(https:\/\/|ipfs:\/\/)\S+$/.test(data.url)) throw new Error('Image storage returned an invalid link');
      set('image', data.url);
    } catch (e) { setErr(`Image upload failed: ${errText(e)}`); }
    finally { setImageUploading(false); }
  };

  const problems = useMemo(() => {
    const p: string[] = [];
    if (f.name.trim().length < 2 || (f.launchpad !== 'montra' && f.name.trim().length > 24)) p.push('name');
    if (!(f.launchpad !== 'montra' ? /^[A-Z0-9]{2,8}$/ : /^[A-Z0-9]{2,10}$/).test(f.symbol)) p.push('ticker');
    if (f.image && !/^(https:\/\/|ipfs:\/\/)\S+$/.test(f.image)) p.push('image link');
    if (f.launchpad === 'montra' && !MONTRA_FEE_TIERS.some((tier) => tier.pct === f.montraFeePct)) p.push('Montra trading fee');
    if ((f.launchpad === 'kleos' || f.launchpad === 'elyspump' || f.launchpad === 'boxa') && (![f.buyFeePct, f.sellFeePct].every(v => /^\d{1,2}(\.\d{1,2})?$/.test(v) && Number(v) >= (f.launchpad === 'elyspump' ? 0 : 1) && Number(v) <= 10))) p.push(`${launchpadFor(f.launchpad).name} taxes`);
    if (!amountOk(f.devBuy)) p.push('dev buy');
    if (walletBuys.slice(0, count).some(v => !amountOk(v) || Number(v) < 0.001)) p.push('HYPE for each wallet');
    if (count < 1) p.push('bundle wallets');
    return p;
  }, [f, count, walletBuys]);

  const draft = (): Draft => ({
    launchpad: f.launchpad,
    montraCategory: MONTRA_FEE_TIERS.find((tier) => tier.pct === f.montraFeePct)?.category ?? -1,
    buyFeeBps: f.launchpad === 'kleos' || f.launchpad === 'elyspump' || f.launchpad === 'boxa' ? Math.round(Number(f.buyFeePct) * 100) : 0,
    sellFeeBps: f.launchpad === 'kleos' || f.launchpad === 'elyspump' || f.launchpad === 'boxa' ? Math.round(Number(f.sellFeePct) * 100) : 0,
    name: f.name.trim(),
    symbol: f.symbol,
    image: f.image.trim(),
    description: f.description.trim(),
    x: f.x.trim() || undefined,
    telegram: f.telegram.trim() || undefined,
    website: f.website.trim() || undefined,
    devBuy: parseEther(f.devBuy.trim()),
    wallets: count,
    eachBuy: parseEther(f.eachBuy.trim()),
    walletBuys: walletBuys.slice(0, count).map(v => parseEther(v.trim())),
    buyMode: f.buyMode,
    useWallets: source === 'mine' ? picked : undefined,
  });

  const simulate = async () => {
    setErr('');
    setState('simulating');
    try {
      const p = await engine.preview(draft());
      // Check % buy limits before showing the preview
      const maxDevPct = p.draft.launchpad === 'kleos' ? 5 : MAX_DEV_PCT;
      if (p.draft.devBuy > 0n && p.devPct > maxDevPct) {
        setErr(`Your dev buy would get ${p.devPct.toFixed(2)}% of supply — the max is ${maxDevPct}%. Lower the dev buy amount and simulate again.`);
        setPreview(null);
        return;
      }
      const maxWalletPct = p.walletPct.length ? Math.max(...p.walletPct) : 0;
      if (maxWalletPct > MAX_WALLET_PCT) {
        setErr(`Each bundle wallet would get up to ${maxWalletPct.toFixed(2)}% of supply — the max is ${MAX_WALLET_PCT}% per wallet. Lower the per-wallet amount and simulate again.`);
        setPreview(null);
        return;
      }
      setPreview(p);
    } catch (e) {
      setErr(`Couldn't simulate this launch: ${errText(e)}`);
    } finally {
      setState('idle');
    }
  };

  // What the launch wallet is missing for this launch; the connected wallet pays it.
  const payAmount = preview ? payFromWallet(preview) : 0n;
  const canPay = !!preview && (preview.enough || (mainBalance !== null && mainBalance > payAmount));

  const launch = async () => {
    if (!preview) return;
    setErr('');
    try {
      if (payAmount > 0n) {
        setState('paying');
        const paid = await fundFromInjected(engine.dev.address, payAmount);
        const receipt = await client.waitForTransactionReceipt({ hash: paid, timeout: 120_000 });
        if (receipt.status !== 'success') throw new Error('The payment from your wallet did not go through. Nothing was launched');
      }
      setState('launching');
      const l = await engine.launchToken(preview, setSentHash);
      if (l.status === 'failed') setErr(l.buyMode === 'separate' ? 'Launch reverted. Funded bundle wallets still hold their HYPE; export their keys from Wallets to recover it.' : 'The launch transaction reverted. Your HYPE was not spent, only gas');
      onLaunched(l.id);
    } catch (e) {
      setErr(`Launch failed: ${errText(e)}`);
      setState('idle');
      setPreview(null);
    }
  };

  const spend = (amountOk(f.devBuy) ? Number(f.devBuy) : 0) + walletBuys.slice(0, count).reduce((sum, v) => sum + (amountOk(v) ? Number(v) : 0), 0);
  const fee = (Number(feeFor(10n ** 18n)) / 1e18) * spend; // the fee rate, applied to the spend

  return (
    <div className="page">
      <PageHead
        title="New launch"
        sub="Pick a launchpad, then set the token and the buys"
      />
      <PresetBar account={engine.vault.account} current={presetNow} onLoad={loadPreset} disabled={state !== 'idle' || imageUploading} />
      <section className="card launch-destination">
        <div className="launch-destination-head">
          <h2>Launch on</h2>
        </div>
        <div className="launchpad-options" role="radiogroup" aria-label="Launchpad">
          {Object.values(LAUNCHPADS).map((option) => (
            <button key={option.id} type="button" role="radio" aria-checked={f.launchpad === option.id} className={`launchpad-option ${f.launchpad === option.id ? 'selected' : ''}`} disabled={state !== 'idle' || imageUploading} onClick={() => set('launchpad', option.id)}>
              <span className="launchpad-option-title">{option.id === 'ascend' ? <span className="launchpad-letter" aria-hidden="true">A</span> : <img src={`/launchpads/${option.id}.${option.id === 'montra' ? 'svg' : 'png'}`} alt="" />}<strong>{option.name}</strong></span>
              <span className="launchpad-option-detail">{option.id === 'montra' ? 'One fee for buys and sells' : option.id === 'kleos' ? 'Choose buy and sell tax · 80% creator share' : option.id === 'perpme' ? '1% pool fee · no transfer tax' : option.id === 'pangea' ? '1% hook fee · 40 HYPE opening cap' : option.id === 'zyora' ? '1% trading fee · 70% creator share' : option.id === 'ascend' ? 'Pairs with WHYPE · Ascend sets the fee' : 'Choose buy and sell tax · 70% creator share'}</span>
            </button>
          ))}
        </div>
      </section>
      <div className="launch-grid">
        <form
          className="launch-form"
          onPaste={(e) => { const file = Array.from(e.clipboardData.files).find(f => f.type.startsWith('image/')); if (file) { e.preventDefault(); void uploadImageFile(file); } }}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => { e.preventDefault(); const file = e.dataTransfer.files[0]; if (file) void uploadImageFile(file); }}
          onSubmit={(e) => {
            e.preventDefault();
            void simulate();
          }}
        >
          <fieldset disabled={state !== 'idle' || imageUploading}>
            <legend>Token</legend>
            <div className="row-2">
              <label className="field">
                <span>Name</span>
                <input className="input" value={f.name} maxLength={f.launchpad !== 'montra' ? 24 : 32} placeholder="Elysium Frog" onChange={(e) => set('name', e.target.value)} />
              </label>
              <label className="field">
                <span>Ticker</span>
                <input className="input mono" value={f.symbol} maxLength={f.launchpad !== 'montra' ? 8 : 10} placeholder="EFROG" onChange={(e) => set('symbol', e.target.value.replace(/^\$/, '').toUpperCase().replace(/[^A-Z0-9]/g, ''))} />
              </label>
            </div>
            <label className="field">
              <span>Image</span>
              <div className="image-input-row">
                <input
                  className="input"
                  value={f.image}
                  placeholder="https://… or ipfs://… or upload below"
                  onChange={(e) => set('image', e.target.value)}
                  style={{ flex: 1 }}
                />
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ whiteSpace: 'nowrap' }}
                  disabled={imageUploading}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {imageUploading ? 'Uploading…' : 'Choose image'}
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  style={{ display: 'none' }}
                  onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadImageFile(f); e.target.value = ''; }}
                />
              </div>
              <small className="muted">Choose a file, drop it here, or paste a copied image (Ctrl+V). PNG, JPG, GIF or WebP, up to 3 MB. Images are published publicly.</small>
            </label>
            <label className="field">
              <span>Description</span>
              <textarea className="input" value={f.description} maxLength={280} onChange={(e) => set('description', e.target.value)} />
            </label>
          </fieldset>

          <fieldset disabled={state !== 'idle' || imageUploading}>
            <details className="optional-links">
              <summary>Links (optional)</summary>
              <div className="row-3">
              <label className="field">
                <span>X</span>
                <input className="input" value={f.x} placeholder="https://x.com/…" onChange={(e) => set('x', e.target.value)} />
              </label>
              <label className="field">
                <span>Telegram</span>
                <input className="input" value={f.telegram} placeholder="https://t.me/…" onChange={(e) => set('telegram', e.target.value)} />
              </label>
              <label className="field">
                <span>Website</span>
                <input className="input" value={f.website} placeholder="https://…" onChange={(e) => set('website', e.target.value)} />
              </label>
              </div>
            </details>
          </fieldset>

          <fieldset disabled={state !== 'idle' || imageUploading}>
            <legend>{f.launchpad === 'perpme' || f.launchpad === 'pangea' || f.launchpad === 'zyora' || f.launchpad === 'ascend' ? 'Trading fee' : 'Trading tax'}</legend>
            {f.launchpad === 'montra' ? (
              <div className="fee-choice">
                <span className="fee-choice-label">Buy and sell · {f.montraFeePct}%</span>
                <div className="fee-presets" role="group" aria-label="Montra trading fee">
                  {MONTRA_FEE_TIERS.map((tier) => <button key={tier.pct} type="button" className="fee-preset" aria-pressed={f.montraFeePct === tier.pct} onClick={() => set('montraFeePct', tier.pct)}>{tier.pct}%</button>)}
                </div>
                <p className="note">Montra uses the same pool fee for buys and sells.</p>
              </div>
            ) : f.launchpad === 'perpme' ? (
              <p className="note">PerpMe opens a HYPE pool with a 1% fee on buys and sells. There is no transfer tax; 80% of the quote-side pool fees go to your dev wallet.</p>
            ) : f.launchpad === 'pangea' ? (
              <p className="note">Pangea opens a HYPE pool at a 40 HYPE starting market cap. Its hook takes a 1% trading fee, with 80% going to your dev wallet.</p>
            ) : f.launchpad === 'ascend' ? (
              <p className="note">Ascend pairs the coin with WHYPE and sets its own trading fee. Its launch has no picture or description: Ascend's site adds those. Your buys wrap HYPE as they go, and its coins sell through Agora's route, which takes 0.5%.</p>
            ) : f.launchpad === 'zyora' ? (
              <p className="note">Zyora takes a 1% fee on buys and sells. 70% of it goes to your dev wallet; the rest is burned or kept by Zyora. Its coins sell through Agora's route, which takes 0.5%.</p>
            ) : (
              <>
                <div className="row-2">
                  {(['buyFeePct', 'sellFeePct'] as const).map((key) => (
                    <div className="fee-choice" key={key}>
                      <span className="fee-choice-label">{key === 'buyFeePct' ? 'Buy tax' : 'Sell tax'} · {f[key] || '0'}%</span>
                      <div className="fee-presets" role="group" aria-label={key === 'buyFeePct' ? 'Buy tax' : 'Sell tax'}>
                        {feePresets.map((pct) => <button key={pct} type="button" className="fee-preset" aria-pressed={Number(f[key]) === pct} onClick={() => set(key, String(pct))}>{pct}%</button>)}
                      </div>
                      <label className="fee-custom"><span>Custom ({f.launchpad === 'elyspump' ? '0' : '1'}–10%)</span><span className="input-suffix"><input className="input mono" inputMode="decimal" value={f[key]} onChange={(e) => set(key, e.target.value)} /><em>%</em></span></label>
                    </div>
                  ))}
                </div>
                <p className="note">{f.launchpad === 'kleos' ? 'Kleos takes 20% of the tax; your dev wallet receives the other 80%.' : f.launchpad === 'boxa' ? 'BOXA keeps 30% of the tax; your dev wallet receives the other 70%.' : 'ElysPump keeps 30% of trading fees; your dev wallet receives the other 70%.'}</p>
              </>
            )}
          </fieldset>

          <fieldset disabled={state !== 'idle' || imageUploading}>
            <legend>Buys</legend>
            <p className="note">Myrimdon checks the buy size: up to {f.launchpad === 'kleos' ? 5 : MAX_DEV_PCT}% for dev and {MAX_WALLET_PCT}% per bundle wallet. These aren't token-wide holding limits.</p>
            <div className="row-2">
              <label className="field">
                <span>Dev buy</span>
                <span className="input-suffix">
                  <input className="input mono" inputMode="decimal" value={f.devBuy} onChange={(e) => set('devBuy', e.target.value)} />
                  <em>HYPE</em>
                </span>
              </label>
            </div>
            <div className="field">
              <span>
                Bundle wallets <span className="mono" style={{ color: 'var(--text)', marginLeft: 8 }}>{count}</span>
              </span>
              <div className="segmented" role="tablist">
                <button type="button" className={source === 'fresh' ? 'on' : ''} onClick={() => { setSource('fresh'); setPreview(null); }}>Fresh wallets</button>
                <button type="button" className={source === 'mine' ? 'on' : ''} onClick={() => { setSource('mine'); setPreview(null); }}>My wallets</button>
              </div>
              {source === 'fresh' ? (
                <>
                  <input className="range" type="range" min={1} max={MAX_WALLETS} value={f.wallets} onChange={(e) => set('wallets', Number(e.target.value))} />
                  <small>{count + 1} wallets selected, including dev.</small>
                </>
              ) : mine.length === 0 ? (
                <small>No other wallets yet. Import or make some on the Wallet page</small>
              ) : (
                <>
                  <div className="pick-list">
                    {mine.map((w) => (
                      <label key={w.address} className="pick-row">
                        <input type="checkbox" checked={picked.includes(w.address)} disabled={!picked.includes(w.address) && picked.length >= MAX_WALLETS} onChange={() => toggle(w.address)} />
                        <span>{w.label}</span>
                        <span className="mono muted">{short(w.address)}</span>
                      </label>
                    ))}
                  </div>
                  <small>Pick up to {MAX_WALLETS}. Myrimdon funds each wallet from your dev wallet before launch.</small>
                </>
              )}
            </div>
            <div className="wallet-buy-list">
              {Array.from({ length: count }, (_, i) => (
                <label className="wallet-buy-row" key={source === 'mine' ? picked[i] : i}>
                  <span>{source === 'mine' ? (mine.find(w => w.address === picked[i])?.label ?? `Wallet ${i + 1}`) : `Wallet ${i + 1}`}</span>
                  <span className="input-suffix"><input className="input mono" inputMode="decimal" aria-label={`Wallet ${i + 1} buy amount`} value={walletBuys[i] ?? '0.2'} onChange={(e) => { const value = e.target.value; setWalletBuys(a => a.map((v, j) => j === i ? value : v)); setPreview(null); }} /><em>HYPE</em></span>
                </label>
              ))}
            </div>
            <div className="field">
              <span>How bundle wallets buy</span>
              <div className="segmented" role="radiogroup" aria-label="Buy mode">
                <button type="button" role="radio" aria-checked={f.buyMode === 'bundle'} className={f.buyMode === 'bundle' ? 'on' : ''} onClick={() => set('buyMode', 'bundle')}>Same transaction</button>
                <button type="button" role="radio" aria-checked={f.buyMode === 'separate'} className={f.buyMode === 'separate' ? 'on' : ''} onClick={() => set('buyMode', 'separate')}>Separate wallet buys</button>
              </div>
              <small>{f.buyMode === 'bundle' ? 'All buys land together with the launch. Trade charts may show dev as buyer.' : 'Wallets are funded first, then each wallet sends its own buy after dev launches. Other trades can get in first; buys may fail if price moves. Wallet funding remains visible on-chain.'}</small>
            </div>
          </fieldset>

          <div className="form-total">
            <div className="secondary">Spend</div>
            <div className="mono">
              {spend.toLocaleString('en-US', { maximumFractionDigits: 4 })} HYPE{fee > 0 && <span className="muted"> + {fee.toLocaleString('en-US', { maximumFractionDigits: 4 })} fee</span>}
            </div>
          </div>
          <button className="btn btn-secondary btn-lg" disabled={problems.length > 0 || imageUploading || state !== 'idle'}>
            <RefreshCw size={16} strokeWidth={1.5} /> {state === 'simulating' ? 'Simulating on mainnet…' : preview ? 'Simulate again' : 'Simulate launch'}
          </button>
          {problems.length > 0 && <div className="muted" style={{ fontSize: 13 }}>Still needed: {problems.join(', ')}</div>}
        </form>

        <section className="card preview">
          {!preview ? (
            <div className="preview-empty">
              <div className="secondary">Preview</div>
              <p className="note" style={{ maxWidth: 320 }}>
                Simulate to see the exact share of supply the dev wallet and each bundle wallet will get. Nothing is sent and no HYPE moves.
              </p>
            </div>
          ) : (
            <PreviewBody p={preview} dev={engine.dev.address} />
          )}
          {err && <div className="error" style={{ marginTop: 16 }}>{err}</div>}
          {preview && (
            <div className="preview-actions">
              {canPay ? (
                <>
                  <button className="btn btn-clay btn-lg" onClick={() => void launch()} disabled={imageUploading || state !== 'idle'}>
                    {state === 'paying' ? 'Approve in your wallet…' : state === 'launching' ? (sentHash ? 'Waiting for the block…' : 'Signing…') : `Launch $${preview.draft.symbol}`}
                  </button>
                  {payAmount > 0n && state === 'idle' && <p className="note launch-pay-note">Your wallet pays {hype(payAmount)} HYPE for this launch. Approve it when your wallet asks</p>}
                </>
              ) : (
                <div className="error">Not enough HYPE in your wallet. This launch needs {hype(payAmount)} HYPE and your wallet has {mainBalance === null ? '…' : hype(mainBalance)}</div>
              )}
              {sentHash && (
                <a className="btn btn-ghost" href={txUrl(sentHash)} target="_blank" rel="noreferrer">
                  Transaction <ArrowUpRight size={14} strokeWidth={1.5} />
                </a>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function PreviewBody({ p, dev }: { p: Preview; dev: Address }) {
  const d = p.draft;
  const rows = [
    { label: 'Dev wallet', address: dev as string, pct: p.devPct },
    ...p.walletPct.map((pct, i) => ({ label: `Wallet ${i + 1}`, address: p.bundle[i]!.account.address, pct })),
  ];
  return (
    <>
      <div className="preview-head">
        <div style={{ display: 'flex', gap: 12, alignItems: 'center', minWidth: 0 }}>
          {d.image && <img className="token-img" src={d.image.replace(/^ipfs:\/\//, 'https://ipfs.io/ipfs/')} alt="" />}
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 22, lineHeight: '28px', fontWeight: 500 }}>${d.symbol}</div>
            <div className="secondary" style={{ fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {d.name}
            </div>
          </div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div className="secondary" style={{ fontSize: 13 }}>You hold</div>
          <div className="mono clay" style={{ fontSize: 28, lineHeight: '32px' }}>
            {p.totalPct.toFixed(2)}%
          </div>
        </div>
      </div>
      <RankList rows={rows} block={d.buyMode === 'separate' ? undefined : blockFmt(p.block)} />
      <p className="preview-meta">
        {launchpadFor(d.launchpad).name} · {d.buyMode === 'separate' ? 'Separate wallet buys' : 'Same transaction'} · {d.launchpad === 'montra' ? `${MONTRA_FEE_TIERS.find((tier) => tier.category === d.montraCategory)?.pct ?? 1}% trading fee` : d.launchpad === 'perpme' ? '1% pool fee' : d.launchpad === 'pangea' ? '1% hook fee' : d.launchpad === 'zyora' ? '1% trading fee' : d.launchpad === 'ascend' ? 'WHYPE pair' : `${d.buyFeeBps / 100}% buy, ${d.sellFeeBps / 100}% sell tax`}
      </p>
      <dl className="costs">
        <div><dt>{d.buyMode === 'separate' ? 'Buys, all wallets' : 'Buys'}</dt><dd className="mono">{hype(p.spend)} HYPE</dd></div>
        <div><dt>Fee and gas</dt><dd className="mono">{hype(p.fee + p.gasCost)} HYPE</dd></div>
        <div className="costs-total"><dt>You pay</dt><dd className="mono">{hype(payFromWallet(p))} HYPE</dd></div>
      </dl>
      <p className="note" style={{ marginTop: 12 }}>
        {d.buyMode === 'separate'
          ? `Each wallet buys with its own HYPE just after the launch${p.walletShort.some((x) => x > 0n) ? ', and you top up the ones that are short' : ''}. Every buy has a 5% price floor`
          : 'Every buy lands in the launch transaction, with a 5% price floor'}
      </p>
    </>
  );
}

// ---------------------------------------------------------------------------
// Launches
// ---------------------------------------------------------------------------

function Launches({ engine, open, newLaunch }: { engine: Engine; open: (id: string) => void; newLaunch: () => void }) {
  const [showRemoved, setShowRemoved] = useState(false);
  const removed = engine.launches().filter(l => l.archived).length;
  const ls = engine.launches().filter(l => !!l.archived === showRemoved);
  return (
    <div className="page">
      <PageHead title={showRemoved ? 'Removed launches' : 'Launches'} sub={showRemoved ? `${removed} kept for wallet recovery` : `${ls.length} in this browser`} right={<button className="btn btn-primary" onClick={newLaunch}><Plus size={16} strokeWidth={1.5} /> New launch</button>} />
      {removed > 0 && <button className="btn btn-ghost" style={{ marginBottom: 16 }} onClick={() => setShowRemoved(v => !v)}>{showRemoved ? 'Back to launches' : `Show removed (${removed})`}</button>}
      {ls.length === 0 ? (
        <div className="card empty">
          <p className="note">{showRemoved ? 'No removed launches.' : 'No launches here. Your launches and their wallets show up here.'}</p>
        </div>
      ) : (
        <div className="card table">
          <div className="table-row table-headrow">
            <span>Token</span>
            <span>Launchpad</span>
            <span>Wallets</span>
            <span>Status</span>
            <span>Block</span>
            <span>Date</span>
          </div>
          {ls.map((l) => (
            <button key={l.id} className="table-row" onClick={() => open(l.id)}>
              <span>
                <b style={{ fontWeight: 500 }}>${l.symbol}</b> <span className="secondary">{l.name}</span>
              </span>
              <span className="secondary">{padName(l)}{l.bought ? ' · bought' : ''}</span>
              <span className="mono">{l.wallets.length + 1}</span>
              <span className={`status status-${l.status}`}>{l.status === 'live' ? 'Live' : l.status === 'pending' ? 'Pending' : 'Failed'}</span>
              <span className="stamp">{l.block ? `blk ${blockFmt(l.block)}` : ''}</span>
              <span className="mono muted">{new Date(l.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function LaunchDetail({ engine, id, onChange, back }: { engine: Engine; id: string; onChange: () => void; back: () => void }) {
  const l = engine.launch(id) as StoredLaunch;
  const [st, setSt] = useState<LaunchState | null>(null);
  const [bundleHype, setBundleHype] = useState<bigint[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; hash?: Hex } | null>(null);
  const [showKeys, setShowKeys] = useState(false);
  const [sellSelected, setSellSelected] = useState<boolean[]>(() => [false, ...(l?.wallets ?? []).map(() => true)]);
  const [sellPct, setSellPct] = useState<number | null>(null);
  const [orders, setOrders] = useState<TakeProfitOrder[]>(() => engine.vault.data.takeProfits?.filter(o => o.launchId === id) ?? []);
  const [targetCap, setTargetCap] = useState('');
  const [stepPct, setStepPct] = useState('25');
  const [stepDir, setStepDir] = useState<'up' | 'down'>('up');
  const [stepWallet, setStepWallet] = useState(() => l?.wallets.length ? '0' : '-1');
  const [marketCap, setMarketCap] = useState<number | null>(null);
  const [monitoring, setMonitoring] = useState(false);
  const [ladderError, setLadderError] = useState('');
  const targetNum = Number(targetCap);
  const targetOk = targetCap !== '' && Number.isFinite(targetNum) && targetNum > 0 && (marketCap === null || (stepDir === 'up' ? targetNum > marketCap : targetNum < marketCap));
  const targetHint = targetCap !== '' && marketCap !== null && Number.isFinite(targetNum) && targetNum > 0 && !targetOk ? (stepDir === 'up' ? `Set a target above the current ${usdFull(marketCap)}` : `Set a stop below the current ${usdFull(marketCap)}`) : '';
  const stopMonitor = useRef<(() => void) | null>(null);
  const checking = useRef(false);
  useEffect(() => { setSellSelected([false, ...(l?.wallets ?? []).map(() => true)]); setSellPct(null); setStepWallet(l?.wallets.length ? '0' : '-1'); }, [id]);
  const alive = useRef(true);

  const load = useCallback(() => {
    if (l?.token) {
      engine.state(l).then((s) => alive.current && setSt(s), () => {});
      Promise.all(l.wallets.map(w => engine.balance(w.address))).then(b => alive.current && setBundleHype(b), () => {});
      currentMarketCapUsd(l.token).then(c => alive.current && setMarketCap(c), () => {});
      if (l.bought && l.buyPending?.length) engine.reconcileBuy(l).then(() => alive.current && onChange(), () => {});
    }
  }, [engine, l, onChange]);
  useEffect(() => {
    alive.current = true;
    load();
    const t = setInterval(load, 20_000);
    return () => {
      alive.current = false;
      clearInterval(t);
    };
  }, [load]);
  useEffect(() => () => { stopMonitor.current?.(); }, [id]);

  const showOrders = () => setOrders([...(engine.vault.data.takeProfits ?? []).filter(o => o.launchId === id)]);

  const addStep = async () => {
    try {
      if (monitoring) throw new Error('Pause monitoring before changing steps');
      if (!l?.token || l.status !== 'live') throw new Error('Open a live launch first');
      const target = Number(targetCap);
      const percent = Number(stepPct);
      const walletIndex = Number(stepWallet);
      if (!Number.isFinite(target) || target <= 0) throw new Error('Enter a valid target market cap in USD');
      if (!Number.isInteger(percent) || percent < 1 || percent > 100) throw new Error('Choose 1% to 100%');
      if (!Number.isInteger(walletIndex) || walletIndex < -1 || walletIndex >= l.wallets.length) throw new Error('Choose a wallet');
      const now = await currentMarketCapUsd(l.token);
      setMarketCap(now);
      if (stepDir === 'up' && target <= now) throw new Error('Set a target above the current market cap');
      if (stepDir === 'down' && target >= now) throw new Error('Set a stop below the current market cap');
      const balance = await engine.tokenBalance(l, walletIndex);
      if (balance <= 0n) throw new Error('This wallet has no tokens to sell');
      const amount = balance * BigInt(percent) / 100n;
      if (amount <= 0n) throw new Error('That percentage is too small for this balance');
      const reserved = (engine.vault.data.takeProfits ?? [])
        .filter(o => o.launchId === id && o.walletIndex === walletIndex && ['armed', 'sending', 'review'].includes(o.status))
        .reduce((sum, o) => sum + BigInt(o.tokenAmount), 0n);
      if (reserved + amount > balance) throw new Error('These steps reserve more tokens than this wallet holds');
      const order: TakeProfitOrder = { id: crypto.randomUUID(), launchId: id, walletIndex, targetMarketCapUsd: target, percent, direction: stepDir, tokenAmount: amount.toString(), status: 'armed', createdAt: Date.now() };
      await engine.vault.update(d => { (d.takeProfits ??= []).push(order); });
      showOrders();
      setTargetCap('');
      setLadderError('');
    } catch (e) { setLadderError(errText(e)); }
  };

  const removeStep = async (orderId: string) => {
    if (monitoring) return;
    await engine.vault.update(d => { d.takeProfits = (d.takeProfits ?? []).filter(o => o.id !== orderId || o.status === 'sending'); });
    showOrders();
  };

  const startMonitoring = () => {
    if (!('locks' in navigator)) { setLadderError('Monitoring needs a browser with Web Locks, such as recent Chrome or Edge'); return; }
    setLadderError('');
    void navigator.locks.request(`myrimdon-take-profit-${id}`, { ifAvailable: true }, async lock => {
      if (!lock) { setLadderError('This launch is already being monitored in another tab'); return; }
      try {
        await engine.vault.refresh();
        if (!alive.current) return;
        showOrders();
        setMonitoring(true);
        await new Promise<void>(resolve => { stopMonitor.current = resolve; });
      } finally { stopMonitor.current = null; setMonitoring(false); }
    }).catch(e => setLadderError(errText(e)));
  };

  useEffect(() => {
    if (!monitoring || !l?.token) return;
    const check = async () => {
      if (checking.current || busy) return;
      checking.current = true;
      try {
        const cap = await currentMarketCapUsd(l.token!);
        setMarketCap(cap);
        setLadderError('');
        const hit = (o: TakeProfitOrder, c: number) => (o.direction === 'down' ? c <= o.targetMarketCapUsd : c >= o.targetMarketCapUsd);
        const due = (engine.vault.data.takeProfits ?? [])
          .filter(o => o.launchId === id && o.status === 'armed' && hit(o, cap))
          .sort((a, b) => a.targetMarketCapUsd - b.targetMarketCapUsd)[0];
        if (!due) return;
        // Recheck immediately before sending; a stale price must never trigger a sale.
        if (!hit(due, await currentMarketCapUsd(l.token!))) return;
        await engine.vault.update(d => { const o = d.takeProfits?.find(x => x.id === due.id); if (o) o.status = 'sending'; });
        showOrders();
        try {
          await engine.sellExact(l, due.walletIndex, BigInt(due.tokenAmount), async hash => {
            await engine.vault.update(d => { const o = d.takeProfits?.find(x => x.id === due.id); if (o) o.txHash = hash; });
            showOrders();
          });
          await engine.vault.update(d => { const o = d.takeProfits?.find(x => x.id === due.id); if (o) o.status = 'filled'; });
          onChange();
          load();
        } catch (e) {
          await engine.vault.update(d => { const o = d.takeProfits?.find(x => x.id === due.id); if (o) { o.status = o.txHash ? 'review' : 'failed'; o.error = errText(e); } });
          setLadderError(errText(e));
        }
        showOrders();
      } catch (e) { setLadderError(errText(e)); }
      finally { checking.current = false; }
    };
    void check();
    const timer = setInterval(() => void check(), 15_000);
    return () => clearInterval(timer);
  }, [monitoring, busy, engine, id, l, load, onChange]);

  if (!l) return null;

  // wallets in picker order: dev (index -1) then bundle wallets (index 0..N-1)
  const pickerWallets = [
    { label: 'Dev wallet', address: l.dev ?? '', idx: -1 },
    // A bought coin's wallets keep the names from the Wallet page; a launch numbers them in launch order.
    ...l.wallets.map((w, i) => ({ label: (l.bought && engine.wallets().find((s) => s.address === w.address)?.label) || `Wallet ${i + 1}`, address: w.address, idx: i })),
  ];

  const act = async (name: string, fn: () => Promise<{ text: string; hash?: Hex }>) => {
    setBusy(name);
    setMsg(null);
    try {
      const r = await fn();
      setMsg({ ok: true, ...r });
      onChange();
      load();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
      setSellPct(null);
    }
  };

  const confirmSell = () => {
    if (sellPct === null) return;
    const pct = sellPct;
    const walletIndices = pickerWallets.filter((_, i) => sellSelected[i]).map((w) => w.idx);
    act(`sell${pct}`, async () => {
      const r = await engine.sell(l, pct, walletIndices);
      return { text: `Sold ${pct}% from ${walletIndices.length} wallet${walletIndices.length === 1 ? "" : "s"}. ${hype(r.received)} HYPE went to your wallet ${short(engine.payout)}`, hash: r.hash };
    });
  };

  const toggleRemoved = async () => {
    if (monitoring || orders.some(o => o.status === 'armed' || o.status === 'sending')) return;
    await engine.vault.update(d => { const record = d.launches.find(x => x.id === id); if (record) record.archived = !record.archived; });
    onChange();
    back();
  };

  return (
    <div className="page">
      <button className="btn btn-ghost" style={{ marginBottom: 8, marginLeft: -8 }} onClick={back}>
        Launches
      </button>
      <PageHead
        title={`$${l.symbol}`}
        sub={
          <span style={{ display: 'inline-flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            {l.name}
            <span>{padName(l)}{l.bought ? ' · bought here' : ''}</span>
            <span className={`status status-${l.status}`}>{l.status === 'live' ? 'Live' : l.status === 'pending' ? 'Pending' : 'Failed'}</span>
            {l.token && <CopyText text={l.token} />}
          </span>
        }
        right={
          l.txHash && (
            <a className="btn btn-secondary" href={txUrl(l.txHash)} target="_blank" rel="noreferrer">
              {l.bought ? 'Buy transaction' : 'Launch transaction'} <ArrowUpRight size={14} strokeWidth={1.5} />
            </a>
          )
        }
      />

      {l.status === 'pending' && <div className="card empty"><p className="note">{l.bought ? 'Wallet buys are awaiting confirmation. Check their transactions before buying again.' : 'Waiting for the launch transaction. If you closed the tab while it was sending, check the transaction link.'}</p></div>}
      {l.status === 'failed' && <div className="card empty"><p className="note">{l.bought ? 'The wallet buy transactions reverted. Check their transaction links; HYPE sent to other wallets remains there.' : l.buyMode === 'separate' ? 'The launch did not go through. Any HYPE already funded to bundle wallets remains there. Export their keys from Wallets to recover it.' : 'The launch did not go through. Your HYPE was not spent beyond gas.'}</p></div>}
      {!!l.buyTxHashes?.length && <div className="card empty" style={{ marginBottom: 20 }}><p className="note">Wallet buy transactions</p><div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>{l.buyTxHashes.map((hash, i) => <a key={hash} href={txUrl(hash)} target="_blank" rel="noreferrer">Wallet {i + 1} · {l.buyPending?.includes(i) ? 'pending' : 'view'} ↗</a>)}</div>{!!l.buyPending?.length && <button className="btn btn-secondary" disabled={!!busy} onClick={() => void act('check', async () => { await engine.reconcileBuy(l); return { text: 'Checked wallet transactions' }; })}>Check confirmations</button>}</div>}
      {l.status === 'live' && (
        <><div className="detail-grid">
          <section className="card holdings">
            <div className="holdings-head">
              <div>
                <div className="secondary" style={{ fontSize: 13 }}>You hold</div>
                <div className="mono clay" style={{ fontSize: 32, lineHeight: '36px' }}>{st ? pctText(st.totalPct) : '…'}</div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div className="secondary" style={{ fontSize: 13 }}>Selling all now</div>
                <div className="mono" style={{ fontSize: 22, lineHeight: '28px' }}>{st ? (st.sellAllQuote === null ? 'No quote' : `≈ ${hype(st.sellAllQuote)} HYPE`) : '…'}</div>
              </div>
            </div>
            {st && <RankList rows={st.holdings.map((h) => ({ label: h.label, address: h.address, pct: h.pct }))} block={l.bought || l.buyMode === 'separate' ? undefined : l.block ? blockFmt(l.block) : undefined} />}
            {st && st.sellAllQuote === null && (
              <p className="note" style={{ marginTop: 12 }}>
                The launchpad pool can't quote a sale right now. If the token moved to another exchange, export the keys and sell there.
              </p>
            )}
            <p className="note" style={{ margin: '16px 0 0' }}>
              {l.bought ? 'Bought on the Tokens page. Each wallet above holds its own tokens.' : l.buyMode === 'separate' ? 'Each wallet attempts its own buy after the dev launch. The balances above show what each wallet actually holds.' : 'The dev wallet sends the bundled buys. Each wallet above holds its own tokens; trade charts may show dev as the buyer.'}
            </p>
            {!!l.separateBuyFailed?.length && <div className="error">Separate buys failed for wallet{l.separateBuyFailed.length > 1 ? 's' : ''} {l.separateBuyFailed.join(', ')}. Their HYPE remains in those wallets. Use “Collect tokens & HYPE” to return it to dev.</div>}
            {l.separateBuyErrors?.map((error, i) => error && <p className="note" key={i}>Wallet {i + 1}: {error}</p>)}
            {bundleHype.some(b => b > 0n) && <div className="bundle-hype-list"><strong>HYPE in bundle wallets</strong>{bundleHype.map((b, i) => b > 0n && <span key={i}>{pickerWallets[i + 1]?.label ?? `Wallet ${i + 1}`}: <span className="mono">{hype(b)} HYPE</span></span>)}<span>Total: <span className="mono">{hype(bundleHype.reduce((a, b) => a + b, 0n))} HYPE</span></span></div>}
          </section>

          <section className="card actions">
            {l.ownWallet && <OwnSell engine={engine} l={l} onDone={() => { onChange(); }} />}
            <h2>Sell tokens</h2>
            <p className="note">Pick the wallets to sell from. The dev wallet is off unless you tick it. Every sale pays your connected wallet.</p>
            <div className="sell-wallet-list">
              {pickerWallets.map((w, i) => (
                <div className="sell-wallet-row" key={w.address}>
                  <label className="sell-wallet-check">
                    <input type="checkbox" disabled={!!busy || monitoring} checked={sellSelected[i] ?? false} onChange={() => { setSellSelected(s => s.map((v, j) => j === i ? !v : v)); setSellPct(null); }} />
                    <span>{w.label}</span>
                  </label>
                  <button type="button" className="btn btn-ghost" disabled={!!busy || monitoring} onClick={() => { setSellSelected(pickerWallets.map((_, j) => j === i)); setSellPct(null); }}>Only this</button>
                </div>
              ))}
            </div>
            <p className="note">Sell from {sellSelected.filter(Boolean).length} wallet{sellSelected.filter(Boolean).length === 1 ? '' : 's'}</p>
            <div className="sell-row">
              {[25, 50, 100].map((p) => <button key={p} className={`btn ${sellPct === p ? 'btn-clay' : 'btn-secondary'}`} disabled={!!busy || monitoring || !sellSelected.some(Boolean)} onClick={() => { setSellPct(p); setMsg(null); }}>{p}%</button>)}
            </div>
            {sellPct !== null && <button className="btn btn-danger" disabled={!!busy || monitoring || !sellSelected.some(Boolean)} onClick={() => void confirmSell()}>{busy?.startsWith('sell') ? 'Selling…' : `Sell ${sellPct}% from ${sellSelected.filter(Boolean).length} wallet${sellSelected.filter(Boolean).length === 1 ? '' : 's'}`}</button>}
            <hr className="hairline" />
            <button className="btn btn-secondary" disabled={!!busy || monitoring} onClick={() => void act('collect', async () => ({ text: "Moved bundle wallets' tokens and HYPE to your dev wallet", hash: await engine.collect(l) }))}>
              <ArrowDownToLine size={16} strokeWidth={1.5} /> {busy === 'collect' ? 'Collecting…' : 'Collect tokens & HYPE'}
            </button>
            <button className="btn btn-ghost" style={{ justifyContent: 'flex-start' }} onClick={() => setShowKeys((v) => !v)}>
              <KeyRound size={16} strokeWidth={1.5} /> {showKeys ? 'Hide wallet keys' : 'Show wallet keys'}
            </button>
            {msg && (
              <div className={msg.ok ? 'ok' : 'error'}>
                {msg.text}
                {msg.hash && (
                  <> {' '}<a href={txUrl(msg.hash)} target="_blank" rel="noreferrer" style={{ textDecoration: 'underline' }}>View</a></>
                )}
              </div>
            )}
          </section>
        </div>
        {l.wallets.length > 0 && (
          <BundleDashboard
            engine={engine}
            l={l}
            st={st}
            busy={!!busy || monitoring}
            onSell={(pct, indices) => act(`sell${pct}`, async () => {
              const r = await engine.sell(l, pct, indices);
              return { text: `Sold ${pct}% from ${indices.length} bundle wallet${indices.length === 1 ? '' : 's'}. ${hype(r.received)} HYPE went to your wallet ${short(engine.payout)}`, hash: r.hash };
            })}
          />
        )}
        <section className="card take-profit">
          <div className="take-profit-head">
            <div>
              <h2>Auto-sell</h2>
              <p className="note">Sell part of one wallet when the market cap climbs to a target, or falls to a stop</p>
            </div>
            <div className="take-profit-status">
              <span className={monitoring ? 'status status-live' : 'status status-pending'}>{monitoring ? 'Watching' : 'Paused'}</span>
              {marketCap === null && <span className="mono muted">Market cap unavailable</span>}
            </div>
          </div>

          <Ladder now={marketCap} steps={orders.map(o => ({ id: o.id, target: o.targetMarketCapUsd, label: `${o.direction === 'down' ? 'Stop · ' : ''}${o.percent}% · ${(pickerWallets.find(w => w.idx === o.walletIndex)?.label ?? 'Wallet').replace('Dev wallet', 'Dev')}`, status: o.status }))} />

          <div className="take-profit-form">
            <div className="field"><span>Wallet to sell from</span>
              <div className="wallet-chips" role="radiogroup" aria-label="Wallet to sell from">
                {pickerWallets.map(w => (
                  <button key={w.idx} type="button" role="radio" aria-checked={stepWallet === String(w.idx)} className={`wallet-chip${stepWallet === String(w.idx) ? ' on' : ''}`} disabled={monitoring} onClick={() => setStepWallet(String(w.idx))}>
                    <span>{w.label}</span>
                    <span className="mono">{short(w.address)}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="field"><span>When the market cap</span>
              <div className="fee-presets dir-presets" role="group" aria-label="Direction">
                <button type="button" className="fee-preset" aria-pressed={stepDir === 'up'} disabled={monitoring} onClick={() => { setStepDir('up'); setLadderError(''); }}>Climbs to · take profit</button>
                <button type="button" className="fee-preset" aria-pressed={stepDir === 'down'} disabled={monitoring} onClick={() => { setStepDir('down'); setLadderError(''); }}>Falls to · stop-loss</button>
              </div>
            </div>
            <label className="field"><span>{stepDir === 'up' ? 'Target market cap' : 'Stop market cap'}</span>
              <span className="input-prefix">
                <em>$</em>
                <input className="input mono" inputMode="decimal" placeholder={marketCap !== null ? String(stepDir === 'up' ? Math.ceil(marketCap * 3 / 1000) * 1000 : Math.max(100, Math.floor(marketCap / 2 / 100) * 100)) : '10000'} value={targetCap} disabled={monitoring} onChange={e => { setTargetCap(e.target.value.replace(/[^\d.]/g, '')); setLadderError(''); }} />
              </span>
            </label>
            <div className="field"><span>Share of that wallet</span>
              <div className="fee-presets" role="group" aria-label="Share of that wallet">
                {[10, 25, 50, 75, 100].map(p => <button key={p} type="button" className="fee-preset" aria-pressed={stepPct === String(p)} disabled={monitoring} onClick={() => setStepPct(String(p))}>{p}%</button>)}
              </div>
            </div>
            <button className="btn btn-secondary" disabled={!st || monitoring || !targetOk} onClick={() => void addStep()}>Add step</button>
          </div>
          {(targetHint || ladderError) && <div className={ladderError ? 'error' : 'note'} style={{ marginTop: -8 }}>{ladderError || targetHint}</div>}

          {orders.length > 0 && <div className="take-profit-list">
            {orders.slice().sort((a, b) => a.targetMarketCapUsd - b.targetMarketCapUsd).map(o => (
              <div className="take-profit-row" key={o.id}>
                <span className="mono num">{o.direction === 'down' ? '↓' : '↑'} {usdFull(o.targetMarketCapUsd)}</span>
                <span>{o.percent}% of {pickerWallets.find(w => w.idx === o.walletIndex)?.label ?? 'wallet'}{o.direction === 'down' ? ' · stop-loss' : ''}</span>
                <span className={`status status-${o.status === 'filled' ? 'live' : o.status === 'armed' || o.status === 'sending' ? 'pending' : 'failed'}`}>{stepStatus(o.status)}</span>
                <span className="take-profit-row-actions">
                  {o.error && <span className="secondary" title={o.error}>Sale failed</span>}
                  {o.txHash && <a href={txUrl(o.txHash)} target="_blank" rel="noreferrer">Transaction</a>}
                  {o.status !== 'sending' && <button className="btn btn-ghost" disabled={monitoring} onClick={() => void removeStep(o.id)}>{o.status === 'armed' ? 'Remove' : 'Clear'}</button>}
                </span>
              </div>
            ))}
          </div>}
          {orders.some(o => o.status === 'review') && <p className="note">A sale may have gone out before this page closed. Check its transaction and the wallet balance before clearing that step.</p>}

          <div className="take-profit-footer">
            {monitoring
              ? <button className="btn btn-secondary" onClick={() => { stopMonitor.current?.(); setMonitoring(false); }}>Pause</button>
              : <button className={`btn ${orders.some(o => o.status === 'armed') ? 'btn-clay' : 'btn-secondary'}`} disabled={!orders.some(o => o.status === 'armed')} onClick={startMonitoring}>Start watching</button>}
            <p className="note">Steps run only while this tab stays open and unlocked, with a 5% price floor. For orders that run while you're away, use <a href={`https://www.agoradex.app/token/${l.token}`} target="_blank" rel="noreferrer">limit orders on Agora</a>.</p>
          </div>
        </section></>
      )}

      {showKeys && (
        <section className="card keys">
          <p className="note">Anyone with a key controls that wallet. Don't share your screen while this is open.</p>
          {l.wallets.map((w, i) => (
            <div key={w.address} className="key-row">
              <span>Wallet {i + 1}</span>
              <a className="mono secondary" href={addressUrl(w.address)} target="_blank" rel="noreferrer">
                {short(w.address)}
              </a>
              <CopyText text={w.key} label="Copy key" />
            </div>
          ))}
        </section>
      )}
      <div className="remove-launch"><span className="note">{l.archived ? 'Hidden from your launches list. Its wallets and keys are still saved here.' : 'Hide this launch from your list. Its wallets and keys stay saved, and nothing onchain changes.'}</span><button className="btn btn-secondary" disabled={!!busy || monitoring || orders.some(o => o.status === 'armed' || o.status === 'sending')} onClick={() => void toggleRemoved()}>{l.archived ? 'Show in list again' : 'Remove from list'}</button></div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Take-profit ladder: where the market cap is now, and where each step sells
// ---------------------------------------------------------------------------

const usdCompact = (n: number) => '$' + new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: n < 1000 ? 0 : 1 }).format(n);
const usdFull = (n: number) => '$' + Math.round(n).toLocaleString('en-US');
const stepStatus = (s: string) => (s === 'armed' ? 'Waiting' : s === 'sending' ? 'Selling…' : s === 'filled' ? 'Sold' : s === 'review' ? 'Check transaction' : 'Failed');

function Ladder({ now, steps }: { now: number | null; steps: { id: string; target: number; label: string; status: string }[] }) {
  const values = [...steps.map((s) => s.target), ...(now ? [now] : [])];
  if (!values.length) return null;
  const lo = Math.min(...values) / 1.6;
  const hi = Math.max(...values) * 1.6;
  const at = (v: number) => ((Math.log(v) - Math.log(lo)) / (Math.log(hi) - Math.log(lo))) * 100;
  return (
    <div className="ladder" aria-label="Market cap now and take-profit targets">
      <div className="ladder-track">
        {now !== null && <i className="ladder-reached" style={{ width: `${at(now)}%` }} />}
      </div>
      {now !== null && (
        <div className="ladder-now" style={{ left: `${at(now)}%` }}>
          <span className="mono">Now {usdCompact(now)}</span>
          <i />
        </div>
      )}
      {steps.map((s) => (
        <div key={s.id} className={`ladder-step ladder-${s.status}`} style={{ left: `${at(s.target)}%` }}>
          <i />
          <span className="mono">{usdCompact(s.target)}</span>
          <span>{s.label}</span>
        </div>
      ))}
      {!steps.length && <p className="ladder-empty note">Add a step to place it on the ladder</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Start over: delete old password wallets, or clear this account and begin again
// ---------------------------------------------------------------------------

function StartOver({ engine, onChange }: { engine: Engine; onChange: () => void }) {
  const others = () => Vault.othersThan(engine.vault.account);
  const [old, setOld] = useState(others);
  const oldCount = (old.legacy ? 1 : 0) + old.accounts.length;
  const [confirm, setConfirm] = useState<null | 'legacy' | 'account'>(null);
  const [checking, setChecking] = useState(false);
  const [funded, setFunded] = useState<{ label: string; address: string; balance: bigint }[] | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const extra = engine.allWallets().length - 1 + engine.launches().length;

  const askAccount = async () => {
    setMsg(null);
    setChecking(true);
    try {
      setFunded(await engine.walletsWithHype());
      setConfirm('account');
    } catch (e) {
      setMsg({ ok: false, text: `Couldn't check balances: ${errText(e)}` });
    } finally {
      setChecking(false);
    }
  };

  return (
    <section className="start-over">

      {oldCount > 0 && (
        <div className="start-over-row">
          <div>
            <div>Old wallets in this browser</div>
            <p className="note">{[old.legacy && 'the wallets from before Connect, locked with your old password', old.accounts.length > 0 && `wallets saved for ${old.accounts.length} other connected account${old.accounts.length === 1 ? '' : 's'}`].filter(Boolean).join(', and ').replace(/^./, (c) => c.toUpperCase())}. Delete them if you won't use them again.</p>
          </div>
          {confirm === 'legacy' ? (
            <div className="start-over-confirm">
              <p className="note">This permanently deletes those keys from this browser. Anything they still hold is lost unless you have their keys somewhere else.</p>
              <div className="start-over-actions">
                <button className="btn btn-danger" onClick={() => { Vault.deleteOthers(engine.vault.account); setOld(others()); setConfirm(null); setMsg({ ok: true, text: 'Old wallets deleted from this browser' }); }}>Delete them</button>
                <button className="btn btn-ghost" onClick={() => setConfirm(null)}>Cancel</button>
              </div>
            </div>
          ) : (
            <button className="btn btn-secondary" onClick={() => { setMsg(null); setConfirm('legacy'); }}>Delete old wallets</button>
          )}
        </div>
      )}

      <div className="start-over-row">
        <div>
          <div>Clear this account</div>
          <p className="note">Deletes every wallet, launch and take-profit step saved for {short(engine.vault.account)}, then makes one new empty dev wallet.</p>
        </div>
        {confirm === 'account' ? (
          <div className="start-over-confirm">
            {funded && funded.length > 0 ? (
              <div className="error">
                These wallets still hold HYPE. Withdraw or export their keys first, or it is lost:
                {funded.map((w) => <div key={w.address} className="mono">{w.label} · {short(w.address)} · {hype(w.balance)} HYPE</div>)}
              </div>
            ) : (
              <p className="note">None of the {engine.allWallets().length} wallets hold HYPE. Tokens are not checked, so export the keys first if any wallet may still hold tokens. This can't be undone.</p>
            )}
            <div className="start-over-actions">
              <button className="btn btn-danger" disabled={!!funded?.length} onClick={() => void engine.startOver().then(() => { setConfirm(null); setMsg({ ok: true, text: 'Cleared. You have a new empty dev wallet' }); onChange(); }, (e) => setMsg({ ok: false, text: errText(e) }))}>Clear and start over</button>
              <button className="btn btn-ghost" onClick={() => setConfirm(null)}>Cancel</button>
            </div>
          </div>
        ) : (
          <button className="btn btn-secondary" disabled={checking || extra === 0} onClick={() => void askAccount()}>{checking ? 'Checking balances…' : 'Clear this account'}</button>
        )}
      </div>

      {msg && <div className={msg.ok ? 'ok' : 'error'}>{msg.text}</div>}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Wallet
// ---------------------------------------------------------------------------

function WalletPage({ engine, balance, onChange }: { engine: Engine; balance: bigint | null; onChange: () => void }) {
  const [fund, setFund] = useState('5');
  const [to, setTo] = useState<string>(engine.payout);
  const [amt, setAmt] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; hash?: Hex } | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [importText, setImportText] = useState('');
  const [importing, setImporting] = useState(false);
  const [confirmExport, setConfirmExport] = useState(false);
  const [balances, setBalances] = useState<Record<string, bigint>>({});
  const dev = engine.dev.address;
  const wallets = engine.wallets();

  useEffect(() => {
    let alive = true;
    Promise.all(wallets.map((w) => engine.balance(w.address).then((b) => [w.address, b] as const, () => [w.address, -1n] as const))).then((rows) => alive && setBalances(Object.fromEntries(rows)));
    return () => {
      alive = false;
    };
  }, [engine, wallets.length, balance]);

  const run = async (name: string, fn: () => Promise<{ text: string; hash?: Hex }>) => {
    setBusy(name);
    setMsg(null);
    try {
      setMsg({ ok: true, ...(await fn()) });
      onChange();
    } catch (e) {
      setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(null);
    }
  };

  const keysIn = (text: string) => [...new Set((text.match(/\b(0x)?[0-9a-fA-F]{64}\b/g) ?? []).map((k) => k.replace(/^0x/, '').toLowerCase()))];
  const doImport = (text: string) =>
    run('import', async () => {
      const keys = keysIn(text);
      if (!keys.length) throw new Error('No private keys found. Paste 64-character hex keys, one per line');
      const added = await engine.importKeys(keys);
      setImportText('');
      setImporting(false);
      return { text: added ? `Imported ${added} wallet${added === 1 ? '' : 's'}` : 'Those wallets are already here' };
    });

  const [mode, setMode] = useState<'fund' | 'withdraw'>('fund');
  const [editTo, setEditTo] = useState(false);
  const canSend = mode === 'fund' ? hasInjectedWallet() && amountOk(fund) : isAddress(to) && (amt === '' || amountOk(amt));
  const send = () =>
    mode === 'fund'
      ? run('fund', async () => ({ text: `Sent ${fund} HYPE to the launch wallet`, hash: await fundFromInjected(dev, parseEther(fund)) }))
      : run('withdraw', async () => ({ text: 'Sent', hash: await engine.withdraw(to as Address, amt === '' ? 'max' : parseEther(amt)) }));
  const toYou = to.toLowerCase() === engine.payout.toLowerCase();

  return (
    <div className="page page-narrow">
      <PageHead title="Wallet" sub="Your launch wallet and every wallet saved here" />
      <section className="card wallet-one">
        <div className="w-hero">
          <div>
            <div className="w-label secondary">Launch wallet <CopyText text={dev} /></div>
            <div className="w-balance mono">{balance === null ? '…' : hype(balance)} <span className="muted">HYPE</span></div>
          </div>
          <div className="w-tabs" role="tablist" aria-label="Move HYPE">
            <button role="tab" aria-selected={mode === 'fund'} className={mode === 'fund' ? 'on' : ''} onClick={() => setMode('fund')}><ArrowDownToLine size={16} strokeWidth={1.5} /> Top up</button>
            <button role="tab" aria-selected={mode === 'withdraw'} className={mode === 'withdraw' ? 'on' : ''} onClick={() => setMode('withdraw')}><ArrowUpRight size={16} strokeWidth={1.5} /> Withdraw</button>
          </div>
        </div>

        <div className="w-move">
          <span className="input-suffix" style={{ flex: 1 }}>
            {mode === 'fund' ? (
              <input className="input mono" inputMode="decimal" value={fund} onChange={(e) => setFund(e.target.value)} aria-label="Amount to top up" />
            ) : (
              <input className="input mono" inputMode="decimal" value={amt} placeholder="All" onChange={(e) => setAmt(e.target.value)} aria-label="Amount to withdraw" />
            )}
            <em>HYPE</em>
          </span>
          <button className="btn btn-primary" style={{ height: 40 }} disabled={!canSend || !!busy} onClick={() => void send()}>
            {busy === 'fund' || busy === 'withdraw' ? 'Confirm…' : mode === 'fund' ? 'Top up' : amt === '' ? 'Withdraw all' : 'Withdraw'}
          </button>
        </div>
        <div className="w-move-note note">
          {mode === 'fund' ? (
            hasInjectedWallet() ? 'From your connected wallet. Optional: each launch takes what it needs from it anyway' : `No browser wallet found. Send HYPE to ${short(dev)} instead`
          ) : editTo ? (
            <input className="input mono" value={to} placeholder="0x…" autoFocus onChange={(e) => setTo(e.target.value.trim())} aria-label="Send to address" />
          ) : (
            <>
              To {toYou ? 'your wallet' : 'another wallet'} <span className="mono muted">{short(to)}</span> · <button type="button" className="link-btn" onClick={() => setEditTo(true)}>Change</button>
            </>
          )}
        </div>
        {msg && (
          <div className={msg.ok ? 'ok' : 'error'}>
            {msg.text}
            {msg.hash && <> <a href={txUrl(msg.hash)} target="_blank" rel="noreferrer" style={{ textDecoration: 'underline' }}>View</a></>}
          </div>
        )}

        <hr className="hairline" />
        <div className="wallets-head">
          <h2>Wallets <span className="mono muted w-count">{wallets.length}</span></h2>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn btn-secondary" disabled={!!busy} onClick={() => setImporting((v) => !v)}>
              <Upload size={16} strokeWidth={1.5} /> Import
            </button>
            <button className="btn btn-secondary" disabled={!!busy} onClick={() => void run('new', async () => ({ text: `Made ${(await engine.newWallet()).label}` }))}>
              <Plus size={16} strokeWidth={1.5} /> New
            </button>
          </div>
        </div>
        {importing && (
          <div className="import-box">
            <label className="field">
              <span>Private keys, one per line</span>
              <textarea className="input mono" style={{ height: 96 }} value={importText} spellCheck={false} autoComplete="off" onChange={(e) => setImportText(e.target.value)} placeholder="0x…" />
              <small>Or pick a keys file. Keys stay in this browser, locked to your connected wallet</small>
            </label>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button className="btn btn-primary" disabled={!importText.trim() || !!busy} onClick={() => void doImport(importText)}>
                Import {keysIn(importText).length || ''} {keysIn(importText).length === 1 ? 'wallet' : 'wallets'}
              </button>
              <label className="btn btn-secondary" style={{ cursor: 'pointer' }}>
                Choose file
                <input type="file" accept=".txt,.csv,.json,text/plain" style={{ display: 'none' }} onChange={async (e) => { const t = await e.target.files?.[0]?.text(); if (t) void doImport(t); e.target.value = ''; }} />
              </label>
            </div>
          </div>
        )}
        <div className="wallet-list">
          {wallets.map((w) => (
            <div key={w.address} className={`wallet-row${w.address === dev ? ' is-dev' : ''}`}>
              <span className="wallet-label">{w.label}</span>
              <a className="mono secondary" href={addressUrl(w.address)} target="_blank" rel="noreferrer">{short(w.address)}</a>
              <span className="mono num" style={{ textAlign: 'right' }}>{balances[w.address] === undefined ? '…' : balances[w.address]! < 0n ? '–' : hype(balances[w.address]!)}</span>
              {w.address === dev ? (
                <span className="dev-tag">Launches</span>
              ) : (
                <button className="btn btn-ghost" style={{ height: 28 }} disabled={!!busy} onClick={() => void run('setdev', async () => { await engine.setDev(w.address); return { text: `${w.label} now launches` }; })}>
                  Launch with this
                </button>
              )}
            </div>
          ))}
        </div>

        <hr className="hairline" />
        <div className="w-backup">
          <div>
            <h2>Backup</h2>
            <p className="note">Download it again after each launch</p>
          </div>
          <div className="w-backup-actions">
            <button className="btn btn-secondary" onClick={() => download(engine.vault.backupBlob(), `myrimdon-backup-${new Date().toISOString().slice(0, 10)}.json`)}>
              <Download size={16} strokeWidth={1.5} /> Download backup
            </button>
            <button className="btn btn-ghost" onClick={() => setConfirmExport((v) => !v)}>
              <KeyRound size={16} strokeWidth={1.5} /> Export keys
            </button>
            <button className="btn btn-ghost" onClick={() => setShowKey((v) => !v)}>
              {showKey ? 'Hide launch key' : 'Show launch key'}
            </button>
          </div>
        </div>
        {confirmExport && (
          <div className="import-box">
            <p className="note" style={{ margin: 0 }}>This saves every private key unencrypted. Anyone who gets the file controls the wallets.</p>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-danger" onClick={() => { download(new Blob([engine.exportKeysText()], { type: 'text/plain' }), `myrimdon-keys-${new Date().toISOString().slice(0, 10)}.txt`); setConfirmExport(false); }}>
                Download keys file
              </button>
              <button className="btn btn-ghost" onClick={() => setConfirmExport(false)}>Cancel</button>
            </div>
          </div>
        )}
        {showKey && <div><CopyText text={engine.vault.data.dev} label="Copy launch key" /></div>}

        <details className="w-danger">
          <summary>Start over</summary>
          <StartOver engine={engine} onChange={onChange} />
        </details>
      </section>
    </div>
  );
}
