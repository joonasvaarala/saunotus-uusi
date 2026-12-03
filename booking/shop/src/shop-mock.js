// Kaupan KOKEILUTILA (?mock=1): kaikki RPC-kutsut vastataan selaimessa dev/treatment-mock.mjs:llä (kopioidaan buildissa nimellä treatment-mock.js). EI yhteyttä palvelimeen,
// ei oikeita varauksia: tuotekatalogi (Saunahoito + hoitovalitsin), saatavuus, varaus, vahvistussivu ja muutos toimivat muistissa; varaukset säilyvät vain tässä selaimen istunnossa
// (sessionStorage), jotta vahvistussivu ja "Muuta varausta" toimivat. Tuntematon RPC → 404 (PGRST202) = "ei käytössä", ei koskaan varakutsua oikealle palvelimelle.
// Virhekokeilu: ?mock=1&fail=option_required|invalid_option → seuraava varaus/muutos palauttaa kyseisen palvelinvirheen kerran (näkee virhekäsittelyn; sama muoto kuin palvelimella {ok:false, code, message}).
// Erikoissähköpostit (kuten dev-mockissa): taken@test.fi → aika varattu, time_window@test.fi → aikaikkuna, locked@test.fi → muutosaika umpeutunut.
import { ApiError } from './sb.js';
import { treatmentRpc, catalogEntries, snapshotBookings, restoreBookings, ADDONS } from './treatment-mock.js';
import { createOrderMock } from './order-mock.js';
import { isHoldScenario, holdMockParams, HOLD_ERRORS } from './hold-mock.js';
import { pickCatalog } from './catalog-audience.js';
import { mockQuietOffers } from './quiet-offers-mock.js';
import { createRitualMock, SHARED_PRODUCT } from './ritual-addon-mock.js';
import { mockProductImages } from './mock-product-images.js';
const KEY = 'booking.shopmock.v1';
// ?mock=1&events=1: myynnissä oleva tapahtuma, jolla on tulevia kertoja (päivänappien kuvakaappaus). Hinta on demon 59 €, ei tuotannon hintaa.
const EVENT_DEMO = {
  id: 31, slug: 'perinnesaunotusilta', name: 'Perinnesaunotusilta', name_en: 'Traditional sauna evening', category: 'event', sale_kind: 'other',
  price: 59, price_type: 'per_person', duration_text: '1 h 30 min', duration_text_en: '1 h 30 min', duration_minutes: 90,
  short_description: 'Saunottajan ohjaama saunaseremonia, jossa käytetään vuodenajan antimia, kasveja, vihtoja ja saunaloitsuja.',
  short_description_en: 'A guided sauna ceremony with the herbs, whisks and sauna charms of the season.',
  description: 'Seremonian jälkeen voit jatkaa illasta nauttimista savusaunassa, altailla ja laavulla.',
  description_en: 'After the ceremony you can stay on in the smoke sauna, the pools and the lean-to.',
  booking_kind: 'rules', min_persons: 1, max_persons: 12,
};
// Yrityskalenteri (?mock=1, audience=business): vain nämä kaksi. Ei julkisia tapahtumia eikä kuluttajan vuoroja.
const BUSINESS_SHIFTS = [
  { id: 48, slug: 'saunavuoro-yrityksille', name: 'Savusaunavuoro yrityksille', name_en: 'Smoke Sauna Session for Businesses', category: 'corporate', audience: 'business', sale_kind: 'private_shift', price: 350, price_type: 'from', duration_text: '2 h', duration_text_en: '2 h', duration_minutes: 120, booking_kind: 'rules', min_persons: 1, max_persons: 20, short_description: 'Tuo työporukkasi meille ryhmäytymään ja rentoutumaan', short_description_en: 'Bring your work team to us to bond and relax' },
  { id: 49, slug: 'jalkiloylyt-yrityksille', name: 'Savusaunan jälkilöylyt yrityksille', name_en: 'After Session Sauna in the Smoke Sauna for Businesses', category: 'corporate', audience: 'business', sale_kind: 'private_shift', price: 250, price_type: 'from', duration_text: '2–3 h', duration_text_en: '2–3 h', duration_minutes: 120, booking_kind: 'rules', min_persons: 1, max_persons: 20, included_persons: 6, extra_person_price: 10, short_description: 'Edullisesti saunomaan oman firman porukalla yleisten vuorojen jälkeen.', short_description_en: 'An affordable sauna session for your company group after the public sessions.' },
];
function businessShiftSlots(now, productId) {
  const at = (d, hh, mm = 0) => { const x = new Date(now()); x.setUTCDate(x.getUTCDate() + d); x.setUTCHours(hh - 2, mm, 0, 0); return x; };
  const row = (rule, d, hh, status) => {
    const start = at(d, hh), end = new Date(start.getTime() + 2 * 36e5);
    const jalki = productId === 49;
    return { rule_id: rule, product_id: productId, label: jalki ? 'Jälkilöylyt yrityksille' : 'Savusaunavuoro yrityksille', label_en: jalki ? 'After session for companies' : 'Smoke sauna for companies', mode: 'exclusive', session_date: start.toLocaleDateString('sv-SE', { timeZone: 'Europe/Helsinki' }), starts_at: start.toISOString(), ends_at: end.toISOString(), status, remaining: status === 'full' ? 0 : 20, min_persons: 1, max_persons: 20, price_mode: jalki ? 'base_plus_extra' : 'fixed', unit_price: null, base_price: jalki ? 250 : 350, included_persons: jalki ? 6 : null, extra_person_price: jalki ? 10 : null };
  };
  const base = productId === 49 ? 4900 : 4800;
  const hh = productId === 49 ? 19 : 14;
  return [row(base + 1, 1, hh, 'available'), row(base + 2, 2, hh, 'available')];
}
// Oma saunavuoro (25) ja sen yritysversio (48): jokainen kesto on oma sääntörivinsä samalla alulla (kuten tuotannossa). Vain UI:n ja testauksen mock, ei varauslogiikkaa.
// booking_318: la ja su aloitus vain 13.00 (kestot 1–6 h + 9 h) tai 14.00 (kestot 1–5 h). Arki (booking_319): alut 14.00 (2/5/7 h) ja 16.00 (3/5 h). Sunnuntaina osa 13.00-vuoroista täynnä (1–3 h).
// Hinnat ja "sis. 8 hlö, lisähenkilö +10 €" tulevat riveiltä (base_price / included_persons / extra_person_price), ei kovakoodattua tekstiä.
const OWN_PRICE = { 1: 350, 2: 600, 3: 950, 4: 1300, 5: 1650, 6: 2000, 9: 2300 };   // booking_318: lauantai
const SUN_PRICE = { 1: 300, 2: 550, 3: 850, 4: 1150, 5: 1450, 6: 1750, 9: 2000 };   // booking_318: sunnuntai
// Arki (booking_319): alut 14.00 (2/5/7 h) ja 16.00 (3/5 h). Kuluttajahinnat tuote 25: ma–to 14.00: 250/650/820, 16.00: 420/600; pe 14.00: 300/720/900, 16.00: 420/650.
const WEEKDAY_PRICE = { 14: { 2: 250, 5: 650, 7: 820 }, 16: { 3: 420, 5: 600 } };
const FRIDAY_PRICE = { 14: { 2: 300, 5: 720, 7: 900 }, 16: { 3: 420, 5: 650 } };
const OWN_PLAN = {   // viikonpäivä (0 = su) → [alkutunti, [kestot h], täynnä-kestot h]
  6: [[13, [1, 2, 3, 4, 5, 6, 9], [5]], [14, [1, 2, 3, 4, 5], []]],
  0: [[13, [1, 2, 3, 4, 5, 6, 9], [1, 2, 3]], [14, [1, 2, 3, 4, 5], []]],
  weekday: [[14, [2, 5, 7], []], [16, [3, 5], []]],
};
const helsinkiIso = (date, hh) => {
  for (const off of [2, 3]) {
    const d = new Date(Date.parse(`${date}T${String(hh).padStart(2, '0')}:00:00Z`) - off * 36e5);
    if (+new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Helsinki', hour: '2-digit', hourCycle: 'h23' }).format(d) === hh) return d;
  }
  return new Date(Date.parse(`${date}T${String(hh).padStart(2, '0')}:00:00Z`) - 2 * 36e5);
};
function ownShiftSlots(productId, from, to) {
  const biz = productId === 48, out = [];
  for (let t0 = Date.parse(`${from}T12:00:00Z`); t0 <= Date.parse(`${to}T12:00:00Z`); t0 += 864e5) {
    const date = new Date(t0).toISOString().slice(0, 10), dow = new Date(t0).getUTCDay();
    for (const [hh, durs, fullDurs] of OWN_PLAN[dow === 6 || dow === 0 ? dow : 'weekday']) {
      for (const d of durs) {
        const start = helsinkiIso(date, hh), full = fullDurs.includes(d);
        out.push({ rule_id: productId * 100000 + dow * 10000 + hh * 100 + d, product_id: productId, label: biz ? 'Savusaunavuoro yrityksille' : 'Oma saunavuoro', label_en: biz ? 'Smoke sauna for companies' : 'Private session', mode: 'exclusive', session_date: date,
          starts_at: start.toISOString(), ends_at: new Date(start.getTime() + d * 36e5).toISOString(), status: full ? 'full' : 'available', remaining: full ? 0 : 20, min_persons: 1, max_persons: 20,
          price_mode: 'base_plus_extra', unit_price: null, base_price: (dow >= 1 && dow <= 5 && !biz ? (dow === 5 ? FRIDAY_PRICE : WEEKDAY_PRICE)[hh][d] : (dow === 0 ? SUN_PRICE : OWN_PRICE)[d]) ?? OWN_PRICE[d], included_persons: 8, extra_person_price: 10 });
      }
    }
  }
  return out;
}
const PRIV_DEMO = [
  { id: 25, slug: 'oma-saunavuoro', name: 'Oma saunavuoro', name_en: 'Private sauna session', category: 'private_sauna', sale_kind: 'private_shift', price: 220, price_type: 'from', duration_text: '2 h', duration_text_en: '2 h', booking_kind: 'rules', min_persons: 1, max_persons: 20, short_description: 'Koko miljöö omaan käyttöön.', short_description_en: 'The whole setting for your group.' },
  { id: 26, slug: 'jalkiloylyt', name: 'Savusaunan jälkilöylyt', name_en: 'After Session Sauna', category: 'private_sauna', sale_kind: 'private_shift', price: 180, price_type: 'from', duration_text: '2 h', duration_text_en: '2 h', booking_kind: 'rules', min_persons: 1, max_persons: 20, included_persons: 6, extra_person_price: 10, short_description: 'Yleisten vuorojen jälkeen pehmeät jälkilöylyt.', short_description_en: 'Soft after-session löyly after the public sessions.' },
];
function privDemoSlots(now, productId) {
  const at = (d, hh, mm = 0) => { const x = new Date(now()); x.setUTCDate(x.getUTCDate() + d); x.setUTCHours(hh - 2, mm, 0, 0); return x; };
  const row = (rule, d, hh, status) => {
    const start = at(d, hh), end = new Date(start.getTime() + (hh === 19 ? 3 : 2) * 36e5);
    const jalki = productId === 26;
    return { rule_id: rule, product_id: productId, label: jalki ? 'Jälkilöylyt' : 'Oma saunavuoro', label_en: jalki ? 'After session' : 'Private session', mode: 'exclusive', session_date: start.toLocaleDateString('sv-SE', { timeZone: 'Europe/Helsinki' }), starts_at: start.toISOString(), ends_at: end.toISOString(), status, remaining: status === 'full' ? 0 : 20, min_persons: 1, max_persons: 20, price_mode: jalki ? 'base_plus_extra' : 'fixed', unit_price: null, base_price: jalki ? 250 : 220, included_persons: 6, extra_person_price: 10 };
  };
  const base = productId === 26 ? 2600 : 2500;
  return [row(base + 1, 2, 19, 'available'), row(base + 2, 2, 16, 'full')];
}
function eventDemoSlots(now) {
  const at = (d, hh, mm = 0) => { const x = new Date(now()); x.setUTCDate(x.getUTCDate() + d); x.setUTCHours(hh - 2, mm, 0, 0); return x; };
  const row = (rule, d, hh, mm, status, remaining) => {
    const start = at(d, hh, mm), end = new Date(start.getTime() + 90 * 60e3);
    return { rule_id: rule, product_id: 31, label: null, label_en: null, mode: 'shared', session_date: start.toLocaleDateString('sv-SE', { timeZone: 'Europe/Helsinki' }), starts_at: start.toISOString(), ends_at: end.toISOString(), status, remaining, min_persons: 1, max_persons: 12, price_mode: 'per_person', unit_price: 59, base_price: null };
  };
  // +15 yksi aika, +22 kaksi aikaa (toinen täynnä), +29 kokonaan täynnä
  return [row(9311, 15, 18, 0, 'available', 8), row(9312, 22, 16, 0, 'available', 6), row(9313, 22, 18, 30, 'full', 0), row(9314, 29, 18, 0, 'full', 0)];
}
function trainingProduct() {
  return {
    id: 22601, slug: 'sauna-healing', name: 'Sauna healing', name_en: 'Sauna healing', category: 'training', sale_kind: 'other',
    price: 200, price_type: 'deposit', deposit: true, listed: false, deposit_amount: 200, course_price: 1500,
    duration_text: '5 päivää', duration_text_en: '5 days', duration_minutes: 7200,
    short_description: 'Viiden päivän saunaparannuskurssi. Varausmaksu maksetaan verkossa.',
    short_description_en: 'A five-day sauna healing course. The reservation fee is paid online.',
    description: 'Kurssin loppusumma laskutetaan myöhemmin. Valitse aloitusjakso.',
    description_en: 'The course balance is invoiced later. Choose a start block.',
    booking_kind: 'rules', min_persons: 1, max_persons: 6,
    training_addons: [{ code: 'single_room', price: 200 }, { code: 'internship', price: 500 }],
  };
}
function trainingSlots(now) {
  const at = (d, hh) => { const x = new Date(now()); x.setUTCDate(x.getUTCDate() + d); x.setUTCHours(hh - 2, 0, 0, 0); return x; };
  const row = (rule, d, days, status, remaining) => {
    const start = at(d, 10), end = new Date(start.getTime() + days * 864e5);
    return { rule_id: rule, product_id: 22601, label: `Sauna healing ${rule - 22609}`, label_en: `Sauna healing ${rule - 22609}`, mode: 'shared', session_date: start.toLocaleDateString('sv-SE', { timeZone: 'Europe/Helsinki' }), starts_at: start.toISOString(), ends_at: end.toISOString(), status, remaining, min_persons: 1, max_persons: 6, price_mode: 'per_person', unit_price: 200, base_price: null };
  };
  // 22610 täynnä (kurssinäkymä: harmaa päivänappi), 22612 kaksijaksoinen (public_training_checkout.segments)
  return [row(22610, 10, 2, 'full', 0), row(22611, 21, 5, 'available', 3), row(22612, 70, 14, 'available', 6)];
}
const MUTATING = new Set(['public_create_treatment_booking', 'public_change_treatment_booking']);
// scenario=pay|pay-prod|pay-off: vahvistussivun maksuvalinta (MobilePay + lahjakortti) – maksutila, lahjakortit ja mobilepay-funktiot tulevat order-mock.js:stä (sama mock kuin tilaussivulla); mpResult = paluutulos (paid|failed|pending|…).
// Demo ilman omaa varausta: tuntematon token → valmis maksamaton varaus (vahvistussivu: /varaa/vahvistus/?mock=1&scenario=pay#<mikä tahansa uuid>).
const PAY_RPC = new Set(['public_payment_options', 'public_checkout_payment_options', 'public_confirm_pay_later', 'public_gift_card_packages', 'public_check_gift_card', 'public_apply_gift_card', 'public_get_order_gift_cards', 'public_resolve_gift_code', 'public_submit_voucher_claim', 'public_get_order_voucher_claims', 'public_update_voucher_claim_code']);
export function createShopMock({ storage = globalThis.sessionStorage, now = () => Date.now(), fail = null, scenario = '', mpResult = '' } = {}) {
  const pay = /^pay(-prod|-off)?$/.test(scenario) || isHoldScenario(scenario) ? createOrderMock({ scenario, mpResult, ...holdMockParams() }) : null;   // hold* = kassan paikanpito (hold-mock.js)
  const waitlistKey = 'booking.shopmock.waitlist.v1';
  const waitlist = new Map();
  try { for (const row of JSON.parse(storage?.getItem(waitlistKey) || '[]')) waitlist.set(row.token, row); } catch { /* mock toimii myös ilman sessionStoragea */ }
  const saveWaitlist = () => { try { storage?.setItem(waitlistKey, JSON.stringify([...waitlist.values()])); } catch { /* storage pois */ } };
  const annualSale = /[?&]annual=1(&|$)/.test(globalThis.location?.search || '');
  const mockDay = (n) => new Date(now() + n * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Helsinki' });   // vuosikortin alkupäivät (booking_357)
  const quietOn = /[?&]quiet=1(&|$)/.test(globalThis.location?.search || '');   // booking_162
  const eventsOn = /[?&]events=1(&|$)/.test(globalThis.location?.search || '');   // tapahtuman päivänapit: myynnissä oleva Perinnesaunotusilta (oletus pois, muut mockit ennallaan)
  const privOn = /[?&]priv=1(&|$)/.test(globalThis.location?.search || '');   // yksityisvuoro + jälkilöylyt (koko tila, ei "N vapaana")
  // booking_166: ?ritual=1 → yleinen vuoro (kb 1) + saunarituaali lisäpalveluna (ritual-addon-mock.js); oletus pois (muut mockit ennallaan)
  const ritual = /[?&]ritual=1(&|$)/.test(globalThis.location?.search || '') ? createRitualMock({ storage, now, fail }) : null;
  const noTimes = fail === 'notimes';   // ?mock=1&fail=notimes: public_treatment_availability palauttaa aina tyhjän ("Ei vapaita aikoja" -tila)
  let failOnce = ['option_required', 'invalid_option', 'online_payment_unavailable', 'too_many_pending'].includes(fail) ? fail : null;
  let trainingBooking = null;
  try { restoreBookings(JSON.parse(storage?.getItem(KEY) || 'null')); } catch { /* tyhjä alku */ }
  const save = () => { try { storage?.setItem(KEY, JSON.stringify(snapshotBookings())); } catch { /* ei säilytystä */ } };
  const missing = (name) => new ApiError(`Could not find the function booking.${name} in the schema cache`, { status: 404, code: 'PGRST202' });
  const canned = (po) => ({ ok: true, order_no: po.order_no, status: po.status, payment_status: po.payment_status, total: po.total, currency: 'EUR', created_at: po.created_at, first_name: po.first_name, customer_kind: po.customer_kind || 'private', invoice_method: po.invoice_method ?? null,
    items: [{ product_name: 'Yleinen saunavuoro', quantity: 1, line_total: po.total, vat_rate: 25.5, product_id: 1, rule_id: null, starts_at: po.reservations[0].starts_at, ends_at: po.reservations[0].ends_at, persons: 2, mode: 'slots', status: 'confirmed', hold_expires_at: null, option: null }],
    addons: [], payment_methods: [], booking_kind: 'slots', can_change: false, change_deadline: null, change_hours_before: 48 });
  async function rpc(name, args = {}) {
    if (scenario === 'invoice_locked' && name === 'public_cancel_booking') return { ok: false, code: 'order_invoiced', message: 'Tilaus on laskutettu. Peruutus tehdään henkilökunnan kautta.' };
    if (pay && PAY_RPC.has(name)) return pay.rpc(name, args);
    if (pay && name === 'public_get_booking') {
      const po = await pay.rpc('public_get_order', { p_token: args.p_token }), r = treatmentRpc(name, args, now());
      const b = r ? r.body : canned(po);
      const CK = ['checkout_state', 'awaiting_payment', 'hold_kind', 'hold_expires_at', 'seconds_left', 'server_now', 'remaining_amount', 'payment_in_progress'];
      return { ...b, status: po.status, payment_status: po.payment_status, total: po.total, paid: po.paid, unpaid: po.unpaid, ...(pay.hold ? { ...Object.fromEntries(CK.map((k) => [k, po[k]])), payment_methods: pay.hold.methods() } : {}) };
    }
    if (ritual) {
      const rr = ritual(name, args);
      if (rr !== undefined) return rr;
      if (name === 'public_catalog' || name === 'public_catalog_for') return [SHARED_PRODUCT, ...(await rpc(name === 'public_catalog' ? '__catalog' : '__catalog_for', args))];
      if (name === 'public_availability_all') return [...ritual('public_availability', { ...args, p_product_id: 1 }).map((r) => ({ ...r, product_id: 1 })), ...(await rpc('__availability_all', args))];
    }
    switch (name) {
      case '__catalog': return catalogEntries();
      case '__catalog_for': return pickCatalog(catalogEntries(), args.p_audience);
      case 'public_join_waitlist': {
        const token = globalThis.crypto?.randomUUID?.() || '11111111-1111-4111-8111-' + String(waitlist.size + 1).padStart(12, '0');
        const old = [...waitlist.values()].find((x) => x.rule_id === +args.p_rule_id && x.date === args.p_date && x.email === String(args.p_email || '').toLowerCase() && x.status !== 'cancelled');
        const row = old || { token, rule_id: +args.p_rule_id, date: args.p_date, email: String(args.p_email || '').toLowerCase() };
        const eventJoin = +args.p_rule_id === 9101;
        if (eventJoin && args.p_privacy_consent !== true) return { ok: false, code: 'privacy_required' };
        if (!eventJoin) { if (+args.p_persons > 6) return { ok: false, code: 'invalid_persons' }; }   // booking_134: 1–6
        if (!eventJoin && (!Number.isInteger(+args.p_persons) || +args.p_persons < 1)) return { ok: false, code: 'invalid_persons' };
        if (eventJoin && (!Number.isInteger(+args.p_persons) || +args.p_persons < 1 || +args.p_persons > 12)) return { ok: false, code: 'invalid_persons' };
        row.persons = +args.p_persons; row.status = 'waiting';
        waitlist.set(row.token, row); saveWaitlist();
        return { ok: true, token: row.token, persons: row.persons, kind: eventJoin ? 'event' : 'general', starts_at: `${args.p_date}T14:00:00Z`, ends_at: `${args.p_date}T17:00:00Z` };
      }
      case 'public_waitlist_claim': {   // booking_134: mockissa paikkoja riittää aina, jos jonovaraus on voimassa
        const row = waitlist.get(args.p_token);
        if (!row || row.status === 'cancelled') return { ok: false, code: 'not_found' };
        return { ok: true, rule_id: row.rule_id, product_id: row.product_id ?? null, session_date: row.date, persons: row.persons, enough: true };
      }
      case 'public_leave_waitlist': {
        const row = waitlist.get(args.p_token);
        if (row) { row.status = 'cancelled'; saveWaitlist(); }
        return { ok: true, cancelled: !!row };
      }
      // vuosikortti (booking_142): ?mock=1&annual=1 näyttää myynnin (oletus pois kuten tuotannossa); osto ohjaa tilaussivun mockiin (scenario=annual)
      // booking_356: max_quantity, code_modes, default_code_mode, max_persons_per_card; osto p_quantity/p_code_mode (puuttuu = 1 kortti, vanha kutsu)
      case 'public_annual_card_offer': return annualSale ? { available: true, product_id: 43, name: 'Vuosikortti', name_en: 'Annual card', price: 290, vat_rate: 25.5, valid_months: 12,
        max_quantity: 10, code_modes: ['shared', 'separate'], default_code_mode: 'shared', max_persons_per_card: 1,
        max_start_days: 180, min_start_date: mockDay(0), max_start_date: mockDay(180), separate_requires_holders: true } : { available: false };
      case 'public_buy_annual_card': {
        if (!annualSale) return { ok: false, code: 'sale_disabled', message: 'Vuosikorttien verkkomyynti ei ole käytössä' };
        const q = args.p_quantity == null ? 1 : Number(args.p_quantity), mode = args.p_code_mode == null ? 'shared' : String(args.p_code_mode);
        if (!Number.isInteger(q) || q < 1 || q > 10) return { ok: false, code: 'invalid_quantity', max_quantity: 10, message: 'Vuosikortteja voi ostaa kerralla 1–10' };
        if (!['shared', 'separate'].includes(mode)) return { ok: false, code: 'invalid_code_mode', message: 'Tuntematon koodimuoto' };
        // booking_357: alkupäivä ja haltijat kuten palvelin (holder_index 1 = ensimmäinen haltija; ostaja, jos p_holders = N−1)
        const sd = args.p_start_date ?? null;
        if (sd != null && (sd < mockDay(0) || sd > mockDay(180))) return { ok: false, code: 'invalid_start_date', min_start_date: mockDay(0), max_start_date: mockDay(180) };
        let holders = null;
        if (q > 1 && mode === 'separate') {
          let hs = Array.isArray(args.p_holders) ? args.p_holders : [];
          if (hs.length === q - 1) hs = [{ name: args.p_name, email: args.p_email, phone: args.p_phone }, ...hs];
          else if (hs.length !== q) return { ok: false, code: 'invalid_holders', holders_expected: q - 1, holders_expected_all: q };
          const seen = [];
          for (const [k, x] of hs.entries()) {
            const i = k + 1, nm = String(x?.name || '').trim(), em = String(x?.email || '').trim().toLowerCase(), ph = String(x?.phone || '').trim();
            if (nm.length < 2) return { ok: false, code: 'holder_invalid_name', holder_index: i };
            if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em) || em.endsWith('@virhe.test')) return { ok: false, code: 'holder_invalid_email', holder_index: i };   // @virhe.test = palvelimen hylkäys (testi)
            if (!/^[0-9+()\- ]{6,30}$/.test(ph)) return { ok: false, code: 'holder_invalid_phone', holder_index: i };
            if (seen.includes(em)) return { ok: false, code: 'holder_duplicate', holder_index: i };
            seen.push(em);
          }
          holders = hs.map((x, k) => ({ index: k + 1, name: String(x.name).trim(), is_buyer: String(x.email).trim().toLowerCase() === String(args.p_email || '').trim().toLowerCase() }));
        }
        return { ok: true, order_no: 9142, token: '00000000-0000-4000-8000-000000000142', status: 'pending', total: 290 * q, quantity: q, unit_price: 290, code_mode: q === 1 ? 'shared' : mode,
          start_date: sd, holders, max_persons: q === 1 || mode === 'shared' ? q : 1, payment_mode: 'pay_later' };
      }
      // Kassan koodi (mock): OMA01 = vuosikortti, omistaja omistaja@test.fi (tyhjä yhteystieto ohittaa omistajatarkistuksen kuten palvelin);
      // RAJA01 = annual_card_limit, TURVE01 = annual_card_product, RYHMA03 = yhteinen koodi 3 hengelle (booking_356), ALKAA01 = alkaa myöhemmin (annual_card_not_started, booking_357), muut = invalid_code. Ei tallenna mitään.
      case 'public_check_code': {
        const c = String(args.p_code || '').toUpperCase(), email = String(args.p_email || '').trim().toLowerCase();
        if (c === 'RAJA01') return { ok: false, code: 'annual_card_limit' };
        if (c === 'TURVE01') return { ok: false, code: 'annual_card_product' };
        if (c === 'ALKAA01') return { ok: false, code: 'annual_card_not_started', valid_from: mockDay(30), message: 'Vuosikortti on voimassa myöhemmin' };
        if (c !== 'OMA01' && c !== 'RYHMA03') return { ok: false, code: 'invalid_code' };
        if (email && email !== 'omistaja@test.fi') return { ok: false, code: 'annual_card_customer_mismatch' };
        const seats = c === 'RYHMA03' ? 3 : 1, p = Math.min(Math.max(Number(args.p_persons) || 1, 1), seats);
        return { ok: true, type: 'annual_card', code: c, persons: p, min_persons: 1, max_persons: seats, seats, valid_from: mockDay(-1), addons_allowed: false, subtotal: 29 * p, discount: 29 * p, total: 0, discount_source: 'code' };
      }
      case 'public_catalog': return [...catalogEntries(), ...(eventsOn ? [EVENT_DEMO] : []), ...(privOn ? PRIV_DEMO : [])];
      case 'public_catalog_for': {
        const rows = [...pickCatalog(catalogEntries(), args.p_audience), ...(eventsOn ? [EVENT_DEMO] : []), ...(privOn ? PRIV_DEMO : [])];
        // Julkinen tapahtuma (events=1) ja kuluttajan yksityisvuorot eivät kuulu yrityskalenteriin.
        return args.p_audience === 'business' ? [...BUSINESS_SHIFTS] : rows;
      }
      case '__availability_all':
      case 'public_availability_all': {
        const catalog = pickCatalog(catalogEntries(), args.p_audience);
        const base = catalog.filter((p) => p.booking_kind !== 'slots').flatMap((p) => {
          const response = treatmentRpc('public_availability', { p_product_id: p.id, p_from: args.p_from, p_to: args.p_to }, now());
          return Array.isArray(response?.body) ? response.body.map((r) => ({ ...r, product_id: +p.id })) : [];
        });
        if (args.p_audience !== 'business') return base;
        const extra = [...ownShiftSlots(48, args.p_from, args.p_to), ...businessShiftSlots(now, 49).filter((r) => r.session_date >= args.p_from && r.session_date <= args.p_to)];
        return [...base, ...extra];
      }
      // booking_162: hiljaisten aikojen ale vain ?quiet=1 (oletus pois kuten tuotannossa)
      case 'public_quiet_offers': {
        if (!quietOn) return [];
        const rows = await rpc('public_availability_all', { p_from: args.p_from, p_to: args.p_to, p_audience: args.p_audience });
        return mockQuietOffers(rows, now());
      }
      case 'public_settings': return { public_booking_enabled: true, public_treatment_horizon_days: 14 };
      case 'public_product_images': return mockProductImages(globalThis.location?.search || '');
      // booking_158: tapahtumat myynti suljettuna (events.sale_enabled = false) → kaikki kerrat 'closed'; ?mock=1 → #/tuote/perinnesaunotusilta
      case 'public_product_by_slug': {
        if (args.p_slug !== 'sauna-healing') return null;
        return trainingProduct();
      }
      case 'public_training_checkout': {
        const full = String(args.p_date || '').endsWith('01');
        const two = +args.p_rule_id === 22612 ? trainingSlots(now).find((r) => r.rule_id === 22612) : null;
        const half = two ? new Date((Date.parse(two.starts_at) + Date.parse(two.ends_at)) / 2) : null;
        const segments = two ? [
          { position: 1, rule_id: 22612, label: 'Jakso 1', label_en: 'Part 1', starts_at: two.starts_at, ends_at: new Date(half.getTime() - 3 * 864e5).toISOString() },
          { position: 2, rule_id: 22613, label: 'Jakso 2', label_en: 'Part 2', starts_at: half.toISOString(), ends_at: two.ends_at },
        ] : [];
        return { ok: true, rule_id: +args.p_rule_id, course_price: 1500, deposit_amount: 200, single_rooms_remaining: full ? 0 : 2, segments,
          addons: [{ code: 'single_room', price: 200, remaining: full ? 0 : 2, available: !full }, { code: 'internship', price: 500, available: true }] };
      }
      case 'public_create_training_signup': {
        if (args.p_privacy_consent !== true) return { ok: false, code: 'privacy_required', message: 'Tietosuojasuostumus puuttuu' };
        const addons = args.p_addons || [];
        const addonSum = (addons.includes('single_room') ? 200 : 0) + (addons.includes('internship') ? 500 : 0);
        const total = 1500 + addonSum;
        const token = '00000000-0000-4000-8000-000000000226';
        const start = new Date(now() + 21 * 864e5); start.setUTCHours(8, 0, 0, 0);
        const end = new Date(start.getTime() + 5 * 864e5);
        const training = { course_price: 1500, addons_total: addonSum, total, deposit_paid: 200, remaining: total - 200, addons: addons.map((code) => ({ code, price: code === 'single_room' ? 200 : 500 })) };
        trainingBooking = { ok: true, order_no: 22601, token, status: 'pending', payment_status: 'unpaid', total: 200, currency: 'EUR', can_change: false, change_deadline: null, change_hours_before: 48,
          items: [{ product_name: 'Sauna healing', product_id: 22601, quantity: 1, line_total: 200, vat_rate: 25.5, persons: 1, starts_at: start.toISOString(), ends_at: end.toISOString(), rule_id: +args.p_rule_id, status: 'pending', mode: 'shared' }],
          addons: [], training };
        return { ok: true, order_no: 22601, token, status: 'pending', total: 200, payment_mode: 'hold_until_paid', checkout_state: 'awaiting_payment', awaiting_payment: true, hold_kind: 'checkout', training };
      }
      case 'public_events': {
        const at = (d, hh, mm = 0) => { const x = new Date(now()); x.setUTCDate(x.getUTCDate() + d); x.setUTCHours(hh - 2, mm, 0, 0); return x.toISOString(); };
        return [
          { product_id: 9101, slug: 'kekri-taynna', name: 'Sipoonjoen Kekri', name_en: 'Sipoonjoki Kekri', description_short: 'Kekrijuhla on täynnä. Voit liittyä jonoon.', description_short_en: 'The Kekri feast is full. You can join the waiting list.', price: 79, price_text: null, image_path: null, image_alt: null, category: 'event', sale_open: true,
            occurrences: [{ rule_id: 9101, starts_at: at(14, 15), ends_at: at(14, 19), label: null, label_en: null, status: 'full', remaining: 0, price: 79 }] },
          { product_id: 31, slug: 'perinnesaunotusilta', name: 'Perinnesaunotusilta', name_en: 'Traditional sauna evening', description_short: 'Perinteinen saunotusilta savusaunassa.', description_short_en: 'A traditional sauna evening in the smoke sauna.', price: 69, price_text: null, image_path: null, image_alt: null, category: 'event', sale_open: false,
            occurrences: [{ rule_id: 9001, starts_at: at(21, 16), ends_at: at(21, 19), label: null, label_en: null, status: 'closed', remaining: null, price: 69 }, { rule_id: 9002, starts_at: at(49, 16), ends_at: at(49, 19), label: 'Joulun perinnesaunotus', label_en: 'Christmas sauna evening', status: 'closed', remaining: null, price: 69 }] },
          { product_id: 33, slug: 'saunottajakoulutus', name: 'Saunottajakoulutus', name_en: 'Sauna host training', description_short: null, description_short_en: null, price: 390, price_text: null, image_path: null, image_alt: null, category: 'training', sale_open: false,
            occurrences: [{ rule_id: 9003, starts_at: at(35, 9), ends_at: at(36, 16), label: null, label_en: null, status: 'closed', remaining: null, price: 390 }] },
        ];
      }
      case 'public_addons': return ADDONS;   // lisäpalvelut (booking_61: pyyhe resurssivaraukselle, tuote 7); sama muoto kuin tuotannon public_addons()
      case 'public_payment_options': return { ok: true, online_enabled: false, methods: [] };
      case 'public_checkout_payment_options': return { ok: true, mobilepay_enabled: false, gift_card_redeem_enabled: false, methods: [] };
      case 'public_get_booking': {
        if (trainingBooking && args.p_token === trainingBooking.token) return trainingBooking;
        if (scenario === 'invoice_locked') {
          const start = new Date(now() + 5 * 864e5).toISOString();
          return { ok: true, order_no: 185, status: 'pending', payment_status: 'invoiced', invoice_locked: true, total: 40, currency: 'EUR',
            can_change: true, change_deadline: new Date(now() + 3 * 864e5).toISOString(), change_hours_before: 48,
            items: [{ product_name: 'Yleinen saunavuoro', product_id: 1, quantity: 1, line_total: 40, vat_rate: 25.5, persons: 2, starts_at: start, ends_at: new Date(now() + 5 * 864e5 + 90 * 60e3).toISOString(), rule_id: 1, status: 'confirmed', mode: 'slots' }],
            addons: [] };
        }
        const r = treatmentRpc(name, args, now());
        return r ? r.body : { ok: false, code: 'not_found', message: 'Varausta ei löytynyt' };
      }
      default: {
        if (name === 'public_availability' && +args.p_product_id === 48) return ownShiftSlots(48, args.p_from, args.p_to);
        if (name === 'public_availability' && +args.p_product_id === 49) {
          return businessShiftSlots(now, 49).filter((r) => r.session_date >= args.p_from && r.session_date <= args.p_to);
        }
        if (name === 'public_availability' && privOn && +args.p_product_id === 25) return ownShiftSlots(25, args.p_from, args.p_to);
        if (name === 'public_availability' && privOn && +args.p_product_id === 26) {
          return privDemoSlots(now, +args.p_product_id).filter((r) => r.session_date >= args.p_from && r.session_date <= args.p_to);
        }
        if (name === 'public_availability' && +args.p_product_id === 22601) {
          return trainingSlots(now).filter((r) => r.session_date >= args.p_from && r.session_date <= args.p_to);
        }
        if (name === 'public_availability' && eventsOn && +args.p_product_id === 31) {
          return eventDemoSlots(now).filter((r) => r.session_date >= args.p_from && r.session_date <= args.p_to);
        }
        if (name === 'public_availability' && +args.p_product_id === 9101) {
          const start = new Date(now()); start.setUTCDate(start.getUTCDate() + 14); start.setUTCHours(13, 0, 0, 0);
          const end = new Date(start.getTime() + 4 * 36e5);
          const day = start.toLocaleDateString('sv-SE', { timeZone: 'Europe/Helsinki' });
          return [{ rule_id: 9101, product_id: 9101, label: 'Kekri', label_en: 'Kekri', mode: 'shared', session_date: day, starts_at: start.toISOString(), ends_at: end.toISOString(), status: 'full', remaining: 0, min_persons: 1, max_persons: 12, price_mode: 'per_person', unit_price: 79, base_price: null }];
        }
        if (failOnce && MUTATING.has(name)) { const code = failOnce; failOnce = null; return { ok: false, code, message: code === 'option_required' ? 'Valitse hoito' : code === 'invalid_option' ? 'Valittu hoito ei kelpaa' : HOLD_ERRORS[code] }; }
        if (noTimes && name === 'public_treatment_availability') return [];
        const r = treatmentRpc(name, args, now());
        if (!r) throw missing(name);
        if (r.status >= 400) throw new ApiError(r.body.message, { status: r.status, code: r.body.details || r.body.code, details: r.body });
        if (MUTATING.has(name)) save();
        if (pay?.hold && name === 'public_create_treatment_booking' && r.body?.ok) pay.hold.restart();   // kassa luo pidon: laskuri alkaa nollasta
        return r.body;
      }
    }
  }
  return { rpc, mpFetch: pay ? pay.mpFetch : undefined };
}
