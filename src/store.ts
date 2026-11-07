import postgres from 'postgres';
import type { Address, Hex } from 'viem';
import type { Sealed } from './crypto.js';

export interface UserRow {
  telegramId: bigint;
  address: Address;
  key: Sealed;
}

export type LaunchStatus = 'pending' | 'live' | 'failed';

export interface LaunchRow {
  id: number;
  telegramId: bigint;
  name: string;
  symbol: string;
  token: Address | null;
  txHash: Hex | null;
  status: LaunchStatus;
  devBuy: string; // wei
  eachBuy: string; // wei
  createdAt: Date;
}

export interface BundleRow {
  launchId: number;
  idx: number;
  address: Address;
  key: Sealed;
  sig: Hex; // the wallet's permission for the dev wallet to sell / sweep it
}

export interface Store {
  init(): Promise<void>;
  getUser(telegramId: bigint): Promise<UserRow | null>;
  addUser(u: UserRow): Promise<void>;
  createLaunch(l: Omit<LaunchRow, 'id' | 'token' | 'txHash' | 'status' | 'createdAt'>, wallets: Omit<BundleRow, 'launchId'>[]): Promise<number>;
  updateLaunch(id: number, patch: Partial<Pick<LaunchRow, 'token' | 'txHash' | 'status'>>): Promise<void>;
  launches(telegramId: bigint): Promise<LaunchRow[]>;
  launch(id: number): Promise<LaunchRow | null>;
  bundle(launchId: number): Promise<BundleRow[]>;
}

const SQL_INIT = `
create table if not exists kit_users (
  telegram_id bigint primary key,
  address text not null unique,
  enc bytea not null, iv bytea not null, tag bytea not null,
  created_at timestamptz not null default now()
);
create table if not exists kit_launches (
  id serial primary key,
  telegram_id bigint not null references kit_users(telegram_id),
  name text not null, symbol text not null,
  token text, tx_hash text,
  status text not null default 'pending',
  dev_buy text not null, each_buy text not null,
  created_at timestamptz not null default now()
);
create index if not exists kit_launches_user on kit_launches(telegram_id, id desc);
create table if not exists kit_bundle_wallets (
  launch_id int not null references kit_launches(id),
  idx int not null,
  address text not null unique,
  enc bytea not null, iv bytea not null, tag bytea not null,
  sig text not null,
  primary key (launch_id, idx)
);`;

type Row = Record<string, unknown>;
const toLaunch = (r: Row): LaunchRow => ({
  id: Number(r.id),
  telegramId: BigInt(r.telegram_id as string),
  name: r.name as string,
  symbol: r.symbol as string,
  token: (r.token as Address) ?? null,
  txHash: (r.tx_hash as Hex) ?? null,
  status: r.status as LaunchStatus,
  devBuy: r.dev_buy as string,
  eachBuy: r.each_buy as string,
  createdAt: new Date(r.created_at as string),
});

export class PgStore implements Store {
  private sql;
  constructor(url: string) {
    // prepare: false works with Supabase's pooler.
    this.sql = postgres(url, { max: 3, prepare: false, idle_timeout: 30, types: { bigint: postgres.BigInt } });
  }
  async init() {
    await this.sql.unsafe(SQL_INIT);
  }
  async getUser(telegramId: bigint) {
    const [r] = await this.sql`select * from kit_users where telegram_id = ${telegramId}`;
    return r ? { telegramId, address: r.address as Address, key: { enc: r.enc, iv: r.iv, tag: r.tag } } : null;
  }
  async addUser(u: UserRow) {
    await this.sql`insert into kit_users (telegram_id, address, enc, iv, tag) values (${u.telegramId}, ${u.address}, ${u.key.enc}, ${u.key.iv}, ${u.key.tag}) on conflict do nothing`;
  }
  async createLaunch(l: Omit<LaunchRow, 'id' | 'token' | 'txHash' | 'status' | 'createdAt'>, wallets: Omit<BundleRow, 'launchId'>[]) {
    return this.sql.begin(async (tx) => {
      const [r] = await tx`insert into kit_launches (telegram_id, name, symbol, dev_buy, each_buy) values (${l.telegramId}, ${l.name}, ${l.symbol}, ${l.devBuy}, ${l.eachBuy}) returning id`;
      const id = Number(r!.id);
      for (const w of wallets) {
        await tx`insert into kit_bundle_wallets (launch_id, idx, address, enc, iv, tag, sig) values (${id}, ${w.idx}, ${w.address}, ${w.key.enc}, ${w.key.iv}, ${w.key.tag}, ${w.sig})`;
      }
      return id;
    });
  }
  async updateLaunch(id: number, p: Partial<Pick<LaunchRow, 'token' | 'txHash' | 'status'>>) {
    if (p.token !== undefined) await this.sql`update kit_launches set token = ${p.token} where id = ${id}`;
    if (p.txHash !== undefined) await this.sql`update kit_launches set tx_hash = ${p.txHash} where id = ${id}`;
    if (p.status !== undefined) await this.sql`update kit_launches set status = ${p.status} where id = ${id}`;
  }
  async launches(telegramId: bigint) {
    return (await this.sql`select * from kit_launches where telegram_id = ${telegramId} order by id desc limit 20`).map(toLaunch);
  }
  async launch(id: number) {
    const [r] = await this.sql`select * from kit_launches where id = ${id}`;
    return r ? toLaunch(r) : null;
  }
  async bundle(launchId: number) {
    const rows = await this.sql`select * from kit_bundle_wallets where launch_id = ${launchId} order by idx`;
    return rows.map((r) => ({ launchId, idx: Number(r.idx), address: r.address as Address, key: { enc: r.enc, iv: r.iv, tag: r.tag }, sig: r.sig as Hex }));
  }
}

/** For trying the bot locally without a database. Everything is lost on restart. */
export class MemoryStore implements Store {
  private users = new Map<bigint, UserRow>();
  private ls: LaunchRow[] = [];
  private bs: BundleRow[] = [];
  async init() {}
  async getUser(id: bigint) {
    return this.users.get(id) ?? null;
  }
  async addUser(u: UserRow) {
    if (!this.users.has(u.telegramId)) this.users.set(u.telegramId, u);
  }
  async createLaunch(l: Omit<LaunchRow, 'id' | 'token' | 'txHash' | 'status' | 'createdAt'>, wallets: Omit<BundleRow, 'launchId'>[]) {
    const id = this.ls.length + 1;
    this.ls.push({ ...l, id, token: null, txHash: null, status: 'pending', createdAt: new Date() });
    for (const w of wallets) this.bs.push({ ...w, launchId: id });
    return id;
  }
  async updateLaunch(id: number, p: Partial<Pick<LaunchRow, 'token' | 'txHash' | 'status'>>) {
    const l = this.ls.find((x) => x.id === id);
    if (l) Object.assign(l, p);
  }
  async launches(telegramId: bigint) {
    return this.ls.filter((l) => l.telegramId === telegramId).reverse().slice(0, 20);
  }
  async launch(id: number) {
    return this.ls.find((l) => l.id === id) ?? null;
  }
  async bundle(launchId: number) {
    return this.bs.filter((b) => b.launchId === launchId).sort((a, b) => a.idx - b.idx);
  }
}
