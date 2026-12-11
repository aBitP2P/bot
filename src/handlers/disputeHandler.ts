import { and, eq, isNull } from "drizzle-orm";
import { orders } from "../db/schema.js";
import {
  getOrder,
  tryTransitionOrderStatus,
  tryConditionalUpdate,
} from "../db/orders.js";
import { getUser } from "../db/users.js";
import { dictionaries } from "../locales/index.js";
import type { CommandContext, CallbackContext } from "../types.js";
import { generateVerificationCode } from "../utils/crypto.js";
import { isAdmin } from "../utils/admin.js";
import { buildSettleDisputeKeyboard } from "../shared/keyboards.js";
import { escapeMarkdown, formatFiatAmount } from "../utils/format.js";
import { getParties } from "../utils/order.js";
import { notifyUser, safeRemoveMarkup } from "../utils/telegram.js";
import {
  autoRefundLightningOrder,
  autoSettleLightningOrder,
} from "../core/lightning/settlement.js";
import {
  OrderStatus,
  SettlementMethodType,
  getSettlementMethodLabel,
} from "../shared/constants.js";

const ADMIN_GROUP_ID = process.env.ADMIN_GROUP_ID;

// Códigos de verificación: SOLO viven en memoria del proceso.
// Se generan una única vez al abrir la disputa
// y se reutilizan tal cual (sin regenerar) al anunciar el admin asignado
// Si el proceso se reinicia entre /dispute y
// /takedispute, el aviso de asignación simplemente indica que el código no está
// disponible (ver takeDispute) en vez de inventar uno nuevo.
const disputeCodesCache = new Map<
  string,
  { buyerCode: string; sellerCode: string }
>();

const DISPUTE_ELIGIBLE_STATUSES = [OrderStatus.Active, OrderStatus.FiatSent, OrderStatus.CancelRequested];

async function getDisplayHandle(
  telegramId: number,
): Promise<string> {
  const user = await getUser(telegramId);
  if (user) return `@${escapeMarkdown(user.username)}`;
  return `ID: ${telegramId}`;
}

export async function openDispute(ctx: CommandContext, orderId: string) {
  const userId = ctx.from.id;
  const dict = ctx.dict;

  const order = await getOrder(orderId);
  if (!order) return ctx.reply(dict.orderNotFound);

  const { sellerId, buyerId } = getParties(order);
  if (userId !== sellerId && userId !== buyerId)
    return ctx.reply(dict.unauthorizedAccess);
  if (!sellerId || !buyerId) return ctx.reply(dict.disputeNotAllowed);

  const previousStatus = order.status;

  const didTransition = await tryTransitionOrderStatus(
    orderId,
    DISPUTE_ELIGIBLE_STATUSES,
    OrderStatus.Dispute,
    { cancelRequestedBy: null },
  );

  if (!didTransition) {
    const fresh = await getOrder(orderId);
    if (fresh?.status === OrderStatus.Dispute) return ctx.reply(dict.disputeAlreadyOpen);
    return ctx.reply(dict.disputeNotAllowed);
  }

  const buyerCode = generateVerificationCode();
  const sellerCode = generateVerificationCode();
  disputeCodesCache.set(orderId, { buyerCode, sellerCode });

  const buyer = await getUser(buyerId);
  const seller = await getUser(sellerId);

  await notifyUser(ctx, buyer, (d) => d.disputeOpened(buyerCode, orderId));
  await notifyUser(ctx, seller, (d) => d.disputeOpened(sellerCode, orderId));

  if (!ADMIN_GROUP_ID) {
    console.error(
      `ADMIN_GROUP_ID no está configurado: no se pudo notificar la disputa de la orden ${orderId}`,
    );
    return;
  }

  await ctx.telegram.sendMessage(
    ADMIN_GROUP_ID,
    dictionaries.es.disputeAdminGroupMessage({
      orderId: order.id,
      type: order.type,
      fiatCode: order.fiatCode,
      amountFiat: formatFiatAmount(order.fiatAmountLocked!),
      status: previousStatus,
      network: getSettlementMethodLabel(order.settlementMethod),
      holdInvoice:
        order.settlementMethod === SettlementMethodType.Lightning
          ? (order.holdInvoiceHash ?? undefined)
          : undefined,
      escrowAddress: order.escrowAddress || "N/A",
      buyerUsername: escapeMarkdown(buyer!.username),
      sellerUsername: escapeMarkdown(seller!.username),
      buyerCode,
      sellerCode,
    }),
    { parse_mode: "Markdown" },
  );
}

