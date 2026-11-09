// Where KitAccount lives, shared by the bot and the website. It goes through the
// standard CREATE2 deployer, so the address is fixed and anyone can check the code.
import { concat, getContractAddress, keccak256, type Address, type Hex } from 'viem';
import compiled from './contracts/compiled.json' with { type: 'json' };

export const CREATE2_DEPLOYER = '0x4e59b44847b379578588920ca78fbf26c0b4956c' as Address;
export const KIT_SALT = keccak256(new TextEncoder().encode('elysium-launch-kit:KitAccount:v1'));
export const KIT_INIT_CODE = compiled.KitAccount.bytecode as Hex;
export const KIT_ADDRESS = getContractAddress({ opcode: 'CREATE2', from: CREATE2_DEPLOYER, salt: KIT_SALT, bytecode: KIT_INIT_CODE });
export const KIT_DEPLOY_DATA = concat([KIT_SALT, KIT_INIT_CODE]);
/** The code an address has once it points at KitAccount through EIP-7702. */
export const DELEGATION_CODE = `0xef0100${KIT_ADDRESS.slice(2)}`.toLowerCase();

export const ELYSIUM_CHAIN_ID = 99901;
export const ELYSIUM_RPCS = ['https://rpc.elysium.kinetiq.xyz', 'https://rpc.agoradex.app', 'https://rpc.thekleos.xyz/rpc', 'https://rpc-live.elysp.com'];
// Gas a launch uses (measured on a mainnet fork): about 1.06M plus 100k per wallet, with headroom.
export const launchGas = (wallets: number) => 1_300_000n + 130_000n * BigInt(wallets);
