// Keys live only in this browser, encrypted with the user's password (PBKDF2 + AES-GCM).
// The same encrypted file is what "Download backup" saves.
import type { Address, Hex } from 'viem';

export type LaunchStatus = 'pending' | 'live' | 'failed';

export interface BundleWallet {
  address: Address;
  key: Hex;
  sig: Hex; // the wallet's permission for the dev wallet to sell / sweep it
}

export interface StoredLaunch {
  id: string;
  name: string;
  symbol: string;
  image: string;
  token?: Address;
  txHash?: Hex;
  block?: string;
  status: LaunchStatus;
  devBuy: string;
  eachBuy: string;
  createdAt: number;
  wallets: BundleWallet[];
}

export interface VaultData {
  dev: Hex;
  launches: StoredLaunch[];
}

interface Sealed {
  app: 'myrmidon';
  v: 1;
  salt: string;
  iv: string;
  data: string;
}

const STORAGE_KEY = 'myrmidon.vault.v1';
const ITERATIONS = 310_000;

const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(password: string, salt: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: salt as BufferSource, iterations: ITERATIONS, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
}

async function seal(data: VaultData, key: CryptoKey, salt: Uint8Array): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(data)));
  return { app: 'myrmidon', v: 1, salt: b64(salt), iv: b64(iv), data: b64(ct) };
}

export class Vault {
  private constructor(
    public data: VaultData,
    private key: CryptoKey,
    private salt: Uint8Array,
  ) {}

  static exists(): boolean {
    try {
      return !!localStorage.getItem(STORAGE_KEY);
    } catch {
      return false;
    }
  }

  static async create(password: string, dev: Hex): Promise<Vault> {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const v = new Vault({ dev, launches: [] }, await deriveKey(password, salt), salt);
    await v.save();
    return v;
  }

  static async unlock(password: string, raw?: string): Promise<Vault> {
    const text = raw ?? localStorage.getItem(STORAGE_KEY);
    if (!text) throw new Error('No wallet in this browser');
    let s: Sealed;
    try {
      s = JSON.parse(text) as Sealed;
    } catch {
      throw new Error("That file isn't a Myrmidon backup");
    }
    if (s.app !== 'myrmidon' || s.v !== 1) throw new Error("That file isn't a Myrmidon backup");
    const salt = unb64(s.salt);
    const key = await deriveKey(password, salt);
    let plain: ArrayBuffer;
    try {
      plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(s.iv) as BufferSource }, key, unb64(s.data) as BufferSource);
    } catch {
      throw new Error('Wrong password');
    }
    const v = new Vault(JSON.parse(new TextDecoder().decode(plain)) as VaultData, key, salt);
    if (raw) await v.save(); // restoring from a backup file
    return v;
  }

  static forget() {
    localStorage.removeItem(STORAGE_KEY);
  }

  async save(): Promise<void> {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(await seal(this.data, this.key, this.salt)));
  }

  async update(fn: (d: VaultData) => void): Promise<void> {
    fn(this.data);
    await this.save();
  }

  /** The encrypted vault as a file the user can keep. */
  backupBlob(): Blob {
    return new Blob([localStorage.getItem(STORAGE_KEY) ?? ''], { type: 'application/json' });
  }
}
