// Käyttäjät (vain staff.manage = admin): lista, kutsu sähköpostilla (Edge Function admin-users), roolin vaihto, käyttöönotto/poisto käytöstä, linkitys työntekijään (työvuorot).
import { rpc, fn, getSession } from '../sb.js';
import { h, field, toast, run, badge, dialog, empty, errMsg, fmtDT } from '../ui.js';
import { renderShiftStaffPanel } from './shift-staff-panel.js';
import { confirmAsk } from '../confirm.js';
import { usrxText as T, loadUsrxTexts } from '../kayttajat-texts.js';
import { statusKey, statusBadgeKind, readOverview, roleChange, validateStaffName } from '../kayttajat-logic.js';

const INVITE_ROLES = ['admin', 'manager', 'staff'];   // sama sallittulista kuin Edge Functionissa; asiakasrooleja ei voi kutsua
const ROLE_HELP = 'admin = kaikki, myös käyttäjähallinta; manager (ylläpitäjä) = varaukset, hinnat, asetukset, resurssit ja sulut + kaikkien työvuorot, ei käyttäjähallintaa; staff (peruskäyttäjä) = varaukset, asiakkaat, maksujen kirjaus ja omat työvuorot.';

export async function render({ ctx, reload }) {
  const me = getSession()?.user?.id;
  await loadUsrxTexts(rpc).catch(() => {});
  // booking_371: yhteenveto kutsun tilalla ja roolien kuvauksilla. Vanha kanta (ei admin_staff_overview) → entinen lista.
  const ov = readOverview(await rpc('admin_staff_overview').catch(() => null));
  const [staff, rolesAll] = ov ? [ov.staff, ov.roles] : await Promise.all([rpc('admin_list_staff'), rpc('admin_list_roles')]);
  const roles = ov ? rolesAll : rolesAll.filter((r) => r.is_staff);
  // public.staff-lista voi puuttua (public-skeema tyhjä tai ei oikeutta): linkitys on silloin pois käytöstä, muu toimii
  let pub = null, pubErr = null;
  try { pub = await rpc('admin_list_public_staff'); } catch (e) { pubErr = errMsg(e); }

  const rows = staff.map((s) => {
    const self = s.user_id === me;
    const roleSel = h('select', { 'aria-label': `Rooli: ${s.name}`, disabled: self || !s.active || null, title: self ? 'Omaa roolia ei voi vaihtaa' : null,
      onchange: (e) => run(e.target, async () => {
        const to = e.target.value;
        try {
          if (ov) {   // booking_371: vahvistus ennen roolinvaihtoa (rooli, kuvaus ja suunta näkyvät). Palvelinkutsu on entinen.
            const ch = roleChange(roles, s.role, to);
            const body = [T('role_confirm_body', { name: s.name, from: ch.fromLabel, to: ch.toLabel }), T('role_confirm_new', { desc: ch.toDescription }),
              ch.direction === 'up' ? T('role_confirm_up') : ch.direction === 'down' ? T('role_confirm_down') : null, ch.toIsAdmin ? T('role_confirm_admin') : null].filter(Boolean);
            if (!(await confirmAsk(body, { title: T('role_confirm_title'), yes: T('role_confirm_yes'), no: T('role_confirm_no'), testid: 'user-role-confirm' }))) { e.target.value = s.role; return; }
          }
          await rpc('admin_set_staff_role', { p_user_id: s.user_id, p_role: to }); toast(ov ? T('role_changed') : 'Rooli päivitetty'); reload();
        } catch (err) { e.target.value = s.role; throw err; }
      }) },
      roles.map((r) => h('option', { value: r.code, text: r.label, selected: r.code === s.role || null })));
    const linkSel = pub ? h('select', { 'aria-label': `Työntekijä (vuorotiedot): ${s.name}`, onchange: (e) => run(e.target, async () => { try { await rpc('admin_link_public_staff', { p_user_id: s.user_id, p_public_staff_id: e.target.value || null }); toast(e.target.value ? 'Linkitetty työntekijään' : 'Linkitys poistettu'); reload(); } catch (err) { e.target.value = s.public_staff_id || ''; throw err; } }) },
      h('option', { value: '', text: '– ei linkitetty –' }), pub.filter((p) => p.active || p.id === s.public_staff_id).map((p) => h('option', { value: p.id, text: p.name + (p.active ? '' : ' (ei aktiivinen)'), selected: p.id === s.public_staff_id || null })))
      : h('span', { class: 'muted', text: s.public_staff_id ? 'linkitetty' : 'ei linkitetty' });
    return h('div', { class: `card user${s.active ? '' : ' inactive'}`, 'data-user': s.email || s.user_id },
      h('div', { class: 'row wrap' }, h('div', { class: 'grow' }, h('strong', { text: s.name }), ' ', h('small', { text: s.email || s.user_id })), self ? badge('muted', 'sinä') : null,
        ov ? badge(statusBadgeKind(s), T(statusKey(s))) : (s.active ? null : badge('err', 'ei aktiivinen')),
        ov ? h('button', { class: 'btn sm ghost', type: 'button', 'data-testid': `user-edit-name-${s.user_id}`, 'aria-label': T('name_edit_for', { name: s.name }), text: T('name_edit'), onclick: () => editName(s, reload) }) : null),
      ov ? h('p', { class: 'muted', 'data-testid': `user-info-${s.user_id}` }, [
        s.last_sign_in_at ? T('last_login', { when: fmtDT(s.last_sign_in_at) }) : T('never_login'),
        s.invited_at ? ` · ${T('invited_on', { when: fmtDT(s.invited_at) })}` : '',
        s.role_description ? ` · ${s.role_description}` : ''].join('')) : null,
      ov && s.active && s.invite_status === 'invited' ? h('p', { class: 'notice', role: 'status', 'data-testid': `user-invite-note-${s.user_id}`, text: T('invite_note') }) : null,
      h('div', { class: 'user-grid' }, field('Rooli', roleSel), field('Työntekijä (työvuorot)', linkSel),
        h('div', { class: 'user-act' }, h('button', { class: `btn sm${s.active ? ' danger' : ''}`, type: 'button', disabled: self || null, title: self ? 'Et voi poistaa omaa tunnustasi käytöstä' : null, text: s.active ? 'Poista käytöstä' : 'Aktivoi',
          onclick: (e) => run(e.target, async () => {
            if (s.active && !(await confirmAsk(`Poistetaanko ${s.name} käytöstä? Kirjautuminen estetään.`, { yes: 'Poista käytöstä' }))) return;
            await fn('admin-users', { action: s.active ? 'deactivate' : 'reactivate', user_id: s.user_id }); toast(s.active ? 'Poistettu käytöstä' : 'Aktivoitu'); reload();
          }) }))));
  });
  return [h('h1', { text: 'Käyttäjät' }),
    ov ? rolesPanel(roles) : h('p', { class: 'muted', text: ROLE_HELP }),
    pubErr ? h('p', { class: 'notice', role: 'status', text: 'Työntekijälistaa (public-skeema) ei voitu lukea, joten linkitys työvuoroihin on pois käytöstä. Muu käyttäjähallinta toimii.' }) : null,
    h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', type: 'button', onclick: () => invite(reload, roles) }, '+ Kutsu käyttäjä')),
    h('div', { class: 'stack' }, rows.length ? rows : empty('Ei käyttäjiä.')),
    await renderShiftStaffPanel({ reload })];   // booking_153: vuorotarjousten omat sivut (ei kaada näkymää, jos RPC puuttuu)
}

