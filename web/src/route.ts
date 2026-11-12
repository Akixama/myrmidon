// Page addresses: each part of the app has its own path (/tokens, /portfolio, ...), so links,
// reloads and the browser's back and forward buttons all work.
import { useEffect, useState } from 'react';
import { isAddress, type Address } from 'viem';

export type Page =
  | { name: 'new' }
  | { name: 'tokens' }
  | { name: 'portfolio' }
  | { name: 'token'; address: Address; quick?: string }
  | { name: 'traders' }
  | { name: 'trader'; address: Address }
  | { name: 'launches' }
  | { name: 'launch'; id: string }
  | { name: 'wallet' };

/** Paths that open the app (everything else is the landing page). */
const APP = /^\/(app|new|tokens|portfolio|traders|launches|wallet)(\/|$)/;
export const isAppPath = (path: string) => APP.test(path);

export function pathOf(p: Page): string {
  switch (p.name) {
    case 'token': return `/tokens/${p.address}${p.quick ? `?buy=${encodeURIComponent(p.quick)}` : ''}`;
    case 'trader': return `/traders/${p.address}`;
    case 'launch': return `/launches/${encodeURIComponent(p.id)}`;
    default: return `/${p.name}`;
  }
}

/** The page at a path, or null for /app (the app picks its start page). */
export function pageOf(path: string, search: string): Page | null {
  const [, a, b] = path.split('/');
  if (a === 'tokens' && b && isAddress(b)) {
    const quick = new URLSearchParams(search).get('buy') ?? undefined;
    return { name: 'token', address: b as Address, quick };
  }
  if (a === 'traders' && b && isAddress(b)) return { name: 'trader', address: b as Address };
  if (a === 'launches' && b) return { name: 'launch', id: decodeURIComponent(b) };
  if (a === 'new' || a === 'tokens' || a === 'portfolio' || a === 'traders' || a === 'launches' || a === 'wallet') return { name: a };
  return null;
}

export function go(path: string, replace = false) {
  if (replace) window.history.replaceState(null, '', path);
  else if (path !== window.location.pathname + window.location.search) window.history.pushState(null, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
  if (!replace) window.scrollTo(0, 0);
}

export function useLocation() {
  const read = () => ({ path: window.location.pathname, search: window.location.search });
  const [loc, setLoc] = useState(read);
  useEffect(() => {
    const on = () => setLoc(read());
    window.addEventListener('popstate', on);
    return () => window.removeEventListener('popstate', on);
  }, []);
  return loc;
}

/** Old links (#/app, #/app?connect) move to their path. */
export function upgradeHashLink() {
  const h = window.location.hash;
  if (h.startsWith('#/app')) window.history.replaceState(null, '', `/app${h.slice(5)}`);
  else if (h === '#/' || h === '#') window.history.replaceState(null, '', '/');
}
