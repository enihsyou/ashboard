import { priceDecimals } from "../securities/security-catalog.ts";

export const decimalNumber = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2, useGrouping: false });

export function formatEtfPrice(value: number | null | undefined) {
  return value?.toFixed(priceDecimals("etf")) ?? "—";
}

export function formatAmount(value: number | null) {
  return value === null ? "—" : `${decimalNumber.format(value / 1e8)} 亿`;
}

export function formatAmountChange(value: number | null) {
  if (value === null || value <= 0) return formatAmount(value);
  return `+${formatAmount(value)}`;
}
