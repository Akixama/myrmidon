// Development only: a stand-in for MetaMask, so the app can be clicked through against a local fork.
// main.tsx loads it only in `vite dev` with VITE_TEST_KEY set (web/.env.fork, never committed).
import { createWalletClient, http, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { elysium } from './engine/chain';

export function installDevWallet(key: Hex) {
  const account = privateKeyToAccount(key);
  const rpc = elysium.rpcUrls.default.http[0]!;
  const w = createWalletClient({ account, chain: elysium, transport: http(rpc) });
  window.ethereum = {
    on: () => {},
    removeListener: () => {},
    request: async ({ method, params }: { method: string; params?: unknown[] }) => {
      switch (method) {
        case 'eth_requestAccounts':
        case 'eth_accounts':
          return [account.address];
        case 'eth_chainId':
          return `0x${elysium.id.toString(16)}`;
        case 'wallet_switchEthereumChain':
        case 'wallet_addEthereumChain':
          return null;
        case 'personal_sign':
          return account.signMessage({ message: { raw: (params as [Hex])[0] } });
        case 'eth_sendTransaction': {
          const tx = (params as [{ to: Hex; value?: Hex; data?: Hex }])[0];
          return w.sendTransaction({ to: tx.to, value: tx.value ? BigInt(tx.value) : 0n, data: tx.data });
        }
        default:
          return fetch(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
            .then((r) => r.json())
            .then((r) => r.result);
      }
    },
  } as unknown as typeof window.ethereum;
}
