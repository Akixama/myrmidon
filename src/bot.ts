import { Bot, InlineKeyboard, type Context } from 'grammy';
import { formatEther, isAddress, parseEther, type Address } from 'viem';
import { addressUrl, txUrl } from './chain.js';
import { config } from './config.js';
import { uploadImage } from './ipfs.js';
import { MAIN_LAUNCHPAD } from './launchpad.js';
import type { Draft, Kit, Preview } from './service.js';
import type { LaunchRow } from './store.js';

// --- Buy % limits (validated after simulation against % of supply) ---
const MAX_DEV_PCT = 7;    // max % of token supply the dev buy may get
const MAX_WALLET_PCT = 3; // max % of token supply any single bundle wallet may get

type Step = 'name' | 'symbol' | 'image' | 'description' | 'x' | 'telegram' | 'website' | 'devBuy' | 'wallets' | 'eachBuy' | 'withdrawTo' | 'withdrawAmount';

interface WalletPick { label: string; address: Address }

interface Session {
  step?: Step;
  draft: Partial<Draft>;
  preview?: Preview;
  withdrawTo?: Address;
  /** Active wallet-picker state for a pending sell. */
  sellPick?: { launchId: number; pct: number; selected: boolean[]; wallets: WalletPick[] };
}

const sessions = new Map<number, Session>();
const session = (id: number) => {
  let s = sessions.get(id);
  if (!s) sessions.set(id, (s = { draft: {} }));
  return s;
};

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const hype = (wei: bigint, digits = 4) => {
  const n = Number(formatEther(wei));
  return n === 0 ? '0' : n < 0.0001 ? '<0.0001' : n.toLocaleString('en-US', { maximumFractionDigits: digits });
};
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const HTML = { parse_mode: 'HTML' as const, link_preview_options: { is_disabled: true } };

const PROMPTS: Record<Step, string> = {
  name: '<b>Token name?</b>\nFor example: Elysium Frog',
  symbol: '<b>Ticker?</b>\n2 to 10 letters or numbers, for example: EFROG',
  image: config.PINATA_JWT
    ? '<b>Token image</b>\nSend a photo, drag and drop an image file, or paste a link (https:// or ipfs://).'
    : '<b>Token image</b>\nSend an image link (https:// or ipfs://).',
  description: '<b>Description?</b> One or two lines.',
  x: '<b>X (Twitter) link?</b>',
  telegram: '<b>Telegram link?</b>',
  website: '<b>Website?</b>',
  devBuy: `<b>Dev buy</b>\nHow much HYPE should your dev wallet buy at launch?\nMax is <b>${MAX_DEV_PCT}% of supply</b> — the preview will show the exact %.`,
  wallets: `<b>How many bundle wallets?</b> (1 to ${config.MAX_WALLETS})\nEach is a fresh wallet that buys in the launch transaction. With your dev wallet that makes up to 10.`,
  eachBuy: `<b>HYPE per bundle wallet?</b>\nMax is <b>${MAX_WALLET_PCT}% of supply</b> per wallet — the preview will show the exact %.`,
  withdrawTo: '<b>Withdraw HYPE</b>\nSend the Elysium address to send to.',
  withdrawAmount: '<b>How much HYPE?</b> Send a number, or tap Max.',
};

const SKIPPABLE: Step[] = ['image', 'description', 'x', 'telegram', 'website'];
const PRESETS: Partial<Record<Step, string[]>> = {
  devBuy: ['0', '0.5', '1', '2', '5'],
  wallets: ['2', '3', '5', '7', '9'],
  eachBuy: ['0.1', '0.2', '0.5', '1', '2'],
};
const ORDER: Step[] = ['name', 'symbol', 'image', 'description', 'x', 'telegram', 'website', 'devBuy', 'wallets', 'eachBuy'];

