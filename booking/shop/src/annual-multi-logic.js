// Usean vuosikortin osto ja vuosikorttikoodin henkilömäärä (booking_356, Joonaksen päätös 30.11.2026). Puhdas logiikka → node --test.
// Osto: määrä 1..max_quantity (public_annual_card_offer), hinta = kannan yksikköhinta × määrä. Määrä ≥ 2 → yksi yhteinen koodi (shared),
// jolla varaus 1..määrä × annual_card_max_persons henkilölle (yksi tuleva varaus kerrallaan).
// 'Oma koodi jokaiselle' (separate, booking_357): jokaisella kortilla oma haltija (nimi, sähköposti, puhelin), kortti kuuluu haltijalle.
// p_holders = haltijat 2..N (ostaja = haltija 1, oletus) tai kaikki N ('ostaja ei ole haltija'). Palvelimen holder_index: 1 = ensimmäinen haltija
// (ostaja, kun ostaja on haltija) → lomakkeen numero = holder_index. Alkupäivä p_start_date (null = heti), min_start_date..max_start_date tarjouksesta.

export const ANNUAL_SEPARATE_ENABLED = true;
export const ANNUAL_QTY_HARD_MAX = 10;   // = palvelimen raja (annual_cards_seats_ck, annual_card_max_quantity ≤ 10)
export const ANNUAL_HOLDER_FIELDS = Object.freeze(['name', 'email', 'phone']);   // booking_357: jokaisen kortinhaltijan tiedot
export const HOLDER_ERROR_FIELD = Object.freeze({ holder_invalid_name: 'name', holder_invalid_email: 'email', holder_invalid_phone: 'phone', holder_duplicate: 'email' });

/** Ostettava enimmäismäärä tarjouksesta. Vanha palvelin (ei max_quantity) → 1 = ei määrävalintaa. */
export function annualQtyMax(offer) {
  const m = Math.floor(Number(offer?.max_quantity));
  return Number.isFinite(m) && m >= 1 ? Math.min(m, ANNUAL_QTY_HARD_MAX) : 1;
}
export const clampQty = (q, max) => Math.min(Math.max(Math.floor(Number(q)) || 1, 1), Math.max(1, max));

/** Näytettävät koodimuodot (määrä ≥ 2). 'separate' vain kun haltijakentät on toteutettu (booking_357). */
export function annualCodeModes(offer, { separateEnabled = ANNUAL_SEPARATE_ENABLED } = {}) {
  const list = Array.isArray(offer?.code_modes) ? offer.code_modes : ['shared'];
  const modes = list.filter((m) => m === 'shared' || (m === 'separate' && separateEnabled));
  return modes.length ? modes : ['shared'];
}
export function defaultCodeMode(offer, modes = annualCodeModes(offer)) {
  return modes.includes(offer?.default_code_mode) ? offer.default_code_mode : modes[0];
}

/** Kokonaishinta kannan yksikköhinnasta (ei kovakoodattua hintaa). */
export const annualTotal = (unitPrice, qty) => Math.round(Number(unitPrice) * Math.max(1, Math.floor(Number(qty)) || 1) * 100) / 100;
/** Yhteisen koodin henkilöraja = määrä × henkilöä per kortti (max_persons_per_card, oletus 1). */
export const sharedMaxPersons = (offer, qty) => Math.max(1, Math.floor(Number(offer?.max_persons_per_card)) || 1) * Math.max(1, Math.floor(Number(qty)) || 1);

/** Haltijalomakkeiden numerot: ostaja on haltija 1 → lomakkeet 2..N; muuten 1..N. Yhteinen koodi → ei lomakkeita. */
export function holderSlots(qty, mode, buyerIsHolder = true) {
  const n = Math.max(1, Math.floor(Number(qty)) || 1);
  if (n < 2 || mode !== 'separate') return [];
  return Array.from({ length: buyerIsHolder ? n - 1 : n }, (_, i) => i + (buyerIsHolder ? 2 : 1));
}

/** Alkupäivän valinta: null = ei tarjolla (vanha palvelin). */
export function annualStartRange(offer) {
  const ok = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
  return ok(offer?.min_start_date) && ok(offer?.max_start_date) && offer.min_start_date <= offer.max_start_date ? { min: offer.min_start_date, max: offer.max_start_date } : null;
}
/** 'now' → null; 'later' → päivä, jos se on rajoissa; muuten virhekoodi. */
export function annualStartDate(choice, value, range) {
  if (choice !== 'later' || !range) return { date: null };
  const d = String(value || '').trim();
  if (!d) return { error: 'required' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d < range.min || d > range.max) return { error: 'range' };
  return { date: d };
}

