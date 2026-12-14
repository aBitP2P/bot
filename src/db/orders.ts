import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notExists,
  notInArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { db } from "./index.js";
import { escrowSnapshots, orderRatings, orders } from "./schema.js";
import { getUser } from "./users.js";
import {
  isNostrPublishingEnabled,
  publishOrderStatus,
  shouldPublishNip69Transition,
  type Nip69OrderStatus,
} from "../services/nostrPublisher.js";
import type { ResultSetHeader } from "mysql2";
import {
  OrderStatus,
  SettlementMethodType,
  TERMINAL_STATUSES,
} from "../shared/constants.js";

export async function createOrder(orderData: typeof orders.$inferInsert) {
  return await db.insert(orders).values(orderData);
}

export async function getOrder(orderId: string) {
  const result = await db
    .select()
    .from(orders)
    .where(eq(orders.id, orderId))
    .limit(1);
  return result[0];
}

/**
 * Guarda una copia de las coordenadas del escrow antes de limpiarlas al
 * republicar una orden. `sellerId` se captura en ese momento porque el taker
 * puede cambiar en la próxima republicación. Idempotente por (orden, dirección).
 */
export async function saveEscrowSnapshot(
  order: Pick<
    typeof orders.$inferSelect,
    | "id"
    | "escrowAddress"
    | "witnessScript"
    | "escrowIndex"
    | "buyerXpub"
    | "sellerXpub"
  >,
  sellerId: number | null,
): Promise<void> {
  if (!order.escrowAddress) return;

  await db
    .insert(escrowSnapshots)
    .ignore()
    .values({
      orderId: order.id,
      sellerId,
      escrowAddress: order.escrowAddress,
      witnessScript: order.witnessScript,
      escrowIndex: order.escrowIndex,
      buyerXpub: order.buyerXpub,
      sellerXpub: order.sellerXpub,
      createdAt: Date.now(),
    });
}

export async function getUserOrders(
  userId: number,
  options?: { forBackup?: boolean },
) {
  return await db
    .select()
    .from(orders)
    .where(
      and(
        or(eq(orders.creatorId, userId), eq(orders.takerId, userId)),
        notInArray(orders.status, [
          OrderStatus.Completed,
          OrderStatus.Cancelled,
          OrderStatus.Refunded,
          OrderStatus.ExternallyCompleted,
          OrderStatus.ExternallyRefunded,
          OrderStatus.Expired,
        ]),
        !options?.forBackup
          ? or(
              ne(orders.status, OrderStatus.Pending),
              eq(orders.creatorId, userId),
            )
          : undefined,
        options?.forBackup ? isNotNull(orders.escrowAddress) : undefined,
      ),
    );
}

export async function getClaimableOrders(userId: number) {
  return await db
    .select()
    .from(orders)
    .where(
      or(
        and(
          eq(orders.status, OrderStatus.Releasable),
          or(
            and(eq(orders.type, "SELL"), eq(orders.takerId, userId)),
            and(eq(orders.type, "BUY"), eq(orders.creatorId, userId)),
          ),
        ),
        and(
          eq(orders.status, OrderStatus.Refundable),
          or(
            and(eq(orders.type, "SELL"), eq(orders.creatorId, userId)),
            and(eq(orders.type, "BUY"), eq(orders.takerId, userId)),
          ),
        ),
      ),
    );
}

// Diferente a getUserOrders, ya que solo retornará aquellas creadas por el usuario.
export async function getOrdersCreatedBy(userId: number) {
  return await db
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.creatorId, userId),
        notInArray(orders.status, TERMINAL_STATUSES),
      ),
    );
}

