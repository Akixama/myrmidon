// The hero moment: a black-figure frieze where each soldier in rank is one wallet of a
// launch, painted in glaze on clay with incised details, the way Attic vases were made.

export interface Rank {
  label: string;
  pct: number;
}

const GREEK = ['Α', 'Β', 'Γ', 'Δ', 'Ε', 'Ζ', 'Η', 'Θ', 'Ι', 'Κ', 'Λ', 'Μ', 'Ν', 'Ξ', 'Ο', 'Π', 'Ρ', 'Σ', 'Τ', 'Υ'];
const GLAZE = 'var(--glaze)';
const CLAY = 'var(--clay-band)';
const STEP = 112;
const BAND_TOP = 18;
const FIGURE_H = 228;
const LABEL_H = 28;

function Soldier({ x, y, emblem, dev }: { x: number; y: number; emblem: string; dev: boolean }) {
  const r = dev ? 40 : 34;
  return (
    <g transform={`translate(${x} ${y})`}>
      {/* spear held behind the shield */}
      <line x1={-46} y1={84} x2={50} y2={-112} stroke={GLAZE} strokeWidth={3.2} strokeLinecap="round" />
      <path d="M 46 -104 L 58 -134 L 55 -101 Z" fill={GLAZE} />
      {/* greaved legs, striding */}
      <path d="M -12 26 L -22 82 L -34 88 L -12 88 L -4 30 Z" fill={GLAZE} />
      <path d="M 6 28 L 16 82 L 30 88 L 8 88 L -1 30 Z" fill={GLAZE} />
      <path d="M -20 62 L -9 62" stroke={CLAY} strokeWidth={1} />
      <path d="M 9 62 L 18 62" stroke={CLAY} strokeWidth={1} />
      {/* Corinthian helmet with a horsehair crest */}
      <path d="M -24 -46 C -14 -78 22 -80 34 -48 L 29 -45 C 20 -68 -8 -68 -18 -44 Z" fill={GLAZE} />
      <rect x={-1} y={-66} width={6} height={14} fill={GLAZE} />
      <path d="M -15 -34 C -15 -58 19 -58 19 -34 L 19 -18 L 11 -14 L 11 -27 L -5 -27 L -5 -14 L -15 -18 Z" fill={GLAZE} />
      <path d="M -11 -33 L 15 -33" stroke={CLAY} strokeWidth={1.1} />
      <path d="M 2 -48 L 2 -54" stroke={CLAY} strokeWidth={1.1} />
      {/* the hoplon, with an incised rim and its device */}
      <circle r={r} fill={GLAZE} />
      <circle r={r - 5} fill="none" stroke={CLAY} strokeWidth={1.25} />
      <circle r={r - 8} fill="none" stroke={CLAY} strokeWidth={0.6} opacity={0.6} />
      {dev ? (
        <g stroke={CLAY} strokeWidth={1.4} strokeLinecap="round">
          {Array.from({ length: 8 }, (_, i) => {
            const a = (i * Math.PI) / 4;
            return <line key={i} x1={Math.cos(a) * 7} y1={Math.sin(a) * 7} x2={Math.cos(a) * 20} y2={Math.sin(a) * 20} />;
          })}
          <circle r={4} fill={CLAY} stroke="none" />
        </g>
      ) : (
        <text y={8} textAnchor="middle" fontFamily="var(--serif)" fontSize={24} fill={CLAY}>
          {emblem}
        </text>
      )}
    </g>
  );
}

function Meander({ y, width }: { y: number; width: number }) {
  return (
    <g>
      <rect x={0} y={y} width={width} height={BAND_TOP} fill="url(#meander)" />
    </g>
  );
}

export function Frieze({ ranks, block, caption = true }: { ranks: Rank[]; block: string; caption?: boolean }) {
  const width = 72 + STEP * ranks.length;
  const height = BAND_TOP * 2 + FIGURE_H + LABEL_H;
  const figureY = BAND_TOP + 118;
  return (
    <figure className="frieze" style={{ margin: 0 }}>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`A rank of ${ranks.length} shields, one per wallet, all buying in block ${block}`} style={{ display: 'block', width: '100%', height: 'auto' }}>
        <defs>
          <pattern id="meander" width={18} height={BAND_TOP} patternUnits="userSpaceOnUse">
            <rect width={18} height={BAND_TOP} fill={CLAY} />
            <path d="M 0 2.5 H 18 M 0 15.5 H 18" stroke={GLAZE} strokeWidth={1.4} />
            <path d="M 2 13 V 5.5 H 12 V 11 H 6.5 V 8.2 H 9.4" fill="none" stroke={GLAZE} strokeWidth={1.4} />
          </pattern>
        </defs>
        <rect width={width} height={height} rx={4} fill={CLAY} />
        <Meander y={0} width={width} />
        {/* ground line the rank stands on */}
        <rect x={0} y={figureY + 90} width={width} height={2.5} fill={GLAZE} />
        {ranks.map((r, i) => (
          <Soldier key={i} x={64 + STEP * i} y={figureY} emblem={GREEK[(i - 1 + GREEK.length) % GREEK.length]!} dev={i === 0} />
        ))}
        {ranks.map((r, i) => (
          <text key={`l${i}`} x={64 + STEP * i} y={figureY + 118} textAnchor="middle" fontFamily="var(--mono)" fontSize={ranks.length <= 4 ? 19 : 13} fill={GLAZE} style={{ fontVariantNumeric: 'tabular-nums' }}>
            {r.label} {r.pct.toFixed(2)}%
          </text>
        ))}
        <Meander y={height - BAND_TOP} width={width} />
      </svg>
      {caption && (
        <figcaption className="frieze-caption">
          <span className="stamp">blk {block}</span>
          <span className="note">{ranks.length} buys, one transaction, one block</span>
        </figcaption>
      )}
    </figure>
  );
}
