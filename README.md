# Myrimdon

Live at **https://myrimdon.com**. A website (and later a Telegram bot) for launching tokens on Elysium. You pick one of eight launchpads, and your token, the dev buy and up to nine wallet buys go out together. You can also browse every coin on Elysium's launchpads and buy one with up to ten of your wallets in one transaction. Afterwards you sell from exactly the wallets you choose, or move everything back to the dev wallet.

## How it works

- Each user gets a **dev wallet**. With EIP-7702 it runs the code in `contracts/KitAccount.sol` for its own transactions, so the dev wallet itself is the creator and gets the dev buy. The launchpad sets the creator fee split.
- **At most 10 wallets per launch**: the dev wallet plus up to 9 others. Buys are capped at 7% of supply for the dev wallet (5% on Kleos) and 3% for each other wallet.
- **Kit fee**: 2% of all HYPE spent on a launch (`VITE_FEE_BPS=200`), sent to the fee wallet inside the launch transaction.
- Every launch and sale is simulated against live mainnet first. The preview shows the exact share each wallet gets, and every buy and sale has a 5% price floor.
- KitAccount lives at a fixed CREATE2 address (`0x7073…D3Ef`). The first launch on a chain deploys it if it isn't there yet.

### Two ways for wallets to buy

- **Same transaction** (the default): the launch and every wallet buy are one transaction, so nothing can land between them. Charts show the dev wallet as the buyer.
- **Separate wallet buys**: each wallet sends its own buy. Every buy is signed before launch and sent right behind it; the launch carries a higher tip so it is processed first. A buy that misses retries against the live price. Each wallet pays from its own HYPE, and the dev wallet only tops up a wallet that is short. Buys can land a block after the launch, so another trade can occasionally get in between, and any top-up transfers are visible on the explorer.

### After launch

- **Sell 25 / 50 / 100%** from the wallets you tick, in one transaction paid by the dev wallet. Wallets that used Same transaction need no gas of their own: they get pointed at KitAccount inside that transaction, and each one only obeys the dev wallet it signed for.
- **Collect** moves every wallet's tokens and HYPE back to the dev wallet.
- **Auto-sell** (take profit and stop-loss): steps that sell part of one wallet when the market cap climbs to a target or falls to a stop, shown on a market-cap ladder. They run only while the tab is open and unlocked. Market cap comes from Agora's public token feed.
- **Launch presets**: save a New launch setup (launchpad, tax, dev buy, wallet count or picked wallets, each wallet's HYPE, buy mode, links) and load it in one click. Kept per connected account in localStorage (`myrimdon.presets.{account}`); the token's name, ticker and image are never saved.
- **Bundle dashboard**: on a launch's page, every wallet in one table (share of supply, what its coins are worth, its HYPE, its profit) with a total row, and one sale of 25/50/100% across all the bundle wallets. Worth and profit come from Agora; before Agora lists a new coin, worth is each wallet's slice of the pool's sell-all quote (marked ≈) and profit is against what it paid at launch (saved per wallet since Nov 2026).

## Tokens: every coin on Elysium

- **Tokens** is a board like Agora's: three columns, **New** (newest launches), **Heating up** (Agora's trending sort) and **Runners** (by market cap), each a list of cards with the coin's picture, its launchpad, age, links, buys and sells over 24h, market cap, volume and a quick-buy button (it opens the coin with that amount already priced for the dev wallet; buying still takes a press). A launchpad row and search narrow all three. The columns refresh every 8, 15 and 30 seconds, about 14 requests a minute in all, under Agora's 30 a minute for each visitor (a free key from developers.agoradex.app raises that); a column that gets rate-limited keeps what it shows and backs off. New holds still while the pointer is on it. Each coin has its own page: market-cap chart (1h, 24h, 7d, all), price, volume, holders, recent trades and top holders with their profit. The data comes from Agora's public API (`api.agoradex.app`), called straight from the browser (`web/src/engine/agora.ts`).
- **Buy with your connected wallet**: "Your wallet" (MetaMask or Rabby) comes first and is picked by default. In one transaction the launch wallet buys for it and the tokens go straight into your wallet, paid from your wallet in one approval; in Separate buys your wallet sends its own buy. The coin page then has **Your wallet: sell 25 / 50 / 100%**, through Agora's route, approved in your wallet (an approval first when the router can't spend the coin yet), with the HYPE straight back to it.
- **Buy with up to 10 wallets**: pick your wallet and any of your saved wallets (the launch wallet and others), the same amount for each or each its own. Myrimdon finds every HYPE pool for the coin on the v4 pool manager, prices the buy on the three deepest, and uses the one that gives the most tokens and would go through. All the buys are one transaction from the dev wallet, so each wallet gets its own tokens and charts show one buy. Every buy has a 5% price floor, and the 2% kit fee applies as on launches. Your connected wallet pays what the dev wallet is missing, in one approval.
- **Separate buys** (the other choice in the buy panel): each wallet sends its own buy with its own HYPE, so charts show each wallet as a buyer. The dev wallet first tops up only the wallets that are short (buy plus gas) and pays the kit fee, in one transaction; then every wallet's buy goes out at once. Every floor uses the worst rate in the quote, since the buys can land in any order. A buy that misses keeps its HYPE in that wallet, and the panel names it. The panel asks you to post which wallets are your team's and has a "Copy addresses" button for that.
- A bought coin shows up under Launches ("bought here"), with Sell, Collect and Take profit working as for a launch.
- **Other launchpads' pools**: many coins trade only on a launchpad's own pool manager (BOXA v4, Kleos v4, ElysPump v4, Eleos, Zyora, Elyxa), on v3-style pools, on Agora's own pools, or against WHYPE. For those Myrimdon uses Agora's public swap route (`/api/v1/quote`, 5% floor), and also whenever it gives clearly more than the direct pool. Agora takes 0.5% on routed trades, shown in the preview. Myrimdon only sends routed transactions to Agora's router (`0xaf8d…a295`) and only approves that router, so anything else the API returns is refused. Agora's router pays whoever sends the transaction, so:
  - one transaction: the dev wallet buys, then passes each wallet its share, set 2% under the quote, in the same transaction (the rest stays in the dev wallet; a bigger price move undoes the whole buy);
  - separate buys: each wallet sends its own and receives its own;
  - selling: the dev wallet gathers the chosen wallets' tokens (as Collect does), sells them in one transaction, then sends exactly the HYPE that came in to your connected wallet.