function invite(reload, roles) {
  const opts = roles.filter((r) => INVITE_ROLES.includes(r.code));
  const f = h('form', { class: 'stack' },
    field('Sähköposti', h('input', { name: 'email', type: 'email', required: true, autocomplete: 'off', inputmode: 'email' }), 'Käyttäjä saa sähköpostiin linkin, jolla hän asettaa salasanan.'),
    field('Nimi', h('input', { name: 'name', required: true, maxlength: 100 })),
    field('Rooli', h('select', { name: 'role' }, opts.map((r) => h('option', { value: r.code, text: r.label, selected: r.code === 'staff' || null }))), ROLE_HELP),
    h('button', { class: 'btn primary', type: 'submit', text: 'Lähetä kutsu' }));
  const d = dialog('Kutsu käyttäjä', f);
  f.addEventListener('submit', (ev) => {
    ev.preventDefault();
    run(f.querySelector('button'), async () => {
      const res = await fn('admin-users', { action: 'invite', email: f.elements.email.value.trim(), name: f.elements.name.value.trim(), role: f.elements.role.value });
      if (res.dev_invite_link) {   // vain paikallinen kehityspalvelin palauttaa linkin; oikea Supabase lähettää sen sähköpostilla
        f.replaceChildren(h('p', { text: 'Kehitystila: kutsulinkki (tuotannossa lähtee sähköpostilla):' }), h('input', { readonly: true, value: res.dev_invite_link, 'aria-label': 'Kutsulinkki', onfocus: (e) => e.target.select() }),
          h('button', { class: 'btn', type: 'button', text: 'Sulje', onclick: () => { d.close(); reload(); } }));
        return;
      }
      toast(res.existing_user ? 'Käyttäjällä oli jo tunnus: rooli annettu' : 'Kutsu lähetetty'); d.close(); reload();
    });
  });
}

