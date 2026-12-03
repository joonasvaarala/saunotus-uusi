// UX-vaihe 3 / osa 9 (HALL-KAYTTAJAT-01): Käyttäjät-näkymän puhdas logiikka. Ei verkkoa, ei DOMia.
// Ei muuta tunnuksia, rooleja tai oikeuksia: roolinvaihto kulkee edelleen admin_set_staff_role-kutsulla, tämä vain valmistelee vahvistuksen.

export const STATUS_KEYS = {
  invited: 'status_invited',
  active: 'status_active',
  blocked: 'status_blocked',
  inactive: 'status_inactive',
  no_auth: 'status_no_auth',
};

/** Kutsun tilan tekstiavain. Tuntematon / puuttuva → active (vanha kanta ilman tilatietoa). */
export function statusKey(s) {
  const st = String(s?.invite_status ?? '');
  if (STATUS_KEYS[st]) return STATUS_KEYS[st];
  return s?.active === false ? STATUS_KEYS.inactive : STATUS_KEYS.active;
}

/** Badge-tyyli kutsun tilalle (ui.js badge-luokat). */
export function statusBadgeKind(s) {
  const st = String(s?.invite_status ?? '');
  if (st === 'invited') return 'warn';
  if (st === 'blocked' || st === 'inactive' || st === 'no_auth') return 'err';
  return 'ok';
}

/** Palvelimen yhteenveto turvalliseen muotoon. Virheellinen vastaus → null (näkymä käyttää vanhaa polkua). */
export function readOverview(res) {
  if (!res || res.ok !== true || !Array.isArray(res.staff) || !Array.isArray(res.roles)) return null;
  const roles = res.roles.filter((r) => r && typeof r.code === 'string').map((r) => ({
    code: r.code, label: String(r.label ?? r.code), description: String(r.description ?? ''),
    permissions: Array.isArray(r.permissions) ? r.permissions.map(String) : [], is_staff: true,
  }));
  const staff = res.staff.filter((s) => s && typeof s.user_id === 'string').map((s) => ({
    user_id: s.user_id, email: s.email ?? null, name: String(s.name ?? ''), role: s.role, role_label: s.role_label ?? s.role,
    role_description: String(s.role_description ?? ''), active: s.active !== false, public_staff_id: s.public_staff_id ?? null,
    invite_status: s.invite_status ?? (s.active === false ? 'inactive' : 'active'), invited_at: s.invited_at ?? null, last_sign_in_at: s.last_sign_in_at ?? null,
  }));
  return { staff, roles, invite_resend_available: res.invite_resend_available === true };
}

/**
 * Roolinvaihdon vahvistuksen tiedot. roles järjestyksessä vahvin ensin (palvelin: sort_order).
 * direction: up = lisää oikeuksia, down = vähentää, same = ei muutosta.
 */
export function roleChange(roles, from, to) {
  const list = Array.isArray(roles) ? roles : [];
  const idx = (c) => list.findIndex((r) => r.code === c);
  const a = idx(from); const b = idx(to);
  const target = list[b] || null;
  const source = list[a] || null;
  let direction = 'same';
  if (from !== to) direction = a === -1 || b === -1 ? 'same' : b < a ? 'up' : b > a ? 'down' : 'same';
  return {
    from, to, direction, changes: from !== to,
    fromLabel: source?.label || from, toLabel: target?.label || to, toDescription: target?.description || '',
    toIsAdmin: to === 'admin',
    permissionsGained: target && source ? target.permissions.filter((p) => !source.permissions.includes(p)) : [],
    permissionsLost: target && source ? source.permissions.filter((p) => !target.permissions.includes(p)) : [],
  };
}

/** Nimi kuten booking.admin_update_staff: 1–100 merkkiä siistittynä, ei < eikä >. */
export function validateStaffName(raw) {
  const value = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (value.length < 1 || value.length > 100 || /[<>]/.test(value)) return { ok: false, code: 'invalid_name' };
  return { ok: true, value };
}