export function makeBot(kit: Kit): Bot {
  const bot = new Bot(config.BOT_TOKEN);

  // Private chats only: keys and balances are shown here.
  bot.use(async (ctx, next) => {
    if (ctx.chat && ctx.chat.type !== 'private') return;
    await next();
  });

  const home = async (ctx: Context, edit = false) => {
    const id = BigInt(ctx.from!.id);
    const dev = await kit.devWallet(id);
    const bal = await kit.balance(dev.address).catch(() => null);
    const text =
      `<b>Myrimidon</b>\n\n` +
      `Launch a token and buy from many wallets in the same transaction, before anyone else can.\n\n` +
      `Dev wallet: <code>${dev.address}</code>\n` +
      `Balance: <b>${bal === null ? '…' : hype(bal)} HYPE</b>\n\n` +
      `Send HYPE on Elysium to the dev wallet to fund a launch.`;
    const kb = new InlineKeyboard().text('🚀 New launch', 'new').row().text('📦 My launches', 'list').text('👛 Wallet', 'wallet').row().text('🔄 Refresh', 'home');
    if (edit) await ctx.editMessageText(text, { ...HTML, reply_markup: kb }).catch(() => ctx.reply(text, { ...HTML, reply_markup: kb }));
    else await ctx.reply(text, { ...HTML, reply_markup: kb });
  };

  const ask = async (ctx: Context, step: Step) => {
    session(ctx.chat!.id).step = step;
    const kb = new InlineKeyboard();
    for (const p of PRESETS[step] ?? []) kb.text(step === 'wallets' ? p : `${p} HYPE`, `pick:${p}`);
    if (PRESETS[step]) kb.row();
    if (SKIPPABLE.includes(step)) kb.text('Skip', 'skip');
    if (step === 'withdrawAmount') kb.text('Max', 'pick:max');
    kb.text('✖ Cancel', 'cancel');
    await ctx.reply(PROMPTS[step], { ...HTML, reply_markup: kb });
  };

  const next = async (ctx: Context, step: Step) => {
    const i = ORDER.indexOf(step);
    if (i >= 0 && i < ORDER.length - 1) return ask(ctx, ORDER[i + 1]!);
    return showPreview(ctx);
  };

  const showPreview = async (ctx: Context) => {
    const s = session(ctx.chat!.id);
    s.step = undefined;
    const d = s.draft as Draft;
    const wait = await ctx.reply('Simulating your launch on Elysium mainnet…');
    try {
      const p = await kit.preview(BigInt(ctx.from!.id), d);
      s.preview = p;

      // --- % buy limit checks ---
      if (d.devBuy > 0n && p.devPct > MAX_DEV_PCT) {
        const kb = new InlineKeyboard().text('✏️ Change dev buy', 'new').text('✖ Cancel', 'cancel');
        await ctx.api.editMessageText(
          ctx.chat!.id, wait.message_id,
          `⚠️ Your dev buy would get <b>${p.devPct.toFixed(2)}%</b> of supply — the max is <b>${MAX_DEV_PCT}%</b>.\nLower your dev buy amount and start over.`,
          { ...HTML, reply_markup: kb },
        );
        return;
      }
      const maxWalletPct = p.eachPct.length ? Math.max(...p.eachPct) : 0;
      if (maxWalletPct > MAX_WALLET_PCT) {
        const kb = new InlineKeyboard().text('✏️ Change amount', 'new').text('✖ Cancel', 'cancel');
        await ctx.api.editMessageText(
          ctx.chat!.id, wait.message_id,
          `⚠️ Each bundle wallet would get up to <b>${maxWalletPct.toFixed(2)}%</b> of supply — the max is <b>${MAX_WALLET_PCT}% per wallet</b>.\nLower the per-wallet amount and start over.`,
          { ...HTML, reply_markup: kb },
        );
        return;
      }

      const avg = p.eachPct.length ? p.eachPct.reduce((a, b) => a + b, 0) / p.eachPct.length : 0;
      const cost = p.spend + p.fee + p.gasCost;
      const text =
        `<b>Preview: $${esc(d.symbol)}</b> (${esc(d.name)})\n\n` +
        `Launchpad: <b>${MAIN_LAUNCHPAD.name}</b>\n` +
        `Factory: <code>${short(MAIN_LAUNCHPAD.factory)}</code> · Hook: <code>${short(MAIN_LAUNCHPAD.pool.hooks)}</code>\n\n` +
        (d.devBuy > 0n ? `Dev buy: ${hype(d.devBuy)} HYPE → <b>${p.devPct.toFixed(2)}%</b> of supply\n` : 'No dev buy\n') +
        `${d.wallets} wallets × ${hype(d.eachBuy)} HYPE → about <b>${avg.toFixed(2)}%</b> each\n` +
        `You'll hold <b>${p.totalPct.toFixed(2)}%</b> in total\n\n` +
        `Cost: ${hype(p.spend)} HYPE` +
        (p.fee > 0n ? ` + ${hype(p.fee)} kit fee` : '') +
        ` + about ${hype(p.gasCost)} gas = <b>${hype(cost)} HYPE</b>\n` +
        `Your balance: ${hype(p.balance)} HYPE\n\n` +
        (p.enough
          ? 'Everything happens in one transaction: nobody can buy between your launch and your wallets.'
          : `⚠️ Not enough HYPE. Send at least ${hype(cost - p.balance)} more to your dev wallet, then tap Check again.`);
      const kb = new InlineKeyboard();
      if (p.enough) kb.text('✅ Launch', 'go').row();
      else kb.text('🔄 Check again', 'repreview').row();
      kb.text('✏️ Start over', 'new').text('✖ Cancel', 'cancel');
      await ctx.api.editMessageText(ctx.chat!.id, wait.message_id, text, { ...HTML, reply_markup: kb });
    } catch (err) {
      await ctx.api.editMessageText(ctx.chat!.id, wait.message_id, `Couldn't simulate this launch: ${esc(errText(err))}`, { reply_markup: new InlineKeyboard().text('🔄 Try again', 'repreview').text('✖ Cancel', 'cancel') });
    }
  };

  const launchView = async (ctx: Context, l: LaunchRow, edit = true) => {
    const kb = new InlineKeyboard();
    let text = `<b>$${esc(l.symbol)}</b> (${esc(l.name)})\n`;
    if (l.status === 'pending') text += '\n⏳ Waiting for the launch transaction…\n';
    if (l.status === 'failed') text += '\n❌ The launch did not go through. Your HYPE was not spent (only gas, if the transaction was sent).\n';
    if (l.txHash) text += `<a href="${txUrl(l.txHash)}">Launch transaction</a>\n`;
    if (l.status === 'live' && l.token) {
      text += `\nLaunchpad: <b>${MAIN_LAUNCHPAD.name}</b>\n`;
      text += `Token: <code>${l.token}</code>\n\n`;
      const st = await kit.status(l);
      for (const h of st.holdings) {
        // Dev wallet = creator; bundle wallets numbered from 1
        const label = h.label === 'Dev wallet' ? 'Dev wallet (creator)' : h.label;
        text += `${label} <a href="${addressUrl(h.address)}">${short(h.address)}</a>: ${h.pct.toFixed(2)}%\n`;
      }
      text += `\nYou hold <b>${st.totalPct.toFixed(2)}%</b> in total.\n`;
      // Plain note about why all buys look like same sender on Agora
      text += `ℹ️ On Agora/explorers all buys show your dev wallet as sender — tokens land in each bundle wallet directly. This is normal.\n`;
      text += st.sellAllQuote === null
        ? "Can't quote a sale on the launchpad pool right now (the token may have moved to another exchange).\n"
        : `Selling everything now ≈ <b>${hype(st.sellAllQuote)} HYPE</b>\n`;
      // Sell buttons now go through the wallet picker
      kb.text('Sell 25%', `sellpick:${l.id}:25`).text('Sell 50%', `sellpick:${l.id}:50`).text('Sell 100%', `sellpick:${l.id}:100`).row();
      kb.text('📥 Collect to dev wallet', `collect:${l.id}`).row();
      kb.text('🔑 Export wallet keys', `keys:${l.id}`).row();
    }
    kb.text('🔄 Refresh', `open:${l.id}`).text('⬅ Back', 'list');
    if (edit) await ctx.editMessageText(text, { ...HTML, reply_markup: kb }).catch(() => ctx.reply(text, { ...HTML, reply_markup: kb }));
    else await ctx.reply(text, { ...HTML, reply_markup: kb });
  };

  const ownLaunch = async (ctx: Context, id: number) => {
    const l = await kit.store.launch(id);
    if (!l || l.telegramId !== BigInt(ctx.from!.id)) throw new Error('Launch not found');
    return l;
  };

  // Builds the inline keyboard for the wallet sell picker
  const buildSellPickKb = (launchId: number, pct: number, selected: boolean[], wallets: WalletPick[]): InlineKeyboard => {
    const kb = new InlineKeyboard();
    wallets.forEach((w, i) => {
      kb.text(`${selected[i] ? '✅' : '◻️'} ${w.label} (${short(w.address)})`, `selltog:${launchId}:${pct}:${i}`).row();
    });
    if (selected.some(Boolean)) kb.text(`💸 Confirm sell ${pct}%`, `sellgo:${launchId}:${pct}`).row();
    kb.text('✖ Cancel', `open:${launchId}`);
    return kb;
  };

  // ---- commands ----

  bot.command('start', async (ctx) => {
    sessions.delete(ctx.chat.id);
    await home(ctx);
  });
  bot.command('launch', async (ctx) => {
    sessions.set(ctx.chat.id, { draft: {} });
    await ask(ctx, 'name');
  });
  bot.command('cancel', async (ctx) => {
    sessions.delete(ctx.chat.id);
    await ctx.reply('Cancelled.');
  });

  // ---- buttons ----

  bot.callbackQuery('home', async (ctx) => {
    await ctx.answerCallbackQuery();
    await home(ctx, true);
  });
  bot.callbackQuery('cancel', async (ctx) => {
    sessions.delete(ctx.chat!.id);
    await ctx.answerCallbackQuery('Cancelled');
    await home(ctx);
  });
  bot.callbackQuery('new', async (ctx) => {
    sessions.set(ctx.chat!.id, { draft: {} });
    await ctx.answerCallbackQuery();
    await ask(ctx, 'name');
  });
  bot.callbackQuery('skip', async (ctx) => {
    const s = session(ctx.chat!.id);
    await ctx.answerCallbackQuery();
    if (s.step && SKIPPABLE.includes(s.step)) {
      if (s.step === 'image') s.draft.image = '';
      await next(ctx, s.step);
    }
  });
  bot.callbackQuery(/^pick:(.+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    await handleInput(ctx, ctx.match[1]!);
  });
  bot.callbackQuery('repreview', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showPreview(ctx);
  });

  bot.callbackQuery('go', async (ctx) => {
    const s = session(ctx.chat!.id);
    if (!s.preview || !s.draft.symbol) return ctx.answerCallbackQuery('This preview expired. Start again.');
    const d = s.draft as Draft;
    const p = s.preview;
    s.preview = undefined; // one tap, one launch
    await ctx.answerCallbackQuery('Launching…');
    await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
    const msg = await ctx.reply(`🚀 Launching $${esc(d.symbol)}… this takes a few seconds.`, HTML);
    try {
      const l = await kit.launch(BigInt(ctx.from.id), d, p);
      sessions.delete(ctx.chat!.id);
      await ctx.api.deleteMessage(ctx.chat!.id, msg.message_id).catch(() => {});
      if (l.status === 'live') await ctx.reply(`✅ <b>$${esc(d.symbol)} is live!</b>`, HTML);
      await launchView(ctx, l, false);
    } catch (err) {
      await ctx.api.editMessageText(ctx.chat!.id, msg.message_id, `❌ Launch failed: ${esc(errText(err))}`, HTML);
    }
  });

  bot.callbackQuery('list', async (ctx) => {
    await ctx.answerCallbackQuery();
    const ls = await kit.store.launches(BigInt(ctx.from.id));
    const kb = new InlineKeyboard();
    for (const l of ls) kb.text(`$${l.symbol} · ${l.status} · ${l.createdAt.toISOString().slice(5, 10)}`, `open:${l.id}`).row();
    kb.text('⬅ Back', 'home');
    await ctx.editMessageText(ls.length ? '<b>Your launches</b>' : 'No launches yet.', { ...HTML, reply_markup: kb });
  });

  bot.callbackQuery(/^open:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    await launchView(ctx, await ownLaunch(ctx, Number(ctx.match[1])));
  });

  // ---- sell wallet picker ----

  /** Shows the wallet picker for a sell. All wallets checked by default. */
  bot.callbackQuery(/^sellpick:(\d+):(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const launchId = Number(ctx.match[1]);
    const pct = Number(ctx.match[2]);
    const l = await ownLaunch(ctx, launchId);
    if (!l.token) return;
    const dev = await kit.devWallet(BigInt(ctx.from.id));
    const bundle = await kit.store.bundle(launchId);
    const wallets: WalletPick[] = [
      { label: 'Dev wallet (creator)', address: dev.address },
      ...bundle.map((b, i) => ({ label: `Bundle wallet ${i + 1}`, address: b.address })),
    ];
    const s = session(ctx.chat!.id);
    s.sellPick = { launchId, pct, selected: wallets.map(() => true), wallets };
    const kb = buildSellPickKb(launchId, pct, s.sellPick.selected, wallets);
    const text = `<b>Sell ${pct}%</b>\nChoose which wallets to sell from. Tap to toggle ✅/◻️`;
    await ctx.editMessageText(text, { ...HTML, reply_markup: kb }).catch(() => ctx.reply(text, { ...HTML, reply_markup: kb }));
  });

  /** Toggles one wallet in the picker and refreshes the keyboard. */
  bot.callbackQuery(/^selltog:(\d+):(\d+):(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const s = session(ctx.chat!.id);
    if (!s.sellPick) return;
    const wi = Number(ctx.match[3]);
    s.sellPick.selected[wi] = !s.sellPick.selected[wi];
    const { launchId, pct, selected, wallets } = s.sellPick;
    await ctx.editMessageReplyMarkup({ reply_markup: buildSellPickKb(launchId, pct, selected, wallets) }).catch(() => {});
  });

  /** Executes the sell with the wallets the user chose in the picker. */
  bot.callbackQuery(/^sellgo:(\d+):(\d+)$/, async (ctx) => {
    const s = session(ctx.chat!.id);
    if (!s.sellPick || s.sellPick.launchId !== Number(ctx.match[1])) {
      return ctx.answerCallbackQuery('Sell session expired. Open the launch and try again.');
    }
    const { launchId, pct, selected } = s.sellPick;
    s.sellPick = undefined;
    const l = await ownLaunch(ctx, launchId);
    // Map picker indices to service indices: 0=dev (-1), 1..N=bundle wallets (0..N-1)
    const walletIndices = selected.map((v, i) => (v ? i - 1 : null)).filter((v): v is number => v !== null);
    const count = walletIndices.length;
    await ctx.answerCallbackQuery(`Selling ${pct}% from ${count} wallet${count !== 1 ? 's' : ''}…`);
    const msg = await ctx.reply(`Selling ${pct}% from ${count} wallet${count !== 1 ? 's' : ''} in one transaction…`);
    try {
      const r = await kit.sell(l, pct, walletIndices);
      await ctx.api.editMessageText(ctx.chat!.id, msg.message_id, `✅ Sold ${pct}%. About <b>${hype(r.received)} HYPE</b> went to your dev wallet.\n<a href="${txUrl(r.hash)}">Transaction</a>`, HTML);
      await launchView(ctx, l, false);
    } catch (err) {
      await ctx.api.editMessageText(ctx.chat!.id, msg.message_id, `❌ ${esc(errText(err))}`, HTML);
    }
  });

  // ---- collect & keys ----

  bot.callbackQuery(/^collect:(\d+)$/, async (ctx) => {
    const l = await ownLaunch(ctx, Number(ctx.match[1]));
    await ctx.answerCallbackQuery('Collecting…');
    const msg = await ctx.reply('Moving tokens from every bundle wallet to your dev wallet…');
    try {
      const hash = await kit.collect(l);
      await ctx.api.editMessageText(ctx.chat!.id, msg.message_id, `✅ Done. <a href="${txUrl(hash)}">Transaction</a>`, HTML);
      await launchView(ctx, l, false);
    } catch (err) {
      await ctx.api.editMessageText(ctx.chat!.id, msg.message_id, `❌ ${esc(errText(err))}`, HTML);
    }
  });

  bot.callbackQuery(/^keys:(\d+)$/, async (ctx) => {
    const l = await ownLaunch(ctx, Number(ctx.match[1]));
    await ctx.answerCallbackQuery();
    const keys = await kit.exportBundleKeys(l);
    const text =
      `🔑 <b>Bundle wallet keys for $${esc(l.symbol)}</b>\nAnyone with these keys controls the wallets. Delete this message after saving them.\n\n` +
      keys.map((k, i) => `Wallet ${i + 1} <code>${k.address}</code>\n<tg-spoiler><code>${k.key}</code></tg-spoiler>`).join('\n\n');
    await ctx.reply(text, HTML);
  });

  // ---- dev wallet ----

  bot.callbackQuery('wallet', async (ctx) => {
    await ctx.answerCallbackQuery();
    const dev = await kit.devWallet(BigInt(ctx.from.id));
    const bal = await kit.balance(dev.address);
    await ctx.editMessageText(`<b>Dev wallet</b>\n<code>${dev.address}</code>\nBalance: <b>${hype(bal)} HYPE</b>`, {
      ...HTML,
      reply_markup: new InlineKeyboard().text('💸 Withdraw HYPE', 'withdraw').row().text('🔑 Export key', 'exportdev').row().text('⬅ Back', 'home'),
    });
  });

  bot.callbackQuery('exportdev', async (ctx) => {
    await ctx.answerCallbackQuery();
    const key = await kit.exportDevKey(BigInt(ctx.from.id));
    await ctx.reply(`🔑 <b>Dev wallet key</b>\nAnyone with it controls your wallet. Delete this message after saving it.\n\n<tg-spoiler><code>${key}</code></tg-spoiler>`, HTML);
  });

  bot.callbackQuery('withdraw', async (ctx) => {
    await ctx.answerCallbackQuery();
    sessions.set(ctx.chat!.id, { draft: {} });
    await ask(ctx, 'withdrawTo');
  });

  // ---- typed answers ----

  /** Handle a photo sent as the token image — downloads from Telegram and uploads to IPFS. */
  bot.on('message:photo', async (ctx) => {
    const s = session(ctx.chat.id);
    if (s.step !== 'image') return;
    if (!config.PINATA_JWT) return ctx.reply('Photo upload is off here. Send an image link instead, or tap Skip.');
    try {
      const file = await ctx.api.getFile(ctx.message.photo.at(-1)!.file_id);
      const res = await fetch(`https://api.telegram.org/file/bot${config.BOT_TOKEN}/${file.file_path}`);
      s.draft.image = await uploadImage(new Uint8Array(await res.arrayBuffer()), 'token.jpg');
      await ctx.reply('✅ Image uploaded.');
      await next(ctx, 'image');
    } catch (err) {
      await ctx.reply(`Couldn't upload the image: ${errText(err)}. Send a link instead, or tap Skip.`);
    }
  });

  /** Handle an image file (dragged in or sent as document) — same as photo upload. */
  bot.on('message:document', async (ctx) => {
    const s = session(ctx.chat.id);
    if (s.step !== 'image') return;
    if (!config.PINATA_JWT) return ctx.reply('File upload is off here. Send an image link instead, or tap Skip.');
    const doc = ctx.message.document;
    if (!doc.mime_type?.startsWith('image/')) {
      return ctx.reply('Please send an image file (JPG, PNG, GIF, WebP, etc.), or paste a link.');
    }
    try {
      const file = await ctx.api.getFile(doc.file_id);
      const res = await fetch(`https://api.telegram.org/file/bot${config.BOT_TOKEN}/${file.file_path}`);
      const ext = doc.mime_type.split('/')[1] ?? 'jpg';
      s.draft.image = await uploadImage(new Uint8Array(await res.arrayBuffer()), `token.${ext}`);
      await ctx.reply('✅ Image uploaded.');
      await next(ctx, 'image');
    } catch (err) {
      await ctx.reply(`Couldn't upload the image: ${errText(err)}. Send a link instead, or tap Skip.`);
    }
  });

  bot.on('message:text', async (ctx) => {
    if (ctx.message.text.startsWith('/')) return;
    await handleInput(ctx, ctx.message.text.trim());
  });

  const handleInput = async (ctx: Context, v: string) => {
    const s = session(ctx.chat!.id);
    const d = s.draft;
    const amount = (x: string) => {
      if (!/^\d*\.?\d+$/.test(x)) throw new Error('Send a number, like 0.5');
      return parseEther(x);
    };
    try {
      switch (s.step) {
        case 'name':
          if (v.length < 1 || v.length > 32) throw new Error('Use 1 to 32 characters');
          d.name = v;
          return next(ctx, 'name');
        case 'symbol': {
          const t = v.replace(/^\$/, '').toUpperCase();
          if (!/^[A-Z0-9]{2,10}$/.test(t)) throw new Error('Use 2 to 10 letters or numbers');
          d.symbol = t;
          return next(ctx, 'symbol');
        }
        case 'image':
          if (!/^(https:\/\/|ipfs:\/\/)\S+$/.test(v)) throw new Error('Send a link starting with https:// or ipfs://');
          d.image = v;
          return next(ctx, 'image');
        case 'description':
          d.description = v.slice(0, 280);
          return next(ctx, 'description');
        case 'x':
        case 'telegram':
        case 'website':
          if (!/^https?:\/\/\S+$/.test(v)) throw new Error('Send a link starting with https://');
          d[s.step] = v;
          return next(ctx, s.step);
        case 'devBuy':
          d.devBuy = amount(v);
          return next(ctx, 'devBuy');
        case 'wallets': {
          const n = Number(v);
          if (!Number.isInteger(n) || n < 1 || n > config.MAX_WALLETS) throw new Error(`Send a whole number from 1 to ${config.MAX_WALLETS}`);
          d.wallets = n;
          return next(ctx, 'wallets');
        }
        case 'eachBuy': {
          const a = amount(v);
          if (a < parseEther('0.001')) throw new Error('At least 0.001 HYPE per wallet');
          d.eachBuy = a;
          return next(ctx, 'eachBuy');
        }
        case 'withdrawTo':
          if (!isAddress(v)) throw new Error("That isn't an address");
          s.withdrawTo = v as Address;
          return ask(ctx, 'withdrawAmount');
        case 'withdrawAmount': {
          const to = s.withdrawTo!;
          const a = v.toLowerCase() === 'max' ? ('max' as const) : amount(v);
          s.step = undefined;
          const msg = await ctx.reply('Sending…');
          const hash = await kit.withdraw(BigInt(ctx.from!.id), to, a);
          sessions.delete(ctx.chat!.id);
          await ctx.api.editMessageText(ctx.chat!.id, msg.message_id, `✅ Sent. <a href="${txUrl(hash)}">Transaction</a>`, HTML);
          return;
        }
        default:
          return home(ctx);
      }
    } catch (err) {
      await ctx.reply(`⚠️ ${esc(errText(err))}`, HTML);
    }
  };

  bot.catch((err) => {
    console.error('bot error', err.error);
    err.ctx.reply(`Something went wrong: ${errText(err.error)}`).catch(() => {});
  });

  return bot;
}

function errText(err: unknown): string {
  const e = err as { shortMessage?: string; message?: string; details?: string };
  const m = e?.shortMessage ?? e?.message ?? String(err);
  if (/insufficient funds/i.test(m)) return 'Not enough HYPE in your dev wallet for this plus gas.';
  if (/price moved/i.test(m)) return 'The price moved too much. Nothing was sold.';
  return m.split('\n')[0]!.slice(0, 200);
}
