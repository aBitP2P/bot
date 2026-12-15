import { createHodlInvoice, decodePaymentRequest } from "lightning";
import { lnd } from "./client.js";
import type { OrderRecord } from "../../types.js";
import { getOrder, setHodlInvoiceData } from "../../db/orders.js";
import { getSellerDepositSats } from "../../config/fees.js";
import { createHash, randomBytes } from "crypto";
import { encryptData } from "../../utils/crypto.js";
import { isIP } from "node:net";
import axios from "axios";
import { useAgent } from "request-filtering-agent";

/**
 * Por defecto, un hold invoice de LND hereda una expiración corta y un CLTV
 * final pequeño. Si el vendedor tarda en liberar, el HTLC entrante expira y los
 * sats vuelven al vendedor. Se fijan explícitamente un horizonte amplio para
 * dar tiempo a que el comprador pague el fiat y el vendedor libere.
 *
 * IMPORTANTE: `cltv_delta` es el límite real del HTLC retenido. Los canales
 * entrantes deben soportar ese delta; si no, el pago puede fallar al enrutarse.
 * Ambos valores son configurables para poder ajustarlos a la política del nodo.
 */
const DEFAULT_HOLD_INVOICE_EXPIRY_HOURS = 47;
const DEFAULT_HOLD_INVOICE_CLTV_DELTA = 282; // ~47h con bloques de 10 min

function readPositiveIntEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

export const createHodlInvoiceForOrder = async (
  orderQ: string | OrderRecord,
) => {
  let order;
  if (typeof orderQ === "string") {
    order = await getOrder(orderQ);
    if (!order) throw new Error("Orden no encontrada");
  } else order = orderQ;

  const sats = getSellerDepositSats(order.amountSats);
  const preimage = randomBytes(32);
  const id = createHash("sha256").update(preimage).digest("hex");

  const expiryHours = readPositiveIntEnv(
    "HOLD_INVOICE_EXPIRY_HOURS",
    DEFAULT_HOLD_INVOICE_EXPIRY_HOURS,
  );
  const cltvDelta = readPositiveIntEnv(
    "HOLD_INVOICE_CLTV_DELTA",
    DEFAULT_HOLD_INVOICE_CLTV_DELTA,
  );

  const invoice = await createHodlInvoice({
    id,
    tokens: sats,
    description: `Funds held in escrow for order #${order.id}. Not transferred until payment is confirmed. Refunded if the order is canceled.`,
    expires_at: new Date(Date.now() + expiryHours * 60 * 60 * 1000).toISOString(),
    cltv_delta: cltvDelta,
    lnd: lnd,
  });

  const wasSuccess = await setHodlInvoiceData(order.id, {
    holdInvoiceHash: id,
    holdInvoiceRequest: invoice.request,
    holdInvoicePreimageEncrypted: await encryptData(preimage.toString("hex"), process.env.PREIMAGE_KEY!)
  });

  if (!wasSuccess) throw new Error("Hold invoice no establecida, el estado de la orden es inválida.")

  return invoice;
};

/**
 * Decodifica y valida una factura BOLT11 de cobro.
 * Devuelve `null` si el formato es inválido o si la factura ya expiró.
 */
export const decodeLightningInvoice = async (request: string) => {
  try {
    const invoice = await decodePaymentRequest({ lnd, request });
    const expiresAt = Date.parse(invoice.expires_at);

    if (Number.isFinite(expiresAt) && expiresAt < Date.now()) return null;

    return invoice;
  } catch {
    return null;
  }
};

export type LightningPayoutValidation =
  | { ok: true; value: string }
  | {
      ok: false;
      reason: "invalid" | "amount" | "address-amount";
      expectedSats?: number;
      receivedSats?: number;
    };

const LIGHTNING_ADDRESS_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type LightningAddressInvoice =
  | { ok: true; request: string }
  | { ok: false; reason: "invalid" | "address-amount"; expectedSats?: number };

/**
 * Resuelve una dirección Lightning (LNURL-pay) a una factura BOLT11 fresca por
 * el monto exacto. Las facturas de una dirección expiran, por lo que hay que
 * volver a resolverlas en el momento de pagar.
 */
/**
 * Defensa SSRF para el fetch de LNURL/LNAddress: el dominio y el `callback`
 * los controla el usuario/servidor remoto, así que nunca se puede pedir
 * directamente una URL arbitraria. Se exige:
 * - dominio como hostname público (sin literales IP, sin `localhost`/`.local`),
 * - agente que valida la IP real de la conexión tras el DNS lookup y bloquea
 *   loopback, privadas, link-local, CGNAT,
 *   multicast y reservadas, incluyendo IPv6 especiales (DNS rebinding-safe),
 * - `callback` por **HTTPS** y en el **mismo host** que el dominio LNURL,
 * - sin redirecciones (un redirect podría saltar a un host interno).
 */
const PUBLIC_HOSTNAME_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

const MAX_LNURL_RESPONSE_BYTES = 1024 * 1024;

function isAllowedHostname(hostname: string): boolean {
  if (!hostname || isIP(hostname) !== 0) return false;
  const normalized = hostname.toLowerCase().replace(/\.$/, "");
  if (normalized === "localhost" || normalized.endsWith(".localhost") || normalized.endsWith(".local")) return false;
  return PUBLIC_HOSTNAME_REGEX.test(normalized);
}

type SafeFetchResponse = {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
};

