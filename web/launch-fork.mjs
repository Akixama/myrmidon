// Fork test: launch on a given launchpad with a dev buy and bundle wallets, in both buy modes.
// npx hardhat node --port 8547 (repo root), then: PAD=zyora MODE=bundle node launch-fork.mjs
import { build } from 'esbuild';
import { writeFile, unlink } from 'node:fs/promises';
const bundle = await build({ stdin: { contents: `
import assert from 'node:assert/strict';
import { parseEther, formatEther, numberToHex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { Engine } from './src/engine/engine';
import { client } from './src/engine/chain';
const keys = [generatePrivateKey(), generatePrivateKey(), generatePrivateKey()];
const wallets = keys.map((key, i) => ({ address: privateKeyToAccount(key).address, key, label: 'Wallet ' + (i + 1), imported: false, createdAt: 0 }));
const data = { dev: keys[0], wallets, launches: [], takeProfits: [] };
const vault = { account: privateKeyToAccount(generatePrivateKey()).address, data, update: async (f) => { f(data); } };
const e = new Engine(vault);
const live = !!process.env.LIVE;
if (!live) await client.request({ method: 'evm_mine', params: [] });
if (!live) await client.request({ method: 'hardhat_setBalance', params: [wallets[0].address, numberToHex(parseEther('50'))] });
const pad = process.env.PAD ?? 'zyora';
const draft = { launchpad: pad, name: 'Myrimdon Test', symbol: 'MYRT', image: '', description: 'fork test', website: '', x: '', telegram: '', montraCategory: 0, buyFeeBps: Number(process.env.TAX ?? 0), sellFeeBps: Number(process.env.TAX ?? 0), devBuy: parseEther('0.1'), wallets: 2, eachBuy: parseEther('0.1'), walletBuys: [parseEther('0.2'), parseEther('0.1')], buyMode: process.env.MODE ?? 'bundle', useWallets: [wallets[1].address, wallets[2].address] };
const t0 = Date.now();
const p = await e.preview(draft);
console.log('preview', Date.now() - t0, 'ms token', p.token, 'dev%', p.devPct, 'wallet%', p.walletPct, 'gas', p.launchGasUnits, 'devNeeded', formatEther(p.devNeeded));
if (live) { console.log('preview only (live chain): passed'); process.exit(0); }
const l = await e.launchToken(p);
const erc = [{ type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] }];
const bals = await Promise.all(wallets.map((w) => client.readContract({ address: l.token, abi: erc, functionName: 'balanceOf', args: [w.address] })));
console.log('status', l.status, 'token', l.token, 'block', l.block, 'route', l.route, 'balances', bals.map((b) => formatEther(b)), 'separate', l.separateBuyBlocks);
assert.equal(l.status, 'live');
bals.forEach((b, i) => assert.ok(b > 0n, 'wallet ' + i + ' holds tokens'));
if (process.env.SELL) { const r = await e.sell(l, 100, [0]); console.log('sold wallet 2 for', formatEther(r.received), 'HYPE'); assert.ok(r.received > 0n); }
console.log('launch fork test passed');
`, resolveDir: process.cwd(), loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', write: false, define: { 'import.meta.env': JSON.stringify({ VITE_RPC_URLS: process.env.RPC ?? 'http://127.0.0.1:8547', VITE_FEE_WALLET: '0x000000000000000000000000000000000000dEaD', VITE_FEE_BPS: '200' }) }, alias: { '@core': new URL('../src', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1') } });
await writeFile('.launch-fork.mjs', 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);\n' + bundle.outputFiles[0].text);
try { await import('./.launch-fork.mjs'); } finally { await unlink('.launch-fork.mjs'); }
