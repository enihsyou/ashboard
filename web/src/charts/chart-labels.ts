import { priceDecimals } from "../securities/security-catalog.ts";

export function formatEtfPrice(value: number | null | undefined) {
  return value?.toFixed(priceDecimals("etf")) ?? "—";
}
