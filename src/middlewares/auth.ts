import { ensureUser } from "../db/users.js";
import { dictionaries, getUserDict } from "../locales/index.js";
import { type BotContext } from "../types.js";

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

  if (!ctx.from.username) {
    const message = dictionaries["en"].telegramUsernameRequired;
    if (ctx.callbackQuery) {
      await ctx.answerCbQuery(message.replace(/[*_`]/g, ""), {
        show_alert: true,
      });
    } else if (ctx.chat && ctx.chat.type === "private") {
      await ctx.reply(message, { parse_mode: "Markdown" });
    }
    return;
  }

  const userId = ctx.from.id;

  const userRecord = await ensureUser(userId, ctx.from.username!);

  if (userRecord) {
    ctx.user = userRecord;
    ctx.dict = getUserDict(userRecord.language);
  }

  return next();
};
