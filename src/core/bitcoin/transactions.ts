import * as bitcoin from "bitcoinjs-lib";
import { network, fetchMempool } from "./network.js";
import { deriveBotEscrowKeypair, deriveUserChildKeypair, getBotMultisigXpub } from "./wallet.js";
import {
  getLiveMinerFee,
  getNextDerivationIndex,
  getBotFeeAddress,
} from "./fees.js";
import type { OrderRecord } from "../../types.js";
import { getBuyerNetSats, getPartyFeeSats, getSellerDepositSats } from "../../config/fees.js";
import { getParties } from "../../utils/order.js";
import { MAX_ESCROW_UTXOS, OrderStatus, REQUIRED_CONFIRMATIONS } from "../../shared/constants.js";
import * as ecc from "tiny-secp256k1"
import BIP32Factory from "bip32";
import { getUser } from "../../db/users.js";
import { getOrder, tryConditionalUpdate } from "../../db/orders.js";
import { isNull } from "drizzle-orm";
import { orders } from "../../db/schema.js";

export const DUST_LIMIT = 546;
const bip32 = BIP32Factory(ecc);

type MempoolUtxo = {
  txid: string;
  vout: number;
  status: {
    confirmed: boolean;
    block_height?: number;
    block_hash?: string;
    block_time?: number;
  };
  value: number;
};

export async function getEscrowUtxos(utxos: MempoolUtxo[], minimumSats: number, currentHeight?: number) {
  const height = currentHeight ?? (await getBlockHeight());
  if (!height) throw new Error("No se pudo obtener la altura actual del último bloque.")

  const sorted = [...utxos].sort((a, b) => b.value - a.value);
  const valid: MempoolUtxo[] = [];
  const pending: MempoolUtxo[] = [];
  let accumulatedSats = 0;

  for (const utxo of sorted) {
    const confs = utxo.status?.confirmed && utxo.status.block_height
      ? height - utxo.status.block_height + 1
      : 0;

    if (confs < REQUIRED_CONFIRMATIONS) {
      pending.push(utxo);
      continue;
    }

    if (valid.length >= MAX_ESCROW_UTXOS || accumulatedSats >= minimumSats) {
      continue;
    }

    valid.push(utxo);
    accumulatedSats += utxo.value;
  }

  const detected: MempoolUtxo[] = [];
  let detectedSats = 0;
  for (const utxo of sorted) {
    if (detected.length >= MAX_ESCROW_UTXOS || detectedSats >= minimumSats) {
      break;
    }
    detected.push(utxo);
    detectedSats += utxo.value;
  }

  return { valid, pending, detected, detectedSats };
}

