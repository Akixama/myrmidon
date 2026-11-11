import {
  createPublicClient,
  createWalletClient,
  custom,
  defineChain,
  fallback,
  http,
  numberToHex,
  type Address,
  type EIP1193Provider,
  type Hex,
  type PrivateKeyAccount,
  type SignedAuthorization,
} from 'viem';
import { CREATE2_DEPLOYER, DELEGATION_CODE, ELYSIUM_CHAIN_ID, ELYSIUM_RPCS, KIT_ADDRESS, KIT_DEPLOY_DATA } from '@core/deploy';

const rpcs = (import.meta.env.VITE_RPC_URLS as string | undefined)?.split(',').filter(Boolean) ?? ELYSIUM_RPCS;
const chainId = Number(import.meta.env.VITE_CHAIN_ID ?? ELYSIUM_CHAIN_ID);
export const EXPLORER = (import.meta.env.VITE_EXPLORER_URL as string | undefined) ?? 'https://elysium.kinetiq.xyz/explorer';

export const elysium = defineChain({
  id: chainId,
  name: 'Elysium',
  nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 },
  rpcUrls: { default: { http: rpcs } },
  blockExplorers: { default: { name: 'Elysium explorer', url: EXPLORER } },
});

const one = (url: string) => http(url, { timeout: 15_000, retryCount: rpcs.length > 1 ? 0 : 2 });
const transport = rpcs.length > 1 ? fallback(rpcs.map(one), { retryCount: 1 }) : one(rpcs[0]!);

export const client = createPublicClient({ chain: elysium, transport });
/** Old event logs (pool records): read from Elysium's own RPC, which serves the whole history in one request. */
export const logsClient = createPublicClient({ chain: elysium, transport: fallback([http('https://rpc.elysium.kinetiq.xyz', { timeout: 20_000 }), transport]) });
export const walletFor = (account: PrivateKeyAccount) => createWalletClient({ account, chain: elysium, transport });

export const txUrl = (h: Hex) => `${EXPLORER}/tx/${h}`;
export const addressUrl = (a: Address) => `${EXPLORER}/address/${a}`;

let deployed = false;
export async function ensureKitDeployed(payer: PrivateKeyAccount): Promise<void> {
  if (deployed) return;
  const code = await client.getCode({ address: KIT_ADDRESS });
  if (code && code !== '0x') {
    deployed = true;
    return;
  }
  const hash = await walletFor(payer).sendTransaction({ to: CREATE2_DEPLOYER, data: KIT_DEPLOY_DATA });
  const r = await client.waitForTransactionReceipt({ hash, timeout: 60_000 });
  if (r.status !== 'success') throw new Error('Could not set up the Myrimdon contract');
  deployed = true;
}

export async function isDelegated(address: Address): Promise<boolean> {
  const code = await client.getCode({ address });
  return !!code && code.toLowerCase() === DELEGATION_CODE;
}

export async function bundleAuthorizations(accounts: PrivateKeyAccount[]): Promise<SignedAuthorization[]> {
  const out: SignedAuthorization[] = [];
  for (const a of accounts) {
    if (await isDelegated(a.address)) continue;
    const nonce = await client.getTransactionCount({ address: a.address });
    out.push(await a.signAuthorization({ contractAddress: KIT_ADDRESS, chainId: elysium.id, nonce }));
  }
  return out;
}

/** Sends `data` from the dev wallet to itself, so it runs KitAccount code (EIP-7702). */
export interface FeeOverride {
  maxFeePerGas?: bigint;
  maxPriorityFeePerGas?: bigint;
  // A fixed gas limit skips the node's gas estimate. That estimate sets aside a large
  // gas allowance from the balance first, so a wallet holding just enough would fail it.
  gas?: bigint;
}

export async function sendAsKit(dev: PrivateKeyAccount, data: Hex, extra: SignedAuthorization[] = [], fees?: FeeOverride): Promise<Hex> {
  const w = walletFor(dev);
  const auths = [...extra];
  if (!(await isDelegated(dev.address))) auths.unshift(await w.signAuthorization({ contractAddress: KIT_ADDRESS, executor: 'self' }));
  const base = auths.length ? { to: dev.address, data, authorizationList: auths } : { to: dev.address, data };
  return w.sendTransaction(fees ? { ...base, ...fees } : base);
}

// ---- funding from the user's own wallet (MetaMask, Rabby, …) ----

declare global {
  interface Window {
    ethereum?: EIP1193Provider;
  }
}

export const hasInjectedWallet = () => typeof window !== 'undefined' && !!window.ethereum;

/** The account selected in the user's browser wallet (asks to connect if needed). */
export async function connectedAddress(): Promise<Address> {
  const eth = window.ethereum;
  if (!eth) throw new Error('No browser wallet found');
  const [a] = await createWalletClient({ chain: elysium, transport: custom(eth) }).requestAddresses();
  if (!a) throw new Error('No account selected');
  return a;
}

/** Asks the browser wallet to sign `message` with `account` (personal_sign). Nothing is sent onchain. */
export async function signWithInjected(account: Address, message: string): Promise<Hex> {
  const eth = window.ethereum;
  if (!eth) throw new Error('No browser wallet found');
  return createWalletClient({ chain: elysium, transport: custom(eth) }).signMessage({ account, message });
}

/** Calls `onChange` when the user switches or disconnects accounts in their wallet. */
export function watchAccounts(onChange: () => void): () => void {
  const eth = window.ethereum as (EIP1193Provider & { removeListener?: (e: string, f: () => void) => void }) | undefined;
  if (!eth?.on) return () => {};
  eth.on('accountsChanged', onChange);
  return () => eth.removeListener?.('accountsChanged', onChange);
}

export async function fundFromInjected(to: Address, value: bigint): Promise<Hex> {
  return sendFromInjected({ to, value });
}

/** Sends a transaction from the connected browser wallet (it asks for approval), on Elysium. */
export async function sendFromInjected(tx: { to: Address; value?: bigint; data?: Hex }): Promise<Hex> {
  const eth = window.ethereum;
  if (!eth) throw new Error('No browser wallet found');
  const w = createWalletClient({ chain: elysium, transport: custom(eth) });
  const [from] = await w.requestAddresses();
  if (!from) throw new Error('No account selected');
  try {
    await w.switchChain({ id: elysium.id });
  } catch {
    await eth.request({
      method: 'wallet_addEthereumChain',
      params: [{ chainId: numberToHex(elysium.id), chainName: 'Elysium', nativeCurrency: elysium.nativeCurrency, rpcUrls: rpcs, blockExplorerUrls: [EXPLORER] }],
    });
  }
  return w.sendTransaction({ account: from, to: tx.to, value: tx.value ?? 0n, data: tx.data });
}
