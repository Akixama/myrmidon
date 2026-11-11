// Fork test: buy a live coin with three wallets in one transaction, then sell from one of them.
// npx hardhat node --port 8547 (repo root), then: node buy-fork.mjs
import { build } from 'esbuild';
import { writeFile, unlink } from 'node:fs/promises';
const bundle = await build({ stdin: { contents: `
import assert from 'node:assert/strict';
import { parseEther, formatEther, numberToHex, keccak256, encodeAbiParameters, parseAbiParameters } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { Engine } from './src/engine/engine';
import { client } from './src/engine/chain';
import { tokenInfo } from './src/engine/agora';
const keys = [generatePrivateKey(), generatePrivateKey(), generatePrivateKey()];
const wallets = keys.map((key, i) => ({ address: privateKeyToAccount(key).address, key, label: 'Wallet ' + (i + 1), imported: false, createdAt: 0 }));
const data = { dev: keys[0], wallets, launches: [], takeProfits: [] };
const payout = privateKeyToAccount(generatePrivateKey()).address;
const vault = { account: payout, data, update: async (f) => { f(data); } };
const e = new Engine(vault);
const live = !!process.env.LIVE;
if (!live) await client.request({ method: 'evm_mine', params: [] });
if (!live) await client.request({ method: 'hardhat_setBalance', params: [wallets[0].address, numberToHex(parseEther('50'))] });
for (const addr of (process.env.TOKENS ?? '').split(',')) {
  const t = await tokenInfo(addr);
  console.log('---', t.symbol, t.launchpad, 'pools', t.pools.length);
  const ids = process.env.POOL ? [process.env.POOL] : t.pools.map((p) => p.pool);
  const info = { token: t.address, name: t.name, symbol: t.symbol, image: '', launchpad: t.launchpad, venue: t.launchpad, poolIds: ids };
  const t0 = Date.now();
  const picks = wallets.map((w, i) => ({ address: w.address, amount: parseEther(['0.3', '0.2', '0.1'][i]) }));
  if (process.env.OWN) picks[0] = { address: payout, amount: parseEther('0.3') }; // the connected wallet instead of the dev wallet
  const p = await e.previewBuy(info, picks, process.env.MODE ?? 'bundle');
  console.log('preview ms', Date.now() - t0, 'route', p.route, p.venue, 'feeBps', p.routeFeeBps, 'pool', p.pool, 'gas', p.gasUnits, 'fee', formatEther(p.fee), 'pcts', p.wallets.map((w) => w.pct));
  const id = p.pool ? keccak256(encodeAbiParameters(parseAbiParameters('address,address,uint24,int24,address'), ['0x0000000000000000000000000000000000000000', t.address, p.pool.fee, p.pool.tickSpacing, p.pool.hooks])) : 'agora route';
  console.log('best pool id', id);
  if (live) continue;
  const res = await e.buy(p);
  const rec = res.launch;
  console.log('mode', p.mode, 'failed', res.failed, 'short', p.walletShort.map(String), 'buyGas', p.buyGas);
  if (p.mode === 'separate') { const hs = rec.separateBuyHashes; console.log('separate hashes', hs?.length, 'blocks', rec.separateBuyBlocks); }
  const holders = process.env.OWN ? [payout, wallets[1].address, wallets[2].address] : wallets.map((w) => w.address);
  const bals = await Promise.all(holders.map((w) => client.readContract({ address: t.address, abi: [{ type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] }], functionName: 'balanceOf', args: [w] })));
  console.log('got', bals.map(String), 'expected', p.wallets.map((w) => String(w.out)), 'floor', p.wallets.map((w) => String(w.minOut)));
  bals.forEach((b, i) => assert.ok(b > 0n, 'wallet ' + i + ' got its tokens'));
  console.log('bought, balances', bals.map(String), 'record wallets', rec.wallets.length, 'bought', rec.bought);
  const before = await client.getBalance({ address: payout });
  const s = await e.sell(rec, 100, [0]);
  const after = await client.getBalance({ address: payout });
  console.log('sold wallet 2: received', formatEther(s.received), 'payout delta', formatEther(after - before));
  assert.ok(s.received > 0n);
  const again = await e.previewBuy(info, [{ address: wallets[1].address, amount: parseEther('0.05') }]);
  const rec2 = (await e.buy(again)).launch;
  assert.equal(rec2.id, rec.id, 'second buy merges into the same coin');
  console.log('second buy merged ok');
}
console.log('fork buy test passed');
`, resolveDir: process.cwd(), loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', write: false, define: { 'import.meta.env': JSON.stringify({ VITE_RPC_URLS: process.env.RPC ?? 'http://127.0.0.1:8547', VITE_FEE_WALLET: '0x000000000000000000000000000000000000dEaD', VITE_FEE_BPS: '200', DEV_DEBUG: '1' }) }, alias: { '@core': new URL('../src', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1') } });
await writeFile('.buy-fork.mjs', 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);\n' + bundle.outputFiles[0].text);
try { await import('./.buy-fork.mjs'); } finally { await unlink('.buy-fork.mjs'); }
