// Pikakassan puhdas logiikka (ei DOM:ia). Hinta tulee katalogista; kassalle lähtee vain tuotetunnus ja määrä
// (booking_392: lisäksi persons / hours / price_variant_id, joista palvelin laskee hinnan; hintaa ei koskaan lähetetä).
import { NOT_COUNTER_CATEGORIES, PERSON_TYPES, priceCounter, counterLine, counterEligibility, saleInputs, todayHelsinki } from './pos-pricing.js';
export { priceCounter, counterLine, counterEligibility, saleInputs, todayHelsinki, PERSON_TYPES };

export const TENDER_HANDLERS = {
  payment_link: { kind: 'link' },
  mobilepay: { kind: 'mobilepay', flows: ['QR', 'PUSH_MESSAGE'] },
  visma_pay: { kind: 'visma' },
  terminal: { kind: 'terminal', later: true },
  sumup: { kind: 'sumup' },
  // booking_370 (HALL-KASSA-02): maksulinkki pelkkänä QR-koodina (ei sähköpostia) ja erillisellä päätteellä veloitetun maksun kirjaus.
  payment_link_qr: { kind: 'link_qr' },
  terminal_external: { kind: 'external' },
};

// booking_370: virtuaaliset maksutavat. QR-linkki seuraa maksulinkin saatavuutta; "Maksettu erillisellä päätteellä" näkyy vain, kun palvelin sallii (kytkin pos_external_terminal_enabled).
export const LINK_QR_CODE = 'payment_link_qr';
export const EXTERNAL_TERMINAL_CODE = 'terminal_external';
export function counterTenders(list, options) {
  const base = (list || []).filter((t) => t.handler !== 'payment_link_qr' && t.handler !== 'terminal_external');
  const out = base.slice();
  const link = base.find((t) => t.handler === 'payment_link' || t.code === 'payment_link');
  if (link) out.push({ code: LINK_QR_CODE, handler: 'payment_link_qr', channels: ['pos'], active: true, sort_order: (link.sort_order ?? 10) + 1, unavailable_reason: null });
  if (options && options.can_mark_external === true && options.external_terminal_enabled === true) {
    out.push({ code: EXTERNAL_TERMINAL_CODE, handler: 'terminal_external', channels: ['pos'], active: true, sort_order: 90, unavailable_reason: null });
  }
  return out.sort((a, b) => (a.sort_order ?? 100) - (b.sort_order ?? 100));
}

/** Esivalittu maksutapa, jotta myynti onnistuu napautuksilla: tuote → Maksa → vahvista. Viimeksi käytetty (jos yhä käytettävissä) tai ainoa käytettävissä oleva.
 *  Erillisen päätteen kirjausta ei koskaan esivalita. Valinta ei liikuta rahaa: veloitus alkaa vasta vahvistuspainikkeesta. */
export function defaultTender(tenders, modes, remembered) {
  const ok = (t) => t && t.code !== EXTERNAL_TERMINAL_CODE && t.handler !== 'terminal_external' && tenderAvailable(t, modes);
  const avail = (tenders || []).filter(ok);
  const hit = remembered ? avail.find((t) => t.code === remembered) : null;
  if (hit) return hit.code;
  return avail.length === 1 ? avail[0].code : null;
}

const ALCOHOL = /(^|[^\p{L}])(olut|oluet|viini|viinit|siideri|lonkero|alkoholi|viina|beer|beers|wine|wines|cider|ciders|whiskey|whisky|vodka|gin|rum|champagne|prosecco|spirits)([^\p{L}]|$)/iu;

export function looksLikeAlcohol(text) {
  return ALCOHOL.test(String(text ?? ''));
}

export function cartLineKey(row) {
  if (!row) return null;
  if (row.kind === 'custom' || row.kind === 'sale') return row.line_key;
  return row.product_id;
}

export function cartAdd(cart, product) {
  const next = cart.map((r) => ({ ...r }));
  const row = next.find((r) => r.kind !== 'custom' && r.kind !== 'sale' && r.product_id === product.product_id);
  if (row) row.quantity += 1;
  else next.push({ product_id: product.product_id, name: product.name, unit_price: Number(product.price), vat_rate: product.vat_rate, quantity: 1, age_restricted: !!product.age_restricted });
  return next;
}

