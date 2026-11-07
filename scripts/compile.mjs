// Compiles contracts/ with solc-js into src/contracts/compiled.json (committed, so the bot never needs solc).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import solc from 'solc';

const files = ['contracts/KitAccount.sol'];
const input = {
  language: 'Solidity',
  sources: Object.fromEntries(files.map((f) => [f, { content: readFileSync(f, 'utf8') }])),
  settings: {
    optimizer: { enabled: true, runs: 200 },
    viaIR: true,
    evmVersion: 'cancun',
    outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'] } },
  },
};
const out = JSON.parse(solc.compile(JSON.stringify(input)));
const errors = (out.errors ?? []).filter((e) => e.severity === 'error');
if (errors.length) {
  for (const e of errors) console.error(e.formattedMessage);
  process.exit(1);
}
const result = {};
for (const contracts of Object.values(out.contracts)) {
  for (const [name, c] of Object.entries(contracts)) {
    if (name.startsWith('I')) continue;
    result[name] = { abi: c.abi, bytecode: `0x${c.evm.bytecode.object}`, deployedBytecode: `0x${c.evm.deployedBytecode.object}` };
  }
}
mkdirSync('src/contracts', { recursive: true });
writeFileSync('src/contracts/compiled.json', JSON.stringify(result, null, 1));
console.log('compiled:', Object.entries(result).map(([n, c]) => `${n} (${(c.deployedBytecode.length - 2) / 2} bytes)`).join(', '));
