import {
  type BotContext,
  type CallbackContext,
  type CommandContext,
  type OrderRecord,
} from "../types.js";
import { getUser } from "../db/users.js";
import { type Language, getUserDict, t } from "../locales/index.js";
import { publishOrderToChannel } from "../services/orderPublisher.js";
import { initializeEscrow } from "./escrowHandler.js";
import {
  getOrder,
  getUserOrders,
  publishOrderStatusById,
  saveEscrowSnapshot,
  setFiatAmountLocked,
  setTakerAndAmount,
  tryTransitionOrderStatus,
} from "../db/orders.js";
import {
  buildMakerConfirmKeyboard,
  buildTakerConfirmKeyboard,
} from "../shared/keyboards.js";
import { getRateInfoFor } from "../utils/price.js";
import {
  escapeMarkdown,
  formatFiatAmount,
  makeStarString,
  stripMarkdown,
} from "../utils/format.js";
import { notifyUser, safeDeleteMsg } from "../utils/telegram.js";
import { orderNeedsActionFrom, getParties } from "../utils/order.js";
import {
  OrderStatus,
  SettlementMethodType,
  getSettlementMethodLabel,
} from "../shared/constants.js";
import { getBuyerNetSats } from "../config/fees.js";

const takingOrderByUser = new Set<number>();

export async function resetOrderToPendingSilently(
  orderId: string,
  allowedFromStatuses: string[] = [OrderStatus.WaitingTakerConfirmation],
  options: { publishNostr?: boolean } = {},
) {
  // Guardamos una copia del escrow antes de limpiarlo: si el depósito entró
  // justo en el timeout, los sats quedan en la dirección vieja.
  const current = await getOrder(orderId);
  if (
    current?.escrowAddress &&
    allowedFromStatuses.includes(current.status)
  ) {
    const { sellerId } = getParties(current);
    await saveEscrowSnapshot(current, sellerId);
  }

  return tryTransitionOrderStatus(
    orderId,
    allowedFromStatuses,
    OrderStatus.Pending,
    {
      takerId: null,
      buyerAddress: null,
      payoutInvoice: null,
      fiatAmountLocked: null,
      cancelRequestedBy: null,
      holdInvoiceHash: null,
      holdInvoiceRequest: null,
      holdInvoicePreimageEncrypted: null,
      buyerXpub: null,
      sellerXpub: null,
      escrowIndex: 0,
      escrowAddress: null,
      witnessScript: null,
      amountSats: 0,
      createdAt: Date.now(),
    },
    options,
  );
}

export async function republishOrderSilently(
  bot: Pick<BotContext, "telegram">,
  orderId: string,
  allowedFromStatuses: string[] = [OrderStatus.WaitingTakerConfirmation],
) {
  const didReset = await resetOrderToPendingSilently(
    orderId,
    allowedFromStatuses,
  );

  if (!didReset) return false;

  const order = await getOrder(orderId);
  if (!order) return false;

  const orderCreator = await getUser(order.creatorId);
  if (!orderCreator) return false;

  await publishOrderToChannel(bot.telegram, order, orderCreator, false);
  return true;
}

export async function handleOrderCancelledRepublish(
  ctx: CallbackContext | CommandContext | BotContext,
  orderId: string,
  customMessage?: string,
  expectedTakerId?: number | null,
) {
  const didReset = await tryTransitionOrderStatus(
    orderId,
    [
      OrderStatus.WaitingTakerConfirmation,
      OrderStatus.WaitingMakerConfirmation,
    ],
    OrderStatus.Pending,
    {
      takerId: null,
      buyerAddress: null,
      payoutInvoice: null,
      amountSats: 0,
      fiatAmountLocked: null,
      cancelRequestedBy: null,
      createdAt: Date.now(),
    },
    { expectedTakerId },
  );

  if (!didReset) {
    ctx.callbackQuery
      ? await ctx.answerCbQuery(ctx.dict.cancelNotAllowed, { show_alert: true })
      : await ctx.reply(ctx.dict.cancelNotAllowed);
    return false;
  }

  const msg = customMessage || ctx.dict.orderCancelled;

  ctx.callbackQuery
    ? await ctx.editMessageText(msg)
    : await ctx.reply(msg, { parse_mode: "Markdown" });

  const order = await getOrder(orderId);
  const orderCreator = (await getUser(order!.creatorId))!;

  await publishOrderToChannel(ctx.telegram, order!, orderCreator, false);
  return true;
}

