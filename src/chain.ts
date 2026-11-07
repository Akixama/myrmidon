import {
  concat,
  createPublicClient,
  createWalletClient,
  defineChain,
  fallback,
  getContractAddress,
  http,
  keccak256,
  type Address,
  type Hex,
  type PrivateKeyAccount,
  type SignedAuthorization,
} from 'viem';
import { config } from './config.js';
import compiled from './contracts/compiled.json' with { type: 'json' };

export const elysium = defineChain({
  id: config.ELYSIUM_CHAIN_ID,
  name: 'Elysium',
  nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 },
  rpcUrls: { default: { http: config.rpcUrls } },
});

const one = (url: string) => http(url, { timeout: 15_000, retryCount: config.rpcUrls.length > 1 ? 0 : 2 });
const transport = config.rpcUrls.length > 1 ? fallback(config.rpcUrls.map(one), { retryCount: 1 }) : one(config.rpcUrls[0]!);

export const client = createPublicClient({ chain: elysium, transport });
export const walletFor = (account: PrivateKeyAccount) => createWalletClient({ account, chain: elysium, transport });

// KitAccount lives at a fixed address through the standard CREATE2 deployer, so anyone can
// check that the code there is exactly contracts/KitAccount.sol.
const CREATE2_DEPLOYER = '0x4e59b44847b379578588920ca78fbf26c0b4956c' as Address;
const SALT = keccak256(new TextEncoder().encode('elysium-launch-kit:KitAccount:v1'));
const INIT_CODE = compiled.KitAccount.bytecode as Hex;
export const KIT_ADDRESS = getContractAddress({ opcode: 'CREATE2', from: CREATE2_DEPLOYER, salt: SALT, bytecode: INIT_CODE });

let deployed = false;
/** Deploys KitAccount with `payer` the first time anyone needs it. */
export async function ensureKitDeployed(payer: PrivateKeyAccount): Promise<void> {
  if (deployed) return;
  const code = await client.getCode({ address: KIT_ADDRESS });
  if (code && code !== '0x') {
    deployed = true;
    return;
  }
  const hash = await walletFor(payer).sendTransaction({ to: CREATE2_DEPLOYER, data: concat([SALT, INIT_CODE]) });
  const r = await client.waitForTransactionReceipt({ hash, timeout: 60_000 });
  if (r.status !== 'success') throw new Error('Could not set up the launch kit contract');
  deployed = true;
}

/** True when `address` already points at KitAccount through EIP-7702. */
export async function isDelegated(address: Address): Promise<boolean> {
  const code = await client.getCode({ address });
  return !!code && code.toLowerCase() === `0xef0100${KIT_ADDRESS.slice(2)}`.toLowerCase();
}

/** Signed EIP-7702 authorizations for bundle wallets that aren't pointed at KitAccount yet. */
export async function bundleAuthorizations(accounts: PrivateKeyAccount[]): Promise<SignedAuthorization[]> {
  const out: SignedAuthorization[] = [];
  for (const a of accounts) {
    if (await isDelegated(a.address)) continue;
    const nonce = await client.getTransactionCount({ address: a.address });
    out.push(await a.signAuthorization({ contractAddress: KIT_ADDRESS, chainId: elysium.id, nonce }));
  }
  return out;
}

/**
 * Sends `data` from the dev wallet to itself, running KitAccount code as the dev wallet.
 * The dev wallet's own authorization is added when it isn't delegated yet.
 */
export async function sendAsKit(dev: PrivateKeyAccount, data: Hex, extra: SignedAuthorization[] = []): Promise<Hex> {
  const w = walletFor(dev);
  const auths = [...extra];
  if (!(await isDelegated(dev.address))) auths.unshift(await w.signAuthorization({ contractAddress: KIT_ADDRESS, executor: 'self' }));
  return w.sendTransaction(auths.length ? { to: dev.address, data, authorizationList: auths } : { to: dev.address, data });
}

export const txUrl = (hash: Hex) => `${config.ELYSIUM_EXPLORER_URL}/tx/${hash}`;
export const addressUrl = (a: Address) => `${config.ELYSIUM_EXPLORER_URL}/address/${a}`;
