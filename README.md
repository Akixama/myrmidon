# Myrimidon

A website (and later a Telegram bot) for Elysium. Myrimidon launches on Montra or ElysPump v3 and buys from many fresh wallets in the same transaction, so nobody can buy in between. Later it sells from chosen wallets at once, or moves everything back to the dev wallet.

## How it works

- Each user gets a **dev wallet**. With EIP-7702 it runs the code in `contracts/KitAccount.sol` for its own transactions, so the dev wallet itself is the creator and gets the dev buy. The launchpad sets the fee split.
- **Launch** is one transaction: create the token with the dev buy, then one buy per bundle wallet, with tokens sent straight to each wallet, then the kit fee.
- **Sell 25 / 50 / 100%** and **Collect** are one transaction each. Bundle wallets get pointed at KitAccount inside that transaction using authorizations the bot signs, so they never need HYPE for gas. A bundle wallet only obeys the dev wallet it signed for.
- Every launch and sell is simulated against live mainnet first. The preview shows the exact % each wallet gets, and the real transaction has slippage floors (`SLIPPAGE_BPS`).
- KitAccount lives at a fixed CREATE2 address (`0x7073…D3Ef`). The bot deploys it with the first user's launch if it isn't there yet.

Launchpads: Montra uses factory `0x38d3…cd15` and hook `0x6b12…f8EC`; ElysPump v3 uses factory/hook `0xbacf…e0cc`. Both use the official Elysium v4 pool manager `0xe2e1…23f1` and Universal Router `0x1b34…3c1a`, but have different pool keys and launch parameters. ElysPump's route was checked against successful on-chain launches and a read-only launch, buy and sell simulation. See `src/launchpad.ts`.

## Website (web/)

The main product. The site uses one server function for image uploads, but wallets and transactions remain in the browser:

- Keys are made in the browser and encrypted with the user's password (PBKDF2 + AES-GCM) in localStorage. **Download backup** saves the same encrypted file, and the app can restore from it.
- Users fund the dev wallet by sending HYPE to it, or with one click from MetaMask or Rabby.
- The launch form chooses Montra or ElysPump v3. ElysPump's buy and sell tax can be set from 0–10%; its platform keeps 30% of collected tax and the dev wallet receives the other 70%. Each launch remembers its launchpad so later sales use the right pool.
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
