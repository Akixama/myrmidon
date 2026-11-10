// Stay unlocked for a while after leaving the app (back button, the landing page, a reload).
// The vault's AES key is a non-extractable CryptoKey: IndexedDB can keep it, but no script can
// read its bytes. It only reopens the vault for the same connected account, and expires
// SESSION_MS after the app was last open. Disconnect clears it at once.
import type { Address } from 'viem';

export const SESSION_MS = 15 * 60_000;
const DB = 'myrimdon';
const STORE = 'session';
const ID = 'current';

export interface Held {
  account: Address;
  key: CryptoKey;
  until: number;
}

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  try {
    return await new Promise<T>((resolve, reject) => {
      const r = fn(d.transaction(STORE, mode).objectStore(STORE));
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  } finally {
    d.close();
  }
}

export async function holdSession(account: Address, key: CryptoKey): Promise<void> {
  try {
    await tx('readwrite', (s) => s.put({ account, key, until: Date.now() + SESSION_MS } satisfies Held, ID));
  } catch {
    /* private mode or storage blocked: the app just asks again next time */
  }
}

/** The held session, if it hasn't expired. */
export async function heldSession(): Promise<Held | null> {
  try {
    const h = (await tx('readonly', (s) => s.get(ID))) as Held | undefined;
    if (!h || h.until < Date.now() || !(h.key instanceof CryptoKey)) {
      if (h) await clearSession();
      return null;
    }
    return h;
  } catch {
    return null;
  }
}

export async function clearSession(): Promise<void> {
  try {
    await tx('readwrite', (s) => s.delete(ID));
  } catch {
    /* nothing held */
  }
}
