// Alennus- ja vuosikorttikoodien DOM-riippumaton logiikka (paketti 10 / booking_142). Palvelin on ainoa totuus: hinnat, alennus ja ALV
// lasketaan tietokannassa (public_check_code / public_create_booking_code). Tämän tiedoston laskenta on vain mockia ja testejä varten
// ja noudattaa samaa sääntöä kuin booking._discount_split (prosentti pyöristetään senteiksi, euromäärä enintään kohdesumma,
// jako riveille suhteessa riviin, viimeinen rivi saa pyöristyserotuksen).
import { DISCOUNT_TEXTS } from './discount-texts.js';

export const DISCOUNT_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
// Vuosikortin koodi (booking_354, Joonas 30.11.2026): Suomessa tavatun nisäkkään nimi isoin kirjaimin (ä/ö/å → a/o/a) + kaksi numeroa 00–99,
// esim. ILVES07, HARMAAKUVEMYYRA42. Sanasto = booking.annual_card_code_words (sama järjestys kuin migraatiossa 354; testi vertaa).
// Palvelin arpoo koodin (booking._generate_annual_card_code) ja tarkistaa törmäykset; tämä lista on vain hallinnan Arvo koodi -napille ja mockille.
// Vanhat 10 merkin satunnaiskoodit (esim. TS5DSYAH2X) pysyvät voimassa, joten kentät hyväksyvät edelleen kaikki koodit muodossa CODE_RE.
export const ANNUAL_CODE_WORDS = Object.freeze([
  'SIILI', 'MAAMYYRA', 'METSAPAASTAINEN', 'IDANPAASTAINEN', 'KORPIPAASTAINEN', 'VAIVAISPAASTAINEN', 'KAAPIOPAASTAINEN', 'VESIPAASTAINEN',
  'TUNDRAPAASTAINEN', 'POHJANLEPAKKO', 'VIIKSISIIPPA', 'ISOVIIKSISIIPPA', 'VESISIIPPA', 'RIPSISIIPPA', 'LAMPISIIPPA', 'KORVAYOKKO', 'KIMOLEPAKKO',
  'PIKKULEPAKKO', 'KAAPIOLEPAKKO', 'VAIVAISLEPAKKO', 'ISOLEPAKKO', 'ETELANLEPAKKO', 'METSAJANIS', 'RUSAKKO', 'KANIINI', 'ORAVA', 'LIITOORAVA',
  'SIPERIANMAAORAVA', 'MAJAVA', 'KANADANMAJAVA', 'PIISAMI', 'KOIVUHIIRI', 'METSAHIIRI', 'KELTAKAULAHIIRI', 'JUOVAHIIRI', 'VAIVAISHIIRI', 'KOTIHIIRI',
  'ROTTA', 'MUSTAROTTA', 'METSAMYYRA', 'PUNAMYYRA', 'HARMAAKUVEMYYRA', 'VESIMYYRA', 'PELTOMYYRA', 'LAPINMYYRA', 'KENTTAMYYRA', 'METSASOPULI',
  'TUNTURISOPULI', 'SUSI', 'KETTU', 'NAALI', 'SUPIKOIRA', 'KULTASAKAALI', 'KARHU', 'PESUKARHU', 'ILVES', 'AHMA', 'SAUKKO', 'MAYRA', 'KARPPA',
  'LUMIKKO', 'HILLERI', 'MINKKI', 'VESIKKO', 'NAATA', 'NORPPA', 'SAIMAANNORPPA', 'HARMAAHYLJE', 'KIRJOHYLJE', 'PARTAHYLJE', 'GRONLANNINHYLJE',
  'PYORIAINEN', 'HIRVI', 'PORO', 'METSAPEURA', 'VALKOHANTAPEURA', 'METSAKAURIS', 'KUUSIPEURA', 'SAKSANHIRVI', 'VILLISIKA',
]);
export const ANNUAL_CODE_RE = /^[A-Z]{3,30}[0-9]{2}$/;
export const ANNUAL_CODE_MAX_LENGTH = Math.max(...ANNUAL_CODE_WORDS.map((w) => w.length)) + 2;   // 19 (VAIVAISPAASTAINEN + 2 numeroa)
export const CODE_MAX_LENGTH = 40;   // koodikenttien maxlength = palvelimen raja (_norm_code + ^[A-Z0-9-]{3,40}$)
export const CODE_RE = /^[A-Z0-9-]{3,40}$/;
// sama kuin booking._norm_code (välilyönnit pois, isot kirjaimet) + ääkköset ilman pisteitä (ä/ö/å → A/O/A): asiakas voi kirjoittaa "Mäyrä 12" → MAYRA12.
// Yhdessäkään koodissa ei ole ääkkösiä (rajoite ^[A-Z0-9-]), joten muunnos ei muuta mitään olemassa olevaa koodia.
export const normalizeCode = (code) => String(code ?? '').replace(/\s/g, '').toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
export const validCodeFormat = (code) => CODE_RE.test(normalizeCode(code));
export const isAnimalAnnualCode = (code) => { const n = normalizeCode(code); return ANNUAL_CODE_RE.test(n) && ANNUAL_CODE_WORDS.includes(n.slice(0, -2)); };
export function generatedDiscountCode(random = Math.random) {
  return Array.from({ length: 6 }, () => DISCOUNT_ALPHABET[Math.floor(random() * DISCOUNT_ALPHABET.length)]).join('');
}
// Arvo koodi: sana + kaksi numeroa. random() → [0,1) testejä varten; muuten kryptografinen satunnaisuus (hylkäysotanta → tasajakauma).
function cryptoInt(n) {
  const lim = Math.floor(0x100000000 / n) * n, buf = new Uint32Array(1);
  for (;;) { globalThis.crypto.getRandomValues(buf); if (buf[0] < lim) return buf[0] % n; }
}
export function generatedAnnualCardCode(random) {
  const pick = random ? (n) => Math.min(n - 1, Math.floor(random() * n)) : cryptoInt;
  return ANNUAL_CODE_WORDS[pick(ANNUAL_CODE_WORDS.length)] + String(pick(100)).padStart(2, '0');
}
const r2 = (n) => Math.round(Number(n) * 100) / 100;
// lines: [{ key, product_id, kind: 'reservation'|'addon'|'product', gross }]
export function discountSplit({ kind, value, target_scope = 'order', product_ids = [] }, lines) {
  const ok = (l) => +l.gross > 0 && ['reservation', 'addon', 'product'].includes(l.kind) && (target_scope === 'order' || (product_ids || []).map(Number).includes(Number(l.product_id)));
  const elig = lines.filter(ok);
  const eligible = r2(elig.reduce((a, l) => a + +l.gross, 0));
  if (eligible <= 0) return { eligible: 0, discount: 0, shares: [] };
  const disc = Math.min(Math.max(kind === 'percent' ? r2(eligible * +value / 100) : Math.min(+value, eligible), 0), eligible);
  let left = disc;
  const shares = elig.map((l, i) => {
    let s = i === elig.length - 1 ? left : Math.min(r2(disc * +l.gross / eligible), left);
    s = r2(Math.min(s, +l.gross)); left = r2(left - s);
    return { key: l.key, amount: s };
  });
  return { eligible, discount: r2(disc - left), shares };
}
// Kassan tila: koodi on sidottu henkilömäärään ja lisäpalveluihin; muutos → tarkistus uudelleen.
export const quoteSignature = (persons, addonQty = []) => JSON.stringify([+persons, ...addonQty.map((q) => +q || 0)]);
export const isAnnualQuote = (q) => !!q && q.ok && (q.type === 'annual_card' || q.type === 'annual_code');
export function codeError(lang, res) {
  const E = DISCOUNT_TEXTS[lang === 'en' ? 'en' : 'fi'].codeErrors;
  return E[res?.code] || E.generic;
}
export const CODE_ERROR_CODES = Object.freeze(Object.keys(DISCOUNT_TEXTS.fi.codeErrors).filter((k) => k !== 'generic'));
export const isCodeError = (code) => CODE_ERROR_CODES.includes(code);