/** Vapaa rivi: oma line_key, ei yhdistetä muihin. */
export function cartAddCustom(cart, { description, unit_price, vat_rate, quantity = 1 } = {}) {
  const name = String(description ?? '').trim();
  const q = Math.max(1, Math.min(20, Number(quantity) || 1));
  const key = `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return [...(cart || []).map((r) => ({ ...r })), {
    kind: 'custom',
    line_key: key,
    name,
    unit_price: Number(unit_price),
    vat_rate: Number(vat_rate),
    quantity: q,
  }];
}

export function cartSetQty(cart, key, quantity) {
  const q = Math.max(0, Math.min(20, quantity));
  return (cart || []).map((r) => ({ ...r })).map((r) => (cartLineKey(r) === key ? { ...r, quantity: q } : r)).filter((r) => r.quantity > 0);
}

export function cartTotal(cart) {
  return Math.round((cart || []).reduce((s, r) => s + Number(r.unit_price) * r.quantity, 0) * 100) / 100;
}

/** ALV-erittely ostoskorista (brutto → netto/vero per kanta). */
export function cartVatBreakdown(cart) {
  const map = new Map();
  for (const r of cart || []) {
    if (!r || !(r.quantity > 0)) continue;
    const rate = Number(r.vat_rate);
    const gross = Math.round(Number(r.unit_price) * r.quantity * 100) / 100;
    const cur = map.get(rate) || { vat_rate: rate, gross: 0, net: 0, vat: 0 };
    cur.gross = Math.round((cur.gross + gross) * 100) / 100;
    map.set(rate, cur);
  }
  const rows = [...map.values()].sort((a, b) => a.vat_rate - b.vat_rate);
  for (const row of rows) {
    const vat = Math.round((row.gross * row.vat_rate / (100 + row.vat_rate)) * 100) / 100;
    row.vat = vat;
    row.net = Math.round((row.gross - vat) * 100) / 100;
  }
  return rows;
}

/** Euro-syöte: pilkku tai piste, max 2 desimaalia. Palauttaa numeron tai null. */
export function parseEuroInput(raw) {
  const t = String(raw ?? '').trim().replace(/\s/g, '').replace(',', '.');
  if (!t) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const n = Number(t);
  if (!Number.isFinite(n) || n < 0 || n > 100000) return null;
  return Math.round(n * 100) / 100;
}

/** Vapaan rivin kenttien tarkistus (sama henki kuin palvelin). allowedRates = active vat rates. */
export function validateCustomLine({ description, quantity, unit_price, vat_rate } = {}, allowedRates = []) {
  const name = String(description ?? '').trim();
  if (!name) return { ok: false, error: 'description_required' };
  if (name.length > 200) return { ok: false, error: 'description_long' };
  if (name.includes('<')) return { ok: false, error: 'description_invalid' };
  const q = Number(quantity);
  if (!Number.isInteger(q) || q < 1 || q > 20) return { ok: false, error: 'quantity_invalid' };
  const price = typeof unit_price === 'number' ? unit_price : parseEuroInput(unit_price);
  if (price == null || price < 0 || price !== Math.round(price * 100) / 100) return { ok: false, error: 'price_invalid' };
  const rate = Number(vat_rate);
  const allowed = (allowedRates || []).map(Number);
  if (!Number.isFinite(rate) || (allowed.length && !allowed.includes(rate))) return { ok: false, error: 'vat_invalid' };
  return { ok: true, description: name, quantity: q, unit_price: price, vat_rate: rate };
}

// booking_346 (K3): kirjan ALV on 13,5 %. Pikavalinta "Kirja 13,5 %" ja varoitus, jos kuvaus on kirja mutta kanta muu.
export const BOOK_VAT = 13.5;
export const looksLikeBook = (description) => /(^|[^a-zåäö])(kirja|kirjan|kirjat|book|books)([^a-zåäö]|$)|-kirja\b/i.test(String(description ?? ''));
export function bookVatWarning(description, vat_rate, allowedRates = []) {
  const allowed = (allowedRates || []).map(Number);
  return looksLikeBook(description) && allowed.includes(BOOK_VAT) && Number(vat_rate) !== BOOK_VAT;
}
/** Pikavalinta: ALV 13,5 % ja kuvaus "Kirja", jos kuvaus on tyhjä. Palauttaa uuden lomakkeen tai null, jos 13,5 % ei ole sallittu. */
export function applyBookPreset(form, allowedRates = [], defaultDescription = 'Kirja') {
  if (!(allowedRates || []).map(Number).includes(BOOK_VAT)) return null;
  const description = String(form?.description ?? '').trim() ? form.description : defaultDescription;
  return { ...form, description, vat_rate: String(BOOK_VAT) };
}

export function checkoutItems(cart, lang = 'fi') {
  return (cart || []).filter((r) => r.quantity > 0).map((r) => {
    if (r.kind === 'custom') {
      return {
        kind: 'custom',
        description: r.name,
        quantity: r.quantity,
        unit_price: Number(r.unit_price),
        vat_rate: Number(r.vat_rate),
      };
    }
    if (r.kind === 'sale') {
      // booking_392: hintaa ei lähetetä. Palvelin laskee hinnan tuotteesta, valinnoista ja myyntipäivästä.
      const note = r.unbooked ? saleNote(r, lang) : '';
      return {
        product_id: r.product_id,
        quantity: r.quantity,
        ...(r.unbooked ? { unbooked: true } : {}),
        ...(r.unbooked && note ? { note } : {}),
        ...(r.persons != null ? { persons: r.persons } : {}),
        ...(r.hours != null ? { hours: r.hours } : {}),
        ...(r.price_variant_id != null ? { price_variant_id: r.price_variant_id } : {}),
      };
    }
    return { product_id: r.product_id, quantity: r.quantity };
  });
}

// ---- Myynnin haku (HALL-KASSA-02, #395 + booking_392) ----

export function productSearchFields(p) {
  return {
    names: [p?.name, p?.name_en].filter(Boolean).map((x) => String(x).toLocaleLowerCase('fi')),
    codes: [p?.slug, p?.external_id, p?.code, p?.sku].filter(Boolean).map((x) => String(x).trim().toLocaleLowerCase('fi')),
  };
}

/**
 * Myynnin haku: kaikki aktiiviset tuotteet paitsi lahja- ja kausikortti. Ei tulosrajaa.
 * pos-kanavan tuotteet (kassan katalogi) ovat tuoteriveinä, muut ilman varausta -rivinä (unbooked). Muuttuvan hinnan tuote (variable) näkyy,
 * mutta siihen ohjataan vapaa rivi. Järjestys: koodin tarkka osuma, nimen alku, muu osuma; tasatilanteessa pos-kanava ensin, sitten nimi.
 * Tyhjä haku → tyhjä lista (kenttä on hakukenttä, ei selauslista).
 */
export function searchSaleProducts({ products = [], catalog = [], lang = 'fi' } = {}, query) {
  const q = String(query || '').trim().toLocaleLowerCase('fi');
  if (!q) return [];
  const posIds = new Set((catalog || []).map((c) => Number(c.product_id)));
  const byId = new Map();
  for (const p of products || []) if (p && p.active && !NOT_COUNTER_CATEGORIES.has(p.category) && (p.price != null || p.price_type === 'variable')) byId.set(Number(p.id), p);
  for (const c of catalog || []) if (!byId.has(Number(c.product_id))) byId.set(Number(c.product_id), { id: c.product_id, name: c.name, name_en: c.name_en, price: c.price, price_type: 'per_unit', vat_rate: c.vat_rate, active: true, category: c.category, config: { age_restricted: c.age_restricted }, variants: [] });
  const out = [];
  for (const [id, p] of byId) {
    const f = productSearchFields(p);
    let rank = -1;
    if (f.codes.some((c) => c === q) || String(id) === q) rank = 0;
    else if (f.names.some((n) => n.startsWith(q)) || f.codes.some((c) => c.startsWith(q))) rank = 1;
    else if ([...f.names, ...f.codes].some((x) => x.includes(q))) rank = 2;
    if (rank < 0) continue;
    const el = counterEligibility(p);
    out.push({
      product_id: id, name: lang === 'en' && p.name_en ? p.name_en : p.name, name_fi: p.name, name_en: p.name_en || null,
      price: p.price == null ? null : Number(p.price), price_type: p.price_type || 'per_unit', vat_rate: p.vat_rate,
      age_restricted: !!p.config?.age_restricted, pos: posIds.has(id), sellable: el.ok, reason: el.reason, product: p, rank,
    });
  }
  out.sort((a, b) => a.rank - b.rank || Number(b.pos) - Number(a.pos) || String(a.name).localeCompare(String(b.name), 'fi'));
  return out;
}

/** Hakutuloslista + «Lisää oma rivi» -valinta viimeisenä (aina, kun haku ei ole tyhjä). */
export function saleOptions(results, query) {
  const q = String(query || '').trim();
  if (!q) return [];
  return [...(results || []).map((r) => ({ type: 'product', item: r })), { type: 'custom', text: q.slice(0, 200) }];
}

/** Nuolinäppäin: -1 = ei valintaa. */
export function moveHi(hi, dir, n) {
  if (!n) return -1;
  if (dir > 0) return hi < 0 ? 0 : (hi + 1) % n;
  return hi <= 0 ? n - 1 : hi - 1;
}

/** Enter ilman nuolella valittua: ensimmäinen tuote, ei osumia → oma rivi. */
export function enterTarget(opts, hi) {
  if (!opts.length) return null;
  if (hi >= 0 && opts[hi]) return opts[hi];
  return opts[0];
}

/** Tuote vaatii valintapaneelin: ei kanavassa (ilman varausta), tai hinta riippuu henkilöistä, tunneista tai hintavaihtoehdosta. */
export function needsSalePanel(item, onDate = todayHelsinki()) {
  if (!item) return false;
  if (!item.pos) return true;
  const inp = saleInputs(item.product, onDate);
  return inp.variant || inp.persons || inp.hours;
}

export function formatNoteDate(iso) {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(String(iso || ''));
  return m ? `${Number(m[3])}.${Number(m[2])}.${m[1]}` : '';
}

/** Kuittiin menevä note (ilman varausta -rivit): päivä, hintavaihtoehto, henkilöt, tunnit ja oma muistiinpano. */
export function saleNote(r, lang = 'fi') {
  const who = r.persons != null ? (lang === 'en' ? `${r.persons} ${r.persons === 1 ? 'guest' : 'guests'}` : `${r.persons} hlö`) : '';
  const hrs = r.hours != null ? `${String(r.hours).replace('.', ',')} h` : '';
  return [formatNoteDate(r.date), r.variant_label || '', who, hrs, String(r.note ?? '').trim()].filter(Boolean).join(', ');
}

export const UNBOOKED_NOTE_MAX = 200;
/** Tarkistus: pituus ≤ 200 ja ei `<`. */
export function checkUnbookedNote(note) {
  const s = String(note ?? '');
  if (s.includes('<')) return { ok: false, error: 'note_lt' };
  if (s.length > UNBOOKED_NOTE_MAX) return { ok: false, error: 'note_len' };
  return { ok: true, error: null };
}

/**
 * Hakurivi koriin. Hinta on esikatselu (peilaa palvelinta); palvelin laskee lopullisen hinnan maksun luonnissa.
 * item: { product (kb-rivi), pos (kassakanavassa), persons, hours, price_variant_id, note, date, quantity }.
 * Palauttaa { ok: true, cart } tai { ok: false, code, message } jos esikatselu ei onnistu (esim. variant_required).
 */
export function cartAddSale(cart, item, onDate = todayHelsinki()) {
  const p = item.product;
  const calc = priceCounter(p, { persons: item.persons ?? null, hours: item.hours ?? null, variantId: item.price_variant_id ?? null }, onDate);
  if (!calc.ok) return calc;
  const q = Math.max(1, Math.min(20, Math.floor(Number(item.quantity)) || 1));
  const n = String(item.note ?? '').trim();
  const d = /^\d{4}-\d\d-\d\d$/.test(String(item.date || '')) ? String(item.date) : '';
  const key = `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const pr = calc.pricing;
  return {
    ok: true,
    pricing: pr,
    cart: [...(cart || []).map((r) => ({ ...r })), {
      kind: 'sale', line_key: key, product_id: Number(p.id), name: p.name, name_en: p.name_en || null, unit_price: pr.package_price, vat_rate: p.vat_rate,
      quantity: q, age_restricted: !!p.config?.age_restricted, unbooked: !item.pos,
      ...(item.persons != null ? { persons: item.persons } : {}), ...(item.hours != null ? { hours: item.hours } : {}),
      ...(item.price_variant_id != null ? { price_variant_id: Number(item.price_variant_id) } : {}),
      ...(pr.variant_label ? { variant_label: pr.variant_label } : {}), pricing: pr,
      ...(n ? { note: n } : {}), ...(d ? { date: d } : {}),
    }],
  };
}

