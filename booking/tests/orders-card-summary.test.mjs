import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  formatOrderItemLabel,
  formatOrderItemsSummary,
  formatCompactCreated,
  formatOrderReservationWhen,
  orderRowIcon,
  isOrderStatusException,
} from '../admin/orders-card-summary.js';
import { normOrderRow } from '../admin/talous-api.js';

test('oikeat PROD-lahjakorttitilaukset näyttävät tarkan lahjakortin nimen', () => {
  // #15870 Isla Piispa: Savusaunavuoro (entry_2, 2 hlö)
  assert.deepEqual(
    formatOrderItemsSummary({
      item_count: 1,
      items_preview: [{ name: 'Savusaunavuoro', kind: 'gift_card', gc_kind: 'product', qty: 1, persons: 2, amount: 58 }],
    }),
    { text: 'Savusaunavuoro (2 hlö)', extraText: '', kind: 'gift_card', isGiftCard: true },
  );

  // #15869 Alina Mänttäri: Arkivuorojen lahjakortti kahdelle (ei toista "(2 hlö)", koska "kahdelle" jo nimessä)
  assert.deepEqual(
    formatOrderItemsSummary({
      item_count: 1,
      items_preview: [{ name: 'Arkivuorojen lahjakortti kahdelle', kind: 'gift_card', gc_kind: 'product', qty: 1, persons: 2, amount: 50 }],
    }),
    { text: 'Arkivuorojen lahjakortti kahdelle', extraText: '', kind: 'gift_card', isGiftCard: true },
  );

  // #15868 Tuomas Talasma: Savusaunaelämys turvenaamiolla ja jalkakylvyllä (2 hlö)
  assert.deepEqual(
    formatOrderItemsSummary({
      item_count: 1,
      items_preview: [{ name: 'Savusaunaelämys turvenaamiolla ja jalkakylvyllä', kind: 'gift_card', gc_kind: 'product', qty: 1, persons: 2, amount: 88 }],
    }),
    { text: 'Savusaunaelämys turvenaamiolla ja jalkakylvyllä (2 hlö)', extraText: '', kind: 'gift_card', isGiftCard: true },
  );

  // #15866 Eevi Cederlof: Avoin lahjakortti 29 €
  assert.deepEqual(
    formatOrderItemsSummary({
      item_count: 1,
      items_preview: [{ name: 'Avoin lahjakortti', kind: 'gift_card', gc_kind: 'value', qty: 1, amount: 29 }],
    }),
    { text: 'Avoin lahjakortti 29 €', extraText: '', kind: 'gift_card', isGiftCard: true },
  );

  // #15892 Heli Meriläinen: Avoin lahjakortti 58 €
  assert.deepEqual(
    formatOrderItemsSummary({
      item_count: 1,
      items_preview: [{ name: 'Avoin lahjakortti', kind: 'gift_card', gc_kind: 'value', qty: 1, amount: 58 }],
    }),
    { text: 'Avoin lahjakortti 58 €', extraText: '', kind: 'gift_card', isGiftCard: true },
  );

  // #15843 Jani Hurme: 3 kpl Savusaunavuoro (2 hlö)
  assert.deepEqual(
    formatOrderItemsSummary({
      item_count: 1,
      items_preview: [{ name: 'Savusaunavuoro', kind: 'gift_card', gc_kind: 'product', qty: 3, persons: 2, amount: 58 }],
    }),
    { text: 'Savusaunavuoro (2 hlö) × 3', extraText: '', kind: 'gift_card', isGiftCard: true },
  );

  // #15802 Antti Aarvala: 20 kpl Avoin lahjakortti 29 €
  assert.deepEqual(
    formatOrderItemsSummary({
      item_count: 1,
      items_preview: [{ name: 'Avoin lahjakortti', kind: 'gift_card', gc_kind: 'value', qty: 20, amount: 29 }],
    }),
    { text: 'Avoin lahjakortti 29 € × 20', extraText: '', kind: 'gift_card', isGiftCard: true },
  );
});

test('varaukset, monirivitilaukset ja englanninkielinen muotoilu', () => {
  // #15887 Jaana Pirskanen: Yleinen vuoro 2 hlö
  assert.deepEqual(
    formatOrderItemsSummary({
      item_count: 1,
      items_preview: [{ name: 'Yleinen vuoro', kind: 'reservation', qty: 1, persons: 2 }],
    }),
    { text: 'Yleinen vuoro × 2', extraText: '', kind: 'reservation', isGiftCard: false },
  );

  // Monirivitilaus: Hoito + sauna (+1 muu)
  assert.deepEqual(
    formatOrderItemsSummary({
      item_count: 2,
      items_preview: [
        { name: 'Hoito + sauna', kind: 'reservation', qty: 1, persons: 1 },
        { name: 'Turvenaamio', kind: 'addon', qty: 1 },
      ],
    }),
    { text: 'Hoito + sauna', extraText: '(+1 muu)', kind: 'reservation', isGiftCard: false },
  );

  // 3 riviä FI & EN
  assert.equal(
    formatOrderItemsSummary({ item_count: 3, items_preview: [{ name: 'Yleinen vuoro', kind: 'reservation', qty: 1, persons: 1 }] }, 'fi').extraText,
    '(+2 muuta)',
  );
  assert.equal(
    formatOrderItemsSummary({ item_count: 3, items_preview: [{ name: 'Public session', kind: 'reservation', qty: 1, persons: 1 }] }, 'en').extraText,
    '(+2 more)',
  );
});

