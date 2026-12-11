import {
  cancelHodlInvoice,
  decodePaymentRequest,
  getInvoice,
  getPayment,
  payViaPaymentRequest,
  settleHodlInvoice,
} from "lightning";
import {
  getOrder,
  markHoldInvoiceSettled,
  releaseLightningPayoutAttempt,
  reserveLightningPayout,
  tryTransitionOrderStatus,
} from "../../db/orders.js";
import { getBuyerNetSats } from "../../config/fees.js";
import { LIGHTNING_PAYMENT_TIMEOUT_MS } from "../../config/lightning.js";
import { OrderStatus, SettlementMethodType } from "../../shared/constants.js";
import type { Dictionary, OrderRecord } from "../../types.js";
import { decryptData } from "../../utils/crypto.js";
import { getParties } from "../../utils/order.js";
import { notifyUser } from "../../utils/telegram.js";
import type { Telegram } from "telegraf";
import { lnd } from "./client.js";
import { resolvePayoutRequest } from "./invoices.js";

export type LightningSettlementReason =
  | "order-not-found"
  | "wrong-settlement-method"
  | "invalid-status"
  | "missing-payout-invoice"
  | "missing-hold-invoice"
  | "preimage-decrypt-failed"
  | "hold-invoice-not-held"
  | "hold-invoice-already-settled"
  | "invoice-expired"
  | "settle-failed"
  | "payment-failed"
  | "payment-pending"
  | "cancel-failed"
  | "in-progress"
  | "already-processed";

export type SettleOrderResult =
  | { ok: true; paymentHash: string; feeSats: number }
  | { ok: false; reason: LightningSettlementReason; cause?: unknown };

export type RefundOrderResult =
  | { ok: true }
  | { ok: false; reason: LightningSettlementReason; cause?: unknown };

type StepResult =
  | { ok: true }
  | { ok: false; reason: LightningSettlementReason; cause?: unknown };

type PaidInvoice = { paymentHash: string; feeSats: number };

/** Evita que dos invocaciones concurrentes muevan fondos dos veces. */
const inFlight = new Set<string>();

/**
 * Porcentaje máximo del monto a pagar que se acepta como comisión de routing.
 * El valor de `MAX_ROUTING_FEE` se expresa como porcentaje:
 * `MAX_ROUTING_FEE=0.2` equivale a 0.2%.
 */
const MAX_ROUTING_FEE_RATIO = (() => {
  const value = Number(process.env.MAX_ROUTING_FEE);
  const percent = Number.isFinite(value) && value > 0 ? value : 0.2;
  return percent / 100;
})();

function maxRoutingFeeSats(amountSats: number): number {
  return Math.max(1, Math.ceil(amountSats * MAX_ROUTING_FEE_RATIO));
}

function readPositiveIntEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

const LIGHTNING_MAX_PATHS = readPositiveIntEnv("LIGHTNING_MAX_PATHS", 16);

function failure(
  reason: LightningSettlementReason,
  cause?: unknown,
): { ok: false; reason: LightningSettlementReason; cause?: unknown } {
  return cause === undefined ? { ok: false, reason } : { ok: false, reason, cause };
}

/**
 * Garantiza que el hold invoice quede liquidado (revelando la preimagen).
 * Es idempotente: si ya estaba confirmado por un intento previo, no falla.
 */
export async function settleHeldInvoice(
  hash: string,
  secret: string,
): Promise<StepResult> {
  let invoice;
  try {
    invoice = await getInvoice({ lnd, id: hash });
  } catch (cause) {
    return failure("hold-invoice-not-held", cause);
  }

  if (invoice.is_canceled) return failure("hold-invoice-not-held");
  if (invoice.is_confirmed) return { ok: true };

  const isHeld = Boolean(invoice.is_held) || invoice.held > 0;
  if (!isHeld) return failure("hold-invoice-not-held");

  try {
    await settleHodlInvoice({ lnd, secret });
    return { ok: true };
  } catch (cause) {
    // Pudo haberse liquidado entre la consulta y el settle.
    const after = await getInvoice({ lnd, id: hash }).catch(() => null);
    if (after?.is_confirmed) return { ok: true };
    return failure("settle-failed", cause);
  }
}

type PaymentState =
  | ({ state: "confirmed" } & PaidInvoice)
  | { state: "pending" }
  | { state: "failed" }
  | { state: "not-initiated" }
  | { state: "unknown"; cause?: unknown };

