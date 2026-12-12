import { and, eq, inArray, lte, or } from "drizzle-orm";
import { db } from "../db/index.js";
import { orders } from "../db/schema.js";
import { checkEscrowFunding } from "../core/bitcoin/index.js";
import { Telegraf } from "telegraf";
import {
  type BotContext,
  type OrderRecord,
  type UserRecord,
} from "../types.js";
import { getUser } from "../db/users.js";
import {
  deleteStaleOrders,
  getOrder,
  tryTransitionOrderStatus,
} from "../db/orders.js";
import { escapeMarkdown } from "../utils/format.js";
import { republishOrderSilently } from "../handlers/orderHandler.js";
import { getParties } from "../utils/order.js";
import { notifyUser } from "../utils/telegram.js";
import { OrderStatus } from "../shared/constants.js";
import { getSellerDepositSats } from "../config/fees.js";
import { removeOrderFromChannel } from "../services/orderPublisher.js";
import { watchHoldInvoice } from "../core/lightning/listeners.js";
import { SettlementMethodType } from "../shared/constants.js";
import { cancelHoldInvoiceForOrder } from "../core/lightning/settlement.js";

const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;
const POLL_INTERVAL_MS = 20_000;
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
const MAX_ESCROW_UTXOS = 2;

function readPositiveIntEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

const CANCELLED_ORDER_RETENTION_DAYS = readPositiveIntEnv(
  "CANCELLED_ORDER_RETENTION_DAYS",
  14,
);
const DISAPPEARANCE_CONFIRMATION_POLLS = 3;
const notifiedPartial = new Set<string>();
const notifiedTooManyUtxos = new Set<string>();
const zeroFundingStreak = new Map<string, number>();

function recordZeroFunding(orderId: string): number {
  const streak = (zeroFundingStreak.get(orderId) ?? 0) + 1;
  zeroFundingStreak.set(orderId, streak);
  return streak;
}

function resetZeroFunding(orderId: string): void {
  zeroFundingStreak.delete(orderId);
}

/**
 * Estados en los que todavía puede existir un hold invoice con sats retenidos.
 * Si el proceso se reinicia, hay que volver a suscribirse en todos ellos: en
 * `FIAT_SENT`/`CANCEL_REQUESTED` una cancelación silenciosa del HTLC dejaría al
 * comprador sin fiat y sin poder abrir disputa.
 */
const HOLD_INVOICE_WATCH_STATUSES: string[] = [
  OrderStatus.WaitingEscrow,
  OrderStatus.Active,
  OrderStatus.CancelRequested,
  OrderStatus.FiatSent,
  OrderStatus.Releasable,
  OrderStatus.Dispute,
];

type Bot = Telegraf<BotContext>;

/** Ejecuta `task` cada `ms`, sin solaparse con la ejecución anterior. */
function runEvery(ms: number, task: () => Promise<void>) {
  let running = false;
  setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await task();
    } finally {
      running = false;
    }
  }, ms);
}

function selectOrdersWithStatus(...statuses: string[]) {
  return db
    .select()
    .from(orders)
    .where(or(...statuses.map((s) => eq(orders.status, s))));
}

function selectOrdersWhere(status: string, updatedBefore: number) {
  return db
    .select()
    .from(orders)
    .where(
      and(eq(orders.status, status), lte(orders.updatedAt, updatedBefore)),
    );
}

export async function resumeHoldInvoiceWatches(bot: Bot) {
  const pending = await db
    .select()
    .from(orders)
    .where(
      and(
        inArray(orders.status, HOLD_INVOICE_WATCH_STATUSES),
        eq(orders.settlementMethod, SettlementMethodType.Lightning),
      ),
    );

  for (const order of pending) {
    if (!order.holdInvoiceHash) continue;
    watchOrderHoldInvoice(bot, order, order.holdInvoiceHash);
  }
}

