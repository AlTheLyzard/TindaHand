/** Total cash paid for a restock = per-piece cost × quantity (all integer centavos).
 *  Returns null when the unit cost or quantity is missing/invalid so the backend
 *  can fall back to the product's saved cost. */
export function restockTotalCentavos(unitCentavos: number | null, quantity: number): number | null {
  if (unitCentavos === null || !Number.isSafeInteger(unitCentavos) || unitCentavos <= 0) return null;
  if (!Number.isSafeInteger(quantity) || quantity < 1) return null;
  const total = unitCentavos * quantity;
  return Number.isSafeInteger(total) ? total : null;
}
