// Pikakassan hintalaskenta (puhdas logiikka, ei DOM:ia). Peilaa palvelimen booking._counter_price-funktiota (booking_392).
// Palvelin on aina ratkaiseva: kassalta lähtee vain tuote, määrä sekä persons / hours / price_variant_id, ja palvelin laskee hinnan.
// Tätä käytetään vain esikatseluun ja valintapaneelin kenttien päättelyyn. Hintoja, ALV:tä tai osoitteita ei määritellä täällä.
export const NOT_COUNTER_CATEGORIES = new Set(['gift_card', 'season_card']);
/** Hinnat, joiden määrä tulee henkilöistä tai tunneista (muut hinnoitellaan kappalehintana). */
export const PERSON_TYPES = new Set(['per_person', 'base_plus_extra_person', 'from']);

const cents = (x) => Math.round(Number(x) * 100);
const fromCents = (c) => Math.round(c) / 100;

/** Päivä VVVV-KK-PP Suomen ajassa (palvelin käyttää samaa myyntipäivää). */
export function todayHelsinki(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Helsinki', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const g = (t) => parts.find((p) => p.type === t)?.value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}
/** ISO-viikonpäivä 1 = ma … 7 = su. */
export function isoDow(iso) {
  const d = new Date(`${iso}T12:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

const fail = (code, message) => ({ ok: false, code, message });

/** Hintavaihtoehdot, jotka ovat käytössä ja voimassa myyntipäivänä. */
export function activeVariants(product, onDate) {
  return (product?.variants || []).filter((v) => v && v.active !== false && (!v.valid_to || String(v.valid_to) >= onDate));
}

/** Kassalla myytävä tuote (aktiivinen, ei lahja- eikä kausikortti). Muuttuva hinta (variable) vaatii vapaan rivin. */
export function counterEligibility(product) {
  if (!product || !product.active) return { ok: false, reason: 'inactive' };
  if (NOT_COUNTER_CATEGORIES.has(product.category)) return { ok: false, reason: 'card' };
  if (product.price_type === 'variable') return { ok: false, reason: 'variable' };
  if (product.price == null) return { ok: false, reason: 'no_price' };
  return { ok: true, reason: null };
}

/**
 * Peilaa booking._counter_price(product, variant, persons, hours, sale date).
 * Palauttaa { ok: true, pricing } (sama muoto kuin palvelimen pricing ilman null-kenttiä) tai { ok: false, code, message }.
 */
export function priceCounter(product, { persons = null, hours = null, variantId = null } = {}, onDate = todayHelsinki()) {
  if (!product || !product.active) return fail('not_counter_product', 'Tuotetta ei voi myydä kassalla');
  if (NOT_COUNTER_CATEGORIES.has(product.category)) return fail('not_counter_product', 'Lahjakortti ja kausikortti myydään omasta toiminnosta');
  const type = product.price_type || 'per_unit';
  if (type === 'variable') return fail('not_counter_product', 'Tuotteen hinta sovitaan erikseen, käytä vapaata riviä');
  if (persons != null && (!Number.isInteger(persons) || persons < 1 || persons > 200)) return fail('invalid_items', 'Henkilömäärän pitää olla 1–200');
  if (hours != null && (!(hours > 0) || hours > 24 || cents(hours) / 100 !== Number(hours))) return fail('invalid_items', 'Tuntimäärä ei ole kelvollinen');

  const variants = product.variants || [];
  let v = null;
  if (variantId != null) {
    v = variants.find((x) => Number(x.id) === Number(variantId));
    if (!v || v.active === false) return fail('invalid_variant', 'Hintavaihtoehto ei kuulu tuotteelle tai ei ole käytössä');
    if (v.valid_to && String(v.valid_to) < onDate) return fail('invalid_variant', 'Hintavaihtoehto ei ole enää voimassa');
  } else if (type === 'from') {
    const act = activeVariants(product, onDate);
    if (act.length > 1) return fail('variant_required', 'Valitse hintavaihtoehto (tuotteella on useita hintoja)');
    if (act.length === 1) v = act[0];
  } else {
    const dow = isoDow(onDate);
    const hits = variants
      .filter((x) => x.active !== false && (x.valid_from || x.valid_to)
        && (!x.valid_from || String(x.valid_from) <= onDate) && (!x.valid_to || String(x.valid_to) >= onDate)
        && (!x.weekdays || !x.weekdays.length || x.weekdays.includes(dow)))
      .sort((a, b) => String(b.valid_from || '').localeCompare(String(a.valid_from || '')) || Number(a.id) - Number(b.id));
    v = hits[0] || null;
  }
  if (v && persons != null && ((v.persons_min != null && persons < v.persons_min) || (v.persons_max != null && persons > v.persons_max))) {
    return fail('invalid_variant', 'Henkilömäärä ei sovi valittuun hintavaihtoehtoon');
  }

  let base;
  if (type === 'deposit') base = product.deposit_amount ?? product.config?.deposit_amount ?? (v ? v.price : null) ?? product.price;
  else base = v ? (v.price ?? product.price) : product.price;
  if (base == null) return fail('not_counter_product', 'Tuotetta ei voi myydä kassalla');
  const baseC = cents(base);
  if (baseC < 0 || baseC !== Math.round(Number(base) * 100) || Math.abs(Number(base) * 100 - baseC) > 1e-6) return fail('invalid_items', 'Tuotteen hinta ei ole kelvollinen');

  let totalC; let outPersons = persons; let outHours = null; let inc = null; let extraPrice = null; let extraN = null;
  const optNum = (a, b) => (a != null ? a : (b != null ? b : null));
  if (type === 'per_person') {
    outPersons = persons ?? 1;
    totalC = baseC * outPersons;
  } else if (type === 'per_hour') {
    outHours = hours ?? 1;
    totalC = Math.round(baseC * outHours + 1e-9);
  } else if (type === 'base_plus_extra_person') {
    inc = v ? optNum(v.included_persons, product.included_persons) : (product.included_persons ?? null);
    extraPrice = v ? (optNum(v.extra_person_price, product.extra_person_price) ?? 0) : (product.extra_person_price ?? 0);
    outPersons = persons ?? inc ?? 1;
    extraN = Math.max(outPersons - (inc ?? outPersons), 0);
    totalC = baseC + cents(extraPrice) * extraN;
  } else if (type === 'from') {
    inc = v ? optNum(v.included_persons, product.included_persons) : (product.included_persons ?? null);
    extraPrice = v ? (optNum(v.extra_person_price, product.extra_person_price) ?? 0) : (product.extra_person_price ?? 0);
    outPersons = persons ?? inc;
    extraN = inc == null || outPersons == null ? 0 : Math.max(outPersons - inc, 0);
    totalC = baseC + cents(extraPrice) * extraN;
  } else {
    totalC = baseC;
  }
  const withExtra = type === 'base_plus_extra_person' || type === 'from';
  const pricing = {
    price_mode: type,
    base_price: fromCents(baseC),
    package_price: fromCents(totalC),
    ...(outPersons != null ? { persons: outPersons } : {}),
    ...(outHours != null ? { hours: outHours } : {}),
    ...(withExtra && inc != null ? { included_persons: inc } : {}),
    ...(withExtra ? { extra_persons: extraN, extra_person_price: fromCents(cents(extraPrice)) } : {}),
    ...(v ? { price_variant_id: Number(v.id), ...(v.label != null ? { variant_label: v.label } : {}), variant_auto: variantId == null } : {}),
    sale_date: onDate,
  };
  return { ok: true, pricing };
}

/** Peilaa palvelimen rivin muodostusta: pakettihinta × pyydetty määrä; kappalemäärä ja yksikköhinta kuten tilausrivillä. */
export function counterLine(pricing, quantity) {
  const baseC = cents(pricing.base_price);
  const lineC = Math.round(cents(pricing.package_price) * quantity);
  if (baseC > 0 && lineC % baseC === 0) return { quantity: lineC / baseC, unit_price: fromCents(baseC), line_total: fromCents(lineC) };
  if (baseC === 0) return { quantity, unit_price: 0, line_total: fromCents(lineC) };
  return { quantity: 1, unit_price: fromCents(lineC), line_total: fromCents(lineC) };
}

/** Mitä valintoja paneeli kysyy tuotteelta. variant = valitaan pakollisena (useita hintoja) tai ehdotetaan (yksi), persons / hours = kenttä näkyy. */
export function saleInputs(product, onDate = todayHelsinki(), variantId = null) {
  const type = product?.price_type || 'per_unit';
  const act = activeVariants(product, onDate);
  const out = { variant: false, variantRequired: false, persons: false, hours: false, personsDefault: 1 };
  if (type === 'from') {
    out.variant = act.length > 0;
    out.variantRequired = act.length > 1;
  }
  const chosen = variantId != null ? (product.variants || []).find((x) => Number(x.id) === Number(variantId)) : (type === 'from' && act.length === 1 ? act[0] : null);
  if (type === 'per_person') out.persons = true;
  else if (type === 'base_plus_extra_person') {
    out.persons = true;
    out.personsDefault = (chosen?.included_persons ?? product.included_persons) ?? 1;
  } else if (type === 'from') {
    const inc = chosen ? (chosen.included_persons ?? product.included_persons ?? null) : null;
    const extra = chosen ? (chosen.extra_person_price ?? product.extra_person_price ?? 0) : 0;
    // Henkilömäärä vaikuttaa hintaan vain, kun vaihtoehdossa on sisältyvät henkilöt ja lisähenkilön hinta.
    out.persons = inc != null && Number(extra) > 0;
    out.personsDefault = inc ?? 1;
  } else if (type === 'per_hour') out.hours = true;
  return out;
}

/** Rivin hintaerittely (esikatselu ja palvelimen palauttama pricing käyttävät samaa muotoa). */
export function pricingText(pricing, { lang = 'fi', fmt } = {}) {
  if (!pricing) return '';
  const en = lang === 'en';
  const m = fmt || ((n) => `${String(n).replace('.', ',')} €`);
  const parts = [];
  if (pricing.variant_label) parts.push(pricing.variant_label);
  const mode = pricing.price_mode;
  const who = (n) => (en ? `${n} ${n === 1 ? 'guest' : 'guests'}` : `${n} hlö`);
  if (mode === 'per_person' && pricing.persons != null) parts.push(`${who(pricing.persons)} × ${m(pricing.base_price)}`);
  else if (mode === 'per_hour' && pricing.hours != null) parts.push(`${String(pricing.hours).replace('.', ',')} h × ${m(pricing.base_price)}`);
  else if (mode === 'base_plus_extra_person' || mode === 'from') {
    const extra = Number(pricing.extra_persons || 0);
    if (extra > 0) {
      const label = en ? `${extra} extra ${extra === 1 ? 'guest' : 'guests'}` : `${extra} lisähenkilö${extra === 1 ? '' : 'ä'}`;
      parts.push(`${m(pricing.base_price)} + ${label} × ${m(pricing.extra_person_price)}`);
    } else parts.push(m(pricing.base_price));
    if (pricing.persons != null) parts.push(who(pricing.persons));
  }
  return parts.join(', ');
}
