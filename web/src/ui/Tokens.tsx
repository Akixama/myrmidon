// Tokens: every coin on Elysium's launchpads (Agora's public feed), its chart, trades and
// holders, and a buy from up to 10 of your wallets in one transaction.
import { ArrowLeft, ArrowUpRight, AtSign, Globe, Search, Send, SlidersHorizontal, Users, Zap } from 'lucide-react';
import { createChart, ColorType, CrosshairMode, type IChartApi, type ISeriesApi, type UTCTimestamp } from 'lightweight-charts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatEther, parseEther, type Address, type Hex } from 'viem';
import { addressUrl, client, fundFromInjected, txUrl } from '../engine/chain';
import { Engine, MAX_BUY_WALLETS, warmPools, type BuyMode, type BuyPreview } from '../engine/engine';
import {
  age,
  launchpadLabel,
  LAUNCHPAD_LABELS,
  listTokens,
  pct,
  priceFmt,
  tokenCandles,
  tokenHolders,
  tokenInfo,
  tokenTrades,
  usd,
  type Holder,
  type MarketToken,
  type Range,
  type Sort,
  type Trade,
  type WalletTrade,
  paced,
  walletTrades,
} from '../engine/agora';
import { CopyText, hype, short } from './parts';

const errText = (e: unknown) => {
  const x = e as { shortMessage?: string; message?: string };
  const m = x?.shortMessage ?? x?.message ?? String(e);
  if (/User rejected|denied/i.test(m)) return 'Cancelled in your wallet';
  return m.split('\n')[0]!.replace(/\.$/, '');
};

const PADS = ['montra', 'elyspump', 'kleos', 'perpme', 'pangea', 'zyora', 'boxa', 'ascend', 'volta', 'obol', 'eleos', 'evermor', 'stockium'] as const;
/** Launchpads with a logo in /launchpads (the ones Myrimdon launches on). */
const PAD_LOGOS: Record<string, string> = { montra: 'montra.svg', elyspump: 'elyspump.png', kleos: 'kleos.png', perpme: 'perpme.png', pangea: 'pangea.png', zyora: 'zyora.png', boxa: 'boxa.png' };

// ---- filters: they run on the coins each column already has, so changing one costs no requests ----

