// Keys live only in this browser, locked with a key made from the user's own wallet
// signature (see unlockMessage). The same locked file is what "Download backup" saves.
import { hexToBytes, type Address, type Hex } from 'viem';
import { privateKeyToAddress } from 'viem/accounts';
import type { LaunchpadId } from '@core/launchpad';
import type { Pool } from '@core/kit';

const addr = (key: Hex) => privateKeyToAddress(key);

export type LaunchStatus = 'pending' | 'live' | 'failed';

export interface TakeProfitOrder {
  id: string;
  launchId: string;
  walletIndex: number; // -1 = creator; otherwise bundle wallet index
  targetMarketCapUsd: number;
  percent: number; // share of the wallet's balance when the order was made
  direction?: 'up' | 'down'; // down = stop-loss: sell when the market cap falls to the target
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
  walletBuys?: string[]; // each bundle wallet's buy in wei, in wallet order (launches since Nov 2026)
  buyMode?: 'bundle' | 'separate';
  separateBuyHashes?: (Hex | null)[];
  separateBuyBlocks?: (string | null)[]; // block each separate buy landed in
  separateBuyFailed?: number[];
  separateBuyErrors?: (string | null)[];
  buyTxHashes?: Hex[]; // every wallet buy, including the connected wallet
  buyTxWallets?: Address[];
  buyPending?: number[]; // wallet positions awaiting a receipt
  createdAt: number;
  wallets: BundleWallet[];
  dev?: Address; // the dev wallet that launched it (older launches: the first wallet)
  bought?: boolean; // a coin bought on the Tokens page, not launched here
  pool?: Pool; // the HYPE pool it was bought through (launches use their launchpad's pool)
  venue?: string; // where it was launched, as Agora names it
  route?: 'pool' | 'agora'; // agora: bought and sold through Agora's route (other launchpads' pools)
  ownWallet?: boolean; // your connected wallet bought some too (it sells it from your wallet)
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

// Two ways a vault can be locked:
//   v2 "wallet": the AES key comes from the user's signature over a fixed message
//                (HKDF-SHA256). One vault per connected account. This is the normal way.
//   v1 "password": the original PBKDF2 password vault. Only ever opened once, to move
//                its wallets into a v2 vault, or to restore an old backup file.
interface SealedPassword {
  app: 'myrmidon';
  v: 1;
  salt: string;
  iv: string;
  data: string;
}

interface SealedWallet {
  app: 'myrmidon';
  v: 2;
  kind: 'wallet';
  account: Address;
  salt: string;
  iv: string;
  data: string;
}

type Sealed = SealedPassword | SealedWallet;

const LEGACY_KEY = 'myrmidon.vault.v1';
const walletStorageKey = (account: Address) => `myrmidon.vault.v2.${account.toLowerCase()}`;
const ITERATIONS = 310_000;

const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

/** The message the connected wallet signs. Its signature is the key to this account's wallets. */
export function unlockMessage(account: Address): string {
  return [
    'Myrimdon wallet unlock',
    '',
    'Signing this unlocks the Myrimdon wallets saved in this browser for this account.',
    'Only sign it on myrimdon.com. It sends no transaction and costs nothing.',
    '',
    `Account: ${account}`,
    'Version: 1',
  ].join('\n');
}

async function keyFromPassword(password: string, salt: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: salt as BufferSource, iterations: ITERATIONS, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
}

async function keyFromSignature(signature: Hex, salt: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', hexToBytes(signature) as BufferSource, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: salt as BufferSource, info: new TextEncoder().encode('myrimdon-vault-v2') },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

function parse(text: string): Sealed {
  let s: Sealed;
  try {
    s = JSON.parse(text) as Sealed;
  } catch {
    throw new Error("That file isn't a Myrimdon backup");
  }
  if (s?.app !== 'myrmidon' || (s.v !== 1 && s.v !== 2)) throw new Error("That file isn't a Myrimdon backup");
  return s;
}

async function open(s: Sealed, key: CryptoKey, wrong: string): Promise<VaultData> {
  let plain: ArrayBuffer;
  try {
    plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(s.iv) as BufferSource }, key, unb64(s.data) as BufferSource);
  } catch {
    throw new Error(wrong);
  }
  return migrate(JSON.parse(new TextDecoder().decode(plain)) as VaultData, addr);
}

export type BackupKind = { kind: 'password' } | { kind: 'wallet'; account: Address };

export class Vault {
  private constructor(
    public data: VaultData,
    private key: CryptoKey,
    private salt: Uint8Array,
    /** The connected wallet account this vault is locked to. */
    readonly account: Address,
  ) {}

  private get storageKey() {
    return walletStorageKey(this.account);
  }

  /** True when this browser still has a password-locked vault from before wallet unlock. */
  static legacyExists(): boolean {
    return !!read(LEGACY_KEY);
  }