export async function takeDispute(ctx: CommandContext, orderId: string) {
  const adminId = ctx.from.id;
  const dict = ctx.dict;

  if (!isAdmin(adminId)) return ctx.reply(dict.adminOnlyAction);

  const order = await getOrder(orderId);
  if (!order || order.status !== OrderStatus.Dispute)
    return ctx.reply(dict.disputeNotFoundOrNotOpen);

  // Asignación atómica: solo si nadie más la tomó ya (evita doble-asignación
  // si dos admins ejecutan /takedispute casi simultáneamente).
  const assigned = await tryConditionalUpdate(
    orderId,
    and(eq(orders.status, OrderStatus.Dispute), isNull(orders.disputeAdminId)),
    { disputeAdminId: adminId },
  );

  if (!assigned) return ctx.reply(dict.disputeAlreadyTaken);

  await ctx.reply(dict.disputeTakenSuccessAdmin(orderId), {
    parse_mode: "Markdown",
  });

  const adminUsername = ctx.from.username
    ? `@${escapeMarkdown(ctx.from.username)}`
    : `Admin (ID: ${adminId})`;
  const { sellerId, buyerId } = getParties(order);
  if (!sellerId || !buyerId) return;

  const buyer = await getUser(buyerId);
  const seller = await getUser(sellerId);

  const codes = disputeCodesCache.get(orderId);

  if (codes) {
    await notifyUser(ctx, buyer, (d) =>
      d.disputeTakenNotification(adminUsername, codes.buyerCode, orderId),
    );
    await notifyUser(ctx, seller, (d) =>
      d.disputeTakenNotification(adminUsername, codes.sellerCode, orderId),
    );
    disputeCodesCache.delete(orderId);
  } else {
    console.warn(
      `Códigos de disputa no disponibles en memoria para la orden ${orderId} (¿reinicio del bot?)`,
    );
    await notifyUser(ctx, buyer, (d) =>
      d.disputeTakenNotificationNoCode(adminUsername, orderId),
    );
    await notifyUser(ctx, seller, (d) =>
      d.disputeTakenNotificationNoCode(adminUsername, orderId),
    );
  }
}

export async function settleCommand(ctx: CommandContext, orderId: string) {
  const adminId = ctx.from.id;
  const dict = ctx.dict;

  if (!isAdmin(adminId)) return ctx.reply(dict.adminOnlyAction);

  const order = await getOrder(orderId);
  if (!order || order.status !== OrderStatus.Dispute)
    return ctx.reply(dict.settleNotFoundOrNotInDispute);
  if (order.disputeAdminId !== adminId)
    return ctx.reply(dict.settleNotAssignedAdmin);

  const { sellerId, buyerId } = getParties(order);
  if (!sellerId || !buyerId)
    return ctx.reply(dict.settleNotFoundOrNotInDispute);

  const buyerHandle = await getDisplayHandle(buyerId);
  const sellerHandle = await getDisplayHandle(sellerId);

  await ctx.reply(dict.settlePrompt(orderId, buyerHandle, sellerHandle), {
    parse_mode: "Markdown",
    ...buildSettleDisputeKeyboard(
      dict.settleBtnBuyer(buyerHandle),
      dict.settleBtnSeller(sellerHandle),
      dict.settleBtnRefund,
      order.id,
    ),
  });
}

