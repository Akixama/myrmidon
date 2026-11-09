import { encodeAbiParameters, encodeFunctionData, getContractAddress, keccak256, parseAbi, parseAbiParameters, toHex, zeroAddress, type Address, type Hex } from 'viem';

export type LaunchpadId = 'montra' | 'elyspump' | 'kleos' | 'perpme' | 'pangea';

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

// Kleos v5 HYPE pairs use the official Uniswap v4 manager and Universal Router.
// The PoolKey was checked against a live HYPE-paired v5 token on 9 Nov 2026.
export const KLEOS_LAUNCHPAD = {
  id: 'kleos',
  name: 'Kleos (v5)',
  factory: '0x1c24B6d08220c9584DF1e3D8A15AD7B0D9BC2E6A' as Address,
  poolManager: '0xe2e105d3f7209a9da11f83ccf3e7398a753823f1' as Address,
  pool: {
    router: '0x1b341fdd55d56f8e08409a2c25ddfad93eb03c1a' as Address,
    fee: 0,
    tickSpacing: 200,
    hooks: '0x0fa71294c909b11A0b805df4763Ba576c69c2acC' as Address,
  },
} as const;

// PerpMe's published V4 factory ABI and addresses are at perpme.fun/elysium/abi.
// This selection uses its native-HYPE configuration and fixed 1% LP fee.
export const PERPME_LAUNCHPAD = {
  id: 'perpme',
  name: 'PerpMe (v4)',
  factory: '0xa338c80bbEC54f3439f6af22d21723226ABc48bd' as Address,
  poolManager: '0xe2e105d3f7209a9da11f83ccf3e7398a753823f1' as Address,
  pool: {
    router: '0x1b341fdd55d56f8e08409a2c25ddfad93eb03c1a' as Address,
    fee: 10000,
    tickSpacing: 200,
    hooks: '0xb67656Ce894ac93c0164d8490aD23161A77EE000' as Address,
  },
} as const;

// Pangea's native-HYPE Elysium factory is open to any wallet. Its token address
// must end in 6ea; mine a salt before previewing or sending the launch.
export const PANGEA_LAUNCHPAD = {
  id: 'pangea', name: 'Pangea',
  factory: '0x9Ae1f9844d885D0A646294ECf9DFCaf40C9903CB' as Address,
  poolManager: '0xe2e105d3f7209a9da11f83ccf3e7398a753823f1' as Address,
  pool: {
    router: '0x1b341fdd55d56f8e08409a2c25ddfad93eb03c1a' as Address,
    fee: 0, tickSpacing: 60,
    hooks: '0xfc020627A2F600c36ED4EBABd1e8124E6328a8cc' as Address,
  },
} as const;

export const LAUNCHPADS = { montra: MAIN_LAUNCHPAD, elyspump: ELYSPUMP_LAUNCHPAD, kleos: KLEOS_LAUNCHPAD, perpme: PERPME_LAUNCHPAD, pangea: PANGEA_LAUNCHPAD } as const;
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

// Published by Kleos at thekleos.pro/abi/KleosV5Launcher.json.
export const kleosTermsAbi = parseAbi([
  'function launchTermsHash(address quote, address[2] rewards) view returns (bytes32)',
]);

const kleosLaunchAbi = parseAbi([
  'function launch((string name, string symbol, string image, string metadata, address quote, uint256 quoteIn, uint256 minTokensOut, uint16 buyTaxBps, uint16 sellTaxBps, uint16 creatorBps, uint16 holdersBps, uint16 buybackBps, address[2] rewardTokens, uint16[2] rewardBps, bool antiSnipe, bytes32 termsHash, uint256 deadline) p) payable returns (address token, uint256 tokensOut)',
]);

const perpMeLaunchAbi = parseAbi([
  'function launchToken((string name,string symbol,string metadataURI,string metadataB64,address rewardRecipient,uint8 feeMode) p,uint256 configId,uint24 lpFee,bytes32 userSalt,uint256 minTokensOut,uint256 initialBuyPairAmount) payable returns (address token,bytes32 poolId)',
]);

