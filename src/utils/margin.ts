/** Margen mínimo y máximo permitido, en porcentaje sobre el precio de mercado. */
export const MIN_MARGIN_PERCENT = -15;
export const MAX_MARGIN_PERCENT = 15;

/** Indica si un margen está dentro del rango permitido. */
export function isValidMarginPercent(value: number): boolean {
  return (
    Number.isFinite(value) &&
    value >= MIN_MARGIN_PERCENT &&
    value <= MAX_MARGIN_PERCENT
  );
}

/**
 * Convierte la entrada del usuario en un margen válido.
 * Acepta comas o puntos decimales, signo opcional y un `%` al final.
 * Devuelve `null` si el formato o el rango no son válidos.
 */
export function parseCustomMargin(input: string): number | null {
  const normalized = input.trim().replace(/%$/, "").replace(",", ".");

  // Hasta 2 decimales, con signo opcional.
  if (!/^[+-]?\d+(\.\d{1,2})?$/.test(normalized)) return null;

  const value = Number(normalized);
  if (!isValidMarginPercent(value)) return null;

  return value === 0 ? 0 : value;
}
