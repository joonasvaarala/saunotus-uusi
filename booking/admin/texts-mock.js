// Kokeilutila (?mock=1): Tekstit-näkymän RPC:t selaimen muistissa (admin_texts_list/versions/approve/reject/rollback/mark_reviewed, texts_propose).
// KEKSITTYÄ DATAA; mikään ei mene verkkoon eikä tallennu. Säännöt (validointi, eskalointi, itsehyväksyntäesto, suojatut) samat kuin palvelimella (texts-logic.js peilaa).
import { validateText, escalation } from './texts-logic.js';

const SEED = [
  ['email.order.confirmation.subject', 'Vahvistus tilauksestasi {{var:order_no}}', 'Confirmation of your order {{var:order_no}}', { ph: ['{{var:order_no}}'], max: 200 }],
  ['email.order.confirmation.intro', 'Kiitos varauksestasi! Odotamme sinua saunalle.', 'Thank you for your booking! We look forward to seeing you.', { max: 600 }],
  ['email.reminder.body', 'Muistutus: varauksesi alkaa huomenna kello {{var:time}}.', 'Reminder: your booking starts tomorrow at {{var:time}}.', { ph: ['{{var:time}}'], max: 600, cls: 'protected' }],
  ['ui.shop.cta.book', 'Varaa aika', 'Book a time', { max: 80 }],
  ['ui.shop.cart.empty', 'Ostoskorisi on tyhjä.', 'Your cart is empty.', { max: 200, enStale: true }],
  ['ui.order.thanks.title', 'Kiitos tilauksesta!', 'Thank you for your order!', { max: 120 }],
  ['ui.gift.card.intro', 'Lahjakortti on voimassa 12 kuukautta.', 'The gift card is valid for 12 months.', { max: 300, cls: 'protected' }],
  ['page.front.hero.cta1', 'Varaa saunaelämys', 'Book a sauna experience', { max: 80 }],
  ['page.front.intro', 'Savusauna Helsingin sydämessä.', 'A smoke sauna in the heart of Helsinki.', { max: 400, pending: true }],
  ['seo.front.title', 'Savusauna Helsingissä | Saunotus', 'Smoke sauna in Helsinki | Saunotus', { max: 70 }],
  ['ui.site.skip', 'Siirry sisältöön', 'Skip to content', { max: 60 }],
  ['product.7.price_note', 'Hinta sisältää saunan ja pyyhkeen.', 'The price includes the sauna and a towel.', { max: 200 }],
  ['product.7.price', '49 €', '€49', { max: 20, cls: 'locked' }],
  ['faq.cancel.answer', 'Peruutus onnistuu maksutta 24 tuntia ennen.', 'Free cancellation up to 24 hours before.', { max: 400, cls: 'protected' }],
];

