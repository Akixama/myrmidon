import { encodeAbiParameters, encodeFunctionData, getContractAddress, keccak256, parseAbi, parseAbiParameters, toHex, zeroAddress, type Address, type Hex } from 'viem';

export type LaunchpadId = 'montra' | 'elyspump' | 'kleos' | 'perpme' | 'pangea' | 'zyora' | 'boxa' | 'ascend';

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

// Zyora runs its own Uniswap v4 pool manager and its own router (contracts from zyora.fun's site
// config, 11 Nov 2026). The launch is CREATE2 from the sender and salt, so a simulated launch gives
// the token's address; a bundle is the launch, then a router buy for each wallet, in one transaction.
// Its pools aren't on the main pool manager, so its coins sell through Agora's route.
export const ZYORA_LAUNCHPAD = {
  id: 'zyora', name: 'Zyora',
  factory: '0x878bb2a37C148e8987b709371b6356EEaFFEc0BD' as Address,
  poolManager: '0x9fc48776883a89b9611979069ce25be1e82a536d' as Address,
  pool: {
    router: '0x43d30F8B5ad460DadAA072fa69803e1F566eF122' as Address, // Zyora's router: buyExactIn(token, minOut, recipient, deadline)
    fee: 0, tickSpacing: 200,
    hooks: '0xd44b726cdeF2E95a37a3C881928FCef3c9b5aAcc' as Address,
  },
} as const;

// BOXA (boxa.pro) runs its own Uniswap v4 pool manager with a standard Universal Router on it, so
// launches, bundled buys and sells work as on the main pool manager. Its site was down on
// 11 Nov 2026; the launch layout was read from 40 real launches and checked by simulation.
export const BOXA_LAUNCHPAD = {
  id: 'boxa', name: 'BOXA',
  factory: '0xa9f082af704a8b2e0087cca2edb41e3ebf665e42' as Address,
  poolManager: '0x06c63714fbf1f5753017123e2fcfdede4540b2c4' as Address,
  pool: {
    router: '0xeb9ea0da6c825ec0e41adcc8e80b45de6b27d5b3' as Address, // Universal Router on BOXA's pool manager
    fee: 0, tickSpacing: 200,
    hooks: '0xB3E25CDf4a2f42e7f37aB3aE43Bfb90EE8052AcC' as Address,
  },
} as const;

// Ascend pairs its coins with WHYPE on the main pool manager (dynamic-fee hook 0xe0dE...). Its launch
// takes no HYPE and no metadata; buys go through the Universal Router, wrapping HYPE first.
// Layout read from real launches (11 Nov 2026) and checked by simulation; it sells through Agora's route.
export const ASCEND_LAUNCHPAD = {
  id: 'ascend', name: 'Ascend',
  factory: '0x63f6a8a8d0257c0363251a50cde8a8b1046e4d19' as Address,
  poolManager: '0xe2e105d3f7209a9da11f83ccf3e7398a753823f1' as Address,
  pool: {
    router: '0x1b341fdd55d56f8e08409a2c25ddfad93eb03c1a' as Address, // Universal Router
    fee: 0x800000, tickSpacing: 200,
    hooks: '0xe0dEF4221b9840a610D4e7d55812a79A6431a8eC' as Address,
  },
} as const;
export const WHYPE = '0xbA876237B0F021A6c6D852d6c26E107997cC5E81' as Address;

export const LAUNCHPADS = { montra: MAIN_LAUNCHPAD, elyspump: ELYSPUMP_LAUNCHPAD, kleos: KLEOS_LAUNCHPAD, perpme: PERPME_LAUNCHPAD, pangea: PANGEA_LAUNCHPAD, zyora: ZYORA_LAUNCHPAD, boxa: BOXA_LAUNCHPAD, ascend: ASCEND_LAUNCHPAD } as const;
/** Launchpads whose launch takes no HYPE: the dev buy is a router buy in the launch transaction. */
export const DEV_BUY_BY_SWAP: readonly LaunchpadId[] = ['boxa', 'ascend'];
/** Launchpads with their own router: bundles call it directly, and their coins sell through Agora's route. */
export const OWN_ROUTER: readonly LaunchpadId[] = ['zyora', 'ascend'];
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

// ---- Zyora ----

const zyoraLaunchAbi = parseAbi([
  'struct LaunchParams { uint64 configId; string name; string symbol; string metadataURI; bytes32 salt; uint256 maxLaunchFee; uint256 firstBuy; uint256 minTokensOut; uint256 deadline; uint16 creatorTaxBps; }',
  'function launch(LaunchParams params) payable returns (address token, bytes32 poolId)',
]);
export const zyoraRouterAbi = parseAbi([
  'function buyExactIn(address token, uint256 minTokensOut, address recipient, uint256 deadline) payable returns (uint256 tokensOut)',
]);

/** Zyora's metadata, in the shape its own site uploads, kept inline as a data link (as Pangea's is). */
export const zyoraMetadataUri = (t: TokenInfo) =>
  `data:application/json;base64,${base64Json({ name: t.name, symbol: t.symbol, description: t.description ?? '', image: t.image, links: { website: t.website ?? '', twitter: t.x ?? '', telegram: t.telegram ?? '' } })}`;