type Filters = { minMcap: string; maxMcap: string; minVol: string; maxAge: '' | '5m' | '1h' | '24h' | '7d'; minTrades: string; hideCopies: boolean };
const NO_FILTERS: Filters = { minMcap: '', maxMcap: '', minVol: '', maxAge: '', minTrades: '', hideCopies: true };
const AGES = { '5m': 300, '1h': 3600, '24h': 86400, '7d': 604800 } as const;
const FILTER_KEY = 'myrimdon.tokenFilters.v2';
/** "50k", "1.2m" or "2500" as a number; empty or unreadable is no limit. */
const amountOf = (s: string): number | null => {
  const m = s.trim().toLowerCase().replace(/[$,\s]/g, '').match(/^(\d*\.?\d+)([kmb]?)$/);
  if (!m) return null;
  return Number(m[1]) * (m[2] === 'k' ? 1e3 : m[2] === 'm' ? 1e6 : m[2] === 'b' ? 1e9 : 1);
};
const filterCount = (f: Filters) => [f.minMcap, f.maxMcap, f.minVol, f.minTrades].filter((x) => amountOf(x) !== null).length + (f.maxAge ? 1 : 0);
function passes(t: MarketToken, f: Filters, hypeUsd: number): boolean {
  const lo = amountOf(f.minMcap), hi = amountOf(f.maxMcap), vol = amountOf(f.minVol), trades = amountOf(f.minTrades);
  if (lo !== null && t.marketCapUsd < lo) return false;
  if (hi !== null && t.marketCapUsd > hi) return false;
  if (vol !== null && (t.volumeHype?.['24h'] ?? 0) * hypeUsd < vol) return false;
  if (trades !== null && (t.trades24h ?? 0) < trades) return false;
  if (f.maxAge && (Date.now() - Date.parse(t.createdAt)) / 1000 > AGES[f.maxAge]) return false;
  return true;
}
/** The same name and ticker launched again and again: keep the first (the newest, or the biggest). */
const withoutCopies = (rows: MarketToken[]) => {
  const seen = new Set<string>();
  return rows.filter((t) => {
    const k = `${t.symbol.toLowerCase()}|${t.name.toLowerCase()}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};
const loadFilters = (): Filters => {
  try {
    return { ...NO_FILTERS, ...(JSON.parse(localStorage.getItem(FILTER_KEY) ?? '{}') as Partial<Filters>) };
  } catch {
    return NO_FILTERS;
  }
};
const QUICK_KEY = 'myrimdon.quickBuy';

function TokenIcon({ t, size = 32 }: { t: { image: string | null; symbol: string }; size?: number }) {
  const [broken, setBroken] = useState(false);
  // The ticker's first letter sits underneath, so a missing or blank picture still reads.
  return (
    <span className="tk-icon tk-icon-empty" style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }}>
      {(t.symbol.replace(/[^\p{L}\p{N}]/gu, '').slice(0, 1) || '?').toUpperCase()}
      {t.image && !broken && <img src={t.image} alt="" width={size} height={size} loading="lazy" onError={() => setBroken(true)} />}
    </span>
  );
}

/** A figure that is zero reads quietly. */
const zeroClass = (n: number | undefined) => (!n ? 'muted' : '');
/** Agora caps its 24h trade count at 5000. */
const tradesText = (n: number | undefined) => (!n ? '0' : n >= 5000 ? '5,000+' : n.toLocaleString('en-US'));

const changeClass = (n: number | undefined) => (n === undefined || !Number.isFinite(n) || n === 0 ? 'muted' : n > 0 ? 'up' : 'down');

// ---------------------------------------------------------------------------
// The board: New, Heating up and Runners, side by side
// ---------------------------------------------------------------------------

type ColumnDef = { id: 'new' | 'heating' | 'runners'; title: string; sort: Sort; every: number };
// About 14 requests a minute in all, under Agora's 30 a minute for each visitor.
const COLUMNS: ColumnDef[] = [
  { id: 'new', title: 'New', sort: 'new', every: 8_000 },
  { id: 'heating', title: 'Heating up', sort: 'trending', every: 15_000 },
  { id: 'runners', title: 'Runners', sort: 'mcap', every: 30_000 },
];

export function TokenList({ open }: { open: (address: Address, quick?: string) => void }) {
  const [pad, setPad] = useState('');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<Filters>(loadFilters);
  const [showFilters, setShowFilters] = useState(false);
  const [tab, setTab] = useState<ColumnDef['id']>('new');
  const [quick, setQuick] = useState(() => {
    try { return localStorage.getItem(QUICK_KEY) || '0.1'; } catch { return '0.1'; }
  });
  const active = filterCount(filters);
  const setFilter = <K extends keyof Filters>(k: K, v: Filters[K]) =>
    setFilters((f) => {
      const next = { ...f, [k]: v };
      try { localStorage.setItem(FILTER_KEY, JSON.stringify(next)); } catch { /* not kept */ }
      return next;
    });
  const setQuickAmount = (v: string) => {
    setQuick(v);
    try { localStorage.setItem(QUICK_KEY, v); } catch { /* not kept */ }
  };

  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 400);
    return () => clearTimeout(t);
  }, [q]);

  return (
    <div className="page pulse-page">
      <div className="pulse-bar">
        <h1>Tokens</h1>
        <label className="tk-search">
          <Search size={16} strokeWidth={1.5} />
          <input className="input" placeholder="Search name, ticker or address" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <label className="pulse-quick" title="Quick buy: opens the coin with this amount priced for your dev wallet">
          <Zap size={14} strokeWidth={1.5} />
          <input className="mono" inputMode="decimal" value={quick} onChange={(e) => setQuickAmount(e.target.value)} aria-label="Quick buy amount" />
          <span className="muted">HYPE</span>
        </label>
        <button className={`btn btn-secondary tk-filter-btn${active || !filters.hideCopies ? ' on' : ''}`} aria-expanded={showFilters} onClick={() => setShowFilters((v) => !v)}>
          <SlidersHorizontal size={16} strokeWidth={1.5} /> Filters{active ? <span className="mono"> · {active}</span> : null}
        </button>
      </div>
      {showFilters && (
        <div className="card tk-filters">
          <label className="field"><span>Market cap from</span><input className="input mono" placeholder="$5k" value={filters.minMcap} onChange={(e) => setFilter('minMcap', e.target.value)} /></label>
          <label className="field"><span>Market cap up to</span><input className="input mono" placeholder="$1m" value={filters.maxMcap} onChange={(e) => setFilter('maxMcap', e.target.value)} /></label>
          <label className="field"><span>Volume 24h from</span><input className="input mono" placeholder="$1k" value={filters.minVol} onChange={(e) => setFilter('minVol', e.target.value)} /></label>
          <label className="field"><span>Trades 24h from</span><input className="input mono" placeholder="20" value={filters.minTrades} onChange={(e) => setFilter('minTrades', e.target.value)} /></label>
          <div className="field tk-age">
            <span>Launched within</span>
            <div className="segmented">
              {(['', '5m', '1h', '24h', '7d'] as const).map((a) => (
                <button key={a || 'any'} className={filters.maxAge === a ? 'on' : ''} onClick={() => setFilter('maxAge', a)}>{a || 'Any'}</button>
              ))}
            </div>
          </div>
          <div className="tk-filters-foot">
            <label className="tk-check"><input type="checkbox" checked={filters.hideCopies} onChange={(e) => setFilter('hideCopies', e.target.checked)} /> Hide copies of the same name</label>
            <span className="note">Filters apply to each column's latest coins. Amounts take k and m, like 50k or 1.2m</span>
            {(active > 0 || !filters.hideCopies) && <button type="button" className="link-btn" onClick={() => { setFilters(NO_FILTERS); try { localStorage.removeItem(FILTER_KEY); } catch { /* fine */ } }}>Clear filters</button>}
          </div>
        </div>
      )}
      <div className="tk-pads" role="group" aria-label="Launchpad">
        <button className="tk-pad" aria-pressed={pad === ''} onClick={() => setPad('')}>All</button>
        {PADS.map((p) => (
          <button key={p} className="tk-pad" aria-pressed={pad === p} onClick={() => setPad(p)}>{LAUNCHPAD_LABELS[p] ?? launchpadLabel(p)}</button>
        ))}
      </div>
      <div className="segmented pulse-tabs" role="tablist">
        {COLUMNS.map((c) => <button key={c.id} role="tab" aria-selected={tab === c.id} className={tab === c.id ? 'on' : ''} onClick={() => setTab(c.id)}>{c.title}</button>)}
      </div>
      <div className="pulse">
        {COLUMNS.map((c) => (
          <Column key={c.id} col={c} pad={pad} query={query} filters={filters} quick={quick} open={open} shown={tab === c.id} />
        ))}
      </div>
      <p className="note" style={{ marginTop: 12 }}>Prices, charts and holders from <a href="https://www.agoradex.app" target="_blank" rel="noreferrer">Agora</a>'s public feed. Charts by <a href="https://www.tradingview.com" target="_blank" rel="noreferrer">TradingView</a></p>
    </div>
  );
}

function Column({ col, pad, query, filters, quick, open, shown }: { col: ColumnDef; pad: string; query: string; filters: Filters; quick: string; open: (a: Address, quick?: string) => void; shown: boolean }) {
  const [rows, setRows] = useState<MarketToken[] | null>(null);
  const [hypeUsd, setHypeUsd] = useState(0);
  const [waiting, setWaiting] = useState(false);
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  const loadedRef = useRef(false);
  pausedRef.current = paused;

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    let wait = col.every;
    setRows(null);
    loadedRef.current = false;
    const load = async () => {
      // While the pointer rests on New, it holds still so a coin doesn't jump away from under it.
      if (!pausedRef.current || !loadedRef.current) {
        try {
          const r = await listTokens({ sort: col.sort, launchpad: pad || undefined, q: query || undefined, limit: 60 });
          if (!live) return;
          setRows(r.tokens);
          loadedRef.current = true;
          setHypeUsd(r.hypeUsd);
          setWaiting(false);
          wait = col.every;
        } catch {
          // Rate limited or offline: keep what's shown and try again a little later.
          if (!live) return;
          setWaiting(true);
          wait = Math.min(wait * 2, 60_000);
        }
      }
      if (live) timer = setTimeout(load, wait);
    };
    void load();
    return () => { live = false; clearTimeout(timer); };
  }, [col, pad, query]); // eslint-disable-line react-hooks/exhaustive-deps

  const list = useMemo(() => {
    if (!rows) return null;
    const kept = rows.filter((t) => passes(t, filters, hypeUsd));
    return filters.hideCopies ? withoutCopies(kept) : kept;
  }, [rows, filters, hypeUsd]);

  return (
    <section className={`pulse-col${shown ? ' shown' : ''}`} onMouseEnter={() => col.id === 'new' && setPaused(true)} onMouseLeave={() => setPaused(false)}>
      <div className="pulse-col-head">
        <h2>{col.title}</h2>
        <span className="mono muted">{list ? list.length : '…'}</span>
        {paused && <span className="pulse-paused">Paused</span>}
        {waiting && <span className="pulse-paused">Waiting on the feed</span>}
      </div>
      <div className="pulse-list">
        {list === null && <p className="note tk-list-note">Loading coins…</p>}
        {list?.length === 0 && <p className="note tk-list-note">No coins match{filterCount(filters) ? ' these filters' : ''}</p>}
        {list?.map((t) => <Card key={t.address} t={t} hypeUsd={hypeUsd} quick={quick} open={open} />)}
      </div>
    </section>
  );
}

function Card({ t, hypeUsd, quick, open }: { t: MarketToken; hypeUsd: number; quick: string; open: (a: Address, quick?: string) => void }) {
  const secs = (Date.now() - Date.parse(t.createdAt)) / 1000;
  const sells = Math.max(0, (t.trades24h ?? 0) - (t.buys24h ?? 0));
  const taxBps = Math.max(t.tax?.buy ?? 0, t.tax?.sell ?? 0);
  const logo = PAD_LOGOS[t.launchpad];
  return (
    <div className="pulse-card" role="button" tabIndex={0} onClick={() => open(t.address)} onKeyDown={(e) => e.key === 'Enter' && open(t.address)}>
      <span className="pulse-pic">
        <TokenIcon t={t} size={56} />
        <span className="pulse-pad" title={launchpadLabel(t.launchpad)}>{logo ? <img src={`/launchpads/${logo}`} alt="" /> : launchpadLabel(t.launchpad).slice(0, 1)}</span>
      </span>
      <div className="pulse-mid">
        <div className="pulse-name"><b>{t.symbol}</b><span className="secondary">{t.name}</span></div>
        <div className="pulse-meta">
          <span className={`mono ${secs < 300 ? 'up' : 'muted'}`}>{age(t.createdAt)}</span>
          {t.links?.x && <a href={t.links.x} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} title="X"><AtSign size={13} strokeWidth={1.5} /></a>}
          {t.links?.website && <a href={t.links.website} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} title="Website"><Globe size={13} strokeWidth={1.5} /></a>}
          {t.links?.telegram && <a href={t.links.telegram} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} title="Telegram"><Send size={13} strokeWidth={1.5} /></a>}
          {(t.holders ?? 0) > 0 && <span className="pulse-holders" title="Holders"><Users size={13} strokeWidth={1.5} /> <span className="mono">{t.holders!.toLocaleString('en-US')}</span></span>}
          {taxBps > 0 && <span className="mono muted" title="Tax">{taxBps / 100}%</span>}
        </div>
        <div className="pulse-meta">
          <span className="mono" title="Buys and sells, 24h"><span className="up">{t.buys24h ?? 0}</span><span className="muted">/</span><span className="down">{sells}</span></span>
          <span className={`mono ${changeClass(t.change?.['24h'])}`}>{pct(t.change?.['24h'])}</span>
        </div>
      </div>
      <div className="pulse-right">
        <span className="pulse-fig"><span className="muted">MC</span> <b className="mono">{usd(t.marketCapUsd)}</b></span>
        <span className="pulse-fig"><span className="muted">V</span> <span className={`mono ${zeroClass(t.volumeHype?.['24h'])}`}>{usd((t.volumeHype?.['24h'] ?? 0) * hypeUsd)}</span></span>
        <button type="button" className="pulse-buy" disabled={!t.tradable} onClick={(e) => { e.stopPropagation(); open(t.address, quick); }} title={`Price a ${quick} HYPE buy`}>
          <Zap size={13} strokeWidth={1.75} /> {quick}
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// One token
// ---------------------------------------------------------------------------

export function TokenPage({ engine, address, back, onBought, quick }: { engine: Engine; address: Address; back: () => void; onBought: (id: string) => void; quick?: string }) {
  const [t, setT] = useState<MarketToken | null>(null);
  const [err, setErr] = useState('');
  const [range, setRange] = useState<Range>('24h');
  const [tab, setTab] = useState<'trades' | 'holders'>('trades');
  const [trades, setTrades] = useState<Trade[] | null>(null);
  const [holders, setHolders] = useState<{ count: number; holders: Holder[] } | null>(null);
  const [marks, setMarks] = useState<Mark[]>([]);
  useEffect(() => {
    let live = true;
    const load = () => myTrades(engine, address).then((m) => live && setMarks(m), () => {});
    void load();
    const t = setInterval(load, 90_000);
    return () => { live = false; clearInterval(t); };
  }, [engine, address]);

  useEffect(() => {
    let live = true;
    const load = () => tokenInfo(address).then((x) => live && (setT(x), setErr('')), (e) => live && setErr(errText(e)));
    void load();
    const i = setInterval(load, 20_000);
    return () => { live = false; clearInterval(i); };
  }, [address]);

  useEffect(() => {
    let live = true;
    const load = () => (tab === 'trades' ? tokenTrades(address).then((x) => live && setTrades(x)) : tokenHolders(address).then((x) => live && setHolders(x))).catch(() => {});
    void load();
    const i = setInterval(load, tab === 'trades' ? 20_000 : 60_000);
    return () => { live = false; clearInterval(i); };
  }, [address, tab]);

  const hypeUsd = t && t.marketCapHype > 0 ? t.marketCapUsd / t.marketCapHype : 0;
  const supply = t && t.priceHype > 0 ? t.marketCapHype / t.priceHype : 0;

  return (
    <div className="page">
      <button className="btn btn-ghost" style={{ marginBottom: 8, marginLeft: -8 }} onClick={back}>
        <ArrowLeft size={16} strokeWidth={1.5} /> Tokens
      </button>
      {!t && !err && <p className="note">Loading…</p>}
      {err && !t && <div className="error">{err}</div>}
      {t && (
        <>
          <div className="tk-head">
            <TokenIcon t={t} size={56} />
            <div>
              <h1>${t.symbol}</h1>
              <div className="tk-head-sub secondary">
                <span>{t.name}</span>
                {launchpadLabel(t.launchpad).toLowerCase() !== t.name.toLowerCase() && <span>{launchpadLabel(t.launchpad)}</span>}
                <span className="mono">{age(t.createdAt)} old</span>
                <CopyText text={t.address} />
                {Object.entries(t.links ?? {}).filter(([, v]) => /^https:\/\//.test(v)).map(([k, v]) => (
                  <a key={k} href={v} target="_blank" rel="noreferrer">{k === 'x' ? 'X' : k.charAt(0).toUpperCase() + k.slice(1)}</a>
                ))}
                <a href={t.url ?? `https://www.agoradex.app/token/${t.address}`} target="_blank" rel="noreferrer">Agora <ArrowUpRight size={12} strokeWidth={1.5} /></a>
              </div>
            </div>
          </div>
          <div className="tk-stats">
            <Stat label="Market cap" value={usd(t.marketCapUsd)} />
            <Stat label="Price" value={priceFmt(t.priceUsd)} />
            <Stat label="24h" value={pct(t.change?.['24h'])} cls={changeClass(t.change?.['24h'])} />
            <Stat label="Volume 24h" value={usd((t.volumeHype?.['24h'] ?? 0) * hypeUsd)} cls={zeroClass(t.volumeHype?.['24h'])} />
            <Stat label="Holders" value={holders ? holders.count.toLocaleString('en-US') : t.holders ? t.holders.toLocaleString('en-US') : '—'} />
            <Stat label="Trades 24h" value={tradesText(t.trades24h)} />
          </div>
          <div className="detail-grid tk-grid">
            <div className="tk-main">
              <section className="card tk-chart-card">
                <div className="tk-chart-head">
                  <span className="secondary" style={{ fontSize: 13 }}>Market cap</span>
                  {marks.length > 0 && <span className="tk-chart-legend"><span className="up">B your buys</span><span className="down">S your sells</span><span>{marks.length} trade{marks.length === 1 ? '' : 's'}</span></span>}
                  <div className="segmented tk-range">
                    {(['1h', '24h', '7d', 'all'] as Range[]).map((r) => (
                      <button key={r} className={range === r ? 'on' : ''} onClick={() => setRange(r)}>{r === 'all' ? 'All' : r.toUpperCase()}</button>
                    ))}
                  </div>
                </div>
                <McapChart address={address} range={range} scale={supply * hypeUsd} marks={marks} />
              </section>
              <About t={t} hypeUsd={hypeUsd} supply={supply} />
              <section className="card tk-feed">
                <div className="segmented tk-tabs">
                  <button className={tab === 'trades' ? 'on' : ''} onClick={() => setTab('trades')}>Trades</button>
                  <button className={tab === 'holders' ? 'on' : ''} onClick={() => setTab('holders')}>Holders{holders ? ` · ${holders.count.toLocaleString('en-US')}` : ''}</button>
                </div>
                {tab === 'trades' ? <TradeList trades={trades} hypeUsd={hypeUsd} supply={supply} /> : <HolderList data={holders} />}
              </section>
            </div>
            <BuyPanel engine={engine} t={t} onBought={onBought} quick={quick} />
          </div>
        </>
      )}
    </div>
  );
}