export function watchOrderHoldInvoice(
  bot: { telegram: Bot["telegram"] },
  order: OrderRecord,
  hash: string,
) {
  watchHoldInvoice(
    order,
    hash,
    async (o) => {
      const didChangeStatus = await tryTransitionOrderStatus(
        o.id,
        [OrderStatus.WaitingEscrow],
        OrderStatus.Active,
      );
      if (!didChangeStatus) return;

      const { buyerId, sellerId } = getParties(o);
      const buyer = (await getUser(buyerId!))!;
      const seller = (await getUser(sellerId!))!;
      await notifyConfirmedEscrowFunding({ bot, buyer, seller, order: o });
    },
    async (o) => {
      const before = await getOrder(o.id);
      if (!before) return;

      // Si la orden aún esperaba el depósito, no hay nada que revisar: se
      // cancela como siempre y se avisa a las partes.
      const didCancelFromEscrow = await tryTransitionOrderStatus(
        o.id,
        [OrderStatus.WaitingEscrow],
        OrderStatus.Cancelled,
      );

      if (didCancelFromEscrow) {
        const { buyerId, sellerId } = getParties(before);
        await notifyUser(bot, buyerId!, (d) => d.orderCancelled);
        await notifyUser(bot, sellerId!, (d) => d.orderCancelled);
        return;
      }

      // A partir de ACTIVE el vendedor ya bloqueó sats. El hold expiró, así que
      // los sats ya volvieron al vendedor y el admin no puede recuperarlos con
      // el bot; aun así se cancela la orden y se avisa al grupo admin para que
      // medie si el comprador ya pagó el fiat.
      const didCancelActive = await tryTransitionOrderStatus(
        o.id,
        [
          OrderStatus.Active,
          OrderStatus.CancelRequested,
          OrderStatus.FiatSent,
          OrderStatus.Releasable,
        ],
        OrderStatus.Cancelled,
        { cancelRequestedBy: null },
      );

      const fresh = await getOrder(o.id);
      if (!fresh) return;

      if (didCancelActive) {
        const { buyerId, sellerId } = getParties(fresh);
        await notifyUser(bot, buyerId!, (d) =>
          d.holdInvoiceExpiredCancelled(o.id),
        );
        await notifyUser(bot, sellerId!, (d) =>
          d.holdInvoiceExpiredCancelled(o.id),
        );
        await alertAdminHoldInvoiceExpired(bot, fresh, before.status);
        return;
      }

      // Si ya estaba en disputa, el admin necesita saber que el hold expiró
      // aunque el estado no cambie.
      if (fresh.status === OrderStatus.Dispute) {
        await alertAdminHoldInvoiceExpired(bot, fresh, before.status);
      }
    },
  );
}

/**
 * Avisa al grupo de administradores cuando un hold invoice deja de estar
 * activo en un estado donde ya había sats retenidos. No intenta recuperar los
 * fondos: si el HTLC expiró, LND ya los devolvió al vendedor. El objetivo es
 * que el admin sepa quiénes son las partes y pueda mediar si el comprador ya
 * pagó el fiat.
 */
async function alertAdminHoldInvoiceExpired(
  bot: { telegram: Bot["telegram"] },
  order: OrderRecord,
  previousStatus: string,
) {
  const adminGroupId = process.env.ADMIN_GROUP_ID;
  if (!adminGroupId) {
    console.error(
      `ADMIN_GROUP_ID no configurado: hold invoice cancelado en la orden ${order.id}`,
    );
    return;
  }

  const { buyerId, sellerId } = getParties(order);
  const [buyer, seller] = await Promise.all([
    buyerId ? getUser(buyerId) : Promise.resolve(undefined),
    sellerId ? getUser(sellerId) : Promise.resolve(undefined),
  ]);
  const buyerLabel = buyer
    ? `@${escapeMarkdown(buyer.username)} (ID: \`${buyer.telegramId}\`)`
    : `ID: \`${buyerId ?? "?"}\``;
  const sellerLabel = seller
    ? `@${escapeMarkdown(seller.username)} (ID: \`${seller.telegramId}\`)`
    : `ID: \`${sellerId ?? "?"}\``;

  const text =
    `🚨 *HOLD INVOICE EXPIRADO O CANCELADO*\n\n` +
    `Orden: \`${order.id}\`\n` +
    `Estado detectado: \`${previousStatus}\`\n` +
    `Estado actual: \`${order.status}\`\n` +
    `Comprador: ${buyerLabel}\n` +
    `Vendedor: ${sellerLabel}\n` +
    `Monto: \`${order.amountSats}\` sats\n` +
    `Hold: \`${order.holdInvoiceHash ?? "?"}\`\n\n` +
    `⚠️ Los sats retenidos ya volvieron al vendedor. Si el comprador pagó el fiat, gestionadlo manualmente con ambas partes.`;

  await bot.telegram
    .sendMessage(adminGroupId, text, { parse_mode: "Markdown" })
    .catch((err) => {
      console.error(
        "No se pudo alertar al grupo admin sobre el hold invoice:",
        err,
      );
    });
}

