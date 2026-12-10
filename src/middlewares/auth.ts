import { ensureUser } from "../db/users.js";
import { getUserDict, normalizeLanguage } from "../locales/index.js";
import { type BotContext } from "../types.js";
import { stripMarkdown } from "../utils/format.js";

export const userMiddleware = async (
  ctx: BotContext,
  next: () => Promise<void>,
) => {
  if (!ctx.from) return next();

  if (ctx.chat) {
    const chatType = ctx.chat.type;
    const adminGroupId = process.env.ADMIN_GROUP_ID;
    const ordersChannelId = process.env.PUBLIC_CHANNEL_ID;

    if (
      chatType !== "private" &&
      ctx.chat.id.toString() !== adminGroupId &&
      ctx.chat.id.toString() !== ordersChannelId
    )
      return;
  }

  // Para usuarios sin registro usamos el idioma configurado en Telegram
  // (`message.from.language_code` / `callback_query.from.language_code`).
  const telegramLanguage = ctx.from.language_code;

  if (!ctx.from.username) {
    const message = getUserDict(telegramLanguage).telegramUsernameRequired;
    if (ctx.callbackQuery) {
      await ctx.answerCbQuery(stripMarkdown(message), {
        show_alert: true,
      });
    } else if (ctx.chat && ctx.chat.type === "private") {
      await ctx.reply(message, { parse_mode: "Markdown" });
    }
    return;
  }

  const userId = ctx.from.id;

  const userRecord = await ensureUser(
    userId,
    ctx.from.username!,
    normalizeLanguage(telegramLanguage),
  );

  if (userRecord) {
    ctx.user = userRecord;
    ctx.dict = getUserDict(userRecord.language);
  }

  return next();
};
