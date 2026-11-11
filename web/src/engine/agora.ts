// Token data for every Elysium launchpad, from Agora's public API (api.agoradex.app).
// The browser calls it directly: it allows any site, and each visitor has their own rate limit.

const API = 'https://api.agoradex.app/api/v1';

export interface MarketToken {
  address: `0x${string}`;
  name: string;
  symbol: string;
  image: string | null;
  launchpad: string;
  base: string;
  verified: boolean;
  tradable: boolean;
  createdAt: string;
  priceHype: number;
  priceUsd: number;
  marketCapHype: number;
  marketCapUsd: number;
  allTimeHighHype?: number;
  change: { '1h': number; '6h': number; '24h': number; '7d': number };
  volumeHype: { '1h': number; '6h': number; '24h': number; '7d': number };
  trades24h?: number;
  buys24h?: number;
  lastTradeAt?: string | null;
  url?: string;
  creator?: string | null;
  description?: string | null;
  links?: Record<string, string>;
  holders?: number;
  /** in basis points: buy and sell tax, then how the tax is split (platform, creator, holders, burn) */
  tax?: { buy?: number; sell?: number; platform?: number; creator?: number; holders?: number; burn?: number } | null;
  pools?: { venue: string; pool: string }[];
}

export interface TokenList {
  tokens: MarketToken[];
  total: number;
  hypeUsd: number;
}

export interface Candle {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volumeBase: number;
}

export interface Trade {
  time: string;
  side: 'buy' | 'sell';
  priceBase: number;
  amountBase: number;
  wallet: string | null;
  tx: string;
  kind?: string;
}

export interface Holder {
  wallet: string;
  amount: number;
  shareOfSupply: number;
  valueBase: number;
  pnlBase: number | null;
  pnlPct: number | null;
}

export type Sort = 'new' | 'mcap' | 'trending' | 'volume' | 'gainers' | 'trades';
export type Range = '1h' | '24h' | '7d' | 'all';

async function get<T>(path: string): Promise<T> {
  const r = await fetch(`${API}${path}`, { cache: 'no-store' });
  if (r.status === 429) throw new Error('Too many requests to the token feed. Wait a few seconds');
  const body = (await r.json().catch(() => null)) as (T & { error?: { message?: string } }) | null;
  if (!r.ok || !body) throw new Error(body?.error?.message ?? 'The token feed is unavailable right now');
  return body;
}

export function listTokens(opts: { sort: Sort; launchpad?: string; q?: string; limit?: number; offset?: number }): Promise<TokenList> {
  const p = new URLSearchParams({ sort: opts.sort, limit: String(opts.limit ?? 50) });
  if (opts.launchpad) p.set('launchpad', opts.launchpad);
  if (opts.q) p.set('q', opts.q);
  if (opts.offset) p.set('offset', String(opts.offset));
  return get<TokenList>(`/tokens?${p}`);
}

export const tokenInfo = (address: string) => get<MarketToken>(`/tokens/${address.toLowerCase()}`);
export const tokenCandles = (address: string, range: Range) =>
  get<{ candles: Candle[] }>(`/tokens/${address.toLowerCase()}/candles?range=${range}`).then((r) => r.candles ?? []);
export const tokenTrades = (address: string) => get<{ trades: Trade[] }>(`/tokens/${address.toLowerCase()}/trades`).then((r) => r.trades ?? []);
export const tokenHolders = (address: string) =>
  get<{ count: number; holders: Holder[] }>(`/tokens/${address.toLowerCase()}/holders`).then((r) => ({ count: r.count ?? 0, holders: r.holders ?? [] }));

// ---- Agora's swap route: every venue it knows (other launchpads' pool managers, v3 pools, its own pools) ----

/** Agora's router. A route that sends anywhere else, or asks to approve anything else, is refused. */
export const AGORA_ROUTER = '0xaf8dec958df2bd664aa661716a8de5fe0417a295';

export interface RouteQuote {
  amountIn: string;
  amountOut: string;
  minAmountOut: string;
  venue: string;
  priceImpact: number;
  /** Agora's own fee on a routed trade, in basis points */
  feeBps: number;
  approvals: { kind: string; token: string; spender: string; amount: string }[];
  transaction: { to: string; data: `0x${string}`; value: string; chainId: number } | null;
}

/**
 * A quote, and with `recipient` the transaction that makes it: native HYPE in for a buy, the coin in
 * for a sell (`amount` in whole units as a decimal string). `slippageBps` sets the transaction's floor.
 */
