import { finalizeEvent, getPublicKey, nip19, SimplePool } from "nostr-tools";
import type { EventTemplate } from "nostr-tools/pure";
import { isMainnet } from "../core/bitcoin/network.js";
import {
  OrderStatus,
  SettlementMethodType,
  Strings,
} from "../shared/constants.js";
import type { OrderRecord, UserRecord } from "../types.js";

/** Kind definido por NIP-69 para eventos de órdenes P2P. */
export const NIP69_ORDER_KIND = 38383;

/** Estados de NIP-69. */
export type Nip69OrderStatus =
  | "pending"
  | "canceled"
  | "in-progress"
  | "success"
  | "expired";

const STATUS_MAP: Record<string, Nip69OrderStatus> = {
  [OrderStatus.Pending]: "pending",
  [OrderStatus.WaitingTakerConfirmation]: "in-progress",
  [OrderStatus.WaitingMakerConfirmation]: "in-progress",
  [OrderStatus.WaitingEscrow]: "in-progress",

  [OrderStatus.Unconfirmed]: "in-progress",
  [OrderStatus.Active]: "in-progress",
  [OrderStatus.CancelRequested]: "in-progress",
  [OrderStatus.FiatSent]: "in-progress",
  [OrderStatus.Releasable]: "in-progress",
  [OrderStatus.Refundable]: "in-progress",
  [OrderStatus.Dispute]: "in-progress",

  [OrderStatus.Completed]: "success",
  [OrderStatus.ExternallyCompleted]: "success",

  [OrderStatus.Cancelled]: "canceled",
  [OrderStatus.Refunded]: "canceled",
  [OrderStatus.ExternallyRefunded]: "canceled",
  [OrderStatus.Expired]: "expired"
};

const PENDING_EXPIRY_MS = 24 * 60 * 60 * 1000;

const pool = new SimplePool();
let warnedMissingConfig = false;

export function isNostrPublishingEnabled(): boolean {
  const value = process.env.NOSTR_ENABLED?.trim().toLowerCase();
  return value === "true" || value === "1";
}

export function getNostrPublisherIdentity(): {
  npub: string;
  hex: string;
} | null {
  if (!isNostrPublishingEnabled()) return null;

  const secretKey = getSecretKey();
  if (!secretKey) return null;

  const hex = getPublicKey(secretKey);
  return { npub: nip19.npubEncode(hex), hex };
}

export function toNip69Status(status: string): Nip69OrderStatus {
  return STATUS_MAP[status] ?? "canceled";
}

export function shouldPublishNip69Transition(
  fromStatuses: string[],
  toStatus: string,
): boolean {
  const target = toNip69Status(toStatus);
  return fromStatuses.every((status) => toNip69Status(status) !== target);
}

export function buildNip69OrderEvent(
  order: OrderRecord,
  creator: UserRecord,
  status: Nip69OrderStatus = toNip69Status(order.status),
): EventTemplate {
  const tags: string[][] = [
    ["d", order.id],
    ["k", order.type === "SELL" ? "sell" : "buy"],
    ["f", order.fiatCode],
    ["s", status],
    ["amt", String(order.amountSats ?? 0)],
    ["fa", order.amountFiat],
    ["pm", order.paymentMethod],
    ["premium", String(order.margin)],
    ["rating", buildRatingTag(creator)],
    ["network", isMainnet ? "mainnet" : "testnet"],
    [
      "layer",
      order.settlementMethod === SettlementMethodType.Lightning
        ? "lightning"
        : "onchain",
    ],
    [
      "expires_at",
      String(Math.floor((order.createdAt + PENDING_EXPIRY_MS) / 1000)),
    ],
    ["y", getPlatformTag()],
    ["z", "order"],
  ];

  const source = buildSourceTag(order);
  if (source) {
    tags.push(["source", source]);
  }

  // NIP-40: opcional. `expires_at` (NIP-69) indica cuándo caduca la orden;
  // `expiration` indica cuándo el relay puede borrar el evento.
  const expiration = buildExpirationTag();
  if (expiration) {
    tags.push(["expiration", expiration]);
  }

  return {
    kind: NIP69_ORDER_KIND,
    created_at: Math.floor(Date.now() / 1000),
    tags,
    content: "",
  };
}

export async function publishOrderStatus(
  order: OrderRecord,
  creator: UserRecord,
  status: Nip69OrderStatus = toNip69Status(order.status),
): Promise<string | null> {
  if (!isNostrPublishingEnabled()) return null;

  const secretKey = getSecretKey();
  const relays = getRelays();
  if (!secretKey || relays.length === 0) {
    warnMissingConfig();
    return null;
  }

  try {
    const event = finalizeEvent(
      buildNip69OrderEvent(order, creator, status),
      secretKey,
    );
    const results = await Promise.allSettled(
      pool.publish(relays, event, { maxWait: 10_000 }),
    );
    const accepted = results.filter(
      (result) => result.status === "fulfilled",
    ).length;

    if (accepted === 0) {
      console.error(
        `[nostr] Ningún relay aceptó el evento de la orden ${order.id}.`,
      );
      return null;
    }

    if (accepted < relays.length) {
      console.warn(
        `[nostr] Evento de la orden ${order.id} aceptado por ${accepted}/${relays.length} relays.`,
      );
    }

    return event.id;
  } catch (error) {
    console.error(`[nostr] Error publicando la orden ${order.id}:`, error);
    return null;
  }
}

export function closeNostrPublisher(): void {
  pool.close(getRelays());
}

function getPlatformTag(): string {
  return process.env.NOSTR_PLATFORM_TAG?.trim() || "abitp2p";
}

function getRelays(): string[] {
  return (process.env.NOSTR_RELAYS ?? "")
    .split(",")
    .map((relay) => relay.trim())
    .filter((relay) => /^wss?:\/\//i.test(relay));
}

function getSecretKey(): Uint8Array | null {
  const raw = process.env.NOSTR_PRIVATE_KEY?.trim();
  if (!raw) return null;

  if (raw.startsWith("nsec")) {
    try {
      const decoded = nip19.decode(raw);
      return decoded.type === "nsec" ? decoded.data : null;
    } catch {
      return null;
    }
  }

  if (!/^[0-9a-f]{64}$/i.test(raw)) return null;
  return Uint8Array.from(Buffer.from(raw, "hex"));
}

function buildRatingTag(creator: UserRecord): string {
  return JSON.stringify({
    total_reviews: creator.ratingCount,
    total_rating: Number((creator.rating ?? 0).toFixed(2)),
    max_rate: 5,
    min_rate: 1,
  });
}

function buildExpirationTag(): string | null {
  const days = Number(process.env.NOSTR_EVENT_RETENTION_DAYS);
  if (!Number.isFinite(days) || days <= 0) return null;
  return String(Math.floor(Date.now() / 1000 + days * 24 * 60 * 60));
}

function buildSourceTag(order: OrderRecord): string | null {
  if (!order.channelMessageId) return null;

  // https://t.me/abitp2pexchange/132
  const username = Strings.OrderChannelTag.replace(/^@/, "")
    .replace(/\\/g, "")
    .toLowerCase();
  if (!username) return null;

  return `https://t.me/${username}/${order.channelMessageId}`;
}

function warnMissingConfig(): void {
  if (warnedMissingConfig) return;
  warnedMissingConfig = true;
  console.warn(
    "[nostr] Publicación NIP-69 habilitada sin NOSTR_PRIVATE_KEY o NOSTR_RELAYS válidos; se omite.",
  );
}
