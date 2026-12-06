// booking_386: valitse automaattiperuutuksen rahahyvitykset, jotka lähetin saa käsitellä. Ei kutsu maksupalvelua.
// Vain asiakkaan automaattiperuutuksen rivit (created_by tyhjä + syy "Asiakkaan peruutus verkossa%"). Henkilökunnan pyytämiin hyvityksiin ei koskaan kosketa.
// Käsiteltävät: status requested; sekä jumiin jääneet processing-rivit samoilla odotusajoilla kuin claim-funktioissa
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
  created_by?: string | number | null;
  reason?: string | null;
  provider_status?: string | null;
  updated_at?: string | null;
};

export function isAutoCustomerRefund(row: RefundRow | null | undefined, now: number = Date.now()): boolean {
  if (!row || !Number.isInteger(row.id) || row.id <= 0) return false;
  if (!REFUND_PROVIDERS.includes(row.provider as typeof REFUND_PROVIDERS[number])) return false;
  if (row.created_by != null && row.created_by !== "") return false;
  if (!String(row.reason || "").startsWith(AUTO_REASON_PREFIX)) return false;
  if (row.provider_status === "needs_review") return false;
  if (!row.status || row.status === "requested") return true;
  if (row.status !== "processing") return false;
  const age = now - Date.parse(String(row.updated_at || ""));
  if (!Number.isFinite(age)) return false;
  const wait = row.provider === "montonio" && row.provider_status === "awaiting_settlement" ? SETTLEMENT_RETRY_MS : PROCESSING_RETRY_MS;
  return age >= wait;
}

export function pickAutoRefunds(rows: RefundRow[] | null | undefined, now: number = Date.now()): RefundRow[] {
  return (rows || []).filter((r) => isAutoCustomerRefund(r, now)).sort((a, b) => a.id - b.id).slice(0, MAX_PER_RUN);
}