/** What the launchpad says about the coin: its tax and where it goes, where it trades, its peak. */
function About({ t, hypeUsd, supply }: { t: MarketToken; hypeUsd: number; supply: number }) {
  const tax = t.tax;
  const bp = (n?: number) => `${((n ?? 0) / 100).toFixed((n ?? 0) % 100 ? 1 : 0)}%`;
  const split = tax
    ? ([['creator', tax.creator], ['holders', tax.holders], ['burn', tax.burn], ['platform', tax.platform]] as const).filter(([, v]) => (v ?? 0) > 0).map(([k, v]) => `${bp(v)} to ${k === 'burn' ? 'burn' : k}`)
    : [];
  const venues = [...new Map((t.pools ?? []).map((p) => [p.venue.replace(/ · .*$/, ''), true])).keys()];
  const sells = (t.trades24h ?? 0) - (t.buys24h ?? 0);
  const ath = t.allTimeHighHype && supply ? t.allTimeHighHype * supply * hypeUsd : 0;
  const rows: [string, React.ReactNode][] = [
    ['Launchpad', `${launchpadLabel(t.launchpad)}${t.verified ? ' · verified' : ''}`],
    ['Tax', tax && ((tax.buy ?? 0) > 0 || (tax.sell ?? 0) > 0) ? `${bp(tax.buy)} buy, ${bp(tax.sell)} sell${split.length ? ` · ${split.join(', ')}` : ''}` : 'None'],
    ['All-time high', ath ? `${usd(ath)} market cap` : '—'],
    ['Buys and sells, 24h', t.trades24h ? `${(t.buys24h ?? 0).toLocaleString('en-US')} buys, ${Math.max(0, sells).toLocaleString('en-US')} sells` : 'No trades'],
    ['Trades on', venues.length ? venues.join(', ') : '—'],
    ['Creator', t.creator ? <a className="mono" href={addressUrl(t.creator as Address)} target="_blank" rel="noreferrer">{short(t.creator)}</a> : '—'],
    ['Launched', new Date(t.createdAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })],
  ];
  return (
    <section className="card tk-about">
      <h2>About ${t.symbol}</h2>
      {t.description && <p className="tk-desc">{t.description}</p>}
      <dl className="tk-facts">
        {rows.map(([k, v]) => (
          <div key={k}><dt>{k}</dt><dd>{v}</dd></div>
        ))}
      </dl>
    </section>
  );
}

