// UX-vaihe 3 / osa 11 (#55): tilaussivun "Lisää tilaukseen" pikkukorteiksi. Puhdas logiikka: ei verkkoa, ei tekstejä.
// Lähde: order-api.js upsell_addons ({ code, name, name_en, price, max }) ja varaukset. Lähetettävä rivi on sama kuin ennen (public_add_to_order: type addon, code, quantity, reservation_id).
export const MAX_QTY = 20;

const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** Vain käyttökelpoiset lisäpalvelut: koodi ja hinta pakollisia; max rajataan 1…20. */
export function addonChoices(list) {
  const seen = new Set();
  const out = [];
  for (const a of Array.isArray(list) ? list : []) {
    const code = typeof a?.code === 'string' ? a.code.trim() : '';
    const price = num(a?.price);
    if (!code || price == null || price < 0 || seen.has(code)) continue;
    seen.add(code);
    const max = Math.min(MAX_QTY, Math.max(1, Math.trunc(num(a.max) ?? MAX_QTY)));
    out.push({ code, name: a.name || code, name_en: a.name_en ?? null, price, max });
  }
  return out;
}

/** Määrä kokonaisluvuksi 1…max (virheellinen → 1). */
export function clampQty(value, max = MAX_QTY) {
  const m = Math.min(MAX_QTY, Math.max(1, Math.trunc(Number(max)) || MAX_QTY));
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) ? Math.min(m, Math.max(1, n)) : 1;
}

export const lineTotal = (price, qty) => Math.round((Number(price) || 0) * 100 * (Number(qty) || 0)) / 100;

/** Varaukset, joihin lisäpalvelun voi kohdistaa (ei peruttuja). */
export const targetReservations = (list) => (Array.isArray(list) ? list : []).filter((r) => r && r.status !== 'cancelled' && r.reservation_id != null);

/** Lähetettävä rivi; sama muoto kuin vanhassa lomakkeessa. */
export function addItem({ addon, qty, reservationId }) {
  const item = { type: 'addon', code: addon.code, quantity: clampQty(qty, addon.max) };
  if (reservationId != null && reservationId !== '') item.reservation_id = Number(reservationId);
  return item;
}