// Oma ja Johku-lahjakortti: 12 merkkiä merkistöstä 3479ACEFHJKLMNPRTUVWXY (booking_43, _gc_random_code alkaa HH:lla).
// Kumppani vain varmalla muodolla (booking._vc_guess, confidence high): KK… = Kokemuskauppa, OK + 5 numeroa + 3 kirjainta = Offerilla.
// Elämyslahjat-arvaus (mikä tahansa 12-merkkinen, jossa on muita kirjaimia) ei ole varma: alennuskoodi voi näyttää samalta.
// Ei kutsuta public_check_gift_card / public_resolve_gift_code: ne palauttavat saldon ja kortin tiedot.
const OWN_GIFT_RE = /^[3479ACEFHJKLMNPRTUVWXY]{12}$/;
const OFFERILLA_RE = /^OK[0-9]{5}[A-Z]{3}$/;
export const giftCodeNorm = (code) => String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export function looksLikeGiftCard(code) {
  const n = giftCodeNorm(code);
  if (isAnimalAnnualCode(n)) return false;   // booking_354: esim. PARTAHYLJE37 osuu lahjakortin merkistöön, mutta on vuosikorttikoodi
  if (OWN_GIFT_RE.test(n)) return true;
  if (n.length < 6 || n.length > 24) return false;
  return /^KK/.test(n) || OFFERILLA_RE.test(n);
}
// Epäonnistunut public_check_code. Lahjakortin muoto + koodia ei löytynyt (tai tarkistus ei vastannut) → lahjakorttiviesti.
// Tunnettu alennus-/vuosikorttivirhe (vanhentunut, ei koske tuotetta, väärä asiakas, …) jää ennalleen: koodi löytyi sieltä.
export function codeFailText(lang, res, entered) {
  const texts = DISCOUNT_TEXTS[lang === 'en' ? 'en' : 'fi'];
  const code = res?.code;
  const known = texts.codeErrors[code];
  if (looksLikeGiftCard(entered) && code !== 'rate_limited' && (code === 'invalid_code' || code === 'generic' || !known)) return texts.codeGiftIsCard;
  return known || texts.codeErrors.generic;
}