// booking_371: roolien kuvaukset ja oikeudet luettavina (palvelimelta: booking.roles + role_permissions).
function rolesPanel(roles) {
  return h('section', { class: 'box stack', 'data-testid': 'users-roles', 'aria-label': T('roles_title') },
    h('strong', { text: T('roles_title') }), h('p', { class: 'muted', text: T('roles_help') }),
    roles.map((r) => h('div', { class: 'stack', 'data-testid': `role-${r.code}` },
      h('div', {}, h('strong', { text: r.label }), ' ', h('small', { class: 'muted', text: r.description })),
      r.permissions.length ? h('details', {}, h('summary', { text: `${T('role_perms_show')} (${T('role_perms_count', { n: r.permissions.length })})` }),
        h('p', {}, r.permissions.map((p, i) => [i ? ' ' : '', h('code', { text: p })]))) : null)));
}

// booking_371: nimen muokkaus (vain näyttönimi; sähköposti, rooli ja oikeudet eivät muutu).
function editName(s, reload) {
  const input = h('input', { name: 'name', required: true, maxlength: 100, value: s.name, autocomplete: 'off', 'data-testid': 'user-name-input' });
  const err = h('p', { class: 'err', role: 'alert', hidden: true, 'data-testid': 'user-name-error', text: T('name_err_invalid') });
  const f = h('form', { class: 'stack', 'data-testid': 'user-name-form' }, field(T('name_label'), input, T('name_hint')), err,
    h('div', { class: 'row wrap' }, h('button', { class: 'btn primary', type: 'submit', text: T('name_save') }),
      h('button', { class: 'btn ghost', type: 'button', text: T('name_cancel'), onclick: () => d.close() })));
  const d = dialog(T('name_edit_for', { name: s.name }), f);
  f.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const v = validateStaffName(input.value);
    err.hidden = v.ok;
    if (!v.ok) { input.focus(); return; }
    run(f.querySelector('button[type=submit]'), async () => {
      const res = await rpc('admin_update_staff', { p_user_id: s.user_id, p_name: v.value });
      toast(res?.changed === false ? T('name_unchanged') : T('name_saved')); d.close(); reload();
    });
  });
}
