import { encodeFunctionData, keccak256, parseAbi, toHex, zeroAddress, type Address, type Hex } from 'viem';

export type LaunchpadId = 'montra' | 'elyspump';

// Montra's enabled HYPE launch configurations (api.montramarkets.xyz/api/config,
// 9 Nov 2026). The category is the on-chain configuration ID, not fee bps.
export const MONTRA_FEE_TIERS = [
  { pct: 1, category: 0 },
  { pct: 2, category: 1 },
  { pct: 3, category: 2 },
  { pct: 5, category: 3 },
  { pct: 10, category: 4 },
] as const;

/**
 * The busiest Elysium launchpad (about 9 in 10 launches as of 7 Nov 2026): Uniswap v4
 * pools on the shared pool manager 0xe2e1…, hook 0x6b12…, created by factory 0x38d3….
 * The launch() layout was read from real launches onchain.
 */
export const MAIN_LAUNCHPAD = {
  id: 'montra',
  name: 'Montra (v4)',
  factory: '0x38d3ef3a06d18fa3286fb5deafe611be725fcd15' as Address,
  poolManager: '0xe2e105d3f7209a9da11f83ccf3e7398a753823f1' as Address,
  pool: {
    router: '0x1b341fdd55d56f8e08409a2c25ddfad93eb03c1a' as Address, // Universal Router
    fee: 0x800000, // dynamic: the hook sets the fee
    tickSpacing: 200,
    hooks: '0x6b1216A40B65c83e9c9e18a562C446697B8cf8EC' as Address,
  },
} as const;

// ElysPump v3 uses the official Elysium Uniswap v4 PoolManager and Universal Router.
// Factory, pool key and launch arguments were checked against successful v3 launches.
export const ELYSPUMP_LAUNCHPAD = {
  id: 'elyspump',
  name: 'ElysPump (v3)',
  factory: '0xbacf71bf02b8cfe171853c5ec4a060ba2ac1e0cc' as Address,
  poolManager: '0xe2e105d3f7209a9da11f83ccf3e7398a753823f1' as Address,
  pool: {
    router: '0x1b341fdd55d56f8e08409a2c25ddfad93eb03c1a' as Address,
    fee: 0,
    tickSpacing: 200,
    hooks: '0xbacf71bf02b8cfe171853c5ec4a060ba2ac1e0cc' as Address,
  },
} as const;

export const LAUNCHPADS = { montra: MAIN_LAUNCHPAD, elyspump: ELYSPUMP_LAUNCHPAD } as const;
export function launchpadFor(id: LaunchpadId) {
  const pad = LAUNCHPADS[id];
  if (!pad) throw new Error('Unknown launchpad');
  return pad;
}

// Field meanings come from comparing 40 real launches (7 Nov 2026):
//   metadataUri: optional ipfs link, often empty
//   meta.image:  token image (ipfs:// or https://)
//   socials:     slot 0 Telegram links, slot 1 X links, slot 3 websites; 2 and 4 unused by most
//   category:    small number (0–7) the launchpad's site sets; 0 is the most common
//   supply:      1e27 (1 billion tokens with 18 decimals) on most launches
//   devMinOut:   fewest tokens the dev buy accepts (0 with no dev buy)
export const launchAbi = parseAbi([
  'function launch((string name, string symbol, string metadataUri, (string image, string description, (string telegram, string x, string s2, string website, string s4) socials) meta, uint256 category, uint256 supply, bytes32 salt, address[] feeRecipients, uint16[] feeShares, uint256 devBuy, uint256 devMinOut, (uint256 deadline, uint8 v, bytes32 r, bytes32 s) sig) p) payable returns (address)',
]);

export interface TokenInfo {
  name: string;
  symbol: string;
  image: string; // ipfs:// or https:// url, may be empty
  description?: string;
  website?: string;
  x?: string;
  telegram?: string;
}

export interface ElysPumpFees {
  buyFeeBps: number;
  sellFeeBps: number;
}

const elysPumpLaunchAbi = parseAbi([
  'function launch((string name, string symbol, address quote, int24 startTick, uint16 buyFeeBps, uint16 sellFeeBps, address feeReceiver, uint16 receiverShareBps, uint16 holdersShareBps, uint16 buybackShareBps, uint16 snipeFeeBps, uint32 snipeSecs, uint256 devBuy, uint256 devMinOut, string metadata) p) payable returns (address)',
]);

export function encodeElysPumpLaunch(t: TokenInfo, devBuy: bigint, devMinOut: bigint, feeTo: Address, fees: ElysPumpFees): Hex {
  if (!Number.isInteger(fees.buyFeeBps) || !Number.isInteger(fees.sellFeeBps) || fees.buyFeeBps < 0 || fees.buyFeeBps > 1000 || fees.sellFeeBps < 0 || fees.sellFeeBps > 1000) {
    throw new Error('ElysPump buy and sell fees must each be between 0% and 10%');
  }
  return encodeFunctionData({
    abi: elysPumpLaunchAbi,
    functionName: 'launch',
    args: [{
      name: t.name,
      symbol: t.symbol,
      quote: zeroAddress,
      startTick: 173200,
      buyFeeBps: fees.buyFeeBps,
      sellFeeBps: fees.sellFeeBps,
      feeReceiver: feeTo,
      receiverShareBps: 10000,
      holdersShareBps: 0,
      buybackShareBps: 0,
      snipeFeeBps: 0,
      snipeSecs: 0,
      devBuy,
      devMinOut,
      metadata: JSON.stringify({ description: t.description ?? '', image: t.image, website: t.website ?? '', x: t.x ?? '', telegram: t.telegram ?? '', discord: '', extra: '' }),
    }],
  });
}

const ZERO32 = `0x${'0'.repeat(64)}` as Hex;

/** launch() calldata. Creator fees go 100% to `feeTo` (the dev wallet). */
export function encodeLaunch(t: TokenInfo, devBuy: bigint, devMinOut: bigint, feeTo: Address, salt: Hex, category = 0): Hex {
  if (!MONTRA_FEE_TIERS.some((tier) => tier.category === category)) throw new Error('Choose a Montra trading fee');
  return encodeFunctionData({
    abi: launchAbi,
    functionName: 'launch',
    args: [
      {
        name: t.name,
        symbol: t.symbol,
        metadataUri: '',
        meta: {
          image: t.image,
          description: t.description ?? '',
          socials: { telegram: t.telegram ?? '', x: t.x ?? '', s2: '', website: t.website ?? '', s4: '' },
        },
        category: BigInt(category),
        supply: 10n ** 27n,
        salt,
        feeRecipients: [feeTo],
        feeShares: [10000],
        devBuy,
        devMinOut,
        sig: { deadline: 0n, v: 0, r: ZERO32, s: ZERO32 },
      },
    ],
  });
}

export const newSalt = (symbol: string): Hex => keccak256(toHex(`${symbol}:${Date.now()}:${Math.random()}`));