async function buildBasePsbt(order: OrderRecord) {
  if (order.escrowIndex === null || order.escrowIndex === undefined) {
    throw new Error("La orden no tiene un índice de derivación de escrow asignado.");
  }

  const escrowBotKeypair = deriveBotEscrowKeypair(order.escrowIndex);

  const utxosRes = await fetchMempool(`address/${order.escrowAddress}/utxo`);
  const utxos = (await utxosRes.json()) as MempoolUtxo[];
  if (!utxos || utxos.length === 0)
    throw new Error("No hay fondos en el Escrow.");

  const { buyerId, sellerId } = getParties(order);

  const [buyer, seller] = await Promise.all([getUser(buyerId!), getUser(sellerId!)]);

  const coinType = network === bitcoin.networks.bitcoin ? "0'" : "1'";
  const fullPath = `m/84'/${coinType}/0'/0/${order.escrowIndex}/0/0`;

  const bip32Derivation: {
    masterFingerprint: Uint8Array;
    pubkey: Uint8Array;
    path: string;
  }[] = [];

  if (order.buyerXpub && buyer?.fingerprint) {
    const buyerChild = bip32
      .fromBase58(order.buyerXpub, network)
      .derive(0)
      .derive(order.escrowIndex)
      .derive(0)
      .derive(0);

    bip32Derivation.push({
      masterFingerprint: Uint8Array.from(Buffer.from(buyer.fingerprint, "hex")),
      pubkey: buyerChild.publicKey,
      path: fullPath,
    });
  }

  if (order.sellerXpub && seller?.fingerprint) {
    const sellerChild = bip32
      .fromBase58(order.sellerXpub, network)
      .derive(0)
      .derive(order.escrowIndex)
      .derive(0)
      .derive(0);

    bip32Derivation.push({
      masterFingerprint: Uint8Array.from(Buffer.from(seller.fingerprint, "hex")),
      pubkey: sellerChild.publicKey,
      path: fullPath,
    });
  }

  const botMeta = getBotMultisigXpub();
  bip32Derivation.push({
    masterFingerprint: Uint8Array.from(Buffer.from(botMeta.fingerprint, "hex")),
    pubkey: Uint8Array.from(escrowBotKeypair.publicKey),
    path: fullPath,
  });

  const psbt = new bitcoin.Psbt({ network });
  const witnessScript = Uint8Array.from(
    Buffer.from(order.witnessScript!, "hex"),
  );
  const p2wsh = bitcoin.payments.p2wsh({
    redeem: { output: witnessScript, network },
    network,
  });

  const minimumSats = getSellerDepositSats(order.amountSats);
  const selectedUtxos = order.status === OrderStatus.Releasable
    ? (await getEscrowUtxos(utxos, minimumSats)).valid
    : utxos;

  let totalInput = 0;
  for (const utxo of selectedUtxos) {
    psbt.addInput({
      hash: utxo.txid,
      index: utxo.vout,
      witnessUtxo: { script: p2wsh.output!, value: BigInt(utxo.value) },
      witnessScript: witnessScript,
      ...(bip32Derivation.length > 0 ? { bip32Derivation } : {}),
    });
    totalInput += utxo.value;
  }

  if (order.status === OrderStatus.Releasable && totalInput < minimumSats) {
    throw new Error("No existen fondos suficientes en el escrow para cubrir el PSBT base.");
  }

  return {
    psbt,
    totalInput,
    escrowBotKeypair,
    utxosCount: selectedUtxos.length,
  };
}

async function getBlockHeight() {
  const tipRes = await fetchMempool("blocks/tip/height", {
    cache: "no-store",
  });
  if (!tipRes.ok) return null;
  return parseInt(await tipRes.text(), 10);
}

export async function checkEscrowFunding(
  address: string,
  minimumSats: number,
  currentHeight?: number,
): Promise<{ totalFundedSats: number, confirmed: boolean, utxoCount: number, pendingUtxos: number, detectedSats: number, totalUtxoCount: number, totalUtxoSats: number } | null> {
  try {
    let height = currentHeight || null;
    if (!height) height = await getBlockHeight();
    if (!height) return null;

    const res = await fetchMempool(`address/${address}/utxo`, {
      cache: "no-store",
    });
    if (!res.ok) return null;
    const utxos = (await res.json()) as MempoolUtxo[];

    if (utxos.length === 0) {
      return { totalFundedSats: 0, confirmed: false, utxoCount: 0, pendingUtxos: 0, detectedSats: 0, totalUtxoCount: 0, totalUtxoSats: 0 };
    }

    const { valid, pending, detectedSats } = await getEscrowUtxos(
      utxos,
      minimumSats,
      height,
    );
    const totalFundedSats = valid.reduce(
      (acc, utxo) => acc + utxo.value,
      0,
    );
    const totalUtxoSats = utxos.reduce(
      (acc, utxo) => acc + utxo.value,
      0,
    );

    return {
      totalFundedSats,
      confirmed: totalFundedSats >= minimumSats,
      utxoCount: valid.length,
      pendingUtxos: pending.length,
      detectedSats,
      totalUtxoCount: utxos.length,
      totalUtxoSats,
    };
  } catch (error) {
    return null;
  }
}

