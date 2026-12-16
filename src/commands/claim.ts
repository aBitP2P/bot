import { getClaimableOrders, getOrder, tryTransitionOrderStatus } from "../db/orders.js";
import type { BotContext, CallbackContext, CommandContext, OrderRecord } from "../types.js";
import { getLiveMinerFee, checkEscrowFunding, DUST_LIMIT, findSpendingTxid } from "../core/bitcoin/index.js";
import { OrderStatus, SettlementMethodType } from "../shared/constants.js";
import { buildOrderSelectKeyboard } from "../shared/keyboards.js";
import { getParties } from "../utils/order.js";
import { safeRemoveMarkup } from "../utils/telegram.js";
import { getBuyerNetSats, getPartyFeeSats, getSellerDepositSats } from "../config/fees.js";
import {
  mapLightningSettlementError,
  refundOrderToSeller,
} from "../core/lightning/settlement.js";
import { Markup } from "telegraf";
import { parseCommandArgs } from "../utils/format.js";

export async function claimCommand(ctx: CommandContext) {
  const userId = ctx.from.id;
  const dict = ctx.dict;

  const args = parseCommandArgs(ctx);
  if (args.length < 2) {
    // Los cobros Lightning son automáticos y no se ofrecen en /claim.
    const claimableOrders = (await getClaimableOrders(userId)).filter(
      (o) =>
        o.settlementMethod !== SettlementMethodType.Lightning ||
        o.status !== OrderStatus.Releasable,
    );

    if (claimableOrders.length === 0)
      await ctx.reply(dict.noClaimableOrdersFound, { parse_mode: "Markdown" });
    else
      await ctx.reply(dict.selectClaimableOrder, {
        ...buildOrderSelectKeyboard(claimableOrders, "claimCommand"),
      });
    return;
  }

  const orderId = args[1] as string;
  await initiateClaim(ctx, orderId);
}

export async function initiateClaim(
  ctx: CallbackContext | CommandContext,
  orderId: string,
) {
  const userId = ctx.from.id;
  const dict = ctx.dict;

  if ("callbackQuery" in ctx && ctx.callbackQuery) {
    await safeRemoveMarkup(ctx as BotContext);
  }

  const order = await getOrder(orderId);

  if (!order) return ctx.reply(dict.orderNotFound);

  if (
    order.settlementMethod === SettlementMethodType.Lightning &&
    (order.status === OrderStatus.Completed ||
      order.status === OrderStatus.ExternallyCompleted)
  ) {
    return ctx.reply(dict.lightningAlreadyProcessed);
  }

  if (order.status !== OrderStatus.Releasable && order.status !== OrderStatus.Refundable) {
    return ctx.reply(dict.invalidOrderStatus);
  }

  const { buyerId, sellerId } = getParties(order);

  if (order.settlementMethod === SettlementMethodType.Lightning) {
    // El cobro Lightning es automático; /claim solo gestiona el reembolso.
    if (order.status === OrderStatus.Releasable) {
      return ctx.reply(dict.lightningAutoPayoutNoClaim);
    }
    return handleLightningRefund(ctx, order);
  }

  if (order.status === OrderStatus.Releasable) {
    if (userId !== buyerId) return ctx.reply(dict.onlyBuyer);
    return startClaimPasswordFlow(ctx, order, order.buyerAddress!);
  }

  // Flujo de reembolso: solo el vendedor puede reclamar
  if (userId !== sellerId) return ctx.reply(dict.onlySeller);

  if (!order.refundAddress) {
    ctx.session.step = "CLAIM_REFUND_ADDRESS";
    ctx.session.claimOrderId = order.id;
    return ctx.reply(dict.askRefundAddress, { parse_mode: "Markdown" });
  }

  return startClaimPasswordFlow(ctx, order, order.refundAddress);
}

