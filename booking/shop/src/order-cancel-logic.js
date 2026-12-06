// booking_386: tilaussivun automaattiperuutuksen esikatselu ja hyvitystekstit (ei DOM-riippuvuutta).
// public_cancel_preview.mode: auto | request | too_late | closed | request_exists.
// Puuttuva esikatselu (vanha backend / notReady) → legacy (nykyinen can_request_cancel -polku).

export const AUTO_CANCEL_MODES = ['auto', 'request', 'too_late', 'closed', 'request_exists'];

export function normCancelPreview(r) {
  if (!r || r.notReady) return r?.notReady ? { ok: false, notReady: true } : null;
  if (r.ok === false) return r;
  if (r.ok !== true || !AUTO_CANCEL_MODES.includes(r.mode)) return null;
  const refunds = r.mode === 'auto' && r.refunds && typeof r.refunds === 'object' ? r.refunds : null;
  return {
    ok: true,
    mode: r.mode,
    deadline: r.deadline ?? null,
    hours_before: r.hours_before ?? null,
    reason: r.reason ?? null,
    refunds: refunds && {
      money_total: num(refunds.money_total),
      gift_total: num(refunds.gift_total),
      partner_total: num(refunds.partner_total),
      gift: Array.isArray(refunds.gift) ? refunds.gift.map(normGift) : [],
      partner: Array.isArray(refunds.partner) ? refunds.partner.map(normPartner) : [],
    },
  };
}

export function cancelViewMode(preview, order) {
  if (order?.cancel_request) return 'request_exists';
  if (preview?.ok && AUTO_CANCEL_MODES.includes(preview.mode)) return preview.mode;
  return 'legacy';
}

/** Yhteenveto vahvistusdialogiin ja onnistumisnäkymään. Palat erotetaan pilkulla. */
export function refundSummaryParts(refunds, t, { money, date } = {}) {
  const fmt = money || defaultMoney;
  const day = date || defaultDate;
  const r = refunds || {};
  const parts = [];
  const moneyAmt = num(r.money_total ?? r.money_pending);
  if (moneyAmt > 0) parts.push(fill(t.cancelAutoMoney, { amount: fmt(moneyAmt) }));
  const gifts = Array.isArray(r.gift) ? r.gift : [];
  if (gifts.length) {
    for (const g of gifts) {
      const amt = num(g.amount);
      if (amt <= 0) continue;
      const vars = { amount: fmt(amt), code: last4(g), date: g.valid_to ? day(g.valid_to) : '' };
      parts.push(vars.date ? fill(t.cancelAutoGift, vars) : fill(t.cancelAutoGiftPlain || t.cancelAutoGift, vars).replace(/\s*\([^)]*\{date\}[^)]*\)\s*$/, '').replace(/\s*\{date\}\s*$/, '').trim());
    }
  } else if (num(r.gift_total) > 0) {
    parts.push(fill(t.cancelAutoGiftTotal || t.cancelAutoMoney, { amount: fmt(r.gift_total) }));
  }
  const partners = Array.isArray(r.partner) ? r.partner : [];
  if (partners.length) {
    for (const p of partners) {
      const amt = num(p.amount);
      if (amt <= 0) continue;
      const vars = { amount: fmt(amt), code: last4(p), date: p.valid_to ? day(p.valid_to) : '', source: p.source || '' };
      const key = vars.date ? (p.source ? 'cancelAutoPartnerSource' : 'cancelAutoPartner') : (p.source ? 'cancelAutoPartnerSourcePlain' : 'cancelAutoPartnerPlain');
      parts.push(fill(t[key] || t.cancelAutoPartner || t.cancelAutoPartnerPlain, vars));
    }
  } else if (num(r.partner_total) > 0) {
    parts.push(fill(t.cancelAutoPartnerPlain || t.cancelAutoPartner, { amount: fmt(r.partner_total), date: '', source: '' }));
  }
  return parts.filter(Boolean);
}

export function refundConfirmText(refunds, t, fmt) {
  const parts = refundSummaryParts(refunds, t, fmt);
  const summary = parts.join(', ');
  return fill(t.cancelAutoConfirm, { summary });
}

export function refundSuccessLines(refunds, t, fmt) {
  const lines = [];
  if (t.cancelAutoDone) lines.push(t.cancelAutoDone);
  const parts = refundSummaryParts(refunds, t, fmt);
  if (parts.length) lines.push(parts.join(' '));
  const moneyAmt = num(refunds?.money_total ?? refunds?.money_pending);
  if (moneyAmt > 0 && t.cancelAutoMoneyPending) lines.push(t.cancelAutoMoneyPending);
  if (t.cancelAutoEmail) lines.push(t.cancelAutoEmail);
  return lines;
}

export function isAutoCancelResult(r) {
  return !!(r && r.ok === true && r.auto === true);
}

const num = (v) => { const n = +v; return Number.isFinite(n) ? n : 0; };
const last4 = (x) => String(x?.code_last4 || x?.code_masked || '').replace(/^…/, '').replace(/^\.\.\./, '').slice(-4);
const fill = (tpl, vars) => String(tpl || '').replace(/\{(\w+)\}/g, (_, k) => (vars[k] == null ? '' : String(vars[k])));
function normGift(g) {
  return { amount: num(g?.amount), code_last4: last4(g), valid_to: g?.valid_to ?? null };
}
function normPartner(p) {
  return { amount: num(p?.amount), code_last4: last4(p), valid_to: p?.valid_to ?? null, source: p?.source || '', balance_after: p?.balance_after == null ? null : num(p.balance_after) };
}
function defaultMoney(n) {
  return new Intl.NumberFormat('fi-FI', { style: 'currency', currency: 'EUR' }).format(+n || 0);
}
function defaultDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(+d)) {
    const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${Number(m[3])}.${Number(m[2])}.${m[1]}`;
    return String(iso);
  }
  return new Intl.DateTimeFormat('fi-FI', { timeZone: 'Europe/Helsinki', day: 'numeric', month: 'numeric', year: 'numeric' }).format(d);
}