// Kassan koodiportti (DEV-testi 30.11.2026: hylätyn vuosikorttikoodin jälkeen asiakas pääsi jatkamaan normaalihinnalla huomaamattaan).
// Kentässä oleva koodi estää jatkamisen, kunnes se on hyväksytty tälle varaukselle tai poistettu selvällä toiminnolla.
//   typed    = koodikentän sisältö, applied = hyväksytty koodi ('' jos ei), rejected = viimeksi hylätty koodi ('' jos ei),
//   checking = tarkistus kesken, fresh = hyväksyntä laskettu nykyisille tiedoille (henkilöt, lisäpalvelut, yhteystiedot).
// Palauttaa null (saa jatkaa) tai syyn: 'checking' | 'rejected' | 'unapplied' | 'stale'. Tyhjä kenttä ilman koodia → null (kuten ennen).
export function codeGate({ typed = '', applied = '', rejected = '', checking = false, fresh = true } = {}) {
  const t = normalizeCode(typed);
  if (checking) return 'checking';
  if (applied) return fresh && (!t || t === applied) ? null : 'stale';
  if (!t) return null;
  return rejected && t === normalizeCode(rejected) ? 'rejected' : 'unapplied';
}
// Yhteystieto osaksi hyväksynnän tunnistetta: vuosikortin omistaja ja asiakaskohtaiset rajat riippuvat sähköpostista ja puhelimesta.
export const contactSignature = (email, phone) => `${String(email ?? '').trim().toLowerCase()}|${String(phone ?? '').replace(/\D/g, '')}`;
