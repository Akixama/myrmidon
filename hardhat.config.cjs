// Local fork of Elysium mainnet for scripts/fork-test.ts:  npx hardhat node --port 8547
// Real launchpad contracts, fake money. EIP-7702 needs the prague hardfork.
module.exports = {
  networks: {
    hardhat: {
      chainId: 99901,
      hardfork: 'prague',
      chains: { 99901: { hardforkHistory: { berlin: 0, london: 0, merge: 0, shanghai: 0, cancun: 0, prague: 0 } } },
      forking: { url: process.env.FORK_RPC_URL || 'https://rpc.agoradex.app' },
    },
  },
};