export async function handleTakeOrder(ctx: CallbackContext, orderId: string) {
  const takerId = ctx.from.id;
  if (!takerId) return;
  const user = ctx.user;
  const dict = ctx.dict;
  const order = await getOrder(orderId);

  if (!order)
    return ctx.answerCbQuery(dict.orderNotFound, { show_alert: true });
  if (order.creatorId === takerId)
    return ctx.answerCbQuery(dict.cantTakeOwnOrder, { show_alert: true });

  if (order.settlementMethod === SettlementMethodType.OnChain && !user?.xpub) {
    try {
      await ctx.telegram.sendMessage(takerId, dict.onChainTakeRequiresPassword, {
        parse_mode: "Markdown",
      });
    } catch {
      // El usuario nunca inició el bot (o lo bloqueó), así que no podemos
      // enviarle un mensaje privado. Se lo indicamos en el propio callback.
      return ctx.answerCbQuery(stripMarkdown(dict.mustStartBotFirst), {
        show_alert: true,
      });
    }
    return ctx.answerCbQuery();
  }

  if (takingOrderByUser.has(takerId)) {
    return ctx.answerCbQuery(dict.alreadyHaveActiveOrder, { show_alert: true });
  }

  takingOrderByUser.add(takerId);
  try {
    const activeOrders = await getUserOrders(takerId);
    const isBusy = activeOrders.some(
      (o) => o.takerId === takerId && orderNeedsActionFrom(o, takerId),
    );
    if (isBusy)
      return ctx.answerCbQuery(dict.alreadyHaveActiveOrder, { show_alert: true });

    // CAS: si dos usuarios presionan "Tomar Orden" casi simultáneamente sobre la
    // misma orden PENDING, solo uno de los dos UPDATE afecta realmente la fila;
    // el otro ve 0 cambios y se le informa que ya fue tomada, en vez de que su
    // takerId pise silenciosamente al primero.
    const didTake = await tryTransitionOrderStatus(
      orderId,
      [OrderStatus.Pending],
      OrderStatus.WaitingTakerConfirmation,
      { takerId },
      { publishNostr: false },
    );
    if (!didTake) return ctx.answerCbQuery(dict.orderTaken, { show_alert: true });
  } finally {
    takingOrderByUser.delete(takerId);
  }

  const typeText =
    order.type === "SELL"
      ? t(ctx.user.language as Language, "actionBuy")
      : t(ctx.user.language as Language, "actionSell");

  try {
    await ctx.telegram.sendMessage(
      takerId,
      dict.takerAskConfirm({
        type: typeText,
        fiat: order.fiatCode,
        amount: formatFiatAmount(order.amountFiat),
        margin: order.margin,
        method: escapeMarkdown(order.paymentMethod),
        network: getSettlementMethodLabel(order.settlementMethod),
        id: order.id,
      }),
      {
        parse_mode: "Markdown",
        ...buildTakerConfirmKeyboard(dict.btnYes, dict.btnNo, order.id),
      },
    );
  } catch {
    // Si el usuario nunca abrió el chat con el bot, Telegram rechaza el
    // mensaje privado. Devolvemos la orden a PENDING sin borrar ni
    // republicar el mensaje original, que sigue siendo válido.
    await resetOrderToPendingSilently(
      orderId,
      [OrderStatus.WaitingTakerConfirmation],
      { publishNostr: false },
    );
    return ctx.answerCbQuery(stripMarkdown(dict.mustStartBotFirst), {
      show_alert: true,
    });
  }

  await safeDeleteMsg(ctx);
  await ctx.answerCbQuery();
  await publishOrderStatusById(orderId).catch((error) => {
    console.error(
      `[nostr] No se pudo publicar el estado de la orden ${orderId}:`,
      error,
    );
  });
}

export async function handleTakerConfirm(ctx: BotContext, orderId: string) {
  const takerId = ctx.from?.id;
  const order = await getOrder(orderId);
  if (!order || !takerId) return;
  if (order.status !== OrderStatus.WaitingTakerConfirmation) return;
  if (order.takerId !== takerId) {
    return ctx.answerCbQuery(ctx.dict.unauthorizedAccess, { show_alert: true });
  }
  const dict = ctx.dict;
  await ctx.editMessageReplyMarkup(undefined);

  if (order.amountFiat.includes("-")) {
    ctx.session.awaitingAmountForOrder = order.id;
    return ctx.reply(dict.promptExactAmount(formatFiatAmount(order.amountFiat), order.fiatCode), {
      parse_mode: "Markdown",
    });
  }

  const exactAmount = parseFloat(order.amountFiat);
  const didLock = await setFiatAmountLocked(orderId, takerId, exactAmount);
  if (!didLock) return;
  await proceedAfterTakerAmount(ctx, { ...order, fiatAmountLocked: exactAmount });
}

