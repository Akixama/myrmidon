// The launch engine in the browser: same steps as the bot's tested service, with keys
// from the Vault instead of a database.
import {
  decodeAbiParameters,
  decodeEventLog,
  decodeFunctionResult,
  encodeFunctionData,
  getAddress,
  keccak256,
  parseAbi,
  parseAbiItem,
  parseAbiParameters,
  parseEther,
  encodeAbiParameters,
  numberToHex,
  zeroAddress,
  type Address,
  type Hex,
  type PrivateKeyAccount,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { launchGas } from '@core/deploy';
import { deadlineIn, decodeExecute, encodeExecute, encodeKitLaunch, encodeSellAll, encodeSweepFor, encodeWalletBuy, kitAbi, kitCode, signController, type LaunchPlan, type Pool, type SellLeg } from '@core/kit';
import { encodeElysPumpLaunch, encodeKleosLaunch, encodePerpMeLaunch, encodePangeaLaunch, encodeLaunch, kleosTermsAbi, KLEOS_LAUNCHPAD, PANGEA_LAUNCHPAD, pangeaAbi, pangeaMetadataUri, minePangeaSalt, launchpadFor, newSalt, type LaunchpadId, type TokenInfo } from '@core/launchpad';
import { bundleAuthorizations, client, elysium, logsClient, ensureKitDeployed, sendAsKit, walletFor, type FeeOverride } from './chain';
import type { SavedWallet, StoredLaunch, Vault } from './vault';

const erc20 = parseAbi(['function balanceOf(address) view returns (uint256)', 'function totalSupply() view returns (uint256)']);
const initializeEvent = parseAbiItem('event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)');

const FEE_WALLET = import.meta.env.VITE_FEE_WALLET ? getAddress(import.meta.env.VITE_FEE_WALLET as string) : undefined;
const FEE_BPS = BigInt(import.meta.env.VITE_FEE_BPS ?? 200);
export const SLIPPAGE_BPS = 500;
// Bundle wallets per launch. With the dev wallet that makes 10 in total.
export const MAX_WALLETS = 9;
// Buy % limits — validated after simulation against % of token supply.
export const MAX_DEV_PCT = 7;    // max % of supply the dev buy may get
export const MAX_WALLET_PCT = 3; // max % of supply any single bundle wallet may get
const BIG = parseEther('1000000');

export interface Draft extends TokenInfo {
  launchpad: LaunchpadId;
  montraCategory: number;
  buyFeeBps: number;
  sellFeeBps: number;
  devBuy: bigint;
  wallets: number;
  eachBuy: bigint;
  walletBuys?: bigint[];
  buyMode?: 'bundle' | 'separate';
  useWallets?: Address[]; // saved wallets to use as bundle wallets instead of fresh ones
}

export interface Preview {
  draft: Draft;
  dev: Address;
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
  walletGas: bigint; // gas each separate-buy wallet keeps for its own buy
  devNeeded: bigint; // everything the dev wallet itself pays for this launch
  walletShort: bigint[]; // separate mode: what the dev wallet tops up per wallet (0 when self-funded)
  launchGasUnits: bigint; // fixed gas limit for the launch transaction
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
/** The pool a coin trades through: the one it was bought in, else its launchpad's. */
export const poolOf = (l: StoredLaunch): Pool => l.pool ?? launchpadFor(l.launchpad ?? 'montra').pool;
export const feeFor = (spend: bigint) => (FEE_WALLET ? (spend * FEE_BPS) / 10_000n : 0n);

// Gas for one separate wallet buy, and the fee cap it is signed with. The launch and the
// preview both use these, so the preview's top-up figure matches what the launch sends.
const SEPARATE_BUY_GAS = 450_000n;
const separateMaxFee = (fees: { maxFeePerGas?: bigint; maxPriorityFeePerGas?: bigint }) =>
  fees.maxFeePerGas! * 3n + ((fees.maxPriorityFeePerGas ?? 0n) * 4n + 2n);

export class Engine {
  private busy = false;

  constructor(readonly vault: Vault) {}

  static newDevKey(): Hex {
    return generatePrivateKey();
  }

  /** The active dev wallet: it launches, buys and receives sales. */
  get dev(): PrivateKeyAccount {
    return privateKeyToAccount(this.vault.data.dev);
  }

  /** The connected wallet: it pays for launches, and every sale pays out to it. */
  get payout(): Address {
    return this.vault.account;
  }

  /** The dev wallet that launched `l` (sales and collects go through it). */
  devFor(l: StoredLaunch): PrivateKeyAccount {
    const w = this.vault.data.wallets.find((x) => x.address === l.dev);
    if (!w) throw new Error(`The dev wallet for $${l.symbol} isn't in this browser. Import its key on the Wallet page`);
    return privateKeyToAccount(w.key);
  }

  // ---- wallets ----

  wallets(): SavedWallet[] {
    return this.vault.data.wallets;
  }

  /** Adds wallets by private key. Returns how many were new. */
  async importKeys(keys: string[]): Promise<number> {
    // Check every key first, so one bad key can't leave the list half-updated.
    const parsed = keys.map((raw) => {
      const key = (raw.startsWith('0x') ? raw : `0x${raw}`).toLowerCase() as Hex;
      try {
        return { key, address: privateKeyToAccount(key).address };
      } catch {
        throw new Error(`${raw.slice(0, 10)}… isn't a valid private key`);
      }
    });
    let added = 0;
    await this.vault.update((v) => {
      for (const { key, address } of parsed) {
        if (v.wallets.some((w) => w.address === address)) continue;
        v.wallets.push({ address, key, label: `Imported ${v.wallets.filter((w) => w.imported).length + 1}`, imported: true, createdAt: Date.now() });
        added++;
      }
    });
    return added;
  }

  /** Every wallet this account keeps: saved wallets plus every launch's bundle wallets. */
  allWallets(): { label: string; address: Address }[] {
    const seen = new Set<string>();
    const out: { label: string; address: Address }[] = [];
    const add = (label: string, address: Address) => {
      if (seen.has(address.toLowerCase())) return;
      seen.add(address.toLowerCase());
      out.push({ label, address });
    };
    for (const w of this.vault.data.wallets) add(w.label, w.address);
    for (const l of this.vault.data.launches) l.wallets.forEach((w, i) => add(`$${l.symbol} wallet ${i + 1}`, w.address));
    return out;
  }

  /** Wallets that still hold HYPE, checked onchain, so nothing with money is wiped by mistake. */
  async walletsWithHype(): Promise<{ label: string; address: Address; balance: bigint }[]> {
    const all = this.allWallets();
    const balances = await Promise.all(all.map((w) => this.balance(w.address)));
    return all.map((w, i) => ({ ...w, balance: balances[i]! })).filter((w) => w.balance > 0n);
  }

  /** Deletes every wallet, launch and take-profit step for this account and makes one new empty dev wallet. */
  async startOver(): Promise<void> {
    const key = generatePrivateKey();
    const address = privateKeyToAccount(key).address;
    await this.vault.update((v) => {
      v.dev = key;
      v.wallets = [{ address, key, label: 'Wallet 1', imported: false, createdAt: Date.now() }];
      v.launches = [];
      v.takeProfits = [];
    });
  }

  async newWallet(): Promise<SavedWallet> {
    const key = generatePrivateKey();
    const w: SavedWallet = { address: privateKeyToAccount(key).address, key, label: `Wallet ${this.vault.data.wallets.length + 1}`, imported: false, createdAt: Date.now() };
    await this.vault.update((v) => v.wallets.push(w));
    return w;
  }

  async setDev(address: Address): Promise<void> {
    const w = this.vault.data.wallets.find((x) => x.address === address);
    if (!w) throw new Error('Unknown wallet');
    await this.vault.update((v) => (v.dev = w.key));
  }

  /** Every key in this browser as plain text: dev wallets, then each launch's bundle wallets. */
  exportKeysText(): string {
    const lines = ['# Myrimdon wallet keys. Anyone with a key controls that wallet.', `# Exported ${new Date().toISOString()}`, '', '# Your wallets'];
    for (const w of this.vault.data.wallets) lines.push(`${w.label}\t${w.address}\t${w.key}`);
    for (const l of this.launches()) {
      lines.push('', `# $${l.symbol} (${l.name}) bundle wallets`);
      l.wallets.forEach((w, i) => lines.push(`W${i + 1}\t${w.address}\t${w.key}`));
    }
    return lines.join('\n') + '\n';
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
    launchpadFor(d.launchpad);
    if (d.launchpad !== 'montra' && (d.name.length < 2 || d.name.length > 24 || !/^[A-Z0-9]{2,8}$/.test(d.symbol))) {
      throw new Error('This launchpad needs a name of 2–24 characters and a ticker of 2–8 letters or numbers');
    }
    if (d.devBuy < 0n) throw new Error('Use a nonnegative dev buy');
    if (d.useWallets && (!d.useWallets.length || new Set(d.useWallets.map(a => a.toLowerCase())).size !== d.useWallets.length)) throw new Error('Choose distinct bundle wallets');
    const dev = this.dev;
    const own = (d.useWallets ?? []).map((a) => {
      const w = this.vault.data.wallets.find((x) => x.address === a);
      if (!w) throw new Error('One of the chosen wallets is no longer saved here');
      if (w.address === dev.address) throw new Error("The dev wallet can't also be a bundle wallet");
      return { key: w.key, account: privateKeyToAccount(w.key) };
    });
    const count = own.length || d.wallets;
    if (!Number.isInteger(count) || count < 1 || count > MAX_WALLETS) throw new Error(`Use 1 to ${MAX_WALLETS} bundle wallets`);
    const amounts = d.walletBuys ?? Array(count).fill(d.eachBuy) as bigint[];
    if (amounts.length !== count || amounts.some(a => a < parseEther('0.001'))) throw new Error('Set at least 0.001 HYPE for each wallet');
    const bundle = own.length
      ? own
      : Array.from({ length: count }, () => {
          const key = generatePrivateKey();
          return { key, account: privateKeyToAccount(key) };
        });
    const spend = d.devBuy + amounts.reduce((a, b) => a + b, 0n);
    const fee = feeFor(spend);
    let salt = newSalt(d.symbol);
    if (d.launchpad === 'pangea') {
      const [deployer, initHash] = await Promise.all([
        client.readContract({ address: PANGEA_LAUNCHPAD.factory, abi: pangeaAbi, functionName: 'tokenDeployer' }),
        client.readContract({ address: PANGEA_LAUNCHPAD.factory, abi: pangeaAbi, functionName: 'tokenInitCodeHash', args: [d.name, d.symbol, dev.address, pangeaMetadataUri(d)] }),
      ]);
      salt = minePangeaSalt(dev.address, deployer, initHash);
    }
    const kleosTermsHash = d.launchpad === 'kleos'
      ? await client.readContract({ address: KLEOS_LAUNCHPAD.factory, abi: kleosTermsAbi, functionName: 'launchTermsHash', args: [zeroAddress, [zeroAddress, zeroAddress]] })
      : undefined;
    const launchData = (devMinOut: bigint) => d.launchpad === 'elyspump'
      ? encodeElysPumpLaunch(d, d.devBuy, devMinOut, dev.address, d)
      : d.launchpad === 'kleos'
      ? encodeKleosLaunch(d, d.devBuy, devMinOut, d, kleosTermsHash!, deadlineIn(900))
      : d.launchpad === 'perpme'
      ? encodePerpMeLaunch(d, devMinOut, dev.address, salt)
      : d.launchpad === 'pangea'
      ? encodePangeaLaunch(d, dev.address, salt, d.devBuy)
      : encodeLaunch(d, d.devBuy, devMinOut, dev.address, salt, d.montraCategory);
    const addrs = bundle.map((b) => b.account.address);
    const plan = this.plan(dev.address, launchData(0n), d, addrs, addrs.map(() => 0n), fee);

    const token = decodeAbiParameters(parseAbiParameters('address'), await this.simulate(dev.address, encodeKitLaunch(plan)))[0] as Address;
    const holders = [dev.address, ...addrs];
    const calls = [
      { target: dev.address, value: 0n, data: encodeKitLaunch(plan) },
      ...holders.map((h) => ({ target: token, value: 0n, data: encodeFunctionData({ abi: erc20, functionName: 'balanceOf', args: [h] }) })),
      { target: token, value: 0n, data: encodeFunctionData({ abi: erc20, functionName: 'totalSupply' }) },
    ];
    const rets = decodeFunctionResult({ abi: kitAbi, functionName: 'execute', data: await this.simulate(dev.address, encodeExecute(calls)) }) as Hex[];
    const bals = rets.slice(1, 1 + holders.length).map(num);
    const supply = num(rets[1 + holders.length]!);
    if (supply <= 0n) throw new Error('Unable to verify token supply');
    const maxDevPct = d.launchpad === 'kleos' ? 5 : MAX_DEV_PCT;
    if (bals[0]! * 100n > supply * BigInt(maxDevPct)) throw new Error(`Dev buy exceeds the ${maxDevPct}% supply limit. Lower the amount`);
    if (bals.slice(1).some(b => b * 100n > supply * BigInt(MAX_WALLET_PCT))) throw new Error(`A bundle buy exceeds the Myrimdon ${MAX_WALLET_PCT}% supply limit. Lower the per-wallet amount`);
    const [balance, fees, block] = await Promise.all([this.balance(dev.address), client.estimateFeesPerGas(), client.getBlockNumber()]);
    // ElysPump's direct launch alone used ~1.41M gas in a recent receipt; allow
    // additional room for KitAccount and every bundled swap.
    const gasUnits = d.launchpad !== 'montra' ? 1_900_000n + 180_000n * BigInt(count) : launchGas(count);
    // Separate buys: each wallet pays its own buy and gas. The dev wallet only tops up a
    // wallet that is short, so a teammate who funded their own wallet costs the dev nothing.
    const separate = d.buyMode === 'separate';
    const walletGas = separate ? SEPARATE_BUY_GAS * separateMaxFee(fees) : 0n;
    const walletBalances = separate ? await Promise.all(bundle.map((b) => this.balance(b.account.address))) : [];
    const walletShort = separate ? amounts.map((a, i) => { const need = a + walletGas - walletBalances[i]!; return need > 0n ? need : 0n; }) : [];
    const topUps = walletShort.reduce((a, b) => a + b, 0n);
    // Dev-paid gas: the launch, plus the one top-up transaction when any wallet is short.
    // Separate launches are signed with a higher fee cap so they land ahead of the buys.
    const launchFeeCap = separate ? separateMaxFee(fees) : fees.maxFeePerGas!;
    const gasCost = gasUnits * launchFeeCap + (topUps > 0n ? 300_000n * fees.maxFeePerGas! : 0n);
    const devNeeded = separate ? d.devBuy + fee + gasCost + topUps : spend + fee + gasCost;
    return {
      draft: { ...d, wallets: count, walletBuys: amounts },
      dev: dev.address,
      token,
      block,
      devPct: pctOf(bals[0]!, supply),
      walletPct: bals.slice(1).map((b) => pctOf(b, supply)),
      totalPct: pctOf(bals.reduce((a, b) => a + b, 0n), supply),
      spend,
      fee,
      gasCost,
      balance,
      devNeeded,
      walletShort,
      launchGasUnits: gasUnits,
      enough: balance >= devNeeded,
      bundle,
      minOuts: bals.slice(1).map((b) => minus(b, SLIPPAGE_BPS)),
      walletGas,
      launchData: launchData(d.devBuy > 0n ? minus(bals[0]!, SLIPPAGE_BPS) : 0n),
    };
  }

  /** Saves the bundle wallets to the vault first, then sends the launch. */
  async launchToken(p: Preview, onSent?: (hash: Hex) => void): Promise<StoredLaunch> {
    return this.exclusive(async () => {
      const d = p.draft;
      const w = this.vault.data.wallets.find((x) => x.address === p.dev);
      if (!w) throw new Error('The dev wallet for this preview is no longer saved here');
      const dev = privateKeyToAccount(w.key);
      const wallets = await Promise.all(
        p.bundle.map(async (b) => ({ address: b.account.address, key: b.key, sig: await signController(b.account, dev.address, elysium.id) })),
      );
      const launch: StoredLaunch = {
        id: crypto.randomUUID(),
        name: d.name,
        symbol: d.symbol,
        image: d.image,
        launchpad: d.launchpad,
        buyFeeBps: d.launchpad === 'elyspump' || d.launchpad === 'kleos' ? d.buyFeeBps : undefined,
        sellFeeBps: d.launchpad === 'elyspump' || d.launchpad === 'kleos' ? d.sellFeeBps : undefined,
        status: 'pending',
        devBuy: d.devBuy.toString(),
        eachBuy: d.eachBuy.toString(),
        buyMode: d.buyMode ?? 'bundle',
        createdAt: Date.now(),
        wallets,
        dev: dev.address,
      };
      await this.vault.update((v) => v.launches.push(launch));
      const set = (patch: Partial<StoredLaunch>) => this.vault.update(() => Object.assign(launch, patch));
      try {
        await ensureKitDeployed(dev);
        // Separate buys: each wallet sends its own buy. To land right behind the launch,
        // every buy is signed before launch and sent the moment the launch goes out, so
        // nothing waits on a confirmation. Elysium has no public mempool, so nobody can
        // react to the launch before it is already in a block.
        const amounts = d.walletBuys ?? wallets.map(() => d.eachBuy);
        const pool = launchpadFor(d.launchpad).pool;
        let launchFees: FeeOverride = { gas: p.launchGasUnits };
        let presigned: Hex[] = [];
        if (d.buyMode === 'separate') {
          const fees = await client.estimateFeesPerGas();
          const tip = fees.maxPriorityFeePerGas ?? 0n;
          // The launch pays the higher tip so it is ordered ahead of the buys behind it.
          const launchTip = tip * 4n + 2n;
          const buyTip = tip * 2n + 1n;
          const maxFee = separateMaxFee(fees);
          launchFees = { maxFeePerGas: maxFee, maxPriorityFeePerGas: launchTip, gas: p.launchGasUnits };
          const buyGas = SEPARATE_BUY_GAS;
          // The preview priced each buy in launch order. If two buys swap places, the later
          // one gets a little less, so every floor uses the worst rate seen in the preview.
          const scale = 10n ** 18n;
          const worstRate = p.minOuts.reduce<bigint | null>((m, o, j) => {
            const r = (o * scale) / amounts[j]!;
            return m === null || r < m ? r : m;
          }, null) ?? 0n;

          const calls = await Promise.all(wallets.map(async (wallet, i) => {
            const balance = await this.balance(wallet.address);
            const target = amounts[i]! + buyGas * maxFee;
            return { target: wallet.address, value: target > balance ? target - balance : 0n, data: '0x' as Hex };
          }));
          const funding = calls.filter(call => call.value > 0n);
          if (funding.length) {
            const fundingHash = await sendAsKit(dev, encodeExecute(funding));
            const funded = await client.waitForTransactionReceipt({ hash: fundingHash, timeout: 120_000 });
            if (funded.status !== 'success') throw new Error('Could not fund the selected wallets. Launch was not sent');
          }
          presigned = await Promise.all(wallets.map(async (wallet, i) => {
            const account = privateKeyToAccount(wallet.key);
            const nonce = await client.getTransactionCount({ address: account.address, blockTag: 'pending' });
            const amount = amounts[i]!;
            return account.signTransaction({
              chainId: elysium.id,
              type: 'eip1559',
              to: pool.router,
              value: amount,
              data: encodeWalletBuy(p.token, pool, amount, (amount * worstRate) / scale, account.address, deadlineIn(300)),
              nonce,
              gas: buyGas,
              maxFeePerGas: maxFee,
              maxPriorityFeePerGas: buyTip,
            });
          }));
        }

        const plan = this.plan(dev.address, p.launchData, d, d.buyMode === 'separate' ? [] : wallets.map((x) => x.address), d.buyMode === 'separate' ? [] : p.minOuts, p.fee);
        const hash = await sendAsKit(dev, encodeKitLaunch(plan), [], launchFees);
        // Fire every pre-signed buy straight behind the launch.
        // A send error can mean the RPC lost its response after accepting the tx.
        // Keep the deterministic hash and check for a receipt before any fallback.
        const fastHashes = await Promise.all(presigned.map((raw) => client.sendRawTransaction({ serializedTransaction: raw }).catch(() => keccak256(raw))));
        await set({ txHash: hash });
        onSent?.(hash);
        const r = await client.waitForTransactionReceipt({ hash, timeout: 120_000 });
        if (r.status !== 'success') await set({ status: 'failed', block: r.blockNumber.toString() });
        else {
          const token = tokenFromLogs(r.logs, pool.hooks) ?? p.token;
          await set({ status: 'live', token, block: r.blockNumber.toString() });
          if (d.buyMode === 'separate') {
            const fast = await Promise.all(fastHashes.map(async (h) => {
              if (!h) return null;
              try {
                const receipt = await client.waitForTransactionReceipt({ hash: h, timeout: 60_000 });
                return receipt.status === 'success' ? { hash: h, block: receipt.blockNumber } : null;
              } catch {
                // A timed-out receipt may still confirm later. Never send a second
                // buy from this wallet until its first transaction is resolved.
                return { hash: h, block: null };
              }
            }));
            // A wallet whose fast buy missed (token address or price changed) buys again
            // against the live pool, one at a time.
            const buyOne = async (wallet: typeof wallets[number], i: number): Promise<{ hash: Hex; block: bigint }> => {
              const account = privateKeyToAccount(wallet.key);
              const amount = amounts[i]!;
              const before = await client.readContract({ address: token, abi: erc20, functionName: 'balanceOf', args: [account.address] });
              const quoteCalls = [
                { target: pool.router, value: amount, data: encodeWalletBuy(token, pool, amount, 0n, account.address, deadlineIn(300)) },
                { target: token, value: 0n, data: encodeFunctionData({ abi: erc20, functionName: 'balanceOf', args: [account.address] }) },
              ];
              const returns = decodeExecute(await this.simulate(account.address, encodeExecute(quoteCalls)));
              const after = decodeAbiParameters(parseAbiParameters('uint256'), returns[1]!)[0];
              const quoted = after - before;
              if (quoted <= 0n) throw new Error('The live pool quoted no tokens for this wallet');
              const data = encodeWalletBuy(token, pool, amount, minus(quoted, SLIPPAGE_BPS), account.address, deadlineIn(300));
              const h = await walletFor(account).sendTransaction({ to: pool.router, value: amount, data });
              const receipt = await client.waitForTransactionReceipt({ hash: h, timeout: 120_000 });
              if (receipt.status !== 'success') throw new Error(`Wallet ${i + 1} buy reverted`);
              return { hash: h, block: receipt.blockNumber };
            };
            const results: PromiseSettledResult<{ hash: Hex; block: bigint }>[] = [];
            for (let i = 0; i < wallets.length; i++) {
              const done = fast[i];
              if (done?.block === null) {
                results.push({ status: 'rejected', reason: new Error(`Wallet ${i + 1} buy confirmation is delayed; check its transaction before retrying`) });
                continue;
              }
              if (done) { results.push({ status: 'fulfilled', value: done }); continue; }
              try { results.push({ status: 'fulfilled', value: await buyOne(wallets[i]!, i) }); }
              catch (reason) { results.push({ status: 'rejected', reason }); }
            }
            const failed = results.flatMap((result, i) => result.status === 'rejected' ? [i + 1] : []);
            await set({
              separateBuyHashes: results.map((result, i) => result.status === 'fulfilled' ? result.value.hash : fastHashes[i] ?? null),
              separateBuyBlocks: results.map(result => result.status === 'fulfilled' ? result.value.block.toString() : null),
              separateBuyFailed: failed,
              separateBuyErrors: results.map(result => result.status === 'rejected' ? (result.reason?.shortMessage ?? result.reason?.message ?? String(result.reason)).split('\n')[0] : null),
            });
          }
        }
      } catch (err) {
        if (!launch.txHash) await set({ status: 'failed' });
        throw err;
      }
      return launch;
    });
  }

  private plan(dev: Address, data: Hex, d: Draft, wallets: Address[], minOuts: bigint[], fee: bigint): LaunchPlan {
    const pad = launchpadFor(d.launchpad);
    return {
      factory: pad.factory,
      data,
      devBuy: d.devBuy,
      pool: pad.pool,
      wallets,
      amounts: wallets.map((_, i) => d.walletBuys?.[i] ?? d.eachBuy),
      minOuts,
      feeTo: FEE_WALLET ?? dev,
      fee,
      deadline: deadlineIn(900),
    };
  }

  // ---- after launch ----

  async state(l: StoredLaunch): Promise<LaunchState> {
    if (!l.token) return { holdings: [], totalPct: 0, sellAllQuote: null };
    const token = l.token;
    const addrs = [l.dev!, ...l.wallets.map((w) => w.address)];
    const [supply, ...bals] = await Promise.all([
      client.readContract({ address: token, abi: erc20, functionName: 'totalSupply' }),
      ...addrs.map((a) => client.readContract({ address: token, abi: erc20, functionName: 'balanceOf', args: [a] })),
    ]);
    const saved = new Map(this.vault.data.wallets.map((w) => [w.address.toLowerCase(), w.label]));
    const holdings = addrs.map((address, i) => ({ address, label: i === 0 ? 'Dev wallet' : l.bought ? saved.get(address.toLowerCase()) ?? `Wallet ${i}` : `Wallet ${i}`, tokens: bals[i]!, pct: pctOf(bals[i]!, supply) }));
    let sellAllQuote: bigint | null = null;
    try {
      sellAllQuote = await this.quoteSell(l, 100);
    } catch {
      sellAllQuote = null;
    }
    return { holdings, totalPct: pctOf(bals.reduce((a, b) => a + b, 0n), supply), sellAllQuote };
  }

  async tokenBalance(l: StoredLaunch, walletIndex: number): Promise<bigint> {
    if (!l.token || !Number.isInteger(walletIndex) || walletIndex < -1 || walletIndex >= l.wallets.length) throw new Error('Choose a valid wallet');
    const address = walletIndex === -1 ? l.dev! : l.wallets[walletIndex]!.address;
    return client.readContract({ address: l.token, abi: erc20, functionName: 'balanceOf', args: [address] });
  }

  /**
   * HYPE the dev wallet would receive from selling `pct`% of the chosen wallets now.
   * @param walletIndices - optional filter: -1 = dev, 0..N-1 = bundle wallets. Omit for all.
   */
  async quoteSell(l: StoredLaunch, pct: number, walletIndices?: number[]): Promise<bigint> {
    const dev = l.dev!;
    const legs = await this.sellLegs(l, pct, walletIndices);
    if (!legs.length) return 0n;
    const data = encodeSellAll(l.token!, poolOf(l), legs, this.payout, 0n, deadlineIn(600));
    return num(await this.simulate(dev, data, l.wallets.map((w) => w.address)));
  }

  /**
   * Sells `pct`% of tokens from the chosen wallets in one transaction.
   * @param walletIndices - optional filter: -1 = dev, 0..N-1 = bundle wallets. Omit for all.
   */
  async sell(l: StoredLaunch, pct: number, walletIndices?: number[]): Promise<{ hash: Hex; received: bigint }> {
    return this.exclusive(async () => {
      const dev = this.devFor(l);
      const quote = await this.quoteSell(l, pct, walletIndices);
      if (quote === 0n) throw new Error('Nothing to sell from the selected wallets');
      const legs = await this.sellLegs(l, pct, walletIndices);
      const active = l.wallets.filter((w) => legs.some((x) => x.wallet === w.address)).map((w) => privateKeyToAccount(w.key));
      const auths = await bundleAuthorizations(active);
      const before = await this.balance(this.payout);
      const hash = await sendAsKit(dev, encodeSellAll(l.token!, poolOf(l), legs, this.payout, minus(quote, SLIPPAGE_BPS), deadlineIn(600)), auths);
      const r = await client.waitForTransactionReceipt({ hash, timeout: 120_000 });
      if (r.status !== 'success') throw new Error('The sale did not go through. The price moved or the pool changed, and nothing was sold');
      // The dev wallet pays the gas, so the payout wallet receives exactly the sale.
      return { hash, received: (await this.balance(this.payout)) - before };
    });
  }

  /** Sell a fixed token amount from one wallet. Used by take-profit steps. */
  async sellExact(l: StoredLaunch, walletIndex: number, amount: bigint, onSent: (hash: Hex) => Promise<void>): Promise<{ hash: Hex; received: bigint }> {
    return this.exclusive(async () => {
      if (!l.token || l.status !== 'live' || amount <= 0n) throw new Error('Invalid take-profit sale');
      if (!Number.isInteger(walletIndex) || walletIndex < -1 || walletIndex >= l.wallets.length) throw new Error('Choose a valid wallet');
      const dev = this.devFor(l);
      const holder = walletIndex === -1
        ? { address: dev.address, sig: '0x' as Hex }
        : l.wallets[walletIndex]!;
      const balance = await client.readContract({ address: l.token, abi: erc20, functionName: 'balanceOf', args: [holder.address] });
      if (balance < amount) throw new Error('This wallet no longer holds enough tokens for the take-profit step');
      const legs: SellLeg[] = [{ wallet: holder.address, amount, minOut: 0n, sig: holder.sig }];
      const pool = poolOf(l);
      const quote = num(await this.simulate(dev.address, encodeSellAll(l.token, pool, legs, this.payout, 0n, deadlineIn(600)), walletIndex === -1 ? [] : [holder.address]));
      if (quote <= 0n) throw new Error('No sale quote is available for this wallet');
      const auths = walletIndex === -1 ? [] : await bundleAuthorizations([privateKeyToAccount(l.wallets[walletIndex]!.key)]);
      const before = await this.balance(this.payout);
      const hash = await sendAsKit(dev, encodeSellAll(l.token, pool, legs, this.payout, minus(quote, SLIPPAGE_BPS), deadlineIn(600)), auths);
      await onSent(hash);
      const receipt = await client.waitForTransactionReceipt({ hash, timeout: 120_000 });
      if (receipt.status !== 'success') throw new Error('The sale transaction reverted');
      return { hash, received: (await this.balance(this.payout)) - before };
    });
  }

  /** Moves every bundle wallet's tokens and HYPE back to the dev wallet that launched. */
  async collect(l: StoredLaunch): Promise<Hex> {
    return this.exclusive(async () => {
      const dev = this.devFor(l);
      const calls: { target: Address; value: bigint; data: Hex }[] = [];
      const used: PrivateKeyAccount[] = [];
      for (const w of l.wallets) {
        const [tok, hype] = await Promise.all([client.readContract({ address: l.token!, abi: erc20, functionName: 'balanceOf', args: [w.address] }), this.balance(w.address)]);
        if (tok > 0n) calls.push({ target: w.address, value: 0n, data: encodeSweepFor(l.token!, 0n, dev.address, w.sig) });
        if (hype > 0n) calls.push({ target: w.address, value: 0n, data: encodeSweepFor(zeroAddress, 0n, this.payout, w.sig) });
        if (tok > 0n || hype > 0n) used.push(privateKeyToAccount(w.key));
      }
      if (!calls.length) throw new Error('The bundle wallets are already empty');
      const hash = await sendAsKit(dev, encodeExecute(calls), await bundleAuthorizations(used));
      const r = await client.waitForTransactionReceipt({ hash, timeout: 120_000 });
      if (r.status !== 'success') throw new Error('Collecting failed. Nothing was moved');
      return hash;
    });
  }

  /** Sends HYPE from the active dev wallet. */
  async withdraw(to: Address, amount: bigint | 'max'): Promise<Hex> {
    return this.exclusive(async () => {
      const dev = this.dev;
      let value: bigint;
      if (amount === 'max') {
        const [bal, fees] = await Promise.all([this.balance(dev.address), client.estimateFeesPerGas()]);
        value = bal - 60_000n * fees.maxFeePerGas!;
        if (value <= 0n) throw new Error('Not enough HYPE to cover gas');
      } else value = amount;
      const hash = await walletFor(dev).sendTransaction({ to, value });
      await client.waitForTransactionReceipt({ hash, timeout: 120_000 });
      return hash;
    });
  }

  // ---- helpers ----

  // ---- buying a coin that is already trading ----

  /**
   * Prices buying `token` with each chosen wallet in one transaction from the active dev wallet.
   * Every wallet receives its own tokens; the dev wallet pays all of it. Charts show one buy.
   */
  async previewBuy(info: BuyInfo, picks: { address: Address; amount: bigint }[], mode: BuyMode = 'bundle'): Promise<BuyPreview> {
    if (!picks.length) throw new Error('Choose at least one wallet');
    if (picks.length > MAX_BUY_WALLETS) throw new Error(`Buy with ${MAX_BUY_WALLETS} wallets at most`);
    if (new Set(picks.map((p) => p.address.toLowerCase())).size !== picks.length) throw new Error('Each wallet can only be picked once');
    if (picks.some((p) => p.amount <= 0n)) throw new Error('Enter an amount for every wallet');
    const saved = new Set(this.vault.data.wallets.map((w) => w.address.toLowerCase()));
    if (picks.some((p) => !saved.has(p.address.toLowerCase()))) throw new Error('Buy only with wallets saved here');
    const token = getAddress(info.token);
    const dev = this.dev.address;
    const pools = await hypePoolsFor(token);
    if (!pools.length) throw new Error(`$${info.symbol} has no HYPE pool Myrimdon can buy through. Buy it on ${info.venue} instead`);
    const spend = picks.reduce((a, p) => a + p.amount, 0n);
    const fee = feeFor(spend);
    const before = await Promise.all(picks.map((p) => client.readContract({ address: token, abi: erc20, functionName: 'balanceOf', args: [p.address] })));
    // Price the whole plan on every HYPE pool and keep the one that gives the most tokens.
    const tried = await mapLimit(pools, 4, async (pool) => {
      try {
        const rets = decodeExecute(await this.simulate(dev, encodeExecute(buyCalls(token, pool, picks, picks.map(() => 0n), fee, true))));
        const outs = picks.map((_, i) => num(rets[rets.length - picks.length + i]!) - before[i]!);
        return { pool, outs, total: outs.reduce((a, b) => a + b, 0n) };
      } catch {
        return null;
      }
    });
    const ranked = tried.filter((t): t is NonNullable<typeof t> => !!t && t.total > 0n).sort((a, b) => (b.total > a.total ? 1 : b.total < a.total ? -1 : 0));
    // Best price first, keep the first pool whose real transaction would go through: some hooks
    // allow a priced call but refuse the actual buy.
    let best: (typeof ranked)[number] | undefined;
    let minOuts: bigint[] = [];
    let est: bigint | null = null;
    for (const r of ranked) {
      const floors = r.outs.map((o) => minus(o, SLIPPAGE_BPS));
      const data = encodeExecute(buyCalls(token, r.pool, picks, floors, fee, false));
      est = await client.estimateGas({ account: dev, to: dev, data, stateOverride: [{ address: dev, code: kitCode, balance: BIG }] }).catch(() => null);
      // A node that can't estimate with the kit code in place: check the exact call instead, with room to spare.
      if (!est) est = await this.simulate(dev, data).then(() => 900_000n + 300_000n * BigInt(picks.length), () => null);
      if (est) {
        best = r;
        minOuts = floors;
        break;
      }
    }
    if (!best || !est) throw new Error(`No pool would sell $${info.symbol} for HYPE right now. Nothing was bought`);
    const [balance, fees, supply] = await Promise.all([
      this.balance(dev),
      client.estimateFeesPerGas(),
      client.readContract({ address: token, abi: erc20, functionName: 'totalSupply' }),
    ]);
    const maxFee = fees.maxFeePerGas ?? 0n;
    let gasUnits = (est * 13n) / 10n + 50_000n;
    let gasCost = gasUnits * maxFee;
    let devNeeded = spend + fee + gasCost;
    let walletShort = picks.map(() => 0n);
    let buyGas = SEPARATE_BUY_GAS;
    if (mode === 'separate') {
      // Each wallet sends its own buy and pays its own gas. The dev wallet first tops up only
      // the wallets that are short, and pays the kit fee, in one transaction.
      const own = picks[0]!;
      const one = await client
        .estimateGas({ account: own.address, to: best.pool.router, value: own.amount, data: encodeWalletBuy(token, best.pool, own.amount, 0n, own.address, deadlineIn(300)), stateOverride: [{ address: own.address, balance: BIG }] })
        .catch(() => null);
      buyGas = one ? (one * 13n) / 10n + 40_000n : SEPARATE_BUY_GAS;
      // The buys can land in any order, and a later one gets a little less, so every floor
      // uses the worst rate in the quote.
      const scale = 10n ** 18n;
      const worst = picks.reduce<bigint | null>((m, p, i) => { const r = (best!.outs[i]! * scale) / p.amount; return m === null || r < m ? r : m; }, null) ?? 0n;
      minOuts = picks.map((p) => minus((p.amount * worst) / scale, SLIPPAGE_BPS));
      const sepMax = separateMaxFee(fees);
      const bals = await Promise.all(picks.map((p) => this.balance(p.address)));
      walletShort = picks.map((p, i) => {
        if (p.address.toLowerCase() === dev.toLowerCase()) return 0n;
        const need = p.amount + buyGas * sepMax;
        return need > bals[i]! ? need - bals[i]! : 0n;
      });
      const funding = walletShort.some((x) => x > 0n) || fee > 0n;
      gasUnits = funding ? 60_000n + 40_000n * BigInt(picks.length) : 0n;
      gasCost = gasUnits * maxFee + BigInt(picks.length) * buyGas * sepMax;
      const devPick = picks.find((p) => p.address.toLowerCase() === dev.toLowerCase());
      devNeeded = fee + walletShort.reduce((a, b) => a + b, 0n) + gasUnits * maxFee + (devPick ? devPick.amount + buyGas * sepMax : 0n);
    }
    const labels = new Map(this.vault.data.wallets.map((w) => [w.address.toLowerCase(), w.address.toLowerCase() === dev.toLowerCase() ? 'Dev wallet' : w.label]));
    return {
      info: { ...info, token },
      pool: best.pool,
      wallets: picks.map((p, i) => ({ address: p.address, label: labels.get(p.address.toLowerCase()) ?? short(p.address), amount: p.amount, out: best.outs[i]!, minOut: minOuts[i]!, pct: pctOf(best.outs[i]!, supply) })),
      spend,
      fee,
      gasUnits,
      gasCost,
      devNeeded,
      balance,
      enough: balance >= devNeeded,
      dev,
      mode,
      walletShort,
      buyGas,
    };
  }

  /**
   * Sends a priced buy. The coin then shows with your launches, ready to sell or take profit.
   * `failed` names the wallets whose separate buy did not go through (their HYPE stays in them).
   */
  async buy(p: BuyPreview, onSent?: (hash: Hex) => void): Promise<{ launch: StoredLaunch; failed: string[] }> {
    return this.exclusive(async () => {
      const dev = this.dev;
      if (dev.address !== p.dev) throw new Error('The dev wallet changed since this preview. Preview again');
      await ensureKitDeployed(dev);
      const keys = new Map(this.vault.data.wallets.map((w) => [w.address.toLowerCase(), w.key]));
      const others = p.wallets.filter((w) => w.address.toLowerCase() !== dev.address.toLowerCase());
      const signed = await Promise.all(others.map(async (w) => {
        const key = keys.get(w.address.toLowerCase());
        if (!key) throw new Error(`${w.label} is no longer saved here`);
        const account = privateKeyToAccount(key);
        return { address: account.address, key, sig: await signController(account, dev.address, elysium.id) };
      }));
      let hash: Hex;
      let block: bigint;
      const failed: string[] = [];
      let separate: { hashes: (Hex | null)[]; blocks: (string | null)[] } | null = null;
      if (p.mode === 'separate') {
        // 1. Top up the wallets that are short and pay the kit fee, in one transaction.
        const funding: { target: Address; value: bigint; data: Hex }[] = p.wallets.map((w, i) => ({ target: w.address, value: p.walletShort[i] ?? 0n, data: '0x' as Hex })).filter((c) => c.value > 0n);
        if (p.fee > 0n && FEE_WALLET) funding.push({ target: FEE_WALLET, value: p.fee, data: '0x' });
        if (funding.length) {
          const fh = await sendAsKit(dev, encodeExecute(funding));
          const fr = await client.waitForTransactionReceipt({ hash: fh, timeout: 120_000 });
          if (fr.status !== 'success') throw new Error('Could not top up the wallets. Nothing was bought');
        }
        // 2. Every wallet signs its own buy; all of them go out at once.
        const fees = await client.estimateFeesPerGas();
        const maxFeePerGas = separateMaxFee(fees);
        const maxPriorityFeePerGas = (fees.maxPriorityFeePerGas ?? 0n) * 2n + 1n;
        const raws = await Promise.all(p.wallets.map(async (w) => {
          const key = keys.get(w.address.toLowerCase());
          if (!key) throw new Error(`${w.label} is no longer saved here`);
          const account = privateKeyToAccount(key);
          const nonce = await client.getTransactionCount({ address: account.address, blockTag: 'pending' });
          return account.signTransaction({
            chainId: elysium.id,
            type: 'eip1559',
            to: p.pool.router,
            value: w.amount,
            data: encodeWalletBuy(p.info.token, p.pool, w.amount, w.minOut, account.address, deadlineIn(300)),
            nonce,
            gas: p.buyGas,
            maxFeePerGas,
            maxPriorityFeePerGas,
          });
        }));
        // A send error can mean the RPC lost its reply after taking the transaction: keep its hash and wait for it.
        const hashes = await Promise.all(raws.map((raw) => client.sendRawTransaction({ serializedTransaction: raw }).catch(() => keccak256(raw))));
        onSent?.(hashes[0]!);
        const receipts = await Promise.all(hashes.map((h) => client.waitForTransactionReceipt({ hash: h, timeout: 120_000 }).then((r) => (r.status === 'success' ? r : null), () => null)));
        receipts.forEach((r, i) => { if (!r) failed.push(p.wallets[i]!.label); });
        const first = receipts.findIndex((r) => !!r);
        if (first < 0) throw new Error('No wallet buy went through. The price moved more than 5%. HYPE sent to the wallets stays in them');
        hash = hashes[first]!;
        block = receipts[first]!.blockNumber;
        const byAddress = new Map(p.wallets.map((w, i) => [w.address.toLowerCase(), i]));
        separate = {
          hashes: signed.map((s) => { const i = byAddress.get(s.address.toLowerCase())!; return receipts[i] ? hashes[i]! : null; }),
          blocks: signed.map((s) => { const i = byAddress.get(s.address.toLowerCase())!; return receipts[i] ? receipts[i]!.blockNumber.toString() : null; }),
        };
      } else {
        const calls = buyCalls(p.info.token, p.pool, p.wallets, p.wallets.map((w) => w.minOut), p.fee, false);
        hash = await sendAsKit(dev, encodeExecute(calls), [], { gas: p.gasUnits });
        onSent?.(hash);
        const r = await client.waitForTransactionReceipt({ hash, timeout: 120_000 });
        if (r.status !== 'success') throw new Error('The buy did not go through. The price moved more than 5%, and nothing was bought');
        block = r.blockNumber;
      }
      const devAmount = p.wallets.find((w) => w.address.toLowerCase() === dev.address.toLowerCase())?.amount ?? 0n;
      const existing = this.vault.data.launches.find((l) => l.bought && l.token && getAddress(l.token) === p.info.token && l.dev === dev.address && !l.archived);
      if (existing) {
        await this.vault.update(() => {
          for (const w of signed) if (!existing.wallets.some((x) => x.address === w.address)) existing.wallets.push(w);
          existing.pool = p.pool;
        });
        return { launch: existing, failed };
      }
      const ours = (['montra', 'elyspump', 'kleos', 'perpme', 'pangea'] as const).find((id) => id === p.info.launchpad);
      const record: StoredLaunch = {
        id: crypto.randomUUID(),
        name: p.info.name,
        symbol: p.info.symbol,
        image: p.info.image,
        launchpad: ours,
        venue: p.info.venue,
        token: p.info.token,
        txHash: hash,
        block: block.toString(),
        status: 'live',
        devBuy: devAmount.toString(),
        eachBuy: (others[0]?.amount ?? 0n).toString(),
        buyMode: p.mode,
        separateBuyHashes: separate?.hashes,
        separateBuyBlocks: separate?.blocks,
        createdAt: Date.now(),
        wallets: signed,
        dev: dev.address,
        bought: true,
        pool: p.pool,
      };
      await this.vault.update((v) => v.launches.push(record));
      return { launch: record, failed };
    });
  }

  /**
   * Builds sell legs for the given wallets.
   * @param walletIndices - optional filter: -1 = dev, 0..N-1 = bundle wallets. Omit for all.
   */
  private async sellLegs(l: StoredLaunch, pct: number, walletIndices?: number[]): Promise<SellLeg[]> {
    if (![25, 50, 100].includes(pct)) throw new Error('Choose 25%, 50% or 100%');
    if (walletIndices && (!walletIndices.length || walletIndices.some(i => !Number.isInteger(i) || i < -1 || i >= l.wallets.length))) throw new Error('Choose valid wallets to sell');
    const allHolders = [
      { address: l.dev!, sig: '0x' as Hex, idx: -1 },
      ...l.wallets.map((w, i) => ({ address: w.address, sig: w.sig, idx: i })),
    ];
    const holders = walletIndices === undefined ? allHolders : allHolders.filter((h) => walletIndices.includes(h.idx));
    const bals = await Promise.all(holders.map((h) => client.readContract({ address: l.token!, abi: erc20, functionName: 'balanceOf', args: [h.address] })));
    const legs: SellLeg[] = [];
    holders.forEach((h, i) => {
      const bal = bals[i]!;
      const amount = (bal * BigInt(pct)) / 100n;
      // Zero is the contract's sell-everything sentinel: never send it for rounded dust.
      if (bal > 0n && (pct === 100 || amount > 0n)) legs.push({ wallet: h.address, amount: pct === 100 ? 0n : amount, minOut: 0n, sig: h.sig });
    });
    return legs;
  }

  /** eth_call as `dev` with KitAccount code in place, like after EIP-7702. No money moves. */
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

// ---- buying live coins ----

/** Looks up a coin's HYPE pools ahead of a preview, so pricing is quicker. */
export const warmPools = (token: Address) => hypePoolsFor(getAddress(token)).then(() => undefined, () => undefined);

/** At most 10 wallets in one buy: the dev wallet and nine others, as at launch. */
export const MAX_BUY_WALLETS = MAX_WALLETS + 1;

export interface BuyInfo {
  token: Address;
  name: string;
  symbol: string;
  image: string;
  launchpad: string;
  venue: string;
  poolIds: Hex[];
}

export interface BuyPreview {
  info: BuyInfo;
  pool: Pool;
  wallets: { address: Address; label: string; amount: bigint; out: bigint; minOut: bigint; pct: number }[];
  spend: bigint;
  fee: bigint;
  gasUnits: bigint;
  gasCost: bigint;
  devNeeded: bigint;
  balance: bigint;
  enough: boolean;
  dev: Address;
  /** bundle: one transaction from the dev wallet. separate: each wallet sends its own buy. */
  mode: BuyMode;
  /** separate: HYPE the dev wallet sends each wallet first (0 when it already has enough) */
  walletShort: bigint[];
  /** separate: gas limit of each wallet's own buy */
  buyGas: bigint;
}

export type BuyMode = 'bundle' | 'separate';

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const balanceOfAbi = parseAbi(['function balanceOf(address) view returns (uint256)']);

/** One buy per wallet through the Universal Router, then the kit fee. With `measure`, each wallet's balance is read after. */
function buyCalls(token: Address, pool: Pool, picks: { address: Address; amount: bigint }[], minOuts: bigint[], fee: bigint, measure: boolean) {
  const deadline = deadlineIn(300);
  const calls: { target: Address; value: bigint; data: Hex }[] = picks.map((p, i) => ({
    target: pool.router,
    value: p.amount,
    data: encodeWalletBuy(token, pool, p.amount, minOuts[i] ?? 0n, p.address, deadline),
  }));
  if (fee > 0n && FEE_WALLET) calls.push({ target: FEE_WALLET, value: fee, data: '0x' });
  if (measure) for (const p of picks) calls.push({ target: token, value: 0n, data: encodeFunctionData({ abi: balanceOfAbi, functionName: 'balanceOf', args: [p.address] }) });
  return calls;
}

/** Runs `fn` over `xs`, at most `n` at a time, keeping the order. */
async function mapLimit<T, R>(xs: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(xs.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => {
    while (next < xs.length) {
      const i = next++;
      out[i] = await fn(xs[i]!);
    }
  }));
  return out;
}

const poolCache = new Map<string, { pool: Pool; id: Hex }[]>();
const extsloadAbi = parseAbi(['function extsload(bytes32[] slots) view returns (bytes32[])']);
/** Uniswap v4 PoolManager keeps each pool's state at keccak256(id, 6); in-range liquidity is 3 slots on. */
const POOLS_SLOT = 6n;

/**
 * The native-HYPE v4 pools for a coin, deepest first (at most `keep`): every pool the pool manager
 * initialised for the HYPE / coin pair, ranked by in-range liquidity.
 */
async function hypePoolsFor(token: Address, keep = 3): Promise<Pool[]> {
  const pad = launchpadFor('montra');
  const key = token.toLowerCase();
  let pools = poolCache.get(key);
  if (!pools) {
    const logs = await logsClient.getLogs({ address: pad.poolManager, event: initializeEvent, args: { currency0: zeroAddress, currency1: token }, fromBlock: 0n, toBlock: 'latest' });
    pools = logs
      .filter((l) => l.args.id && l.args.hooks !== undefined && l.args.fee !== undefined && l.args.tickSpacing !== undefined)
      .map((l) => ({ id: l.args.id!, pool: { router: pad.pool.router, fee: Number(l.args.fee), tickSpacing: Number(l.args.tickSpacing), hooks: l.args.hooks! } }));
    poolCache.set(key, pools);
  }
  // One read for every pool's liquidity.
  let words: Hex[] = [];
  try {
    const slots = pools.map((p) => numberToHex(BigInt(keccak256(encodeAbiParameters(parseAbiParameters('bytes32, uint256'), [p.id, POOLS_SLOT]))) + 3n, { size: 32 }));
    words = slots.length ? ((await client.readContract({ address: pad.poolManager, abi: extsloadAbi, functionName: 'extsload', args: [slots] })) as Hex[]) : [];
  } catch {
    /* rank them as equal */
  }
  const ranked = pools.map((p, i) => ({ pool: p.pool, liquidity: words[i] ? BigInt(words[i]!) & ((1n << 128n) - 1n) : 0n }));
  // Pools whose liquidity lives in a hook read as zero here, so they still fill any spare places.
  return ranked
    .sort((a, b) => (b.liquidity > a.liquidity ? 1 : b.liquidity < a.liquidity ? -1 : 0))
    .slice(0, keep)
    .map((r) => r.pool);
}

function tokenFromLogs(logs: { address: Address; topics: [Hex, ...Hex[]] | []; data: Hex }[], hook: Address): Address | null {
  const poolManager = launchpadFor('montra').poolManager;
  for (const l of logs) {
    if (l.address.toLowerCase() !== poolManager.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: [initializeEvent], data: l.data, topics: l.topics as [Hex, ...Hex[]] });
      if (ev.args.hooks.toLowerCase() === hook.toLowerCase()) return ev.args.currency1;
    } catch {
      /* other events */
    }
  }
  return null;
}