export function startEscrowMonitor(bot: Bot) {
  runEvery(POLL_INTERVAL_MS, async () => {
    try {
      const pendingOrders = await selectOrdersWithStatus(
        OrderStatus.WaitingEscrow,
        OrderStatus.Unconfirmed,
      );

      if (pendingOrders.length === 0) {
        zeroFundingStreak.clear();
        return;
      }
      const pendingIds = new Set(pendingOrders.map((order) => order.id));
      for (const orderId of zeroFundingStreak.keys()) {
        if (!pendingIds.has(orderId)) zeroFundingStreak.delete(orderId);
      }

      for (const order of pendingOrders) {
        await new Promise((res) => setTimeout(res, 500));
        await checkPendingEscrow(bot, order);
      }
    } catch (err) {
      console.error("Error en monitor de escrows:", err);
    }
  });
}

async function checkPendingEscrow(bot: Bot, order: OrderRecord) {
  if (!order.escrowAddress) return;

  // Se consulta la altura en cada sondeo (en lugar de reutilizar la del inicio
  // del ciclo) para no compararla con datos de un bloque recién minado.
  const fundingInfo = await checkEscrowFunding(order.escrowAddress);
  if (!fundingInfo) return;

  if (fundingInfo.totalFundedSats > 0) {
    resetZeroFunding(order.id);
  }

  const expectedSats = getSellerDepositSats(order.amountSats);
  const { buyerId, sellerId } = getParties(order);
  const seller = (await getUser(sellerId!))!;
  const buyer = (await getUser(buyerId!))!;

  if (fundingInfo.utxoCount > MAX_ESCROW_UTXOS) {
    await handleTooManyFundingUtxos(
      bot,
      order,
      fundingInfo,
      seller,
      buyer,
    );
    return;
  }

  notifiedTooManyUtxos.delete(order.id);

  if (fundingInfo.totalFundedSats < expectedSats) {
    await handleUnderfunded(
      bot,
      order,
      fundingInfo,
      expectedSats,
      seller,
      buyer,
    );
    return;
  }

  notifiedPartial.delete(order.id);

  if (order.status === OrderStatus.WaitingEscrow && !fundingInfo.confirmed) {
    const didMarkUnconfirmed = await tryTransitionOrderStatus(
      order.id,
      [OrderStatus.WaitingEscrow],
      OrderStatus.Unconfirmed,
    );
    if (didMarkUnconfirmed) {
      await notifyUser(bot, seller, (d) =>
        d.escrowUnconfirmed(order.escrowAddress!),
      );
      await notifyUser(bot, buyer, (d) =>
        d.escrowUnconfirmed(order.escrowAddress!),
      );
    }
  }

  if (fundingInfo.confirmed && order.status !== OrderStatus.Active) {
    const didTransition = await tryTransitionOrderStatus(
      order.id,
      [OrderStatus.WaitingEscrow, OrderStatus.Unconfirmed],
      OrderStatus.Active,
    );
    if (!didTransition) return;

    await notifyConfirmedEscrowFunding({ bot, seller, buyer, order });
    await alertOverfunding(
      bot,
      order.id,
      sellerId,
      seller,
      fundingInfo.totalFundedSats,
      expectedSats,
    );
  }
}

export async function notifyConfirmedEscrowFunding({
  bot,
  seller,
  buyer,
  order,
}: {
  bot: { telegram: Bot["telegram"] };
  seller: UserRecord;
  buyer: UserRecord;
  order: OrderRecord;
}) {
  const sellerContact = "@" + escapeMarkdown(seller!.username);
  const buyerContact = "@" + escapeMarkdown(buyer!.username);
  await notifyUser(bot, seller, (d) =>
    d.escrowConfirmedSeller(buyerContact, order.id),
  );
  await notifyUser(bot, buyer, (d) =>
    d.escrowConfirmedBuyer(sellerContact, order.id),
  );
}