export async function deleteStaleOrders(
  updatedBefore: number,
): Promise<number> {
  const [result] = (await db
    .delete(orders)
    .where(
      and(
        inArray(orders.status, [OrderStatus.Cancelled, OrderStatus.Expired]),
        lte(orders.updatedAt, updatedBefore),
        isNull(orders.buyerAddress),
        isNull(orders.refundAddress),
        isNull(orders.cancelRequestedBy),
        isNull(orders.disputeAdminId),
        isNull(orders.disputeResolution),
        isNull(orders.buyerXpub),
        isNull(orders.sellerXpub),
        isNull(orders.feeIndex),
        isNull(orders.escrowAddress),
        isNull(orders.witnessScript),
        isNull(orders.payoutTxid),
        isNull(orders.externalPsbt),
        isNull(orders.holdInvoiceHash),
        isNull(orders.holdInvoiceRequest),
        isNull(orders.holdInvoicePreimageEncrypted),
        isNull(orders.holdSettledAt),
        isNull(orders.payoutInvoice),
        isNull(orders.payoutPaymentHash),
        isNull(orders.payoutRequestResolved),
        isNull(orders.fiatAmountLocked),
        notExists(
          db
            .select({ one: sql`1` })
            .from(orderRatings)
            .where(eq(orderRatings.orderId, orders.id)),
        ),
      ),
    )) as unknown as [ResultSetHeader];

  return result.affectedRows;
}

/**
 * Transición atómica de estado (compare-and-swap).
 * Solo aplica el UPDATE si la orden sigue en alguno de los `fromStatuses` en el
 * momento exacto de escribir (no en una lectura previa), evitando que dos
 * actualizaciones concurrentes se pisen entre sí (ver /cancel, /dispute,
 * /takedispute, /settle y handleTakeOrder).
 *
 * Devuelve `true` solo si la fila realmente cambió.
 */
export async function tryTransitionOrderStatus(
  orderId: string,
  fromStatuses: string[],
  toStatus: string,
  extraFields: Partial<typeof orders.$inferInsert> = {},
  options: {
    publishNostr?: boolean;
    nostrStatus?: Nip69OrderStatus;
    expectedTakerId?: number | null | undefined;
  } = {},
): Promise<boolean> {
  const [result] = (await db
    .update(orders)
    .set({ status: toStatus, updatedAt: Date.now(), ...extraFields })
    .where(
      and(
        eq(orders.id, orderId),
        inArray(orders.status, fromStatuses),
        ...(options.expectedTakerId != null
          ? [eq(orders.takerId, options.expectedTakerId)]
          : []),
      ),
    )) as unknown as [ResultSetHeader];

  const didTransition = result.affectedRows > 0;
  const shouldPublish =
    options.publishNostr ??
    shouldPublishNip69Transition(fromStatuses, toStatus);

  if (didTransition && shouldPublish) {
    await publishOrderStatusById(orderId, options.nostrStatus).catch((error) => {
      console.error(
        `[nostr] No se pudo publicar el estado de la orden ${orderId}:`,
        error,
      );
    });
  }

  return didTransition;
}

export async function publishOrderStatusById(
  orderId: string,
  nostrStatus?: Nip69OrderStatus,
): Promise<string | null> {
  if (!isNostrPublishingEnabled()) return null;

  const order = await getOrder(orderId);
  if (!order) return null;

  const creator = await getUser(order.creatorId);
  if (!creator) return null;

  return publishOrderStatus(order, creator, nostrStatus);
}

/**
 * Variante para asignaciones que no dependen del status sino de otra columna
 * (ej. asignar un admin solo si `disputeAdminId` sigue siendo NULL).
 */
export async function tryConditionalUpdate(
  orderId: string,
  condition: SQL | undefined,
  fields: Partial<typeof orders.$inferInsert>,
): Promise<boolean> {
  const [result] = (await db
    .update(orders)
    .set({ updatedAt: Date.now(), ...fields })
    .where(and(eq(orders.id, orderId), condition))) as unknown as [
    ResultSetHeader,
  ];

  return result.affectedRows > 0;
}

export async function setFiatAmountLocked(
  orderId: string,
  takerId: number,
  amount: number,
): Promise<boolean> {
  return tryConditionalUpdate(
    orderId,
    and(
      eq(orders.status, OrderStatus.WaitingTakerConfirmation),
      eq(orders.takerId, takerId),
    ),
    { fiatAmountLocked: amount },
  );
}

