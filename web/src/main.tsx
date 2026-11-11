import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import './layout.css';
import { AppRoot } from './ui/App';
import { Landing } from './ui/Landing';
import { go, isAppPath, upgradeHashLink, useLocation } from './route';

upgradeHashLink();

function Router() {
  const { path } = useLocation();
  // Links inside the site change the page without reloading it (the wallet stays unlocked).
  useEffect(() => {
    const on = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.('a');
      const href = a?.getAttribute('href');
      if (!a || !href || !href.startsWith('/') || href.startsWith('//') || a.target || a.hasAttribute('download')) return;
      e.preventDefault();
      go(href);
    };
    document.addEventListener('click', on);
    return () => document.removeEventListener('click', on);
  }, []);
  if (isAppPath(path)) return <AppRoot />;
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