async function handleTooManyFundingUtxos(
  bot: Bot,
  order: OrderRecord,
  fundingInfo: { utxoCount: number; confirmed: boolean },
  seller: UserRecord | undefined,
  buyer: UserRecord | undefined,
) {
  if (!fundingInfo.confirmed) {
    if (!notifiedTooManyUtxos.has(order.id)) {
      notifiedTooManyUtxos.add(order.id);
      await notifyUser(bot, seller, (d) =>
        d.escrowTooManyUtxos(fundingInfo.utxoCount, order.id),
      );
    }
    return;
  }

  const didTransition = await tryTransitionOrderStatus(
    order.id,
    [OrderStatus.WaitingEscrow, OrderStatus.Unconfirmed],
    OrderStatus.Refundable,
  );
  if (!didTransition) return;

  notifiedTooManyUtxos.delete(order.id);
  await notifyUser(bot, seller, (d) =>
    d.escrowTooManyUtxos(fundingInfo.utxoCount, order.id),
  );
  await notifyUser(bot, buyer, (d) => d.orderCancelledSellerFunding);
}

async function handleUnderfunded(
  bot: Bot,
  order: OrderRecord,
  fundingInfo: {
    totalFundedSats: number;
    utxoCount: number;
    confirmed: boolean;
  },
  expectedSats: number,
  seller: UserRecord | undefined,
  buyer: UserRecord | undefined,
) {
  if (order.status === OrderStatus.Unconfirmed) {
    if (fundingInfo.totalFundedSats === 0) {
      const zeroPolls = recordZeroFunding(order.id);

      if (zeroPolls < DISAPPEARANCE_CONFIRMATION_POLLS) {
        console.warn(
          `[monitor] Saldo 0 transitorio en ${order.id} (${zeroPolls}/${DISAPPEARANCE_CONFIRMATION_POLLS}); se reintenta antes de cancelar.`,
        );
        return;
      }

      const didCancel = await tryTransitionOrderStatus(
        order.id,
        [OrderStatus.Unconfirmed],
        OrderStatus.Cancelled,
      );
      if (didCancel) {
        resetZeroFunding(order.id);
        await notifyUser(
          bot,
          seller,
          (d) => d.orderCancelledTransactionDisappeared,
        );
        await notifyUser(
          bot,
          buyer,
          (d) => d.orderCancelledSellerDepositReverted,
        );
      }
    } else if (fundingInfo.confirmed) {
      const didTransition = await tryTransitionOrderStatus(
        order.id,
        [OrderStatus.Unconfirmed],
        OrderStatus.Refundable,
      );
      if (didTransition) {
        await notifyUser(bot, seller, (d) => d.tamperingDetected);
        await notifyUser(bot, buyer, (d) => d.orderCancelledDepositAltered);
      }
    }
    return;
  }

  if (fundingInfo.utxoCount >= MAX_ESCROW_UTXOS) {
    // No se reembolsa hasta que todos los depósitos estén confirmados.
    if (!fundingInfo.confirmed) return;

    notifiedPartial.delete(order.id);
    const didTransition = await tryTransitionOrderStatus(
      order.id,
      [OrderStatus.WaitingEscrow, OrderStatus.Unconfirmed],
      OrderStatus.Refundable,
    );
    if (didTransition) {
      await notifyUser(bot, seller, (d) =>
        d.escrowFundingFailed(
          fundingInfo.utxoCount,
          fundingInfo.totalFundedSats,
          expectedSats,
          order.id,
        ),
      );
      await notifyUser(bot, buyer, (d) => d.orderCancelledSellerFunding);
    }
  } else if (fundingInfo.utxoCount === 1 && !notifiedPartial.has(order.id)) {
    notifiedPartial.add(order.id);
    const remainingSats = expectedSats - fundingInfo.totalFundedSats;
    await notifyUser(bot, seller, (d) =>
      d.incompleteFunding(
        fundingInfo.totalFundedSats,
        expectedSats,
        remainingSats,
      ),
    );
  }
}