export async function buildReleasePsbt(
  order: OrderRecord,
  feeRate?: number | null,
): Promise<{ psbt: bitcoin.Psbt; escrowBotKeypair: ReturnType<typeof deriveBotEscrowKeypair> }> {
  const { escrowBotKeypair, psbt, totalInput, utxosCount } =
    await buildBasePsbt(order);

  const baseSats = order.amountSats;
  const buyerFee = getPartyFeeSats(baseSats);

  const botOutputEstimate = totalInput - baseSats + buyerFee;
  const outputCount = botOutputEstimate >= DUST_LIMIT ? 2 : 1;

  const { satsAmount: minerFee } = await getLiveMinerFee({
    escrowAddress: null,
    outputCount,
    customUtxosCount: utxosCount,
    customFeeRate: feeRate ?? null,
  });

  const buyerOutput = getBuyerNetSats(baseSats, minerFee);
  if (buyerOutput < DUST_LIMIT)
    throw new Error(
      `Fondos insuficientes tras comisiones (Neto: ${buyerOutput} sats). Por favor, espere a que baje la congestión de la red.`,
    );

  const botOutput = totalInput - buyerOutput - minerFee;
  const hasFeeOutput = botOutput >= DUST_LIMIT;
  let feeIndex = order.feeIndex;
  if (hasFeeOutput && feeIndex === null) {
    const indexCandidate = await getNextDerivationIndex("fee_derivation_index");
    const didReserve = await tryConditionalUpdate(
      order.id,
      isNull(orders.feeIndex),
      { feeIndex: indexCandidate }
    );
    if (didReserve) feeIndex = indexCandidate;
    else feeIndex = (await getOrder(order.id))?.feeIndex ?? null;
  }
  if (hasFeeOutput && feeIndex !== null) {
    psbt.addOutput({ address: order.buyerAddress!, value: BigInt(buyerOutput) });
    psbt.addOutput({
      address: getBotFeeAddress(feeIndex),
      value: BigInt(botOutput),
    });
  } else {
    psbt.addOutput({
      address: order.buyerAddress!,
      value: BigInt(buyerOutput + Math.max(0, botOutput)),
    });
  }

  return { psbt, escrowBotKeypair };
}

export function broadcastReleaseTx(
  order: OrderRecord,
  signerCredential: { mnemonic?: string },
  feeRate?: number | null,
): Promise<string> {
  return signAndBroadcast(buildReleasePsbt, order, signerCredential, feeRate);
}

export async function buildRefundPsbt(
  order: OrderRecord,
  feeRate?: number | null,
): Promise<{ psbt: bitcoin.Psbt; escrowBotKeypair: ReturnType<typeof deriveBotEscrowKeypair> }> {
  const { psbt, totalInput, escrowBotKeypair, utxosCount } =
    await buildBasePsbt(order);

  const { satsAmount: minerFee } = await getLiveMinerFee({
    escrowAddress: null,
    outputCount: 1,
    customUtxosCount: utxosCount,
    customFeeRate: feeRate ?? null,
  });

  const refundOutput = totalInput - minerFee;
  if (refundOutput < DUST_LIMIT)
    throw new Error("La comisión minera supera el monto disponible en el Escrow.");

  psbt.addOutput({ address: order.refundAddress!, value: BigInt(refundOutput) });
  return { psbt, escrowBotKeypair };
}

export function broadcastRefundTx(
  order: OrderRecord,
  signerCredential: { mnemonic?: string },
  feeRate?: number | null,
): Promise<string> {
  return signAndBroadcast(buildRefundPsbt, order, signerCredential, feeRate);
}

async function signAndBroadcast(
  buildPsbt: typeof buildReleasePsbt,
  order: OrderRecord,
  signerCredential: { mnemonic?: string },
  feeRate?: number | null,
): Promise<string> {
  const { psbt, escrowBotKeypair } = await buildPsbt(order, feeRate);
  const userKeypair = deriveUserChildKeypair(signerCredential.mnemonic!, order.escrowIndex!);

  psbt.signAllInputs(userKeypair);
  psbt.signAllInputs(escrowBotKeypair);
  psbt.finalizeAllInputs();

  return executeBroadcast(psbt.extractTransaction().toHex());
}

async function executeBroadcast(txHex: string): Promise<string> {
  const res = await fetchMempool("/tx", {
    method: "POST",
    body: txHex,
  });
  if (!res.ok) throw new Error(`Broadcast falló: ${await res.text()}`);
  return await res.text();
}

export async function findSpendingTxid(
  escrowAddress: string,
): Promise<string | null> {
  try {
    const res = await fetchMempool(`address/${escrowAddress}/txs`, {
      cache: "no-store",
    });
    if (!res.ok) return null;
    const txs = await res.json();

    const spendingTx = txs.find((tx: any) =>
      tx.vin?.some(
        (input: any) =>
          input.prevout?.scriptpubkey_address === escrowAddress,
      ),
    );

    return spendingTx?.txid ?? null;
  } catch {
    return null;
  }
}