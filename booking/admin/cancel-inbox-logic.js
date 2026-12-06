// booking_386: Tarkista-näkymän peruutuspyynnöt (auto_fallback) ja myöhästyneet yritykset.
export const AUTO_FALLBACK_CODES = [
  'private_late_fee', 'moved_reservation', 'not_classified', 'unsupported_payment', 'online_refund_off',
  'partner_credit_unavailable', 'partner_credit_failed', 'gift_card_expired', 'payment_unallocated',
  'partial_refunds_disabled', 'order_invoiced', 'payment_in_progress', 'open_payment', 'refund_in_progress',
  'voucher_claim_in_progress', 'training', 'gift_card_sale_order', 'auto_failed', 'unknown', 'disabled', 'not_supported',
];

export function autoFallbackCode(row) {
  const raw = row?.auto_fallback ?? row?.payload?.auto_fallback ?? row?.payload?.auto_fallback_code ?? null;
  const s = raw == null || raw === '' ? '' : String(raw);
  return s || '';
}

export function openCancelRequests(list) {
  const rows = Array.isArray(list) ? list : Array.isArray(list?.requests) ? list.requests : [];
  return rows.filter((q) => (!q.kind || q.kind === 'cancel') && (q.status === 'open' || !q.status));
}

export function lateAttempts(list) {
  if (Array.isArray(list)) return list;
  if (Array.isArray(list?.late_attempts)) return list.late_attempts;
  if (Array.isArray(list?.late_cancel_attempts)) return list.late_cancel_attempts;
  return [];
}

export const CANCEL_TOO_LATE_TOPIC = 'cancel_too_late';
