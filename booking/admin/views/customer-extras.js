// UX-vaihe 3 / osa 14 (HALL-ASIAKKAAT-03): asiakastagit (rajattu lista), no-show-huomautus ja lähetettyjen viestien lista.
// Tagit näkyvät asiakasnäkymässä, tilausnäkymässä, päivänäkymän varausrivillä ja uutta varausta tehdessä. Palvelin: booking_374.
// Kaikki haut sietävät puuttuvan funktion (migraatio ei ajettu): ei merkkejä tai rauhallinen selite, ei virhettä.
import { h, run, toast, errMsg } from '../ui.js';
import { fmt } from '../talous-i18n.js';
import { custxText as t } from '../customer-extras-texts.js';
import { TAGS, TAG_TONE, normalizeTags, toggleTag, sameTags, noShowWarning, kindKey, statusKey, statusTone } from '../customer-extras-logic.js';
import { fetchCustomerEmails, saveCustomerTags } from '../customer-extras-api.js';

export const tagLabel = (tag) => t(`tag_${tag}`);

/** Yksi tagi chipinä. Allergia näkyy punaisena; väri ei ole ainoa tieto (teksti on aina mukana). */
export const tagChip = (tag) => h('span', { class: `badge ${TAG_TONE[tag] || 'muted'} cx-chip cx-tag-${tag}`, 'data-testid': `cx-tag-${tag}`, text: tagLabel(tag) });

/** Tagit ja no-show yhtenä chip-rivinä (päivänäkymä, tilaus). Ei mitään → null. */
export function flagChips(flag, { noShow = true, testid = 'cx-chips' } = {}) {
  if (!flag) return null;
  const tags = normalizeTags(flag.tags), ns = noShow ? noShowWarning(flag) : { show: false };
  if (!tags.length && !ns.show) return null;
  const aria = [...tags.map(tagLabel), ns.show ? t('noshow_chip', { n: ns.n }) : null].filter(Boolean).join(', ');
  return h('span', { class: 'cx-chips', 'data-testid': testid, role: 'group', 'aria-label': t('tags_aria', { tags: aria }) },
    tags.map(tagChip),
    ns.show ? h('span', { class: 'badge err cx-chip cx-noshow', 'data-testid': 'cx-noshow', text: t('noshow_chip', { n: ns.n }) }) : null);
}

const whenText = (iso) => (iso ? fmt.date(iso) : '');

/** No-show-huomautus (asiakasnäkymän yläreuna, tilausnäkymän asiakaskortti, uusi varaus). Ei no-showta → null. */
export function noShowBanner(flag, { testid = 'cx-noshow-banner' } = {}) {
  const w = noShowWarning(flag);
  if (!w.show) return null;
  const when = whenText(w.last);
  return h('p', { class: 'cx-warn', role: 'status', 'data-testid': testid, text: t(when ? 'noshow_banner' : 'noshow_banner_nowhen', { n: w.n, when }) });
}

/** Uuden varauksen varoitus: no-show-huomautus + tagirivi. Ei mitään → null. */
export function newBookingWarning(flag) {
  if (!flag) return null;
  const tags = normalizeTags(flag.tags), ns = noShowWarning(flag);
  if (!tags.length && !ns.show) return null;
  return h('div', { class: 'cx-nb', role: 'status', 'data-testid': 'cx-nb-warning' },
    noShowBanner(flag, { testid: 'cx-nb-noshow' }),
    tags.length ? h('p', { class: 'cx-nb-tags', 'data-testid': 'cx-nb-tags', text: t('nb_tags_line', { tags: tags.map(tagLabel).join(', ') }) }) : null);
}

const cardShell = (testid) => h('section', { class: 'ov-card cx-card', 'data-testid': testid });
const head = (title, ...actions) => h('div', { class: 'ov-card-head' }, h('div', { class: 'row between' }, h('h2', { class: 'ov-h', text: title }), ...actions));
const linkBtn = (testid, text, onclick) => h('button', { type: 'button', class: 'linkish', 'data-testid': testid, text, onclick });