function Stat({ label, value, cls }: { label: string; value: string; cls?: string }) {
  return (
    <div className="tk-stat">
      <span className="secondary">{label}</span>
      <span className={`mono ${cls ?? ''}`}>{value}</span>
    </div>
  );
}

// Candles in the site's green and red, a step quieter so the chart sits in the black glaze.
const CANDLE_UP = '#4a9e76';
const CANDLE_DOWN = '#bd5450';

type Mark = { time: number; side: 'buy' | 'sell'; hype: number; label: string };

const myTradesCache = new Map<string, { at: number; trades: WalletTrade[] }>();
/** Your own trades of `token`, across every wallet of yours (cached a minute, one paced request per wallet). */
async function myTrades(engine: Engine, token: Address): Promise<Mark[]> {
  const dev = engine.dev.address;
  const wallets = [
    { address: (import.meta.env.DEV && (() => { try { return localStorage.getItem('myrimdon.devDemoWallet'); } catch { return null; } })()) || (engine.payout as string), label: 'Your wallet' },
    { address: dev as string, label: 'Launch wallet' },
    ...engine.wallets().filter((w) => w.address !== dev).map((w) => ({ address: w.address as string, label: w.label })),
  ].slice(0, 11);
  const lists = await paced(wallets.map((w) => async () => {
    const hit = myTradesCache.get(w.address.toLowerCase());
    if (hit && Date.now() - hit.at < 60_000) return hit.trades;
    const trades = await walletTrades(w.address);
    myTradesCache.set(w.address.toLowerCase(), { at: Date.now(), trades });
    return trades;
  }), 300);
  return lists.flatMap((list, i) => (list ?? [])
    .filter((t) => t.token.toLowerCase() === token.toLowerCase())
    .map((t) => ({ time: Math.floor(Date.parse(t.time) / 1000), side: t.side, hype: t.amountBase, label: wallets[i]!.label })));
}

