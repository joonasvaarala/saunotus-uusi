// YHT-08: kokeilutilan (?mock=1) puuttuvat näkymät: Resurssit (vuorosäännöt, sulut), Kalenterisulut, Käyttäjät ja asiakasnäkymä. Osa 5: Aukiolot.
// Vain selaimen muistissa (options-mock.js liittää nämä handlereihin); ei verkkokutsuja, mikään ei tallennu. Muodot kuten tuotannon RPC:t.
const clone = (x) => structuredClone(x);

export function viewsMockHandlers({ st, need, err, now = new Date(), resources = [] }) {
  const iso = (days, hh = 12) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days, hh - 2)).toISOString();
  const spaces = resources.filter((r) => r.kind === 'space');
  const prods = (st.products || []).filter((p) => p.active !== false).slice(0, 4);
  st.scheduleRules ??= prods.map((p, i) => ({
    id: i + 1, product_id: p.id, label: p.name, weekdays: i % 2 ? [6, 7] : [3, 4, 5], start_time: `${String(14 + i).padStart(2, '0')}:00:00`, duration_minutes: 90,
    mode: i % 2 ? 'shared' : 'exclusive', min_persons: 1, max_persons: i % 2 ? 10 : 6, price_mode: i % 2 ? 'per_person' : 'fixed', included_persons: null,
    valid_from: null, valid_to: null, active: i !== 3, deadline_minutes: 60, sort_order: i + 1,
  }));
  st.spaceBlocks ??= spaces.length ? [{ id: 1, space_id: spaces[0].id, resource_code: spaces[0].code, starts_at: iso(3, 10), ends_at: iso(3, 14), reason: 'Huolto (esimerkki)', closure_event_id: null, active: true }] : [];
  st.closureEvents ??= [
    { id: 1, calendar_code: 'saunottajat', reason: 'Saunottaja lomalla (esimerkki)', starts_at: iso(5, 0), ends_at: iso(6, 0), all_day: true, class: 'closure', effective_block: true, override: null, override_note: null },
    { id: 2, calendar_code: 'saunottajat', reason: 'Koulutusjakso (esimerkki)', starts_at: iso(9, 8), ends_at: iso(11, 18), all_day: false, class: 'rough', effective_block: false, override: null, override_note: null },
  ];
  st.staff ??= [
    { user_id: 'mock-1', name: 'Kokeilu Käyttäjä', email: 'kokeilu@example.com', role: 'admin', active: true, public_staff_id: 1 },
    { user_id: 'mock-2', name: 'Aino Saunottaja', email: 'aino.saunottaja@example.com', role: 'staff', active: true, public_staff_id: 2 },
    { user_id: 'mock-3', name: 'Eero Päällikkö', email: 'eero.paallikko@example.com', role: 'manager', active: true, public_staff_id: null },
    { user_id: 'mock-4', name: 'Entinen Työntekijä', email: 'entinen@example.com', role: 'staff', active: false, public_staff_id: null },
  ];
  const ROLES = [{ code: 'admin', label: 'Pääkäyttäjä', is_staff: true }, { code: 'manager', label: 'Päällikkö', is_staff: true }, { code: 'staff', label: 'Työntekijä', is_staff: true }, { code: 'bot', label: 'Botti', is_staff: false }];
  const PUBLIC_STAFF = [{ id: 1, name: 'Kokeilu Käyttäjä', active: true }, { id: 2, name: 'Aino', active: true }, { id: 3, name: 'Eero', active: true }];
  const byId = (rows, id, what) => { const r = rows.find((x) => x.id === Number(id)); if (!r) throw err('not_found', `${what} ei löydy`); return r; };

  const consentOf = (c) => (c.marketing_consent != null ? !!c.marketing_consent : c.id % 2 === 1);
  const customerOrders = (cid) => {
    const by = new Map();
    for (const r of st.reservations.filter((x) => x.customer_id === cid)) {
      const o = by.get(r.order_id) || { order_id: r.order_id, order_no: r.order_no, status: r.order_status, payment_status: r.payment_status, total: 0, created_at: r.created_at, reservations: [] };
      o.total += Number(r.total_gross) || 0;
      o.reservations.push({ id: r.reservation_id, status: r.status, starts_at: r.starts_at, ends_at: r.ends_at, product_name: r.product_name, persons: r.persons });
      by.set(r.order_id, o);
    }
    return [...by.values()];
  };

  const changeProductQuote = (a) => {
    need('bookings.manage');
    const r = (st.reservations || []).find((x) => x.reservation_id === Number(a.p_reservation_id)); if (!r) return { ok: false, error_code: 'not_found', message: 'Varausta ei löydy' };
    const target = { 9001: { id: 3, name: 'Yleinen saunavuoro', from: '18:00', to: '20:00' }, 9002: { id: 8, name: 'Yksityisvuoro', from: '20:30', to: '22:30' } }[Number(a.p_rule_id)];
    if (!target) return { ok: false, error_code: 'slot_invalid', message: 'Valittu vuoro ei kelpaa' };
    if (target.id === r.product_id) return { ok: false, error_code: 'same_product', message: 'Kohdevuoro on samaa tuotetta' };
    const price = Number((st.products || []).find((p) => p.id === target.id)?.price ?? 30) * (target.id === 3 ? r.persons : 1);
    const old = Number(r.total_gross), paid = r.payment_status === 'paid' ? old : 0, diff = Math.round((price - old) * 100) / 100;
    const hel = (hm) => new Date(`${a.p_date}T${hm}:00+02:00`).toISOString();
    return { ok: true, quote: { order_no: r.order_no, old: { product_id: r.product_id, product_name: r.product_name, item_total: old, vat_rate: 25.5, starts_at: r.starts_at, ends_at: r.ends_at },
      new: { product_id: target.id, product_name: target.name, rule_id: Number(a.p_rule_id), item_total: price, vat_rate: 25.5, starts_at: hel(target.from), ends_at: hel(target.to) },
      old_total: old, new_total: price, diff, net_paid: paid, to_pay_after: Math.max(price - paid, 0), overpaid_after: Math.max(paid - price, 0), refundable_after: Math.max(paid - price, 0),
      vat_changes: false, paid_any: paid > 0, open_payment_link: false, quiet_discount_reset: false, partial_refunds_enabled: true } };
  };
  return {
    'select:schedule_rules': () => clone(st.scheduleRules),
    'select:space_blocks': () => clone(st.spaceBlocks.filter((b) => b.active && b.ends_at >= now.toISOString())),
    admin_create_block: (a) => {
      need('blocks.manage');
      const sp = spaces.find((s) => s.id === Number(a.p_space_id)); if (!sp) throw err('not_found', 'Tilaa ei löydy');
      if (!(a.p_ends_at > a.p_starts_at)) throw err('invalid_param', 'Sulun loppu on ennen alkua');
      const b = { id: Math.max(0, ...st.spaceBlocks.map((x) => x.id)) + 1, space_id: sp.id, resource_code: sp.code, starts_at: a.p_starts_at, ends_at: a.p_ends_at, reason: a.p_reason || null, closure_event_id: null, active: true };
      st.spaceBlocks.push(b); return { ok: true, id: b.id };
    },
    admin_delete_block: (a) => { need('blocks.manage'); const b = byId(st.spaceBlocks, a.p_id, 'Sulkua'); b.active = false; return { ok: true }; },
    // UX-vaihe 3 / osa 6: Kalenterin täyttöaste ja sulkujen muokkaus (muisti; muodot kuten booking_368:n RPC:t)
    admin_capacity_range: (a) => {
      const day = (d) => new Date(`${d}T12:00:00Z`);
      const days = []; for (let d = a.p_from; d <= a.p_to; d = new Date(day(d).getTime() + 864e5).toISOString().slice(0, 10)) {
        const dow = ((day(d).getUTCDay() + 6) % 7) + 1;
        const rules = st.scheduleRules.filter((r) => r.active && (r.kind || 'regular') === 'regular' && (r.weekdays || []).includes(dow) && (!r.valid_from || r.valid_from <= d) && (!r.valid_to || r.valid_to >= d));
        const persons = (st.reservations || []).filter((r) => String(r.starts_at).slice(0, 10) === d && ['confirmed', 'pending'].includes(r.status)).reduce((x, r) => x + (r.persons || 0), 0);
        const capacity = rules.reduce((x, r) => x + (r.max_persons || 0), 0), booked = Math.min(persons, capacity);
        days.push({ date: d, sessions: rules.length, available: rules.length, full: 0, closed: 0, unavailable: 0, capacity, booked, persons, fill_pct: capacity > 0 ? Math.min(100, Math.round(100 * booked / capacity)) : null });
      }
      const blocks = st.spaceBlocks.filter((b) => b.active && b.starts_at < `${a.p_to}T23:59:59Z` && b.ends_at > `${a.p_from}T00:00:00Z`)
        .map((b) => ({ id: b.id, space_id: b.space_id, space_name: spaces.find((x) => x.id === b.space_id)?.name || '', resource_code: b.resource_code, starts_at: b.starts_at, ends_at: b.ends_at, reason: b.reason, kind: b.closure_event_id != null ? 'calendar' : b.event_block_id != null ? 'event' : 'manual' }));
      return { from: a.p_from, to: a.p_to, can_edit: st.perms.includes('blocks.manage'), days, blocks };
    },
    admin_preview_block: (a) => {
      need('blocks.manage');
      const sp = spaces.find((s) => s.id === Number(a.p_space_id)); if (!sp) throw err('not_found', 'Kohdetta ei löydy');
      if (!(a.p_ends_at > a.p_starts_at)) throw err('bad_range', 'Sulun loppuajan on oltava alkuajan jälkeen');
      const old = a.p_block_id != null ? byId(st.spaceBlocks, a.p_block_id, 'Sulkua') : null;
      if (old && old.closure_event_id != null) throw err('closure_managed', 'Tämä sulku tulee sulkukalenterista');
      const reservations = (st.reservations || []).filter((r) => ['confirmed', 'pending'].includes(r.status) && r.starts_at < a.p_ends_at && r.ends_at > a.p_starts_at && (!r.space_code || r.space_code === sp.code))
        .map((r) => ({ reservation_id: r.reservation_id, order_no: r.order_no, status: r.status, persons: r.persons, starts_at: r.starts_at, ends_at: r.ends_at, customer_name: r.customer_name, product_name: r.product_name, role: 'space' }));
      const overlapping = st.spaceBlocks.filter((b) => b.active && b.space_id === sp.id && b.id !== a.p_block_id && b.starts_at < a.p_ends_at && b.ends_at > a.p_starts_at)
        .map((b) => ({ id: b.id, starts_at: b.starts_at, ends_at: b.ends_at, reason: b.reason, kind: b.closure_event_id != null ? 'calendar' : 'manual' }));
      return { ok: true, space: { id: sp.id, code: sp.code, name: sp.name }, starts_at: a.p_starts_at, ends_at: a.p_ends_at, block_id: a.p_block_id ?? null, can_save: reservations.length === 0,
        reservations, sessions: [], sessions_truncated: false, sessions_released: [], overlapping_blocks: overlapping };
    },
    admin_update_block: (a) => {
      need('blocks.manage');
      const b = byId(st.spaceBlocks, a.p_id, 'Sulkua'); if (!b.active) throw err('not_found', 'Sulkua ei löydy');
      if (b.closure_event_id != null) throw err('closure_managed', 'Tämä sulku tulee sulkukalenterista – muuta tai poista tapahtuma kalenterissa');
      if (!(a.p_ends_at > a.p_starts_at)) throw err('bad_range', 'Sulun loppuajan on oltava alkuajan jälkeen');
      const clash = (st.reservations || []).some((r) => ['confirmed', 'pending'].includes(r.status) && r.starts_at < a.p_ends_at && r.ends_at > a.p_starts_at && (!r.space_code || r.space_code === b.resource_code));
      if (clash) throw err('has_reservations', 'Ajalla on varauksia – peru ne ensin');
      const reason = String(a.p_reason ?? '').trim() || null;
      if (b.starts_at === a.p_starts_at && b.ends_at === a.p_ends_at && (b.reason || null) === reason) return { ok: true, id: b.id, unchanged: true };
      Object.assign(b, { starts_at: a.p_starts_at, ends_at: a.p_ends_at, reason });
      return { ok: true, id: b.id };
    },
    // UX-vaihe 3 / osa 7: Päivänäkymän pikatoiminnot (muisti; muodot kuten booking_369:n RPC:t). Mikään ei lähetä eikä hyvitä mitään.
    admin_day_row_actions: (a) => {
      const day = String(a.p_date);
      const rows = (st.reservations || []).filter((r) => String(r.starts_at).slice(0, 10) === day || new Date(r.starts_at).toLocaleDateString('sv-SE', { timeZone: 'Europe/Helsinki' }) === day)
        // booking_383: hoito-/rituaalilegit eivät enää estä tuotteen vaihtoa
        .map((r) => { const ok = r.status === 'confirmed'; return { reservation_id: r.reservation_id, order_id: r.order_id, order_no: r.order_no, change_product: ok, change_product_block: ok ? null : (r.status === 'confirmed' ? 'unsupported' : 'not_changeable') }; });
      return { date: day, can_manage: st.perms.includes('bookings.manage'), can_refund: st.perms.includes('payments.refund'), can_link: st.perms.includes('payments.manage'), partial_refunds_enabled: true, rows };
    },
    admin_change_product_preview: (a) => changeProductQuote(a),
    admin_change_product: (a) => {
      need('bookings.manage');
      const pv = changeProductQuote({ p_reservation_id: a.p_reservation_id, p_rule_id: a.p_rule_id, p_date: a.p_date });
      if (!pv.ok) throw err(pv.error_code, pv.message);
      if (!String(a.p_note || '').trim()) throw err('note_required', 'Anna syy');
      const r = st.reservations.find((x) => x.reservation_id === Number(a.p_reservation_id)); const q = pv.quote;
      Object.assign(r, { product_id: q.new.product_id, product_name: q.new.product_name, starts_at: q.new.starts_at, ends_at: q.new.ends_at, total_gross: q.new_total });
      return { ok: true, quote: q, reservation_id: r.reservation_id, old_total: q.old_total, total: q.new_total, refunds: [], refunded_total: 0, payment: a.p_create_link && q.to_pay_after > 0 ? { amount: q.to_pay_after } : null, notified: !!a.p_notify };
    },
    admin_update_resource: (a) => { need('resources.edit'); const r = byId(resources, a.p_id, 'Resurssia'); Object.assign(r, a.p_patch || {}); return { ok: true }; },
    admin_update_schedule_rule: (a) => {
      need('rules.edit');
      const r = byId(st.scheduleRules, a.p_id, 'Sääntöä');
      const allowed = ['label', 'active', 'min_persons', 'max_persons', 'deadline_minutes', 'valid_from', 'valid_to'];
      for (const [k, v] of Object.entries(a.p_patch || {})) if (allowed.includes(k)) r[k] = v;
      return { ok: true };
    },
    // UX-vaihe 3 / osa 5: Aukiolot (muisti; muodot kuten booking_367:n RPC:t)
    admin_opening_hours_overview: () => {
      const today = now.toISOString().slice(0, 10);
      st.sessionOverrides ??= []; st.extraSessions ??= [];
      const rj = (r) => ({ ...clone(r), start_time: String(r.start_time).slice(0, 5), kind: r.kind || 'regular', splittable: (r.kind || 'regular') === 'regular',
        product_name: (st.products || []).find((p) => p.id === r.product_id)?.name || '', price: { price_mode: r.price_mode, price: null, variant_id: r.price_variant_id ?? null, variant_label: null }, pools: [] });
      return {
        from: today, to: today, today, can_edit: st.perms.includes('rules.edit'),
        rules: st.scheduleRules.filter((r) => r.active && (r.kind || 'regular') === 'regular' && (!r.valid_to || r.valid_to >= today)).map(rj),
        extras: st.extraSessions.filter((r) => r.active).map((r) => ({ ...rj(r), reservations: [] })),
        overrides: clone(st.sessionOverrides), variants: [],
        site_hours: [{ id: 1, session_name: 'Yleiset vuorot ke–su (esimerkki)', swimsuit_rule: null, language: 'fi' }],
      };
    },
    admin_session_override_set: (a) => {
      need('rules.edit'); st.sessionOverrides ??= [];
      const ids = (a.p_rule_ids || []).map(Number);
      const rows = ids.map((id) => byId([...st.scheduleRules, ...(st.extraSessions || [])], id, 'Vuoroa'));
      if (a.p_capacity != null && rows.some((r) => r.mode === 'exclusive')) throw err('capacity_shared_only', 'Kapasiteetin voi muuttaa vain yleiselle vuorolle');
      const clear = !a.p_closed && a.p_capacity == null;
      const sessions = rows.map((r) => ({ rule_id: r.id, label: r.label, mode: r.mode, start_time: String(r.start_time).slice(0, 5), duration_minutes: r.duration_minutes, reservations: [], reserved_persons: 0, current: null }));
      if (a.p_preview === false) {
        st.sessionOverrides = st.sessionOverrides.filter((o) => !(ids.includes(o.rule_id) && o.session_date === a.p_date));
        if (!clear) for (const r of rows) st.sessionOverrides.push({ id: st.sessionOverrides.length + 1, rule_id: r.id, session_date: a.p_date, closed: !!a.p_closed, capacity: a.p_capacity ?? null, note: a.p_note || null, label: r.label, start_time: String(r.start_time).slice(0, 5), mode: r.mode, reserved_persons: 0 });
      }
      return { ok: true, preview: a.p_preview !== false, date: a.p_date, action: clear ? 'clear' : a.p_closed ? 'close' : 'capacity', capacity: a.p_capacity ?? null, sessions, saved: a.p_preview === false ? rows.length : 0 };
    },
    admin_extra_session_create: (a) => {
      need('rules.edit'); st.extraSessions ??= [];
      const t = byId(st.scheduleRules, a.p_template_rule_id, 'Pohjavuoroa');
      const dow = ((new Date(`${a.p_date}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;
      const n = { ...clone(t), ...(a.p_patch || {}), kind: 'extra', valid_from: a.p_date, valid_to: a.p_date, weekdays: [dow], active: true };
      const starts = `${a.p_date}T${String(n.start_time).slice(0, 5)}:00+02:00`;
      if (a.p_preview !== false) return { ok: true, preview: true, rule: n, starts_at: starts, ends_at: starts, conflicts: { sessions: [], blocks: [] } };
      n.id = 1000 + st.extraSessions.length; st.extraSessions.push(n);
      return { ok: true, preview: false, id: n.id, starts_at: starts, ends_at: starts, conflicts: { sessions: [], blocks: [] } };
    },
    admin_extra_session_cancel: (a) => { need('rules.edit'); const r = byId(st.extraSessions || [], a.p_id, 'Kertavuoroa'); r.active = false; return { ok: true }; },
    admin_schedule_rule_split: (a) => {
      need('rules.edit');
      const r = byId(st.scheduleRules, a.p_id, 'Vuorosääntöä');
      const patch = a.p_patch || {};
      if (!Object.keys(patch).length) throw err('no_change', 'Muutoksia ei ole');
      const changes = Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, { from: r[k] ?? null, to: v }]));
      const segs = [{ kind: 'old', valid_from: r.valid_from, valid_to: a.p_from }, { kind: 'new', valid_from: a.p_from, valid_to: a.p_until || r.valid_to }];
      if (a.p_until) segs.push({ kind: 'tail', valid_from: a.p_until, valid_to: r.valid_to });
      if (a.p_preview !== false) return { ok: true, preview: true, changes, segments: segs, dates_affected: 4, reservations: [], move_count: 0, keep_count: 0, waitlist_count: 0, override_count: 0, price_before: { price: null }, price_after: { price: null } };
      const id = Math.max(...st.scheduleRules.map((x) => x.id)) + 1;
      st.scheduleRules.push({ ...clone(r), ...patch, id, valid_from: a.p_from, valid_to: a.p_until || r.valid_to });
      r.valid_to = a.p_from;
      return { ok: true, preview: false, old_rule_id: r.id, new_rule_id: id, tail_rule_id: null, moved: 0, kept: 0, reservations: [] };
    },
    admin_closure_overview: () => {
      need('blocks.manage');
      return {
        calendars: [
          { code: 'saunottajat', name: 'Saunottajien kalenteri (esimerkki)', active: true, configured: true, resource_code: resources.find((r) => r.kind === 'person')?.code || null, consecutive_failures: 0, last_success_at: iso(-1, 22), last_stats: { events_seen: 2, candidates: 1, rough: 1 }, last_error: null },
          { code: 'huolto', name: 'Huoltokalenteri (esimerkki)', active: false, configured: false, resource_code: spaces[0]?.code || null, consecutive_failures: 0, last_success_at: null, last_stats: null, last_error: null },
        ],
        events: clone(st.closureEvents), conflicts: [],
        runs: [{ calendar_code: 'saunottajat', started_at: iso(-1, 22), outcome: 'ok', error: null, stats: { events_seen: 2, candidates: 1 } }],
      };
    },
    admin_set_closure_override: (a) => {
      need('blocks.manage');
      const e = byId(st.closureEvents, a.p_event_id, 'Tapahtumaa');
      const before = e.effective_block;
      e.override = a.p_override || null; e.override_note = a.p_note || null;
      e.effective_block = e.override === 'block' ? true : e.override === 'ignore' ? false : e.class === 'closure';
      return { ok: true, blocks_inserted: !before && e.effective_block ? 1 : 0, blocks_updated: 0, blocks_deleted: before && !e.effective_block ? 1 : 0 };
    },
    // booking_371: käyttäjänäkymä (vain muistissa; ei lähetä kutsuja). Kutsun tila: mock-3 kutsuttu eikä ole kirjautunut.
    admin_staff_overview: () => {
      need('staff.manage');
      const ROLE_INFO = {
        admin: { label: 'Pääkäyttäjä (admin)', description: 'Kaikki oikeudet, myös henkilöstön ja roolien hallinta', permissions: ['bookings.manage', 'messages.edit', 'pos.use', 'settings.edit', 'staff.manage'] },
        manager: { label: 'Ylläpitäjä (manager)', description: 'Varaukset + hinnat, kuvaukset, tuoteasetukset, asetukset, resurssit ja vuorosäännöt; ei henkilöstön hallintaa', permissions: ['bookings.manage', 'messages.edit', 'pos.use', 'settings.edit'] },
        staff: { label: 'Peruskäyttäjä (staff)', description: 'Näkee ja luo/muokkaa varauksia ja asiakkaita; ei hinnan/tuotteen/asetusten muokkausta', permissions: ['bookings.manage', 'pos.use'] },
      };
      const day = 864e5;
      return { ok: true, invite_resend_available: false,
        staff: st.staff.map((s) => ({ user_id: s.user_id, email: s.email, name: s.name, role: s.role, role_label: ROLE_INFO[s.role]?.label || s.role, role_description: ROLE_INFO[s.role]?.description || '',
          active: s.active, public_staff_id: s.public_staff_id,
          invite_status: !s.active ? 'inactive' : s.user_id === 'mock-3' ? 'invited' : 'active',
          invited_at: s.user_id === 'mock-3' ? new Date(now.getTime() - 2 * day).toISOString() : null,
          last_sign_in_at: s.active && s.user_id !== 'mock-3' ? new Date(now.getTime() - day).toISOString() : null })),
        roles: Object.entries(ROLE_INFO).map(([code, r]) => ({ code, label: r.label, description: r.description, permissions: [...r.permissions] })) };
    },
    admin_update_staff: (a) => {
      need('staff.manage');
      const s = st.staff.find((x) => x.user_id === a.p_user_id); if (!s) throw err('no_such_staff', 'Käyttäjää ei löydy henkilökunnasta (booking.staff)');
      const name = String(a.p_name ?? '').replace(/\s+/g, ' ').trim();
      if (name.length < 1 || name.length > 100 || /[<>]/.test(name)) throw err('invalid_name', 'Anna nimelle 1–100 merkkiä');
      const changed = s.name !== name; s.name = name;
      return { ok: true, user_id: s.user_id, name, changed };
    },
    admin_list_staff: () => { need('staff.manage'); return clone(st.staff); },
    admin_list_roles: () => clone(ROLES),
    admin_list_public_staff: () => clone(PUBLIC_STAFF),
    admin_set_staff_role: (a) => {
      need('staff.manage');
      const s = st.staff.find((x) => x.user_id === a.p_user_id); if (!s) throw err('not_found', 'Käyttäjää ei löydy');
      if (!ROLES.some((r) => r.code === a.p_role && r.is_staff)) throw err('invalid_param', 'Tuntematon rooli');
      s.role = a.p_role; return { ok: true };
    },
    admin_link_public_staff: (a) => {
      need('staff.manage');
      const s = st.staff.find((x) => x.user_id === a.p_user_id); if (!s) throw err('not_found', 'Käyttäjää ei löydy');
      s.public_staff_id = a.p_public_staff_id == null || a.p_public_staff_id === '' ? null : Number(a.p_public_staff_id); return { ok: true };
    },
    // HALL-ASIAKKAAT-01: asiakasnäkymän paikallaan muokkaus (kuten admin_update_customer: sallitut kentät, tyyppi- ja y-tunnussäännöt; vain muistissa)
    admin_update_customer: (a) => {
      need('customers.manage');
      const c = byId(st.customers, a.p_id, 'Asiakasta'); const p = a.p_patch || {};
      // booking_374: tags (rajattu lista, sama tarkistus kuin palvelimella); ei muita kenttiä samassa kutsussa estetä
      if ('tags' in p) {
        const TAGS = ['vip', 'allergy', 'pays_on_site', 'no_show_risk'];
        if (!Array.isArray(p.tags) || p.tags.length > 20 || p.tags.some((x) => !TAGS.includes(x))) throw err('invalid_tags', 'Tuntematon tagi');
        c.tags = TAGS.filter((x) => p.tags.includes(x)); delete p.tags;
      }
      const ok = ['name', 'email', 'phone', 'company', 'address', 'zip', 'city', 'country', 'language', 'notes', 'marketing_consent', 'customer_kind', 'business_id', 'einvoice_address', 'einvoice_operator', 'invoice_reference'];
      for (const k of Object.keys(p)) if (!ok.includes(k)) throw err('unknown_field', `Kenttää ei saa muokata: ${k}`);
      if ('name' in p && !String(p.name || '').trim()) throw err('invalid_name', 'Nimi ei voi olla tyhjä');
      const next = { ...c, ...p };
      if (next.customer_kind === 'company' && (!String(next.company || '').trim() || !next.business_id)) throw err('invalid_company', 'Yritysasiakkaalla pitää olla yrityksen nimi ja kelvollinen y-tunnus');
      if ('marketing_consent' in p && !!p.marketing_consent !== consentOf(c)) { next.marketing_consent_at = p.marketing_consent ? now.toISOString() : c.marketing_consent_at ?? null; next.marketing_consent_source = p.marketing_consent ? 'admin' : c.marketing_consent_source ?? null; }
      Object.assign(c, next); return { ok: true };
    },
    admin_get_customer: (a) => {
      const c = st.customers.find((x) => x.id === Number(a.p_id)); if (!c) throw err('not_found', 'Asiakasta ei löydy');
      const orders = customerOrders(c.id);
      const open = orders.filter((o) => ['unpaid', 'partially_paid'].includes(o.payment_status) && !['cancelled', 'expired'].includes(o.status));
      return {
        id: c.id, name: c.name, email: c.email || null, phone: c.phone || null, customer_kind: c.customer_kind || 'private', company: c.company || null, business_id: c.business_id || null,
        address: c.address || null, zip: c.zip || null, city: c.city || null, einvoice_address: c.einvoice_address || null, einvoice_operator: c.einvoice_operator || null, invoice_reference: c.invoice_reference || null,
        customer_type: c.customer_type || 'regular',
        tags: [...(c.tags || [])], stats: { no_show: c.mock_no_show || 0, last_no_show: c.mock_no_show ? '2026-09-12T15:00:00Z' : null },
        language: c.language || 'fi', notes: c.notes || '', marketing_consent: consentOf(c), marketing_consent_at: c.marketing_consent_at ?? (consentOf(c) ? '2026-06-01T09:00:00Z' : null), marketing_consent_source: c.marketing_consent_source ?? (consentOf(c) ? 'shop' : null),
        created_at: c.created_at || '2026-05-01T09:00:00Z', anonymized_at: c.anonymized_at || null, merged_into: null,
        open_balance: open.reduce((n, o) => n + o.total, 0), open_orders: open.length,
        gift_cards: { bought_count: 0, bought_total: 0, redeemed_count: 0, bought: [] },
        annual_cards: (st.annualCards || []).filter((x) => x.customer_id === c.id).map((x) => ({ id: x.id, notes: x.notes || null, code: x.code, valid_from: x.valid_from, valid_to: x.valid_to, active: x.active !== false })),
        orders,
      };
    },
    // booking_374: tagit ja no-show-määrä asiakkaille (päivänäkymä, tilaus, uusi varaus). Vain muistissa.
    admin_customer_flags: (a) => {
      const ids = Array.isArray(a.p_customer_ids) ? a.p_customer_ids : [];
      if (ids.length > 500) throw err('too_many', 'Liikaa asiakkaita (enintään 500)');
      const flags = {};
      for (const id of ids) {
        const c = st.customers.find((x) => x.id === Number(id)); if (!c || c.anonymized_at) continue;
        const tags = c.tags || [], ns = c.mock_no_show || 0;
        if (tags.length || ns > 0) flags[String(c.id)] = { tags: [...tags], no_show: ns, last_no_show: ns ? '2026-09-12T15:00:00Z' : null };
      }
      return { ok: true, flags };
    },
    // booking_374: lähetetyt viestit (tyyppi, tila, aika; ei sisältöä). Esimerkkirivit asiakkaille 1 ja 2.
    admin_customer_emails: (a) => {
      const c = st.customers.find((x) => x.id === Number(a.p_customer_id)); if (!c) throw err('not_found', 'Asiakasta ei löydy');
      const lim = Math.min(100, Math.max(1, Number(a.p_limit) || 50));
      const hr = 36e5;
      const all = c.id === 1 ? [
        { id: 3, kind: 'newsletter', status: 'sent', created_at: new Date(now.getTime() - 20 * 24 * hr).toISOString(), sent_at: new Date(now.getTime() - 20 * 24 * hr + 6e4).toISOString(), attempts: 1, order_no: null },
        { id: 2, kind: 'receipt', status: 'failed', created_at: new Date(now.getTime() - 3 * 24 * hr).toISOString(), sent_at: null, attempts: 3, order_no: 1001 },
        { id: 1, kind: 'order_confirmation', status: 'sent', created_at: new Date(now.getTime() - 5 * 24 * hr).toISOString(), sent_at: new Date(now.getTime() - 5 * 24 * hr + 6e4).toISOString(), attempts: 1, order_no: 1001 },
      ].sort((x, y) => y.created_at.localeCompare(x.created_at)) : c.id === 2 ? [
        { id: 4, kind: 'payment_link_reminder', status: 'pending', created_at: new Date(now.getTime() - hr).toISOString(), sent_at: null, attempts: 0, order_no: 1002 },
      ] : [];
      return { ok: true, customer_id: c.id, total: all.length, limit: lim, items: all.slice(0, lim) };
    },
  };
}
