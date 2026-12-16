import { readPositiveIntEnv } from "../utils/env.js";

/** Tiempo máximo para completar un pago Lightning (enrutado + envío). */
export const LIGHTNING_PAYMENT_TIMEOUT_MS = readPositiveIntEnv(
  "LIGHTNING_PAYMENT_TIMEOUT_MS",
  180_000,
);

export const TELEGRAM_HANDLER_TIMEOUT_MS = readPositiveIntEnv(
  "TELEGRAM_HANDLER_TIMEOUT_MS",
  LIGHTNING_PAYMENT_TIMEOUT_MS + 60_000,
);