/** Solo un pago inexistente en LND es seguro de reintentar. */
function isPaymentNotInitiated(cause: unknown): boolean {
  if (Array.isArray(cause)) {
    return cause[0] === 404 || cause[1] === "SentPaymentNotFound";
  }
  const message = (
    cause instanceof Error ? cause.message : String(cause)
  ).toLowerCase();
  return (
    message.includes("payment isn't initiated") ||
    message.includes("sentpaymentnotfound")
  );
}

/** Consulta el pago antes de reintentar; `pending`/`unknown` bloquean el envío. */
export async function getPaymentState(paymentHash: string): Promise<PaymentState> {
  try {
    const payment = await getPayment({ lnd, id: paymentHash });
    if (payment.is_confirmed) {
      return {
        state: "confirmed",
        paymentHash,
        feeSats: payment.payment?.safe_fee ?? payment.payment?.fee ?? 0,
      };
    }
    if (payment.is_pending) return { state: "pending" };
    if (payment.is_failed) return { state: "failed" };
    return { state: "unknown" };
  } catch (cause) {
    if (isPaymentNotInitiated(cause)) return { state: "not-initiated" };
    return { state: "unknown", cause };
  }
}

async function payBuyer(
  order: OrderRecord,
  request: string,
): Promise<
  | ({ ok: true } & PaidInvoice)
  | { ok: false; reason: LightningSettlementReason; cause?: unknown }
> {
  const expectedSats = getBuyerNetSats(order.amountSats);

  try {
    const payment = await payViaPaymentRequest({
      lnd,
      request,
      max_fee: maxRoutingFeeSats(expectedSats),
      max_paths: LIGHTNING_MAX_PATHS,
      pathfinding_timeout: LIGHTNING_PAYMENT_TIMEOUT_MS,
    });

    return {
      ok: true,
      paymentHash: payment.id,
      feeSats: payment.safe_fee ?? payment.fee,
    };
  } catch (cause) {
    return failure("payment-failed", cause);
  }
}

/**
 * Garantiza que el hold invoice quede cancelado, devolviendo los fondos al
 * vendedor. Es idempotente: si ya estaba cancelado, no falla.
 */
async function cancelHeldInvoice(hash: string): Promise<StepResult> {
  let invoice = null;
  try {
    invoice = await getInvoice({ lnd, id: hash });
  } catch {
    // Si no se puede consultar, igual intentamos cancelar abajo.
  }

  if (invoice?.is_confirmed) {
    return failure("hold-invoice-already-settled");
  }
  if (invoice?.is_canceled) return { ok: true };

  try {
    await cancelHodlInvoice({ lnd, id: hash });
    return { ok: true };
  } catch (cause) {
    const after = await getInvoice({ lnd, id: hash }).catch(() => null);
    if (after?.is_canceled) return { ok: true };
    return failure("cancel-failed", cause);
  }
}

async function completeLightningOrder(orderId: string, paymentHash: string) {
  const didTransition = await tryTransitionOrderStatus(
    orderId,
    [OrderStatus.Releasable],
    OrderStatus.Completed,
    { payoutTxid: paymentHash },
  );

  if (didTransition) return;

  const current = await getOrder(orderId).catch(() => null);
  const alreadyCompleted =
    current?.status === OrderStatus.Completed ||
    current?.status === OrderStatus.ExternallyCompleted;
  if (!alreadyCompleted) {
    console.error(
      `[lightning] Pago ${paymentHash} enviado pero la orden ${orderId} no pasó a COMPLETED (status actual: ${current?.status})`,
    );
  }
}

/**
 * Liquida el hold invoice, paga al comprador y pasa la orden a COMPLETED.
 * El hash del pago se persiste antes de enviarlo para que un reintento no
 * vuelva a pagar una factura distinta.
 */
