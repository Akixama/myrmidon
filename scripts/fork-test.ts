// Full run of the bot's own code (minus Telegram) against a local fork of Elysium mainnet:
// real 7702 transactions, real launchpad contracts, fake money.
//   1. start a fork:  npx hardhat node --fork https://rpc.agoradex.app --port 8547  (chainId 99901, hardfork prague)
//   2. ELYSIUM_RPC_URL=http://127.0.0.1:8547 npx tsx scripts/fork-test.ts
process.env.BOT_TOKEN ??= 'fork-test-0000000000000000000000';
process.env.MASTER_KEY ??= '11'.repeat(32);
process.env.ELYSIUM_RPC_URL ??= 'http://127.0.0.1:8547';
process.env.FEE_WALLET ??= '0x000000000000000000000000000000000000fEE1';

const { formatEther, parseEther, toHex } = await import('viem');
const { client, isDelegated, KIT_ADDRESS } = await import('../src/chain.js');
const { Kit } = await import('../src/service.js');
const { MemoryStore } = await import('../src/store.js');

let failures = 0;
const check = (ok: boolean, label: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failures++;
};
const fmt = (x: bigint) => Number(formatEther(x)).toFixed(4);

await client.request({ method: 'hardhat_mine' as never, params: ['0x1'] as never });
const kit = new Kit(new MemoryStore());
const user = 42n;
const dev = await kit.devWallet(user);
await client.request({ method: 'hardhat_setBalance' as never, params: [dev.address, toHex(parseEther('20'))] as never });
console.log('dev', dev.address, 'kit', KIT_ADDRESS);

const draft = { name: 'Fork Test', symbol: 'FORK', image: '', description: 'fork test', devBuy: parseEther('0.5'), wallets: 6, eachBuy: parseEther('0.25') };
const p = await kit.preview(user, draft);
console.log(`preview: dev ${p.devPct}%, each ~${p.eachPct[0]}%, total ${p.totalPct}%, cost ${fmt(p.spend + p.fee + p.gasCost)}`);
check(p.enough, 'preview says the balance is enough');

const feeBefore = await client.getBalance({ address: '0x000000000000000000000000000000000000fEE1' });
const l = await kit.launch(user, draft, p);
console.log('launch tx', l.txHash, 'status', l.status, 'token', l.token);
check(l.status === 'live', 'launch transaction succeeded');
check(l.token?.toLowerCase() === p.token.toLowerCase(), 'token address matches the preview');
check((await client.getCode({ address: KIT_ADDRESS }))!.length > 2, 'KitAccount got deployed');
check(await isDelegated(dev.address), 'dev wallet now points at KitAccount (7702)');
const feeAfter = await client.getBalance({ address: '0x000000000000000000000000000000000000fEE1' });
check(feeAfter - feeBefore === p.fee, `kit fee arrived (${fmt(feeAfter - feeBefore)} HYPE)`);
const r = await client.getTransactionReceipt({ hash: l.txHash! });
console.log('launch gas used', r.gasUsed);

let st = await kit.status(l);
st.holdings.forEach((h) => console.log(`  ${h.label.padEnd(10)} ${h.pct.toFixed(2)}%`));
check(st.holdings.every((h) => h.tokens > 0n), 'dev and all 6 wallets hold tokens');
check(Math.abs(st.totalPct - p.totalPct) < 0.05, `holdings match the preview (${st.totalPct}% vs ${p.totalPct}%)`);
console.log('sell-all quote', st.sellAllQuote === null ? 'n/a' : fmt(st.sellAllQuote));

const s1 = await kit.sell(l, 50);
console.log('sold 50%: received', fmt(s1.received));
st = await kit.status(l);
check(s1.received > 0n, 'sell 50% paid HYPE to the dev wallet');
const bundleWallets = await kit.bundleAccounts(l);
check((await Promise.all(bundleWallets.map((b) => isDelegated(b.account.address)))).every(Boolean), 'bundle wallets got delegated inside the sell (no gas of their own)');
check((await Promise.all(bundleWallets.map((b) => client.getBalance({ address: b.account.address })))).every((x) => x === 0n), 'bundle wallets never needed HYPE');

const devTokensBefore = st.holdings[0]!.tokens;
const bundleTotal = st.holdings.slice(1).reduce((a, h) => a + h.tokens, 0n);
await kit.collect(l);
st = await kit.status(l);
check(st.holdings.slice(1).every((h) => h.tokens === 0n), 'collect emptied every bundle wallet');
check(st.holdings[0]!.tokens === devTokensBefore + bundleTotal, 'collect moved all tokens to the dev wallet');

const s2 = await kit.sell(l, 100);
st = await kit.status(l);
console.log('sold the rest: received', fmt(s2.received));
check(st.holdings.every((h) => h.tokens === 0n), 'sell 100% left nothing');

const out = '0x000000000000000000000000000000000000dEaD';
const before = await client.getBalance({ address: out });
await kit.withdraw(user, out, 'max');
const left = await client.getBalance({ address: dev.address });
check((await client.getBalance({ address: out })) > before, `withdraw max sent HYPE out (left ${fmt(left)} for dust)`);

console.log(failures ? `\n${failures} check(s) failed` : '\nAll fork checks passed');
process.exit(failures ? 1 : 0);