test('taaksepäin yhteensopivuus: puuttuvat kentät eivät kaada yhteenvetoa tai normOrderRow:ta', () => {
  assert.equal(formatOrderItemsSummary({}), null);
  assert.equal(formatOrderItemsSummary({ items_preview: [], item_count: 0 }), null);
  assert.equal(formatOrderItemLabel(null), '');

  const norm = normOrderRow({ order_id: 1, order_no: 15870, total: 58, paid: 58 });
  assert.deepEqual(norm.items_preview, []);
  assert.equal(norm.item_count, 0);

  const normWithItems = normOrderRow({
    order_id: 2,
    order_no: 15870,
    total: 58,
    paid: 58,
    items_preview: [{ name: 'Savusaunavuoro', kind: 'gift_card', gc_kind: 'product', qty: 1, persons: 2, amount: 58 }],
    item_count: 1,
  });
  assert.equal(normWithItems.item_count, 1);
  assert.equal(normWithItems.items_preview[0].name, 'Savusaunavuoro');
});

test('kompakti ostoaika ja varausaika (Europe/Helsinki)', () => {
  const now2026 = new Date('2026-12-21T10:00:00+02:00');
  assert.equal(formatCompactCreated('2026-12-20T16:16:00+02:00', 'fi', now2026), '20.12. 16.16');
  assert.equal(formatCompactCreated('2025-12-20T16:16:00+02:00', 'fi', now2026), '20.12.2025 16.16');
  assert.equal(formatCompactCreated('2026-12-20T16:16:00+02:00', 'en', now2026), '20 Dec 16:16');

  assert.equal(formatOrderReservationWhen('2026-12-22T18:00:00+02:00', 'fi', now2026), 'Ti 22.12. klo 18.00');
  assert.equal(formatOrderReservationWhen('2026-12-22T18:00:00+02:00', 'en', now2026), 'Tue 22 Dec 18:00');
  assert.equal(formatOrderReservationWhen(null, 'fi', now2026), '');
});

test('v3: tilaustyypin ikoni (gift, school, calendar, tag) ja poikkeustilan tunnistus', () => {
  assert.equal(orderRowIcon({ items_preview: [{ kind: 'gift_card', name: 'Avoin lahjakortti' }] }), 'gift');
  assert.equal(orderRowIcon({ items_preview: [{ kind: 'training', name: 'Perinnesaunottajakoulutus' }] }), 'school');
  assert.equal(orderRowIcon({ items_preview: [{ kind: 'reservation', name: 'Yleinen vuoro' }] }), 'calendar');
  assert.equal(orderRowIcon({ items_preview: [{ kind: 'product', name: 'Pellavapyyhe' }] }), 'tag');
  assert.equal(orderRowIcon({ items_preview: [], first_reservation_at: '2026-12-24T17:00:00+02:00' }), 'calendar');
  assert.equal(orderRowIcon({ items_preview: [] }), 'tag');

  assert.equal(isOrderStatusException({ payment_status: 'paid', status: 'confirmed' }), false);
  assert.equal(isOrderStatusException({ payment_status: 'unpaid', status: 'confirmed' }), true);
  assert.equal(isOrderStatusException({ payment_status: 'invoiced', status: 'confirmed' }), true);
  assert.equal(isOrderStatusException({ payment_status: 'refunded', status: 'confirmed' }), true);
  assert.equal(isOrderStatusException({ payment_status: 'paid', status: 'cancelled' }), true);
  assert.equal(isOrderStatusException({ payment_status: 'paid', status: 'confirmed', archived_at: '2026-12-20T10:00:00Z' }), true);
});

test('CSS: v3 erilliset kortit, ikonisarakkeinen linjaus, ei nuolia/kanavatekstiä/Maksettu-tägiä mobiilissa', () => {
  const css = readFileSync(new URL('../admin/admin.css', import.meta.url), 'utf8');
  assert.match(css, /\.tl-list\.orders\{gap:6px\}/);
  assert.match(css, /\.tl-list\.orders \.tl-head\{grid-template-columns:14px minmax\(0,1fr\) auto/);
  assert.match(css, /\.tl-list\.orders \.tl-type-ico\{[^}]*width:14px/);
  assert.match(css, /\.tl-list\.orders \.tl-when\{[^}]*font-weight:400/);
  assert.match(css, /\.tl-list\.orders \.tl-item-name\{[^}]*font-weight:500/);
  assert.match(css, /\.tl-list\.orders \.tl-sum-val\{[^}]*font-weight:500/);
  assert.match(css, /\.tl-list\.orders \.tl-badges,\.tl-list\.orders \.tl-chev\{display:none\}/);
  assert.match(css, /\.orders-drawer \.filter-toggle-label,\.orders-drawer \.filter-chev\{display:none\}/);

  const ordJs = readFileSync(new URL('../admin/views/talous-orders.js', import.meta.url), 'utf8');
  assert.match(ordJs, /orderRowIcon/);
  assert.match(ordJs, /isOrderStatusException/);
  assert.match(ordJs, /toggleIcon: 'sliders'/);
});