export async function routeQuote(p: { token: string; side: 'buy' | 'sell'; amount: string; recipient?: string; wallet?: string; slippageBps?: number }): Promise<RouteQuote> {
  const q = new URLSearchParams({ token: p.token.toLowerCase(), side: p.side, amount: p.amount });
  if (p.recipient) q.set('recipient', p.recipient);
  if (p.wallet) q.set('wallet', p.wallet);
  if (p.slippageBps !== undefined) q.set('slippageBps', String(p.slippageBps));
  const r = await get<RouteQuote>(`/quote?${q}`);
  if (BigInt(r.amountOut || '0') <= 0n) throw new Error('No route sells this coin right now');
  if (p.recipient) {
    const tx = r.transaction;
    if (!tx || tx.to.toLowerCase() !== AGORA_ROUTER) throw new Error('The swap route came back from an unknown address. Nothing was sent');
    if (r.approvals.some((a) => a.spender.toLowerCase() !== AGORA_ROUTER || a.token.toLowerCase() !== (p.side === 'sell' ? p.token.toLowerCase() : ''))) throw new Error('The swap route asked for an unexpected approval. Nothing was sent');
  }
  return r;
}

/** Launchpad names as Agora writes them, for the filter row. */
export const LAUNCHPAD_LABELS: Record<string, string> = {
  montra: 'Montra',
  elyspump: 'ElysPump',
  kleos: 'Kleos',
  perpme: 'PerpMe',
  pangea: 'Pangea',
  ascend: 'Ascend',
  volta: 'Volta',
  boxa: 'BOXA',
  evermor: 'Evermor',
  stockium: 'Stockium',
  eleos: 'Eleos',
  rons: 'RONS',
  quoted: 'Quoted',
  obol: 'Obol',
  zyora: 'Zyora',
  elyxa: 'Elyxa',
  other: 'Other',
};
export const launchpadLabel = (id: string) => LAUNCHPAD_LABELS[id] ?? id.charAt(0).toUpperCase() + id.slice(1);

export const usd = (n: number): string => {
  if (!Number.isFinite(n)) return '—';
  if (n === 0) return '$0';
  if (n < 0) return `-${usd(-n)}`;
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  if (n >= 1) return `$${n.toFixed(0)}`;
  return `$${n.toPrecision(2)}`;
};

export const priceFmt = (n: number) => {
  if (!Number.isFinite(n) || n === 0) return '$0';
  if (n >= 1) return `$${n.toFixed(4)}`;
  const s = n.toFixed(20);
  const zeros = s.slice(2).match(/^0*/)?.[0].length ?? 0;
  return zeros >= 4 ? `$0.0₍${zeros}₎${s.slice(2 + zeros, 2 + zeros + 4)}` : `$${n.toPrecision(4)}`;
};

export const pct = (n: number | null | undefined) => {
  if (n === null || n === undefined || !Number.isFinite(n) || n === 0) return '—';
  const v = n * 100;
  return `${v > 0 ? '+' : ''}${Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(1)}%`;
};

export const age = (iso: string) => {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return `${Math.floor(s)}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
};

// ---- wallets: what one wallet holds and has traded ----

export interface WalletHolding {
  token: `0x${string}`;
  symbol: string;
  name: string;
  image: string | null;
  launchpad: string;
  amount: number;
  shareOfSupply: number;
  valueHype: number;
  costHype: number | null;
  pnlHype: number | null;
}

export interface WalletInfo {
  address: string;
  hypeBalance: number;
  hypeUsd: number;
  totals: { worthHype: number; pnlHype: number; realizedHype: number; unrealizedHype: number; volumeHype: number; trades: number; buys: number; sells: number };
  holdings: WalletHolding[];
}

export interface WalletTrade {
  time: string;
  token: `0x${string}`;
  symbol: string;
  side: 'buy' | 'sell';
  amount: number;
  amountBase: number;
  tx: string;
}

export const walletInfo = (address: string) => get<WalletInfo>(`/wallets/${address.toLowerCase()}`);
export const walletTrades = (address: string) => get<{ trades: WalletTrade[] }>(`/wallets/${address.toLowerCase()}/trades`).then((r) => r.trades ?? []);

/** Runs `fns` one after another with a short gap, so a burst stays under the feed's rate limit. */
export async function paced<T>(fns: (() => Promise<T>)[], gapMs = 300): Promise<(T | null)[]> {
  const out: (T | null)[] = [];
  for (const [i, fn] of fns.entries()) {
    if (i) await new Promise((r) => setTimeout(r, gapMs));
    out.push(await fn().catch(() => null));
  }
  return out;
}
