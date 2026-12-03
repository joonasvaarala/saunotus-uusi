// Vuosikorttikoodin näytön puhdas logiikka (booking_146): admin_annual_card_for_order-vastaus → näytettävä malli. Ei DOM:ia → node --test.
// booking_356: cards[] → kortit (koodi, voimassaolo, seats, maxPersons); multi = erilliset koodit; tell_seats, kun koodilla voi varata useamman hengen.
// Sähköpostin tila: email_outbox.status tai palvelimen 'no_email' (asiakkaalla ei osoitetta) / 'not_queued' (ei jonossa, esim. vanha kortti).
export const MAIL_STATUS = { sent: 'sent', pending: 'pending', sending: 'pending', dry_run: 'dry_run', skipped: 'skipped', failed: 'failed', dead: 'failed', no_email: 'no_email', not_queued: 'not_queued' };
export const HOLDER_MAIL = { sent: 'sent', pending: 'pending', failed: 'failed' };
export const MAIL_TONE = { sent: 'ok', pending: 'ok', dry_run: 'warn', skipped: 'warn', failed: 'err', no_email: 'warn', not_queued: 'warn' };

/** null = ei vuosikorttitilaus (ei näytetä mitään). state: 'card' | 'waiting' | 'no_customer' | 'missing'. */
export function annualCardModel(info) {
  if (!info || info.ok === false || !info.has_season_card) return null;
  const c = info.card;
  if (!c || !String(c.code ?? '').trim()) {
    const state = info.payment_status !== 'paid' ? 'waiting' : info.has_customer === false ? 'no_customer' : 'missing';
    return { state, noteKey: `ui.admin.annual_card.${state === 'waiting' ? 'waiting_payment' : state}` };
  }
  const status = MAIL_STATUS[info.email?.status] || 'not_queued';
  // booking_356: cards[] (yhteinen koodi = 1 kortti, seats N; erilliset koodit = N korttia). Vanha vastaus: vain card.
  const one = (x) => ({ id: x.id ?? null, code: String(x.code ?? '').trim(), from: x.valid_from || null, to: x.valid_to || null,
    seats: Math.max(1, Number(x.seats) || 1), maxPersons: Math.max(1, Number(x.max_persons) || 1),
    noteKey: x.revoked === true ? 'ui.admin.annual_card.revoked' : x.active === false ? 'ui.admin.annual_card.inactive' : null,
    // booking_357: kortinhaltija (erilliset koodit) ja haltijan oma koodiviesti (ostajalle ei erillistä)
    holder: x.holder && String(x.holder.name ?? '').trim() ? { name: String(x.holder.name).trim(), email: x.holder.email || '', phone: x.holder.phone || '', isBuyer: x.holder.is_buyer === true } : null,
    holderMailKey: x.holder && x.holder.is_buyer !== true ? `ui.admin.annual_card.holder_email_${HOLDER_MAIL[MAIL_STATUS[x.holder_email_status] || 'not_queued'] || 'other'}` : null });
  const list = (Array.isArray(info.cards) && info.cards.length ? info.cards : [c]).map(one).filter((x) => x.code);
  const cards = list.length ? list : [one(c)];
  return {
    state: 'card', code: String(c.code).trim(), from: c.valid_from || null, to: c.valid_to || null,
    cards, multi: cards.length > 1, maxPersons: Math.max(...cards.map((x) => x.maxPersons)),
    cardNoteKey: c.revoked === true ? 'ui.admin.annual_card.revoked' : c.active === false ? 'ui.admin.annual_card.inactive' : null,
    mail: { status, tone: MAIL_TONE[status], key: `ui.admin.annual_card.email_${status}`, to: info.email?.to || '' },
  };
}
