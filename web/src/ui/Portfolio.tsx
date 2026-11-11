// Portfolio: every coin held across your connected wallet, the launch wallet and your saved wallets,
// with what it's worth and the profit or loss on it (Agora's public wallet feed).
import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { formatEther, type Address } from 'viem';
import type { Engine } from '../engine/engine';
import { launchpadLabel, paced, usd, walletInfo, type WalletInfo } from '../engine/agora';

type Held = { label: string; address: string; valueHype: number; amount: number };
type Position = {
  token: Address;
  symbol: string;
  name: string;
  image: string | null;
  launchpad: string;
  valueHype: number;
  costHype: number | null;
  pnlHype: number | null;
  held: Held[];
};

const hypeText = (n: number) => (n === 0 ? '0' : Math.abs(n) >= 100 ? n.toFixed(1) : Math.abs(n) >= 1 ? n.toFixed(2) : n.toFixed(4));
const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${hypeText(Math.abs(n))}`;
const tone = (n: number | null) => (n === null || n === 0 ? 'muted' : n > 0 ? 'up' : 'down');

function Icon({ image, symbol }: { image: string | null; symbol: string }) {
  const [broken, setBroken] = useState(false);
  return (
    <span className="tk-icon tk-icon-empty" style={{ width: 36, height: 36, fontSize: 14 }}>
      {(symbol.replace(/[^\p{L}\p{N}]/gu, '').slice(0, 1) || '?').toUpperCase()}
      {image && !broken && <img src={image} alt="" loading="lazy" onError={() => setBroken(true)} />}
    </span>
  );
}

/** Development only: show another wallet as "Your wallet" to check the page with real holdings. */
const devDemoWallet = (): string | null => {
  if (!import.meta.env.DEV) return null;
  try { return localStorage.getItem('myrimdon.devDemoWallet'); } catch { return null; }
};

export function Portfolio({ engine, open }: { engine: Engine; open: (token: Address) => void }) {
  // Every wallet that's yours: the connected one first, then Myrimdon's launch wallet and the rest.
  const wallets = useMemo(() => {
    const dev = engine.dev.address;
    return [
      { address: devDemoWallet() ?? engine.payout, label: 'Your wallet' },
      { address: dev, label: 'Launch wallet' },
      ...engine.wallets().filter((w) => w.address !== dev).map((w) => ({ address: w.address, label: w.label })),
    ];
  }, [engine]);
  const [infos, setInfos] = useState<(WalletInfo | null)[] | null>(null);
  // HYPE straight from the chain: shows at once, before Agora's coin values arrive.
  const [chain, setChain] = useState<(number | null)[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [updated, setUpdated] = useState<number | null>(null);
  const [hideDust, setHideDust] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    void Promise.all(wallets.map((w) => engine.balance(w.address as Address).then((b) => Number(formatEther(b)), () => null))).then(setChain);
    // One request per wallet, spaced out to stay under Agora's 30 a minute; each shows as it lands.
    await paced(wallets.map((w, i) => async () => {
      const g = await walletInfo(w.address);
      setInfos((prev) => {
        const next = prev ? [...prev] : wallets.map(() => null);
        next[i] = g ?? prev?.[i] ?? null;
        return next;
      });
      return g;
    }), 350);
    setUpdated(Date.now());
    setLoading(false);
  }, [wallets, engine]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 90_000);
    return () => clearInterval(t);
  }, [load]);

  const { positions, totals, hypeUsd, missing, perWallet } = useMemo(() => {
    const byToken = new Map<string, Position>();
    let hype = 0, coins = 0, pnl = 0, realized = 0, usdRate = 0, missing = 0;
    const perWallet = wallets.map(() => ({ hype: null as number | null, coins: null as number | null }));
    wallets.forEach((_, i) => {
      const h = chain?.[i] ?? infos?.[i]?.hypeBalance ?? null;
      perWallet[i]!.hype = h;
      hype += h ?? 0;
    });
    (infos ?? []).forEach((info, i) => {
      if (!info) { missing++; return; }
      usdRate = usdRate || info.hypeUsd;
      perWallet[i]!.coins = (info.holdings ?? []).reduce((t, h) => t + h.valueHype, 0);
      pnl += info.totals?.pnlHype ?? 0;
      realized += info.totals?.realizedHype ?? 0;
      for (const h of info.holdings ?? []) {
        coins += h.valueHype;
        const key = h.token.toLowerCase();
        const p = byToken.get(key) ?? { token: h.token, symbol: h.symbol, name: h.name, image: h.image, launchpad: h.launchpad, valueHype: 0, costHype: null, pnlHype: null, held: [] };
        p.valueHype += h.valueHype;
        if (h.costHype !== null) p.costHype = (p.costHype ?? 0) + h.costHype;
        if (h.pnlHype !== null) p.pnlHype = (p.pnlHype ?? 0) + h.pnlHype;
        p.held.push({ label: wallets[i]!.label, address: wallets[i]!.address, valueHype: h.valueHype, amount: h.amount });
        byToken.set(key, p);
      }
    });
    const positions = [...byToken.values()].sort((a, b) => b.valueHype - a.valueHype);
    return { positions, totals: { hype, coins, pnl, realized }, hypeUsd: usdRate, missing, perWallet };
  }, [infos, chain, wallets]);

  const shown = hideDust ? positions.filter((p) => p.valueHype >= 0.0005) : positions;
  const hidden = positions.length - shown.length;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Portfolio</h1>
          <div className="secondary" style={{ marginTop: 4 }}>Every coin across your wallet and your {wallets.length - 1} Myrimdon wallet{wallets.length === 2 ? '' : 's'}</div>
        </div>
        <button className="btn btn-secondary" disabled={loading} onClick={() => void load()}>
          <RefreshCw size={16} strokeWidth={1.5} /> {loading ? 'Updating…' : 'Refresh'}
        </button>
      </div>

      <div className="tk-stats pf-totals">
        <div className="tk-stat"><span className="secondary">Worth</span><span className="mono">{infos ? `${hypeText(totals.hype + totals.coins)} HYPE` : chain ? `${hypeText(totals.hype)}+ HYPE` : '…'}</span>{hypeUsd > 0 && infos && <span className="muted pf-usd">{usd((totals.hype + totals.coins) * hypeUsd)}</span>}</div>
        <div className="tk-stat"><span className="secondary">In coins</span><span className="mono">{infos ? `${hypeText(totals.coins)} HYPE` : '…'}</span></div>
        <div className="tk-stat"><span className="secondary">HYPE</span><span className="mono">{chain || infos ? `${hypeText(totals.hype)} HYPE` : '…'}</span>{hypeUsd > 0 && <span className="muted pf-usd">{usd(totals.hype * hypeUsd)}</span>}</div>
        <div className="tk-stat"><span className="secondary">Profit and loss</span><span className={`mono ${tone(infos ? totals.pnl : null)}`}>{infos ? `${signed(totals.pnl)} HYPE` : '…'}</span><span className="muted pf-usd">{infos ? `${signed(totals.realized)} taken` : ''}</span></div>
      </div>

      <div className="card table pf-wallets">
        <div className="table-row table-headrow">
          <span>Wallet</span>
          <span className="num">HYPE</span>
          <span className="num">In coins</span>
        </div>
        {wallets.map((w, i) => (
          <div key={w.address} className="table-row">
            <span className="pf-wallet"><b>{w.label}</b><span className="mono muted">{w.address.slice(0, 6)}…{w.address.slice(-4)}</span></span>
            <span className="mono num">{perWallet[i]!.hype === null ? '…' : hypeText(perWallet[i]!.hype!)}</span>
            <span className="mono num muted">{perWallet[i]!.coins === null ? '…' : hypeText(perWallet[i]!.coins!)}</span>
          </div>
        ))}
      </div>

      <div className="card table pf-table">
        <div className="table-row table-headrow">
          <span>Coin</span>
          <span>Held in</span>
          <span className="num">Worth</span>
          <span className="num">Cost</span>
          <span className="num">Profit</span>
        </div>
        {infos === null && <p className="note tk-loading">Reading your coins from Agora…</p>}
        {infos && !loading && shown.length === 0 && <p className="note tk-loading">No coins in your wallets yet. Buy on the Tokens page or launch one.</p>}
        {shown.map((p) => {
          const pct = p.costHype && p.costHype > 0 && p.pnlHype !== null ? (p.pnlHype / p.costHype) * 100 : null;
          return (
            <button key={p.token} className="table-row" onClick={() => open(p.token)}>
              <span className="tk-name">
                <Icon image={p.image} symbol={p.symbol} />
                <span><b>${p.symbol}</b><span className="secondary">{launchpadLabel(p.launchpad)}</span></span>
              </span>
              <span className="pf-held">{p.held.map((h) => <span key={h.address} className="pf-chip" title={`${hypeText(h.valueHype)} HYPE`}>{h.label}</span>)}</span>
              <span className="num"><span className="mono">{hypeText(p.valueHype)} HYPE</span>{hypeUsd > 0 && <span className="muted pf-usd">{usd(p.valueHype * hypeUsd)}</span>}</span>
              <span className="mono num muted">{p.costHype === null ? '—' : hypeText(p.costHype)}</span>
              <span className="num"><span className={`mono ${tone(p.pnlHype)}`}>{p.pnlHype === null ? '—' : signed(p.pnlHype)}</span>{pct !== null && <span className={`pf-usd ${tone(p.pnlHype)}`}>{`${pct > 0 ? '+' : ''}${pct.toFixed(0)}%`}</span>}</span>
            </button>
          );
        })}
      </div>
      <div className="pf-foot">
        {hidden > 0 && <button type="button" className="link-btn" onClick={() => setHideDust(false)}>Show {hidden} tiny holding{hidden === 1 ? '' : 's'}</button>}
        {!hideDust && <button type="button" className="link-btn" onClick={() => setHideDust(true)}>Hide tiny holdings</button>}
        <span className="note">{missing && !loading ? `${missing} wallet${missing === 1 ? '' : 's'} didn't load (the feed was busy); they'll update on the next refresh. ` : ''}Values and profit from <a href="https://www.agoradex.app" target="_blank" rel="noreferrer">Agora</a>{updated ? `, updated ${new Date(updated).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : ''}</span>
      </div>
    </div>
  );
}
