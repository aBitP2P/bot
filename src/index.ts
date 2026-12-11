import "dotenv/config";
import { Telegraf, session } from "telegraf";
import { type BotContext, type SessionData } from "./types.js";
import {
  resumeHoldInvoiceWatches,
  startCancelledOrdersCleanup,
  startEscrowMonitor,
  startOrderTimeoutsMonitor,
} from "./services/monitor.js";
import { userMiddleware } from "./middlewares/auth.js";
import { Strings } from "./shared/constants.js";
import { resetSession } from "./utils/session.js";
import { registerCommands, isRegisteredCommand } from "./bot/commands.js";
import { registerCallbacks } from "./bot/callbacks.js";
import { registerClaimActions } from "./bot/claimActions.js";
import { registerTextHandler } from "./bot/textHandler.js";
import { testLndConnection } from "./core/lightning/client.js";
import { TELEGRAM_HANDLER_TIMEOUT_MS } from "./config/lightning.js";
import { validateEnv } from "./config/validateEnv.js";
import {
  closeNostrPublisher,
  getNostrPublisherIdentity,
} from "./services/nostrPublisher.js";

// Falla al arrancar si faltan variables requeridas (también se valida en
// lightning/client.ts, antes de construir el cliente gRPC).
validateEnv();

const nostrIdentity = getNostrPublisherIdentity();
if (nostrIdentity) {
  console.log(
    `[nostr] Publicando estados NIP-69 como ${nostrIdentity.npub} (${nostrIdentity.hex})`,
  );
}

const bot = new Telegraf<BotContext>(process.env.BOT_TOKEN!, {
  handlerTimeout: TELEGRAM_HANDLER_TIMEOUT_MS,
});

bot.use(
  session({ defaultSession: (): SessionData => ({ step: "IDLE", draft: {} }) }),
);
bot.use(userMiddleware);
bot.use((ctx, next) => {
  if (
    ctx.message &&
    "text" in ctx.message &&
    isRegisteredCommand(ctx.message.text)
  ) {
    resetSession(ctx);
  }
  return next();
});
registerCommands(bot);
registerClaimActions(bot);

bot.start(async (ctx) => {
  const text =
    `🤖 *¡Bienvenido a aBitP2P! / Welcome to aBitP2P!*\n\n` +
    `🇪🇸 *ESPAÑOL*\n` +
    `1️⃣ Crea tu orden con /buy o /sell y elige *Lightning* u *On-chain*.\n` +
    `2️⃣ ¿Vas a operar *On-chain*? Configura primero tu contraseña con /setpass. Las órdenes Lightning no la necesitan.\n` +
    `3️⃣ Revisa los comandos con /help y cambia el idioma con /setlang.\n\n` +
    `📢 *Comunidad:* Chat general ${Strings.GeneralChatTag} | Órdenes ${Strings.OrderChannelTag}\n\n` +
    `➖ ➖ ➖ ➖ ➖ ➖ ➖\n\n` +
    `🇬🇧 *ENGLISH*\n` +
    `1️⃣ Create your order with /buy or /sell and choose *Lightning* or *On-chain*.\n` +
    `2️⃣ Trading *On-chain*? Set your password first with /setpass. Lightning orders do not need it.\n` +
    `3️⃣ Check all commands with /help and change the language with /setlang.\n\n` +
    `📢 *Community:* General chat ${Strings.GeneralChatTag} | Orders ${Strings.OrderChannelTag}`;

  await ctx.reply(text, { parse_mode: "Markdown" });
});

registerCallbacks(bot);
registerTextHandler(bot);

bot.catch((err, ctx) => {
  console.error(`Error en actualización ${ctx.update.update_id}:`, err);
});

startEscrowMonitor(bot);
startOrderTimeoutsMonitor(bot);
startCancelledOrdersCleanup();
testLndConnection();
resumeHoldInvoiceWatches(bot).catch((err) =>
  console.error("Error al reanudar los hold invoice:", err),
);
bot.launch();

process.once("SIGINT", () => {
  closeNostrPublisher();
  bot.stop("SIGINT");
});
process.once("SIGTERM", () => {
  closeNostrPublisher();
  bot.stop("SIGTERM");
});