function McapChart({ address, range, scale, marks }: { address: Address; range: Range; scale: number; marks: Mark[] }) {
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const [empty, setEmpty] = useState(false);

  useEffect(() => {
    if (!box.current) return;
    const c = createChart(box.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: '#8a847a', fontFamily: 'Geist Mono, ui-monospace, monospace', fontSize: 11, attributionLogo: false },
      grid: { vertLines: { color: 'rgba(239,233,222,0.04)' }, horzLines: { color: 'rgba(239,233,222,0.04)' } },
      rightPriceScale: { borderColor: 'rgba(239,233,222,0.08)' },
      timeScale: { borderColor: 'rgba(239,233,222,0.08)', timeVisible: true, secondsVisible: false },
      crosshair: { mode: CrosshairMode.Normal },
      localization: { priceFormatter: (v: number) => usd(v) },
    });
    series.current = c.addCandlestickSeries({ upColor: CANDLE_UP, downColor: CANDLE_DOWN, borderVisible: false, wickUpColor: CANDLE_UP, wickDownColor: CANDLE_DOWN, priceFormat: { type: 'custom', formatter: (v: number) => usd(v), minMove: 0.01 } });
    chart.current = c;
    return () => { c.remove(); chart.current = null; series.current = null; };
  }, []);

  useEffect(() => {
    let live = true;
    const load = () =>
      tokenCandles(address, range).then((cs) => {
        if (!live || !series.current) return;
        const k = scale > 0 ? scale : 1;
        const data = cs.map((x) => ({ time: Math.floor(Date.parse(x.time) / 1000) as UTCTimestamp, open: x.open * k, high: x.high * k, low: x.low * k, close: x.close * k }));
        setEmpty(!data.length);
        series.current.setData(data);
        // Your trades, each on the candle it happened in: buys under it, sells over it.
        const times = data.map((d) => d.time as number);
        const at = (t: number) => { let pick: number | null = null; for (const c of times) { if (c <= t) pick = c; else break; } return pick; };
        series.current.setMarkers(
          marks
            .map((m) => ({ m, time: at(m.time) }))
            .filter((x): x is { m: Mark; time: number } => x.time !== null)
            .sort((a, b) => a.time - b.time)
            .map(({ m, time }) => ({
              time: time as UTCTimestamp,
              position: m.side === 'buy' ? ('belowBar' as const) : ('aboveBar' as const),
              color: m.side === 'buy' ? '#4cc38a' : '#e5484d',
              shape: m.side === 'buy' ? ('arrowUp' as const) : ('arrowDown' as const),
              text: `${m.side === 'buy' ? 'B' : 'S'} ${m.hype < 1 ? m.hype.toFixed(2) : m.hype.toFixed(1)}`,
            })),
        );
        chart.current?.timeScale().fitContent();
      }, () => {});
    void load();
    const i = setInterval(load, 30_000);
    return () => { live = false; clearInterval(i); };
  }, [address, range, scale > 0, marks]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="tk-chart">
      <div ref={box} className="tk-chart-box" />
      {empty && <p className="note tk-chart-empty">No trades in this range</p>}
    </div>
  );
}