export function encodePerpMeLaunch(t: TokenInfo, devMinOut: bigint, creator: Address, salt: Hex): Hex {
  const metadata = JSON.stringify({ name: t.name, symbol: t.symbol, description: t.description ?? '', image: t.image, website: t.website ?? '', twitter: t.x ?? '', telegram: t.telegram ?? '' });
  const metadataB64 = btoa(String.fromCharCode(...new TextEncoder().encode(metadata)));
  return encodeFunctionData({
    abi: perpMeLaunchAbi, functionName: 'launchToken',
    args: [{ name: t.name, symbol: t.symbol, metadataURI: '', metadataB64, rewardRecipient: creator, feeMode: 0 }, 0n, 10000, salt, devMinOut, 0n],
  });
}

// Public factory ABI: pangea.trade/abi/elysium-launch-factory.json.
export const pangeaAbi = parseAbi([
  'function tokenDeployer() view returns (address)',
  'function tokenInitCodeHash(string name_,string symbol_,address creator,string uri) view returns (bytes32)',
  'function predictToken(address creator,(string name,string symbol,string metadataURI,bytes32 salt,address quote,address hook,address payee,uint16 feeBps,uint256 marketCap,uint256 devBuy,(uint32 eid,address recipient,uint256 amount)[] buys,uint256 buysValue) p) view returns (address token,bytes32 launchId)',
  'function launch((string name,string symbol,string metadataURI,bytes32 salt,address quote,address hook,address payee,uint16 feeBps,uint256 marketCap,uint256 devBuy,(uint32 eid,address recipient,uint256 amount)[] buys,uint256 buysValue) p) payable returns ((address token,address splitter,address launchOwner,address locker,uint128 liquidity) out)',
]);

const base64Json = (object: unknown) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(object))));
export const pangeaMetadataUri = (t: TokenInfo) => `data:application/json;base64,${base64Json({ name: t.name, symbol: t.symbol, image: t.image, description: t.description ?? '', website: t.website ?? '', twitter: t.x ?? '', telegram: t.telegram ?? '' })}`;

export function minePangeaSalt(creator: Address, deployer: Address, initHash: Hex): Hex {
  const seed = newSalt('pangea');
  for (let i = 0; i < 100_000; i++) {
    const salt = keccak256(toHex(`${seed}:${i}`));
    const compound = keccak256(encodeAbiParameters(parseAbiParameters('address,bytes32'), [creator, salt]));
    const token = getContractAddress({ opcode: 'CREATE2', from: deployer, salt: compound, bytecodeHash: initHash });
    if (token.toLowerCase().endsWith('6ea')) return salt;
  }
  throw new Error('Could not find a Pangea token address. Simulate again');
}

export function encodePangeaLaunch(t: TokenInfo, creator: Address, salt: Hex, devBuy: bigint): Hex {
  return encodeFunctionData({
    abi: pangeaAbi, functionName: 'launch', args: [{
      name: t.name, symbol: t.symbol, metadataURI: pangeaMetadataUri(t), salt,
      quote: zeroAddress, hook: PANGEA_LAUNCHPAD.pool.hooks, payee: creator,
      feeBps: 100, marketCap: 40n * 10n ** 18n, devBuy, buys: [], buysValue: 0n,
    }],
  });
}

export function encodeKleosLaunch(t: TokenInfo, devBuy: bigint, devMinOut: bigint, fees: ElysPumpFees, termsHash: Hex, deadline: bigint): Hex {
  if (![fees.buyFeeBps, fees.sellFeeBps].every((v) => Number.isInteger(v) && v >= 100 && v <= 1000)) {
    throw new Error('Kleos buy and sell taxes must each be between 1% and 10%');
  }
  return encodeFunctionData({
    abi: kleosLaunchAbi,
    functionName: 'launch',
    args: [{
      name: t.name,
      symbol: t.symbol,
      image: t.image,
      metadata: JSON.stringify({ description: t.description ?? '', website: t.website ?? '', x: t.x ?? '', telegram: t.telegram ?? '' }),
      quote: zeroAddress,
      // For native-HYPE pairs the first buy is msg.value; quoteIn is for ERC-20 pairs.
      quoteIn: 0n,
      minTokensOut: devMinOut,
      buyTaxBps: fees.buyFeeBps,
      sellTaxBps: fees.sellFeeBps,
      creatorBps: 10000,
      holdersBps: 0,
      buybackBps: 0,
      rewardTokens: [zeroAddress, zeroAddress],
      rewardBps: [0, 0],
      antiSnipe: false,
      termsHash,
      deadline,
    }],
  });
}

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
