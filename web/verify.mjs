import { build } from 'esbuild';
import { writeFile, unlink } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import upload from './api/upload-image.mjs';

const bundle = await build({ stdin: { contents: `
import assert from 'node:assert/strict';
import { Engine } from './src/engine/engine';
import { client } from './src/engine/chain';
const e = new Engine({} as any);
const dev = '0x1111111111111111111111111111111111111111';
const a = '0x2222222222222222222222222222222222222222';
const b = '0x3333333333333333333333333333333333333333';
const launch = { dev, token: a, wallets: [{ address: a, sig: '0x' }, { address: b, sig: '0x' }] } as any;
client.readContract = async () => 100n;
assert.deepEqual((await (e as any).sellLegs(launch, 50, [1])).map(x => [x.wallet, x.amount]), [[b, 50n]]);
assert.deepEqual((await (e as any).sellLegs(launch, 100, [-1])).map(x => [x.wallet, x.amount]), [[dev, 0n]]);
assert.equal((await (e as any).sellLegs(launch, 25, [0, 1])).length, 2);
await assert.rejects(() => (e as any).sellLegs(launch, 0, [0]));
await assert.rejects(() => (e as any).sellLegs(launch, 25, [2]));
await assert.rejects(() => (e as any).sellLegs(launch, 25, []));
client.readContract = async () => 1n;
assert.equal((await (e as any).sellLegs(launch, 25, [0])).length, 0, 'dust must not sell the whole balance');
console.log('Wallet selection, percentage validation and dust checks passed');
`, resolveDir: process.cwd(), loader: 'ts' }, bundle: true, platform: 'node', format: 'esm', write: false, define: { 'import.meta.env': '{}' }, alias: { '@core': new URL('../src', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1') } });
await writeFile('.verify-engine.mjs', 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);\n' + bundle.outputFiles[0].text);
try { await import('./.verify-engine.mjs'); } finally { await unlink('.verify-engine.mjs'); }

const oldFetch = globalThis.fetch;
const oldToken = process.env.PINATA_JWT;
const invoke = async (mime, bytes, method = 'POST') => {
  const req = Readable.from([bytes]);
  req.method = method; req.headers = { origin: 'https://myrmidon.test', host: 'myrmidon.test', 'content-type': mime };
  const result = {};
  const res = { setHeader() {}, status(n) { result.status = n; return this; }, json(body) { result.body = body; return this; } };
  await upload(req, res); return result;
};
try {
  delete process.env.PINATA_JWT;
  assert.equal((await invoke('image/png', Buffer.alloc(0))).status, 503);
  process.env.PINATA_JWT = 'test-only';
  assert.equal((await invoke('image/svg+xml', Buffer.from('<svg/>'))).status, 415);
  assert.equal((await invoke('image/png', Buffer.from('not an image'))).status, 415);
  assert.equal((await invoke('image/png', Buffer.alloc(3 * 1024 * 1024 + 1))).status, 413);
  assert.equal((await invoke('image/png', Buffer.alloc(0), 'GET')).status, 405);
  globalThis.fetch = async (_url, options) => {
    assert.equal(options.body.get('network'), 'public');
    return { ok: true, json: async () => ({ data: { cid: 'bafytest123' } }) };
  };
  assert.deepEqual((await invoke('image/png', Buffer.from('89504e470d0a1a0a', 'hex'))).body, { url: 'ipfs://bafytest123' });
  console.log('Image validation, missing configuration and upload response checks passed');
} finally {
  globalThis.fetch = oldFetch;
  if (oldToken === undefined) delete process.env.PINATA_JWT; else process.env.PINATA_JWT = oldToken;
}
