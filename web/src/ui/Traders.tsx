// Traders: watch any wallet on Elysium — its coins, profit and latest trades (Agora's public feed).
import { Eye, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { isAddress, type Address } from 'viem';
import { age, launchpadLabel, paced, usd, walletInfo, walletTrades, type WalletInfo, type WalletTrade } from '../engine/agora';

type Saved = { address: Address; name: string };
const KEY = 'myrimdon.traders';

const load = (): Saved[] => {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '[]'); } catch { return []; }
};
const save = (list: Saved[]) => { try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* full or blocked */ } };

const hypeText = (n: number) => (n === 0 ? '0' : Math.abs(n) >= 100 ? n.toFixed(1) : Math.abs(n) >= 1 ? n.toFixed(2) : n.toFixed(4));
const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${hypeText(Math.abs(n))}`;
const tone = (n: number | null | undefined) => (n === null || n === undefined || n === 0 ? 'muted' : n > 0 ? 'up' : 'down');
const shortA = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
// Worth = HYPE in the wallet plus what its coins would sell for.
const worthOf = (i: WalletInfo) => i.hypeBalance + (i.holdings ?? []).reduce((t, h) => t + h.valueHype, 0);

function Icon({ image, symbol }: { image: string | null; symbol: string }) {
  const [broken, setBroken] = useState(false);
  return (
    <span className="tk-icon tk-icon-empty" style={{ width: 32, height: 32, fontSize: 13 }}>
      {(symbol.replace(/[^\p{L}\p{N}]/gu, '').slice(0, 1) || '?').toUpperCase()}
      {image && !broken && <img src={image} alt="" loading="lazy" onError={() => setBroken(true)} />}
    </span>
  );
}

// ---------------------------------------------------------------------------
// The list: every wallet you watch, with its worth and profit
// ---------------------------------------------------------------------------

export function Traders({ openTrader }: { openTrader: (address: Address) => void }) {
  const [list, setList] = useState<Saved[]>(load);
  const [input, setInput] = useState('');
  const [err, setErr] = useState('');
  const [infos, setInfos] = useState<Record<string, WalletInfo | null>>({});
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async (addrs: string[]) => {
    if (!addrs.length) return;
    setLoading(true);
    await paced(addrs.map((a) => async () => {
      const info = await walletInfo(a).catch(() => null);
      setInfos((prev) => ({ ...prev, [a.toLowerCase()]: info ?? prev[a.toLowerCase()] ?? null }));
      return info;
    }), 350);
    setLoading(false);
  }, []);

  useEffect(() => {
    void refresh(list.map((t) => t.address));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const add = () => {
    const a = input.trim();
    if (!isAddress(a)) { setErr('That is not a wallet address. Paste a 0x… address'); return; }
    if (list.some((t) => t.address.toLowerCase() === a.toLowerCase())) { setErr('Already watching this wallet'); return; }
    const next = [...list, { address: a as Address, name: `Trader ${list.length + 1}` }];
    setList(next);
    save(next);
    setInput('');
    setErr('');
    void refresh([a]);
  };

  const remove = (address: string) => {
    const next = list.filter((t) => t.address.toLowerCase() !== address.toLowerCase());
    setList(next);
    save(next);
  };

  const rename = (address: string, name: string) => {
    const next = list.map((t) => (t.address.toLowerCase() === address.toLowerCase() ? { ...t, name } : t));
    setList(next);
    save(next);
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Traders</h1>
          <div className="secondary" style={{ marginTop: 4 }}>Watch any wallet: its coins, profit and trades</div>
        </div>
        {list.length > 0 && (
          <button className="btn btn-secondary" disabled={loading} onClick={() => void refresh(list.map((t) => t.address))}>
            <RefreshCw size={16} strokeWidth={1.5} /> {loading ? 'Updating…' : 'Refresh'}
          </button>
        )}
      </div>

      <div className="tr-add">
        <input
          className="input mono"
          placeholder="0x… wallet address"
          value={input}
          spellCheck={false}
          onChange={(e) => { setInput(e.target.value.trim()); setErr(''); }}
          onKeyDown={(e) => e.key === 'Enter' && add()}
        />
        <button className="btn btn-primary" style={{ height: 40 }} disabled={!input} onClick={add}>
          <Plus size={16} strokeWidth={1.5} /> Watch
        </button>
      </div>
      {err && <div className="error" style={{ marginTop: -12 }}>{err}</div>}

      {list.length === 0 ? (
        <div className="card empty">
          <p className="note">
            Paste a wallet address to watch it. Find good ones in a coin's Holders and Trades lists on the Tokens page — tap any address there and copy it.
          </p>
        </div>
      ) : (
        <div className="card table tr-table">
          <div className="table-row table-headrow">
            <span>Trader</span>
            <span className="num">Worth</span>
            <span className="num">HYPE</span>
            <span className="num">Profit and loss</span>
            <span />
          </div>
          {list.map((t) => {
            const info = infos[t.address.toLowerCase()];
            return (
              <div key={t.address} className="table-row tr-row">
                <span className="tr-open">
                  <button type="button" className="tr-ava mono" aria-label={`Open ${t.name}`} onClick={() => openTrader(t.address)}>{t.address.slice(2, 4)}</button>
                  <span className="tr-who">
                    <input className="tr-name" value={t.name} aria-label="Name this trader" onChange={(e) => rename(t.address, e.target.value)} />
                    <button type="button" className="link-btn mono" onClick={() => openTrader(t.address)}>{shortA(t.address)}</button>
                  </span>
                </span>
                <span className="mono num">{info ? `${hypeText(worthOf(info))} HYPE` : '…'}</span>
                <span className="mono num muted">{info ? hypeText(info.hypeBalance) : '…'}</span>
                <span className={`mono num ${tone(info?.totals?.pnlHype)}`}>{info ? `${signed(info.totals?.pnlHype ?? 0)} HYPE` : '…'}</span>
                <span className="num">
                  <button type="button" className="btn btn-ghost" style={{ height: 28 }} title="Stop watching" onClick={() => remove(t.address)}>
                    <Trash2 size={14} strokeWidth={1.5} />
                  </button>
                </span>
              </div>
            );
          })}
        </div>
      )}
      <p className="note" style={{ margin: 0 }}>Figures from <a href="https://www.agoradex.app" target="_blank" rel="noreferrer">Agora</a>. Watching is private: the list stays in this browser</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// One trader: totals, coins held, latest trades
// ---------------------------------------------------------------------------

export function TraderPage({ address, open, back }: { address: Address; open: (token: Address) => void; back: () => void }) {
  const saved = useMemo(() => load().find((t) => t.address.toLowerCase() === address.toLowerCase()), [address]);
  const [info, setInfo] = useState<WalletInfo | null>(null);
  const [trades, setTrades] = useState<WalletTrade[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    const loadAll = async () => {
      const [i, t] = await paced<unknown>([() => walletInfo(address), () => walletTrades(address)], 350);
      if (!live) return;
      if (i) setInfo(i as WalletInfo);
      if (t) setTrades(t as WalletTrade[]);
      if (!i && !t) setFailed(true);
    };
    void loadAll();
    const timer = setInterval(() => void loadAll(), 60_000);
    return () => { live = false; clearInterval(timer); };
  }, [address]);

  const holdings = (info?.holdings ?? []).slice().sort((a, b) => b.valueHype - a.valueHype).filter((h) => h.valueHype >= 0.0005);
  const hypeUsd = info?.hypeUsd ?? 0;

  return (
    <div className="page">
      <button className="btn btn-ghost" style={{ marginBottom: 8, marginLeft: -8 }} onClick={back}>
        Traders
      </button>
      <div className="page-head">
        <div>
          <h1 style={{ display: 'flex', alignItems: 'center', gap: 12 }}><Eye size={22} strokeWidth={1.5} /> {saved?.name ?? 'Trader'}</h1>
          <div className="secondary mono" style={{ marginTop: 4, wordBreak: 'break-all' }}>{address}</div>
        </div>
        <a className="btn btn-secondary" href={`https://www.agoradex.app/wallet/${address}`} target="_blank" rel="noreferrer">On Agora</a>
      </div>

      {failed && !info && <div className="card empty"><p className="note">Agora has nothing for this wallet yet, or the feed is busy. It retries every minute.</p></div>}

      <div className="tk-stats pf-totals">
        <div className="tk-stat"><span className="secondary">Worth</span><span className="mono">{info ? `${hypeText(worthOf(info))} HYPE` : '…'}</span>{info && hypeUsd > 0 && <span className="muted pf-usd">{usd(worthOf(info) * hypeUsd)}</span>}</div>
        <div className="tk-stat"><span className="secondary">HYPE</span><span className="mono">{info ? hypeText(info.hypeBalance) : '…'}</span></div>
        <div className="tk-stat"><span className="secondary">Profit and loss</span><span className={`mono ${tone(info?.totals?.pnlHype)}`}>{info ? `${signed(info.totals?.pnlHype ?? 0)} HYPE` : '…'}</span>{info && <span className="muted pf-usd">{signed(info.totals?.realizedHype ?? 0)} taken</span>}</div>
        <div className="tk-stat"><span className="secondary">Trades</span><span className="mono">{info ? info.totals?.trades ?? 0 : '…'}</span>{info && <span className="muted pf-usd">{info.totals?.buys ?? 0} buys · {info.totals?.sells ?? 0} sells</span>}</div>
      </div>

      <div className="tr-grid">
        <section className="card table pf-table tr-holdings">
          <div className="table-row table-headrow">
            <span>Coin</span>
            <span className="num">Worth</span>
            <span className="num">Cost</span>
            <span className="num">Profit</span>
          </div>
          {info === null && <p className="note tk-loading">Reading the wallet…</p>}
          {info && holdings.length === 0 && <p className="note tk-loading">No coins right now, just HYPE</p>}
          {holdings.map((h) => {
            const pctN = h.costHype && h.costHype > 0 && h.pnlHype !== null ? (h.pnlHype / h.costHype) * 100 : null;
            return (
              <button key={h.token} className="table-row" onClick={() => open(h.token)}>
                <span className="tk-name">
                  <Icon image={h.image} symbol={h.symbol} />
                  <span><b>${h.symbol}</b><span className="secondary">{launchpadLabel(h.launchpad)}</span></span>
                </span>
                <span className="num"><span className="mono">{hypeText(h.valueHype)}</span>{hypeUsd > 0 && <span className="muted pf-usd">{usd(h.valueHype * hypeUsd)}</span>}</span>
                <span className="mono num muted">{h.costHype === null ? '—' : hypeText(h.costHype)}</span>
                <span className="num"><span className={`mono ${tone(h.pnlHype)}`}>{h.pnlHype === null ? '—' : signed(h.pnlHype)}</span>{pctN !== null && <span className={`pf-usd ${tone(h.pnlHype)}`}>{`${pctN > 0 ? '+' : ''}${pctN.toFixed(0)}%`}</span>}</span>
              </button>
            );
          })}
        </section>

        <section className="card table tr-trades">
          <div className="table-row table-headrow">
            <span>Latest trades</span>
            <span className="num">HYPE</span>
            <span className="num">When</span>
          </div>
          {trades === null && <p className="note tk-loading">Reading trades…</p>}
          {trades && trades.length === 0 && <p className="note tk-loading">No trades yet</p>}
          {(trades ?? []).slice(0, 30).map((t, i) => (
            <button key={t.tx + i} className="table-row" onClick={() => open(t.token)}>
              <span className="tr-trade">
                <span className={`tr-side ${t.side === 'buy' ? 'up' : 'down'}`}>{t.side === 'buy' ? 'B' : 'S'}</span>
                <b>${t.symbol}</b>
              </span>
              <span className={`mono num ${t.side === 'buy' ? 'up' : 'down'}`}>{hypeText(t.amountBase)}</span>
              <span className="mono num muted">{age(t.time)}</span>
            </button>
          ))}
        </section>
      </div>
      <p className="note" style={{ margin: 0 }}>Updates every minute, from <a href="https://www.agoradex.app" target="_blank" rel="noreferrer">Agora</a></p>
    </div>
  );
}
