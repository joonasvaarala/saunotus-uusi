// node --test booking/supabase/functions/send-emails/templates.test.mjs
// templates.ts on pelkkää TypeScript-tyyppisyntaksia (ei riippuvuuksia) → ladataan suoraan Node 22.18+ :n tyyppien poistolla.
// Vanhemmalla Nodella (20) testit ohitetaan (CI ajaa ne Node 22:lla, ks. .github/workflows/pages.yml).
import test from 'node:test';
import assert from 'node:assert/strict';

let T = null;
try { T = await import('./templates.ts'); } catch (e) { if (!/ERR_UNKNOWN_FILE_EXTENSION|Unknown file extension/.test(String(e?.code || e))) throw e; }
const R = (...a) => { const m = T.render(...a); return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.replaceAll('\u00a0', ' ')])); };   // NBSP → väli vertailua varten
const skip = T ? false : 'Node ei tue .ts-tuontia (tarvitaan Node >= 22.18)';

const SITE = 'https://saunotus.fi';
const ORDER_URL = `${SITE}/tilaus/?t=3f2b8c1e-7a4d-4e9b-9c55-1d2e3f4a5b6c`;
const PAY_URL = `${SITE}/maksa/?p=9d8c7b6a-1111-4222-8333-444455556666`;
const base = (locale) => ({
  id: 1, locale, to: 'asiakas@example.com', to_name: 'Matti Meikäläinen',
  order: {
    order_no: 15321, order_url: ORDER_URL, total: 134, status: 'confirmed',
    items: [{ name: 'Yleinen vuoro', quantity: 2, line_total: 36, vat_rate: 25.5, kind: 'product' }, { name: 'Pyyhe', quantity: 2, line_total: 6, vat_rate: 25.5, kind: 'addon' }, { name: 'Hieronta 60 min', quantity: 1, line_total: 92, vat_rate: 25.5, kind: 'product' }],
    reservations: [{ product_name: 'Yleinen vuoro', starts_at: '2026-11-07T15:00:00Z', ends_at: '2026-11-07T17:00:00Z', persons: 2, status: 'confirmed' }, { product_name: 'Peruttu', starts_at: '2026-11-08T15:00:00Z', ends_at: '2026-11-08T17:00:00Z', persons: 1, status: 'cancelled' }],
  },
  receipt: { id: 5, receipt_no: '2026-000123', kind: 'receipt', text_body: 'KUITTI 2026-000123\nYleinen vuoro 2 × 18,00 €\nYhteensä 134,00 €', public_token: 'abc', total: 134, issued_at: '2026-11-07T09:30:00Z' },
  payment: { id: 9, amount: 98.5, link_url: PAY_URL, link_expires_at: '2026-11-14T20:00:00Z' },
});
const KINDS = ['order_confirmation', 'payment_link', 'receipt', 'refund_receipt', 'cancel_request_ack', 'order_change'];
const refundData = (locale) => { const d = base(locale); d.receipt = { ...d.receipt, kind: 'refund_receipt', receipt_no: '2026-000124', total: -10, text_body: 'HYVITYSKUITTI 2026-000124\nHyvitys -10,00 €' }; return d; };
const data = (kind, locale) => (kind === 'refund_receipt' ? refundData(locale) : base(locale));
const hrefs = (html) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
const hexes = (html) => [...new Set([...html.matchAll(/#([0-9a-f]{6})\b/gi)].map((m) => m[1].toLowerCase()))];

for (const locale of ['fi', 'en']) for (const kind of KINDS) {
  test(`${kind} ${locale}: aihe, teksti ja HTML täytetty, ei tyhjiä kenttiä`, { skip }, () => {
    const m = R(kind, data(kind, locale), locale);
    for (const f of ['subject', 'text', 'html']) assert.ok(m[f] && m[f].trim().length > 20, `${f} tyhjä`);
    for (const f of ['subject', 'text', 'html']) assert.ok(!/undefined|\bnull\b|NaN|\[object/.test(m[f]), `${f} sisältää tyhjän arvon: ${m[f].match(/.{20}(undefined|null|NaN|\[object).{10}/)?.[0]}`);
    assert.ok(!/[<>]/.test(m.subject) && !/\n/.test(m.subject));
    assert.ok(/15321|2026-00012[34]/.test(m.subject), 'aihe sisältää tilaus-/kuittinumeron');
    assert.ok(!/<[a-z!]/i.test(m.text), 'tekstiversiossa ei HTML:ää');
    assert.ok(m.text.includes('Matti') && m.html.includes('Matti') && !m.text.includes('Meikäläinen'), 'etunimi tervehdyksessä');
    assert.ok(m.text.endsWith('\n'));
  });
  test(`${kind} ${locale}: kieli, linkit, logo ja tyyli`, { skip }, () => {
    const m = R(kind, data(kind, locale), locale), en = locale === 'en';
    assert.ok(m.html.startsWith('<!doctype html><html lang="' + locale + '">'));
    assert.ok(en ? /Hello Matti,/.test(m.text) && /Kind regards,/.test(m.text) : /Hei Matti,/.test(m.text) && /Ystävällisin terveisin,/.test(m.text), 'tervehdys/allekirjoitus kielellä');
    assert.ok(en ? !/Ystävällisin|Kiitos|Tilaus\b/.test(m.text) : !/Kind regards|Thank you|\bOrder\b/.test(m.text), 'ei sekakieltä');
    if (kind === 'payment_link') {
      assert.ok(m.text.includes('Tapio') && m.text.includes('Sipoonjoen Perinnesauna') && !m.text.includes('Havuhattu Oy'), 'maksulinkki allekirjoitetaan Tapiolla');
      assert.ok(m.html.includes('Tapio') && m.html.includes('Havuhattu Oy') && m.html.includes('Sipoonjoen Perinnesauna') && m.html.includes('Hindsbyntie 124'));
    } else {
      assert.ok(!m.text.includes('Tapio'), `${kind}: Tapio vain maksulinkissä`);
      assert.ok(m.text.includes('Havuhattu Oy') && m.html.includes('Havuhattu Oy') && m.html.includes('Sipoonjoen Perinnesauna') && m.html.includes('Hindsbyntie 124'));
    }
    // linkit
    const links = hrefs(m.html);
    assert.ok(links.every((h) => /^(https:\/\/[^\s"]+|mailto:[^\s"]+|tel:\+?\d+)$/.test(h)), `virheellinen linkki: ${links}`);
    assert.ok(links.includes('mailto:savusauna@saunotus.fi'));
    const main = kind === 'payment_link' ? PAY_URL : ORDER_URL;
    assert.ok(links.includes(main), `pääpainike ${main}`); assert.ok(m.text.includes(main), 'linkki myös tekstiversiossa');
    // logo johdetaan tilauslinkin sivustosta
    assert.ok(m.html.includes(`<img src="${SITE}/img/logo-kuitti.png"`), 'logo sivuston osoitteesta');
    assert.ok(/<img [^>]*alt="Havuhattu Oy"/.test(m.html));
    // taulukkopohjainen, ei sinistä
    assert.ok(/<table role="presentation"/.test(m.html) && !/<(div|ul|p|h1)\b/.test(m.html.replace(/<div style="display:none[^>]*>[^<]*<\/div>/, '')), 'taulukkopohja (ei div/ul/p/h1-asettelua)');
    for (const h of hexes(m.html)) { const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)); assert.ok(!(b > r + 24 && b > g + 24), `sinertävä väri #${h}`); }
    assert.ok(m.html.includes('#1f3d2b') && m.html.includes('#efe7d6'), 'tumma vihreä + hiekka');
  });
}

test('tilausvahvistus: varaukset, rivit ja summa; peruttu varaus pois', { skip }, () => {
  const fi = R('order_confirmation', base('fi'));
  assert.equal(fi.subject, 'Tilausvahvistus 15321 – Sipoonjoen Perinnesauna');
  assert.ok(fi.text.includes('Yleinen vuoro: ') && fi.text.includes('2 hlö') && !fi.text.includes('Peruttu'));
  assert.ok(fi.text.includes('2 × Yleinen vuoro 36,00 €') && fi.text.includes('Yhteensä: 134,00 €'));
  assert.ok(fi.html.includes('134,00') && !fi.html.includes('Peruttu'));
  const en = R('order_confirmation', base('en'));
  assert.equal(en.subject, 'Order confirmation 15321 – Sipoonjoen Perinnesauna');
  assert.ok(en.text.includes('Total: 134.00 €') && en.text.includes('2 guests') && en.text.includes('Booking') );
  // aika Helsingin ajassa (15:00Z = 17:00 EET marraskuussa)
  assert.ok(fi.text.includes('17.00–19.00') || fi.text.includes('17:00–19:00'), fi.text);
});

test('tilausvahvistus: monipäiväinen kurssi alusta loppuun, yksipäiväinen ennallaan', { skip }, () => {
  const d = base('fi');
  d.order.reservations = [
    { product_name: 'Retreat', starts_at: '2026-11-30T10:30:00Z', ends_at: '2026-12-04T14:00:00Z', persons: 1, status: 'confirmed' },
    { product_name: 'Yleinen vuoro', starts_at: '2026-11-07T15:00:00Z', ends_at: '2026-11-07T17:00:00Z', persons: 2, status: 'confirmed' },
  ];
  d.order.training = { segments: [{ label: 'Sauna healing', starts_at: '2026-11-30T10:30:00Z', ends_at: '2026-12-04T14:00:00Z' }, { label: 'Vihta', starts_at: '2027-02-08T10:30:00Z', ends_at: '2027-02-12T14:00:00Z' }] };
  const fi = R('order_confirmation', d);
  assert.ok(fi.text.includes('pe 4.12.2026 klo 16.00') && fi.text.includes('pe 12.2.2027 klo 16.00') && fi.text.includes('klo 12.30'), fi.text);
  assert.ok(fi.text.includes('17.00–19.00') || fi.text.includes('17:00–19:00'), fi.text);
  const en = R('order_confirmation', { ...d, locale: 'en' }, 'en');
  assert.ok(en.text.includes('Fri 4 Dec 2026 16:00') && en.text.includes('Fri 12 Feb 2027 16:00'), en.text);
});

test('maksulinkki: summa, linkki ja voimassaolo', { skip }, () => {
  const fi = R('payment_link', base('fi'));
  assert.equal(fi.subject, 'Maksulinkki tilaukseen 15321 – Sipoonjoen Perinnesauna');
  assert.ok(fi.text.includes('98,50 €') && fi.text.includes(PAY_URL) && /voimassa 14\.11\.2026 asti/.test(fi.text));
  assert.ok(fi.text.includes('Tapio') && fi.text.includes('Sipoonjoen Perinnesauna') && !fi.text.includes('Havuhattu Oy'));
  assert.ok(!R('order_confirmation', base('fi')).text.includes('Tapio'));
  const en = R('payment_link', base('en'));
  assert.ok(en.text.includes('98.50 €') && /valid until 14\/11\/2026/.test(en.text) && en.html.includes('Pay now'));
  const d = base('fi'); d.payment.link_url = null; const nolink = R('payment_link', d);
  assert.ok(nolink.text.includes(ORDER_URL), 'varalinkki tilaussivulle');
});

test('kuitti ja hyvityskuitti: PDF-maininta, kuittirunko, hyvitetty summa positiivisena', { skip }, () => {
  const r = R('receipt', base('fi'));
  assert.equal(r.subject, 'Kuitti 2026-000123 – Sipoonjoen Perinnesauna');
  assert.ok(r.text.includes('liitteenä PDF') && r.text.includes('KUITTI 2026-000123') && r.text.includes('Maksettu: 134,00 €') && r.text.includes('Kuittinumero: 2026-000123'));
  assert.ok(r.html.includes('white-space:pre-wrap') && r.html.includes('KUITTI 2026-000123'));
  const h = R('refund_receipt', refundData('fi'));
  assert.equal(h.subject, 'Hyvityskuitti 2026-000124 – Sipoonjoen Perinnesauna');
  assert.ok(h.text.includes('hyvitys (10,00 €)') && h.text.includes('Hyvitetty: 10,00 €'));
  const he = R('refund_receipt', refundData('en'));
  assert.equal(he.subject, 'Refund receipt 2026-000124 – Sipoonjoen Perinnesauna');
  assert.ok(he.text.includes('A refund of 10.00 €') && he.text.includes('Refunded: 10.00 €'));
});

test('HTML-escape ja vaaralliset linkit', { skip }, () => {
  const d = base('fi'); d.to_name = '<script>alert(1)</script> X'; d.order.items[0].name = 'A & B "<b>"'; d.order.order_url = 'javascript:alert(1)'; d.payment.link_url = 'https://x.example/"onmouseover="a';
  for (const k of KINDS) { const m = R(k, d); assert.ok(!/<script/i.test(m.html) && !/javascript:/i.test(m.html) && !/onmouseover=/.test(m.html), k); }
  const m = R('order_confirmation', d); assert.ok(m.html.includes('A &amp; B &quot;&lt;b&gt;&quot;'));
});

test('puuttuvat tiedot eivät kaada eikä jätä tyhjää: ei tilausta, ei nimeä, ei tilauslinkkiä', { skip }, () => {
  for (const k of KINDS) for (const loc of ['fi', 'en']) {
    const m = R(k, { locale: loc }, loc);
    assert.ok(m.subject && m.text && m.html, k);
    assert.ok(m.html.includes(`${loc === 'en' ? 'Hello,' : 'Hei,'}`));
    assert.ok(m.html.includes(`src="${T.LOGO_FALLBACK}"`), 'oletuslogo');
  }
  assert.equal(T.LOGO_FALLBACK, 'https://saunotus.fi/img/logo-kuitti.png');
});

test('siteBase / logoUrl: alipolku ja tuotanto', { skip }, () => {
  assert.equal(T.siteBase({ order: { order_url: 'https://joonasvaarala.github.io/saunotus-uusi/tilaus/?t=x' } }), 'https://joonasvaarala.github.io/saunotus-uusi');
  assert.equal(T.logoUrl({ payment: { link_url: 'https://saunotus.fi/maksa/?p=1' } }), 'https://saunotus.fi/img/logo-kuitti.png');
  assert.equal(T.logoUrl({}), T.LOGO_FALLBACK);
});

test('locale-valinta: parametri voittaa datan, oletus fi', { skip }, () => {
  assert.ok(R('order_change', { ...base('fi'), locale: 'fi' }, 'en').subject.startsWith('Your order has changed'));
  assert.ok(R('order_change', base('en')).subject.startsWith('Your order has changed'));
  assert.ok(R('order_change', { ...base('fi'), locale: undefined }).subject.startsWith('Tilauksesi on muuttunut'));
});

// ---------- lahjakortit (booking_45, sopimus §13.9): gift_card_buyer / gift_card_recipient ----------
const GTOK = '0654361d-a2b1-43f4-a25c-8c7223907dd0';
const gcard = (o = {}) => ({ public_token: GTOK, package_code: 'sauna_treatment_2', package_name: 'Savusaunaelämys ja saunahoito kahdelle', package_name_en: 'Smoke sauna experience and sauna treatment for two', kind: 'product', amount: 192, valid_to: '2027-04-01', recipient_name: 'Mikko Mallikas', greeting: 'Hyvää syntymäpäivää!\nNauti <3 & rentoudu', cover_message: 'Hei <3 & tervetuloa\nToinen rivi', buyer_name: 'Olli Ostaja', persons: 2, locale: 'fi', status: 'active', ...o });
const gbase = { functions_url: 'https://x.supabase.co/functions/v1', redeem_online: false, to_name: 'Olli Ostaja' };
for (const locale of ['fi', 'en']) for (const kind of ['gift_card_buyer', 'gift_card_recipient']) {
  test(`${kind} ${locale}: PDF-linkki lang-parametrilla, ei koodia, ei tyhjiä arvoja, HTML escapattu`, { skip }, () => {
    const m = R(kind, { ...gbase, gift_cards: [gcard({ locale }), gcard({ package_code: 'open', kind: 'value', amount: 50.5, locale })] }, locale);
    for (const f of ['subject', 'text', 'html']) assert.ok(m[f] && m[f].trim().length > 20, `${f} tyhjä`);
    for (const f of ['subject', 'text', 'html']) assert.ok(!/undefined|\bnull\b|NaN|\[object/.test(m[f]), `${f} sisältää tyhjän arvon`);
    assert.ok(!/\n/.test(m.subject) && !/<[a-z!]/i.test(m.text));
    const pdfs = hrefs(m.html).filter((u) => u.includes('/gift-card-pdf?'));
    assert.ok(pdfs.length >= 2 && pdfs.every((u) => u === `https://x.supabase.co/functions/v1/gift-card-pdf?t=${GTOK}&amp;lang=${locale}` || u === `https://x.supabase.co/functions/v1/gift-card-pdf?t=${GTOK}&lang=${locale}`), `PDF-linkit: ${pdfs}`);
    assert.ok(m.text.includes(`gift-card-pdf?t=${GTOK}&lang=${locale}`));
    assert.ok(!/HH[0-9A-Z]{2}-/.test(m.text + m.html), 'viesti ei sisällä kortin koodia');
    if (kind === 'gift_card_recipient') assert.ok(!m.html.includes('<3') && m.html.includes('&lt;3') && m.html.includes('&amp;') && m.html.includes('Toinen rivi') && !m.html.includes('Hyvää syntymäpäivää'), 'saateteksti escapataan; kortin tervehdys ei ole sähköpostissa');
    assert.ok(m.text.endsWith('\n'));
  });
}
test('gift_card_buyer: EN-viestissä englanninkielinen paketin nimi, FI:ssä suomenkielinen', { skip }, () => {
  assert.ok(R('gift_card_buyer', { ...gbase, gift_cards: [gcard({ locale: 'en' })] }, 'en').text.includes('Smoke sauna experience'));
  assert.ok(R('gift_card_buyer', { ...gbase, gift_cards: [gcard()] }, 'fi').text.includes('Savusaunaelämys'));
});
test('gift_card_*: redeem_online ohjaa käyttöohjeen tekstin', { skip }, () => {
  const off = R('gift_card_recipient', { ...gbase, gift_cards: [gcard()] }, 'fi').text;
  const on = R('gift_card_recipient', { ...gbase, redeem_online: true, gift_cards: [gcard()] }, 'fi').text;
  assert.notEqual(on, off);
  assert.ok(/verkossa|verkkosivu|saunotus\.fi/i.test(on));
});

// ---------- toimitusvalinta (booking_46, sopimus §13.11) ----------
const rcard = (o = {}) => gcard({ delivery_to: 'recipient', recipient_email: 'saaja@example.com', recipient_name: 'Sanna Saaja', ...o });
for (const locale of ['fi', 'en']) {
  test(`gift_card_buyer ${locale}: delivery_to=recipient → ei PDF-linkkiä ostajan viestissä, kerrotaan saajalle lähetyksestä`, { skip }, () => {
    const m = R('gift_card_buyer', { ...gbase, gift_cards: [rcard({ locale })] }, locale);
    assert.ok(!m.text.includes('gift-card-pdf') && !hrefs(m.html).some((u) => u.includes('gift-card-pdf')), 'ei PDF-linkkiä');
    assert.ok(m.text.includes('saaja@example.com') && m.text.includes('Sanna Saaja'));
    assert.ok(!/undefined|\bnull\b|NaN/.test(m.text + m.html));
  });
  test(`gift_card_buyer ${locale}: ajastettu toimitus näyttää päivän ja kellonajan`, { skip }, () => {
    const m = R('gift_card_buyer', { ...gbase, gift_cards: [rcard({ locale, deliver_on: '2026-12-24', deliver_time: '18:30', deliver_at: '2026-12-24T16:30:00Z' })] }, locale);
    assert.ok(m.text.includes(locale === 'fi' ? '24.12.2026' : '24 Dec 2026') && /18[.:]30/.test(m.text), m.text);
    assert.ok(!m.text.includes('gift-card-pdf'));
  });
  test(`gift_card_buyer ${locale}: sekatilaus (buyer + recipient) → PDF vain ostajalle toimitettavalle`, { skip }, () => {
    const m = R('gift_card_buyer', { ...gbase, gift_cards: [gcard({ locale }), rcard({ locale, public_token: '11111111-2222-4333-8444-555555555555' })] }, locale);
    assert.ok(m.text.includes(GTOK) && !m.text.includes('11111111-2222-4333-8444-555555555555'));
  });
}
test('gift_card_recipient: saateteksti näkyy, kortin tervehdys ei; ostajan nimi mukana; PDF-linkki', { skip }, () => {
  const m = R('gift_card_recipient', { ...gbase, to_name: 'Sanna Saaja', gift_cards: [rcard()] }, 'fi');
  assert.ok(m.text.includes('Toinen rivi') && !m.text.includes('Hyvää syntymäpäivää') && m.text.includes('Olli Ostaja') && m.text.includes(`gift-card-pdf?t=${GTOK}`));
});

// ---------- kumppanilahjakorttien lunastuspyynnöt (voucher_claim_received / voucher_claim_problem) ----------
const vcData = (locale, vc = {}) => ({ ...base(locale), voucher_claim: { claim_id: 7, status: 'received', source: 'elamyslahjat', code_masked: '…1234', problem_code: 'invalid_code', customer_name: 'Matti Meikäläinen', ...vc } });
for (const locale of ['fi', 'en']) {
  test(`voucher_claim_received ${locale}: koodi maskattuna, tilauslinkki, puhelin näkyy (booking_176), ei aikarajaa`, { skip }, () => {
    const m = R('voucher_claim_received', vcData(locale), locale);
    assert.ok(m.subject.includes('Sipoonjoen Perinnesauna') && !/undefined|\bnull\b|NaN/.test(m.subject + m.text + m.html));
    assert.ok(m.text.includes('Elämyslahjat') && m.text.includes('…1234') && m.text.includes(ORDER_URL) && hrefs(m.html).includes(ORDER_URL));
    assert.ok(hrefs(m.html).includes('tel:+358102992866') && m.text.includes(locale === 'fi' ? '010 299 2866' : '+358 10 299 2866'), 'puhelin näkyy');
    assert.ok(!/\basti\b|\buntil\b|\bhold\b|pidetty/i.test(m.text), 'ei aikarajaa');
    assert.ok(m.text.includes('Tapio') && m.text.endsWith('\n'));
  });
  for (const pc of ['invalid_code', 'expired_code', 'already_used', 'other']) test(`voucher_claim_problem ${locale} ${pc}: oma aihe ja teksti, ei puhelinnumeroa`, { skip }, () => {
    const m = R('voucher_claim_problem', vcData(locale, { status: 'problem', problem_code: pc }), locale);
    assert.ok(m.text.includes('…1234') && m.text.includes(ORDER_URL) && !/undefined|\bnull\b|NaN/.test(m.subject + m.text + m.html));
    assert.ok(!/tel:/.test(m.html) && !/[<>\n]/.test(m.subject) && !/<[a-z!]/i.test(m.text));
    assert.ok(!m.text.includes(locale === 'fi' ? 'Kind regards' : 'Ystävällisin'), 'ei sekakieltä');
  });
}
test('voucher_claim_problem: eri ongelmakoodeilla eri aiheet; tuntematon kumppani/koodi ei kaada', { skip }, () => {
  const subj = ['invalid_code', 'expired_code', 'already_used', 'other'].map((pc) => R('voucher_claim_problem', vcData('fi', { problem_code: pc }), 'fi').subject);
  assert.equal(new Set(subj).size, 4);
  const m = R('voucher_claim_received', vcData('fi', { source: 'tuntematon', code_masked: '' }), 'fi');
  assert.ok(m.text.includes('kumppani') && !/koodi\s*[,)]/.test(m.text) && !/undefined|\bnull\b/.test(m.text));
});
test('muiden pohjien alatunniste sisältää edelleen puhelinnumeron (noPhone vain voucher_claim_problem-viestissä)', { skip }, () => {
  assert.ok(hrefs(R('order_confirmation', base('fi'), 'fi').html).some((h) => h.startsWith('tel:')));
  assert.ok(!hrefs(R('voucher_claim_problem', vcData('fi', { status: 'problem' }), 'fi').html).some((h) => h.startsWith('tel:')));
});
test('puhelin: näkyvä muoto kielen mukaan (fi 010 299 2866, en +358 10 299 2866), linkki tel:+358102992866 (sama vakio kuin sivusto/kauppa, booking/shop/src/phone.js)', { skip }, async () => {
  const P = await import('../../../shop/src/phone.js');
  assert.equal(T.PHONE_FI, P.PHONE_DISPLAY_FI); assert.equal(T.PHONE_EN, P.PHONE_DISPLAY_EN); assert.equal(T.PHONE_TEL, P.PHONE_TEL);
  assert.equal(T.phoneFor(false), P.phoneDisplay('fi')); assert.equal(T.phoneFor(true), P.phoneDisplay('en'));
  assert.equal(P.PHONE_DISPLAY_FI, '010 299 2866'); assert.equal(P.PHONE_DISPLAY_EN, '+358 10 299 2866'); assert.equal(P.PHONE_TEL, '+358102992866'); assert.equal(P.phoneHref(), 'tel:+358102992866');
  for (const [locale, shown, other] of [['fi', '010 299 2866', '+358 10 299 2866'], ['en', '+358 10 299 2866', '010 299 2866']]) {
    const m = R('order_confirmation', base(locale), locale);
    assert.ok(hrefs(m.html).includes('tel:+358102992866') && !m.html.includes('tel:0102992866'), `${locale}: tel-linkki`);
    assert.ok(m.html.includes(`>${shown}</a>`), `${locale}: alatunnisteen näkyvä muoto`);
    assert.ok(m.text.includes(shown), `${locale}: tekstiversio ({{var:phone}}) "${shown}"`);
    assert.ok(!(m.html + m.text).includes(other), `${locale}: ei toisen kielen muotoa "${other}"`);
  }
});

// booking_50: varauksen tuotevalinta näkyy tilauslohkossa ("Saunahoito – Hunajahoito" / EN "Saunahoito – Honey treatment"); ilman valintaa viesti on ennallaan
for (const locale of ['fi', 'en']) {
  test(`order_confirmation ${locale}: varauksen tuotevalinta näkyy tekstissä ja HTML:ssä`, { skip }, () => {
    const d = base(locale);
    d.order.reservations = [{ product_name: 'Saunahoito', starts_at: '2026-11-07T15:00:00Z', ends_at: '2026-11-07T16:00:00Z', persons: 1, status: 'confirmed', option: { code: 'hunajahoito', name: 'Hunajahoito', name_en: 'Honey treatment' } }];
    const m = R('order_confirmation', d, locale);
    const want = locale === 'en' ? 'Saunahoito – Honey treatment' : 'Saunahoito – Hunajahoito';
    assert.ok(m.text.includes(want), `teksti: ${want}`);
    assert.ok(m.html.includes(want), `html: ${want}`);
    const plain = base(locale); plain.order.reservations = [{ ...d.order.reservations[0], option: null }];
    const m2 = R('order_confirmation', plain, locale);
    assert.ok(!m2.text.includes('Saunahoito –') && !m2.html.includes('Saunahoito –'), 'ilman valintaa ei ylimääräistä viivaa');
  });
}

for (const locale of ['fi', 'en']) {
  test(`business_quote_ack ${locale}: Tapio, ei hintaa eikä vahvistettua ajankohtaa`, { skip }, () => {
    const m = R('business_quote_ack', { to_name: 'Maija Meikäläinen', locale }, locale);
    const en = locale === 'en';
    assert.equal(m.subject, en ? 'Quote request received – Sipoonjoen Perinnesauna' : 'Tarjouspyyntö vastaanotettu – Sipoonjoen Perinnesauna');
    assert.ok(m.text.includes('Tapio') && m.text.includes('Sipoonjoen Perinnesauna') && m.html.includes('Tapio'));
    assert.ok(m.text.includes(en ? 'This message does not confirm a time or a price.' : 'Tämä viesti ei vahvista ajankohtaa eikä hintaa.'));
    assert.ok(!/€/.test(m.subject + m.text + m.html));
    assert.ok(m.text.includes('Maija') && !m.text.includes('Meikäläinen'));
    assert.ok(en ? /Kind regards,/.test(m.text) && !/Ystävällisin|Kiitos tarjouspyynnöstä/.test(m.text) : /Ystävällisin terveisin,/.test(m.text) && !/Kind regards|Thank you/.test(m.text));
    assert.ok(m.html.includes(en ? '+358 10 299 2866' : '010 299 2866') && hrefs(m.html).includes('tel:+358102992866'));
    assert.ok(!m.html.includes(en ? '010 299 2866' : '+358 10 299 2866'));
  });
  test(`business_quote_notify ${locale}: kaikki lomakkeen kentät, aina suomeksi`, { skip }, () => {
    const quote = {
      id: 42, company_name: 'Sipoon Testi Oy', contact_name: 'Maija Meikäläinen', email: 'maija@example.test',
      phone: '040 123 4567', persons: 12, offerings: ['vihta_workshop', 'ritual', 'other', 'sauna', 'forest_yoga', 'campfire_meal'],
      offering_other: 'yrityssaunaretki', preferred_when: 'ensi viikon perjantai', message: 'toive metsäkävelystä',
      locale: 'en', created_at: '2026-10-18T19:14:00.000Z',
    };
    const m = R('business_quote_notify', { to_name: 'Joonas', locale, reply_to: quote.email, quote }, locale);
    const norm = (s) => s.replaceAll('\u00a0', ' ').replaceAll('\u202f', ' ');
    const text = norm(m.text), html = norm(m.html);
    const sent = norm(new Intl.DateTimeFormat('fi-FI', { timeZone: 'Europe/Helsinki', weekday: 'short', day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(quote.created_at)));
    assert.equal(m.subject, 'Yritysten tarjouspyyntö: Sipoon Testi Oy, 12 hlö, ensi viikon perjantai');
    const lines = [
      'Yrityksen nimi: Sipoon Testi Oy',
      'Yhteyshenkilö: Maija Meikäläinen',
      'Sähköposti: maija@example.test',
      'Puhelin: 040 123 4567',
      'Henkilömäärä: 12 hlö',
      'Valitut palvelut: Saunarituaali, Metsäjooga, Nuotioruokailu, Saunotus, Vihtatyöpaja, Muu: yrityssaunaretki',
      'Toivottu ajankohta: ensi viikon perjantai',
      'Lisätiedot: toive metsäkävelystä',
      'Kieli: englanti',
      `Lähetysaika: ${sent}`,
      'Pyynnön tunnus: 42',
    ];
    for (const line of lines) {
      assert.ok(text.includes(line), `${locale} teksti: ${line}`);
      const cut = line.indexOf(': ');
      assert.ok(html.includes(line.slice(0, cut)) && html.includes(line.slice(cut + 2)), `${locale} html: ${line}`);
    }
    assert.ok(text.includes('Hei Joonas,') && text.includes('Tapio') && text.includes('Sipoonjoen Perinnesauna'));
    assert.ok(!/hallinnan Yritykset|Companies view|Company quote request|Selected services|Hello Joonas/.test(m.subject + text));
    assert.ok(!/€/.test(m.subject + text + html));
    assert.equal(T.outboundReplyTo('business_quote_notify', { reply_to: quote.email, quote }, 'savusauna@saunotus.fi'), 'maija@example.test');
  });
}
test('business_quote_notify: lisätietojen rivinvaihto säilyy HTML:ssä, aihe tiivistää tyhjän', { skip }, () => {
  const quote = {
    id: 7, company_name: 'Sipoon\nTesti   Oy', contact_name: 'Maija', email: 'maija@example.test', phone: '0401234567',
    persons: 12, offerings: ['sauna'], preferred_when: 'ensi viikon perjantai', message: 'rivi yksi\nrivi <kaksi> & "kolme"', locale: 'fi',
    created_at: '2026-10-18T19:14:00.000Z',
  };
  const m = R('business_quote_notify', { to_name: 'Joonas', quote }, 'fi');
  assert.equal(m.subject, 'Yritysten tarjouspyyntö: Sipoon Testi Oy, 12 hlö, ensi viikon perjantai');
  assert.ok(!/[\r\n]/.test(m.subject) && !/ {2}/.test(m.subject));
  assert.ok(m.text.includes('Lisätiedot: rivi yksi\nrivi <kaksi> & "kolme"') && !m.text.includes('<br>'));
  assert.ok(m.text.includes('Yrityksen nimi: Sipoon\nTesti   Oy'));
  assert.ok(m.html.includes('Sipoon<br>Testi   Oy'));
  assert.ok(m.html.includes('rivi yksi<br>rivi &lt;kaksi&gt; &amp; &quot;kolme&quot;'));
  assert.ok(!m.html.includes('<kaksi>') && !m.html.includes('rivi yksi\n'));
});
test('business_quote_notify: reply-to on asiakas, muut lajit pitävät yhteisen asetuksen', { skip }, () => {
  assert.equal(T.outboundReplyTo('business_quote_notify', { quote: { email: 'maija@example.test' } }, 'savusauna@saunotus.fi'), 'maija@example.test');
  assert.equal(T.outboundReplyTo('business_quote_notify', { reply_to: 'ei-osoite', quote: { email: 'maija@example.test' } }, 'savusauna@saunotus.fi'), 'maija@example.test');
  assert.equal(T.outboundReplyTo('business_quote_notify', { reply_to: 'ei-osoite' }, 'savusauna@saunotus.fi'), 'savusauna@saunotus.fi');
  assert.equal(T.outboundReplyTo('business_quote_ack', { reply_to: 'maija@example.test' }, 'savusauna@saunotus.fi'), 'savusauna@saunotus.fi');
  assert.equal(T.outboundReplyTo('order_confirmation', {}, 'savusauna@saunotus.fi'), 'savusauna@saunotus.fi');
  assert.equal(T.outboundReplyTo('order_confirmation', {}, ''), undefined);
});

// ---- booking_146: vuosikortin koodi ----
const CARD = (locale, extra = {}) => ({ id: 77, kind: 'annual_card_code', locale, to: 'aada@example.com', to_name: 'Aada Testi', order: { order_no: 15400, order_url: ORDER_URL, total: 290, status: 'confirmed' },
  annual_card: { card_id: 9, code: 'VK7QK9TXM3', valid_from: '2026-10-24', valid_to: '2027-10-23', active: true, revoked: false, booking_url: locale === 'en' ? `${SITE}/en/book/` : `${SITE}/varaa/`, ...extra } });
test('annual_card_code: koodi isona, voimassaolo, kalenterilinkki, ohjeet ja Tapion allekirjoitus (FI)', { skip }, () => {
  const m = R('annual_card_code', CARD('fi'), 'fi');
  assert.equal(m.subject, 'Vuosikorttisi koodi – Sipoonjoen Perinnesauna');
  assert.match(m.text, /Vuosikorttikoodi: VK7QK9TXM3/);
  assert.match(m.text, /Voimassa 24\.10\.2026–23\.10\.2027/);
  assert.match(m.text, /yhdelle hengelle/);
  assert.match(m.text, /kohtaan Alennus- tai vuosikorttikoodi/);
  assert.match(m.text, /https:\/\/saunotus\.fi\/varaa\//);
  assert.match(m.text, /Ystävällisin terveisin,\nTapio\nSipoonjoen Perinnesauna\n$/);
  assert.match(m.html, /font-size:28px[^>]*>VK7QK9TXM3</);
  assert.match(m.html, /href="https:\/\/saunotus\.fi\/varaa\/"/);
  assert.match(m.html, /Tapio<br>Sipoonjoen Perinnesauna/);
  assert.doesNotMatch(m.html + m.text, /whatsapp/i);
  assert.doesNotMatch(m.html, /#(?:00f|0000ff|1a73e8|0066cc|007bff)\b/i, 'ei sinistä');
});
test('annual_card_code: EN-versio ja /en/book/-linkki; koodi ja linkki escapoidaan', { skip }, () => {
  const m = R('annual_card_code', CARD('en'), 'en');
  assert.equal(m.subject, 'Your annual card code – Sipoonjoen Perinnesauna');
  assert.match(m.text, /Annual card code: VK7QK9TXM3/);
  assert.match(m.text, /Book for one person/);
  assert.match(m.text, /Discount or annual card code/);
  assert.match(m.text, /\/en\/book\//);
  assert.match(m.text, /Kind regards,\nTapio\nSipoonjoen Perinnesauna\n$/);
  const x = R('annual_card_code', CARD('fi', { code: 'A<b>"', booking_url: 'javascript:alert(1)' }), 'fi');
  assert.doesNotMatch(x.html, /A<b>/); assert.match(x.html, /A&lt;b&gt;&quot;/);
  assert.doesNotMatch(x.html, /javascript:/); assert.doesNotMatch(x.text, /javascript:/);
});
test('annual_card_code: eläinkoodi (booking_354) – lyhyt 28 px, pisin 19 merkkiä pienemmällä fontilla eikä katkea tekstiversiossa', { skip }, () => {
  const s = R('annual_card_code', CARD('fi', { code: 'ILVES07' }), 'fi');
  assert.match(s.text, /Vuosikorttikoodi: ILVES07\n/);
  assert.match(s.html, /font-size:28px;letter-spacing:\.08em[^>]*>ILVES07</);
  const l = R('annual_card_code', CARD('en', { code: 'VAIVAISPAASTAINEN99' }), 'en');
  assert.match(l.text, /Annual card code: VAIVAISPAASTAINEN99\n/);
  assert.match(l.html, /font-size:21px;letter-spacing:\.03em[^>]*word-break:break-all[^>]*>VAIVAISPAASTAINEN99</);
  assert.equal(T.annualCodeSize('HARMAAKUVEMYYRA42'), 'font-size:21px;letter-spacing:.03em');
  assert.equal(T.annualCodeSize('SAUKKO42'), 'font-size:28px;letter-spacing:.08em');
  assert.equal(T.annualCodeSize('KANADANMAJAVA1'), 'font-size:24px;letter-spacing:.05em');
});
test('annual_card_code (booking_356): yhteinen koodi 3 hengelle → henkilöraja johdannossa, koodilaatikossa ja ohjeessa (FI+EN)', { skip }, () => {
  const shared = { seats: 3, max_persons: 3, code_mode: 'shared', card_count: 1, codes: [{ card_id: 9, code: 'VK7QK9TXM3', valid_from: '2026-10-24', valid_to: '2027-10-23', seats: 3, max_persons: 3, active: true }] };
  const m = R('annual_card_code', CARD('fi', shared), 'fi');
  assert.equal(m.subject, 'Vuosikorttisi koodi – Sipoonjoen Perinnesauna');
  assert.match(m.text, /yhteisellä koodilla varaat saunavuoroja verkossa enintään 3 hengelle kerrallaan/);
  assert.match(m.text, /Vuosikorttikoodi: VK7QK9TXM3\nVoimassa 24\.10\.2026–23\.10\.2027\nKoodilla voi varata enintään 3 henkilöä samaan saunavuoroon\./);
  assert.match(m.text, /2\. Varaa koodilla 1–3 henkilöä samaan saunavuoroon\./);
  assert.doesNotMatch(m.text, /yhdelle hengelle/);
  assert.match(m.html, />Koodilla voi varata enintään 3 henkilöä samaan saunavuoroon\.</);
  const e = R('annual_card_code', CARD('en', shared), 'en');
  assert.match(e.text, /up to 3 people/); assert.match(e.text, /Book 1–3 people/);
  // yksi kortti (seats 1) näyttää samalta kuin ennen
  const one = R('annual_card_code', CARD('fi', { seats: 1, max_persons: 1, card_count: 1, codes: [{ code: 'VK7QK9TXM3', valid_from: '2026-10-24', valid_to: '2027-10-23', seats: 1, max_persons: 1 }] }), 'fi');
  assert.deepEqual(one, R('annual_card_code', CARD('fi'), 'fi'));
});
test('annual_card_code (booking_356): erilliset koodit samassa viestissä, monikko, numeroidut koodit (FI+EN)', { skip }, () => {
  const sep = { code: 'ILVES07, SAUKKO42', seats: 1, max_persons: 1, code_mode: 'separate', card_count: 2, codes: [
    { card_id: 9, code: 'ILVES07', valid_from: '2026-10-24', valid_to: '2027-10-23', seats: 1, max_persons: 1, active: true },
    { card_id: 10, code: 'SAUKKO42', valid_from: '2026-10-24', valid_to: '2027-10-23', seats: 1, max_persons: 1, active: true }] };
  const m = R('annual_card_code', CARD('fi', sep), 'fi');
  assert.equal(m.subject, 'Vuosikorttiesi koodit – Sipoonjoen Perinnesauna');
  assert.match(m.text, /Vuosikorttikoodi 1: ILVES07\nVoimassa[^\n]*\n\nVuosikorttikoodi 2: SAUKKO42/);
  assert.match(m.text, /Jokaisella koodilla voi olla yksi tuleva varaus kerrallaan/);
  assert.match(m.text, /Anna kukin koodi vain sille, joka käyttää korttia/);
  assert.match(m.html, />ILVES07</); assert.match(m.html, />SAUKKO42</);
  assert.doesNotMatch(m.html, /ILVES07, SAUKKO42/);
  const e = R('annual_card_code', CARD('en', sep), 'en');
  assert.equal(e.subject, 'Your annual card codes – Sipoonjoen Perinnesauna');
  assert.match(e.text, /Annual card code 2: SAUKKO42/);
});
test('annual_card_code (booking_357): ostajan viesti – haltijat koodeittain, haltijan yhteystieto-ohje, myöhempi alku, muut haltijat saavat oman viestin (FI+EN)', { skip }, () => {
  const sep = { code: 'ILVES07, SAUKKO42', seats: 1, max_persons: 1, code_mode: 'separate', card_count: 2, starts_later: true, recipient_role: 'buyer', valid_from: '2027-01-15', valid_to: '2028-01-14', codes: [
    { card_id: 9, code: 'ILVES07', valid_from: '2027-01-15', valid_to: '2028-01-14', seats: 1, max_persons: 1, active: true, holder_name: 'Aada Testi', holder_is_buyer: true },
    { card_id: 10, code: 'SAUKKO42', valid_from: '2027-01-15', valid_to: '2028-01-14', seats: 1, max_persons: 1, active: true, holder_name: 'Kalle <b>Haltija</b>', holder_is_buyer: false }] };
  const m = R('annual_card_code', CARD('fi', sep), 'fi');
  assert.match(m.text, /Kortinhaltija: Aada Testi\nVuosikorttikoodi 1: ILVES07/);
  assert.match(m.text, /Kortinhaltija: Kalle <b>Haltija<\/b>\nVuosikorttikoodi 2: SAUKKO42/);
  assert.match(m.text, /Käytä kortinhaltijan sähköpostiosoitetta tai puhelinnumeroa/);
  assert.match(m.text, /Koodeilla voi varata vuoroja vasta kortin voimassaolon alusta/);
  assert.match(m.text, /Muut kortinhaltijat saavat koodinsa myös omaan sähköpostiinsa/);
  assert.match(m.html, /Kortinhaltija: Kalle &lt;b&gt;Haltija&lt;\/b&gt;/);
  assert.doesNotMatch(m.html, /<b>Haltija/);
  const e = R('annual_card_code', CARD('en', sep), 'en');
  assert.match(e.text, /Cardholder: Aada Testi/); assert.match(e.text, /cardholder’s email address or phone number/);
  // yksi kortti, alkaa myöhemmin → voimassa alkaen -rivi
  const one = R('annual_card_code', CARD('fi', { starts_later: true, valid_from: '2027-01-15', valid_to: '2028-01-14' }), 'fi');
  assert.match(one.text, /Kortti on voimassa 15\.1\.2027 alkaen\./);
  assert.doesNotMatch(R('annual_card_code', CARD('fi', { starts_later: false }), 'fi').text, /alkaen\. Sitä aiemmille/);
});
test('annual_card_code (booking_357): haltijan oma viesti (recipient_role holder, source admin) – oma johdanto, ohje omasta sähköpostista, ei haltijalistaa', { skip }, () => {
  const hold = { source: 'admin', recipient_role: 'holder', holder_name: 'Kalle Haltija', code: 'SAUKKO42', card_count: 1, starts_later: true, valid_from: '2027-01-15', valid_to: '2028-01-14',
    codes: [{ code: 'SAUKKO42', valid_from: '2027-01-15', valid_to: '2028-01-14', seats: 1, max_persons: 1, holder_name: 'Kalle Haltija', holder_is_buyer: false }] };
  const m = R('annual_card_code', CARD('fi', hold), 'fi');
  assert.equal(m.subject, 'Vuosikorttisi koodi – Sipoonjoen Perinnesauna');
  assert.match(m.text, /Sinulle on hankittu vuosikortti, ja olet sen haltija/);
  assert.doesNotMatch(m.text, /myönnetty/);
  assert.match(m.text, /Vuosikorttikoodi: SAUKKO42/);
  assert.match(m.text, /johon tämä viesti lähetettiin/);
  assert.match(m.text, /Kortti on voimassa 15\.1\.2027 alkaen/);
  assert.doesNotMatch(m.text, /Kortinhaltija:|Muut kortinhaltijat/);
  assert.match(R('annual_card_code', CARD('en', hold), 'en').text, /An annual card has been bought for you/);
  // hallinnan myöntämä kortti ennallaan
  assert.match(R('annual_card_code', CARD('fi', { source: 'admin', recipient_role: 'admin' }), 'fi').text, /Sinulle on myönnetty vuosikortti/);
});
test('annualCardBlock: puuttuva, peruttu, pois käytöstä tai tyhjä koodi → ei lähetetä; muut lajit null', { skip }, () => {
  assert.equal(T.annualCardBlock(CARD('fi')), null);
  assert.equal(T.annualCardBlock({ kind: 'annual_card_code', annual_card: null }), 'vuosikorttia ei löydy');
  assert.equal(T.annualCardBlock(CARD('fi', { revoked: true })), 'vuosikortti on peruttu');
  assert.equal(T.annualCardBlock(CARD('fi', { active: false })), 'vuosikortti ei ole käytössä');
  assert.equal(T.annualCardBlock(CARD('fi', { code: ' ' })), 'vuosikortin koodi puuttuu');
  assert.equal(T.annualCardBlock({ kind: 'order_confirmation' }), null);
});

// booking_174: kumppanilahjakortin erotus maksulinkillä (email_outbox_claim liittää voucher_difference-lohkon)
const vdData = (locale) => ({ ...base(locale), payment: { ...base(locale).payment, amount: 30 }, voucher_difference: { total: 80, voucher_value: 50, difference: 30 } });
test('payment_link + voucher_difference FI: summa, lahjakortin arvo ja erotus, maksulinkki, allekirjoitus Tapio', { skip }, () => {
  const m = R('payment_link', vdData('fi'), 'fi');
  assert.ok(m.text.includes('Lahjakorttisi arvo on 50,00 €, joten maksettavaa jää vielä 30,00 €. Voit maksaa sen alla olevasta linkistä.'), m.text);
  assert.ok(!m.text.includes('arvolahjakortiksi'));
  assert.ok(m.subject.startsWith('Lahjakorttivarauksesi erotuksen maksu 15321') && !/[<>]/.test(m.subject));
  assert.ok(m.text.includes(PAY_URL) && m.html.includes(`href="${PAY_URL}"`));
  assert.ok(m.html.includes('Maksettava erotus') && m.html.includes('30,00 €'));
  assert.ok(/\nTapio\n/.test(m.text) && m.html.includes('Tapio'));
  assert.ok(!/undefined|\bnull\b|NaN/.test(m.text + m.html + m.subject));
});
test('payment_link + voucher_difference EN', { skip }, () => {
  const m = R('payment_link', vdData('en'), 'en');
  assert.ok(m.text.includes('Your gift card is worth 50.00 €, so 30.00 € remains to be paid. You can pay it using the link below.'), m.text);
  assert.ok(!/value gift card/i.test(m.text));
  assert.ok(m.subject.startsWith('Pay the difference for your gift card booking 15321'));
  assert.ok(m.html.includes('Difference to pay') && m.text.includes(PAY_URL) && /\nTapio\n/.test(m.text));
});
test('payment_link + voucher_difference value_card: arvolahjakortin intro, muuten yleinen', { skip }, () => {
  const card = (locale, value_card) => R('payment_link', { ...vdData(locale), voucher_difference: { ...vdData(locale).voucher_difference, value_card } }, locale);
  const fiCard = card('fi', true);
  const enCard = card('en', true);
  assert.ok(fiCard.text.includes('Lahjakortti on voimassa suoraan palveluun yhden vuoden ajan, jonka jälkeen se muuttuu arvolahjakortiksi. Lahjakorttisi arvo on 50,00 €, joten maksettavaa jää vielä 30,00 €. Voit maksaa sen alla olevasta linkistä.'), fiCard.text);
  assert.ok(enCard.text.includes('The gift card is valid directly for the service for one year, after which it turns into a value gift card. Your gift card is worth 50.00 €, so 30.00 € remains to be paid. You can pay it using the link below.'), enCard.text);
  assert.ok(fiCard.html.includes('arvolahjakortiksi') && enCard.html.includes('value gift card'));
  for (const flag of [false, undefined, null, 'true']) {
    const fi = card('fi', flag);
    const en = card('en', flag);
    assert.ok(!fi.text.includes('arvolahjakortiksi'), String(flag));
    assert.ok(!/value gift card/i.test(en.text), String(flag));
    assert.ok(fi.text.includes('Lahjakorttisi arvo on 50,00 €'));
    assert.ok(en.text.includes('Your gift card is worth 50.00 €'));
  }
});
test('payment_link: puutteellinen voucher_difference → tavallinen maksulinkkiviesti (sama kuin ilman lohkoa)', { skip }, () => {
  for (const l of ['fi', 'en']) {
    const plain = R('payment_link', base(l), l);
    for (const bad of [null, {}, { total: 80, voucher_value: 50 }, { total: 'x', voucher_value: 50, difference: 30 }, { total: 80, voucher_value: 80, difference: 0 }]) {
      const m = R('payment_link', { ...base(l), voucher_difference: bad }, l);
      assert.deepEqual(m, plain);
    }
  }
});

// booking_176: kumppanilahjakorttivarauksen viestit yhteen
const vc176 = (locale, instr = true) => { const d = vcData(locale, { status: 'open', source: 'kokemuskauppa' }); if (instr) d.order.instructions = [{ title: locale === 'fi' ? 'Saapuminen' : 'Arrival', text: locale === 'fi' ? 'Saavu 15 min ennen.' : 'Arrive 15 min early.' }]; return d; };
for (const locale of ['fi', 'en']) {
  test(`booking_176 varausvahvistus ${locale}: aika varattu, lahjakortti tarkistetaan, pakollinen yhteydenottolause, ohjelaatikko, koko ohje + tilaussivu, Tapio, puhelin`, { skip }, () => {
    const m = R('voucher_claim_received', vc176(locale), locale);
    const fi = locale === 'fi';
    assert.ok(m.subject.startsWith(fi ? 'Varausvahvistus 15321' : 'Booking confirmation 15321') && !/[<>\n]/.test(m.subject));
    assert.ok(m.text.includes(fi ? 'Olemme sinuun yhteydessä, jos lahjakortin tai varauksen kanssa ilmenee ongelmia' : 'We will contact you if any problems come up with the gift card or the booking'));
    assert.ok(m.html.includes(fi ? 'Olemme sinuun yhteydessä, jos lahjakortin tai varauksen kanssa ilmenee ongelmia' : 'We will contact you if any problems come up with the gift card or the booking'));
    assert.ok(m.text.includes(fi ? 'Aikasi on varattu' : 'Your time is booked') && m.text.includes(fi ? 'Tarkistamme lahjakortin' : 'We will still check the gift card'));
    assert.ok(m.text.includes(fi ? 'Saavu 15 min ennen.' : 'Arrive 15 min early.') && m.html.includes(fi ? 'Hyvä tietää ennen saunaa' : 'Good to know before your visit'));
    assert.ok(hrefs(m.html).includes(`${ORDER_URL}#ord-g`) && hrefs(m.html).includes(ORDER_URL), 'koko ohje + tilaussivu');
    assert.ok(m.html.includes(fi ? 'Lue koko ohje' : 'Read the full instructions') && m.html.includes(fi ? 'Avaa tilauksesi' : 'Open your order'));
    assert.ok(/\nTapio\nSipoonjoen Perinnesauna\n$/.test(m.text) && m.text.includes(fi ? 'soita 010 299 2866' : 'call +358 10 299 2866'));
    assert.ok(!/Kiitos lahjakorttivarauksesta|Thank you for your gift card booking/.test(m.subject + m.text), 'vanha viesti korvattu');
    assert.ok(!/undefined|\bnull\b|NaN|\{\{/.test(m.subject + m.text + m.html) && !/<[a-z!]/i.test(m.text));
  });
  test(`booking_176 varausvahvistus ${locale}: ilman ohjeita ei ohjelaatikkoa eikä koko ohje -linkkiä, tilaussivu silti`, { skip }, () => {
    const m = R('voucher_claim_received', vc176(locale, false), locale);
    assert.ok(!hrefs(m.html).includes(`${ORDER_URL}#ord-g`) && hrefs(m.html).includes(ORDER_URL) && !/Hyvä tietää|Good to know/.test(m.text));
  });
  test(`booking_176 erotusviesti ${locale}: lunastettu + vahvistettu, summa / arvo / erotus, Maksa nyt, kuitti tilaussivulla`, { skip }, () => {
    const m = R('payment_link', vdData(locale), locale);
    const fi = locale === 'fi';
    assert.ok(m.text.includes(fi ? 'Lahjakorttisi on lunastettu ja varauksesi on vahvistettu.' : 'Your gift card has been redeemed and your booking is confirmed.'));
    assert.ok(m.text.includes(fi ? 'Varauksen summa: 80,00 €\nLahjakortin arvo: 50,00 €\nMaksettava erotus: 30,00 €' : 'Booking total: 80.00 €\nGift card value: 50.00 €\nDifference to pay: 30.00 €'), m.text);
    assert.ok(m.html.includes(fi ? 'Maksa nyt' : 'Pay now') && hrefs(m.html).includes(PAY_URL));
    assert.ok(m.text.includes(fi ? 'Kuitti erotuksen maksusta näkyy maksun jälkeen tilaussivullasi.' : 'The receipt for the difference will be shown on your order page after payment.'));
    assert.ok(m.html.includes(fi ? 'Lahjakortti lunastettu – maksa erotus' : 'Gift card redeemed – pay the difference') && /\nTapio\n/.test(m.text));
    assert.ok(!/undefined|\bnull\b|NaN|\{\{/.test(m.subject + m.text + m.html));
  });
}
test('booking_176: tavallinen maksulinkki ennallaan (ei voucher_difference-lohkoa)', { skip }, () => {
  for (const l of ['fi', 'en']) {
    const m = R('payment_link', base(l), l);
    assert.ok(m.subject.startsWith(l === 'fi' ? 'Maksulinkki tilaukseen 15321' : 'Payment link for order 15321') && !/lunastettu|redeemed/i.test(m.text));
  }
});

// Gmail iOS zoomaa leveimmän kohdan mukaan. Kortti on width="100%" + max-width:600px, ei width="600".
const LAYOUT_KINDS = ['order_confirmation', 'payment_link', 'receipt', 'refund_receipt', 'cancel_request_ack', 'order_change', 'gift_card_buyer', 'gift_card_recipient', 'voucher_claim_received', 'voucher_claim_problem', 'business_quote_ack', 'business_quote_notify', 'invoice_pdf', 'product_message', 'waitlist_spot_freed', 'waitlist_joined', 'annual_card_code', 'unpaid_booking_cancelled', 'event_message', 'reservation_cancelled'];
test('asiakasviestit: viewport ja juokseva kortti (ei width="600")', { skip }, () => {
  for (const kind of LAYOUT_KINDS) for (const locale of ['fi', 'en']) {
    const row = kind === 'refund_receipt' ? refundData(locale) : base(locale);
    const m = R(kind, row, locale);
    assert.match(m.html, /<meta name="viewport" content="width=device-width, initial-scale=1">/, `${kind} ${locale}: viewport`);
    assert.doesNotMatch(m.html, /\bwidth="600"/, `${kind} ${locale}: kiinteä kortti`);
    assert.doesNotMatch(m.html, /(?<!max-)width:\s*600px/, `${kind} ${locale}: kiinteä CSS-leveys`);
    assert.match(m.html, /max-width:600px/, `${kind} ${locale}: kortin yläraja`);
    assert.match(m.html, /<table role="presentation" width="100%"/, `${kind} ${locale}: ulompi taulukko`);
    assert.match(m.html, /<!doctype html>/, kind);
  }
  const oc = R('order_confirmation', base('fi'));
  assert.match(oc.html, /table-layout:fixed/, 'tuote/aika-taulukko kutistuu');
  assert.match(oc.html, /overflow-wrap:anywhere/);
  assert.match(oc.html, /word-break:break-all/);
  assert.match(oc.html, /<wbr>/, 'tilauslinkki katkeaa');
  assert.match(oc.html, new RegExp(`href="${ORDER_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`), 'linkin osoite ennallaan');
  const rec = R('receipt', base('fi'));
  assert.match(rec.html, /white-space:pre-wrap/);
  assert.match(rec.html, /overflow-wrap:anywhere/);
  assert.doesNotMatch(rec.html, /\bwidth="600"/);
});

test('unpaid_booking_cancelled: maksu ei valmistunut, Yritä uudelleen saman tuotteen sivulle, Tapio, ei välittäjän nimeä', { skip }, () => {
  const row = (locale, url, what) => ({ ...base(locale), kind: 'unpaid_booking_cancelled', unpaid_booking: { retry_url: url, product_name: what, starts_at: '2026-11-07T15:00:00Z' } });
  const fi = R('unpaid_booking_cancelled', row('fi', 'https://saunotus.fi/varaa/#/tuote/saunahoito-2', 'Saunahoito'), 'fi');
  const en = R('unpaid_booking_cancelled', row('en', 'https://saunotus.fi/en/book/#/tuote/saunahoito-2', 'Sauna treatment'), 'en');
  assert.match(fi.subject, /^Varaus ei vahvistunut 15321/);
  assert.match(fi.text, /maksua ei saatu valmiiksi/);
  assert.ok(fi.text.includes('Yritä uudelleen') && fi.text.includes('https://saunotus.fi/varaa/#/tuote/saunahoito-2') && fi.text.includes('Tuote: Saunahoito'));
  assert.match(fi.text, /Ystävällisin terveisin,\nTapio\nSipoonjoen Perinnesauna\n$/);
  assert.ok(hrefs(fi.html).includes('https://saunotus.fi/varaa/#/tuote/saunahoito-2'));
  assert.match(en.subject, /^Your booking didn't go through 15321/);
  assert.match(en.text, /payment wasn't completed/);
  assert.ok(en.text.includes('Try again') && en.text.includes('https://saunotus.fi/en/book/#/tuote/saunahoito-2'));
  assert.match(en.text, /Kind regards,\nTapio\nSipoonjoen Perinnesauna\n$/);
  for (const m of [fi, en]) assert.doesNotMatch(m.subject + m.text + m.html, /montonio|visma|mobilepay|vipps/i);
  const bad = R('unpaid_booking_cancelled', row('fi', 'javascript:alert(1)', 'Saunahoito'), 'fi');
  assert.ok(!bad.html.includes('javascript:'));
});

test('reservation_cancelled (booking_281): heti lähtevä peruutusviesti; hyvitysteksti lähetyshetken tilan mukaan; ei hyvitystä → ei mainintaa', { skip }, () => {
  const RES = [{ product_name: 'Yleinen vuoro', product_name_en: 'Public sauna', starts_at: '2026-11-20T15:00:00Z', ends_at: '2026-11-20T17:00:00Z', persons: 2 }];
  const row = (locale, c) => ({ ...base(locale), kind: 'reservation_cancelled', cancellation: { reservations: RES, refunds: [], gift_card: [], order_kept: false, ...c } });
  const doneR = { refund_id: 1, amount: 18, status: 'done', kind: 'money', receipt: { receipt_no: 'H-2026-000045', public_token: 'tok', total: -18 }, receipt_sent_separately: false };
  // 1) Montonio vahvisti jo → "hyvitetty" + kuitti liitteenä (yksi viesti)
  const fi = R('reservation_cancelled', row('fi', { refunds: [doneR], gift_card: [{ action: 'returned', amount: 20, valid_to: '2027-05-30', code_last4: '8001' }] }), 'fi');
  const en = R('reservation_cancelled', row('en', { refunds: [doneR] }), 'en');
  assert.match(fi.subject, /^Varaus peruttu 15321/);
  assert.ok(fi.text.includes('Varauksesi on peruttu.') && fi.text.includes('Yleinen vuoro'));
  assert.ok(fi.text.includes('Hyvitimme 18,00 € alkuperäiselle maksutavalle. Hyvityskuitti on liitteenä PDF-tiedostona.'), fi.text);
  assert.ok(!fi.text.includes('käsittelyssä'));
  assert.ok(fi.text.includes('palautettiin lahjakortille (koodi …8001)'));
  assert.match(fi.text, /Ystävällisin terveisin,\nTapio\nSipoonjoen Perinnesauna\n$/);
  assert.ok(hrefs(fi.html).includes(ORDER_URL), 'tilauslinkki');
  assert.match(en.subject, /^Booking cancelled 15321/);
  assert.ok(en.text.includes('Public sauna') && en.text.includes('We have refunded 18.00 € to the original payment method. The refund receipt is attached as a PDF.'));
  for (const m of [fi, en]) assert.doesNotMatch(m.subject + m.text + m.html, /montonio|visma|mobilepay|vipps/i, 'ei maksuvälittäjän nimeä');
  // 2) hyvitys kesken → "käsittelyssä", kuitti erikseen myöhemmin
  const pend = R('reservation_cancelled', row('fi', { refunds: [{ refund_id: 2, amount: 30, status: 'requested', kind: 'money', receipt: null }] }), 'fi');
  assert.ok(pend.text.includes('Hyvitys 30,00 € on käsittelyssä. Saat hyvityskuitin erillisenä viestinä, kun hyvitys on valmis.'), pend.text);
  assert.ok(!pend.text.includes('Hyvitimme') && !pend.text.includes('liitteenä'));
  const pendEn = R('reservation_cancelled', row('en', { refunds: [{ amount: 30, status: 'processing', kind: 'money' }] }), 'en');
  assert.ok(pendEn.text.includes('is being processed') && pendEn.text.includes('separate message'));
  // 2b) valmis, mutta kuitti lähti jo erikseen
  const sep = R('reservation_cancelled', row('fi', { refunds: [{ ...doneR, receipt: null, receipt_sent_separately: true }] }), 'fi');
  assert.ok(sep.text.includes('Hyvityskuitti on lähetetty sinulle erillisenä viestinä.') && !sep.text.includes('liitteenä'));
  // 3) ei hyvitystä → ei hyvitysosiota, ei "käsittelyssä", ei kuittia
  for (const locale of ['fi', 'en']) {
    const none = R('reservation_cancelled', row(locale, {}), locale);
    const visible = none.html.replace(/<[^>]*>/g, ' ');   // näkyvä teksti (logon tiedostonimi logo-kuitti.png ei ole mainta)
    assert.doesNotMatch(none.subject + none.text + visible, /hyvit|käsittelyssä|kuitti|refund|receipt|being processed/i, `${locale}: ei hyvitysmainintaa`);
    assert.ok(none.text.includes(locale === 'fi' ? 'Varauksesi on peruttu.' : 'Your booking has been cancelled.'));
  }
  const kept = R('reservation_cancelled', row('fi', { order_kept: true }), 'fi');
  assert.ok(kept.text.includes('tilauksesi on yhä voimassa'));
  assert.doesNotMatch(kept.text, /hyvit/i);
  const lost = R('reservation_cancelled', row('fi', { gift_card: [{ action: 'forfeited', amount: 15 }] }), 'fi');
  assert.ok(lost.text.includes('Lahjakortilla maksettua osuutta (15,00 €) ei palauteta.') && !lost.text.includes('Hyvitimme'));
  const empty = R('reservation_cancelled', { ...base('fi'), kind: 'reservation_cancelled' }, 'fi');
  assert.ok(empty.subject && empty.text && empty.html, 'tyhjä peruutusdata ei kaada');
});

test('event_message: henkilökunnan viesti, ei automaattista allekirjoitusta, ei tilaussummaa eikä välittäjän nimeä', { skip }, () => {
  const row = (locale, subject) => ({ ...base(locale), kind: 'event_message', event_message: { subject, body: 'Ota pyyhe mukaan.\nNähdään illalla.', event_name: 'Joulusauna', event_name_en: 'Christmas sauna', when_text: '14.11.2026 17:00' } });
  const fi = R('event_message', row('fi', 'Muistutus illasta'), 'fi');
  const en = R('event_message', row('en', 'Reminder'), 'en');
  assert.equal(fi.subject, 'Muistutus illasta');
  assert.match(fi.text, /Ota pyyhe mukaan/);
  assert.match(fi.text, /Tapahtuma: Joulusauna/);
  assert.match(fi.text, /Aika: 14\.11\.2026 17:00/);
  assert.match(fi.text, /Aika: 14\.11\.2026 17:00\n\n[^\n]+\n$/); // viimeisenä yhteystietorivi, ei allekirjoitusta
  assert.match(en.text, /Event: Christmas sauna/);
  for (const m of [fi, en]) {
    assert.doesNotMatch(m.text + m.html, /Tapio|Ystävällisin terveisin|Kind regards/); // booking_213: henkilökunta allekirjoittaa itse
    assert.doesNotMatch(m.subject + m.text + m.html, /montonio|visma|mobilepay|vipps|paybyway/i);
    assert.doesNotMatch(m.text, /36[,.]00|Yhteensä|Total/);
  }
  const stripped = R('event_message', { ...base('fi'), kind: 'event_message', event_message: { subject: 'Hei', body: 'Maksu Montonio kautta', event_name: 'Ilta', when_text: '1.1.2027 17:00' } }, 'fi');
  assert.doesNotMatch(stripped.text + stripped.html, /montonio/i);
  // Ei kaksoistervehdystä: oma "Hei!" korvaa pohjan tervehdyksen; ilman omaa tervehdystä pohja tervehtii kerran.
  const own = R('event_message', { ...base('fi'), kind: 'event_message', event_message: { subject: 'Muistutus', body: 'Hei!\n\nOta pyyhe mukaan.' } }, 'fi');
  assert.equal((own.text.match(/^Hei\b/gm) || []).length, 1);
  assert.match(own.text, /^Hei!\n\nOta pyyhe mukaan\./);
  assert.doesNotMatch(own.html, /Hei Matti|Hei,/); // pohjan tervehdys pois myös HTML:stä
  const ownEn = R('event_message', { ...base('en'), kind: 'event_message', event_message: { subject: 'Reminder', body: 'Hello everyone,\nBring a towel.' } }, 'en');
  assert.equal((ownEn.text.match(/^(Hello|Hi)\b/gm) || []).length, 1);
  assert.equal((fi.text.match(/^Hei\b/gm) || []).length, 1);
  const hyvaa = R('event_message', { ...base('fi'), kind: 'event_message', event_message: { subject: 'X', body: 'Hyvää huomenta! Ilta alkaa klo 17.' } }, 'fi');
  assert.equal((hyvaa.text.match(/^Hei\b/gm) || []).length, 0);
  const fallback = R('event_message', { ...base('fi'), kind: 'event_message', event_message: {} }, 'fi');
  assert.equal(fallback.subject, 'Viesti tapahtumasta');
  assert.doesNotMatch(fallback.text + fallback.html, /Tapio/);
});

test('payment_link_reminder: sama linkki, Tapio, Maksa verkossa, peruutuspäivä, ei Montonio-nimeä', { skip }, () => {
  const pay = { ...base('fi').payment, link_expires_at: '2026-11-14T20:00:00Z' };
  const fi = R('payment_link_reminder', { ...base('fi'), kind: 'payment_link_reminder', payment: pay, payment_reminder: { n: 2, kind: 'prepaid_before_expiry', cancel_if_unpaid: true } }, 'fi');
  assert.equal(fi.subject, 'Muistutus: maksulinkki tilaukseen 15321 – Sipoonjoen Perinnesauna');
  assert.match(fi.text, /Maksa verkossa/);
  assert.match(fi.text, /varaus perutaan/);
  assert.match(fi.text, /14\.11\.2026|14\.11\.2026/);
  assert.match(fi.html, /Maksa verkossa/);
  assert.ok(fi.text.includes(PAY_URL) && fi.html.includes(PAY_URL));
  assert.match(fi.text, /Tapio/);
  assert.doesNotMatch(fi.subject + fi.text + fi.html, /montonio|visma|mobilepay|vipps|paybyway/i);
  const en = R('payment_link_reminder', { ...base('en'), kind: 'payment_link_reminder', payment: { ...base('en').payment, link_expires_at: '2026-11-14T20:00:00Z' }, payment_reminder: { cancel_if_unpaid: true } }, 'en');
  assert.equal(en.subject, 'Reminder: payment link for order 15321 – Sipoonjoen Perinnesauna');
  assert.match(en.text, /Pay online/);
  assert.match(en.text, /booking will be cancelled/);
  assert.match(en.text, /Tapio/);
  assert.doesNotMatch(en.text, /Maksa verkossa|varaus perutaan/);
  const onsite = R('payment_link_reminder', { ...base('fi'), kind: 'payment_link_reminder', payment: { ...pay, link_expires_at: null }, payment_reminder: { cancel_if_unpaid: false, kind: 'onsite' } }, 'fi');
  assert.doesNotMatch(onsite.text, /varaus perutaan/);
  assert.match(onsite.text, /Maksa verkossa/);
  assert.equal(T.paymentReminderBlock({ kind: 'payment_link_reminder', payment: { link_url: '' }, order: { status: 'confirmed' } }), 'maksulinkki ei ole enää avoinna');
  assert.equal(T.paymentReminderBlock({ kind: 'payment_link_reminder', payment: { link_url: PAY_URL }, order: { status: 'cancelled' } }), 'tilaus ei ole lähetettävissä');
  assert.equal(T.paymentReminderBlock({ kind: 'payment_link', payment: { link_url: PAY_URL } }), null);
});

test('reservation_cancelled (booking_386): auto_intro ja partner_credit, ei maksuvälittäjän nimeä', { skip }, () => {
  const RES = [{ product_name: 'Yleinen vuoro', product_name_en: 'Public sauna', starts_at: '2026-11-20T15:00:00Z', ends_at: '2026-11-20T17:00:00Z', persons: 2 }];
  const row = (locale, c) => ({ ...base(locale), kind: 'reservation_cancelled', cancellation: { reservations: RES, refunds: [{ amount: 40, status: 'requested', kind: 'money' }], gift_card: [], auto_cancel: true, partner_credit_total: 25, partner_credit: [{ amount: 25, source: 'Elämyslahjat', code_masked: '1234', valid_to: '2027-06-30' }], ...c } });
  const fi = R('reservation_cancelled', row('fi', {}), 'fi');
  const en = R('reservation_cancelled', row('en', {}), 'en');
  assert.ok(fi.text.includes('Peruutit varauksesi verkossa. Peruutus on vahvistettu.'), fi.text);
  assert.ok(!fi.text.includes('Varauksesi on peruttu.'), 'auto korvaa tavallisen johdannon');
  assert.ok(fi.text.includes('Hyvitys 40,00 € on käsittelyssä'), fi.text);
  assert.ok(fi.text.includes('25,00 € jäi lahjakorttisi …1234 saldoksi'), fi.text);
  assert.ok(fi.text.includes('Elämyslahjat'), fi.text);
  assert.ok(en.text.includes('You cancelled your booking online. The cancellation is confirmed.'), en.text);
  assert.ok(en.text.includes('remains as credit on your gift card …1234'), en.text);
  for (const m of [fi, en]) assert.doesNotMatch(m.subject + m.text + m.html, /montonio|visma|mobilepay|vipps/i, 'ei maksuvälittäjän nimeä');
});