async function safeFetch(url: URL): Promise<SafeFetchResponse> {
  if (url.protocol !== "https:") throw new Error("URL no HTTPS");
  if (url.username || url.password) throw new Error("URL con credenciales");
  if (!isAllowedHostname(url.hostname)) throw new Error("Host no permitido");

  const agent = useAgent(url.toString());
  const response = await axios.get(url.toString(), {
    adapter: "http",
    httpAgent: agent,
    httpsAgent: agent,
    proxy: false,
    maxRedirects: 0,
    timeout: 10_000,
    maxContentLength: MAX_LNURL_RESPONSE_BYTES,
    maxBodyLength: MAX_LNURL_RESPONSE_BYTES,
    responseType: "json",
    validateStatus: () => true,
  });

  return {
    ok: response.status >= 200 && response.status < 300,
    status: response.status,
    json: async () => response.data,
  };
}

async function fetchLightningAddressInvoice(
  address: string,
  expectedSats: number,
): Promise<LightningAddressInvoice> {
  const [username, domain] = address.split("@");

  if (!username || !domain) return { ok: false, reason: "invalid" };
  if (!isAllowedHostname(domain)) return { ok: false, reason: "invalid" };

  try {
    const response = await safeFetch(
      new URL(`https://${domain}/.well-known/lnurlp/${encodeURIComponent(username)}`),
    );

    if (!response.ok) return { ok: false, reason: "invalid" };

    const data = (await response.json()) as {
      tag?: string;
      callback?: string;
      minSendable?: number;
      maxSendable?: number;
    };

    if (data.tag !== "payRequest" || typeof data.callback !== "string" || !data.callback) {
      return { ok: false, reason: "invalid" };
    }
    // El callback debe vivir en el mismo host público del dominio LNURL.
    let callbackUrl: URL;
    try {
      callbackUrl = new URL(data.callback);
    } catch {
      return { ok: false, reason: "invalid" };
    }
    if (
      callbackUrl.protocol !== "https:" ||
      callbackUrl.username ||
      callbackUrl.password ||
      callbackUrl.hostname.toLowerCase() !== domain.toLowerCase().replace(/\.$/, "")
    ) {
      return { ok: false, reason: "invalid" };
    }

    const amountMsats = expectedSats * 1000;
    if (
      (typeof data.minSendable === "number" && amountMsats < data.minSendable) ||
      (typeof data.maxSendable === "number" && amountMsats > data.maxSendable)
    ) {
      return { ok: false, reason: "address-amount", expectedSats };
    }

    callbackUrl.searchParams.set("amount", String(amountMsats));

    const callbackResponse = await safeFetch(callbackUrl);
    if (!callbackResponse.ok) {
      return { ok: false, reason: "address-amount", expectedSats };
    }

    const callbackData = (await callbackResponse.json()) as { pr?: string };
    if (!callbackData.pr) {
      return { ok: false, reason: "address-amount", expectedSats };
    }

    const invoice = await decodeLightningInvoice(callbackData.pr);
    if (!invoice || BigInt(invoice.mtokens || "0") !== BigInt(amountMsats)) {
      return { ok: false, reason: "address-amount", expectedSats };
    }

    return { ok: true, request: callbackData.pr };
  } catch {
    return { ok: false, reason: "invalid" };
  }
}

async function validateLightningAddress(
  address: string,
  expectedSats: number,
): Promise<LightningPayoutValidation> {
  const result = await fetchLightningAddressInvoice(address, expectedSats);
  if (!result.ok) return result;
  return { ok: true, value: address };
}

/**
 * Valida el destino de cobro Lightning: factura BOLT11 o dirección Lightning.
 * Para facturas exige que el monto sea exactamente `expectedSats`.
 */
export const validateLightningPayout = async (
  input: string,
  expectedSats: number,
): Promise<LightningPayoutValidation> => {
  const value = input.trim();

  if (LIGHTNING_ADDRESS_REGEX.test(value)) {
    return validateLightningAddress(value, expectedSats);
  }

  const invoice = await decodeLightningInvoice(value);
  if (!invoice) return { ok: false, reason: "invalid" };

  const mtokens = BigInt(invoice.mtokens || "0");
  const expectedMtokens = BigInt(expectedSats) * 1000n;

  if (mtokens !== expectedMtokens) {
    return {
      ok: false,
      reason: "amount",
      expectedSats,
      receivedSats: Number(mtokens / 1000n),
    };
  }

  return { ok: true, value };
};

/**
 * Devuelve una BOLT11 lista para pagar por exactamente `expectedSats`.
 * Si el destino es una dirección Lightning, pide una factura nueva al LNURL
 * (la validada al recibirla puede haber expirado).
 * Devuelve `null` si el destino no es válido o el monto no coincide.
 */
export const resolvePayoutRequest = async (
  input: string,
  expectedSats: number,
): Promise<string | null> => {
  const value = input.trim();

  if (LIGHTNING_ADDRESS_REGEX.test(value)) {
    const result = await fetchLightningAddressInvoice(value, expectedSats);
    return result.ok ? result.request : null;
  }

  const invoice = await decodeLightningInvoice(value);
  if (!invoice) return null;

  const mtokens = BigInt(invoice.mtokens || "0");
  const expectedMtokens = BigInt(expectedSats) * 1000n;
  if (mtokens !== expectedMtokens) return null;

  return value;
};