function TradeList({ trades, hypeUsd, supply }: { trades: Trade[] | null; hypeUsd: number; supply: number }) {
  if (!trades) return <p className="note tk-list-note">Loading trades…</p>;
  if (!trades.length) return <p className="note tk-list-note">No trades yet</p>;
  return (
    <div className="tk-rows">
      <div className="tk-row tk-row-head">
        <span>Age</span><span>Side</span><span className="num">Amount</span><span className="num">Market cap</span><span>Wallet</span>
      </div>
      {trades.slice(0, 40).map((x, i) => (
        <a key={`${x.tx}-${i}`} className="tk-row" href={txUrl(x.tx as Hex)} target="_blank" rel="noreferrer">
          <span className="mono muted">{age(x.time)}</span>
          <span className={x.side === 'buy' ? 'up' : 'down'}>{x.side === 'buy' ? 'Buy' : 'Sell'}</span>
          <span className="mono num">{x.amountBase > 0 && x.amountBase < 0.001 ? '<0.001' : x.amountBase.toFixed(x.amountBase < 1 ? 3 : 2)} HYPE</span>
          <span className="mono num">{usd(x.priceBase * supply * hypeUsd)}</span>
          <span className="mono muted">{x.wallet ? short(x.wallet) : x.kind === 'arbitrage' ? 'Arbitrage' : '—'}</span>
        </a>
      ))}
    </div>
  );
}