// Palvelimen BK001-koodit (booking_392) → tekstiavain. invalid_items näyttää palvelimen oman (suomenkielisen) viestin.
export const SALE_ERROR_CODES = ['variant_required', 'invalid_variant', 'not_counter_product', 'price_locked'];
export function saleErrorKey(err) {
  const code = String(err?.details?.details || err?.code || '').trim();
  return SALE_ERROR_CODES.includes(code) ? `sale_err_${code}` : null;
}

export function tendersFor(list, channel) {
  return (list || [])
    .filter((t) => Array.isArray(t.channels) ? t.channels.includes(channel) : false)
    .filter((t) => t.active && t.handler !== 'terminal' && t.code !== 'card_terminal')   // t1865u: harmaa "Korttipääte – Tulossa" -rivi pois
    .filter((t) => t.code !== 'cash' && t.handler !== 'cash')
    .sort((a, b) => (a.sort_order ?? 100) - (b.sort_order ?? 100));
}

const DIRECT_ONLINE = new Set(['mobilepay', 'visma_pay']);

/** Pikakassan maksuikkuna: ei suoraa MobilePayta eikä Visma Payta. Maksulinkki ja korttipääte (SumUp) jäävät. CheckoutX on piilotettu (booking_295). */
export function posSheetTenders(list) {
  return tendersFor(list, 'pos').filter((t) => !DIRECT_ONLINE.has(t.code) && !DIRECT_ONLINE.has(t.handler) && t.handler !== 'checkoutx' && t.code !== 'checkoutx');
}

