import { ArrowRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { KIT_ADDRESS } from '@core/deploy';
import { Frieze, type Rank } from './Frieze';
import { Logo, RankList, short } from './parts';

// Real numbers from a launch run on a fork of Elysium mainnet, 7 Nov 2026:
// a 0.5 HYPE dev buy and six wallets at 0.25 HYPE each.
const RANKS: Rank[] = [
  { label: 'Dev', pct: 1.16 },
  { label: 'W1', pct: 0.57 },
  { label: 'W2', pct: 0.56 },
  { label: 'W3', pct: 0.56 },
  { label: 'W4', pct: 0.55 },
  { label: 'W5', pct: 0.54 },
  { label: 'W6', pct: 0.54 },
];
const BLOCK = '2,068,213';
const ADDRS = ['0x358f…93f5', '0xcc55…6f3a', '0x220d…e1f4', '0x0ce6…f981', '0x48e7…2229', '0x48cb…005a', '0xc29c…2e20'];

function useNarrow() {
  const [narrow, setNarrow] = useState(() => window.matchMedia('(max-width: 720px)').matches);
  useEffect(() => {
    const m = window.matchMedia('(max-width: 720px)');
    const on = () => setNarrow(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return narrow;
}

const STEPS = [
  { n: 'I', title: 'Fund your dev wallet', body: 'Myrimdon makes a dev wallet in your browser. Send it HYPE on Elysium from MetaMask or Rabby in one click.' },
  { n: 'II', title: 'Line up your wallets', body: 'Name the token, set the dev buy, and choose up to 9 fresh wallets, 10 with your dev wallet, and how much each one buys.' },
  { n: 'III', title: 'See it before you sign', body: 'The whole launch runs against live Elysium state first, so you see the exact share each wallet will get.' },
  { n: 'IV', title: 'Launch, then sell your way', body: 'The token, the dev buy and every wallet buy land in one transaction. Later, sell 25, 50 or 100% from exactly the wallets you pick, or set take-profit steps.' },
];

const FACTS = [
  { k: 'Nobody gets in between', v: 'The launch and every wallet buy share one transaction, so no sniper can trade before your wallets.' },
  { k: 'You are the creator', v: 'Your dev wallet launches the token itself through EIP-7702 and receives 100% of creator fees.' },
  { k: 'Keys stay with you', v: 'Connect MetaMask or Rabby and sign once. That signature locks your Myrimdon wallets in this browser, with no password. Download the backup file and keep it safe.' },
  { k: 'Bundle wallets need no gas', v: 'Selling or collecting from selected wallets is one transaction paid by your dev wallet.' },
  { k: 'Open contract', v: `Every launch runs through one small contract at ${short(KIT_ADDRESS)}, deployed at a fixed address.` },
  { k: 'Price floors', v: 'Each buy and each sale has a 5% floor, so it reverts instead of filling at a bad price.' },
];

export function Landing() {
  const narrow = useNarrow();
  return (
    <div className="landing">
      <header className="nav">
        <a href="#/" aria-label="Myrimdon home">
          <Logo />
        </a>
        <nav className="nav-links">
          <a href="#how">How it works</a>
          <a href="#safety">Safety</a>
        </nav>
        <a className="btn btn-primary" href="#/app?connect">
          Connect
        </a>
      </header>

      <section className="hero">
        <div className="hero-text rise">
          <h1>Launch your token with ten wallets in the same block</h1>
          <p className="hero-sub">
            Pick one of eight Elysium launchpads. Your token, the dev buy and up to nine wallet buys land in one transaction, before anyone else can trade. Keys stay in your browser.
          </p>
          <div className="hero-actions">
            <a className="btn btn-primary btn-lg" href="#/app">
              Open app <ArrowRight size={16} strokeWidth={1.5} />
            </a>
            <a className="btn btn-secondary btn-lg" href="#how">
              How it works
            </a>
          </div>
        </div>
        <div className="hero-frieze rise-2">
          <Frieze ranks={narrow ? RANKS.slice(0, 4) : RANKS} block={BLOCK} />
        </div>
        <div className="hero-product rise-3" aria-label="Launch preview in the Myrimdon app">
          <div className="window">
            <div className="window-bar">
              <span className="dot" />
              <span className="dot" />
              <span className="dot" />
              <span className="mono muted" style={{ fontSize: 12, marginLeft: 8 }}>
                myrimdon / new launch
              </span>
            </div>
            <div className="window-body">
              <div className="window-head">
                <div>
                  <div className="secondary" style={{ fontSize: 13 }}>
                    Preview
                  </div>
                  <div style={{ fontSize: 22, lineHeight: '28px', fontWeight: 500 }}>
                    $FORK <span className="muted" style={{ fontWeight: 400 }}>Fork Test</span>
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div className="secondary" style={{ fontSize: 13 }}>
                    You hold
                  </div>
                  <div className="mono clay" style={{ fontSize: 22, lineHeight: '28px' }}>
                    4.47%
                  </div>
                </div>
              </div>
              <RankList
                rows={RANKS.slice(0, narrow ? 4 : 7).map((r, i) => ({ label: r.label, address: ADDRS[i]!, pct: r.pct }))}
                block={narrow ? undefined : BLOCK}
              />
            </div>
          </div>
        </div>
      </section>

      <section id="how" className="section">
        <h2>How a launch goes</h2>
        <ol className="steps">
          {STEPS.map((s) => (
            <li key={s.n}>
              <span className="step-n">{s.n}</span>
              <h3>{s.title}</h3>
              <p>{s.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section id="safety" className="section">
        <h2>What you can count on</h2>
        <dl className="facts">
          {FACTS.map((f) => (
            <div key={f.k}>
              <dt>{f.k}</dt>
              <dd>{f.v}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="section closing">
        <h2>Your rank is waiting</h2>
        <a className="btn btn-primary btn-lg" href="#/app">
          Open app <ArrowRight size={16} strokeWidth={1.5} />
        </a>
      </section>

      <footer className="footer">
        <Logo />
        <span className="muted" style={{ fontSize: 13 }}>
          Built for Elysium. Not financial advice, launch at your own risk
        </span>
      </footer>
    </div>
  );
}
