// Resurssit: tila + kapasiteettipoolit (resources.edit), vuorosäännöt (rules.edit: turvalliset kentät) ja sulut.
// UX-vaihe 3 / osa 5: selkokieliset otsikot ja ohjeet (ui.admin.hours.res_*); kellonajat, viikonpäivät, kertavuorot, poikkeuspäivät ja
// kausihinnat muutetaan Aukiolot-näkymässä (#/aukiolot).
import { rpc, select } from '../sb.js';
import { h, helsinkiIso, dialog, field, toast, run, fmtDT, badge, money } from '../ui.js';
import { blockList, blockDialog } from './blocks.js';
import { hoursText as T, loadHoursTexts } from '../opening-hours-texts.js';

const WD = ['ma', 'ti', 'ke', 'to', 'pe', 'la', 'su'];
export async function render({ ctx, refs, reload }) {
  await loadHoursTexts(rpc);
  const isAdmin = ctx.can('resources.edit');
  const canRules = ctx.can('rules.edit');
  const [rules, blocks] = await Promise.all([
    select('schedule_rules', { select: '*', order: 'sort_order.asc,id.asc' }),
    select('space_blocks', { select: '*', active: 'eq.true', ends_at: `gte.${new Date().toISOString()}`, order: 'starts_at.asc' }),
  ]);
  const res = refs.resources.map((r) => {
    const cap = h('input', { type: 'number', min: 1, value: r.capacity ?? '', disabled: !isAdmin || r.kind === 'space', 'aria-label': `Kapasiteetti: ${r.name}` });
    return h('div', { class: 'card resource' }, h('div', { class: 'grow' }, h('strong', { text: r.name }), h('small', { text: ` ${r.kind === 'space' ? T('res_space') : T('res_pool')} · ${r.code}` })),
      r.kind === 'capacity_pool' ? h('label', { class: 'row' }, `${T('res_pool_cap')} `, cap) : null,
      isAdmin && r.kind === 'capacity_pool' ? h('button', { class: 'btn sm', type: 'button', text: 'Tallenna', onclick: (e) => run(e.target, async () => { await rpc('admin_update_resource', { p_id: r.id, p_patch: { capacity: +cap.value } }); toast('Tallennettu'); reload(true); }) }) : null);
  });
  const pn = (id) => refs.productById.get(id)?.name || id;
  const ruleRows = rules.map((r) => h('tr', { class: r.active ? '' : 'off' },
    h('td', { text: pn(r.product_id) }), h('td', { text: r.weekdays.map((d) => WD[d - 1]).join(' ') }), h('td', { text: `${r.start_time.slice(0, 5)} (${r.duration_minutes} min)` }),
    h('td', {}, badge(r.mode === 'exclusive' ? 'warn' : 'ok', r.mode === 'exclusive' ? 'yksityinen' : 'yleinen')), h('td', { text: r.max_persons ?? '' }),
    h('td', { text: r.price_mode === 'per_person' ? '€/hlö' : r.price_mode === 'fixed' ? 'kiinteä' : `kiinteä + lisä (${r.included_persons ?? ''} sis.)` }),
    h('td', { text: [r.valid_from, r.valid_to].filter(Boolean).join(' – ') }), h('td', { text: r.active ? '' : 'pois' }),
    h('td', {}, canRules ? h('button', { type: 'button', class: 'btn sm', onclick: () => editRule(r, pn(r.product_id), reload) }, 'Muokkaa') : null)));
  return [h('h1', { text: T('res_title') }), h('p', { class: 'muted', 'data-testid': 'res-lead', text: T('res_lead') }), h('div', { class: 'stack' }, res),
    h('h2', { text: T('res_rules_title') }), h('p', { class: 'muted', 'data-testid': 'res-rules-lead', text: T('res_rules_lead') }),
    h('p', {}, h('a', { class: 'btn sm', href: '#/aukiolot', 'data-testid': 'res-open-hours', text: T('res_open_hours') })),
    h('div', { class: 'tablewrap' }, h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, ['Tuote', 'Päivät', 'Alkaa', 'Tyyppi', 'Max hlö', 'Hinnoittelu', 'Voimassa', '', ''].map((x) => h('th', { text: x })))), h('tbody', {}, ruleRows))),
    h('h2', { text: T('res_blocks_title') }), blockList(blocks, refs, reload, 'Ei tulevia sulkuja.'), h('button', { type: 'button', class: 'btn ghost', onclick: () => blockDialog(null, refs, reload) }, '+ Lisää sulku')];
}

function editRule(r, productName, reload) {
  const num = (v) => (v === '' || v == null ? null : +v);
  const f = h('form', { class: 'stack' },
    h('p', { class: 'muted', text: `${productName} · ${r.start_time.slice(0, 5)} · ${r.duration_minutes} min · ${r.mode === 'exclusive' ? 'yksityinen' : 'yleinen'}` }),
    field('Nimi', h('input', { name: 'label', value: r.label || '', required: true })),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'active' }), ' Aktiivinen (myynnissä)'),
    h('div', { class: 'row wrap' }, field('Min hlö', h('input', { name: 'min_persons', type: 'number', min: 1, value: r.min_persons ?? 1 })), field('Max hlö', h('input', { name: 'max_persons', type: 'number', min: 1, value: r.max_persons ?? '' })),
      field('Myynti päättyy (min ennen alkua)', h('input', { name: 'deadline_minutes', type: 'number', min: 0, value: r.deadline_minutes ?? '' }))),
    h('div', { class: 'row wrap' }, field('Voimassa alkaen', h('input', { name: 'valid_from', type: 'date', value: r.valid_from || '' })), field('Voimassa asti', h('input', { name: 'valid_to', type: 'date', value: r.valid_to || '' }))),
    field('Muistiinpano', h('textarea', { name: 'notes', rows: 2, value: r.notes || '' })),
    h('button', { class: 'btn primary', type: 'submit', text: 'Tallenna sääntö' }));
  f.active.checked = !!r.active;
  const d = dialog('Muokkaa vuorosääntöä', f);
  f.addEventListener('submit', (ev) => { ev.preventDefault(); run(f.querySelector('button'), async () => {
    await rpc('admin_update_schedule_rule', { p_id: r.id, p_patch: { label: f.label.value.trim(), active: f.active.checked, min_persons: num(f.min_persons.value), max_persons: num(f.max_persons.value), deadline_minutes: num(f.deadline_minutes.value), valid_from: f.valid_from.value || null, valid_to: f.valid_to.value || null, notes: f.notes.value || null } });
    toast('Sääntö tallennettu'); d.close(); reload(true);
  }); });
}
