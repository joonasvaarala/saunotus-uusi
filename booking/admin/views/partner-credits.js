// booking_385: Lahjakortit › Kumppanisaldot. Lista (admin_list_partner_credits, is_staff), haku koodin loppuosalla / asiakkaalla / tilausnumerolla,
// tilasuodatin ja tiedot (admin_get_partner_credit: koko koodi + tapahtumat; palvelin kirjaa REVEAL-audit-rivin). Koodi on rahaa: listassa vain peitetty.
// Voimassaolo, osakäyttö ja automaattinen siirto näytetään palvelimen asetuksista (booking.settings partner_credit.*), ei kovakoodattuna.
import { h, dialog } from '../ui.js';
import { fmt } from '../talous-i18n.js';
import { loading, emptyBox, errorBox, pager, selectFld, searchFld } from './talous-ui.js';
import { pcrText } from '../partner-credit-texts.js';
import { PCR_STATUSES, PCR_PAGE, statusTone } from '../partner-credit-logic.js';

const money = (n) => fmt.money(n);
const badgeEl = (st) => h('span', { class: `badge ${statusTone(st)}`, 'data-status': st, text: pcrText(`st.${st}`) });

export function createPartnerCreditsTab({ api, onOpenOrder = () => {} }) {
  const st = { search: '', status: 'has_balance', offset: 0 };
  const info = h('p', { class: 'muted', 'data-testid': 'pcr-settings' });
  const count = h('p', { class: 'muted tl-count', role: 'status', 'data-testid': 'pcr-count' });
  const body = h('div', { 'data-testid': 'pcr-list' });
  const pg = h('div');
  let seq = 0;
  const search = searchFld(pcrText('search_placeholder'), 'pcr-search', (v) => { st.search = v; st.offset = 0; load(); });
  const status = selectFld(pcrText('status_label'), 'pcr-status', PCR_STATUSES, (c) => pcrText(`st.${c}`), st.status, (v) => { st.status = v; st.offset = 0; load(); });

  async function load() {
    const my = ++seq;
    body.replaceChildren(loading());
    try {
      const r = await api.list({ search: st.search, status: st.status || undefined, limit: PCR_PAGE, offset: st.offset });
      if (my !== seq) return;
      const s = r.settings;
      info.textContent = !s.enabled ? pcrText('disabled') : pcrText('settings_line', { months: s.valid_months ?? '–', partial: pcrText(s.partial_use ? 'yes' : 'no'), auto: pcrText(s.auto_release_on_cancel ? 'yes' : 'no') });
      count.textContent = r.total ? pcrText('count', { count: fmt.int(r.total) }) : '';
      body.replaceChildren(r.rows.length ? table(r.rows) : emptyBox(pcrText('empty')));
      pg.replaceChildren(r.total > PCR_PAGE ? pager({ total: r.total, offset: st.offset, limit: PCR_PAGE, onPage: (o) => { st.offset = o; load(); } }) : h('span'));
    } catch (e) { if (my === seq) { body.replaceChildren(errorBox(e, load)); count.textContent = ''; pg.replaceChildren(); } }
  }
  function table(rows) {
    const cols = ['code', 'source', 'customer', 'balance', 'released', 'valid_to', 'status', 'origin', 'last_used'];
    return h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl', 'data-testid': 'pcr-table' },
      h('thead', {}, h('tr', {}, cols.map((c) => h('th', { scope: 'col', text: pcrText(`col.${c}`) })), h('th', { scope: 'col' }))),
      h('tbody', {}, rows.map((r) => h('tr', { 'data-testid': 'pcr-row', 'data-id': String(r.id) },
        h('td', { class: 'mono', text: r.code_masked }),
        h('td', { text: r.source_label }),
        h('td', { text: r.customer ? (r.customer.name || r.customer.email || '–') : '–' }),
        h('td', { class: 'num', text: money(r.balance) }),
        h('td', { class: 'num', text: money(r.released_total) }),
        h('td', { text: fmt.date(r.valid_to) }),
        h('td', {}, badgeEl(r.status)),
        h('td', {}, r.origin_order_no ? h('a', { href: '#', 'data-testid': 'pcr-origin', text: String(r.origin_order_no), onclick: (e) => { e.preventDefault(); onOpenOrder(r.origin_order_no); } }) : '–'),
        h('td', { text: r.last_used_at ? fmt.dt(r.last_used_at) : '–' }),
        h('td', {}, h('button', { type: 'button', class: 'btn sm', 'data-testid': 'pcr-show', text: pcrText('show'), onclick: () => openDetail(r) })))))));
  }
  async function openDetail(row) {
    const box = h('div', { class: 'stack', 'data-testid': 'pcr-detail' }, loading());
    const d = dialog(pcrText('detail_title', { code: row.code_masked }), box, { wide: true });
    try {
      const { credit: c, ledger } = await api.get({ id: row.id });
      const kv = [['code_full', h('span', { class: 'mono', 'data-testid': 'pcr-code-full', text: c.code || c.code_masked })], ['col.source', c.source_label], ['col.status', badgeEl(c.status)],
        ['col.balance', money(c.balance)], ['col.released', money(c.released_total)], ['col.valid_to', fmt.date(c.valid_to)],
        ['col.customer', c.customer ? [c.customer.name, c.customer.email].filter(Boolean).join(' · ') : '–']];
      box.replaceChildren(
        h('dl', { class: 'ov-kv' }, kv.map(([k, v]) => [h('dt', { text: pcrText(k) }), typeof v === 'string' ? h('dd', { text: v }) : h('dd', {}, v)])),
        h('p', { class: 'muted ov-small', text: pcrText('reveal_note') }),
        h('h3', { text: pcrText('ledger_title') }),
        ledger.length ? h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl', 'data-testid': 'pcr-ledger' },
          h('thead', {}, h('tr', {}, ['at', 'event', 'delta', 'balance_after', 'order', 'note'].map((k) => h('th', { scope: 'col', text: pcrText(`col.${k}`) })))),
          h('tbody', {}, ledger.map((l) => h('tr', { 'data-reason': l.reason },
            h('td', { text: fmt.dt(l.at) }), h('td', { text: pcrText(`ledger.${l.reason}`) }),
            h('td', { class: 'num', text: `${l.delta > 0 ? '+' : ''}${money(l.delta)}` }), h('td', { class: 'num', text: money(l.balance_after) }),
            h('td', {}, l.order_no ? h('a', { href: '#', text: String(l.order_no), 'aria-label': pcrText('open_order', { order_no: l.order_no }), onclick: (e) => { e.preventDefault(); d.close(); onOpenOrder(l.order_no); } }) : '–'),
            h('td', { text: l.note || '' })))))) : emptyBox(pcrText('ledger_empty')));
    } catch (e) { box.replaceChildren(errorBox(e)); }
  }
  const node = h('div', { class: 'stack', 'data-testid': 'pcr-tab' },
    h('p', { class: 'muted', text: pcrText('lead') }), info,
    h('div', { class: 'row wrap tl-filters' }, search.node, status), count, body, pg);
  return { node, load, focusSearch: () => search.input.focus() };
}