async function alertOverfunding(
  bot: Bot,
  orderId: string,
  sellerId: number | null | undefined,
  seller: UserRecord | undefined,
  totalFundedSats: number,
  expectedSats: number,
) {
  const excessSats = totalFundedSats - expectedSats;
  const ADMIN_GROUP_ID = process.env.ADMIN_GROUP_ID;
  if (excessSats <= 546 || !ADMIN_GROUP_ID) return;

  const sellerUsername = seller?.username
    ? escapeMarkdown(seller.username)
    : `ID: ${sellerId}`;
  await bot.telegram.sendMessage(
    ADMIN_GROUP_ID,
    `⚠️ *ALERTA DE SOBRE-FONDEO*\n\n` +
      `El vendedor @${sellerUsername} ha enviado más fondos de los solicitados en la orden \`${orderId}\`.\n\n` +
      `Esperado: \`${expectedSats}\` sats\n` +
      `Recibido: \`${totalFundedSats}\` sats\n` +
      `Exceso a recuperar: \`${excessSats}\` sats\n\n` +
      `_Nota: El exceso será enviado a la billetera de comisiones del bot al finalizar la orden (ejecución de /release). Contacte al usuario para coordinar el reembolso._`,
    { parse_mode: "Markdown" },
  );
}

export function startCancelledOrdersCleanup() {
  const retentionMs = CANCELLED_ORDER_RETENTION_DAYS * 24 * 60 * 60 * 1000;

  const cleanup = async () => {
    try {
      const deleted = await deleteStaleOrders(
        Date.now() - retentionMs,
      );
      if (deleted > 0) {
        console.log(
          `[cleanup] ${deleted} orden(es) cancelada(s) sin datos relevantes eliminadas.`,
        );
      }
    } catch (err) {
      console.error("Error en limpieza de órdenes canceladas:", err);
    }
  };

  // Se ejecuta al arrancar para no esperar hasta una hora tras un reinicio.
  void cleanup();
  runEvery(CLEANUP_INTERVAL_MS, cleanup);
}

export function startOrderTimeoutsMonitor(bot: Bot) {
  runEvery(POLL_INTERVAL_MS, async () => {
    try {
      const now = Date.now();
      await cancelExpiredPending(bot, now - TWENTY_FOUR_HOURS_MS);
      await republishTakerTimeouts(bot, now - FIFTEEN_MINUTES_MS);
      await cancelMakerTimeouts(bot, now - FIFTEEN_MINUTES_MS);
      await handleEscrowTimeouts(bot, now - ONE_HOUR_MS);
    } catch (err) {
      console.error("Error en monitor de timeouts:", err);
    }
  });
}

async function cancelExpiredPending(bot: Bot, createdBefore: number) {
  const expiredPending = await db
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.status, OrderStatus.Pending),
        lte(orders.createdAt, createdBefore),
      ),
    );

  for (const order of expiredPending) {
    const didCancel = await tryTransitionOrderStatus(
      order.id,
      [OrderStatus.Pending],
      OrderStatus.Expired,
      {},
      { nostrStatus: "expired" },
    );
    if (!didCancel) continue;

    await removeOrderFromChannel(bot.telegram, order.channelMessageId);
    await notifyUser(bot, order.creatorId, (d) =>
      d.orderExpiredCancelled(order.id),
    );
  }
}

async function republishTakerTimeouts(bot: Bot, updatedBefore: number) {
  const takerTimeouts = await selectOrdersWhere(
    OrderStatus.WaitingTakerConfirmation,
    updatedBefore,
  );

  for (const order of takerTimeouts) {
    const takerIdToNotify = order.takerId; // Respaldar antes de que republish lo ponga en null
    const republished = await republishOrderSilently(bot, order.id);

    if (republished && takerIdToNotify) {
      await notifyUser(bot, takerIdToNotify, (d) =>
        d.takerTimeoutNotifyTaker(order.id),
      );
    }
  }
}

