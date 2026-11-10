import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import './layout.css';
import { AppRoot } from './ui/App';
import { Landing } from './ui/Landing';

function Router() {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const on = () => setHash(window.location.hash);
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  if (hash.startsWith('#/app')) return <AppRoot />;
  return <Landing />;
}

const start = () =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <Router />
    </StrictMode>,
  );

// Local fork testing only: a stand-in browser wallet (see devWallet.ts). Never in a production build.
if (import.meta.env.DEV && import.meta.env.VITE_TEST_KEY) {
  void import('./devWallet').then((m) => {
    m.installDevWallet(import.meta.env.VITE_TEST_KEY as `0x${string}`);
    start();
  });
} else {
  start();
}