export async function settleOrderToBuyer(
  orderId: string,
): Promise<SettleOrderResult> {
  if (inFlight.has(orderId)) return failure("in-progress");
  inFlight.add(orderId);

  try {
    const order = await getOrder(orderId);
    if (!order) return failure("order-not-found");
    if (order.settlementMethod !== SettlementMethodType.Lightning) {
      return failure("wrong-settlement-method");
    }
    if (
      order.status === OrderStatus.Completed ||
      order.status === OrderStatus.ExternallyCompleted
    ) {
      return failure("already-processed");
    }
    if (order.status !== OrderStatus.Releasable) {
      return failure("invalid-status");
    }

    const hash = order.holdInvoiceHash;
    const encryptedPreimage = order.holdInvoicePreimageEncrypted;
    if (!hash || !encryptedPreimage) {
      return failure("missing-hold-invoice");
    }
    if (!order.payoutInvoice) return failure("missing-payout-invoice");

    const preimageKey = process.env.PREIMAGE_KEY;
    if (!preimageKey) {
      return failure(
        "preimage-decrypt-failed",
        new Error("PREIMAGE_KEY no está configurada"),
      );
    }

    let secret: string;
    try {
      secret = await decryptData(encryptedPreimage, preimageKey);
    } catch (cause) {
      return failure("preimage-decrypt-failed", cause);
    }

    const expectedSats = getBuyerNetSats(order.amountSats);
    if (expectedSats <= 0) return failure("missing-payout-invoice");

    // Un intento anterior pendiente o confirmado tiene prioridad.
    if (order.payoutPaymentHash) {
      const existing = await getPaymentState(order.payoutPaymentHash);

      if (existing.state === "confirmed") {
        await markHoldInvoiceSettled(order.id);
        await completeLightningOrder(order.id, existing.paymentHash);
        return {
          ok: true,
          paymentHash: existing.paymentHash,
          feeSats: existing.feeSats,
        };
      }

      if (existing.state === "pending") return failure("payment-pending");
      if (existing.state === "unknown") {
        return failure("payment-pending", existing.cause);
      }

      // Si falló o nunca se envió, se puede liberar y reintentar.
      const released = await releaseLightningPayoutAttempt(
        order.id,
        order.payoutPaymentHash,
      );
      if (!released) {
        const current = await getOrder(order.id).catch(() => null);
        if (
          current?.status === OrderStatus.Completed ||
          current?.status === OrderStatus.ExternallyCompleted
        ) {
          return failure("already-processed");
        }
        return failure("in-progress");
      }
    }

    const request = await resolvePayoutRequest(
      order.payoutInvoice,
      expectedSats,
    );
    if (!request) return failure("invoice-expired");

    let paymentHash: string;
    try {
      const decoded = await decodePaymentRequest({ lnd, request });
      paymentHash = decoded.id;
    } catch (cause) {
      return failure("invoice-expired", cause);
    }

    // Se liquida el hold antes de pagar para que el HTLC no expire.
    const settled = await settleHeldInvoice(hash, secret);
    if (!settled.ok) return settled;
    await markHoldInvoiceSettled(order.id);

    const reserved = await reserveLightningPayout(
      order.id,
      paymentHash,
      request,
    );
    if (!reserved) return failure("in-progress");

    const paid = await payBuyer(order, request);
    if (!paid.ok) {
      const state = await getPaymentState(paymentHash);
      if (state.state === "confirmed") {
        await completeLightningOrder(order.id, state.paymentHash);
        return {
          ok: true,
          paymentHash: state.paymentHash,
          feeSats: state.feeSats,
        };
      }
      if (state.state === "pending") return failure("payment-pending");
      if (state.state === "unknown") {
        return failure("payment-pending", state.cause);
      }

      await releaseLightningPayoutAttempt(order.id, paymentHash);
      return paid;
    }

    await completeLightningOrder(order.id, paid.paymentHash);

    return {
      ok: true,
      paymentHash: paid.paymentHash,
      feeSats: paid.feeSats,
    };
  } finally {
    inFlight.delete(orderId);
  }
}

/**
 * Intenta pagar automáticamente al comprador de una orden Lightning ya
 * liberada y notifica el resultado. Pensado para ejecutarse al liberar y al
 * actualizar la factura de cobro, sin que el comprador use /claim.
 */
export async function autoSettleLightningOrder(
  sender: { telegram: Telegram },
  order: OrderRecord,
): Promise<SettleOrderResult> {
  const result = await settleOrderToBuyer(order.id);
  const { buyerId } = getParties(order);

  if (!result.ok) {
    if (
      result.reason !== "in-progress" &&
      result.reason !== "already-processed"
    ) {
      console.error(
        `[lightning] auto-pago ${order.id} (${result.reason}):`,
        result.cause ?? "",
      );
      await notifyUser(sender, buyerId ?? undefined, (d) =>
        mapLightningSettlementError(d, result.reason),
      );
    }
    return result;
  }

  await notifyUser(sender, buyerId ?? undefined, (d) =>
    d.lightningPayoutSuccess(result.paymentHash),
  );
  return result;
}