export async function startClaimPasswordFlow(
  ctx: BotContext,
  order: OrderRecord,
  receivingAddress: string,
) {
  const dict = ctx.dict;
  const isRefund = order.status === OrderStatus.Refundable;
  const baseSats = order.amountSats;

  if (isRefund && order.escrowAddress) {
    const pendingFunding = await checkEscrowFunding(
      order.escrowAddress,
      getSellerDepositSats(order.amountSats),
    );
    if (pendingFunding && pendingFunding.pendingUtxos > 0) {
      return ctx.reply(dict.claimUnconfirmed);
    }
  }

  if (order.escrowAddress) {
    const spentTxid = await findSpendingTxid(order.escrowAddress);
    if (spentTxid) {
      await tryTransitionOrderStatus(
        order.id,
        [OrderStatus.Releasable, OrderStatus.Refundable],
        isRefund ? OrderStatus.ExternallyRefunded : OrderStatus.ExternallyCompleted,
        { payoutTxid: spentTxid },
      );
      return ctx.reply(dict.orderExternallySigned(order.id, spentTxid), {
        parse_mode: "Markdown",
      });
    }
  }

  // Se consulta una sola vez y se reutiliza en el preview y en el monto final.
  const funding = order.escrowAddress
    ? await checkEscrowFunding(order.escrowAddress, getSellerDepositSats(order.amountSats))
    : null;
  const totalFundedSats = funding?.totalFundedSats ?? baseSats;
  const refundableSats = funding?.totalUtxoSats ?? totalFundedSats;

  let outputCount = 1;
  if (!isRefund) {
    const botOutputEstimate =
      totalFundedSats - baseSats + getPartyFeeSats(baseSats);
    outputCount = botOutputEstimate >= DUST_LIMIT ? 2 : 1;
  }

  let { satsAmount: minerFeeSats, feeRate } = await getLiveMinerFee({
    escrowAddress: isRefund ? order.escrowAddress! : null,
    outputCount,
    ...(isRefund ? {} : { customUtxosCount: funding?.utxoCount || 1 }),
    customFeeRate: ctx.user.customFee,
  });

  const finalAmount = isRefund
    ? refundableSats - minerFeeSats
    : getBuyerNetSats(baseSats, minerFeeSats);

  await ctx.reply(
  dict.showClaimPreview(minerFeeSats, finalAmount, receivingAddress, feeRate),
  {
    parse_mode: "Markdown",
    ...Markup.inlineKeyboard([
      [Markup.button.callback(dict.btnSignWithPassword, `claim_pass_${order.id}`)],
      [Markup.button.callback(dict.btnSignExternally, `claim_ext_${order.id}`)],
    ]),
  },
);
}

/**
 * Reembolso de una orden Lightning: el bot custodia la preimagen, así que no
 * hay PSBT ni contraseña. El vendedor recupera los sats cancelando el hold
 * invoice. El cobro del comprador es automático y no pasa por /claim.
 */
async function handleLightningRefund(ctx: BotContext, order: OrderRecord) {
  const dict = ctx.dict;
  const userId = ctx.from?.id;
  const { sellerId } = getParties(order);

  if (userId !== sellerId) return ctx.reply(dict.onlySeller);

  const loadingMsg = await ctx.reply(dict.lightningRefundLoading, {
    parse_mode: "Markdown",
  });

  const deleteLoading = () =>
    ctx.telegram.deleteMessage(ctx.chat!.id, loadingMsg.message_id).catch(() => {});

  try {
    const result = await refundOrderToSeller(order.id);
    await deleteLoading();

    if (!result.ok) {
      if (result.cause) {
        console.error(
          `[lightning] refund ${order.id} (${result.reason}):`,
          result.cause,
        );
      }
      return ctx.reply(mapLightningSettlementError(dict, result.reason), {
        parse_mode: "Markdown",
      });
    }

    await ctx.reply(dict.lightningRefundSuccess(), {
      parse_mode: "Markdown",
    });
  } catch (error) {
    await deleteLoading();
    console.error("[lightning] error inesperado en el reembolso:", error);
    return ctx.reply(
      dict.errorProcessingTx(
        error instanceof Error ? error.message : String(error),
      ),
      { parse_mode: "Markdown" },
    );
  }
}
