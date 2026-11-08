import {
  decodeAbiParameters,
  decodeEventLog,
  decodeFunctionResult,
  encodeFunctionData,
  parseAbi,
  parseAbiItem,
  parseAbiParameters,
  parseEther,
  type Address,
  type Hex,
  type PrivateKeyAccount,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { bundleAuthorizations, client, elysium, ensureKitDeployed, sendAsKit, walletFor } from './chain.js';
import { config } from './config.js';
import { bundleAad, devAad, open, parseMasterKey, seal } from './crypto.js';
import { deadlineIn, encodeExecute, encodeKitLaunch, encodeSellAll, encodeSweepFor, kitAbi, kitCode, signController, type LaunchPlan, type SellLeg } from './kit.js';
import { MAIN_LAUNCHPAD, encodeLaunch, newSalt, type TokenInfo } from './launchpad.js';
import type { LaunchRow, Store } from './store.js';

const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function totalSupply() view returns (uint256)']);
const initializeEvent = parseAbiItem('event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)');
const BIG = parseEther('1000000');
// Gas the launch uses (measured on mainnet): about 1.06M for the launch plus 100k per wallet.
const launchGas = (n: number) => 1_300_000n + 130_000n * BigInt(n);

export interface Draft extends TokenInfo {
  devBuy: bigint;
  wallets: number;
  eachBuy: bigint;
}

export interface Preview {
  token: Address;
  devPct: number;
  eachPct: number[];
  totalPct: number;
  spend: bigint; // dev buy + all wallet buys
  fee: bigint;
  gasCost: bigint;
  balance: bigint;
  enough: boolean;
  bundle: PrivateKeyAccount[];
  minOuts: bigint[];
  launchData: Hex;
}

export interface Holding {
  address: Address;
  label: string;
  tokens: bigint;
  pct: number;
}

export interface LaunchStatusView {
  launch: LaunchRow;
  holdings: Holding[];
  totalPct: number;
  sellAllQuote: bigint | null; // HYPE from selling everything now; null when it can't be quoted
}

const pctOf = (x: bigint, supply: bigint) => (supply === 0n ? 0 : Number((x * 1_000_000n) / supply) / 10_000);
const num = (h: Hex) => decodeAbiParameters(parseAbiParameters('uint256'), h)[0] as bigint;
const minus = (x: bigint, bps: number) => (x * BigInt(10_000 - bps)) / 10_000n;

export class Kit {
  private master: Buffer;
  private busy = new Set<bigint>();

  constructor(readonly store: Store) {
    this.master = parseMasterKey(config.MASTER_KEY);
  }

  // ---- wallets ----

  async devWallet(telegramId: bigint): Promise<PrivateKeyAccount> {
    let u = await this.store.getUser(telegramId);
    if (!u) {
      const pk = generatePrivateKey();
      const address = privateKeyToAccount(pk).address;
      await this.store.addUser({ telegramId, address, key: seal(pk, this.master, devAad(telegramId, address)) });
      u = await this.store.getUser(telegramId);
    }
    return privateKeyToAccount(open(u!.key, this.master, devAad(telegramId, u!.address)));
  }

  async exportDevKey(telegramId: bigint): Promise<Hex> {
    const u = await this.store.getUser(telegramId);
    if (!u) throw new Error('No wallet yet');
    return open(u.key, this.master, devAad(telegramId, u.address));
  }

  async bundleAccounts(launch: LaunchRow): Promise<{ account: PrivateKeyAccount; sig: Hex }[]> {
    const rows = await this.store.bundle(launch.id);
    return rows.map((r) => ({ account: privateKeyToAccount(open(r.key, this.master, bundleAad(launch.telegramId, r.address))), sig: r.sig }));
  }

  balance(address: Address) {
    return client.getBalance({ address });
  }

  feeFor(spend: bigint): bigint {
    return config.feeWallet ? (spend * BigInt(config.FEE_BPS)) / 10_000n : 0n;
  }

  // ---- launch ----

  /** Simulates the launch on live mainnet state (no money spent) and shows what each wallet would get. */
  async preview(telegramId: bigint, d: Draft): Promise<Preview> {
    if (!Number.isInteger(d.wallets) || d.wallets < 1 || d.wallets > config.MAX_WALLETS) throw new Error(`Use 1 to ${config.MAX_WALLETS} bundle wallets`);
    const dev = await this.devWallet(telegramId);
    const bundle = Array.from({ length: d.wallets }, () => newAccount());
    const spend = d.devBuy + d.eachBuy * BigInt(d.wallets);
    const fee = this.feeFor(spend);
    const salt = newSalt(d.symbol);
    const plan = this.plan(dev.address, encodeLaunch(d, d.devBuy, 0n, dev.address, salt), d, bundle.map((b) => b.address), bundle.map(() => 0n), fee);

    // Launch, then read every balance, inside one simulated call.
    const tokenRes = await this.simulate(dev.address, encodeKitLaunch(plan));
    const token = decodeAbiParameters(parseAbiParameters('address'), tokenRes)[0] as Address;
    const holders = [dev.address, ...bundle.map((b) => b.address)];
    const calls = [
      { target: dev.address, value: 0n, data: encodeKitLaunch(plan) },
      ...holders.map((h) => ({ target: token, value: 0n, data: encodeFunctionData({ abi: erc20, functionName: 'balanceOf', args: [h] }) })),
      { target: token, value: 0n, data: encodeFunctionData({ abi: erc20, functionName: 'totalSupply' }) },
    ];
    const rets = decodeFunctionResult({ abi: kitAbi, functionName: 'execute', data: await this.simulate(dev.address, encodeExecute(calls)) }) as Hex[];
    const bals = rets.slice(1, 1 + holders.length).map(num);
    const supply = num(rets[1 + holders.length]!);

    const [balance, fees] = await Promise.all([this.balance(dev.address), client.estimateFeesPerGas()]);
    const gasCost = launchGas(d.wallets) * fees.maxFeePerGas!;
    return {
      token,
      devPct: pctOf(bals[0]!, supply),
      eachPct: bals.slice(1).map((b) => pctOf(b, supply)),
      totalPct: pctOf(bals.reduce((a, b) => a + b, 0n), supply),
      spend,
      fee,
      gasCost,
      balance,
      enough: balance >= spend + fee + gasCost,
      bundle,
      minOuts: bals.slice(1).map((b) => minus(b, config.SLIPPAGE_BPS)),
      // Same salt, so the same token address; now with a floor on the dev buy too.
      launchData: encodeLaunch(d, d.devBuy, d.devBuy > 0n ? minus(bals[0]!, config.SLIPPAGE_BPS) : 0n, dev.address, salt),
    };
  }

  /** Saves the bundle wallets first, then sends the launch. Returns the saved launch. */
  async launch(telegramId: bigint, d: Draft, p: Preview): Promise<LaunchRow> {
    return this.exclusive(telegramId, async () => {
      const dev = await this.devWallet(telegramId);
      const wallets = await Promise.all(
        p.bundle.map(async (b, idx) => ({
          idx,
          address: b.address,
          key: seal(await exportKey(b), this.master, bundleAad(telegramId, b.address)),
          sig: await signController(b, dev.address, elysium.id),
        })),
      );
      const id = await this.store.createLaunch({ telegramId, name: d.name, symbol: d.symbol, devBuy: d.devBuy.toString(), eachBuy: d.eachBuy.toString() }, wallets);
      try {
        await ensureKitDeployed(dev);
        const plan = this.plan(dev.address, p.launchData, d, p.bundle.map((b) => b.address), p.minOuts, p.fee);
        const hash = await sendAsKit(dev, encodeKitLaunch(plan));
        await this.store.updateLaunch(id, { txHash: hash });
        const r = await client.waitForTransactionReceipt({ hash, timeout: 90_000 });
        if (r.status !== 'success') {
          await this.store.updateLaunch(id, { status: 'failed' });
        } else {
          const token = tokenFromReceipt(r.logs) ?? p.token;
          await this.store.updateLaunch(id, { status: 'live', token });
        }
      } catch (err) {
        const l = await this.store.launch(id);
        if (!l?.txHash) await this.store.updateLaunch(id, { status: 'failed' });
        throw err;
      }
      return (await this.store.launch(id))!;
    });
  }

  private plan(devAddress: Address, data: Hex, d: Draft, wallets: Address[], minOuts: bigint[], fee: bigint): LaunchPlan {
    return {
      factory: MAIN_LAUNCHPAD.factory,
      data,
      devBuy: d.devBuy,
      pool: MAIN_LAUNCHPAD.pool,
      wallets,
      amounts: wallets.map(() => d.eachBuy),
      minOuts,
      feeTo: config.feeWallet ?? devAddress,
      fee,
      deadline: deadlineIn(900),
    };
  }

  // ---- after launch ----

  async status(launch: LaunchRow): Promise<LaunchStatusView> {
    if (!launch.token) return { launch, holdings: [], totalPct: 0, sellAllQuote: null };
    const token = launch.token;
    const dev = await this.devWallet(launch.telegramId);
    const bundle = await this.bundleAccounts(launch);
    const addrs = [dev.address, ...bundle.map((b) => b.account.address)];
    const [supply, ...bals] = await Promise.all([
      client.readContract({ address: token, abi: erc20, functionName: 'totalSupply' }),
      ...addrs.map((a) => client.readContract({ address: token, abi: erc20, functionName: 'balanceOf', args: [a] })),
    ]);
    const holdings = addrs.map((address, i) => ({ address, label: i === 0 ? 'Dev wallet' : `Wallet ${i}`, tokens: bals[i]!, pct: pctOf(bals[i]!, supply) }));
    let sellAllQuote: bigint | null = null;
    try {
      sellAllQuote = await this.quoteSell(launch, 100);
    } catch {
      sellAllQuote = null;
    }
    return { launch, holdings, totalPct: pctOf(bals.reduce((a, b) => a + b, 0n), supply), sellAllQuote };
  }

  /**
   * HYPE the dev wallet would receive from selling `pct`% of the chosen wallets now.
   * @param walletIndices - optional filter: -1 = dev wallet, 0..N-1 = bundle wallets. Omit for all.
   */
  async quoteSell(launch: LaunchRow, pct: number, walletIndices?: number[]): Promise<bigint> {
    const { dev, legs, bundle } = await this.sellLegs(launch, pct, 0n, walletIndices);
    if (!legs.length) return 0n;
    const data = encodeSellAll(launch.token!, MAIN_LAUNCHPAD.pool, legs, dev.address, 0n, deadlineIn(600));
    return num(await this.simulate(dev.address, data, bundle.map((b) => b.account.address)));
  }

  /**
   * Sells `pct`% of the tokens in the chosen wallets, in one transaction.
   * @param walletIndices - optional filter: -1 = dev wallet, 0..N-1 = bundle wallets. Omit for all.
   */
  async sell(launch: LaunchRow, pct: number, walletIndices?: number[]): Promise<{ hash: Hex; received: bigint }> {
    return this.exclusive(launch.telegramId, async () => {
      const quote = await this.quoteSell(launch, pct, walletIndices);
      if (quote === 0n) throw new Error('Nothing to sell from the selected wallets');
      const { dev, legs, bundle } = await this.sellLegs(launch, pct, 0n, walletIndices);
      const active = bundle.filter((b) => legs.some((l) => l.wallet === b.account.address));
      const auths = await bundleAuthorizations(active.map((b) => b.account));
      const before = await this.balance(dev.address);
      const data = encodeSellAll(launch.token!, MAIN_LAUNCHPAD.pool, legs, dev.address, minus(quote, config.SLIPPAGE_BPS), deadlineIn(600));
      const hash = await sendAsKit(dev, data, auths);
      const r = await client.waitForTransactionReceipt({ hash, timeout: 90_000 });
      if (r.status !== 'success') throw new Error('The sale did not go through (price moved or pool changed). Nothing was sold.');
      const after = await this.balance(dev.address);
      return { hash, received: after - before + r.gasUsed * r.effectiveGasPrice };
    });
  }

  /** Moves every bundle wallet's tokens (and any HYPE) back to the dev wallet. */
  async collect(launch: LaunchRow): Promise<Hex> {
    return this.exclusive(launch.telegramId, async () => {
      const dev = await this.devWallet(launch.telegramId);
      const bundle = await this.bundleAccounts(launch);
      const calls: { target: Address; value: bigint; data: Hex }[] = [];
      const used: PrivateKeyAccount[] = [];
      for (const b of bundle) {
        const [tok, hype] = await Promise.all([
          client.readContract({ address: launch.token!, abi: erc20, functionName: 'balanceOf', args: [b.account.address] }),
          this.balance(b.account.address),
        ]);
        if (tok > 0n) calls.push({ target: b.account.address, value: 0n, data: encodeSweepFor(launch.token!, 0n, dev.address, b.sig) });
        if (hype > 0n) calls.push({ target: b.account.address, value: 0n, data: encodeSweepFor('0x0000000000000000000000000000000000000000', 0n, dev.address, b.sig) });
        if (tok > 0n || hype > 0n) used.push(b.account);
      }
      if (!calls.length) throw new Error('The bundle wallets are already empty');
      const hash = await sendAsKit(dev, encodeExecute(calls), await bundleAuthorizations(used));
      const r = await client.waitForTransactionReceipt({ hash, timeout: 90_000 });
      if (r.status !== 'success') throw new Error('Collecting failed. Nothing was moved.');
      return hash;
    });
  }

  async withdraw(telegramId: bigint, to: Address, amount: bigint | 'max'): Promise<Hex> {
    return this.exclusive(telegramId, async () => {
      const dev = await this.devWallet(telegramId);
      const w = walletFor(dev);
      let value: bigint;
      if (amount === 'max') {
        const [bal, fees] = await Promise.all([this.balance(dev.address), client.estimateFeesPerGas()]);
        value = bal - 60_000n * fees.maxFeePerGas!;
        if (value <= 0n) throw new Error('Not enough HYPE to cover gas');
      } else value = amount;
      const hash = await w.sendTransaction({ to, value });
      await client.waitForTransactionReceipt({ hash, timeout: 90_000 });
      return hash;
    });
  }

  async exportBundleKeys(launch: LaunchRow): Promise<{ address: Address; key: Hex }[]> {
    const rows = await this.store.bundle(launch.id);
    return rows.map((r) => ({ address: r.address, key: open(r.key, this.master, bundleAad(launch.telegramId, r.address)) }));
  }

  // ---- helpers ----

  /**
   * Builds the sell legs for the given wallets.
   * @param walletIndices - optional filter: -1 = dev wallet, 0..N-1 = bundle wallets. Omit for all.
   */
  private async sellLegs(launch: LaunchRow, pct: number, minOut: bigint, walletIndices?: number[]) {
    const dev = await this.devWallet(launch.telegramId);
    const bundle = await this.bundleAccounts(launch);
    // All holders with their service indices: -1 for dev, 0..N-1 for bundle wallets.
    const allHolders = [
      { address: dev.address, sig: '0x' as Hex, idx: -1 },
      ...bundle.map((b, i) => ({ address: b.account.address, sig: b.sig, idx: i })),
    ];
    // Filter to the requested wallets (or use all if no filter given).
    const holders = walletIndices === undefined ? allHolders : allHolders.filter((h) => walletIndices.includes(h.idx));
    const bals = await Promise.all(holders.map((h) => client.readContract({ address: launch.token!, abi: erc20, functionName: 'balanceOf', args: [h.address] })));
    const legs: SellLeg[] = [];
    holders.forEach((h, i) => {
      const bal = bals[i]!;
      if (bal === 0n) return;
      legs.push({ wallet: h.address, amount: pct >= 100 ? 0n : (bal * BigInt(pct)) / 100n, minOut, sig: h.sig });
    });
    return { dev, bundle, legs };
  }

  /** eth_call as the dev wallet with KitAccount code in place (like after EIP-7702). */
  private async simulate(dev: Address, data: Hex, alsoKit: Address[] = []): Promise<Hex> {
    const bal = await this.balance(dev);
    const r = await client.call({
      account: dev,
      to: dev,
      data,
      gas: 100_000_000n,
      stateOverride: [{ address: dev, code: kitCode, balance: bal + BIG }, ...alsoKit.map((a) => ({ address: a, code: kitCode }))],
    });
    return r.data ?? '0x';
  }

  private async exclusive<T>(telegramId: bigint, fn: () => Promise<T>): Promise<T> {
    if (this.busy.has(telegramId)) throw new Error('Another transaction from your wallet is still running. Try again in a moment.');
    this.busy.add(telegramId);
    try {
      return await fn();
    } finally {
      this.busy.delete(telegramId);
    }
  }
}

function tokenFromReceipt(logs: { address: Address; topics: [Hex, ...Hex[]] | []; data: Hex }[]): Address | null {
  for (const l of logs) {
    if (l.address.toLowerCase() !== MAIN_LAUNCHPAD.poolManager.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: [initializeEvent], data: l.data, topics: l.topics as [Hex, ...Hex[]] });
      if (ev.args.hooks.toLowerCase() === MAIN_LAUNCHPAD.pool.hooks.toLowerCase()) return ev.args.currency1;
    } catch {
      /* other events */
    }
  }
  return null;
}

// viem accounts don't expose their key; keep it alongside when generating.
const keys = new WeakMap<PrivateKeyAccount, Hex>();

export function newAccount(): PrivateKeyAccount {
  const pk = generatePrivateKey();
  const a = privateKeyToAccount(pk);
  keys.set(a, pk);
  return a;
}
async function exportKey(a: PrivateKeyAccount): Promise<Hex> {
  const k = keys.get(a);
  if (!k) throw new Error('missing key for generated wallet');
  return k;
}
