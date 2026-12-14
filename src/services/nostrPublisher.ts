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

function readPositiveIntEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

function getPublishTimeoutMs(): number {
  return readPositiveIntEnv("NOSTR_PUBLISH_TIMEOUT_MS", 4_000);
}

function getPublishRetries(): number {
  return readPositiveIntEnv("NOSTR_PUBLISH_RETRIES", 2);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type RelayPublishResult = {
  relay: string;
  ok: boolean;
  reason?: unknown;
};

async function publishToRelays(
  event: ReturnType<typeof finalizeEvent>,
  relays: string[],
): Promise<RelayPublishResult[]> {
  const promises = pool.publish(relays, event, {
    maxWait: getPublishTimeoutMs(),
  });
  const settled = await Promise.allSettled(promises);

  return settled.map((result, index) => ({
    relay: relays[index]!,
    ok: result.status === "fulfilled",
    reason: result.status === "rejected" ? result.reason : undefined,
  }));
}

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

    const maxAttempts = getPublishRetries() + 1;
    const accepted = new Set<string>();
    let pending = [...relays];
    let lastFailures: RelayPublishResult[] = [];

    for (let attempt = 1; attempt <= maxAttempts && pending.length > 0; attempt++) {
      lastFailures = await publishToRelays(event, pending);
      for (const result of lastFailures) {
        if (result.ok) accepted.add(result.relay);
      }
      pending = lastFailures
        .filter((result) => !result.ok)
        .map((result) => result.relay);

      if (pending.length > 0 && attempt < maxAttempts) {
        await sleep(250 * 2 ** (attempt - 1));
      }
    }

    if (accepted.size === 0) {
      console.error(
        `[nostr] Ningún relay aceptó el evento de la orden ${order.id} tras ` +
          `${maxAttempts} intento(s): ${describeRelayFailures(lastFailures)}`,
      );
      return null;
    }

    if (pending.length > 0) {
      console.warn(
        `[nostr] Evento de la orden ${order.id} aceptado por ` +
          `${accepted.size}/${relays.length} relays; fallaron: ` +
          `${describeRelayFailures(lastFailures)}`,
      );
    }

    return event.id;
  } catch (error) {
    console.error(`[nostr] Error publicando la orden ${order.id}:`, error);
    return null;
  }
}

function describeRelayFailures(results: RelayPublishResult[]): string {
  return results
    .filter((result) => !result.ok)
    .map((result) => {
      const reason =
        result.reason instanceof Error
          ? result.reason.message
          : String(result.reason ?? "error");
      return `${result.relay} (${reason.slice(0, 120)})`;
    })
    .join(", ");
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
