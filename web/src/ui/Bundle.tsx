// Bundle dashboard: every wallet in one launch on one table (its share, what its coins are worth, its HYPE, its
// profit), with one sale across all the bundle wallets at once.
import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { formatEther, type Address } from 'viem';
import type { Engine, LaunchState } from '../engine/engine';
import type { StoredLaunch } from '../engine/vault';
import { paced, walletInfo, type WalletHolding } from '../engine/agora';
import { addressUrl } from '../engine/chain';
import { pctText, short } from './parts';

const hypeText = (n: number) => (n === 0 ? '0' : Math.abs(n) >= 100 ? n.toFixed(1) : Math.abs(n) >= 1 ? n.toFixed(2) : Math.abs(n) >= 0.0001 ? n.toFixed(4) : '<0.0001');
const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${hypeText(Math.abs(n))}`;
const tone = (n: number | null | undefined) => (n === null || n === undefined || n === 0 ? 'muted' : n > 0 ? 'up' : 'down');

type Row = { address: Address; label: string; pct: number; tokens: bigint; kind: 'dev' | 'bundle' | 'own'; index: number };
const wei = (x: string | bigint | undefined) => (x === undefined ? null : Number(formatEther(BigInt(x))));

export function BundleDashboard({ engine, l, st, busy, onSell }: {
  engine: Engine;
  l: StoredLaunch;
  st: LaunchState | null;
  busy: boolean;
  /** sells pct% from these bundle wallet indices (0-based), every sale paying the connected wallet */
  onSell: (pct: number, indices: number[]) => Promise<void>;
}) {
  const [coin, setCoin] = useState<Record<string, WalletHolding | null>>({});
  const [hype, setHype] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(false);
  const [pct, setPct] = useState<number | null>(null);
  const [selling, setSelling] = useState(false);

  // Rows: the launch's own holdings list (dev first, then each bundle wallet, then your wallet if it bought).
  const rows: Row[] = (st?.holdings ?? []).map((h) => {
    const bi = l.wallets.findIndex((w) => w.address.toLowerCase() === h.address.toLowerCase());
    const own = h.address.toLowerCase() === engine.payout.toLowerCase() && !!l.ownWallet;
    return { address: h.address, label: h.label, pct: h.pct, tokens: h.tokens, kind: own ? 'own' : bi >= 0 ? 'bundle' : 'dev', index: bi };
  });
  // When Agora has nothing yet (a coin minutes old), the pool's own price: each wallet's slice of what selling everything
  // would return now, and for a launch what it paid at launch.
  const allTokens = rows.reduce((t, r) => t + (r.kind === 'own' ? 0n : r.tokens), 0n);
  const quoteHype = st?.sellAllQuote != null ? Number(formatEther(st.sellAllQuote)) : null;
  const poolWorth = (r: Row) => (quoteHype === null || allTokens === 0n || r.kind === 'own' ? null : quoteHype * Number((r.tokens * 1_000_000n) / allTokens) / 1_000_000);
  const paid = (r: Row) => (l.bought ? null : r.kind === 'dev' ? wei(l.devBuy) : r.kind === 'bundle' ? wei(l.walletBuys?.[r.index]) : null);
  const view = (r: Row) => {
    const c = coin[r.address.toLowerCase()];
    if (c) return { worth: c.valueHype, cost: c.costHype, pnl: c.pnlHype, from: 'agora' as const };
    if (c === undefined && loading) return null;
    const w = poolWorth(r);
    const cost = paid(r);
    return { worth: w, cost, pnl: w !== null && cost !== null ? w - cost : null, from: 'pool' as const };
  };
  const addrKey = rows.map((r) => r.address).join(',');

  const load = useCallback(async () => {
    if (!l.token || !rows.length) return;
    setLoading(true);
    void Promise.all(rows.map((r) => engine.balance(r.address).then((b) => [r.address.toLowerCase(), Number(formatEther(b))] as const, () => null)))
      .then((got) => setHype(Object.fromEntries(got.filter((g): g is readonly [string, number] => !!g))));
    // Agora's wallet feed for the coin's worth, cost and profit in each wallet (paced under its rate limit)
    await paced(rows.map((r) => async () => {
      const info = await walletInfo(r.address);
      const h = info.holdings?.find((x) => x.token.toLowerCase() === l.token!.toLowerCase()) ?? null;
      setCoin((prev) => ({ ...prev, [r.address.toLowerCase()]: h }));
      return h;
    }), 350);
    setLoading(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, l.token, addrKey]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 90_000);
    return () => clearInterval(t);
  }, [load]);

  if (!st || !rows.length) return null;

  const bundle = rows.filter((r) => r.kind === 'bundle' && r.pct > 0);
  const views = rows.map(view);
  const usedPool = views.some((v) => v?.from === 'pool');
  const total = rows.reduce((t, r, i) => {
    const v = views[i];
    return { pct: t.pct + r.pct, worth: t.worth + (v?.worth ?? 0), hype: t.hype + (hype[r.address.toLowerCase()] ?? 0), pnl: t.pnl + (v?.pnl ?? 0) };
  }, { pct: 0, worth: 0, hype: 0, pnl: 0 });

  const sell = async () => {
    if (pct === null) return;
    setSelling(true);
    try { await onSell(pct, bundle.map((r) => r.index)); setPct(null); void load(); }
    finally { setSelling(false); }
  };

  return (
    <section className="card bundle-dash">
      <div className="bundle-head">
        <div>
          <h2>Bundle</h2>
          <p className="note">Every wallet in this {l.bought ? 'buy' : 'launch'}, with what it holds and its profit</p>
        </div>
        <button type="button" className="btn btn-secondary" disabled={loading} onClick={() => void load()}>
          <RefreshCw size={16} strokeWidth={1.5} /> {loading ? 'Updating…' : 'Refresh'}
        </button>
      </div>

      <div className="table bundle-table">
        <div className="table-row table-headrow">
          <span>Wallet</span>
          <span className="num">Supply</span>
          <span className="num">Coins worth</span>
          <span className="num">HYPE</span>
          <span className="num">Profit</span>
        </div>
        {rows.map((r, i) => {
          const v = views[i] ?? null;
          const h = hype[r.address.toLowerCase()];
          return (
            <div key={r.address} className={`table-row${r.kind !== 'bundle' ? ' bundle-row-quiet' : ''}`}>
              <span className="bundle-who">
                <b>{r.label}</b>
                <a className="mono muted" href={addressUrl(r.address)} target="_blank" rel="noreferrer">{short(r.address)}</a>
              </span>
              <span className="mono num">{pctText(r.pct)}</span>
              <span className="mono num">{v === null ? '…' : v.worth === null ? '—' : `${v.from === 'pool' ? '≈ ' : ''}${hypeText(v.worth)}`}</span>
              <span className="mono num muted">{h === undefined ? '…' : hypeText(h)}</span>
              <span className={`mono num ${tone(v?.pnl)}`}>{v === null ? '…' : v.pnl === null ? '—' : signed(v.pnl)}</span>
            </div>
          );
        })}
        <div className="table-row bundle-total">
          <span><b>All {rows.length} wallets</b></span>
          <span className="mono num">{pctText(total.pct)}</span>
          <span className="mono num">{hypeText(total.worth)} HYPE</span>
          <span className="mono num muted">{hypeText(total.hype)}</span>
          <span className={`mono num ${tone(total.pnl)}`}>{signed(total.pnl)}</span>
        </div>
      </div>

      <div className="bundle-sell">
        <span className="secondary">Sell from all {bundle.length} bundle wallet{bundle.length === 1 ? '' : 's'}</span>
        <div className="fee-presets" role="group" aria-label="Share to sell from every bundle wallet">
          {[25, 50, 100].map((p) => (
            <button key={p} type="button" className="fee-preset" aria-pressed={pct === p} disabled={busy || selling || bundle.length === 0} onClick={() => setPct(pct === p ? null : p)}>{p}%</button>
          ))}
        </div>
        {pct !== null && (
          <button type="button" className="btn btn-danger" disabled={busy || selling} onClick={() => void sell()}>
            {selling ? 'Selling…' : `Sell ${pct}% from ${bundle.length} wallet${bundle.length === 1 ? '' : 's'}`}
          </button>
        )}
      </div>
      <p className="note" style={{ margin: 0 }}>
        One sale for all of them; the HYPE goes to your wallet {short(engine.payout)}. The launch wallet and your own wallet sell from the panels above. Worth and profit from Agora{usedPool ? "; ≈ is the pool's price before Agora lists the coin, profit against what each wallet paid at launch" : ''}
      </p>
    </section>
  );
}