/** Asiakasrekisterin osumat maksukenttään. Tilauksilta poimitut yritykset (source orders) ja osoitteettomat jätetään pois. */
export function posCustomerHits(rows, limit = 8) {
  const cap = Math.min(Math.max(Number(limit) || 8, 1), 8);
  const out = [];
  const seen = new Set();
  for (const row of rows || []) {
    if (!row || row.source === 'orders') continue;
    const email = String(row.email || '').trim();
    if (!validEmail(email)) continue;
    const key = email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const name = String(row.name || '').trim() || String(row.company || '').trim();
    const id = row.customer_id ?? row.id ?? null;
    out.push({ id: id == null || id === '' ? null : id, name, email });
    if (out.length >= cap) break;
  }
  return out;
}

export function tenderAvailable(tender, modes) {
  if (!tender) return false;
  if (tender.handler === 'terminal' || tender.code === 'card_terminal') return false;
  if (!tender.active) return false;
  // booking_295: CheckoutX on piilotettu Pikakassasta (koodi ja data jäävät). Korttipääte (SumUp Solo) vain tiloissa test/live; off → ei näy lainkaan.
  if (tender.handler === 'checkoutx' || tender.code === 'checkoutx') return false;
  if (tender.handler === 'sumup' || tender.code === 'sumup') return !!modes && (modes.sumup_mode === 'test' || modes.sumup_mode === 'live');
  if (tender.handler === 'mobilepay' || tender.code === 'mobilepay') return false;
  if (tender.handler === 'visma_pay' || tender.code === 'visma_pay') return false;
  if (tender.handler === 'terminal_external' || tender.code === EXTERNAL_TERMINAL_CODE) return !!modes && modes.pos_external_terminal === true;
  if (tender.handler === 'payment_link' || tender.code === 'payment_link' || tender.handler === 'payment_link_qr' || tender.code === LINK_QR_CODE) {
    if (modes && Object.prototype.hasOwnProperty.call(modes, 'montonio_mode')) return !!(modes.montonio_mode && modes.montonio_mode !== 'off');
    return !!(modes?.vismapay_mode && modes.vismapay_mode !== 'off');
  }
  return true;
}