- **Portfolio**: every coin held across your connected wallet, the launch wallet and your saved wallets, grouped by coin: what it's worth (HYPE and dollars), what it cost, profit or loss, and which wallets hold it, plus totals (worth, HYPE, profit and loss, profit taken). It reads Agora's `/wallets/{address}`, one paced request per wallet every 90 seconds. A coin launched or bought here opens its own page (Sell, Take profit); any other opens its Tokens page.
- **Traders**: watch any wallet — paste an address and see its worth, HYPE, profit and loss, coins held and latest trades (Agora's `/wallets` feed, refreshed every minute). The list is private to the browser (localStorage `myrimdon.traders`); each trader has its own page at `/traders/{address}`.
- **Your trades on the chart**: each coin's chart marks your buys (B, under the candle) and sells (S, over it) with their HYPE size, from every wallet of yours (Agora's `/wallets/{address}/trades`, cached a minute).
- **Coin details**: description, tax and where it goes (creator, holders, burn, platform), all-time high, buys and sells over 24h, where it trades, creator and launch time.
- **Filters**: market cap range, 24h volume, 24h trades, how recently it launched, and hiding copies (the same name and ticker launched again and again; on by default). Agora's list has no filters, so they run on each column's latest 60 coins, instantly and without new requests. They're remembered in this browser.

## Launchpads

Montra, ElysPump, Kleos, PerpMe, Pangea and Ascend use the official Elysium v4 pool manager `0xe2e1…23f1` and Universal Router `0x1b34…3c1a`; BOXA and Zyora run their own pool managers. Each has its own pool key and launch format; see `src/launchpad.ts`. Every launch's gas is estimated with the kit code in place (plus 25%), since launches differ a lot: about 2.3M for BOXA or Zyora with two wallets, 5.5M for Kleos, 7M for Ascend.

