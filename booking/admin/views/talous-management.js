// Talous › Johdon raportti (UX-vaihe 3 / osa 13). Täyttöaste, myynti tuotteittain, lisämyynnin osuus, uudet ja palaavat asiakkaat sekä vertailu edelliseen vuoteen.
// Luvut tulevat palvelimelta (admin_management_report, vain luku, reports.view) samasta laskennasta kuin Raportit. Viikkosähköposti on rakennettu kytkimen taakse (pois päältä).
import { h, errMsg, todayHel, alertBox, skeleton, chip } from '../ui.js';
import { fmt } from '../talous-i18n.js';
import { FeatureNotReady } from '../closing-api.js';
import { closingText as X } from '../closing-texts.js';
import { readManagement, periodPreset, periodError, signed, shareOf } from '../closing-logic.js';

const M = (n) => fmt.money(n);
const btn = (text, onclick, testid, cls = 'btn') => h('button', { type: 'button', class: cls, text, onclick, 'data-testid': testid });
const PRESETS = ['p7', 'month', 'last_month', 'custom'];
const TOP = 15;

export function createManagementTab({ api }) {
  const node = h('section', { class: 'cl cl-mgmt', 'data-testid': 'management' });
  const today = todayHel();
  let preset = 'month', span = periodPreset('month', today), showAll = false, model = null, seq = 0;
  const body = h('div', { class: 'stack', 'data-testid': 'mgmt-body' });
  const errBox = h('p', { class: 'err', role: 'alert', hidden: true, 'data-testid': 'mgmt-period-error' });

  const from = h('input', { type: 'date', value: span.from, max: today, 'aria-label': X('mgmt_from'), 'data-testid': 'mgmt-from', onchange: (e) => customChange('from', e.target.value) });
  const to = h('input', { type: 'date', value: span.to, max: today, 'aria-label': X('mgmt_to'), 'data-testid': 'mgmt-to', onchange: (e) => customChange('to', e.target.value) });
  const chips = h('div', { class: 'row wrap', role: 'group', 'aria-label': X('mgmt_period') });
  const drawChips = () => chips.replaceChildren(...PRESETS.map((k) => chip(X(k === 'custom' ? 'mgmt_pcustom' : k === 'p7' ? 'mgmt_p7' : k === 'month' ? 'mgmt_pmonth' : 'mgmt_plast'), { on: preset === k, testid: `mgmt-preset-${k}`, onclick: () => pick(k) })));
  function pick(k) {
    preset = k;
    const p = periodPreset(k, today);
    if (p) { span = p; from.value = p.from; to.value = p.to; }
    drawChips();
    load();
  }
  function customChange(which, v) { span = { ...span, [which]: v }; preset = 'custom'; drawChips(); load(); }

  async function load() {
    const my = ++seq;
    const e = periodError(span.from, span.to);
    errBox.hidden = !e;
    if (e) { errBox.textContent = X(e === 'order' ? 'mgmt_err_order' : 'mgmt_err_long'); return; }
    body.replaceChildren(skeleton(X('mgmt_title'), 4));
    try {
      const res = await api.management(span.from, span.to);
      if (my !== seq) return;
      model = readManagement(res);
      if (!model) throw new Error('Virheellinen vastaus');
      draw();
    } catch (err) {
      if (my !== seq) return;
      if (err instanceof FeatureNotReady) body.replaceChildren(h('p', { class: 'muted tl-empty', role: 'status', 'data-testid': 'mgmt-not-ready', text: X('mgmt_not_ready') }));
      else if (err?.code === 'forbidden') body.replaceChildren(h('p', { class: 'muted tl-empty', role: 'status', 'data-testid': 'mgmt-no-perm', text: X('mgmt_no_perm') }));
      else body.replaceChildren(h('div', { class: 'tl-error', role: 'alert', 'data-testid': 'mgmt-error' }, h('p', { class: 'err', text: `${X('load_failed')} ${errMsg(err)}` }), btn(X('retry'), load, 'mgmt-retry')));
    }
  }

  const kpi = (id, label, value, detail) => h('div', { class: 'cl-kpi', 'data-testid': `mgmt-kpi-${id}` }, h('span', { class: 'cl-kpi-label', text: label }), h('strong', { class: 'cl-kpi-value', text: value }), h('span', { class: 'muted', text: detail || '' }));
  const pctTxt = (v) => (v == null ? X('none') : `${new Intl.NumberFormat('fi-FI', { maximumFractionDigits: 1 }).format(v)} %`);
  const cellVal = (kind, v) => (v == null ? X('none') : kind === 'money' ? M(v) : kind === 'pct' ? pctTxt(v) : fmt.int(v));
  function deltaCell(r) {
    if (r.now == null || r.prev == null) return X('mgmt_delta_new');
    if (r.kind === 'pct') return `${signed(r.delta)} ${X('mgmt_pp')}`;
    const abs = r.kind === 'money' ? `${signed(r.delta, 2)} €` : signed(r.delta, 0);
    return r.deltaPct == null ? abs : `${abs} (${signed(r.deltaPct)} %)`;
  }

  function draw() {
    const m = model;
    const kpis = h('div', { class: 'cl-kpis', 'data-testid': 'mgmt-kpis' },
      kpi('sales', X('mgmt_kpi_sales'), M(m.shopNet)), kpi('johku', X('mgmt_kpi_johku'), M(m.johkuGross)), kpi('combined', X('mgmt_kpi_combined'), M(m.combined)),
      kpi('fill', X('mgmt_kpi_fill'), pctTxt(m.fill.pct), m.fill.capacity > 0 ? X('mgmt_fill_detail', { booked: fmt.int(m.fill.booked), capacity: fmt.int(m.fill.capacity) }) : X('mgmt_fill_none')),
      kpi('upsell', X('mgmt_kpi_upsell'), pctTxt(m.upsell.pct), m.upsell.product > 0 ? X('mgmt_upsell_detail', { addon: M(m.upsell.addon), product: M(m.upsell.product) }) : X('mgmt_upsell_none')),
      kpi('customers', X('mgmt_kpi_customers'), fmt.int(m.customers.total), X('mgmt_customers_split', { new: fmt.int(m.customers.new), returning: fmt.int(m.customers.returning) })));
    const cmp = h('section', { class: 'tl-sec', 'data-testid': 'mgmt-compare' }, h('h3', { text: X('mgmt_cmp_title', { from: fmt.date(m.prevPeriod?.from), to: fmt.date(m.prevPeriod?.to) }) }),
      m.prevEmpty ? h('p', { class: 'muted', 'data-testid': 'mgmt-prev-empty', text: X('mgmt_delta_new') }) : null,
      h('table', { class: 'tl-table' }, h('thead', {}, h('tr', {}, [X('mgmt_col_metric'), X('mgmt_col_now'), X('mgmt_col_prev'), X('mgmt_col_delta')].map((c, i) => h('th', { scope: 'col', class: i ? 'r' : '', text: c })))),
        h('tbody', {}, m.rows.map((r) => h('tr', { 'data-metric': r.key }, h('th', { scope: 'row', text: X(`mgmt_m_${r.key}`) }), h('td', { class: 'r', text: cellVal(r.kind, r.now) }), h('td', { class: 'r', text: cellVal(r.kind, r.prev) }), h('td', { class: 'r', text: deltaCell(r) }))))));
    const rows = showAll ? m.products : m.products.slice(0, TOP);
    const products = h('section', { class: 'tl-sec', 'data-testid': 'mgmt-products' }, h('h3', { text: X('mgmt_products') }),
      m.products.length ? h('table', { class: 'tl-table' }, h('thead', {}, h('tr', {}, [X('mgmt_col_product'), X('mgmt_col_qty'), X('col_gross'), X('mgmt_col_share')].map((c, i) => h('th', { scope: 'col', class: i ? 'r' : '', text: c })))),
          h('tbody', {}, rows.map((p) => h('tr', {}, h('th', { scope: 'row', text: p.product }), h('td', { class: 'r', text: fmt.int(p.quantity) }), h('td', { class: 'r', text: M(p.gross) }), h('td', { class: 'r', text: pctTxt(shareOf(p.gross, m.productsTotal)) })))),
          h('tfoot', {}, h('tr', {}, h('th', { scope: 'row', text: X('row_total') }), h('td'), h('td', { class: 'r', 'data-testid': 'mgmt-products-total', text: M(m.productsTotal) }), h('td'))))
        : h('p', { class: 'muted', text: X('mgmt_products_none') }),
      m.products.length > TOP ? btn(showAll ? X('mgmt_show_top') : X('mgmt_show_all', { n: m.products.length }), () => { showAll = !showAll; draw(); }, 'mgmt-toggle-products', 'btn ghost tl-noprint') : null);
    const notes = h('div', { class: 'muted cl-notes' }, h('p', { text: X('mgmt_note_johku') }), h('p', { text: X('mgmt_note_customers') }),
      m.customers.noCustomer > 0 ? h('p', { 'data-testid': 'mgmt-nocust', text: X('mgmt_note_nocust', { n: m.customers.noCustomer }) }) : null,
      h('p', { 'data-testid': 'mgmt-weekly', text: m.weekly.enabled ? X('mgmt_weekly_on', { n: m.weekly.recipients }) : X('mgmt_weekly_off') }));
    body.replaceChildren(h('h2', { class: 'cl-title', text: `${X('mgmt_title')} ${fmt.date(m.period.from)} – ${fmt.date(m.period.to)}` }), kpis, cmp, products, notes,
      h('div', { class: 'row wrap tl-noprint' }, btn(X('mgmt_print'), () => { const old = document.title; document.title = `${X('mgmt_title')} ${m.period.from}`; window.print(); document.title = old; }, 'mgmt-pdf')));
  }

  drawChips();
  node.append(h('div', { class: 'cl-controls tl-noprint' }, chips, h('label', { class: 'fld' }, h('span', { text: X('mgmt_from') }), from), h('label', { class: 'fld' }, h('span', { text: X('mgmt_to') }), to)), errBox, body);
  return { node, load };
}
