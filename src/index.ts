import { createServer } from 'node:http';
import { makeBot } from './bot.js';
import { client, KIT_ADDRESS } from './chain.js';
import { config } from './config.js';
import { Kit } from './service.js';
import { MemoryStore, PgStore } from './store.js';

const store = config.DATABASE_URL ? new PgStore(config.DATABASE_URL) : new MemoryStore();
if (!config.DATABASE_URL) console.warn('No DATABASE_URL: using memory only. Wallets are LOST on restart. Never use this with real money.');
await store.init();

const chainId = await client.getChainId();
if (chainId !== config.ELYSIUM_CHAIN_ID) throw new Error(`RPC is on chain ${chainId}, expected ${config.ELYSIUM_CHAIN_ID}`);
console.log(`Elysium chain ${chainId}; KitAccount at ${KIT_ADDRESS}`);

const kit = new Kit(store);
const bot = makeBot(kit);

// Health check for the host (and an uptime pinger to keep a free instance awake).
createServer((req, res) => {
  res.writeHead(req.url === '/health' ? 200 : 404, { 'content-type': 'text/plain' });
  res.end(req.url === '/health' ? 'ok' : 'not found');
}).listen(config.PORT);

await bot.api.setMyCommands([
  { command: 'start', description: 'Home' },
  { command: 'launch', description: 'New launch' },
  { command: 'cancel', description: 'Cancel what you were doing' },
]);
bot.start({ drop_pending_updates: true, onStart: (me) => console.log(`@${me.username} running`) });

for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => void bot.stop().then(() => process.exit(0)));