| Launchpad | Factory | Notes |
| --- | --- | --- |
| Montra (v4) | `0x38d3…cd15`, hook `0x6b12…f8EC` | One trading fee for buys and sells: 1, 2, 3, 5 or 10% |
| ElysPump (v3) | `0xbacf…e0cc` | Buy and sell tax 0–10%; dev wallet gets 70% |
| Kleos (v5) | `0x1c24…2E6A` | Buy and sell tax 1–10%; dev wallet gets 80%; dev buy capped at 5% |
| PerpMe (v4) | `0xa338…48bd` | 1% pool fee, no transfer tax |
| Pangea | `0x9Ae1…03CB` | 1% hook fee, 40 HYPE opening market cap; token addresses end in `6ea` |
| BOXA | `0xa9f0…5e42`, its own pool manager `0x06c6…b2c4`, hook `0xB3E2…2AcC` | Buy and sell tax 1–10% (in millionths onchain); dev wallet gets 70%. Bundles and sells go through the Universal Router on BOXA's pool manager (`0xeb9e…d5b3`). The launch takes no HYPE, so the dev buy is the first router buy in the same transaction. Layout read from 40 real launches (boxa.pro was down) and checked by simulation |
| Zyora | `0x878b…c0BD`, its own pool manager `0x9fc4…536d`, router `0x43d3…F122` | 1% trading fee; dev wallet gets 70%. Contracts from zyora.fun's config. The bundle is the launch (dev buy as Zyora's first buy), then Zyora's `buyExactIn` for each wallet, in one transaction. Sells go through Agora's route |
| Ascend | `0x63f6…4d19`, hook `0xe0dE…a8eC` | Pairs with WHYPE; Ascend sets the fee. The launch takes no HYPE and carries no picture or description (Ascend's site adds those). Buys wrap HYPE in the Universal Router (current swap layout); the dev buy is the first of them. Sells go through Agora's route |

## Website (web/)

The main product. One server function handles image uploads (`web/api/upload-image.mjs`, Vercel Blob); wallets and transactions stay in the browser.

- **Connect, no password:** users press Connect (top right) and sign one message with MetaMask or Rabby. That signature, through HKDF, becomes the AES-GCM key that locks their Myrimdon wallets in localStorage, one set per wallet account. The first time, the wallet signs twice to check it signs the same way each time; wallets that don't are refused. Switching accounts in the wallet locks the app. The app stays unlocked for 15 minutes after you leave it (the back button, the home page, a reload): the vault's AES key is kept in IndexedDB as a non-extractable CryptoKey, only reopens the wallets if the same account is still connected, and **Disconnect** clears it at once (`web/src/engine/session.ts`). **Download backup** saves the same locked file, and it only restores with the same account. Older password vaults and backups are opened once with their password and moved to the connected account. Users can import wallets by private key, pick any saved wallet as the dev wallet, use saved wallets as the other wallets in a launch, and export every key as a text file.
- **Your wallet is the money wallet:** the connected wallet's balance is the one shown. Myrimdon's own launch wallet sends each launch (it has to run KitAccount through EIP-7702, which MetaMask won't allow for its accounts), and when you press Launch, your connected wallet pays exactly what that launch wallet is missing in one approval. Every sale and any HYPE collected from bundle wallets pays the connected wallet. Tokens still collect into the launch wallet so they can be sold.
- **Shared engine:** it uses the same code as the bot (`src/kit.ts`, `src/launchpad.ts`, `src/deploy.ts`), imported as `@core`.
- **Settings** (at build time; production values are in `web/.env.production`): `VITE_FEE_WALLET`, `VITE_FEE_BPS`, `VITE_RPC_URLS`, `VITE_EXPLORER_URL`. Image uploads need `BLOB_READ_WRITE_TOKEN` on Vercel (see `web/UPLOADS.md`).

```
cd web
npm ci
npm run dev      # local site
npm run build    # static files in web/dist
node verify.mjs  # wallet selection, percentage and upload checks
```

**Deploying:** pushing to `main` on GitHub deploys myrimdon.com on Vercel automatically (project `myrmidon`, root directory `web`).

To try the site against a local mainnet fork, run `npx hardhat node --port 8547` from the repo root, then start the site with `VITE_RPC_URLS=http://127.0.0.1:8547`. Checked on 10 Nov 2026: a same-transaction launch, selling 50% from chosen wallets, take-profit steps, and a separate-buys launch with self-funded wallets, where the dev wallet paid only its own share and no top-up was sent.

## Telegram bot (src/)

Not live yet. It shares the engine above but still has the older single-launchpad flow.

1. Make a new bot with @BotFather (not Oryn's).
2. Copy `.env.example` to `.env` and fill in `BOT_TOKEN`, `MASTER_KEY`, `DATABASE_URL` (a new Supabase project, or the same one: tables are prefixed `kit_`), and `FEE_WALLET`.
3. `npm ci && npm run build && npm start`

Hosting: `render.yaml` works as a Render Blueprint (free plan) with `/health` for an uptime pinger. **Free Render hours are shared per workspace (750/month)**, and Oryn already uses most of them, so put this bot in a different Render workspace or on another free host.

## Tests

- `npm run sim`: full launch, then sell from all wallets, plus safety checks, as simulated calls against live mainnet. No money spent.
- `scripts/fork-test.ts`: the bot's own service code with real 7702 transactions on a local fork:
  1. `npx hardhat node --port 8547`
  2. `npx tsx scripts/fork-test.ts`
- `web/verify.mjs`: the website's wallet selection, percentage and upload checks.
- `web/launch-fork.mjs`: a launch with a dev buy and two bundle wallets on any launchpad, in either buy mode, on a local fork (`PAD=boxa TAX=300 MODE=separate SELL=1 node launch-fork.mjs`; `LIVE=1 RPC=https://rpc.elysium.kinetiq.xyz` only previews against mainnet).
- `web/buy-fork.mjs`: buying a live coin with three wallets (one transaction, or `MODE=separate` for separate buys), selling from one, and buying again, on a local fork:
  1. `FORK_RPC_URL=https://rpc.elysium.kinetiq.xyz npx hardhat node --port 8547`
  2. `cd web && TOKENS=<coin address> node buy-fork.mjs` (with `LIVE=1 RPC=https://rpc.elysium.kinetiq.xyz` it only prices against mainnet, no money moves)
- Clicking through the app on the fork: put `VITE_RPC_URLS=http://127.0.0.1:8547` and a throwaway `VITE_TEST_KEY` in `web/.env.fork` (git-ignored), fund that key on the fork, then `npm run dev -- --mode fork`. The key stands in for MetaMask in development only (`web/src/devWallet.ts`).

## Things to keep in mind

- The contract isn't audited. Keep amounts small until you've done a few real launches.
- Selling uses the launchpad's own pool. If a token graduates to another exchange, sell with the exported keys.
- Back up `MASTER_KEY` (bot) and the wallet backup file (website). Without them, keys can't be recovered.
