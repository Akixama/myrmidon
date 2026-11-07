// Runs the whole launch kit against live Elysium mainnet state with eth_call, so no money
// is spent: KitAccount code is placed on fresh addresses the way EIP-7702 would place it.
//   npx tsx scripts/sim.ts [devBuy] [eachBuy] [wallets]
import { createPublicClient, decodeAbiParameters, encodeFunctionData, formatEther, http, parseAbi, parseAbiParameters, parseEther, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { MAIN_LAUNCHPAD, encodeLaunch, newSalt } from '../src/launchpad.js';
import { deadlineIn, encodeExecute, encodeKitLaunch, encodeSellAll, kitAbi, kitCode, signController, type LaunchPlan } from '../src/kit.js';

const RPC = process.env.ELYSIUM_RPC_URL?.split(',')[0] ?? 'https://rpc.agoradex.app';
const CHAIN_ID = 99901;
const c = createPublicClient({ transport: http(RPC, { timeout: 30_000, retryCount: 3 }) });
const erc = parseAbi(['function balanceOf(address) view returns (uint256)', 'function totalSupply() view returns (uint256)']);

const devBuy = parseEther(process.argv[2] ?? '0.5');
const each = parseEther(process.argv[3] ?? '0.2');
const n = Number(process.argv[4] ?? 5);
const fee = parseEther('0.01');
const feeTo = privateKeyToAccount(generatePrivateKey()).address;

const dev = privateKeyToAccount(generatePrivateKey());
const bundle = Array.from({ length: n }, () => privateKeyToAccount(generatePrivateKey()));
const start = devBuy + each * BigInt(n) + fee + parseEther('5');
const overrides = [{ address: dev.address, code: kitCode, balance: start }, ...bundle.map((b) => ({ address: b.address, code: kitCode }))];

let failures = 0;
const check = (ok: boolean, label: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failures++;
};
const asSelf = (data: Hex) => c.call({ account: dev.address, to: dev.address, data, gas: 80_000_000n, stateOverride: overrides });
const reason = (e: unknown) => ((e as { shortMessage?: string; message?: string }).shortMessage ?? String(e)).split('\n').slice(0, 2).join(' ');

const plan: LaunchPlan = {
  factory: MAIN_LAUNCHPAD.factory,
  data: encodeLaunch({ name: 'Kit Test', symbol: 'KITT', image: '', description: 'simulation' }, devBuy, 0n, dev.address, newSalt('KITT')),
  devBuy,
  pool: MAIN_LAUNCHPAD.pool,
  wallets: bundle.map((b) => b.address),
  amounts: bundle.map(() => each),
  minOuts: bundle.map(() => 1n),
  feeTo,
  fee,
  deadline: deadlineIn(600),
};

console.log(`RPC ${RPC}\ndev ${dev.address}, ${n} wallets, dev buy ${formatEther(devBuy)} HYPE, ${formatEther(each)} HYPE each\n`);

// 1. Launch + bundle. Learn the token address first (same salt and caller give the same address).
const r1 = await asSelf(encodeKitLaunch(plan));
const token = decodeAbiParameters(parseAbiParameters('address'), r1.data!)[0] as Address;
console.log('token', token);

// 2. Launch, read balances, sell everything from all wallets, read balances again: one call.
const sigs = await Promise.all(bundle.map((b) => signController(b, dev.address, CHAIN_ID)));
const holders: Address[] = [dev.address, ...plan.wallets];
const reads = holders.map((h) => ({ target: token, value: 0n, data: encodeFunctionData({ abi: erc, functionName: 'balanceOf', args: [h] }) }));
const sells = [{ wallet: dev.address, amount: 0n, minOut: 0n, sig: '0x' as Hex }, ...bundle.map((b, i) => ({ wallet: b.address, amount: 0n, minOut: 0n, sig: sigs[i]! }))];
const calls = [
  { target: dev.address, value: 0n, data: encodeKitLaunch(plan) },
  ...reads,
  { target: token, value: 0n, data: encodeFunctionData({ abi: erc, functionName: 'totalSupply' }) },
  { target: dev.address, value: 0n, data: encodeSellAll(token, MAIN_LAUNCHPAD.pool, sells, dev.address, 1n, deadlineIn(600)) },
  ...reads,
];
const r2 = await asSelf(encodeExecute(calls));
const rets = (await import('viem')).decodeFunctionResult({ abi: kitAbi, functionName: 'execute', data: r2.data! }) as Hex[];
const num = (h: Hex) => decodeAbiParameters(parseAbiParameters('uint256'), h)[0] as bigint;
const before = rets.slice(1, 1 + holders.length).map(num);
const supply = num(rets[1 + holders.length]!);
const received = num(rets[2 + holders.length]!);
const after = rets.slice(3 + holders.length).map(num);
const pct = (x: bigint) => `${(Number((x * 1_000_000n) / supply) / 10_000).toFixed(2)}%`;

console.log('\nAfter launch:');
holders.forEach((h, i) => console.log(`  ${i === 0 ? 'dev     ' : `wallet ${i}`}  ${pct(before[i]!)}`));
const total = before.reduce((a, b) => a + b, 0n);
console.log(`  total     ${pct(total)}`);
check(decodeAbiParameters(parseAbiParameters('address'), rets[0]!)[0] === token, 'token address is the same in both runs');
check(before[0]! > 0n, 'dev wallet got the dev buy');
check(before.slice(1).every((b) => b > 0n), 'every bundle wallet got tokens');

const spent = devBuy + each * BigInt(n);
console.log(`\nSell all: spent ${formatEther(spent)} HYPE, got back ${formatEther(received)} HYPE`);
check(after.every((b) => b === 0n), 'every wallet sold to zero');
check(received > 0n, 'HYPE came back to the dev wallet');

// 3. Safety: nobody else can drive the wallets.
const stranger = privateKeyToAccount(generatePrivateKey()).address;
const asStranger = (to: Address, data: Hex) => c.call({ account: stranger, to, data, gas: 30_000_000n, stateOverride: overrides });
await asStranger(dev.address, encodeKitLaunch(plan)).then(
  () => check(false, 'stranger cannot call launch on the dev wallet'),
  (e) => check(true, `stranger cannot call launch on the dev wallet (${reason(e).slice(0, 60)})`),
);
const sellForData = (sig: Hex) =>
  encodeFunctionData({ abi: kitAbi, functionName: 'sellFor', args: [token, MAIN_LAUNCHPAD.pool, 0n, 0n, stranger, deadlineIn(600), sig] });
await asStranger(bundle[0]!.address, sellForData(sigs[0]!)).then(
  () => check(false, "stranger cannot reuse a bundle wallet's signature"),
  (e) => check(true, `stranger cannot reuse a bundle wallet's signature (${reason(e).slice(0, 60)})`),
);
const sweepData = encodeFunctionData({ abi: kitAbi, functionName: 'sweepFor', args: ['0x0000000000000000000000000000000000000000', 0n, stranger, '0x'] });
await asStranger(bundle[0]!.address, sweepData).then(
  () => check(false, 'stranger cannot sweep a bundle wallet'),
  (e) => check(true, `stranger cannot sweep a bundle wallet (${reason(e).slice(0, 60)})`),
);

console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
