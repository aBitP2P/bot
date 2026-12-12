import type { orders } from "../db/schema.js";
import {
  Strings,
  getFiatEmoji,
  OrderStatusLabelsEN,
  formatConfirmations,
} from "../shared/constants.js";
import { mempoolBaseURL, type MempoolFeesData } from "../core/bitcoin/index.js";
type OrderRow = typeof orders.$inferSelect;

export default {
  // ─────────────────────────── General & UI ───────────────────────────
  helpMessage: () =>
    `🤖 *aBitP2P — Help Center*\n\n` +
    `🛒 *Market*\n` +
    `/buy — Buy Bitcoin\n` +
    `/sell — Sell Bitcoin\n` +
    `/listorders — View your active orders\n\n` +
    `⚡️ *Order Management* (Add ID)\n` +
    `/fiatsent — Notify payment sent\n` +
    `/release — Release funds to the buyer\n` +
    `/claim — Claim funds or refund\n` +
    `/setaddress — Update Lightning payout invoice\n` +
    `/cancel — Cancel an order\n` +
    `/dispute — Open dispute with moderation\n` +
    `_Ex: /release ab12cd-34ef56_\n\n` +
    `⚙️ *Account and System*\n` +
    `/setpass — Password to use On-chain orders\n` +
    `/setlang — Switch language\n` +
    "/fees - Check the fees applied for your orders \n" +
    "/setfee - Sets the network fee to be used\n" +
    `/backup — Back up your escrow descriptor\n` +
    `/exit — Cancel current action\n\n` +
    `📢 Channel: ${Strings.OrderChannelTag} \n` +
    `💬 Group: ${Strings.GeneralChatTag}`,
  commandUsage: (usage: string, example?: string) =>
    `⚠️ *Usage:* \`${usage}\` ${example ? `💡 \`${example}\`` : ""}`,
  cancelled: "❌ Process cancelled.",
  btnYes: "✅ Yes, continue",
  btnNo: "❌ No, cancel",
  btnBuyBitcoin: "Buy Bitcoin",
  btnSellBitcoin: "Sell Bitcoin",
  actionBuy: "🟢 Buying",
  actionSell: "🔴 Selling",
  buyType: "🟢 Buy",
  sellType: "🔴 Sell",
  payDirectionBuy: "Pay via",
  payDirectionSell: "Receive payment via",
  marketPrice: "At market price",

  // ─────────────────────────── Config & Profile ───────────────────────────
  telegramUsernameRequired:
    "❌ *Username required*\n\nYou need to set up a Telegram @username to interact with this bot. Go to *Settings > Username*, set it up, and try again.",
  mustStartBotFirst:
    "❌ *Start the bot first*\n\nOpen a private chat with the bot and press /start so it can send you messages. Then try again.",
  setYourPersonalPassword:
    "❌ To take or create *On-chain* orders you must first set your password with /setpass.\n\n_Lightning orders do not require a password._",
  onChainRequiresPassword:
    "🔐 *You need to create a password to use On-chain orders.*\n\nThe order creation was cancelled. Set your password with /setpass and try creating the order again with /buy or /sell.\n\n_Lightning orders do not require a password._",
  onChainTakeRequiresPassword:
    "🔐 *You need to create a password to take On-chain orders.*\n\nSet your password with /setpass and try taking the order again.\n\n_Lightning orders do not require a password._",
  promptPassword:
    `🔐 *Password exclusive to On-chain orders*\n\n` +
    `This password encrypts the 12 words of your wallet and will only be used to sign and claim On-chain orders. *Lightning orders do not require a password.*\n\n` +
    `⚠️ A 12-word recovery phrase linked to your account will be generated. *Make sure your password is strong* and keep it in a safe place.\n\n` +
    "🔑 *Please enter your password to set up your account:*",
  unsafePassword:
    "⚠️ *Unsafe password.* It must be at least *8 characters* long. Please send a stronger password:",
  confirmPassword: "👉 To confirm, type your password again: ",
  passwordsDoNotMatch: "❌ Passwords don't match. Try again with /setpass",
  passwordAlreadySet: "❌ You already have a previously set password.",
  passwordSetSuccess:
    `✅ *Password configured successfully.* Your wallet is ready to operate with *On-chain* orders.\n\n` +
    "_This password is only used to sign and claim On-chain orders; Lightning orders do not require it. The funds you buy are sent to any address you choose, and the bot never directly custodies your funds._",
  pleaseSaveMnemonic: (mnemonic: string) =>
    "Below are your 12 words 👇 ```\n" +
    mnemonic +
    "```\n\n" +
    "⚠️ Delete this message once you have safely stored your 12 words. *Keep in mind that this wallet is only used to sign transactions; you should NOT use it to store funds.*",
  invalidLanguage: "❌ Invalid language. The available languages are:\n\n",
  selectLanguage: "👇 Select your preferred language",
  languageUpdateSuccess: "✅ Language updated successfully.",

  // ─────────────────────────── Market & Order Creation ───────────────────────────
  promptFiat: "What FIAT currency do you want to use? (Ex: USD, EUR, VES)",
  promptAmount: "Indicate the amount or range (Ex: 50-1000 or 100)",
  promptMargin:
    "Select the margin using the buttons or type a custom one (-15% to 15%, up to 2 decimals) 👇",
  invalidMargin:
    "⚠️ Invalid margin. Send a number between -15 and 15, with up to 2 decimals.",
  promptSelectSettlementMethod: "Select the network you want to use",
  promptPaymentMethod: "Type the payment method",
  invalidAmountAfterMargin: ({
    margin,
    satsAmount,
    minSats,
    minFiatRequired,
    fiatCode,
  }: {
    margin: number;
    satsAmount: number;
    minSats: number;
    minFiatRequired: string;
    fiatCode: string;
  }) =>
    `⚠️ *Insufficient amount after applying margin*\n\n` +
    `After applying your ${margin}% margin, the total to receive dropped to ${satsAmount.toLocaleString()} sats.\n\n` +
    `To meet the minimum of ${minSats.toLocaleString()} sats, you must start the order with at least *$${minFiatRequired} ${fiatCode}*.\n\n` +
    `🔄 Please start the order creation again.`,
  lightningAmountAboveMaximum: (
    fiatCode: string,
    maxFiat: number,
    maxSats: number,
  ) =>
    `❌ The maximum amount for Lightning orders is *$${maxFiat.toLocaleString("de-DE")} ${fiatCode}* (${maxSats.toLocaleString()} sats).\nTry again:`,
  lightningAmountAboveMaximumAfterMargin: ({
    margin,
    maxFiatRequired,
    maxSats,
    fiatCode,
  }: {
    margin: number;
    maxFiatRequired: string;
    maxSats: number;
    fiatCode: string;
  }) =>
    `⚠️ *Amount above the maximum after applying margin*\n\n` +
    `After applying your ${margin}% margin, the order exceeds the maximum of ${maxSats.toLocaleString()} sats allowed for Lightning.\n\n` +
    `The maximum allowed amount is *$${maxFiatRequired} ${fiatCode}*.\n\n` +
    `🔄 Please start the order creation again.`,
  wizardPreview: (
    chain: string,
    type: string,
    fiat: string,
    amount: string,
    margin: string,
    method: string,
    prompt: string,
  ) => {
    const lines = [`🔧 *Creating listing · ${type} BTC*`];
    if (chain) lines.push("Network: " + chain);
    if (fiat) lines.push(`FIAT currency: ${fiat} ${getFiatEmoji(fiat)}`);
    if (amount && amount !== "0") lines.push(`Amount: ${amount} ${fiat}`);
    if (margin)
      lines.push(
        `Margin: ${margin === "0%" ? "At market price" : `*${margin}* vs. market`}`,
      );
    if (method) lines.push("", "Payment method", method);

    lines.push("", "_You can cancel with /exit._", "", `• *${prompt}*`);

    return lines.join("\n");
  },
  wizardFinishedPrompt: "Order creation process finished.",
  channelOrder: ({
    chain,
    action,
    amountFiat,
    fiat,
    payDirection,
    tradesCount,
    method,
    daysUsing,
    margin,
    ratingLabel,
    id,
  }: {
    chain: string;
    action: string;
    amountFiat: string;
    fiat: string;
    payDirection: string;
    tradesCount: number;
    method: string;
    daysUsing: number;
    margin: number;
    ratingLabel: string;
    id: string;
  }) =>
    `*${action} BTC*\n\n` +
    `For ${amountFiat} · ${fiat} ${getFiatEmoji(fiat)}\n` +
    `${payDirection} ${method}\n\n` +
    `Network: ${chain}\n\n` +
    `${margin === 0 ? "At market price" : `*${margin > 0 ? "+" : ""}${margin} %* over market price`}\n\n` +
    `${daysUsing} days · ${ratingLabel} (${tradesCount})\n` +
    `ID: \`${id}\``,
  orderPublishedSuccess: (orderId: string) =>
    "✅ *Order successfully published in the channel!*\n" +
    "You can cancel it using `/cancel " +
    orderId +
    "`\n" +
    "👉 " +
    Strings.OrderChannelTag,
  listOrders: (list: OrderRow[]) => {
    if (list.length === 0) return "📭 You have no registered orders.";

    const blocks = list.map((o) => {
      const typeLabel = o.type === "SELL" ? "🔴 Sell" : "🟢 Buy";
      const statusLabel = OrderStatusLabelsEN[o.status] || o.status;
      const marginLabel =
        o.margin === 0
          ? "Market price"
          : `${o.margin > 0 ? "+" : ""}${o.margin}%`;
      const createdDate = new Date(o.createdAt).toLocaleString("en-US", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });

      return [
        `📄 Order: \`${o.id}\``,
        `Type: \`${typeLabel}\``,
        `Fiat: \`${o.fiatCode}\``,
        `Amount: \`${o.amountFiat} ${o.fiatCode}\``,
        `Margin: \`${marginLabel}\``,
        `Status: \`${statusLabel}\``,
        `Created at: \`${createdDate}\``,
      ].join("\n");
    });

    return blocks.join(
      "\n\n\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\n\n",
    );
  },
  orderExpiredCancelled: (orderId: string) =>
    `⌛ *Order expired*\n\nYour order \`${orderId}\` has exceeded the 24-hour limit without being taken. It has expired automatically and was removed from the channel.`,

  // ─────────────────────────── Matchmaking & Confirmations ───────────────────────────
  orderTaken: "⚠️ This order has already been taken by someone else.",
  cantTakeOwnOrder: "❌ You cannot take your own order.",
  takerAskConfirm: ({
    type,
    fiat,
    amount,
    margin,
    method,
    network,
    id,
  }: {
    type: string;
    fiat: string;
    amount: string;
    margin: number;
    method: string;
    network: string;
    id: string;
  }) =>
    `*Confirm order · ${type} BTC*\n\n` +
    `Network: ${network}\n` +
    `Amount: ${amount} ${fiat} ${getFiatEmoji(fiat)}\n` +
    `Margin: ${margin === 0 ? "At market price" : `*${margin > 0 ? "+" : ""}${margin}%* over market`}\n` +
    `Payment method: ${method}\n\n` +
    `• *Do you confirm you want to continue?*\n\n` +
    `ID: \`${id}\``,
  makerAskConfirm: ({
    type,
    fiat,
    amount,
    margin,
    method,
    network,
    trades,
    days,
    ratingLabel,
    id,
  }: {
    type: string;
    fiat: string;
    amount: string;
    margin: number;
    method: string;
    network: string;
    trades: number;
    days: number;
    ratingLabel: string;
    id: string;
  }) =>
    `📩 *New request · ${type} BTC*\n\n` +
    `Someone wants to take your order.\n\n` +
    `Network: ${network}\n` +
    `Amount: ${amount} ${fiat} ${getFiatEmoji(fiat)}\n` +
    `Margin: ${margin === 0 ? "At market price" : `*${margin > 0 ? "+" : ""}${margin}%* over market`}\n` +
    `Payment method: ${method}\n\n` +
    `👤 *Counterparty details*\n` +
    `Trades: ${trades}\n` +
    `Account age: ${days} days\n` +
    `Reputation: ${ratingLabel}\n\n` +
    `• *Do you want to confirm and start the trade?*\n\n` +
    `ID: \`${id}\``,
  promptExactAmount: (range: string, fiat: string) =>
    `This order allows a range of *${range} ${fiat}*.\n\n` +
    `💬 *Please type in the chat the exact amount* you wish to trade for (numbers only):`,
  askBuyerAddress: (estimatedSats: number) =>
    "📍 *Please, send your on-chain Bitcoin address* where you will receive the funds.\n_(Make sure it is correct, we are not responsible for mistakes)_\n\n" +
    "The estimated amount to be received is: `" +
    estimatedSats / 100_000_000 +
    "` BTC before network fees.",
  askBuyerInvoice: (estimatedSats: number) =>
    "⚡ *Please, send your Lightning invoice* (BOLT11) *or your Lightning address* (user@domain) where you will receive the funds.\n_(Make sure it is correct and has not expired, we are not responsible for mistakes)_\n\n" +
    "The invoice must be for exactly `" +
    estimatedSats +
    "` sats.",
  payoutDetailsUpdated: (orderId: string) =>
    `✅ *Payout details updated.*\n\nYou can now claim the funds with \`/claim ${orderId}\``,
  payoutInProgressCannotChange:
    "⏳ A payout is already in progress for this order. The payout destination cannot be changed until it is resolved. Please try again later.",
  waitMaker:
    "⏳ Perfect. Please, *wait for the counterparty to confirm* if they wish to proceed with the order.",
  waitTaker:
    "⏳ Payment details saved. Now *wait for the seller to deposit* the funds into the escrow.",
  acceptedNowWaitingEscrow: `✅ *Order accepted.*\n\n⏳ Waiting for the seller to send the funds to the escrow, this may take several minutes...`,

  // ─────────────────────────── Escrow & Network ───────────────────────────
  missingPubkeys:
    "❌ Critical error: Missing public keys to generate the escrow.",
  askSellerEscrow: (sats: number, address: string) =>
    `⚡ *Escrow Funding Required*\n\n` +
    `Please, send \`${sats / 100_000_000}\` BTC to the following on-chain address:\n\n` +
    `\`${address}\`\n` +
    `⚠️ *Send the transaction within the next 30 minutes.* It does not matter if confirmation takes longer: what matters is that the transaction is sent within that window.\n\n` +
    `We recommend backing up this escrow data now in case you need it. (/backup)\n\n` +
    `_Once the transaction is confirmed (${formatConfirmations("en")}), we will put you in contact. Please make sure to send the EXACT amount, otherwise, it might require manual attention._`,
  askSellerLightningEscrow: (sats: number, invoice: string) =>
    `⚡ *Lightning payment required*\n\n` +
    `Pay the following invoice for exactly \`${sats}\` sats:\n\n` +
    `\`${invoice}\`\n\n` +
    `_This is a hold invoice: the payment will be locked in your wallet and will not be settled until the buyer confirms the trade. If the order is cancelled, the payment is released automatically._`,
  escrowUnconfirmed: (escrowAddress: string) =>
    `⏳ *Transaction detected on the network.*\n\n` +
    `[View in explorer](${mempoolBaseURL}/address/${escrowAddress})\n` +
    `_Waiting for ${formatConfirmations("en")} to proceed safely..._`,
  escrowFundingFailed: (
    utxoCount: number,
    totalFundedSats: number,
    expectedSats: number,
    orderId: string,
  ) =>
    `❌ *Funding failed*\n\n${utxoCount} deposits have been detected, but the amount is still below the expected amount (${totalFundedSats / 100_000_000} BTC received out of ${expectedSats / 100_000_000} BTC required). The maximum limit is 2 transactions.\n\nThe order has been cancelled. Run \`/claim ${orderId}\` to request a refund of your funds.`,
  incompleteFunding: (
    totalFundedSats: number,
    expectedSats: number,
    remainingSats: number,
  ) =>
    `⚠️ *Incomplete deposit*\n\nWe detected ${totalFundedSats / 100_000_000} BTC received, but the order requires ${expectedSats / 100_000_000} BTC.\n\nRemaining amount to deposit: \`${remainingSats / 100_000_000}\` BTC.\n\n_You have 1 additional sending attempt. If the second deposit does not complete the required amount, the order will be cancelled and moved to refund._`,
  fundingExpired:
    "⚠️ Your order has expired because the deposit was not completed on time. Use /claim to refund the partial funds sent.",
  sellerDidNotFund: (orderId: string) =>
    `⚠️ *Seller did not deposit*\n\nThe user who took your order \`${orderId}\` did not make the deposit within the established time limit. Your offer has been reposted in the channel.`,
  escrowTimeoutNotifySeller: (orderId: string) =>
    `⌛ *Order cancelled*\n\nYour order \`${orderId}\` was cancelled because the escrow deposit was not made within the established time limit.`,
  escrowTimeoutNotifyBuyer: (orderId: string) =>
    `⌛ *Order cancelled*\n\nOrder \`${orderId}\` was cancelled because the seller did not make the escrow deposit within the established time limit.`,
  partialDepositCancelled:
    "❌ You have cancelled the order with a partial deposit. Use /claim to request a refund of the funds sent.",
  orderCancelledSellerFunding: `❌ *Order cancelled*\n\nThe seller did not complete the deposit correctly within the allowed transaction limit. The order has been automatically cancelled, and the funds will be refunded to their owner.`,
  escrowTooManyUtxos: (utxoCount: number, orderId: string) =>
    `❌ *Invalid funding*\n\n${utxoCount} deposits were detected, but the maximum allowed is 2. The order will not continue; once the funds are confirmed, you can claim the refund with \`/claim ${orderId}\`.`,
  orderCancelledTransactionDisappeared:
    "❌ *Order cancelled*\n\nThe transaction has disappeared from the network (RBF or removed from the mempool).",
  orderCancelledSellerDepositReverted:
    "❌ *Order cancelled*\n\nThe seller's deposit was reverted or disappeared from the network.",
  tamperingDetected:
    "❌ *Tampering detected*\n\nA partial reversal of the funds on the network was detected. The order has been cancelled. Run /claim to recover the remaining balance in escrow.",
  orderCancelledDepositAltered:
    "❌ *Order cancelled*\n\nThe deposit was altered on the network before being confirmed. The agreement has been aborted for your safety.",
  escrowConfirmedBuyer: (sellerContact: string, orderId: string) =>
    `✅ *Escrow Funded and Confirmed!*\n\n` +
    `The funds are secured in the secure vault.\n\n` +
    `🗣 *Contact the seller here:* ${sellerContact}\n\n` +
    `_Instructions: Make the payment via the agreed method. Once the money is transferred, run the command_ \`/fiatsent ${orderId}\` _to notify the seller._`,
  escrowConfirmedSeller: (buyerContact: string, orderId: string) =>
    `✅ *Escrow Funded and Confirmed!*\n\n` +
    `Your funds are secured in the secure vault.\n\n` +
    `🗣 *Contact the buyer here:* ${buyerContact}\n\n` +
    `_Instructions: Wait for the buyer's payment. Once you verify the money is in your account, run the command_ \`/release ${orderId}\` _to release the funds._`,
  feesList: (
    botFee: string,
    feesData: MempoolFeesData,
    customFee?: number | null,
  ) =>
    "⚡ *Network Fees (Mempool)*\n\n" +
    "┌ ▸ Fast 🚀\n" +
    `│   \`${feesData.fastestFee}\` sat/vB\n` +
    "├ ▸ Medium ⚡\n" +
    `│   \`${feesData.halfHourFee}\` sat/vB\n` +
    "├ ▸ Slow 🐢\n" +
    `│   \`${feesData.hourFee}\` sat/vB\n` +
    `└ ▸ *Economy*${customFee ? "" : " ✅ *(default)*"}\n` +
    `    \`${feesData.economyFee}\` sat/vB\n\n` +
    (customFee
      ? `🎯 *Your Custom Fee* ✅ *(active)*\n   \`${customFee}\` sat/vB\n\n`
      : "") +
    "━━━━━━━━━━━━━━━━━━━━\n\n" +
    "🤖 *Bot Fee*\n" +
    `   \`${botFee}%\`\n` +
    "   └ Split 50/50 between both parties\n\n" +
    "💡 " +
    (customFee
      ? "You are using your custom network fee instead of the economy one. You can update it anytime with /setfee."
      : "The economy fee is sufficient for the transaction to confirm in the next few hours without overpaying."),
  couldNotFetchFees: "❌ Could not fetch actual fees, try again later.",
  failedToFetchEscrow:
    "❌ Could not verify the escrow status on the network. The order was not cancelled; please try again in a few minutes.",
  customFeeChanged: (newFee: number) =>
    `✅ The network fee has been set to ${newFee} sats/vB`,
  resetFeeButton: "♻️ Return to default (Economy)",
  feeResetSuccess: "✅ Your fee has been reset to the default economy setting.",
  errorProcessingTx: (err: string) =>
    `❌ *Network error:*\n\`${err.replace(/`/g, "'")}\``,

  // ─────────────────────────── Fiat & Release ───────────────────────────
  selectReleasableOrder:
    "👇 Select the order from which you want to release the Bitcoin funds:",
  noReleasableOrdersFound:
    "📭 You have no pending orders to release.\n\nYou must wait for the buyer to make the payment and confirm it using `/fiatsent`.",
  selectOrderToMarkAsPaid: "👇 Select the order you want to mark as paid:",
  noActiveOrdersFound:
    "📭 You have no active orders pending payment.\n\nYou must wait for the seller to deposit the funds into the vault or take a new offer.",
  fiatSentToBuyer: (orderId: string) =>
    `✅ You have marked order \`${orderId}\` as paid.\n\n` +
    `The seller has been notified. Please wait for them to confirm receipt in their account and release the funds.`,
  fiatSentToSeller: (orderId: string, buyerName: string) =>
    `🔔 *Payment reported by the buyer!*\n\n` +
    `${buyerName} indicates they have already sent the FIAT payment to your account.\n\n` +
    `*INSTRUCTIONS:*\n` +
    `1. Check your bank account or agreed payment method.\n` +
    `2. Confirm the amount is correct.\n` +
    `3. If everything is fine, release the Bitcoins by running:\n\n` +
    `\`/release ${orderId}\``,
  askReleaseConfirmation: (
    buyerName: string,
    orderId: string,
    fiatAmount: string,
    fiatCode: string,
  ) =>
    `⚠️ *Release Confirmation*\n\n` +
    `You are about to release the Bitcoin funds from the vault to @*${buyerName}*.\n\n` +
    `📋 *Order Details:*\n` +
    `• *Order ID:* \`#${orderId}\`\n` +
    `• *Amount to verify:* *${fiatAmount} ${fiatCode}*\n\n` +
    `🏦 *Before proceeding, you must log in to your bank account or wallet and verify for yourself that the payment has been properly credited.*\n\n` +
    `_Remember that once released, the Bitcoin funds cannot be recovered under any circumstances._\n\n` +
    `Do you want to confirm the final release of the funds?`,
  releaseSuccessSeller: (orderId: string) =>
    `✅ You have authorized the release of order \`${orderId}\`.\n\n` +
    `The buyer has been notified to sign and claim their Bitcoin. Thank you for using the service!`,
  releaseToBuyer: (orderId: string) =>
    `🎉 *The seller has released the funds!*\n\n` +
    `The escrow is ready to be claimed. Run the following command to start the withdrawal to your wallet:\n\n` +
    `\`/claim ${orderId}\``,
  rangeOrderPartiallyCompleted: (
    newOrderId: string,
    newAmountFiat: string,
    fiatCode: string,
  ) =>
    `ℹ️ Your range order has been partially completed. A new order (\`${newOrderId}\`) has been republished for the remaining balance: *${newAmountFiat} ${fiatCode}* in ${Strings.OrderChannelTag}.`,

  // --------------------------- Rating -----------------------------------
  rateCounterpartyMessage: "👉 Please rate your counterparty:",
  ratingDone: (stars: number) =>
    `⭐ You have rated your counterpart with ${stars} stars.`,

  // --------------------------- Backup ------------------------------------
  noBackupOrdersFound:
    "📭 You have no active orders with a generated escrow to back up.",
  selectOrderForBackup: "🔐 Select the order you want to back up:",
  orderBackup: (data: {
    orderId: string;
    escrowAddress: string;
    descriptor: string;
    escrowIndex: number;
    userXpub: string;
    userFingerprint: string;
  }) =>
    `*Escrow backup — Order* \`${data.orderId}\`\n\n` +
    `*Escrow address:*\n\`${data.escrowAddress}\`\n\n` +
    `*Key path:* \`/0/${data.escrowIndex}/0/0\`\n\n` +
    `*Xpub for this escrow:*\n\`${data.userXpub}\`\n\n` +
    `*Fingerprint:* \`${data.userFingerprint}\`\n\n` +
    `*Output descriptor:*\n` +
    "```\n" +
    `${data.descriptor}\n` +
    "```\n\n" +
    `*Note:* keep this backup together with your 12 words. With both you can import the multisig vault and sign from an external wallet if needed.`,
  // ─────────────────────────── Claim & Refund ───────────────────────────
  selectClaimableOrder:
    "👇 Select the order from which you want to claim the funds:",
  selectAddressChangeableOrder:
    "👇 Select the order whose payout address you want to modify:",
  noClaimableOrdersFound:
    "📭 You have no orders you can claim or change the payout address for.",
  showClaimPreview: (
    minerFee: number,
    finalAmount: number,
    receivingAddress: string,
    minerFeeRate: number,
  ) =>
    `🔐 *Claim Funds*\n\n` +
    `*Transaction breakdown:*\n` +
    `├ Address: \`${receivingAddress}\`\n` +
    `├ Miner fee (est.): \`-${minerFee / 100_000_000} BTC\` (${minerFeeRate} sats/vB)\n` +
    `└ *You will receive approx.:* \`${finalAmount / 100_000_000} BTC\`\n\n` +
    `💡 *Note:* If you don't agree with the miner fee, you can use /setfee to set your own rate and run /claim again.\n\n` +
    `Choose how you want to sign this transaction 👇`,
  btnSignWithPassword: "🔑 Enter password",
  btnSignExternally: "✍️ Sign externally",
  typePassword: "Type your password:",
  externalSignInstructions:
    `✍️ *External Signing (PSBT)*\n\n` +
    `The transaction already includes the bot's signature. Follow these steps to complete it:\n\n` +
    `1. Import the 12-word phrase generated when you first set your password into a PSBT-compatible wallet (such as Sparrow Wallet or BlueWallet).\n` +
    `2. Import the 2-of-3 multisig escrow descriptor using /backup *(only if your wallet requires it to recognize the funds)*.\n` +
    `3. Load the attached \`.psbt\` file, sign the transaction, broadcast it to the network, and press the button below to confirm.`,
  btnConfirmExternalBroadcast: "✅ I have broadcast the transaction",
  orderExternallySigned: (orderId: string, txid?: string | null) =>
    `✍️ *External signature detected*\n\n` +
    `The funds for order \`${orderId}\` have already been withdrawn via an external transaction.` +
    (txid ? `\n\n🔎 [View TX in explorer](${mempoolBaseURL}/tx/${txid})` : ""),
  externalBroadcastNotDetected:
    "⏳ We haven't detected the outgoing transaction on the network yet. Make sure you broadcast the signed transaction and try again in a few seconds.",
  psbtSigningLoading: `⏳ *Co-signing and broadcasting to the network...*`,
  claimSuccess: (txid: string) =>
    `🎉 *Withdrawal Successful!*\n\nThe funds are on their way to your wallet.\n🔎 [View TX](${mempoolBaseURL}/tx/${txid})`,
  claimAlreadyProcessed: "ℹ️ This order has already been processed.",
  askRefundAddress: `📍 Please, send the Bitcoin address where you wish to receive your refund:`,
  refundSuccess: (txid: string) =>
    `🎉 *Refund Successful!*\n\nYour funds are on their way back to your wallet.\n🔎 [View TX](${mempoolBaseURL}/tx/${txid})`,
  lightningRefundLoading: `⚡ *Cancelling the hold invoice and releasing your refund...*`,
  lightningPayoutSuccess: (paymentHash: string) =>
    `✨ *Transaction completed successfully*\n\nYour payment was sent over the Lightning Network.\n🔎 Payment hash: \`${paymentHash}\``,
  lightningRefundSuccess: () =>
    `🎉 *Refund Successful!*\n\nThe hold invoice was cancelled and your funds were released back to your wallet.`,
  lightningAutoPayoutNoClaim:
    "⚡ Lightning payouts are automatic: when the seller releases, the payment is sent to your invoice. You don't need to use /claim.",
  lightningInProgress:
    "⏳ There is already an operation in progress for this order. Wait a few seconds and try again.",
  lightningPaymentPending:
    "⏳ The Lightning payment has already been initiated and is still pending confirmation. Do not repeat it: wait for it to resolve.",
  lightningAlreadyProcessed: "ℹ️ This order has already been processed.",
  lightningInvoiceExpired:
    "❌ The Lightning payout invoice or address is no longer valid or has expired. Use the /setaddress command to update the invoice.",
  lightningPaymentFailed:
    "❌ The Lightning operation could not be completed. Try again in a few minutes; if it persists, use the /setaddress command to try a different invoice.",

  // ─────────────────────────── Cancellations ───────────────────────────
  selectOrderToCancel:
    "👉 Select the order you want to cancel, you can check details by using /listorders",
  cancelNotAllowed: `❌ You cannot cancel the order in this state. If the payment was already sent, you must open a dispute.`,
  cancelUnconfirmed: `⏳ The order has an unconfirmed transaction on the network. You must wait for ${formatConfirmations("en")} before initiating a cancellation.`,
  cancelAlreadyRequested: `⏳ You have already requested the cancellation. Waiting for your counterparty to accept and sign.`,
  cancelOnlySeller: `❌ Only the seller can cancel the order in this state.`,
  cancelAddressWait:
    "❌ You must wait at least 10 minutes after the address was generated before cancelling, to prevent collisions with transactions in transit.",
  counterpartyCanceledDeleted: (orderId: string) =>
    `🚫 Your counterparty has cancelled order \`${orderId}\`.`,
  matchCancelledRepublished: (orderId: string) =>
    `🚫 Your counterparty cancelled the agreement for order \`${orderId}\`.\n\nThe order has been republished in the channel so another user can take it.`,
  cancelNotifiedCounterparty: (orderId: string) =>
    `🔔 *Cancellation Request*\n\nYour counterparty has requested to cancel order \`${orderId}\`. If you agree, run \`/cancel ${orderId}\` to confirm and refund the funds to the seller.\n\n` +
    `⚠️ If you have already made the payment, open a dispute, do not accept the cancellation: \`/dispute ${orderId}\``,
  cancelAccepted: (orderId: string) =>
    `✅ *Cancellation confirmed.*\n\nOrder \`${orderId}\` has been cancelled by mutual agreement. The funds will be refunded to the seller.`,
  cancelAcceptedSeller: (orderId: string) =>
    `✅ *Cancellation confirmed.*\n\nOrder \`${orderId}\` has been cancelled by mutual agreement. You can claim the refund of your funds by running:\n\n\`/claim ${orderId}\``,
  cancelAcceptedSellerLightning: (orderId: string) =>
    `✅ *Cancellation confirmed.*\n\nOrder \`${orderId}\` has been cancelled by mutual agreement. The funds will be refunded to your wallet automatically.`,
  cancelRequestSuccess: `✅ You have requested the cancellation. Waiting for your counterparty to approve it with /cancel.`,
  orderCancelled: "🚫 The order has been cancelled or declined.",
  holdInvoiceExpiredCancelled: (orderId: string) =>
    `🚫 *Order cancelled: hold invoice expired*\n\n` +
    `Order \`${orderId}\` had funds held on Lightning, but the invoice is no longer active and the order was cancelled automatically.\n\n` +
    `⚠️ If you already paid the fiat, contact an administrator with the order ID. Do not continue the trade outside the bot.`,

  // ─────────────────────────── Disputes & Moderation ───────────────────────────
  disputeNotAllowed: `❌ You cannot open a dispute in the current state of the order. Disputes only apply to orders with active funds in the escrow.`,
  disputeAlreadyOpen: `⚠️ There is already an open dispute for this order.`,
  disputeOpened: (code: string, orderId: string) =>
    `⚖️ *Your dispute has been opened.*\n\n` +
    `Order: \`${orderId}\`\n\n` +
    `Your verification code is: \`${code}\`\n\n` +
    `This code is *only* to verify the identity of the administrator who takes your dispute.\n\n` +
    `⚠️ *IMPORTANT:* no administrator will write to you before the bot officially notifies you who has taken your dispute. If someone claims to be an administrator before that notification, do not continue the conversation.`,
  disputeAdminGroupMessage: ({
    orderId,
    type,
    fiatCode,
    amountFiat,
    status,
    network,
    holdInvoice,
    escrowAddress,
    buyerUsername,
    sellerUsername,
    buyerCode,
    sellerCode,
  }: {
    orderId: string;
    type: string;
    fiatCode: string;
    amountFiat: string;
    status: string;
    network: string;
    holdInvoice?: string | undefined;
    escrowAddress: string;
    buyerUsername: string;
    sellerUsername: string;
    buyerCode: string;
    sellerCode: string;
  }) =>
    `⚖️ *NEW DISPUTE*\n\n` +
    `Order: \`${orderId}\`\n` +
    `Type: ${type}\n` +
    `Network: ${network}\n` +
    `Amount: ${amountFiat} ${fiatCode}\n` +
    `Previous state: \`${status}\`\n` +
    (holdInvoice
      ? `Hold invoice: \`${holdInvoice}\`\n\n`
      : `Escrow: \`${escrowAddress}\`\n\n`) +
    `👤 Buyer: @${buyerUsername}\n` +
    `👤 Seller: @${sellerUsername}\n\n` +
    `🔑 Buyer verification code: \`${buyerCode}\`\n` +
    `🔑 Seller verification code: \`${sellerCode}\`\n\n` +
    `To take this dispute, run:\n\`/takedispute ${orderId}\``,
  disputeNotFoundOrNotOpen: `❌ This order does not exist or is not currently in dispute.`,
  disputeAlreadyTaken: `⚠️ This dispute was already taken by another administrator.`,
  disputeTakenSuccessAdmin: (orderId: string) =>
    `✅ You have taken the dispute for order \`${orderId}\`. Both parties were notified.\n\nWhen you have a resolution, run:\n\`/settle ${orderId}\``,
  disputeTakenNotification: (
    adminHandle: string,
    code: string,
    orderId: string,
  ) =>
    `⚖️ *Dispute Assigned*\n\n` +
    `The dispute for order \`${orderId}\` has been taken by *${adminHandle}*.\n\n` +
    `Your verification code: \`${code}\`\n\n` +
    `⚠️ No administrator wrote to you before this message. Before sharing any information:\n` +
    `1️⃣ Verify that the username matches the one in this message.\n` +
    `2️⃣ Ask them to tell you your verification code.\n` +
    `3️⃣ The code must match exactly with the one above.\n\n` +
    `The code itself does not give the administrator any permission or modify your dispute.`,
  disputeTakenNotificationNoCode: (adminHandle: string, orderId: string) =>
    `⚖️ *Dispute Assigned*\n\n` +
    `The dispute for order \`${orderId}\` has been taken by *${adminHandle}*.\n\n` +
    `⚠️ No administrator wrote to you before this message. Verify that the username matches exactly with the one above before sharing any information with whoever contacts you.`,
  adminOnlyAction: `❌ Only an authorized administrator can execute this action.`,
  settleNotFoundOrNotInDispute: `❌ This order does not exist or is not in dispute.`,
  settleNotAssignedAdmin: `❌ Only the administrator assigned to this dispute can resolve it.`,
  settleStaleAction: `⚠️ This dispute was already resolved previously. This button is no longer valid.`,
  settlePrompt: (orderId: string, buyerHandle: string, sellerHandle: string) =>
    `⚖️ *Resolve dispute* \`${orderId}\`\n\n` +
    `👤 Buyer: ${buyerHandle}\n` +
    `👤 Seller: ${sellerHandle}\n\n` +
    `Select a resolution:`,
  settleBtnBuyer: (buyerHandle: string) =>
    `✅ In favor of the buyer (${buyerHandle})`,
  settleBtnSeller: (sellerHandle: string) =>
    `✅ In favor of the seller (${sellerHandle})`,
  settleBtnRefund: `↩️ Cancel order / Refund seller`,
  settleResolvedAdmin: (orderId: string, resolution: string) =>
    `✅ Dispute \`${orderId}\` resolved: *${resolution}*.\n\nBoth parties were notified.`,
  settleBuyerWinsNotifyBuyer: (orderId: string) =>
    `⚖️ *Dispute resolved in your favor.*\n\nOrder \`${orderId}\` was resolved in favor of the buyer. You can now claim your funds by running:\n\n\`/claim ${orderId}\``,
  settleBuyerWinsNotifyBuyerLightning: (orderId: string) =>
    `⚖️ *Dispute resolved in your favor.*\n\nOrder \`${orderId}\` was resolved in favor of the buyer. The payment will be sent automatically to your invoice.`,
  settleBuyerWinsNotifySeller: (orderId: string) =>
    `⚖️ *Dispute resolved.*\n\nOrder \`${orderId}\` was resolved in favor of the buyer. The escrow funds will be released to their address.`,
  settleSellerWinsNotifySeller: (orderId: string) =>
    `⚖️ *Dispute resolved in your favor.*\n\nOrder \`${orderId}\` was resolved in your favor. You can recover your funds by running:\n\n\`/claim ${orderId}\``,
  settleSellerWinsNotifySellerLightning: (orderId: string) =>
    `⚖️ *Dispute resolved in your favor.*\n\nOrder \`${orderId}\` was resolved in your favor. The funds will be refunded to your wallet automatically.`,
  settleSellerWinsNotifyBuyer: (orderId: string) =>
    `⚖️ *Dispute resolved.*\n\nOrder \`${orderId}\` was resolved in favor of the seller. The escrow funds will be returned to their original owner.`,
  settleCancelledNotifyBuyer: (orderId: string) =>
    `↩️ *Dispute resolved: order cancelled.*\n\nThe administrator determined to cancel order \`${orderId}\`. The funds will be returned to the seller.`,
  settleCancelledNotifySeller: (orderId: string) =>
    `↩️ *Dispute resolved: order cancelled.*\n\nThe administrator determined to cancel order \`${orderId}\`. The funds can be refunded using the command \`/claim ${orderId}\`.`,
  settleCancelledNotifySellerLightning: (orderId: string) =>
    `↩️ *Dispute resolved: order cancelled.*\n\nThe administrator determined to cancel order \`${orderId}\`. The funds will be refunded to your wallet automatically.`,
  settleResolutionBuyerLabel: "In favor of the buyer",
  settleResolutionSellerLabel: "In favor of the seller",
  settleResolutionRefundLabel: "Cancel / Refund seller",

  // ─────────────────────────── Errors & Validations ───────────────────────────
  noOrdersFound: "❌ No orders created by you were found.",
  orderNotFound: `❌ Order not found.`,
  invalidOrderStatus: `❌ You cannot perform this action at the current stage of the order.`,
  waitForBuyerFiatSent: (orderId: string) =>
    "❌ You must notify the buyer to mark the order as paid with `/fiatsent " +
    orderId +
    "`",
  onlyBuyer: `❌ Only the buyer can perform this action.`,
  onlySeller: `❌ Only the seller can authorize this action.`,
  unauthorizedAccess: `❌ You do not have permission over this order.`,
  invalidPassword: (retryCommand: string) =>
    `❌ Incorrect password. Please try again with \`${retryCommand}\``,
  invalidAmountRange: (min: number, max: number) =>
    `❌ The amount is invalid. It must be a number between *${min}* and *${max}*.\nTry again:`,
  invalidAmountRangeOrder:
    "❌ The minimum amount cannot be greater than the maximum amount.\nTry again:",
  fiatValueBelowMinimun: (fiatCode: string, minValue: number) =>
    `❌ The amount for ${fiatCode} must be at least ${minValue}. Try again:`,
  fiatValueTooBig: "❌ Amount is too big and can't be processed.",
  invalidRefundAddress:
    "❌ That Bitcoin address is invalid. Please send it again:",
  invalidBuyerAddress:
    "❌ That Bitcoin address is invalid. Please send a correct address:",
  invalidBuyerInvoice:
    "❌ That Lightning invoice is invalid or has expired. Please send a valid invoice or Lightning address:",
  invalidBuyerInvoiceAmount: (expectedSats: number, receivedSats: number) =>
    `❌ The invoice must be for exactly *${expectedSats} sats*. The invoice you sent is for *${receivedSats} sats*.\nTry again:`,
  invalidLightningAddressAmount: (expectedSats: number) =>
    `❌ That Lightning address does not accept exactly *${expectedSats} sats*. Send another invoice or Lightning address:`,
  maxOrdersReached: "❌ You reached the limit of orders created by you.",
  invalidFiatCode: "❌ Entered fiat code is invalid, please try again:",
  orderAlreadyRated: "❌ The counterparty had already been rated.",
  couldNotApplyMargin: "❌ Unknown error applying margin, please try again.",
  couldNotFetchPrice:
    "❌ Unknown error fetching currency code, please try again:",
  priceApiErrorRepublish:
    "❌ *Connection error calculating the price.*\n\nThe agreement was cancelled and the order has been automatically republished in the channel. Please try again later.",
  makerTimeoutNotifyMaker: (orderId: string) =>
    `❌ *Order cancelled due to inactivity*\n\nYour order \`${orderId}\` was cancelled because you didn't confirm the request in time.`,
  makerTimeoutNotifyTaker: (orderId: string) =>
    `❌ *Order cancelled*\n\nThe creator of order \`${orderId}\` did not respond in time. The order has been cancelled.`,
  takerTimeoutNotifyTaker: (orderId: string) =>
    `⏳ *Time out*\n\nYour time to complete the details for order \`${orderId}\` has expired. The order has been republished in the channel; if you still want to proceed, you must take it again.`,
  alreadyHaveActiveOrder:
    "❌ You already have an order in progress. You must finish or cancel it before taking another one.",
  invalidCustomFee:
    "❌ The value must be equal to or greater than 1, less than 500, and have up to 2 decimal places.",
};
