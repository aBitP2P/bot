import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { getOrder } from "../db/orders.js";
import { orderRatings, users } from "../db/schema.js";
import type { CallbackContext } from "../types.js";
import crypto from "node:crypto";
import { OrderStatus } from "../shared/constants.js";

export async function handleRating(
  ctx: CallbackContext,
  {
    orderId,
    stars,
    raterId,
  }: {
    orderId: string;
    stars: number;
    raterId: number;
  },
) {
  if (ctx.callbackQuery) await ctx.answerCbQuery().catch(() => {});

  const order = await getOrder(orderId);
  if (!order)
    return ctx.reply(ctx.dict.orderNotFound, { parse_mode: "Markdown" });
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) {
    return ctx.reply(ctx.dict.unauthorizedAccess, { parse_mode: "Markdown" });
  }
  if (![OrderStatus.Releasable, OrderStatus.Completed, OrderStatus.ExternallyCompleted].includes(order.status as any)) {
    return ctx.reply(ctx.dict.invalidOrderStatus, { parse_mode: "Markdown" });
  }
  const isCreator = order.creatorId === raterId;
  const isTaker = order.takerId === raterId;

  if (!isCreator && !isTaker)
    return ctx.reply(ctx.dict.unauthorizedAccess, { parse_mode: "Markdown" });

  const rateeId = isCreator ? order.takerId : order.creatorId;

  try {
    await db.transaction(async (tx) => {
      await tx.insert(orderRatings).values({
        id: crypto.randomBytes(8).toString("hex"),
        orderId,
        raterId,
        rateeId: rateeId!,
        stars,
      });

      const [ratee] = await tx
        .select()
        .from(users)
        .where(eq(users.telegramId, rateeId!))
        .for("update");

      const newCount = ratee!.ratingCount + 1;
      const newSum = ratee!.ratingSum + stars;
      const BASE_REVIEWS = 3;
      const BASE_SCORE = 9;
      const bayesianRating = (BASE_SCORE + newSum) / (BASE_REVIEWS + newCount);

      await tx
        .update(users)
        .set({
          ratingCount: newCount,
          ratingSum: newSum,
          rating: parseFloat(bayesianRating.toFixed(2)),
        })
        .where(eq(users.telegramId, rateeId!));
    });
  } catch (error: any) {
    return ctx.reply(ctx.dict.orderAlreadyRated, { parse_mode: "Markdown" });
  }

  await ctx.editMessageText(ctx.dict.ratingDone(stars)).catch(() => {});
}