async function cancelMakerTimeouts(bot: Bot, updatedBefore: number) {
  const makerTimeouts = await selectOrdersWhere(
    OrderStatus.WaitingMakerConfirmation,
    updatedBefore,
  );

  for (const order of makerTimeouts) {
    const didCancel = await tryTransitionOrderStatus(
      order.id,
      [OrderStatus.WaitingMakerConfirmation],
      OrderStatus.Cancelled,
    );
    if (!didCancel) continue;

    await notifyUser(bot, order.creatorId, (d) =>
      d.makerTimeoutNotifyMaker(order.id),
    );
    await notifyUser(bot, order.takerId!, (d) =>
      d.makerTimeoutNotifyTaker(order.id),
    );
  }
}

async function handleEscrowTimeouts(bot: Bot, updatedBefore: number) {
  const escrowTimeouts = await selectOrdersWhere(
    OrderStatus.WaitingEscrow,
    updatedBefore,
  );

  for (const order of escrowTimeouts) {
    if (order.settlementMethod === SettlementMethodType.Lightning) {
      await cancelExpiredEscrow({
        bot,
        order,
      });
      continue;
    }

    if (!order.escrowAddress) continue;
    const funding = await checkEscrowFunding(order.escrowAddress);

    // Si no se pudo consultar la red, se reintenta en el próximo ciclo.
    if (!funding) continue;

    if (funding.totalFundedSats > 0) {
      resetZeroFunding(order.id);
      if (!funding.confirmed) continue;
      const expectedSats = getSellerDepositSats(order.amountSats);
      if (funding.totalFundedSats >= expectedSats) continue;

      const didTransition = await tryTransitionOrderStatus(
        order.id,
        [OrderStatus.WaitingEscrow],
        OrderStatus.Refundable,
      );
      if (didTransition) {
        const { buyerId, sellerId } = getParties(order);
        if (sellerId != null) {
          await notifyUser(bot, sellerId, (d) => d.fundingExpired);
        }
        if (buyerId != null) {
          await notifyUser(bot, buyerId, (d) => d.orderCancelledSellerFunding);
        }
      }
      continue;
    }

    // Igual que en el monitor de escrow, un saldo cero aislado puede ser un
    // fallo temporal del indexador; se exigen varios sondeos consecutivos.
    if (recordZeroFunding(order.id) < DISAPPEARANCE_CONFIRMATION_POLLS) {
      continue;
    }

    await cancelExpiredEscrow({
      bot,
      order,
    });
    resetZeroFunding(order.id);
  }
}

export async function cancelExpiredEscrow({
  order,
  bot,
}: {
  order: OrderRecord;
  bot: BotContext | Bot;
}) {
  if (order.settlementMethod === SettlementMethodType.Lightning) {
    const holdCancelResult = await cancelHoldInvoiceForOrder(order.id);
    if (!holdCancelResult.ok) {
      console.error(
        `[lightning] timeout: no se pudo cancelar el hold ${order.id}: ${holdCancelResult.reason}`,
        holdCancelResult.cause ?? "",
      );
      return; // no transicionar; se reintenta el próximo ciclo
    }
  }

  if (order.type === "SELL") {
    const didCancel = await tryTransitionOrderStatus(
      order.id,
      [OrderStatus.WaitingEscrow],
      OrderStatus.Cancelled,
    );
    if (!didCancel) return;
    await notifyUser(bot, order.creatorId, (d) =>
      d.escrowTimeoutNotifySeller(order.id),
    );
    if (order.takerId) {
      await notifyUser(bot, order.takerId, (d) =>
        d.escrowTimeoutNotifyBuyer(order.id),
      );
    }
    return;
  }

  const takerIdToNotify = order.takerId;
  // La cancelación de la factura puede disparar onCanceled del listener
  // (CANCELLED) antes del republish; se acepta republish desde CANCELLED.
  const republished = await republishOrderSilently(bot as Bot, order.id, [
    OrderStatus.WaitingEscrow,
    OrderStatus.Cancelled,
  ]);

  if (republished) {
    await notifyUser(bot, order.creatorId, (d) => d.sellerDidNotFund(order.id));
    if (takerIdToNotify) {
      await notifyUser(bot, takerIdToNotify, (d) =>
        d.takerTimeoutNotifyTaker(order.id),
      );
    }
  }
}
