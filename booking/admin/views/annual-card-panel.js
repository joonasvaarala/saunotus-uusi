// Vuosikorttikoodin näyttö kassalla (booking_146): koodi isona + Kopioi koodi, voimassaolo ja sähköpostin tila.
// Käyttö: Talous › Tilaukset -tilauksen tiedot (vuosikorttitilaus) ja dialogi heti maksun kirjauksen jälkeen. Tekstit: ../annual-card-texts.js.
import { h, dialog } from '../ui.js';
import { fmt } from '../talous-i18n.js';
import { acText } from '../annual-card-texts.js';
import { annualCardModel } from '../annual-card-logic.js';

async function copyText(text, node) {
  try { if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); return true; } } catch { /* varatapa alla */ }
  try {
    const r = document.createRange(); r.selectNodeContents(node); const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    return document.execCommand?.('copy') === true;
  } catch { return false; }
}

/** Palauttaa DOM-solmun tai null (ei vuosikorttitilaus). */
export function annualCardPanel(info) {
  const m = annualCardModel(info);
  if (!m) return null;
  if (m.state !== 'card') return h('div', { class: 'ac-panel', 'data-testid': 'annual-card' }, h('p', { class: 'ac-mail warn', 'data-testid': 'annual-card-note', text: acText(m.noteKey) }));
  // booking_356: jokainen kortti omana rivinään (koodi + kopioi + voimassaolo + henkilöraja). Yksi kortti näyttää samalta kuin ennen.
  const cardBlock = (c, i) => {
    const code = h('output', { class: 'ac-code', 'data-testid': 'annual-card-code', 'aria-label': acText('ui.admin.annual_card.code_label'), text: c.code });
    const live = h('span', { class: 'muted ac-copied', role: 'status', 'aria-live': 'polite', 'data-testid': 'annual-card-copied' });
    const btn = h('button', { type: 'button', class: 'btn', 'data-testid': 'annual-card-copy', text: acText('ui.admin.annual_card.copy'),
      onclick: async () => { live.textContent = (await copyText(c.code, code)) ? acText('ui.admin.annual_card.copied') : acText('ui.admin.annual_card.copy_failed'); } });
    return h('div', { class: 'ac-card', 'data-testid': 'annual-card-item', 'data-seats': String(c.seats) },
      c.holder && (m.multi || !c.holder.isBuyer) ? h('p', { class: 'ac-holder', 'data-testid': 'annual-card-holder' }, h('strong', { text: acText(c.holder.isBuyer ? 'ui.admin.annual_card.holder_buyer' : 'ui.admin.annual_card.holder', { name: c.holder.name }) }),
        [c.holder.email, c.holder.phone].filter(Boolean).length ? h('span', { class: 'muted', text: ` · ${[c.holder.email, c.holder.phone].filter(Boolean).join(' · ')}` }) : null) : null,
      m.multi ? null : h('span', { class: 'ac-label', text: acText('ui.admin.annual_card.code_label') }), code,
      h('div', { class: 'ac-row' }, btn, live),
      c.maxPersons > 1 ? h('p', { class: 'ac-seats', 'data-testid': 'annual-card-seats', text: acText('ui.admin.annual_card.seats', { n: c.maxPersons }) }) : null,
      h('p', { class: 'ac-valid', 'data-testid': i === 0 ? 'annual-card-valid' : 'annual-card-valid-more', text: acText('ui.admin.annual_card.valid', { from: fmt.date(c.from), to: fmt.date(c.to) }) }),
      c.noteKey ? h('p', { class: 'ac-mail err', text: acText(c.noteKey) }) : null,
      c.holderMailKey ? h('p', { class: 'muted ac-holder-mail', 'data-testid': 'annual-card-holder-email', text: acText(c.holderMailKey, { to: c.holder?.email || '' }) }) : null);
  };
  return h('div', { class: 'ac-panel', 'data-testid': 'annual-card' },
    m.multi ? h('span', { class: 'ac-label', 'data-testid': 'annual-card-count', text: acText('ui.admin.annual_card.codes_label', { n: m.cards.length }) }) : null,
    m.cards.map(cardBlock),
    h('p', { class: `ac-mail ${m.mail.tone}`, 'data-testid': 'annual-card-email', 'data-status': m.mail.status, text: acText(m.mail.key, { to: m.mail.to }) }),
    h('p', { class: 'muted ac-tell', text: m.maxPersons > 1 ? acText('ui.admin.annual_card.tell_seats', { n: m.maxPersons }) : acText('ui.admin.annual_card.tell') }));
}

/** Maksun kirjauksen jälkeen: dialogi, jos tilauksesta syntyi vuosikortti. Palauttaa dialogin tai null. */
export function showAnnualCardDialog(info) {
  const m = annualCardModel(info);
  if (!m || m.state !== 'card') return null;
  let d = null;
  d = dialog(acText('ui.admin.annual_card.created'), h('div', { class: 'stack' }, annualCardPanel(info),
    h('button', { type: 'button', class: 'btn primary', 'data-testid': 'annual-card-close', text: acText('ui.admin.annual_card.close'), onclick: () => d.close() })));
  d.setAttribute('data-testid', 'annual-card-dialog');
  return d;
}