/** public_buy_annual_card-lisäparametrit. Yhden kortin osto heti = vanha kutsu sellaisenaan (toimii myös ennen booking_356:ta). */
export function annualBuyArgs({ qty = 1, mode = 'shared', holders = null, startDate = null, separateEnabled = ANNUAL_SEPARATE_ENABLED } = {}) {
  const n = Math.max(1, Math.floor(Number(qty)) || 1);
  const a = {};
  if (n > 1) {
    const m = mode === 'separate' && separateEnabled ? 'separate' : 'shared';
    a.p_quantity = n; a.p_code_mode = m;
    if (m === 'separate') a.p_holders = (holders || []).map((x) => ({ name: String(x.name ?? '').trim(), email: String(x.email ?? '').trim(), phone: String(x.phone ?? '').trim() }));
  }
  if (startDate) a.p_start_date = startDate;
  return a;
}
/** Haltijoiden kenttävirheet ennen lähetystä (validate = kassan validateCustomer) + sama sähköposti kahdella haltijalla.
 *  holders: [{ slot, name, email, phone }]; buyer = ostajan tiedot, kun ostaja on haltija 1 (vertailu kaksoiskappaleisiin). */
export function annualHolderErrors(holders, validate, buyer = null) {
  const out = [];
  const seen = new Set(buyer?.email ? [String(buyer.email).trim().toLowerCase()] : []);
  for (const x of holders || []) {
    const errs = validate({ name: x.name, email: x.email, phone: x.phone });
    out.push(...errs.map((e) => ({ ...e, slot: x.slot })));
    const em = String(x.email ?? '').trim().toLowerCase();
    if (em && !errs.some((e) => e.field === 'email')) { if (seen.has(em)) out.push({ field: 'email', key: 'holderDuplicate', slot: x.slot }); seen.add(em); }
  }
  return out;
}
/** Palvelimen haltijavirhe → { slot, field } (slot = holder_index) tai null (yleinen virhe). */
export function holderErrorTarget(r) {
  const f = HOLDER_ERROR_FIELD[r?.code];
  const i = Math.floor(Number(r?.holder_index));
  return f && i >= 1 ? { slot: i, field: f } : null;
}

/** Vuosikorttikoodin henkilömäärä esikatselusta: min_persons..max_persons (booking_356). Vanha vastaus (vain persons) → kiinteä persons. */
export function annualPersonsRange(q) {
  const max = Math.max(1, Math.floor(Number(q?.max_persons ?? q?.persons)) || 1);
  const min = Math.min(max, Math.max(1, Math.floor(Number(q?.min_persons ?? max)) || 1));
  return { min, max, fixed: min === max };
}
/** Valittu henkilömäärä koodin ja vuoron rajoissa. slotMax = vuoron vapaat paikat / tuotteen enimmäismäärä. */
export function clampAnnualPersons(n, range, slotMax = Infinity) {
  const hi = Math.max(range.min, Math.min(range.max, Number.isFinite(slotMax) ? slotMax : range.max));
  return Math.min(Math.max(Math.floor(Number(n)) || range.min, range.min), hi);
}

/** Kiitossivun / hallinnan koodit: codes[] (booking_356) tai vanha yksittäinen code. */
export function annualCodesOf(r) {
  if (Array.isArray(r?.codes) && r.codes.length) {
    return r.codes.filter((c) => String(c?.code ?? '').trim()).map((c) => ({ code: String(c.code).trim(), valid_from: c.valid_from ?? null, valid_to: c.valid_to ?? null,
      max_persons: Number(c.max_persons) || 1, seats: Number(c.seats) || 1, active: c.active !== false && c.revoked !== true,
      holder_name: String(c.holder_name ?? '').trim() || null, holder_is_buyer: c.holder_is_buyer === true }));
  }
  const one = String(r?.code ?? '').trim();
  return one ? [{ code: one, valid_from: r.valid_from ?? null, valid_to: r.valid_to ?? null, max_persons: Number(r.max_persons) || 1, seats: Number(r.seats) || 1, active: r.active !== false && r.revoked !== true }] : [];
}
