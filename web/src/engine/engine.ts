// The launch engine in the browser: same steps as the bot's tested service, with keys
// from the Vault instead of a database.
import {
  decodeAbiParameters,
  decodeEventLog,
  decodeFunctionResult,
  encodeFunctionData,
  getAddress,
  parseAbi,
  parseAbiItem,
  parseAbiParameters,
  parseEther,
  zeroAddress,
  type Address,
  type Hex,
  type PrivateKeyAccount,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { launchGas } from '@core/deploy';
import { deadlineIn, encodeExecute, encodeKitLaunch, encodeSellAll, encodeSweepFor, kitAbi, kitCode, signController, type LaunchPlan, type SellLeg } from '@core/kit';
import { MAIN_LAUNCHPAD, encodeLaunch, newSalt, type TokenInfo } from '@core/launchpad';
import { bundleAuthorizations, client, elysium, ensureKitDeployed, sendAsKit, walletFor } from './chain';
import type { StoredLaunch, Vault } from './vault';

const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function totalSupply() view returns (uint256)']);
const initializeEvent = parseAbiItem('event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)');

const FEE_WALLET = import.meta.env.VITE_FEE_WALLET ? getAddress(import.meta.env.VITE_FEE_WALLET as string) : undefined;
const FEE_BPS = BigInt(import.meta.env.VITE_FEE_BPS ?? 200);
export const SLIPPAGE_BPS = 500;
// Bundle wallets per launch. With the dev wallet that makes 10 in total.
export const MAX_WALLETS = 9;
const BIG = parseEther('1000000');

export interface Draft extends TokenInfo {
  devBuy: bigint;
  wallets: number;
  eachBuy: bigint;
}

export interface Preview {
  draft: Draft;
  token: Address;
  block: bigint;
  devPct: number;
  walletPct: number[];
  totalPct: number;
  spend: bigint;
  fee: bigint;
  gasCost: bigint;
  balance: bigint;
  enough: boolean;
  bundle: { account: PrivateKeyAccount; key: Hex }[];
  minOuts: bigint[];
  launchData: Hex;
}

export interface Holding {
  address: Address;
  label: string;
  tokens: bigint;
  pct: number;
}

export interface LaunchState {
  holdings: Holding[];
  totalPct: number;
  sellAllQuote: bigint | null;
}

export const pctOf = (x: bigint, supply: bigint) => (supply === 0n ? 0 : Number((x * 1_000_000n) / supply) / 10_000);
const num = (h: Hex) => decodeAbiParameters(parseAbiParameters('uint256'), h)[0] as bigint;
const minus = (x: bigint, bps: number) => (x * BigInt(10_000 - bps)) / 10_000n;
export const feeFor = (spend: bigint) => (FEE_WALLET ? (spend * FEE_BPS) / 10_000n : 0n);

export class Engine {
  readonly dev: PrivateKeyAccount;
  private busy = false;

  constructor(readonly vault: Vault) {
    this.dev = privateKeyToAccount(vault.data.dev);
  }

  static newDevKey(): Hex {
    return generatePrivateKey();
  }

  balance(address: Address = this.dev.address) {
    return client.getBalance({ address });
  }

  launches(): StoredLaunch[] {
    return [...this.vault.data.launches].sort((a, b) => b.createdAt - a.createdAt);
  }

  launch(id: string): StoredLaunch | undefined {
    return this.vault.data.launches.find((l) => l.id === id);
  }

  // ---- launch ----

  async preview(d: Draft): Promise<Preview> {
    if (!Number.isInteger(d.wallets) || d.wallets < 1 || d.wallets > MAX_WALLETS) throw new Error(`Use 1 to ${MAX_WALLETS} bundle wallets`);
    const bundle = Array.from({ length: d.wallets }, () => {
      const key = generatePrivateKey();
      return { key, account: privateKeyToAccount(key) };
    });
    const spend = d.devBuy + d.eachBuy * BigInt(d.wallets);
    const fee = feeFor(spend);
    const salt = newSalt(d.symbol);
    const addrs = bundle.map((b) => b.account.address);
    const plan = this.plan(encodeLaunch(d, d.devBuy, 0n, this.dev.address, salt), d, addrs, addrs.map(() => 0n), fee);

    const token = decodeAbiParameters(parseAbiParameters('address'), await this.simulate(encodeKitLaunch(plan)))[0] as Address;
    const holders = [this.dev.address, ...addrs];
    const calls = [
      { target: this.dev.address, value: 0n, data: encodeKitLaunch(plan) },
      ...holders.map((h) => ({ target: token, value: 0n, data: encodeFunctionData({ abi: erc20, functionName: 'balanceOf', args: [h] }) })),
      { target: token, value: 0n, data: encodeFunctionData({ abi: erc20, functionName: 'totalSupply' }) },
    ];
    const rets = decodeFunctionResult({ abi: kitAbi, functionName: 'execute', data: await this.simulate(encodeExecute(calls)) }) as Hex[];
    const bals = rets.slice(1, 1 + holders.length).map(num);
    const supply = num(rets[1 + holders.length]!);

    const [balance, fees, block] = await Promise.all([this.balance(), client.estimateFeesPerGas(), client.getBlockNumber()]);
    const gasCost = launchGas(d.wallets) * fees.maxFeePerGas!;
    return {
      draft: d,
      token,
      block,
      devPct: pctOf(bals[0]!, supply),
      walletPct: bals.slice(1).map((b) => pctOf(b, supply)),
      totalPct: pctOf(bals.reduce((a, b) => a + b, 0n), supply),
      spend,
      fee,
      gasCost,
      balance,
      enough: balance >= spend + fee + gasCost,
      bundle,
      minOuts: bals.slice(1).map((b) => minus(b, SLIPPAGE_BPS)),
      launchData: encodeLaunch(d, d.devBuy, d.devBuy > 0n ? minus(bals[0]!, SLIPPAGE_BPS) : 0n, this.dev.address, salt),
    };
  }

  /** Saves the bundle wallets to the vault first, then sends the launch. */
  async launchToken(p: Preview, onSent?: (hash: Hex) => void): Promise<StoredLaunch> {
    return this.exclusive(async () => {
      const d = p.draft;
      const wallets = await Promise.all(
        p.bundle.map(async (b) => ({ address: b.account.address, key: b.key, sig: await signController(b.account, this.dev.address, elysium.id) })),
      );
      const launch: StoredLaunch = {
        id: crypto.randomUUID(),
        name: d.name,
        symbol: d.symbol,
        image: d.image,
        status: 'pending',
        devBuy: d.devBuy.toString(),
        eachBuy: d.eachBuy.toString(),
        createdAt: Date.now(),
        wallets,
      };
      await this.vault.update((v) => v.launches.push(launch));
      const set = (patch: Partial<StoredLaunch>) => this.vault.update(() => Object.assign(launch, patch));
      try {
        await ensureKitDeployed(this.dev);
        const plan = this.plan(p.launchData, d, wallets.map((w) => w.address), p.minOuts, p.fee);
        const hash = await sendAsKit(this.dev, encodeKitLaunch(plan));
        await set({ txHash: hash });
        onSent?.(hash);
        const r = await client.waitForTransactionReceipt({ hash, timeout: 120_000 });
        if (r.status !== 'success') await set({ status: 'failed', block: r.blockNumber.toString() });
        else await set({ status: 'live', token: tokenFromLogs(r.logs) ?? p.token, block: r.blockNumber.toString() });
      } catch (err) {
        if (!launch.txHash) await set({ status: 'failed' });
        throw err;
      }
      return launch;
    });
  }

  private plan(data: Hex, d: Draft, wallets: Address[], minOuts: bigint[], fee: bigint): LaunchPlan {
    return {
      factory: MAIN_LAUNCHPAD.factory,
      data,
      devBuy: d.devBuy,
      pool: MAIN_LAUNCHPAD.pool,
      wallets,
      amounts: wallets.map(() => d.eachBuy),
      minOuts,
      feeTo: FEE_WALLET ?? this.dev.address,
      fee,
      deadline: deadlineIn(900),
    };
  }

  // ---- after launch ----

  async state(l: StoredLaunch): Promise<LaunchState> {
    if (!l.token) return { holdings: [], totalPct: 0, sellAllQuote: null };
    const token = l.token;
    const addrs = [this.dev.address, ...l.wallets.map((w) => w.address)];
    const [supply, ...bals] = await Promise.all([
      client.readContract({ address: token, abi: erc20, functionName: 'totalSupply' }),
      ...addrs.map((a) => client.readContract({ address: token, abi: erc20, functionName: 'balanceOf', args: [a] })),
    ]);
    const holdings = addrs.map((address, i) => ({ address, label: i === 0 ? 'Dev' : `W${i}`, tokens: bals[i]!, pct: pctOf(bals[i]!, supply) }));
    let sellAllQuote: bigint | null = null;
    try {
      sellAllQuote = await this.quoteSell(l, 100);
    } catch {
      sellAllQuote = null;
    }
    return { holdings, totalPct: pctOf(bals.reduce((a, b) => a + b, 0n), supply), sellAllQuote };
  }

  async quoteSell(l: StoredLaunch, pct: number): Promise<bigint> {
    const legs = await this.sellLegs(l, pct);
    if (!legs.length) return 0n;
    const data = encodeSellAll(l.token!, MAIN_LAUNCHPAD.pool, legs, this.dev.address, 0n, deadlineIn(600));
    return num(await this.simulate(data, l.wallets.map((w) => w.address)));
  }

  async sell(l: StoredLaunch, pct: number): Promise<{ hash: Hex; received: bigint }> {
    return this.exclusive(async () => {
      const quote = await this.quoteSell(l, pct);
      if (quote === 0n) throw new Error('Nothing to sell');
      const legs = await this.sellLegs(l, pct);
      const active = l.wallets.filter((w) => legs.some((x) => x.wallet === w.address)).map((w) => privateKeyToAccount(w.key));
      const auths = await bundleAuthorizations(active);
      const before = await this.balance();
      const hash = await sendAsKit(this.dev, encodeSellAll(l.token!, MAIN_LAUNCHPAD.pool, legs, this.dev.address, minus(quote, SLIPPAGE_BPS), deadlineIn(600)), auths);
      const r = await client.waitForTransactionReceipt({ hash, timeout: 120_000 });
      if (r.status !== 'success') throw new Error('The sale did not go through. The price moved or the pool changed, and nothing was sold');
      return { hash, received: (await this.balance()) - before + r.gasUsed * r.effectiveGasPrice };
    });
  }

  /** Moves every bundle wallet's tokens and HYPE back to the dev wallet. */
  async collect(l: StoredLaunch): Promise<Hex> {
    return this.exclusive(async () => {
      const calls: { target: Address; value: bigint; data: Hex }[] = [];
      const used: PrivateKeyAccount[] = [];
      for (const w of l.wallets) {
        const [tok, hype] = await Promise.all([client.readContract({ address: l.token!, abi: erc20, functionName: 'balanceOf', args: [w.address] }), this.balance(w.address)]);
        if (tok > 0n) calls.push({ target: w.address, value: 0n, data: encodeSweepFor(l.token!, 0n, this.dev.address, w.sig) });
        if (hype > 0n) calls.push({ target: w.address, value: 0n, data: encodeSweepFor(zeroAddress, 0n, this.dev.address, w.sig) });
        if (tok > 0n || hype > 0n) used.push(privateKeyToAccount(w.key));
      }
      if (!calls.length) throw new Error('The bundle wallets are already empty');
      const hash = await sendAsKit(this.dev, encodeExecute(calls), await bundleAuthorizations(used));
      const r = await client.waitForTransactionReceipt({ hash, timeout: 120_000 });
      if (r.status !== 'success') throw new Error('Collecting failed. Nothing was moved');
      return hash;
    });
  }

  async withdraw(to: Address, amount: bigint | 'max'): Promise<Hex> {
    return this.exclusive(async () => {
      let value: bigint;
      if (amount === 'max') {
        const [bal, fees] = await Promise.all([this.balance(), client.estimateFeesPerGas()]);
        value = bal - 60_000n * fees.maxFeePerGas!;
        if (value <= 0n) throw new Error('Not enough HYPE to cover gas');
      } else value = amount;
      const hash = await walletFor(this.dev).sendTransaction({ to, value });
      await client.waitForTransactionReceipt({ hash, timeout: 120_000 });
      return hash;
    });
  }

  // ---- helpers ----

  private async sellLegs(l: StoredLaunch, pct: number): Promise<SellLeg[]> {
    const holders = [{ address: this.dev.address, sig: '0x' as Hex }, ...l.wallets.map((w) => ({ address: w.address, sig: w.sig }))];
    const bals = await Promise.all(holders.map((h) => client.readContract({ address: l.token!, abi: erc20, functionName: 'balanceOf', args: [h.address] })));
    const legs: SellLeg[] = [];
    holders.forEach((h, i) => {
      const bal = bals[i]!;
      if (bal > 0n) legs.push({ wallet: h.address, amount: pct >= 100 ? 0n : (bal * BigInt(pct)) / 100n, minOut: 0n, sig: h.sig });
    });
    return legs;
  }

  /** eth_call as the dev wallet with KitAccount code in place, like after EIP-7702. No money moves. */
  private async simulate(data: Hex, alsoKit: Address[] = []): Promise<Hex> {
    const bal = await this.balance();
    const r = await client.call({
      account: this.dev.address,
      to: this.dev.address,
      data,
      gas: 100_000_000n,
      stateOverride: [{ address: this.dev.address, code: kitCode, balance: bal + BIG }, ...alsoKit.map((a) => ({ address: a, code: kitCode }))],
    });
    return r.data ?? '0x';
  }

  private async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    if (this.busy) throw new Error('Another transaction is still running');
    this.busy = true;
    try {
      return await fn();
    } finally {
      this.busy = false;
    }
  }
}

function tokenFromLogs(logs: { address: Address; topics: [Hex, ...Hex[]] | []; data: Hex }[]): Address | null {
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