/** Zyora's launch: configuration 0 (HYPE), no creator tax, `devBuy` as the first buy. */
export function encodeZyoraLaunch(t: TokenInfo, salt: Hex, devBuy: bigint, devMinOut: bigint, deadline: bigint): Hex {
  return encodeFunctionData({
    abi: zyoraLaunchAbi,
    functionName: 'launch',
    args: [{ configId: 0n, name: t.name, symbol: t.symbol, metadataURI: zyoraMetadataUri(t), salt, maxLaunchFee: 0n, firstBuy: devBuy, minTokensOut: devMinOut, deadline, creatorTaxBps: 0 }],
  });
}

/** A HYPE buy of a Zyora coin through Zyora's router, tokens to `recipient`. */
export const encodeZyoraBuy = (token: Address, minOut: bigint, recipient: Address, deadline: bigint): Hex =>
  encodeFunctionData({ abi: zyoraRouterAbi, functionName: 'buyExactIn', args: [token, minOut, recipient, deadline] });

// ---- BOXA ----

/**
 * BOXA's launch (selector 0x24d86c6d), laid out as in real launches: name, symbol, salt, quote
 * (zero for HYPE), start tick 166200, a 10000 share (every launch uses it), three zero fields, buy
 * and sell tax in millionths (30000 is 3%), two zero fields, deadline, then JSON metadata. BOXA
 * sends 70% of the tax to the creator. It returns (token, poolId).
 */
export function encodeBoxaLaunch(t: TokenInfo, salt: Hex, buyFeeBps: number, sellFeeBps: number, deadline: bigint): Hex {
  const meta = JSON.stringify({ image: t.image, description: t.description ?? '', website: t.website ?? '', twitter: t.x ?? '', telegram: t.telegram ?? '' });
  return `0x24d86c6d${encodeAbiParameters(
    parseAbiParameters('(string,string,bytes32,address,int24,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,string)'),
    [[t.name, t.symbol, salt, zeroAddress, 166200, 10000n, 0n, 0n, 0n, BigInt(buyFeeBps) * 100n, BigInt(sellFeeBps) * 100n, 0n, 0n, deadline, meta]],
  ).slice(2)}` as Hex;
}

// ---- Ascend ----

const ascendParams = parseAbiParameters('(string,string,address,uint256,uint256,bytes32,uint256,uint256,uint256),address,address,uint256,uint256');

/** Ascend's launch without a first buy (selector 0xc254d9d4): WHYPE pair, the creator as owner and fee receiver. */
export const encodeAscendLaunch = (t: TokenInfo, salt: Hex, creator: Address): Hex =>
  `0xc254d9d4${encodeAbiParameters(ascendParams, [[t.name, t.symbol, WHYPE, 0n, 0n, salt, 0n, 10000n, 0n], creator, creator, 0n, 0n]).slice(2)}` as Hex;

const exactInV2 = parseAbiParameters('((address currency0,address currency1,uint24 fee,int24 tickSpacing,address hooks) key,bool zeroForOne,uint128 amountIn,uint128 amountOutMinimum,uint256 minHopPrice,bytes hookData) params');

/**
 * A HYPE buy of an Ascend coin through the Universal Router: wrap HYPE to WHYPE inside the router,
 * swap it on the coin's WHYPE pool (the router's current swap layout), tokens to `recipient`.
 */
export function encodeAscendBuy(token: Address, amount: bigint, minOut: bigint, recipient: Address, deadline: bigint): Hex {
  const tokenFirst = BigInt(token) < BigInt(WHYPE);
  const key = { currency0: tokenFirst ? token : WHYPE, currency1: tokenFirst ? WHYPE : token, fee: ASCEND_LAUNCHPAD.pool.fee, tickSpacing: ASCEND_LAUNCHPAD.pool.tickSpacing, hooks: ASCEND_LAUNCHPAD.pool.hooks };
  const wrap = encodeAbiParameters(parseAbiParameters('address,uint256'), ['0x0000000000000000000000000000000000000002', amount]);
  const swap = encodeAbiParameters(exactInV2, [{ key, zeroForOne: !tokenFirst, amountIn: amount, amountOutMinimum: minOut, minHopPrice: 0n, hookData: '0x' }]);
  const settle = encodeAbiParameters(parseAbiParameters('address,uint256,bool'), [WHYPE, 0n, false]); // pay with the router's WHYPE
  const take = encodeAbiParameters(parseAbiParameters('address,address,uint256'), [token, recipient, 0n]);
  const v4 = encodeAbiParameters(parseAbiParameters('bytes,bytes[]'), ['0x060b0e', [swap, settle, take]]);
  return encodeFunctionData({
    abi: [{ type: 'function', name: 'execute', stateMutability: 'payable', inputs: [{ name: 'commands', type: 'bytes' }, { name: 'inputs', type: 'bytes[]' }, { name: 'deadline', type: 'uint256' }], outputs: [] }],
    functionName: 'execute', args: ['0x0b10', [wrap, v4], deadline],
  });
}

/** A launched coin's own-router buy: Zyora's router, or Ascend's wrap-and-swap. */
export const encodeOwnRouterBuy = (pad: LaunchpadId, token: Address, amount: bigint, minOut: bigint, recipient: Address, deadline: bigint): Hex =>
  pad === 'ascend' ? encodeAscendBuy(token, amount, minOut, recipient, deadline) : encodeZyoraBuy(token, minOut, recipient, deadline);
