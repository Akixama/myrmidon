// Keys live only in this browser, encrypted with the user's password (PBKDF2 + AES-GCM).
// The same encrypted file is what "Download backup" saves.
import type { Address, Hex } from 'viem';
import { privateKeyToAddress } from 'viem/accounts';
import type { LaunchpadId } from '@core/launchpad';

const addr = (key: Hex) => privateKeyToAddress(key);

export type LaunchStatus = 'pending' | 'live' | 'failed';

export interface TakeProfitOrder {
  id: string;
  launchId: string;
  walletIndex: number; // -1 = creator; otherwise bundle wallet index
  targetMarketCapUsd: number;
  percent: number; // share of the wallet's balance when the order was made
  tokenAmount: string;
  status: 'armed' | 'sending' | 'filled' | 'review' | 'failed';
  createdAt: number;
  txHash?: Hex;
  error?: string;
}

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
  launchpad?: LaunchpadId; // older launches used Montra
  buyFeeBps?: number;
  sellFeeBps?: number;
  token?: Address;
  txHash?: Hex;
  block?: string;
  status: LaunchStatus;
  archived?: boolean;
  devBuy: string;
  eachBuy: string;
  buyMode?: 'bundle' | 'separate';
  separateBuyHashes?: (Hex | null)[];
  separateBuyBlocks?: (string | null)[]; // block each separate buy landed in
  separateBuyFailed?: number[];
  separateBuyErrors?: (string | null)[];
  createdAt: number;
  wallets: BundleWallet[];
  dev?: Address; // the dev wallet that launched it (older launches: the first wallet)
}

/** A wallet the user keeps here: made by Myrimdon or imported by private key. */
export interface SavedWallet {
  address: Address;
  key: Hex;
  label: string;
  imported: boolean;
  createdAt: number;
}

export interface VaultData {
  dev: Hex; // key of the active dev wallet
  wallets: SavedWallet[];
  launches: StoredLaunch[];
  takeProfits?: TakeProfitOrder[];
}

/** Fills in fields that older vaults don't have. */
function migrate(d: VaultData, devAddress: (key: Hex) => Address): VaultData {
  d.takeProfits ??= [];
  // A reload during submission must never silently repeat a sale.
  for (const order of d.takeProfits) if (order.status === 'sending') order.status = 'review';
  if (!d.wallets) d.wallets = [{ address: devAddress(d.dev), key: d.dev, label: 'Wallet 1', imported: false, createdAt: Date.now() }];
  for (const l of d.launches) l.dev ??= d.wallets[0]!.address;
  for (const w of d.wallets) if (w.label === 'Dev wallet') w.label = 'Wallet 1';
  return d;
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
    const v = new Vault(migrate({ dev, launches: [] } as unknown as VaultData, addr), await deriveKey(password, salt), salt);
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
      throw new Error("That file isn't a Myrimdon backup");
    }
    if (s.app !== 'myrmidon' || s.v !== 1) throw new Error("That file isn't a Myrimdon backup");
    const salt = unb64(s.salt);
    const key = await deriveKey(password, salt);
    let plain: ArrayBuffer;
    try {
      plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(s.iv) as BufferSource }, key, unb64(s.data) as BufferSource);
    } catch {
      throw new Error('Wrong password');
    }
    const v = new Vault(migrate(JSON.parse(new TextDecoder().decode(plain)) as VaultData, addr), key, salt);
    if (raw) await v.save(); // restoring from a backup file
    return v;
  }

  static forget() {
    localStorage.removeItem(STORAGE_KEY);
  }

  async save(): Promise<void> {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(await seal(this.data, this.key, this.salt)));
  }

  /** Refresh encrypted data before taking over monitoring from another tab. */
  async refresh(): Promise<void> {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) throw new Error('Wallet storage is missing');
    const sealed = JSON.parse(raw) as Sealed;
    if (sealed.salt !== b64(this.salt)) throw new Error('Wallet storage changed. Lock and unlock again');
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(sealed.iv) as BufferSource }, this.key, unb64(sealed.data) as BufferSource);
    this.data = migrate(JSON.parse(new TextDecoder().decode(plain)) as VaultData, addr);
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