/** Tagikortti asiakasnäkymän sivupalkkiin. Muokkaus paikallaan: valintaruudut rajatusta listasta, tallennus admin_update_customer {tags}. */
export function tagsCard({ rpc, m, tags, canEdit, onSaved, api = { saveCustomerTags } }) {
  const current = normalizeTags(tags ?? m?.tags);
  const root = cardShell('cx-tags');
  const paintView = () => root.replaceChildren(...[
    head(t('tags_title'), canEdit && current.length ? linkBtn('cx-tags-edit', t('tags_edit'), paintEdit) : null),
    current.length ? flagChips({ tags: current }, { noShow: false, testid: 'cx-tags-view' }) : h('p', { class: 'muted ov-small', 'data-testid': 'cx-tags-none', text: t('tags_none') }),
    canEdit && !current.length ? h('button', { type: 'button', class: 'btn sm', 'data-testid': 'cx-tags-add', text: t('tags_add'), onclick: paintEdit }) : null,
    h('p', { class: 'muted ov-small', text: t('tags_hint') })].filter(Boolean));
  function paintEdit() {
    let draft = [...current];
    const boxes = TAGS.map((tag) => {
      const input = h('input', { type: 'checkbox', name: 'tag', value: tag, 'data-testid': `cx-opt-${tag}`, checked: draft.includes(tag),
        onchange: (e) => { draft = toggleTag(draft, tag, !!e.target.checked); } });
      return h('label', { class: 'cx-opt' }, input, h('span', { text: tagLabel(tag) }));
    });
    const form = h('form', { class: 'stack ov-edit cx-form', 'data-testid': 'cx-tags-form', onsubmit: (ev) => {
      ev.preventDefault();
      if (sameTags(current, draft)) { paintView(); return; }
      run(form.querySelector('button[type=submit]'), async () => {
        try { await api.saveCustomerTags(m.id, current, draft, rpc); }
        catch (e) {
          if (e && (e.status === 404 || /schema cache|PGRST202|42883|invalid_tags|unknown_field/i.test(`${e.code || ''} ${e.message || ''}`))) { toast(t('tags_not_ready'), 'err'); return; }
          toast(t('tags_save_failed', { error: errMsg(e) }), 'err'); return;
        }
        toast(t('tags_saved')); onSaved?.();
      });
    } },
    h('fieldset', { class: 'cx-fields' }, h('legend', { class: 'ov-cap', text: t('tags_group') }), boxes),
    h('div', { class: 'row wrap' }, h('button', { type: 'submit', class: 'btn primary', 'data-testid': 'cx-tags-save', text: t('tags_save') }),
      h('button', { type: 'button', class: 'btn ghost', 'data-testid': 'cx-tags-cancel', text: t('tags_cancel'), onclick: paintView })));
    root.replaceChildren(head(t('tags_title')), form);
  }
  paintView();
  return root;
}

const sentLine = (x) => {
  const when = x.sent_at || x.created_at;
  return when ? t(x.sent_at ? 'messages_sent_at' : 'messages_queued_at', { when: fmt.dt(when) }) : '';
};

/** Lähetetyt viestit -kortti: tyyppi, aika ja tila. Ei sisältöä eikä vastaanottajaa. Haku tehdään kortin sisällä; puuttuva funktio → selite. */
export function messagesCard({ rpc, id, api = { fetchCustomerEmails } }) {
  const root = cardShell('cx-messages');
  root.append(head(t('messages_title')), h('p', { class: 'muted ov-small', role: 'status', 'data-testid': 'cx-messages-loading', text: t('messages_loading') }));
  const paint = (r) => {
    const body = [];
    if (r.missing) body.push(h('p', { class: 'muted ov-small', 'data-testid': 'cx-messages-missing', text: t('messages_not_ready') }));
    else if (r.error) body.push(h('p', { class: 'err ov-small', role: 'alert', 'data-testid': 'cx-messages-error', text: t('messages_failed', { error: errMsg(r.error) }) }));
    else if (!r.items.length) body.push(h('p', { class: 'muted ov-small', 'data-testid': 'cx-messages-none', text: t('messages_none') }));
    else {
      body.push(h('ul', { class: 'cx-msgs', 'data-testid': 'cx-msg-list' }, r.items.map((x) => {
        const kk = kindKey(x.kind), sk = statusKey(x.status);
        return h('li', { class: 'cx-msg', 'data-testid': 'cx-msg', 'data-kind': x.kind, 'data-status': x.status },
          h('strong', { class: 'cx-msg-kind', text: kk ? t(kk) : x.kind || '–' }),
          h('span', { class: `badge ${statusTone(x.status)} cx-msg-status`, text: sk ? t(sk) : x.status || '–' }),
          h('small', { class: 'muted cx-msg-when', text: sentLine(x) }),
          x.order_no != null ? h('a', { class: 'ov-link cx-msg-order', href: `#/tilaukset/${x.order_no}`, text: t('messages_order', { no: x.order_no }) }) : null,
          x.attempts > 1 ? h('small', { class: 'muted', text: t('messages_tries', { n: x.attempts }) }) : null);
      })));
      if (r.total > r.shown) body.push(h('p', { class: 'muted ov-small', 'data-testid': 'cx-messages-more', text: t('messages_more', { shown: r.shown, total: r.total }) }));
      body.push(h('p', { class: 'muted ov-small', text: t('messages_hint') }));
    }
    root.replaceChildren(head(t('messages_title')), ...body);
  };
  Promise.resolve(api.fetchCustomerEmails(id, { rpc })).then(paint, (e) => paint({ items: [], total: 0, shown: 0, missing: false, error: e }));
  return root;
}
