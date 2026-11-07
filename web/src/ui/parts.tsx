import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { formatEther } from 'viem';

export const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export function hype(wei: bigint, digits = 4): string {
  const n = Number(formatEther(wei));
  if (n === 0) return '0';
  if (n < 0.0001) return '<0.0001';
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: digits });
}

export const blockFmt = (b: bigint | string) => BigInt(b).toLocaleString('en-US');

/** A hoplon seen from the front: the Myrmidon mark. */
export function Mark({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <circle cx={12} cy={12} r={11} fill="var(--clay)" />
      <circle cx={12} cy={12} r={8.2} fill="none" stroke="var(--deep)" strokeWidth={1.3} />
      <path d="M12 6.5 L16.5 15.5 H7.5 Z" fill="var(--deep)" />
    </svg>
  );
}

export function Logo() {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10, fontWeight: 500, fontSize: 17, letterSpacing: 0 }}>
      <Mark />
      Myrmidon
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
          <span className="mono rank-label">{r.label}</span>
          <span className="mono muted rank-addr">{r.address ? (r.address.length === 42 ? short(r.address) : r.address) : ''}</span>
          <span className="rank-bar">
            <i style={{ width: `${Math.max(2, (r.pct / max) * 100)}%`, background: i === 0 ? 'var(--clay)' : undefined }} />
          </span>
          <span className="mono num rank-pct">{r.pct.toFixed(2)}%</span>
          {r.detail !== undefined && <span className="mono muted rank-detail">{r.detail}</span>}
          {block && <span className="stamp rank-stamp">blk {block}</span>}
        </div>
      ))}
    </div>
  );
}
