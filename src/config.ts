import 'dotenv/config';
import { getAddress, type Address } from 'viem';
import { z } from 'zod';

const schema = z.object({
  BOT_TOKEN: z.string().min(20),
  // 32 bytes as hex or base64. Losing it means losing every wallet's key: back it up.
  MASTER_KEY: z.string().min(32),
  // Postgres (e.g. Supabase). Leave empty only for a quick local try: data is then lost on restart.
  DATABASE_URL: z.string().optional(),
  ELYSIUM_CHAIN_ID: z.coerce.number().default(99901),
  // Comma-separated; the first that answers is used.
  ELYSIUM_RPC_URL: z.string().default('https://rpc.agoradex.app,https://rpc.thekleos.xyz/rpc,https://rpc-live.elysp.com'),
  ELYSIUM_EXPLORER_URL: z.string().default('https://elysium.kinetiq.xyz/explorer'),
  // Your wallet for the kit fee. No fee is taken while it's empty.
  FEE_WALLET: z.string().optional(),
  FEE_BPS: z.coerce.number().int().min(0).max(500).default(200), // 2% of the HYPE spent on a launch
  // Bundle wallets per launch; with the dev wallet that makes 10 in total.
  MAX_WALLETS: z.coerce.number().int().min(1).max(9).default(9),
  SLIPPAGE_BPS: z.coerce.number().int().min(0).max(5000).default(500),
  // Optional: lets users send a photo for the token image (uploaded to IPFS through Pinata).
  PINATA_JWT: z.string().optional(),
  PORT: z.coerce.number().default(3000),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Missing or invalid settings:\n' + parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n'));
  process.exit(1);
}
const e = parsed.data;

export const config = {
  ...e,
  rpcUrls: e.ELYSIUM_RPC_URL.split(',').map((s) => s.trim()).filter(Boolean),
  feeWallet: e.FEE_WALLET ? (getAddress(e.FEE_WALLET) as Address) : undefined,
};
