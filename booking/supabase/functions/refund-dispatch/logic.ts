// KOO-54 (alkup. booking_386): valitse lähetettävät verkkohyvitykset (Montonio / Visma Pay). Ei kutsu maksupalvelua.
// Käsittelee kaikki tuettujen verkkomaksupalvelujen requested-rivit (asiakkaan automaattiperuutus, botin svc_refund_payment
// ja henkilökunnan luomat hyvitykset) sekä jumiin jääneet processing-rivit samoilla odotusajoilla kuin claim-funktioissa
// (10 min; Montonio awaiting_settlement 12 h), jotta cron ei kysy samaa riviä turhan tiheästi.
export const AUTO_REASON_PREFIX = "Asiakkaan peruutus verkossa";
export const REFUND_PROVIDERS = ["montonio", "visma_pay"] as const;
export const MAX_PER_RUN = 10;
const PROCESSING_RETRY_MS = 10 * 60 * 1000;
const SETTLEMENT_RETRY_MS = 12 * 60 * 60 * 1000;

export type RefundRow = {
  id: number;
  status?: string;
  provider?: string;
  provider_refund_id?: string | null;
  created_by?: string | number | null;
  reason?: string | null;
  provider_status?: string | null;
  updated_at?: string | null;
};

function hasProviderRefundId(row: RefundRow): boolean {
  return row.provider_refund_id != null && String(row.provider_refund_id).trim() !== "";
}

export function isDispatchableRefund(row: RefundRow | null | undefined, now: number = Date.now()): boolean {
  if (!row || !Number.isInteger(row.id) || row.id <= 0) return false;
  if (!REFUND_PROVIDERS.includes(row.provider as typeof REFUND_PROVIDERS[number])) return false;
  if (row.provider_status === "needs_review") return false;
  if (!row.status || row.status === "requested") {
    return !hasProviderRefundId(row);
  }
  if (row.status !== "processing") return false;
  // Montonio-hyvitys, jolla on jo provider_refund_id, on lähetetty ja odottaa webhook-vahvistusta.
  // Ei varata sitä uudelleen 10 min välein, ettei updated_at nollaudu ja piilota jumiutumista.
  if (row.provider === "montonio" && hasProviderRefundId(row)) return false;
  const age = now - Date.parse(String(row.updated_at || ""));
  if (!Number.isFinite(age)) return false;
  const wait = row.provider === "montonio" && row.provider_status === "awaiting_settlement" ? SETTLEMENT_RETRY_MS : PROCESSING_RETRY_MS;
  return age >= wait;
}

export function pickDispatchableRefunds(rows: RefundRow[] | null | undefined, now: number = Date.now()): RefundRow[] {
  return (rows || []).filter((r) => isDispatchableRefund(r, now)).sort((a, b) => a.id - b.id).slice(0, MAX_PER_RUN);
}

// Taaksepäin yhteensopivat aliakset
export const isAutoCustomerRefund = isDispatchableRefund;
export const pickAutoRefunds = pickDispatchableRefunds;
