# Myrmidon

A website (and later a Telegram bot) for Elysium. Myrmidon launches a token on Elysium's busiest launchpad and buys from many fresh wallets in the same transaction, so nobody can buy in between. Later it sells from every wallet at once, or moves everything back to the dev wallet.

## How it works

- Each user gets a **dev wallet**. With EIP-7702 it runs the code in `contracts/KitAccount.sol` for its own transactions, so the dev wallet itself is the creator, gets the dev buy, and gets 100% of creator fees.
- **Launch** is one transaction: create the token with the dev buy, then one buy per bundle wallet, with tokens sent straight to each wallet, then the kit fee.
- **Sell 25 / 50 / 100%** and **Collect** are one transaction each. Bundle wallets get pointed at KitAccount inside that transaction using authorizations the bot signs, so they never need HYPE for gas. A bundle wallet only obeys the dev wallet it signed for.
- Every launch and sell is simulated against live mainnet first. The preview shows the exact % each wallet gets, and the real transaction has slippage floors (`SLIPPAGE_BPS`).
- KitAccount lives at a fixed CREATE2 address (`0x7073…D3Ef`). The bot deploys it with the first user's launch if it isn't there yet.

Launchpad: factory `0x38d3…cd15`, pool manager `0xe2e1…23f1`, hook `0x6b12…f8EC`, universal router `0x1b34…3c1a`. These were read from real launches on 7 Nov 2026; see `src/launchpad.ts`.

## Website (web/)

The main product. A static site, so there's no server or database:

- Keys are made in the browser and encrypted with the user's password (PBKDF2 + AES-GCM) in localStorage. **Download backup** saves the same encrypted file, and the app can restore from it.
- Users fund the dev wallet by sending HYPE to it, or with one click from MetaMask or Rabby.
- It uses the same engine as the bot: `src/kit.ts`, `src/launchpad.ts` and `src/deploy.ts`, imported as `@core`.
- Settings (all optional, at build time): `VITE_FEE_WALLET`, `VITE_FEE_BPS` (default 200, i.e. 2%), `VITE_RPC_URLS`, `VITE_EXPLORER_URL`.

```
cd web
npm ci
npm run dev      # local site
npm run build    # static files in web/dist; deploy to Vercel (vercel.json included)
```

To try the site against a local mainnet fork, run `npx hardhat node --port 8547` from the repo root, then start the site with `VITE_RPC_URLS=http://127.0.0.1:8547`. Checked on 7 Nov 2026: a launch with 10 wallets, sell 50%, collect, sell 100%, and lock/unlock all worked from the UI.

## Telegram bot (src/)

## Run it

1. Make a new bot with @BotFather (not Oryn's).
2. Copy `.env.example` to `.env` and fill in `BOT_TOKEN`, `MASTER_KEY`, `DATABASE_URL` (a new Supabase project, or the same one: tables are prefixed `kit_`), and `FEE_WALLET`.
3. `npm ci && npm run build && npm start`

Hosting: `render.yaml` works as a Render Blueprint (free plan) with `/health` for an uptime pinger. **Free Render hours are shared per workspace (750/month)**, and Oryn already uses most of them, so put this bot in a different Render workspace or on another free host.

## Tests

- `npm run sim`: full launch, then sell from all wallets, plus safety checks, as simulated calls against live mainnet. No money spent.
- `scripts/fork-test.ts`: the bot's own service code with real 7702 transactions on a local fork:
  1. `npx hardhat node --port 8547`
  2. `npx tsx scripts/fork-test.ts`

Last run (7 Nov 2026): all checks passed. A launch with 6 wallets used 1.6M gas.

## Before real users

- Do one small real launch yourself (for example 0.05 HYPE dev buy, 2 wallets × 0.02).
- The contract isn't audited. Keep amounts small at first.
- Selling uses the launchpad's own pool. If a token graduates to another exchange, sell with the exported keys or through Oryn.
- Back up `MASTER_KEY`.
