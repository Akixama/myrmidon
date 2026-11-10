import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { formatEther } from 'viem';

/** A share of supply: two decimals, and "<0.01%" for a small holding rather than 0.00%. */
export const pctText = (p: number) => (p > 0 && p < 0.01 ? '<0.01%' : `${p.toFixed(2)}%`);

export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export function hype(wei: bigint, digits = 4): string {
  const n = Number(formatEther(wei));
  if (n === 0) return '0';
  if (n < 0.0001) return '<0.0001';
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: digits });
}

export const blockFmt = (b: bigint | string) => BigInt(b).toLocaleString('en-US');

/** The bronze helmet mark used across Myrimdon's profile and site. */
export function Mark({ size = 28 }: { size?: number }) {
  return <img src="/myrimdon-mark-96.png" width={size} height={size} alt="" aria-hidden="true" style={{ display: 'block', objectFit: 'contain' }} />;
}

export function Logo() {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10, fontWeight: 500, fontSize: 17, letterSpacing: 0 }}>
      <Mark />
      Myrimdon
    </span>
  );
}

export function CopyText({ text, label }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-ghost"
      style={{ height: 28, gap: 6, fontFamily: 'var(--mono)', fontSize: 13 }}
      onClick={() => {
        void navigator.clipboard.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1400);
      }}
      title="Copy"
    >
      {label ?? short(text)}
      {done ? <Check size={14} strokeWidth={1.5} /> : <Copy size={14} strokeWidth={1.5} />}
    </button>
  );
}

export interface RankRow {
  label: string;
  address?: string;
  pct: number;
  detail?: string;
}

/**
 * The wallets of a launch in rank, each with its share of supply. Every row carries the
 * same block number: proof that every buy landed in one block.
 */
export function RankList({ rows, block, scale }: { rows: RankRow[]; block?: string; scale?: number }) {
  const max = scale ?? Math.max(...rows.map((r) => r.pct), 0.0001);
  return (
    <div className="ranks">
      {rows.map((r, i) => (
        <div className="rank-row" key={i}>
          <span className="rank-label">{r.label}</span>
          <span className="mono muted rank-addr">{r.address ? (r.address.length === 42 ? short(r.address) : r.address) : ''}</span>
          <span className="rank-bar">
            <i style={{ width: `${Math.max(2, (r.pct / max) * 100)}%`, background: i === 0 ? 'var(--clay)' : undefined }} />
          </span>
          <span className="mono num rank-pct">{pctText(r.pct)}</span>
          {r.detail !== undefined && <span className="mono muted rank-detail">{r.detail}</span>}
          {block && <span className="stamp rank-stamp">blk {block}</span>}
        </div>
      ))}
    </div>
  );
}