  static existsFor(account: Address): boolean {
    return !!read(walletStorageKey(account));
  }

  /** Wallet sets in this browser that aren't this account's: the old password vault and other accounts. */
  static othersThan(account: Address): { legacy: boolean; accounts: Address[] } {
    const accounts: Address[] = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i) ?? '';
        if (k.startsWith('myrmidon.vault.v2.') && k !== walletStorageKey(account)) accounts.push(k.slice('myrmidon.vault.v2.'.length) as Address);
      }
    } catch {
      /* storage unavailable */
    }
    return { legacy: Vault.legacyExists(), accounts };
  }

  /** Permanently deletes every wallet set in this browser except this account's. */
  static deleteOthers(account: Address): void {
    const { accounts } = Vault.othersThan(account);
    localStorage.removeItem(LEGACY_KEY);
    for (const a of accounts) localStorage.removeItem(walletStorageKey(a));
  }

  static backupKind(text: string): BackupKind {
    const s = parse(text);
    return s.v === 2 ? { kind: 'wallet', account: s.account } : { kind: 'password' };
  }

  /** A brand new set of wallets for this account. */
  static async create(account: Address, signature: Hex, dev: Hex): Promise<Vault> {
    return Vault.lockToWallet(account, signature, migrate({ dev, launches: [] } as unknown as VaultData, addr));
  }

  /** Locks the given wallets to this account and saves them. */
  static async lockToWallet(account: Address, signature: Hex, data: VaultData): Promise<Vault> {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const v = new Vault(data, await keyFromSignature(signature, salt), salt, account);
    await v.save();
    return v;
  }

  /** Opens this account's wallets, from this browser or from a backup file. */
  static async unlock(account: Address, signature: Hex, raw?: string): Promise<Vault> {
    const text = raw ?? read(walletStorageKey(account));
    if (!text) throw new Error('No Myrimdon wallets for this account in this browser');
    const s = parse(text);
    if (s.v !== 2) throw new Error('This backup is locked with a password');
    if (s.account.toLowerCase() !== account.toLowerCase()) throw new Error(`This backup belongs to ${s.account.slice(0, 6)}…${s.account.slice(-4)}. Connect that account`);
    const salt = unb64(s.salt);
    const key = await keyFromSignature(signature, salt);
    const data = await open(s, key, "This signature didn't unlock the wallets. Your wallet may sign differently each time");
    const v = new Vault(data, key, salt, account);
    if (raw) await v.save(); // restoring from a backup file
    return v;
  }

  /** Reopens this account's wallets with a key held from an earlier unlock (engine/session.ts). */
  static async resume(account: Address, key: CryptoKey): Promise<Vault> {
    const text = read(walletStorageKey(account));
    if (!text) throw new Error('No Myrimdon wallets for this account in this browser');
    const s = parse(text);
    if (s.v !== 2 || s.account.toLowerCase() !== account.toLowerCase()) throw new Error('These wallets belong to another account');
    const salt = unb64(s.salt);
    return new Vault(await open(s, key, 'The held session no longer opens these wallets'), key, salt, account);
  }

  /** The vault's key, for holding the session. It can't be exported: only kept and reused. */
  get sessionKey(): CryptoKey {
    return this.key;
  }

  /** Reads an old password vault (this browser's, or an old backup file) so it can be moved. */
  static async openWithPassword(password: string, raw?: string): Promise<VaultData> {
    const text = raw ?? read(LEGACY_KEY);
    if (!text) throw new Error('No password wallets in this browser');
    const s = parse(text);
    if (s.v !== 1) throw new Error("This backup isn't locked with a password");
    return open(s, await keyFromPassword(password, unb64(s.salt)), 'Wrong password');
  }

  async save(): Promise<void> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, this.key, new TextEncoder().encode(JSON.stringify(this.data)));
    const sealed: SealedWallet = { app: 'myrmidon', v: 2, kind: 'wallet', account: this.account, salt: b64(this.salt), iv: b64(iv), data: b64(ct) };
    localStorage.setItem(this.storageKey, JSON.stringify(sealed));
  }

  /** Refresh encrypted data before taking over monitoring from another tab. */
  async refresh(): Promise<void> {
    const raw = read(this.storageKey);
    if (!raw) throw new Error('Wallet storage is missing');
    const sealed = parse(raw);
    if (sealed.salt !== b64(this.salt)) throw new Error('Wallet storage changed. Disconnect and connect again');
    this.data = await open(sealed, this.key, 'Wallet storage changed. Disconnect and connect again');
  }

  async update(fn: (d: VaultData) => void): Promise<void> {
    fn(this.data);
    await this.save();
  }

  /** The locked vault as a file the user can keep. Restoring it needs the same wallet account. */
  backupBlob(): Blob {
    return new Blob([read(this.storageKey) ?? ''], { type: 'application/json' });
  }
}