export function textsMockHandlers({ st, need, err }) {
  const nowIso = () => new Date().toISOString();
  const mk = (key, lang, text, o) => ({ key, lang, text, class: o.cls || 'normal', kind: 'plain', max_len: o.max || 400, placeholders: o.ph || [], version: 1, status: 'published', needs_translation: lang === 'en' && !!o.enStale, needs_review: false, review_note: null, published_at: '2026-11-20T10:00:00Z', versions: [{ version_id: 0, version: 1, status: 'published', text, base_version: 0, protected: false, proposed_by: 'Kokeilu', proposed_at: '2026-11-20T09:00:00Z', published_by: 'Kokeilu', published_at: '2026-11-20T10:00:00Z', reason: null, note: null }] });
  if (!st.texts) {
    let vid = 100; st.texts = new Map(); st.textVid = () => ++vid;
    for (const [key, fi, en, o] of SEED) {
      const a = mk(key, 'fi', fi, o), b = mk(key, 'en', en, o);
      for (const r of [a, b]) r.versions[0].version_id = st.textVid();
      if (o.pending && !o.cls) { a.versions.unshift({ version_id: st.textVid(), version: 2, status: 'proposed', text: fi.replace('Helsingin sydämessä', 'Helsingin keskustassa'), base_version: 1, protected: false, proposed_by: 'Aino Saunottaja', proposed_at: '2026-12-01T09:00:00Z', reason: 'Täsmennys' }); }
      st.texts.set(`${key}|fi`, a); st.texts.set(`${key}|en`, b);
    }
    if (st.perms.includes('settings.edit')) {   // manager ja admin (työntekijällä ei settings.edit-oikeutta)
      const perms = new Set(st.perms);
      perms.add('texts.propose'); perms.add('texts.approve');
      if (st.perms.includes('staff.manage')) { perms.add('texts.approve_protected'); perms.add('texts.manage'); }   // admin
      st.perms = [...perms];
    }
  }
  const row = (key, lang) => { const r = st.texts.get(`${String(key).toLowerCase()}|${lang}`); if (!r) throw err('not_found', 'Tekstiä ei löydy'); return r; };
  const pending = (r) => r.versions.filter((v) => ['draft', 'proposed', 'approved'].includes(v.status));
  const listRow = (r) => ({ key: r.key, lang: r.lang, class: r.class, kind: r.kind, max_len: r.max_len, placeholders: r.placeholders, text: r.text, version: r.version, latest_version: Math.max(...r.versions.map((v) => v.version)), status: pending(r).length ? 'pending' : 'published', needs_translation: r.needs_translation, needs_review: r.needs_review, review_note: r.review_note, published_at: r.published_at, updated_at: r.published_at, source: null, pending_count: pending(r).length, pending_protected: pending(r).some((v) => v.protected), editable: r.class !== 'locked' });
  const meta = (r) => ({ key: r.key, lang: r.lang, class: r.class, kind: r.kind, max_len: r.max_len, placeholders: r.placeholders, text: r.text, version: r.version, status: r.status, needs_review: r.needs_review, review_note: r.review_note, needs_translation: r.needs_translation, editable: r.class !== 'locked' });
  const can = (p) => st.perms.includes(p);
  const needApprover = () => { if (!(can('texts.approve') || can('texts.approve_protected') || can('texts.manage'))) throw err('forbidden', 'Ei oikeutta tähän toimintoon (texts.approve)'); };
  const publish = (r, v) => { for (const x of r.versions) if (x.status === 'published') { x.status = 'superseded'; x.is_current = false; } v.status = 'published'; v.published_at = nowIso(); v.published_by = 'Kokeilu Käyttäjä'; v.is_current = true; r.text = v.text; r.version = v.version; r.published_at = v.published_at; if (r.lang === 'fi') { const en = st.texts.get(`${r.key}|en`); if (en) en.needs_translation = true; } else r.needs_translation = false; };

  return {
    admin_texts_list: (a = {}) => {
      needApprover();
      const q = String(a.p_q || '').trim().toLowerCase();
      const items = [...st.texts.values()].filter((r) => (!a.p_prefix || r.key.startsWith(String(a.p_prefix).toLowerCase())) && (!a.p_lang || r.lang === a.p_lang)
        && (!q || r.key.includes(q) || r.text.toLowerCase().includes(q)) && (a.p_needs_review == null || r.needs_review === a.p_needs_review)
        && (!a.p_missing || (!r.text && r.class !== 'locked')) && (!a.p_pending || pending(r).length)).sort((x, y) => (x.key + x.lang < y.key + y.lang ? -1 : 1));
      const lim = Math.min(Math.max(a.p_limit || 100, 1), 500), off = Math.max(a.p_offset || 0, 0);
      return { ok: true, total: items.length, limit: lim, offset: off, items: items.slice(off, off + lim).map(listRow) };
    },
    admin_texts_versions: (a = {}) => {
      needApprover();
      const r = row(a.p_key, a.p_lang);
      return { ok: true, text: meta(r), versions: r.versions.slice().sort((x, y) => y.version - x.version).map((v) => ({ ...v, can_rollback: ['published', 'superseded'].includes(v.status) && v.version !== r.version && r.class !== 'locked', is_current: v.version === r.version && v.status === 'published' })) };
    },
    texts_propose: (a = {}) => {
      need('texts.propose');
      const r = row(a.p_key, a.p_lang);
      if (r.class === 'locked') throw err('text_locked', 'Tämä teksti on lukittu (hinnat, ALV, URL:t ja vastaavat); sitä ei voi ehdottaa');
      const v = validateText(a.p_text, r);
      if (!v.ok) { const c = v.errors[0].code; throw err(c === 'html' ? 'html_not_allowed' : c === 'empty' ? 'text_empty' : c === 'markup' ? 'markup_not_allowed' : c === 'control' ? 'invalid_text' : c, v.errors[0].code); }
      if (a.p_text === r.text) throw err('no_change', 'Teksti ei eroa julkaistusta');
      const esc = escalation(r.text, a.p_text), prot = r.class === 'protected' || esc.length > 0;
      for (const x of r.versions) if (['draft', 'proposed'].includes(x.status)) { x.status = 'superseded'; x.note = 'korvattu uudella ehdotuksella'; }
      const ver = Math.max(...r.versions.map((x) => x.version)) + 1;
      const nv = { version_id: st.textVid(), version: ver, status: a.p_draft ? 'draft' : 'proposed', text: a.p_text, base_version: r.version, protected: prot, proposed_by: 'Kokeilu Käyttäjä', proposed_at: nowIso(), reason: a.p_reason || null, note: null, own: true };
      r.versions.push(nv);
      return { ok: true, version_id: nv.version_id, version: ver, status: nv.status, protected: prot, escalation: esc, approver: prot ? 'texts.approve_protected' : 'texts.approve' };
    },
    admin_texts_approve: (a = {}) => {
      if (!(can('texts.approve') || can('texts.approve_protected'))) throw err('forbidden', 'Ei oikeutta tähän toimintoon (texts.approve)');
      const r = [...st.texts.values()].find((x) => x.versions.some((v) => v.version_id === a.p_version_id)); if (!r) throw err('not_found', 'Versiota ei löydy');
      const v = r.versions.find((x) => x.version_id === a.p_version_id);
      if (v.status !== 'proposed') throw err('bad_state', `Vain ehdotetun version voi hyväksyä (tila: ${v.status})`);
      if (v.base_version !== r.version) { v.status = 'stale'; throw err('stale_base', 'Julkaistu teksti on muuttunut ehdotuksen jälkeen; ehdota uudelleen'); }
      if (v.protected && !can('texts.approve_protected')) throw err('forbidden', 'Ei oikeutta tähän toimintoon (texts.approve_protected)');
      if (v.own && !can('texts.approve_protected') && !can('texts.approve_own')) throw err('self_approval', 'Omaa ehdotusta ei voi hyväksyä itse');
      if (a.p_publish === false) { v.status = 'approved'; return { ok: true, version_id: v.version_id, status: 'approved', protected: v.protected }; }
      publish(r, v); return { ok: true, version_id: v.version_id, status: 'published', protected: v.protected };
    },
    admin_texts_reject: (a = {}) => {
      needApprover();
      const r = [...st.texts.values()].find((x) => x.versions.some((v) => v.version_id === a.p_version_id)); if (!r) throw err('not_found', 'Versiota ei löydy');
      const v = r.versions.find((x) => x.version_id === a.p_version_id); v.status = 'rejected'; v.note = a.p_note || null; return { ok: true, version_id: v.version_id, status: 'rejected' };
    },
    admin_texts_rollback: (a = {}) => {
      if (!(can('texts.approve') || can('texts.approve_protected'))) throw err('forbidden', 'Ei oikeutta');
      const r = row(a.p_key, a.p_lang); const old = r.versions.find((x) => x.version === a.p_to_version); if (!old) throw err('not_found', 'Versiota ei löydy');
      if (r.class === 'protected' && !can('texts.approve_protected')) throw err('forbidden', 'Ei oikeutta tähän toimintoon (texts.approve_protected)');
      const ver = Math.max(...r.versions.map((x) => x.version)) + 1;
      const nv = { version_id: st.textVid(), version: ver, status: 'proposed', text: old.text, base_version: r.version, protected: r.class === 'protected', proposed_by: 'Kokeilu Käyttäjä', proposed_at: nowIso(), reason: `palautus versioon ${old.version}`, note: null };
      r.versions.push(nv); publish(r, nv); return { ok: true, version: ver, status: 'published' };
    },
    admin_texts_mark_reviewed: (a = {}) => { need('texts.approve'); const r = row(a.p_key, a.p_lang); r.needs_review = false; r.needs_translation = false; return { ok: true }; },
  };
}
