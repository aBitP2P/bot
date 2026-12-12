import type { orders } from "../db/schema.js";
import {
  Strings,
  OrderStatusLabelsPT,
  getFiatEmoji,
  formatConfirmations,
} from "../shared/constants.js";
import { mempoolBaseURL, type MempoolFeesData } from "../core/bitcoin/index.js";

type OrderRow = typeof orders.$inferSelect;

export default {
  // ─────────────────────────── Geral e UI ───────────────────────────
  helpMessage: () =>
    `🤖 *aBitP2P — Central de Ajuda*\n\n` +
    `🛒 *Mercado*\n` +
    `/buy — Comprar Bitcoin\n` +
    `/sell — Vender Bitcoin\n` +
    `/listorders — Ver suas ordens ativas\n\n` +
    `⚡️ *Gerenciamento de Ordens* (adicione o ID)\n` +
    `/fiatsent — Notificar pagamento enviado\n` +
    `/release — Liberar fundos para o comprador\n` +
    `/claim — Solicitar fundos ou reembolso\n` +
    `/setaddress — Atualizar fatura Lightning de recebimento\n` +
    `/cancel — Cancelar uma ordem\n` +
    `/dispute — Abrir uma disputa com a moderação\n` +
    `_Ex.: /release ab12cd-34ef56_\n\n` +
    `⚙️ *Conta e Sistema*\n` +
    `/setpass — Senha para operar com ordens On-chain\n` +
    `/setlang — Alterar idioma\n` +
    "/fees - Verificar as taxas das suas ordens \n" +
    "/setfee - Define a taxa de rede que será usada\n" +
    `/backup — Faça backup do descriptor dos seus escrows\n` +
    `/exit — Cancelar a ação atual\n\n` +
    `📢 Canal: ${Strings.OrderChannelTag}\n` +
    `💬 Grupo: ${Strings.GeneralChatTag}`,
  commandUsage: (usage: string, example?: string) =>
    `⚠️ *Uso:* \`${usage}\` ${example ? `💡 \`${example}\`` : ""}`,
  cancelled: "❌ Processo cancelado.",
  btnYes: "✅ Sim, continuar",
  btnNo: "❌ Não, cancelar",
  btnBuyBitcoin: "Comprar Bitcoin",
  btnSellBitcoin: "Vender Bitcoin",
  actionBuy: "🟢 Comprando",
  actionSell: "🔴 Vendendo",
  buyType: "🟢 Compra",
  sellType: "🔴 Venda",
  payDirectionBuy: "Pago por",
  payDirectionSell: "Recebo pagamento por",
  marketPrice: "Preço de mercado",

  // ─────────────────────────── Configuração e Perfil ───────────────────────────
  telegramUsernameRequired:
    "❌ *Nome de usuário obrigatório*\n\nVocê precisa configurar um @username do Telegram para interagir com este bot. Acesse *Configurações > Nome de usuário*, configure-o e tente novamente.",
  mustStartBotFirst:
    "❌ *Inicie o bot primeiro*\n\nAbra um chat privado com o bot e pressione /start para que ele possa enviar mensagens. Depois tente novamente.",
  setYourPersonalPassword:
    "❌ Para aceitar ou criar ordens *On-chain*, primeiro você precisa definir sua senha com /setpass.\n\n_Ordens Lightning não exigem senha._",
  onChainRequiresPassword:
    "🔐 *Você precisa criar uma senha para usar ordens On-chain.*\n\nA criação da ordem foi cancelada. Defina sua senha com /setpass e tente criar a ordem novamente com /buy ou /sell.\n\n_Ordens Lightning não exigem senha._",
  onChainTakeRequiresPassword:
    "🔐 *Você precisa criar uma senha para aceitar ordens On-chain.*\n\nDefina sua senha com /setpass e tente aceitar a ordem novamente.\n\n_Ordens Lightning não exigem senha._",
  promptPassword:
    `🔐 *Senha exclusiva para ordens On-chain*\n\n` +
    `Esta senha criptografa as 12 palavras da sua carteira e será usada apenas para assinar e resgatar ordens On-chain. *Ordens Lightning não exigem senha.*\n\n` +
    `⚠️ Será gerada uma frase de 12 palavras vinculada ao seu usuário. *Certifique-se de que a senha seja segura* e guarde-a em um lugar seguro.\n\n` +
    "🔑 *Por favor, digite sua senha para configurar seu usuário:*",
  unsafePassword:
    "⚠️ *Senha insegura.* Ela deve ter pelo menos *8 caracteres*. Por favor, envie uma senha mais forte:",
  confirmPassword: "👉 Para confirmar, digite a senha novamente: ",
  passwordsDoNotMatch:
    "❌ As senhas não coincidem. Tente novamente com /setpass",
  passwordAlreadySet: "❌ Você já possui uma senha definida.",
  passwordSetSuccess:
    `✅ *Senha configurada com sucesso.* Sua carteira está pronta para operar com ordens *On-chain*.\n\n` +
    "_Esta senha é usada apenas para assinar e resgatar ordens On-chain; ordens Lightning não exigem senha. Os fundos que você comprar serão enviados para qualquer endereço que desejar, e o bot nunca mantém a custódia direta dos seus fundos._",
  pleaseSaveMnemonic: (mnemonic: string) =>
    "Abaixo estão suas 12 palavras 👇 ```\n" +
    mnemonic +
    "```\n\n" +
    "⚠️ Apague esta mensagem assim que salvar suas 12 palavras em segurança. *Tenha em mente que esta carteira servirá apenas para assinar transações; você NÃO deve usá-la para guardar fundos.*",
  invalidLanguage: "❌ Idioma inválido.",
  selectLanguage: "👇 Selecione seu idioma preferido",
  languageUpdateSuccess: "✅ Idioma atualizado com sucesso.",

  // ─────────────────────────── Mercado e Criação de Ordens ───────────────────────────
  promptFiat: "Qual moeda FIAT você deseja usar? (Ex.: USD, EUR, BRL)",
  promptAmount: "Informe o valor ou intervalo (ex.: 500-1000 ou 100)",
  promptMargin:
    "Selecione a margem nos botões ou digite uma personalizada (-15% a 15%, até 2 casas decimais) 👇",
  invalidMargin:
    "⚠️ Margem inválida. Envie um número entre -15 e 15, com até 2 casas decimais.",
  promptSelectSettlementMethod: "Selecione a rede que deseja usar",
  promptPaymentMethod: "Digite o método de pagamento",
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
    `⚠️ *Valor insuficiente após aplicar a margem*\n\n` +
    `Após aplicar sua margem de ${margin}%, o total a receber caiu para ${satsAmount.toLocaleString()} sats.\n\n` +
    `Para cumprir o mínimo de ${minSats.toLocaleString()} sats, você precisa iniciar a ordem com pelo menos *$${minFiatRequired} ${fiatCode}*.\n\n` +
    `🔄 Inicie novamente a criação da ordem.`,
  lightningAmountAboveMaximum: (
    fiatCode: string,
    maxFiat: number,
    maxSats: number,
  ) =>
    `❌ O valor máximo para ordens Lightning é *$${maxFiat.toLocaleString("de-DE")} ${fiatCode}* (${maxSats.toLocaleString()} sats).\nTente novamente:`,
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
    `⚠️ *Valor acima do máximo após aplicar a margem*\n\n` +
    `Após aplicar sua margem de ${margin}%, a ordem supera o máximo de ${maxSats.toLocaleString()} sats permitido para Lightning.\n\n` +
    `O valor máximo permitido é *$${maxFiatRequired} ${fiatCode}*.\n\n` +
    `🔄 Inicie novamente a criação da ordem.`,
  wizardPreview: (
    chain: string,
    type: string,
    fiat: string,
    amount: string,
    margin: string,
    method: string,
    prompt: string,
  ) => {
    const lines = [`🔧 *Criando anúncio · ${type} BTC*`];
    if (chain) lines.push("Rede: " + chain);
    if (fiat) lines.push(`Moeda FIAT: ${fiat} ${getFiatEmoji(fiat)}`);
    if (amount && amount !== "0") lines.push(`Valor: ${amount} ${fiat}`);
    if (margin)
      lines.push(
        `Margem: ${margin === "0%" ? "A preço de mercado" : `*${margin}* em relação ao mercado`}`,
      );
    if (method) lines.push("", "Método de pagamento", method);

    lines.push("", "_Você pode cancelar com /exit._", "", `• *${prompt}*`);

    return lines.join("\n");
  },
  wizardFinishedPrompt: "Processo de criação finalizado.",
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
    `Por ${amountFiat} · ${fiat} ${getFiatEmoji(fiat)}\n` +
    `${payDirection} ${method}\n\n` +
    `Rede: ${chain}\n\n` +
    `${margin === 0 ? "A preço de mercado" : `*${margin > 0 ? "+" : ""}${margin} %* sobre o preço de mercado`}\n\n` +
    `${daysUsing} dias · ${ratingLabel} (${tradesCount})\n` +
    `ID: \`${id}\``,
  orderPublishedSuccess: (orderId: string) =>
    "✅ *Ordem publicada com sucesso no canal!*\n" +
    "Você pode cancelá-la usando `/cancel " +
    orderId +
    "`\n" +
    "👉 " +
    Strings.OrderChannelTag,
  listOrders: (list: OrderRow[]) => {
    if (list.length === 0) return "📭 Você não possui ordens registradas.";

    const blocks = list.map((o) => {
      const typeLabel = o.type === "SELL" ? "🔴 Venda" : "🟢 Compra";
      const statusLabel = OrderStatusLabelsPT[o.status] || o.status;
      const marginLabel =
        o.margin === 0
          ? "Preço de mercado"
          : `${o.margin > 0 ? "+" : ""}${o.margin}%`;
      const createdDate = new Date(o.createdAt).toLocaleString("pt-BR", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });

      return [
        `📄 Ordem: \`${o.id}\``,
        `Tipo: \`${typeLabel}\``,
        `Fiat: \`${o.fiatCode}\``,
        `Valor: \`${o.amountFiat} ${o.fiatCode}\``,
        `Margem: \`${marginLabel}\``,
        `Status: \`${statusLabel}\``,
        `Criada em: \`${createdDate}\``,
      ].join("\n");
    });

    return blocks.join(
      "\n\n\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\n\n",
    );
  },
  orderExpiredCancelled: (orderId: string) =>
    `⌛ *Ordem expirada*\n\nSua ordem \`${orderId}\` excedeu o limite de 24 horas sem ser aceita. Ela expirou automaticamente e foi removida do canal.`,

  // ─────────────────────────── Matching e Confirmações ───────────────────────────
  orderTaken: "⚠️ Esta ordem já foi aceita por outra pessoa.",
  cantTakeOwnOrder: "❌ Você não pode aceitar sua própria ordem.",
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
    `*Confirmar ordem · ${type} BTC*\n\n` +
    `Rede: ${network}\n` +
    `Valor: ${amount} ${fiat} ${getFiatEmoji(fiat)}\n` +
    `Margem: ${margin === 0 ? "A preço de mercado" : `*${margin > 0 ? "+" : ""}${margin}%* em relação ao mercado`}\n` +
    `Método de pagamento: ${method}\n\n` +
    `• *Você confirma que deseja continuar?*\n\n` +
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
    `📩 *Nova solicitação · ${type} BTC*\n\n` +
    `Alguém deseja aceitar sua ordem.\n\n` +
    `Rede: ${network}\n` +
    `Valor: ${amount} ${fiat} ${getFiatEmoji(fiat)}\n` +
    `Margem: ${margin === 0 ? "A preço de mercado" : `*${margin > 0 ? "+" : ""}${margin}%* em relação ao mercado`}\n` +
    `Método de pagamento: ${method}\n\n` +
    `👤 *Dados da contraparte*\n` +
    `Operações: ${trades}\n` +
    `Tempo de uso: ${days} dias\n` +
    `Reputação: ${ratingLabel}\n\n` +
    `• *Deseja confirmar e iniciar a negociação?*\n\n` +
    `ID: \`${id}\``,
  promptExactAmount: (range: string, fiat: string) =>
    `Esta ordem permite um intervalo de *${range} ${fiat}*.\n\n` +
    `💬 *Digite no chat o valor exato com o qual deseja realizar a negociação (somente números):*`,
  askBuyerAddress: (estimatedSats: number) =>
    "📍 *Envie o endereço on-chain de Bitcoin* onde você receberá os fundos.\n_(Certifique-se de que ele está correto. Não nos responsabilizamos por erros.)_\n\n" +
    "O valor estimado a receber é de: `" +
    estimatedSats / 100_000_000 +
    "` BTC antes das taxas da rede.",
  askBuyerInvoice: (estimatedSats: number) =>
    "⚡ *Envie sua fatura Lightning* (BOLT11) *ou seu endereço Lightning* (usuario@dominio) onde você receberá os fundos.\n_(Certifique-se de que estão corretos e que a fatura não expirou. Não nos responsabilizamos por erros.)_\n\n" +
    "A fatura deve ser de exatamente `" +
    estimatedSats +
    "` sats.",
  payoutDetailsUpdated: (orderId: string) =>
    `✅ *Dados de recebimento atualizados.*\n\nAgora você pode reivindicar os fundos com \`/claim ${orderId}\``,
  payoutInProgressCannotChange:
    "⏳ Já existe um pagamento em andamento para esta ordem. O destino de recebimento não pode ser alterado até que o pagamento seja resolvido. Tente novamente mais tarde.",
  waitMaker:
    "⏳ Perfeito. *Aguarde a confirmação da contraparte* para continuar com a ordem.",
  waitTaker:
    "⏳ Dados de pagamento salvos. Agora *aguarde o vendedor depositar os fundos no escrow*.",
  acceptedNowWaitingEscrow: `✅ *Ordem aceita.*\n\n⏳ Aguardando o vendedor enviar os fundos para o escrow. Isso pode levar alguns minutos...`,

  // ─────────────────────────── Escrow e Rede ───────────────────────────
  missingPubkeys:
    "❌ Erro crítico: faltam chaves públicas para gerar o escrow.",
  askSellerEscrow: (sats: number, address: string) =>
    `⚡ *Financiamento do escrow necessário*\n\n` +
    `Envie \`${sats / 100_000_000}\` BTC para o seguinte endereço on-chain:\n\n` +
    `\`${address}\`\n` +
    `⚠️ *Envie a transação nos próximos 30 minutos.* Não importa se a confirmação demorar mais: o que vale é que o envio ocorra dentro desse prazo.\n\n` +
    `Recomendamos fazer o backup dos dados deste escrow agora, caso precise deles. (/backup)\n\n` +
    `_Assim que a transação for confirmada (${formatConfirmations("pt")}), colocaremos vocês em contato. Envie o valor EXATO; caso contrário, poderá ser necessária uma intervenção manual._`,
  askSellerLightningEscrow: (sats: number, invoice: string) =>
    `⚡ *Pagamento Lightning necessário*\n\n` +
    `Pague a seguinte fatura de exatamente \`${sats}\` sats:\n\n` +
    `\`${invoice}\`\n\n` +
    `_Esta é uma fatura de retenção (hold invoice): o pagamento ficará bloqueado na sua carteira e só será liquidado depois que o comprador confirmar a operação. Se a ordem for cancelada, o pagamento é liberado automaticamente._`,
  escrowUnconfirmed: (escrowAddress: string) =>
    `⏳ *Transação detectada na rede.*\n\n` +
    `[Ver no explorador](${mempoolBaseURL}/address/${escrowAddress}) \n` +
    `_Aguardando ${formatConfirmations("pt")} para prosseguir com segurança com a ordem..._`,
  escrowFundingFailed: (
    utxoCount: number,
    totalFundedSats: number,
    expectedSats: number,
    orderId: string,
  ) =>
    `❌ *Falha no depósito*\n\n${utxoCount} depósitos foram detectados, mas o valor ainda está abaixo do esperado (${totalFundedSats / 100_000_000} BTC recebidos de ${expectedSats / 100_000_000} BTC necessários). O limite máximo é de 2 transações.\n\nA ordem foi cancelada. Execute \`/claim ${orderId}\` para solicitar o reembolso dos seus fundos.`,
  incompleteFunding: (
    totalFundedSats: number,
    expectedSats: number,
    remainingSats: number,
  ) =>
    `⚠️ *Depósito incompleto*\n\nDetectamos o recebimento de ${totalFundedSats / 100_000_000} BTC, mas a ordem requer ${expectedSats / 100_000_000} BTC.\n\nFaltam depositar: \`${remainingSats / 100_000_000}\` BTC.\n\n_Você tem 1 tentativa adicional de envio. Se o segundo depósito não completar o valor necessário, a ordem será cancelada e passará para reembolso._`,
  fundingExpired:
    "⚠️ Sua ordem expirou porque o depósito não foi concluído a tempo. Use /claim para reembolsar os fundos parciais enviados.",
  sellerDidNotFund: (orderId: string) =>
    `⚠️ *O vendedor não depositou*\n\nO usuário que aceitou sua ordem \`${orderId}\` não realizou o depósito dentro do prazo estabelecido. Sua oferta foi republicada no canal.`,
  escrowTimeoutNotifySeller: (orderId: string) =>
    `⌛ *Ordem cancelada*\n\nSua ordem \`${orderId}\` foi cancelada porque o depósito no escrow não foi realizado dentro do prazo estabelecido.`,
  escrowTimeoutNotifyBuyer: (orderId: string) =>
    `⌛ *Ordem cancelada*\n\nA ordem \`${orderId}\` foi cancelada porque o vendedor não realizou o depósito no escrow dentro do prazo estabelecido.`,
  partialDepositCancelled:
    "❌ Você cancelou a ordem com um depósito parcial. Use /claim para solicitar o reembolso dos fundos enviados.",
  orderCancelledSellerFunding: `❌ *Ordem cancelada*\n\nO vendedor não concluiu o depósito corretamente dentro do limite de transações permitido. A ordem foi cancelada automaticamente, e os fundos serão reembolsados ao seu proprietário.`,
  escrowTooManyUtxos: (utxoCount: number, orderId: string) =>
    `❌ *Depósito inválido*\n\nForam detectados ${utxoCount} depósitos, mas o máximo permitido é 2. A ordem não continuará; após a confirmação dos fundos, você poderá solicitar o reembolso com \`/claim ${orderId}\`.`,
  orderCancelledTransactionDisappeared:
    "❌ *Ordem cancelada*\n\nA transação desapareceu da rede (RBF ou foi removida da mempool).",
  orderCancelledSellerDepositReverted:
    "❌ *Ordem cancelada*\n\nO depósito do vendedor foi revertido ou desapareceu da rede.",
  tamperingDetected:
    "❌ *Manipulação detectada*\n\nFoi detectada uma reversão parcial dos fundos na rede. A ordem foi cancelada. Execute /claim para recuperar o saldo restante no escrow.",
  orderCancelledDepositAltered:
    "❌ *Ordem cancelada*\n\nO depósito foi alterado na rede antes de ser confirmado. O acordo foi abortado para sua segurança.",
  escrowConfirmedBuyer: (sellerContact: string, orderId: string) =>
    `✅ *Escrow financiado e confirmado!*\n\n` +
    `Os fundos estão protegidos no cofre seguro.\n\n` +
    `🗣 *Entre em contato com o vendedor aqui:* ${sellerContact}\n\n` +
    `_Instruções: realize o pagamento pelo método combinado. Depois de enviar o dinheiro, execute o comando_ \`/fiatsent ${orderId}\` _para notificar o vendedor._`,
  escrowConfirmedSeller: (buyerContact: string, orderId: string) =>
    `✅ *Escrow financiado e confirmado!*\n\n` +
    `Seus fundos estão protegidos no cofre seguro.\n\n` +
    `🗣 *Entre em contato com o comprador aqui:* ${buyerContact}\n\n` +
    `_Instruções: aguarde o pagamento do comprador. Depois de confirmar que o dinheiro está na sua conta, execute o comando_ \`/release ${orderId}\` _para liberar os fundos._`,
  feesList: (
    botFee: string,
    feesData: MempoolFeesData,
    customFee?: number | null,
  ) =>
    "⚡ *Taxas da Rede (Mempool)*\n\n" +
    "┌ ▸ Rápida 🚀\n" +
    `│   \`${feesData.fastestFee}\` sat/vB\n` +
    "├ ▸ Média ⚡\n" +
    `│   \`${feesData.halfHourFee}\` sat/vB\n` +
    "├ ▸ Lenta 🐢\n" +
    `│   \`${feesData.hourFee}\` sat/vB\n` +
    `└ ▸ *Econômica*${customFee ? "" : " ✅ *(padrão)*"}\n` +
    `    \`${feesData.economyFee}\` sat/vB\n\n` +
    (customFee
      ? `🎯 *Sua Taxa Personalizada* ✅ *(ativa)*\n   \`${customFee}\` sat/vB\n\n`
      : "") +
    "━━━━━━━━━━━━━━━━━━━━\n\n" +
    "🤖 *Taxa do Bot*\n" +
    `   \`${botFee}%\`\n` +
    "   └ Dividida 50/50 entre ambas as partes\n\n" +
    "💡 " +
    (customFee
      ? "Você está usando sua taxa de rede personalizada em vez da econômica. Você pode atualizá-la a qualquer momento com /setfee."
      : "A taxa econômica é suficiente para que a transação seja confirmada nas próximas horas sem pagar a mais."),
  couldNotFetchFees:
    "❌ Não foi possível obter as taxas atuais. Tente novamente mais tarde.",
  failedToFetchEscrow:
    "❌ Não foi possível verificar o estado do escrow na rede. A ordem não foi cancelada; tente novamente em alguns minutos.",
  customFeeChanged: (newFee: number) =>
    `✅ A taxa da rede foi definida para ${newFee} sats/vB`,
  resetFeeButton: "♻️ Voltar ao padrão (Econômica)",
  feeResetSuccess: "✅ Sua taxa voltou para a configuração econômica padrão.",
  errorProcessingTx: (err: string) =>
    `❌ *Erro na rede:*\n\`${err.replace(/`/g, "'")}\``,

  // ─────────────────────────── FIAT e Liberação ───────────────────────────
  selectReleasableOrder:
    "👇 Selecione a ordem da qual você deseja liberar os fundos em Bitcoin:",
  noReleasableOrdersFound:
    "📭 Você não tem ordens pendentes para liberar.\n\nVocê deve esperar que o comprador faça o pagamento e o confirme usando `/fiatsent`.",
  selectOrderToMarkAsPaid:
    "👇 Selecione a ordem que você deseja marcar como paga:",
  noActiveOrdersFound:
    "📭 Você não tem ordens ativas pendentes de pagamento.\n\nVocê deve esperar que o vendedor deposite os fundos no cofre ou aceitar uma nova oferta.",
  fiatSentToBuyer: (orderId: string) =>
    `✅ Você marcou a ordem \`${orderId}\` como paga.\n\n` +
    `O vendedor foi notificado. Aguarde até que ele confirme o recebimento na conta e libere os fundos.`,
  fiatSentToSeller: (orderId: string, buyerName: string) =>
    `🔔 *Pagamento informado pelo comprador!*\n\n` +
    `${buyerName} informou que já enviou o pagamento FIAT para sua conta.\n\n` +
    `*INSTRUÇÕES:*\n` +
    `1. Verifique sua conta bancária ou o método de pagamento combinado.\n` +
    `2. Confirme se o valor está correto.\n` +
    `3. Se estiver tudo certo, libere os Bitcoins executando:\n\n` +
    `\`/release ${orderId}\``,
  askReleaseConfirmation: (
    buyerName: string,
    orderId: string,
    fiatAmount: string,
    fiatCode: string,
  ) =>
    `⚠️ *Confirmação de Liberação*\n\n` +
    `Você está prestes a liberar os fundos em Bitcoin do cofre em favor de @*${buyerName}*.\n\n` +
    `📋 *Detalhes da Ordem:*\n` +
    `• *ID da Ordem:* \`#${orderId}\`\n` +
    `• *Valor a verificar:* *${fiatAmount} ${fiatCode}*\n\n` +
    `🏦 *Antes de continuar, é estritamente necessário que você acesse sua conta bancária ou carteira e verifique por conta própria se o pagamento foi devidamente creditado.*\n\n` +
    `_Lembre-se de que, uma vez liberados, os fundos em Bitcoin não poderão ser recuperados sob nenhuma circunstância._\n\n` +
    `Deseja confirmar a liberação definitiva dos fundos?`,
  releaseSuccessSeller: (orderId: string) =>
    `✅ Você autorizou a liberação da ordem \`${orderId}\`.\n\n` +
    `O comprador foi notificado para assinar e reivindicar seus Bitcoins. Obrigado por usar o serviço!`,
  releaseToBuyer: (orderId: string) =>
    `🎉 *O vendedor liberou os fundos!*\n\n` +
    `O escrow está pronto para ser reivindicado. Execute o comando abaixo para iniciar o saque para sua carteira:\n\n` +
    `\`/claim ${orderId}\``,
  rangeOrderPartiallyCompleted: (
    newOrderId: string,
    newAmountFiat: string,
    fiatCode: string,
  ) =>
    `ℹ️ Sua ordem de intervalo foi parcialmente concluída. Uma nova ordem (\`${newOrderId}\`) foi republicada para o saldo restante: *${newAmountFiat} ${fiatCode}* em ${Strings.OrderChannelTag}.`,

  // --------------------------- Avaliação -----------------------------------
  rateCounterpartyMessage: "👉 Avalie sua contraparte:",
  ratingDone: (stars: number) =>
    `⭐ Você avaliou sua contraparte com ${stars} estrelas.`,
  // --------------------------- Backup --------------------------------------
  noBackupOrdersFound:
    "📭 Você não tem ordens ativas com um escrow gerado para fazer backup.",
  selectOrderForBackup:
    "🔐 Selecione a ordem da qual deseja obter o backup do escrow:",
  orderBackup: (data: {
    orderId: string;
    escrowAddress: string;
    descriptor: string;
    escrowIndex: number;
    userXpub: string;
    userFingerprint: string;
  }) =>
    `*Backup do escrow — Ordem* \`${data.orderId}\`\n\n` +
    `*Endereço do escrow:*\n\`${data.escrowAddress}\`\n\n` +
    `*Caminho da chave:* \`/0/${data.escrowIndex}/0/0\`\n\n` +
    `*Xpub deste escrow:*\n\`${data.userXpub}\`\n\n` +
    `*Fingerprint:* \`${data.userFingerprint}\`\n\n` +
    `*Output descriptor:*\n` +
    "```\n" +
    `${data.descriptor}\n` +
    "```\n\n" +
    `*Nota:* guarde este backup junto com suas 12 palavras. Com ambos você poderá importar o cofre multisig e assinar de uma carteira externa, se necessário.`,
  // ─────────────────────────── Claim e Reembolso ───────────────────────────
  selectClaimableOrder:
    "👇 Selecione a ordem da qual você deseja resgatar os fundos:",
  selectAddressChangeableOrder:
    "👇 Selecione a ordem cujo endereço de pagamento você deseja alterar:",
  noClaimableOrdersFound:
    "📭 Você não tem ordens que possa resgatar ou alterar o endereço de pagamento.",
  showClaimPreview: (
    minerFee: number,
    finalAmount: number,
    receivingAddress: string,
    minerFeeRate: number,
  ) =>
    `🔐 *Reivindicar Fundos*\n\n` +
    `*Detalhamento da transação:*\n` +
    `├ Endereço: \`${receivingAddress}\`\n` +
    `├ Taxa de mineração (est.): \`-${minerFee / 100_000_000} BTC\` (${minerFeeRate} sats/vB)\n` +
    `└ *Você receberá aprox.:* \`${finalAmount / 100_000_000} BTC\`\n\n` +
    `💡 *Nota:* Se você não concordar com a taxa de mineração, pode usar /setfee para definir sua própria taxa e usar /claim novamente.\n\n` +
    `Escolha como deseja assinar esta transação 👇`,
  btnSignWithPassword: "🔑 Digitar senha",
  btnSignExternally: "✍️ Assinar externamente",
  typePassword: "Digite sua senha:",
  externalSignInstructions:
    `✍️ *Assinatura Externa (PSBT)*\n\n` +
    `A transação já inclui a assinatura do bot. Siga estes passos para concluí-la:\n\n` +
    `1. Importe as 12 palavras geradas quando você definiu sua senha pela primeira vez em uma carteira compatível com PSBT (como Sparrow Wallet ou BlueWallet).\n` +
    `2. Importe o descriptor do escrow multisig 2-de-3 usando /backup *(apenas se a sua carteira exigir para reconhecer os fundos)*.\n` +
    `3. Carregue o arquivo \`.psbt\` em anexo, assine a transação, transmita-a para a rede (broadcast) e pressione o botão abaixo para confirmar.`,
  btnConfirmExternalBroadcast: "✅ Já transmiti a transação",
  orderExternallySigned: (orderId: string, txid?: string | null) =>
    `✍️ *Assinatura externa detectada*\n\n` +
    `Os fundos da ordem \`${orderId}\` já foram retirados por meio de uma transação externa.` +
    (txid ? `\n\n🔎 [Ver TX no explorador](${mempoolBaseURL}/tx/${txid})` : ""),
  externalBroadcastNotDetected:
    "⏳ Ainda não detectamos a saída dos fundos na rede. Certifique-se de ter transmitido (broadcast) a transação assinada e tente novamente em alguns segundos.",
  psbtSigningLoading: `⏳ *Coassinando e transmitindo para a rede...*`,
  claimSuccess: (txid: string) =>
    `🎉 *Saque realizado com sucesso!*\n\nOs fundos estão a caminho da sua carteira.\n🔎 [Ver TX](${mempoolBaseURL}/tx/${txid})`,
  claimAlreadyProcessed: "ℹ️ Esta ordem já foi processada.",
  askRefundAddress: `📍 Envie o endereço de Bitcoin para o qual deseja receber seu reembolso:`,
  refundSuccess: (txid: string) =>
    `🎉 *Reembolso realizado com sucesso!*\n\nSeus fundos estão voltando para sua carteira.\n🔎 [Ver TX](${mempoolBaseURL}/tx/${txid})`,
  lightningRefundLoading: `⚡ *Cancelando a fatura de retenção e liberando seu reembolso...*`,
  lightningPayoutSuccess: (paymentHash: string) =>
    `✨ *Operação concluída com sucesso*\n\nO pagamento foi enviado pela rede Lightning.\n🔎 Hash do pagamento: \`${paymentHash}\``,
  lightningRefundSuccess: () =>
    `🎉 *Reembolso realizado com sucesso!*\n\nA fatura de retenção foi cancelada e seus fundos foram liberados de volta para sua carteira.`,
  lightningAutoPayoutNoClaim:
    "⚡ O recebimento por Lightning é automático: quando o vendedor liberar, o pagamento é enviado para sua fatura. Você não precisa usar /claim.",
  lightningInProgress:
    "⏳ Já existe uma operação em andamento para esta ordem. Aguarde alguns segundos e tente novamente.",
  lightningPaymentPending:
    "⏳ O pagamento Lightning já foi iniciado e continua pendente de confirmação. Não o repita: aguarde a resolução.",
  lightningAlreadyProcessed: "ℹ️ Esta ordem já foi processada.",
  lightningInvoiceExpired:
    "❌ A fatura ou endereço Lightning de recebimento não é mais válido ou expirou. Use o comando /setaddress para atualizar a fatura.",
  lightningPaymentFailed:
    "❌ Não foi possível concluir a operação Lightning. Tente novamente em alguns minutos; se persistir, use o comando /setaddress para testar com outra fatura.",

  // ─────────────────────────── Cancelamentos ───────────────────────────
  selectOrderToCancel:
    "👉 Selecione a ordem que deseja cancelar. Você pode ver os detalhes usando /listorders",
  cancelNotAllowed: `❌ Você não pode cancelar a ordem neste status. Se o pagamento já foi enviado, deverá abrir uma disputa.`,
  cancelUnconfirmed: `⏳ A ordem possui uma transação não confirmada na rede. Você precisa aguardar ${formatConfirmations("pt")} antes de iniciar um cancelamento.`,
  cancelAlreadyRequested: `⏳ Você já solicitou o cancelamento. Aguardando que sua contraparte aceite e assine.`,
  cancelOnlySeller: `❌ Somente o vendedor pode cancelar a ordem neste status.`,
  cancelAddressWait:
    "❌ Você deve esperar pelo menos 10 minutos após a geração do endereço antes de cancelar, para evitar conflitos com transações em trânsito.",
  counterpartyCanceledDeleted: (orderId: string) =>
    `🚫 Sua contraparte cancelou a ordem \`${orderId}\`.`,
  matchCancelledRepublished: (orderId: string) =>
    `🚫 Sua contraparte cancelou o acordo da ordem \`${orderId}\`.\n\nA ordem foi publicada novamente no canal para que outro usuário possa aceitá-la.`,
  cancelNotifiedCounterparty: (orderId: string) =>
    `🔔 *Solicitação de cancelamento*\n\nSua contraparte solicitou o cancelamento da ordem \`${orderId}\`. Se você concordar, execute \`/cancel ${orderId}\` para confirmar e reembolsar os fundos ao vendedor.\n\n` +
    `⚠️ Se você já realizou o pagamento, abra uma disputa; não aceite o cancelamento: \`/dispute ${orderId}\``,
  cancelAccepted: (orderId: string) =>
    `✅ *Cancelamento confirmado.*\n\nA ordem \`${orderId}\` foi cancelada por acordo mútuo. Os fundos serão reembolsados ao vendedor.`,
  cancelAcceptedSeller: (orderId: string) =>
    `✅ *Cancelamento confirmado.*\n\nA ordem \`${orderId}\` foi cancelada por acordo mútuo. Você pode reivindicar o reembolso dos seus fundos executando:\n\n\`/claim ${orderId}\``,
  cancelAcceptedSellerLightning: (orderId: string) =>
    `✅ *Cancelamento confirmado.*\n\nA ordem \`${orderId}\` foi cancelada por acordo mútuo. Os fundos serão reembolsados automaticamente para sua carteira.`,
  cancelRequestSuccess: `✅ Você solicitou o cancelamento. Aguarde sua contraparte aprová-lo usando /cancel.`,
  orderCancelled: "🚫 A ordem foi cancelada.",
  holdInvoiceExpiredCancelled: (orderId: string) =>
    `🚫 *Ordem cancelada: hold invoice expirado*\n\n` +
    `A ordem \`${orderId}\` tinha fundos retidos no Lightning, mas a fatura não está mais ativa e a ordem foi cancelada automaticamente.\n\n` +
    `⚠️ Se você já pagou o fiat, entre em contato com um administrador informando o ID da ordem. Não continue a operação fora do bot.`,

  // ─────────────────────────── Disputas ───────────────────────────
  disputeNotAllowed: `❌ Você não pode abrir uma disputa no status atual da ordem. As disputas só se aplicam a ordens com fundos ativos no escrow.`,
  disputeAlreadyOpen: `⚠️ Já existe uma disputa aberta para esta ordem.`,
  disputeOpened: (code: string, orderId: string) =>
    `⚖️ *Sua disputa foi aberta.*\n\n` +
    `Ordem: \`${orderId}\`\n\n` +
    `Seu código de verificação é: \`${code}\`\n\n` +
    `Este código serve *exclusivamente* para verificar a identidade do administrador responsável pela sua disputa.\n\n` +
    `⚠️ *IMPORTANTE:* nenhum administrador entrará em contato com você antes que o bot notifique oficialmente quem assumiu sua disputa. Se alguém afirmar ser administrador antes dessa notificação, não continue a conversa.`,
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
    `⚖️ *NOVA DISPUTA*\n\n` +
    `Ordem: \`${orderId}\`\n` +
    `Tipo: ${type}\n` +
    `Rede: ${network}\n` +
    `Valor: ${amountFiat} ${fiatCode}\n` +
    `Status anterior: \`${status}\`\n` +
    (holdInvoice
      ? `Fatura de retenção: \`${holdInvoice}\`\n\n`
      : `Escrow: \`${escrowAddress}\`\n\n`) +
    `👤 Comprador: @${buyerUsername}\n` +
    `👤 Vendedor: @${sellerUsername}\n\n` +
    `🔑 Código de verificação do comprador: \`${buyerCode}\`\n` +
    `🔑 Código de verificação do vendedor: \`${sellerCode}\`\n\n` +
    `Para assumir esta disputa, execute:\n\`/takedispute ${orderId}\``,
  disputeNotFoundOrNotOpen: `❌ Esta ordem não existe ou não está atualmente em disputa.`,
  disputeAlreadyTaken: `⚠️ Esta disputa já foi assumida por outro administrador.`,
  disputeTakenSuccessAdmin: (orderId: string) =>
    `✅ Você assumiu a disputa da ordem \`${orderId}\`. Ambas as partes foram notificadas.\n\nQuando tiver uma decisão, execute:\n\`/settle ${orderId}\``,
  disputeTakenNotification: (
    adminHandle: string,
    code: string,
    orderId: string,
  ) =>
    `⚖️ *Disputa atribuída*\n\n` +
    `A disputa da ordem \`${orderId}\` foi assumida por *${adminHandle}*.\n\n` +
    `Seu código de verificação: \`${code}\`\n\n` +
    `⚠️ Nenhum administrador entrou em contato com você antes desta mensagem. Antes de compartilhar qualquer informação:\n` +
    `1️⃣ Verifique se o username corresponde ao exibido nesta mensagem.\n` +
    `2️⃣ Peça que ele informe seu código de verificação.\n` +
    `3️⃣ O código deve corresponder exatamente ao código acima.\n\n` +
    `O código, por si só, não concede nenhuma permissão ao administrador nem altera sua disputa.`,
  disputeTakenNotificationNoCode: (adminHandle: string, orderId: string) =>
    `⚖️ *Disputa atribuída*\n\n` +
    `A disputa da ordem \`${orderId}\` foi assumida por *${adminHandle}*.\n\n` +
    `⚠️ Nenhum administrador entrou em contato com você antes desta mensagem. Verifique se o username corresponde exatamente ao exibido acima antes de compartilhar qualquer informação com essa pessoa.`,
  adminOnlyAction: `❌ Somente um administrador autorizado pode executar esta ação.`,
  settleNotFoundOrNotInDispute: `❌ Esta ordem não existe ou não está em disputa.`,
  settleNotAssignedAdmin: `❌ Somente o administrador atribuído a esta disputa pode resolvê-la.`,
  settleStaleAction: `⚠️ Esta disputa já foi resolvida. Este botão não é mais válido.`,
  settlePrompt: (orderId: string, buyerHandle: string, sellerHandle: string) =>
    `⚖️ *Resolver disputa* \`${orderId}\`\n\n` +
    `👤 Comprador: ${buyerHandle}\n` +
    `👤 Vendedor: ${sellerHandle}\n\n` +
    `Selecione uma decisão:`,
  settleBtnBuyer: (buyerHandle: string) =>
    `✅ A favor do comprador (${buyerHandle})`,
  settleBtnSeller: (sellerHandle: string) =>
    `✅ A favor do vendedor (${sellerHandle})`,
  settleBtnRefund: `↩️ Cancelar ordem / Reembolsar vendedor`,
  settleResolvedAdmin: (orderId: string, resolution: string) =>
    `✅ Disputa \`${orderId}\` resolvida: *${resolution}*.\n\nAmbas as partes foram notificadas.`,
  settleBuyerWinsNotifyBuyer: (orderId: string) =>
    `⚖️ *Disputa resolvida a seu favor.*\n\nA ordem \`${orderId}\` foi resolvida a favor do comprador. Você já pode reivindicar seus fundos executando:\n\n\`/claim ${orderId}\``,
  settleBuyerWinsNotifyBuyerLightning: (orderId: string) =>
    `⚖️ *Disputa resolvida a seu favor.*\n\nA ordem \`${orderId}\` foi resolvida a favor do comprador. O pagamento será enviado automaticamente para sua fatura.`,
  settleBuyerWinsNotifySeller: (orderId: string) =>
    `⚖️ *Disputa resolvida.*\n\nA ordem \`${orderId}\` foi resolvida a favor do comprador. Os fundos do escrow serão liberados para o endereço dele.`,
  settleSellerWinsNotifySeller: (orderId: string) =>
    `⚖️ *Disputa resolvida a seu favor.*\n\nA ordem \`${orderId}\` foi resolvida a favor do vendedor. Você pode recuperar seus fundos executando:\n\n\`/claim ${orderId}\``,
  settleSellerWinsNotifySellerLightning: (orderId: string) =>
    `⚖️ *Disputa resolvida a seu favor.*\n\nA ordem \`${orderId}\` foi resolvida a favor do vendedor. Os fundos serão reembolsados automaticamente para sua carteira.`,
  settleSellerWinsNotifyBuyer: (orderId: string) =>
    `⚖️ *Disputa resolvida.*\n\nA ordem \`${orderId}\` foi resolvida a favor do vendedor. Os fundos do escrow serão devolvidos ao proprietário original.`,
  settleCancelledNotifyBuyer: (orderId: string) =>
    `↩️ *Disputa resolvida: ordem cancelada.*\n\nO administrador determinou o cancelamento da ordem \`${orderId}\`. Os fundos serão devolvidos ao vendedor.`,
  settleCancelledNotifySeller: (orderId: string) =>
    `↩️ *Disputa resolvida: ordem cancelada.*\n\nO administrador determinou o cancelamento da ordem \`${orderId}\`. Os fundos poderão ser reembolsados usando o comando \`/claim ${orderId}\`.`,
  settleCancelledNotifySellerLightning: (orderId: string) =>
    `↩️ *Disputa resolvida: ordem cancelada.*\n\nO administrador determinou o cancelamento da ordem \`${orderId}\`. Os fundos serão reembolsados automaticamente para sua carteira.`,
  settleResolutionBuyerLabel: "A favor do comprador",
  settleResolutionSellerLabel: "A favor do vendedor",
  settleResolutionRefundLabel: "Cancelar / Reembolsar o vendedor",

  // ─────────────────────────── Erros e Validações ───────────────────────────
  noOrdersFound: "❌ Nenhuma ordem criada por você foi encontrada.",
  orderNotFound: `❌ Ordem não encontrada.`,
  invalidOrderStatus: `❌ Você não pode realizar esta ação na etapa atual da ordem.`,
  waitForBuyerFiatSent: (orderId: string) =>
    "❌ Você precisa pedir ao comprador para marcar a ordem como paga usando `/fiatsent " +
    orderId +
    "`",
  onlyBuyer: `❌ Somente o comprador pode realizar esta ação.`,
  onlySeller: `❌ Somente o vendedor pode autorizar esta ação.`,
  unauthorizedAccess: `❌ Você não tem permissões para esta ordem.`,
  invalidPassword: (retryCommand: string) =>
    `❌ Senha incorreta. Tente novamente usando \`${retryCommand}\``,
  invalidAmountRange: (min: number, max: number) =>
    `❌ O valor é inválido. Deve ser um número entre *${min}* e *${max}*.\nTente novamente:`,
  invalidAmountRangeOrder:
    "❌ O valor mínimo não pode ser maior que o valor máximo.\nTente novamente:",
  fiatValueBelowMinimun: (fiatCode: string, minValue: number) =>
    `❌ O valor para ${fiatCode} deve ser de pelo menos ${minValue}. Tente novamente:`,
  fiatValueTooBig:
    "❌ O valor é grande demais para ser processado pelo sistema.",
  invalidRefundAddress:
    "❌ Este endereço de Bitcoin não é válido. Envie-o novamente:",
  invalidBuyerAddress:
    "❌ Este endereço de Bitcoin não é válido. Envie um endereço correto:",
  invalidBuyerInvoice:
    "❌ Esta fatura Lightning não é válida ou expirou. Envie uma fatura ou endereço Lightning válido:",
  invalidBuyerInvoiceAmount: (expectedSats: number, receivedSats: number) =>
    `❌ A fatura deve ser de exatamente *${expectedSats} sats*. A fatura enviada é de *${receivedSats} sats*.\nTente novamente:`,
  invalidLightningAddressAmount: (expectedSats: number) =>
    `❌ Este endereço Lightning não aceita exatamente *${expectedSats} sats*. Envie outra fatura ou endereço Lightning:`,
  maxOrdersReached: "❌ Você atingiu o limite de ordens criadas.",
  invalidFiatCode: "❌ O código FIAT não foi reconhecido. Tente novamente:",
  orderAlreadyRated: "❌ A contraparte já foi avaliada.",
  couldNotApplyMargin:
    "❌ Ocorreu um erro desconhecido ao aplicar a margem. Tente novamente.",
  couldNotFetchPrice:
    "❌ Ocorreu um erro desconhecido ao buscar o preço da moeda. Tente novamente:",
  priceApiErrorRepublish:
    "❌ *Erro de conexão ao calcular o preço.*\n\nO acordo foi cancelado e a ordem foi republicada automaticamente no canal. Por favor, tente novamente mais tarde.",
  makerTimeoutNotifyMaker: (orderId: string) =>
    `❌ *Ordem cancelada por inatividade*\n\nSua ordem \`${orderId}\` foi cancelada porque você não confirmou a solicitação a tempo.`,
  makerTimeoutNotifyTaker: (orderId: string) =>
    `❌ *Ordem cancelada*\n\nO criador da ordem \`${orderId}\` não respondeu a tempo. A ordem foi cancelada.`,
  takerTimeoutNotifyTaker: (orderId: string) =>
    `⏳ *Tempo esgotado*\n\nSeu tempo para concluir os detalhes da ordem \`${orderId}\` expirou. A ordem foi republicada no canal; se você ainda quiser continuar, precisará pegá-la novamente.`,
  alreadyHaveActiveOrder:
    "❌ Você já tem uma ordem em andamento. Você deve finalizá-la ou cancelá-la antes de aceitar outra.",
  invalidCustomFee:
    "❌ O valor deve ser igual ou maior que 1, menor que 500 e ter até 2 casas decimais.",
};