/** Sama sääntö kuin booking._valid_email: pituus ja yksi @ sekä piste domainissa. */
export function validEmail(s) {
  const t = String(s ?? '').trim();
  return t.length > 0 && t.length <= 254 && /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(t);
}

export function joinUrl(base, path) {
  const b = String(base || '').replace(/\/$/, '');
  const p = String(path || '');
  if (/^https?:\/\//i.test(p)) return p;
  return b ? b + (p.startsWith('/') ? p : `/${p}`) : p;
}

const NOT_TILL = new Set(['gift_card', 'season_card']);

/** Tuotteet, jotka voi lisätä pikakassaan. Verkkokaupan näkyvyys ei rajaa. Lahjakortti ja kausikortti eivät kelpaa. */
export function posCandidates(products) {
  return (products || []).filter((p) => p && p.active && p.config && p.price != null && !NOT_TILL.has(p.category));
}

export function filterProducts(products, query) {
  const q = String(query || '').trim().toLocaleLowerCase('fi');
  if (!q) return products || [];
  return (products || []).filter((p) => `${p.name || ''} ${p.name_en || ''}`.toLocaleLowerCase('fi').includes(q));
}

/** Muokkaus aukeaa vain pyydettäessä. Tyhjä kassakin pysyy kiinni, jotta pikapainikkeet ovat ensimmäisenä. */
export function tillEditorOpen(_catalogLength, requested) {
  return !!requested;
}

export function moveSort(rows, productId, dir) {
  const list = [...(rows || [])].sort((a, b) => (a.pos_sort ?? 100) - (b.pos_sort ?? 100) || String(a.name).localeCompare(String(b.name), 'fi'));
  const i = list.findIndex((r) => r.product_id === productId);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return list;
  const next = list.slice();
  const [row] = next.splice(i, 1);
  next.splice(j, 0, row);
  return next.map((r, idx) => ({ ...r, pos_sort: (idx + 1) * 10 }));
}

export function productBlob(product) {
  return [product?.name, product?.name_en, product?.description, product?.description_en].filter(Boolean).join(' ');
}

/** QR-linkillä myytävä: ei ikärajaa, ei alkoholin näköinen nimi, ei lahja- tai kausikortti. shop_visible saa olla false. */
export function qrEligible(product) {
  if (!product || !product.active || product.price == null || !product.config) return false;
  if (NOT_TILL.has(product.category)) return false;
  if (product.config.age_restricted) return false;
  if (looksLikeAlcohol(productBlob(product))) return false;
  return true;
}

// booking_370: palvelimen virhekoodit erillisen päätteen kirjaukselle → tekstiavain. Tuntematon koodi → null (näytetään palvelimen viesti).
export const EXTERNAL_ERROR_CODES = ['external_terminal_disabled', 'amount_mismatch', 'payment_in_progress', 'order_not_editable', 'forbidden', 'nothing_to_pay', 'not_found'];
export function externalErrorKey(err) {
  const code = String(err?.details?.details || err?.details || err?.code || '').trim();
  const direct = EXTERNAL_ERROR_CODES.includes(code) ? code : null;
  if (direct) return `ext_err_${direct}`;
  if (/ei oikeutta|forbidden/i.test(String(err?.message || ''))) return 'ext_err_forbidden';
  return null;
}