/**
 * Reembolsa automáticamente al vendedor una orden Lightning que acaba de pasar
 * a REFUNDABLE y notifica a ambas partes. Si falla, el vendedor puede reintentar
 * con /claim.
 */
export async function autoRefundLightningOrder(
  sender: { telegram: Telegram },
  order: OrderRecord,
  { notifySeller = true }: { notifySeller?: boolean } = {},
): Promise<RefundOrderResult> {
  const { sellerId } = getParties(order);
  const result = await refundOrderToSeller(order.id);

  if (!result.ok) {
    if (
      result.reason !== "in-progress" &&
      result.reason !== "already-processed"
    ) {
      console.error(
        `[lightning] auto-reembolso ${order.id} (${result.reason}):`,
        result.cause ?? "",
      );
      await notifyUser(sender, sellerId ?? undefined, (d) =>
        mapLightningSettlementError(d, result.reason),
      );
    }
    return result;
  }

  if (notifySeller) {
    await notifyUser(sender, sellerId ?? undefined, (d) =>
      d.lightningRefundSuccess(),
    );
  }
  return result;
}

/**
 * Cancela el hold invoice de una orden. Es idempotente y NO altera el estado
 * de la orden: quien llama decide si después pasa a CANCELLED o a REFUNDED.
 * Devuelve `{ ok: true }` si no había factura que cancelar (la orden aún no
 * llegó a tener hold invoice).
 */
export async function cancelHoldInvoiceForOrder(
  orderId: string,
): Promise<RefundOrderResult> {
  if (inFlight.has(orderId)) return failure("in-progress");
  inFlight.add(orderId);

  try {
    const order = await getOrder(orderId);
    if (!order) return failure("order-not-found");
    if (order.settlementMethod !== SettlementMethodType.Lightning) {
      return failure("wrong-settlement-method");
    }

    const hash = order.holdInvoiceHash;
    if (!hash) return { ok: true };

    return await cancelHeldInvoice(hash);
  } finally {
    inFlight.delete(orderId);
  }
}

/**
 * Reembolso al vendedor de una orden REFUNDABLE: cancela el hold invoice y
 * pasa la orden a REFUNDED. No lanza por fallos de negocio.
 */
export async function refundOrderToSeller(
  orderId: string,
): Promise<RefundOrderResult> {
  const order = await getOrder(orderId);
  if (!order) return failure("order-not-found");
  if (order.settlementMethod !== SettlementMethodType.Lightning) {
    return failure("wrong-settlement-method");
  }
  if (
    order.status === OrderStatus.Refunded ||
    order.status === OrderStatus.ExternallyRefunded
  ) {
    return failure("already-processed");
  }
  if (order.status !== OrderStatus.Refundable) {
    return failure("invalid-status");
  }
  if (!order.holdInvoiceHash) return failure("missing-hold-invoice");

  const canceled = await cancelHoldInvoiceForOrder(orderId);
  if (!canceled.ok) return canceled;

  const didTransition = await tryTransitionOrderStatus(
    order.id,
    [OrderStatus.Refundable],
    OrderStatus.Refunded,
  );

  if (!didTransition) {
    const current = await getOrder(order.id).catch(() => null);
    const alreadyRefunded =
      current?.status === OrderStatus.Refunded ||
      current?.status === OrderStatus.ExternallyRefunded;
    if (!alreadyRefunded) {
      return failure(
        "invalid-status",
        new Error(
          `Hold invoice cancelado pero la orden ${order.id} no pasó a REFUNDED (status actual: ${current?.status})`,
        ),
      );
    }
  }

  return { ok: true };
}

export function mapLightningSettlementError(
  dict: Dictionary,
  reason: LightningSettlementReason,
): string {
  switch (reason) {
    case "in-progress":
      return dict.lightningInProgress;
    case "payment-pending":
      return dict.lightningPaymentPending;
    case "already-processed":
      return dict.lightningAlreadyProcessed;
    case "invoice-expired":
    case "missing-payout-invoice":
      return dict.lightningInvoiceExpired;
    case "invalid-status":
    case "order-not-found":
    case "wrong-settlement-method":
      return dict.invalidOrderStatus;
    default:
      return dict.lightningPaymentFailed;
  }
}