export type SettleResolution = "BUYER" | "SELLER" | "REFUND";

// Invocado desde los 3 botones de /settle (ver index.ts).
export async function resolveDispute(
  ctx: CallbackContext,
  orderId: string,
  resolution: SettleResolution,
) {
  const adminId = ctx.from.id;
  const dict = ctx.dict;

  // el admin pudo haber sido removido de ADMIN_IDS
  // después de que se le asignó la disputa.
  if (!isAdmin(adminId)) {
    return ctx.answerCbQuery(dict.adminOnlyAction, { show_alert: true });
  }

  const order = await getOrder(orderId);
  if (!order)
    return ctx.answerCbQuery(dict.orderNotFound, { show_alert: true });

  if (order.status !== OrderStatus.Dispute || order.disputeAdminId !== adminId) {
    await safeRemoveMarkup(ctx);
    return ctx.answerCbQuery(
      order.disputeAdminId !== adminId
        ? dict.settleNotAssignedAdmin
        : dict.settleStaleAction,
      { show_alert: true },
    );
  }

  const toStatus = resolution === "BUYER" ? OrderStatus.Releasable : OrderStatus.Refundable;

  const resolved = await tryConditionalUpdate(
    orderId,
    and(eq(orders.status, OrderStatus.Dispute), eq(orders.disputeAdminId, adminId)),
    { status: toStatus, disputeResolution: resolution },
  );

  if (!resolved) {
    await safeRemoveMarkup(ctx);
    return ctx.answerCbQuery(dict.settleStaleAction, { show_alert: true });
  }

  await safeRemoveMarkup(ctx);
  await ctx.answerCbQuery();

  const resolutionLabel =
    resolution === "BUYER"
      ? dict.settleResolutionBuyerLabel
      : resolution === "SELLER"
        ? dict.settleResolutionSellerLabel
        : dict.settleResolutionRefundLabel;

  await ctx.reply(dict.settleResolvedAdmin(orderId, resolutionLabel), {
    parse_mode: "Markdown",
  });

  const { sellerId, buyerId } = getParties(order);
  if (!sellerId || !buyerId) return;

  const buyer = await getUser(buyerId);
  const seller = await getUser(sellerId);

  const isLightning = order.settlementMethod === SettlementMethodType.Lightning;

  if (resolution === "BUYER") {
    await notifyUser(ctx, buyer, (d) =>
      isLightning
        ? d.settleBuyerWinsNotifyBuyerLightning(orderId)
        : d.settleBuyerWinsNotifyBuyer(orderId),
    );
    await notifyUser(ctx, seller, (d) =>
      d.settleBuyerWinsNotifySeller(orderId),
    );
    if (isLightning) {
      await autoSettleLightningOrder(ctx, { ...order, status: OrderStatus.Releasable });
    }
  } else if (resolution === "SELLER") {
    await notifyUser(ctx, seller, (d) =>
      isLightning
        ? d.settleSellerWinsNotifySellerLightning(orderId)
        : d.settleSellerWinsNotifySeller(orderId),
    );
    await notifyUser(ctx, buyer, (d) =>
      d.settleSellerWinsNotifyBuyer(orderId),
    );
    if (isLightning) {
      await autoRefundLightningOrder(ctx, { ...order, status: OrderStatus.Refundable }, { notifySeller: false });
    }
  } else {
    await notifyUser(ctx, buyer, (d) =>
      d.settleCancelledNotifyBuyer(orderId),
    );
    await notifyUser(ctx, seller, (d) =>
      isLightning
        ? d.settleCancelledNotifySellerLightning(orderId)
        : d.settleCancelledNotifySeller(orderId),
    );
    if (isLightning) {
      await autoRefundLightningOrder(ctx, { ...order, status: OrderStatus.Refundable }, { notifySeller: false });
    }
  }
}