async function requestBuyerPayoutDetails(
  ctx: BotContext,
  order: OrderRecord,
  estimatedSats: number,
) {
  ctx.session.awaitingAddressForOrder = order.id;

  const isLightning =
    order.settlementMethod === SettlementMethodType.Lightning;

  await ctx.reply(
    isLightning
      ? ctx.dict.askBuyerInvoice(estimatedSats)
      : ctx.dict.askBuyerAddress(estimatedSats),
    { parse_mode: "Markdown" },
  );
}

export async function proceedAfterTakerAmount(
  ctx: BotContext,
  order: OrderRecord,
) {
  let baseSats = 0;
  try {
    const rateInfo = await getRateInfoFor(
      order.fiatAmountLocked!,
      order.fiatCode,
      order.margin,
    );
    baseSats = rateInfo.satsAmount;
  } catch (error) {
    return handleOrderCancelledRepublish(
      ctx,
      order.id,
      ctx.dict.priceApiErrorRepublish,
      ctx.user.telegramId,
    );
  }

  const didUpdate = await setTakerAndAmount(order.id, ctx.user.telegramId, baseSats);
  if (!didUpdate) return ctx.reply(ctx.dict.invalidOrderStatus);

  order.amountSats = baseSats;

  const dict = ctx.dict;
  const isTakerBuyer = order.type === "SELL";

  if (isTakerBuyer) {
    const estimatedSats = getBuyerNetSats(baseSats);
    if (estimatedSats === 0) {
      ctx.session.awaitingAddressForOrder = undefined;
      return handleOrderCancelledRepublish(
        ctx,
        order.id,
        dict.priceApiErrorRepublish,
        ctx.user.telegramId,
      );
    }
    await requestBuyerPayoutDetails(ctx, order, estimatedSats);
  } else {
    await ctx.reply(dict.waitMaker, { parse_mode: "Markdown" });
    await notifyMakerForConfirmation(ctx, order);
  }
}

export async function notifyMakerForConfirmation(
  ctx: BotContext,
  order: OrderRecord,
) {
  const taker = await getUser(order.takerId!);
  const dict = getUserDict((await getUser(order.creatorId))?.language);

  const daysUsing = taker
    ? Math.floor((Date.now() - taker.createdAt) / 86400000)
    : 0;
  const typeText = order.type === "SELL" ? dict.sellType : dict.buyType; // Perspectiva del Maker

  const didTransition = await tryTransitionOrderStatus(
    order.id,
    [OrderStatus.WaitingTakerConfirmation],
    OrderStatus.WaitingMakerConfirmation,
  );
  if (!didTransition) return;

  const displayAmount = order.fiatAmountLocked
    ? order.fiatAmountLocked.toString()
    : order.amountFiat;
  const rating = taker?.rating || 0;

  await ctx.telegram.sendMessage(
    order.creatorId,
    dict.makerAskConfirm({
      type: typeText,
      fiat: order.fiatCode,
      amount: formatFiatAmount(displayAmount),
      margin: order.margin,
      method: escapeMarkdown(order.paymentMethod),
      network: getSettlementMethodLabel(order.settlementMethod),
      trades: taker?.tradesCount || 0,
      days: daysUsing,
      ratingLabel: `${makeStarString(rating)} ${rating}/5`,
      id: order.id,
    }),
    {
      parse_mode: "Markdown",
      ...buildMakerConfirmKeyboard(dict.btnYes, dict.btnNo, order.id),
    },
  );
}

export async function handleMakerConfirm(
  ctx: CallbackContext,
  orderId: string,
) {
  const makerId = ctx.from.id;
  const order = await getOrder(orderId);
  if (!order || !makerId) return;
  if (order.status !== OrderStatus.WaitingMakerConfirmation) return;
  if (order.creatorId !== makerId) {
    return ctx.answerCbQuery(ctx.dict.unauthorizedAccess, { show_alert: true });
  }

  const dict = ctx.dict;
  await ctx.editMessageReplyMarkup(undefined);

  const isMakerBuyer = order.type === "BUY";

  if (isMakerBuyer) {
    const estimatedSats = getBuyerNetSats(order.amountSats);

    if (estimatedSats === 0) {
      ctx.session.awaitingAddressForOrder = undefined;

      await notifyUser(
        ctx,
        order.takerId!,
        (d) => d.priceApiErrorRepublish,
      );

      return handleOrderCancelledRepublish(
        ctx,
        orderId,
        dict.priceApiErrorRepublish,
        order.takerId!,
      );
    }

    await requestBuyerPayoutDetails(ctx, order, estimatedSats);
  } else {
    const didTransition = await tryTransitionOrderStatus(
      orderId,
      [OrderStatus.WaitingMakerConfirmation],
      OrderStatus.WaitingEscrow,
    );

    if (didTransition) {
      await notifyUser(ctx, order.takerId!, (d) => d.acceptedNowWaitingEscrow);
      await initializeEscrow(ctx, orderId);
    }
  }
}
