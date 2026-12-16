import { message } from "telegraf/filters";
import type { Telegraf } from "telegraf";
import type { BotContext } from "../types.js";
import { handleWizardInput } from "../wizards/orderWizard.js";
import {
  notifyMakerForConfirmation,
  proceedAfterTakerAmount,
} from "../handlers/orderHandler.js";
import {
  getOrder,
  setBuyerAddress,
  setFiatAmountLocked,
  setPayoutInvoice,
  tryTransitionOrderStatus,
} from "../db/orders.js";
import { isValidAddress } from "../core/bitcoin/index.js";
import { initializeEscrow } from "../handlers/escrowHandler.js";
import { validateLightningPayout } from "../core/lightning/invoices.js";
import { autoSettleLightningOrder } from "../core/lightning/settlement.js";
import { getBuyerNetSats } from "../config/fees.js";
import {
  claimPasswordStep,
  setPassStep,
  claimRefundAddressStep,
} from "../steps/index.js";
import { OrderStatus, SettlementMethodType } from "../shared/constants.js";
import { getParties } from "../utils/order.js";
import { isPayoutDestinationLocked } from "../commands/setaddress.js";
import { parseFiatRange } from "../utils/format.js";

export function registerTextHandler(bot: Telegraf<BotContext>) {
  bot.on(message("text"), async (ctx, next) => {
    const text = ctx.message.text;
    if (ctx.session.step === "SET_PASS") {
      await setPassStep(ctx);
      return;
    }

    if (ctx.session.step === "CLAIM_PASSWORD") {
      await claimPasswordStep(ctx);
      return;
    }

    if (ctx.session.step === "CLAIM_REFUND_ADDRESS") {
      await claimRefundAddressStep(ctx);
      return;
    }

    if (ctx.session.step !== "IDLE") {
      return handleWizardInput(ctx);
    }

    const orderToSetAmount = ctx.session.awaitingAmountForOrder;
    if (orderToSetAmount) {
      const order = await getOrder(orderToSetAmount);
      if (
        !order ||
        order.status !== OrderStatus.WaitingTakerConfirmation ||
        order.takerId !== ctx.from.id
      ) {
        ctx.session.awaitingAmountForOrder = undefined;
        return next();
      }

      const [min, max] = parseFiatRange(order.amountFiat);
      const normalizedText = text.trim().replaceAll(",", ".");
      const inputAmount = Number(normalizedText);

      const dict = ctx.dict;

      if (
        !/^\d+(\.\d{1,2})?$/.test(normalizedText) ||
        isNaN(inputAmount) ||
        inputAmount < min ||
        inputAmount > max
      ) {
        return ctx.reply(dict.invalidAmountRange(min, max), {
          parse_mode: "Markdown",
        });
      }

      const didLock = await setFiatAmountLocked(
        order.id,
        ctx.from.id,
        inputAmount,
      );
      ctx.session.awaitingAmountForOrder = undefined;
      if (!didLock) return ctx.reply(dict.invalidOrderStatus);

      return proceedAfterTakerAmount(ctx, {
        ...order,
        fiatAmountLocked: inputAmount, // Para evitar volver a hacer un fetch después
      });
    }

    const orderId = ctx.session.awaitingAddressForOrder;

    if (orderId) {
      const address = ctx.message.text.trim();
      const order = await getOrder(orderId);

      if (
        !order ||
        (order.status !== OrderStatus.WaitingTakerConfirmation &&
          order.status !== OrderStatus.WaitingMakerConfirmation &&
          order.status !== OrderStatus.Releasable) ||
        getParties(order).buyerId !== ctx.from.id
      ) {
        ctx.session.awaitingAddressForOrder = undefined;
        return next();
      }

      const isLightning =
        order.settlementMethod === SettlementMethodType.Lightning;

      if (await isPayoutDestinationLocked(order))
        return ctx.reply(ctx.dict.payoutInProgressCannotChange);
      if (isLightning) {
        const expectedSats = getBuyerNetSats(order.amountSats);
        const validation = await validateLightningPayout(address, expectedSats);

        if (!validation.ok) {
          if (validation.reason === "amount") {
            return ctx.reply(
              ctx.dict.invalidBuyerInvoiceAmount(
                validation.expectedSats!,
                validation.receivedSats!,
              ),
              { parse_mode: "Markdown" },
            );
          }

          if (validation.reason === "address-amount") {
            return ctx.reply(
              ctx.dict.invalidLightningAddressAmount(validation.expectedSats!),
              { parse_mode: "Markdown" },
            );
          }

          return ctx.reply(ctx.dict.invalidBuyerInvoice, {
            parse_mode: "Markdown",
          });
        }

        await setPayoutInvoice(orderId, validation.value);
      } else {
        if (!isValidAddress(address)) {
          return ctx.reply(ctx.dict.invalidBuyerAddress, {
            parse_mode: "Markdown",
          });
        }

        await setBuyerAddress(orderId, address);
      }

      ctx.session.awaitingAddressForOrder = undefined;

      const dict = ctx.dict;

      if (order.status === OrderStatus.Releasable) {
        // Actualización post-release (p. ej. factura expirada): no hay
        // transición de estado ni de escrow.
        if (isLightning) {
          // Se reintenta el pago automático con la factura recién guardada.
          await autoSettleLightningOrder(ctx, order);
          return;
        }
        return ctx.reply(dict.payoutDetailsUpdated(order.id), {
          parse_mode: "Markdown",
        });
      }

      if (order.status === OrderStatus.WaitingTakerConfirmation) {
        await ctx.reply(dict.waitMaker, { parse_mode: "Markdown" });
        await notifyMakerForConfirmation(ctx, order);
      } else if (order.status === OrderStatus.WaitingMakerConfirmation) {
        const didTransition = await tryTransitionOrderStatus(
          orderId,
          [OrderStatus.WaitingMakerConfirmation],
          OrderStatus.WaitingEscrow,
        );

        if (didTransition) {
          await ctx.reply(dict.waitTaker, { parse_mode: "Markdown" });
          await initializeEscrow(ctx, orderId);
        }
      }
      return;
    }

    return next();
  });
}