function HolderList({ data }: { data: { count: number; holders: Holder[] } | null }) {
  if (!data) return <p className="note tk-list-note">Loading holders…</p>;
  const top = data.holders.filter((h) => h.amount > 0).slice(0, 30);
  if (!top.length) return <p className="note tk-list-note">No holders listed yet</p>;
  return (
    <div className="tk-rows">
      <div className="tk-row tk-row-head tk-holder">
        <span>#</span><span>Wallet</span><span className="num">Share</span><span className="num">Value</span><span className="num">Profit</span>
      </div>
      {top.map((h, i) => (
        <a key={h.wallet} className="tk-row tk-holder" href={addressUrl(h.wallet as Address)} target="_blank" rel="noreferrer">
          <span className="mono muted">{i + 1}</span>
          <span className="mono">{short(h.wallet)}</span>
          <span className="mono num">{(h.shareOfSupply * 100).toFixed(2)}%</span>
          <span className="mono num">{h.valueBase.toFixed(2)} HYPE</span>
          <span className={`mono num ${h.pnlBase === null ? 'muted' : h.pnlBase >= 0 ? 'up' : 'down'}`}>{h.pnlBase === null ? '—' : `${h.pnlBase >= 0 ? '+' : ''}${h.pnlBase.toFixed(2)}`}</span>
        </a>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Buy with your wallets
// ---------------------------------------------------------------------------

/** Tokens a wallet gets, short: 7.41K. Coins here use 18 decimals. */
const tokensText = (wei: bigint) => {
  const n = Number(formatEther(wei));
  return n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(2)}K` : n.toFixed(2);
};

const amountOk = (s: string) => /^\d*\.?\d+$/.test(s.trim()) && Number(s) > 0;
const QUICK = ['0.1', '0.25', '0.5', '1'];

function BuyPanel({ engine, t, onBought, quick }: { engine: Engine; t: MarketToken; onBought: (id: string) => void; quick?: string }) {
  const dev = engine.dev.address;
  const wallets = useMemo(() => {
    // Your connected wallet first (it buys straight into MetaMask), then Myrimdon's launch wallet and the rest.
    const all = engine.wallets();
    const d = all.find((w) => w.address === dev);
    return [{ address: engine.payout, label: 'Your wallet' }, ...(d ? [{ address: d.address, label: 'Launch wallet' }] : []), ...all.filter((w) => w.address !== dev).map((w) => ({ address: w.address, label: w.label }))];
  }, [engine, dev]);
  const [picked, setPicked] = useState<Address[]>(() => (wallets[0] ? [wallets[0].address] : []));
  const [mode, setMode] = useState<BuyMode>('bundle');
  const [same, setSame] = useState(true);
  const [done, setDone] = useState<{ id: string; failed: string[] } | null>(null);
  const [copied, setCopied] = useState(false);
  const [each, setEach] = useState(() => (quick && /^\d*\.?\d+$/.test(quick) ? quick : '0.1'));
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<BuyPreview | null>(null);
  const [state, setState] = useState<'idle' | 'pricing' | 'paying' | 'buying'>('idle');
  const [sent, setSent] = useState<Hex | null>(null);
  const [err, setErr] = useState('');
  const [main, setMain] = useState<bigint | null>(null);

  useEffect(() => { void warmPools(t.address); }, [t.address]);
  useEffect(() => { engine.balance(engine.payout).then(setMain, () => {}); }, [engine, preview]);
  useEffect(() => { setPreview(null); }, [picked, same, each, amounts, mode]);

  const v4 = (t.pools ?? []).filter((p) => /^0x[0-9a-fA-F]{64}$/.test(p.pool));
  const toggle = (a: Address) =>
    setPicked((xs) => (xs.includes(a) ? xs.filter((x) => x !== a) : xs.length >= MAX_BUY_WALLETS ? xs : [...xs, a]));
  const amountFor = (a: Address) => (same || picked.length < 2 ? each : amounts[a] ?? each);
  const valid = picked.length > 0 && picked.every((a) => amountOk(amountFor(a)));
  const total = valid ? picked.reduce((s, a) => s + parseEther(amountFor(a)), 0n) : 0n;

  const shortfall = preview ? (preview.devNeeded > preview.balance ? preview.devNeeded - preview.balance : 0n) : 0n;
  const payAmount = shortfall > 0n ? shortfall + shortfall / 100n + parseEther('0.0005') : 0n;
  const canPay = !!preview && (preview.enough || (main !== null && main > payAmount));

  const price = async () => {
    setErr('');
    setState('pricing');
    try {
      setPreview(await engine.previewBuy(
        { token: t.address, name: t.name, symbol: t.symbol, image: t.image ?? '', launchpad: t.launchpad, venue: launchpadLabel(t.launchpad), poolIds: v4.map((p) => p.pool as Hex) },
        picked.map((a) => ({ address: a, amount: parseEther(amountFor(a)) })),
        mode,
      ));
    } catch (e) {
      setErr(errText(e));
    } finally {
      setState('idle');
    }
  };

  // Quick buy from the board: price it straight away for the dev wallet; buying still takes a press.
  const quickDone = useRef(false);
  useEffect(() => {
    if (!quick || quickDone.current || !valid) return;
    quickDone.current = true;
    void price();
  }, [quick, valid]); // eslint-disable-line react-hooks/exhaustive-deps

  const buy = async () => {
    if (!preview) return;
    setErr('');
    try {
      if (payAmount > 0n) {
        setState('paying');
        const paid = await fundFromInjected(preview.dev, payAmount);
        const r = await client.waitForTransactionReceipt({ hash: paid, timeout: 120_000 });
        if (r.status !== 'success') throw new Error('The payment from your wallet did not go through. Nothing was bought');
      }
      setState('buying');
      const r = await engine.buy(preview, setSent);
      if (r.failed.length) {
        setDone({ id: r.launch.id, failed: r.failed });
        setPreview(null);
        setState('idle');
        setSent(null);
      } else onBought(r.launch.id);
    } catch (e) {
      setErr(errText(e));
      setPreview(null);
      setState('idle');
      setSent(null);
    }
  };

  if (!t.tradable) return <aside className="card tk-buy"><h2>Buy</h2><p className="note">Agora marks ${t.symbol} as not tradable.</p></aside>;

  return (
    <aside className="card tk-buy">
      <div className="tk-buy-head">
        <h2>Buy ${t.symbol}</h2>
        <span className="mono muted">{picked.length} / {Math.min(MAX_BUY_WALLETS, wallets.length)}</span>
      </div>
      <div className="segmented" style={{ margin: '8px 0' }}>
        <button className={mode === 'bundle' ? 'on' : ''} onClick={() => setMode('bundle')}>One transaction</button>
        <button className={mode === 'separate' ? 'on' : ''} onClick={() => setMode('separate')}>Separate buys</button>
      </div>
      <p className="note">
        {mode === 'bundle' ? 'One transaction from the launch wallet, paid from your wallet in one approval. Tokens go straight to each wallet' : "Each wallet buys on its own; your wallet's buy is approved in your wallet. Post your team's wallets"}
        {mode === 'separate' && picked.length > 0 && (
          <> · <button type="button" className="link-btn" onClick={() => { void navigator.clipboard.writeText(picked.join('\n')).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }); }}>{copied ? 'Copied' : 'Copy addresses'}</button></>
        )}
      </p>
      <div className="wallet-chips tk-chips">
        {wallets.map((w) => (
          <button
            key={w.address}
            type="button"
            className={`wallet-chip${picked.includes(w.address) ? ' on' : ''}`}
            disabled={!picked.includes(w.address) && picked.length >= MAX_BUY_WALLETS}
            onClick={() => toggle(w.address)}
          >
            <span>{w.label}</span>
            <span className="mono">{short(w.address)}</span>
          </button>
        ))}
      </div>
      {wallets.length < 3 && <p className="note">Add wallets on the Wallet page to buy with more of them.</p>}
      <div className="tk-amount-head">
        <span>{same ? 'HYPE per wallet' : 'HYPE for each wallet'}</span>
        {picked.length > 1 && <button type="button" className="link-btn" onClick={() => setSame((v) => !v)}>{same ? 'Set each' : 'Same for all'}</button>}
      </div>
      {same || picked.length < 2 ? (
        <div className="field">
          <input className="input mono" inputMode="decimal" aria-label="HYPE per wallet" value={each} onChange={(e) => setEach(e.target.value)} />
          <div className="tk-quick">
            {QUICK.map((x) => <button key={x} type="button" className="fee-preset" aria-pressed={each === x} onClick={() => setEach(x)}>{x}</button>)}
          </div>
        </div>
      ) : (
        <div className="tk-each">
          {picked.map((a) => (
            <label key={a} className="tk-each-row">
              <span>{wallets.find((w) => w.address === a)?.label}</span>
              <input className="input mono" inputMode="decimal" value={amounts[a] ?? each} onChange={(e) => setAmounts((m) => ({ ...m, [a]: e.target.value }))} />
            </label>
          ))}
        </div>
      )}
      <div className="tk-total">
        <span className="secondary">Total</span>
        <span className="mono">{hype(total)} HYPE</span>
      </div>

      {preview && (
        <>
          <div className="tk-quote">
            {preview.wallets.map((w) => (
              <div key={w.address}>
                <span>{w.label}</span>
                <span className="mono muted">{formatEther(w.amount)} HYPE</span>
                <span className="mono clay">{tokensText(w.out)}</span>
              </div>
            ))}
          </div>
          <dl className="costs">
            <div><dt>Buys</dt><dd className="mono">{hype(preview.spend)} HYPE</dd></div>
            <div><dt>Fee and gas</dt><dd className="mono">{hype(preview.fee + preview.gasCost)} HYPE</dd></div>            <div className="costs-total"><dt>You pay</dt><dd className="mono">{hype(payAmount)} HYPE</dd></div>
          </dl>
          <p className="note" style={{ marginTop: 8 }}>
            {preview.route === 'agora' && `Fills on ${preview.venue} through Agora's route, which takes ${preview.routeFeeBps / 100}%. `}
            {preview.mode === 'separate'
              ? `Every buy has a 5% price floor. Wallets pay their own buy and gas${preview.walletShort.some((x) => x > 0n) ? ', and your dev wallet tops up the ones that are short first' : ''}`
              : preview.route === 'agora'
                ? 'The launch wallet buys, then passes each wallet its share, set 2% under the quote; the rest stays in the launch wallet'
                : 'Every buy has a 5% price floor. Charts show one buy from the launch wallet'}
          </p>
        </>
      )}
      {done && (
        <div className="note" style={{ marginTop: 12 }}>
          Bought with the other wallets. {done.failed.join(', ')} didn't go through (the price moved), and their HYPE stays in them.{' '}
          <button type="button" className="link-btn" onClick={() => onBought(done.id)}>Open ${t.symbol}</button>
        </div>
      )}
      {err && <div className="error" style={{ marginTop: 12 }}>{err}</div>}
      <div style={{ marginTop: 16, display: 'grid', gap: 8 }}>
        {!preview ? (
          <button className="btn btn-secondary btn-lg" disabled={!valid || state !== 'idle'} onClick={() => void price()}>
            {state === 'pricing' ? 'Pricing…' : 'Preview buy'}
          </button>
        ) : canPay ? (
          <button className="btn btn-clay btn-lg" disabled={state !== 'idle'} onClick={() => void buy()}>
            {state === 'paying' ? 'Approve in your wallet…' : state === 'buying' ? (sent ? 'Waiting for the block…' : 'Signing…') : `Buy $${t.symbol}`}
          </button>
        ) : (
          <div className="error">Not enough HYPE in your wallet. This buy needs {hype(payAmount)} HYPE and your wallet has {main === null ? '…' : hype(main)}</div>
        )}
      </div>
    </aside>
  );
}
