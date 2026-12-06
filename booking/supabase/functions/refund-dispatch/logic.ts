// booking_386: valitse automaattiperuutuksen jonottavat rahahyvitykset. Ei kutsu maksupalvelua.
export const AUTO_REASON_PREFIX = "Asiakkaan peruutus verkossa";
export const REFUND_PROVIDERS = ["montonio", "visma_pay"] as const;

export type RefundRow = {
  id: number;
  status?: string;
  provider?: string;
  created_by?: string | number | null;
  reason?: string | null;
};

export function isAutoCustomerRefund(row: RefundRow | null | undefined): boolean {
  if (!row || !Number.isInteger(row.id) || row.id <= 0) return false;
  if (row.status && row.status !== "requested") return false;
  if (!REFUND_PROVIDERS.includes(row.provider as typeof REFUND_PROVIDERS[number])) return false;
  if (row.created_by != null && row.created_by !== "") return false;
  return String(row.reason || "").startsWith(AUTO_REASON_PREFIX);
}

export function pickAutoRefunds(rows: RefundRow[] | null | undefined): RefundRow[] {
  return (rows || []).filter(isAutoCustomerRefund);
}
