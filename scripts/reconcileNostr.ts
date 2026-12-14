import "dotenv/config";
import { SimplePool } from "nostr-tools";
import { db } from "../src/db/index.js";
import { orders } from "../src/db/schema.js";
import { getUser } from "../src/db/users.js";
import {
  NIP69_ORDER_KIND,
  getNostrPublisherIdentity,
  isNostrPublishingEnabled,
  publishOrderStatus,
  toNip69Status,
} from "../src/services/nostrPublisher.js";
import type { OrderRecord } from "../src/types.js";

/**
 * Reconcilia el estado NIP-69 publicado en Nostr con el estado real en la BD.
 *
 * Uso:
 *   npx tsx scripts/reconcileNostr.ts            # solo muestra diferencias
 *   npx tsx scripts/reconcileNostr.ts --publish  # republica los estados corregidos
 *
 * Los eventos kind 38383 son "addressable": el relay conserva el evento más
 * reciente por `d` (id de orden). Si una publicación se pierde (reinicio,
 * relay caído, etc.), la orden se queda con el estado anterior para siempre.
 * Este script detecta esos casos y reenvía el estado actual.
 */

const shouldPublish = process.argv.includes("--publish");

/**
 * `canceled` y `expired` son ambos estados terminales de NIP-69. Las órdenes
 * que expiraron antes de existir `OrderStatus.Expired` quedaron como CANCELLED
 * en la BD pero ya se publicaron como `expired`; no conviene reescribirlas.
 */
function isEquivalentTerminal(a: string, b: string): boolean {
  const terminal = new Set(["canceled", "expired"]);
  return terminal.has(a) && terminal.has(b);
}

function getRelays(): string[] {
  return (process.env.NOSTR_RELAYS ?? "")
    .split(",")
    .map((relay) => relay.trim())
    .filter((relay) => /^wss?:\/\//i.test(relay));
}

function tag(event: { tags: string[][] }, name: string): string {
  return event.tags.find((t) => t[0] === name)?.[1] ?? "";
}

async function main() {
  if (!isNostrPublishingEnabled()) {
    throw new Error("NOSTR_ENABLED no está activo.");
  }

  const identity = getNostrPublisherIdentity();
  if (!identity) {
    throw new Error("Falta NOSTR_PRIVATE_KEY válida.");
  }

  const relays = getRelays();
  if (relays.length === 0) {
    throw new Error("No hay NOSTR_RELAYS válidos.");
  }

  console.log(`📡 Pubkey: ${identity.hex}`);
  console.log(`🔌 Relays: ${relays.join(", ")}`);
  console.log(
    shouldPublish ? "⚠️  Modo PUBLICAR activo.\n" : "🔎 Modo dry-run (sin publicar).\n",
  );

  const pool = new SimplePool();
  const events = await pool.querySync(relays, {
    kinds: [NIP69_ORDER_KIND],
    authors: [identity.hex],
    limit: 1000,
  });
  pool.close(relays);

  // Addressable event: nos quedamos con el más reciente por `d`.
  const latestByOrder = new Map<string, (typeof events)[number]>();
  for (const event of events) {
    const orderId = tag(event, "d");
    if (!orderId) continue;
    const current = latestByOrder.get(orderId);
    if (!current || event.created_at > current.created_at) {
      latestByOrder.set(orderId, event);
    }
  }

  console.log(
    `Eventos: ${events.length} | órdenes distintas publicadas: ${latestByOrder.size}\n`,
  );

  const allOrders = (await db.select().from(orders)) as unknown as OrderRecord[];
  const mismatches: Array<{
    order: OrderRecord;
    published: string;
    expected: string;
  }> = [];

  for (const order of allOrders) {
    const event = latestByOrder.get(order.id);
    if (!event) continue; // sin evento previo: no hay nada que corregir

    const published = tag(event, "s");
    const expected = toNip69Status(order.status);
    if (published === expected) continue;
    if (isEquivalentTerminal(published, expected)) continue;

    mismatches.push({ order, published, expected });
  }

  if (mismatches.length === 0) {
    console.log("✅ Nostr coincide con la BD. Nada que corregir.");
    process.exit(0);
  }

  console.log(`⚠️  ${mismatches.length} orden(es) desincronizada(s):\n`);
  for (const { order, published, expected } of mismatches) {
    console.log(
      `${order.id} | BD=${order.status} | Nostr=${published} | esperado=${expected}`,
    );
  }
  console.log("");

  if (!shouldPublish) {
    console.log("Dry-run: no se publicó nada. Usa --publish para corregirlo.");
    process.exit(0);
  }

  let ok = 0;
  let failed = 0;
  for (const { order, expected } of mismatches) {
    const creator = await getUser(order.creatorId);
    if (!creator) {
      console.error(`❌ ${order.id}: creador ${order.creatorId} no encontrado.`);
      failed++;
      continue;
    }

    const eventId = await publishOrderStatus(
      order,
      creator,
      expected as ReturnType<typeof toNip69Status>,
    );
    if (eventId) {
      console.log(`✅ ${order.id} → ${expected} (evento ${eventId.slice(0, 12)})`);
      ok++;
    } else {
      console.error(`❌ ${order.id}: ningún relay aceptó el evento.`);
      failed++;
    }
  }

  console.log(`\nResumen: ${ok} publicada(s), ${failed} fallo(s).`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
