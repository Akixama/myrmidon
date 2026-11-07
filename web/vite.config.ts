import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// The launch engine (contract ABI, launchpad encoding, KitAccount address) is shared with
// the Telegram bot in ../src, so both always speak to the chain the same way.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { '@core': fileURLToPath(new URL('../src', import.meta.url)) },
    dedupe: ['viem'],
  },
  server: { fs: { allow: ['..'] } },
  build: { target: 'es2022' },
});