export async function setTakerAndAmount(
  orderId: string,
  takerId: number,
  amountSats: number,
): Promise<boolean> {
  return tryConditionalUpdate(
    orderId,
    and(
      eq(orders.status, OrderStatus.WaitingTakerConfirmation),
      eq(orders.takerId, takerId),
    ),
    { amountSats },
  );
}

export async function setChannelMessageId(orderId: string, messageId: number) {
  await db
    .update(orders)
    .set({ channelMessageId: messageId })
    .where(eq(orders.id, orderId));
}

export async function setBuyerAddress(orderId: string, address: string) {
  await db
    .update(orders)
    .set({ buyerAddress: address, externalPsbt: null })
    .where(eq(orders.id, orderId));
}

export async function setPayoutInvoice(orderId: string, invoice: string) {
  await db
    .update(orders)
    .set({ payoutInvoice: invoice })
    .where(eq(orders.id, orderId));
}

/** Registra la liquidación del hold invoice (solo la primera vez). */
export async function markHoldInvoiceSettled(orderId: string) {
  return tryConditionalUpdate(orderId, isNull(orders.holdSettledAt), {
    holdSettledAt: Date.now(),
  });
}

/** Reserva atómicamente el hash de pago para evitar envíos duplicados. */
export async function reserveLightningPayout(
  orderId: string,
  paymentHash: string,
  request: string,
): Promise<boolean> {
  return tryConditionalUpdate(
    orderId,
    and(
      eq(orders.status, OrderStatus.Releasable),
      isNull(orders.payoutPaymentHash),
    ),
    {
      payoutPaymentHash: paymentHash,
      payoutRequestResolved: request,
    },
  );
}

/** Libera el intento de pago solo si el hash sigue siendo el mismo. */
export async function releaseLightningPayoutAttempt(
  orderId: string,
  paymentHash: string,
): Promise<boolean> {
  return tryConditionalUpdate(
    orderId,
    and(
      eq(orders.status, OrderStatus.Releasable),
      eq(orders.payoutPaymentHash, paymentHash),
    ),
    {
      payoutPaymentHash: null,
      payoutRequestResolved: null,
    },
  );
}

export async function setRefundAddress(orderId: string, address: string) {
  await db
    .update(orders)
    .set({ refundAddress: address })
    .where(eq(orders.id, orderId));
}

export async function setExternalPsbt(orderId: string, psbt: string | null) {
  await db
    .update(orders)
    .set({ externalPsbt: psbt })
    .where(eq(orders.id, orderId));
}

export async function setEscrowData(
  orderId: string,
  data: Pick<
    typeof orders.$inferInsert,
    | "buyerXpub"
    | "sellerXpub"
    | "escrowIndex"
    | "escrowAddress"
    | "witnessScript"
  >,
) {
  await db.update(orders).set(data).where(eq(orders.id, orderId));
}

export async function setHodlInvoiceData(
  orderId: string,
  data: Pick<
    typeof orders.$inferSelect,
    "holdInvoiceHash" | "holdInvoiceRequest" | "holdInvoicePreimageEncrypted"
  >,
) {
  const didUpdate = await tryConditionalUpdate(
    orderId,
    and(
      eq(orders.settlementMethod, SettlementMethodType.Lightning),
      isNull(orders.holdInvoicePreimageEncrypted),
    ),
    data,
  ); // Se asegura de que no se vaya a cambiar la factura hold de una orden que ya tenga una establecida.
  return didUpdate;
}

/** Invalida el PSBT externo de las órdenes liberables/reembolsables del usuario (tras cambiar la comisión). */
export async function clearExternalPsbtsForUser(userId: number) {
  await db
    .update(orders)
    .set({ externalPsbt: null })
    .where(
      and(
        inArray(orders.status, [
          OrderStatus.Releasable,
          OrderStatus.Refundable,
        ]),
        or(eq(orders.creatorId, userId), eq(orders.takerId, userId)),
      ),
    );
}
