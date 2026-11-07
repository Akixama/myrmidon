import {
  decodeFunctionResult,
  encodeAbiParameters,
  encodeFunctionData,
  keccak256,
  parseAbiParameters,
  type Abi,
  type Address,
  type Hex,
  type LocalAccount,
} from 'viem';
import compiled from './contracts/compiled.json' with { type: 'json' };

export const kitAbi = compiled.KitAccount.abi as Abi;
export const kitCode = compiled.KitAccount.deployedBytecode as Hex;

export interface Pool {
  router: Address;
  fee: number;
  tickSpacing: number;
  hooks: Address;
}

export interface LaunchPlan {
  factory: Address;
  data: Hex;
  devBuy: bigint;
  pool: Pool;
  wallets: Address[];
  amounts: bigint[];
  minOuts: bigint[];
  feeTo: Address;
  fee: bigint;
  deadline: bigint;
}

export interface SellLeg {
  wallet: Address;
  amount: bigint; // 0 = everything
  minOut: bigint;
  sig: Hex; // '0x' for the dev wallet itself
}

export const encodeKitLaunch = (l: LaunchPlan): Hex => encodeFunctionData({ abi: kitAbi, functionName: 'launch', args: [l] });

export const encodeSellAll = (token: Address, pool: Pool, sells: SellLeg[], to: Address, minReceived: bigint, deadline: bigint): Hex =>
  encodeFunctionData({ abi: kitAbi, functionName: 'sellAll', args: [token, pool, sells, to, minReceived, deadline] });

export const encodeSweepFor = (token: Address, amount: bigint, to: Address, sig: Hex): Hex =>
  encodeFunctionData({ abi: kitAbi, functionName: 'sweepFor', args: [token, amount, to, sig] });

export const encodeExecute = (calls: { target: Address; value: bigint; data: Hex }[]): Hex =>
  encodeFunctionData({ abi: kitAbi, functionName: 'execute', args: [calls] });

export const decodeExecute = (data: Hex): Hex[] => decodeFunctionResult({ abi: kitAbi, functionName: 'execute', data }) as Hex[];

/** Same digest as KitAccount.controllerDigest. */
export function controllerDigest(wallet: Address, controller: Address, chainId: number): Hex {
  return keccak256(encodeAbiParameters(parseAbiParameters('string, address, address, uint256'), ['KitAccount.controller', wallet, controller, BigInt(chainId)]));
}

/** A bundle wallet's permission for `controller` (the dev wallet) to sell / sweep it. */
export function signController(bundle: LocalAccount, controller: Address, chainId: number): Promise<Hex> {
  return bundle.signMessage({ message: { raw: controllerDigest(bundle.address, controller, chainId) } });
}

export const deadlineIn = (seconds: number) => BigInt(Math.floor(Date.now() / 1000) + seconds);
