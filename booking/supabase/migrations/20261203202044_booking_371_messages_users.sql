-- booking_371: Viestit ja käyttäjät (HALL-VIESTIT-01, HALL-KAYTTAJAT-01, UX-vaihe 3 / osa 9), 3.12.2026.
-- Vain lisäyksiä: 1 uusi taulu, 1 uusi trigger (estää arkistoidun viestin kytkemisen käyttöön), 5 uutta funktiota. Ei muutoksia olemassa oleviin funktioihin
-- (admin_save_message, admin_list_messages, messages_dispatch, _message_*, admin_event_message_send, admin_customer_message_send, admin_set_staff_role, svc_staff_* ennallaan).
-- EI lähetä mitään: ei kutsu _enqueue_email:ia, ei kirjoita email_outbox-, messages- eikä viestilokitauluihin. Ei muuta kytkimiä (messages.timed_enabled, receipt_auto_send, resend.mode ym. ennallaan).
-- Ei kosketa käyttäjätunnuksiin, rooleihin eikä oikeuksiin (admin_update_staff vaihtaa vain näyttönimen).
--   * booking.admin_message_preview(...)        vain luku: esikatselu FI/EN esimerkkiarvoilla samoilla täyttöfunktioilla kuin lähetys (_message_fill, _customer_message_fill),
--                                               tunnistaa tuntemattomat paikkamerkit ja FI/EN-paikkamerkkien eron. Ei oikeita asiakastietoja, ei lähetystä.
--   * booking.message_archive + admin_archive_message(id, archived)   arkistointi: vain pois käytöstä oleva viesti voidaan arkistoida; viesti ei poistu eikä sen sisältö muutu.
--   * booking.admin_list_messages_ex(include_archived)               kuten admin_list_messages + arkistointitieto; arkistoidut piilossa oletuksena.
--   * booking.messages_archived_guard (trigger)                      arkistoitua viestiä ei voi kytkeä käyttöön ennen palautusta (ajastettu lähetys ei voi herätä henkiin vahingossa).
--   * booking.admin_staff_overview()                                 vain luku: käyttäjälista + roolien kuvaukset ja oikeuksien nimet + kutsun tila (kutsuttu / aktiivinen / estetty).
--                                                                    Luetaan auth.users-aikaleimat (invited_at, last_sign_in_at, banned_until); ei tokeneita eikä salasanatietoa.
--   * booking.admin_update_staff(user_id, name)                      vaihtaa vain näyttönimen (staff.manage). Audit: olemassa oleva audit_trg-trigger.
-- Kutsun uudelleenlähetystä EI toteuteta tässä (se lähettäisi oikean sähköpostin; odottaa päätöstä).
-- Rollback: rollbacks/20261203202044_booking_371_ROLLBACK.sql

create table booking.message_archive (
  message_id bigint primary key references booking.messages(id) on delete cascade,
  archived_at timestamptz not null default now(),
  archived_by uuid
);
alter table booking.message_archive enable row level security;
revoke all on table booking.message_archive from public, anon, authenticated;
comment on table booking.message_archive is 'booking_371: arkistoidut viestipohjat. Käsittely vain admin_archive_message / admin_list_messages_ex kautta.';

create function booking._messages_archived_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.active is true and old.active is distinct from true
     and exists (select 1 from booking.message_archive a where a.message_id = new.id) then
    perform booking._err('message_archived', 'Arkistoitua viestiä ei voi ottaa käyttöön. Palauta se arkistosta ensin.');
  end if;
  return new;
end $$;
revoke all on function booking._messages_archived_guard() from public, anon, authenticated;

create trigger messages_archived_guard before update of active on booking.messages
  for each row execute function booking._messages_archived_guard();

create function booking.admin_archive_message(p_id bigint, p_archived boolean default true) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare m booking.messages; v_was boolean;
begin
  perform booking._require_permission('messages.edit');
  if p_id is null then perform booking._err('not_found', 'Viestiä ei löydy'); end if;
  select * into m from booking.messages where id = p_id for update;
  if not found then perform booking._err('not_found', 'Viestiä ei löydy'); end if;
  v_was := exists (select 1 from booking.message_archive a where a.message_id = p_id);
  if coalesce(p_archived, true) then
    if m.active then perform booking._err('message_active', 'Ota viesti ensin pois käytöstä, sitten voit arkistoida sen'); end if;
    if not v_was then
      insert into booking.message_archive(message_id, archived_by) values (p_id, auth.uid());
      insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, new_data)
      values (auth.uid(), 'authenticated', 'messages', p_id::text, 'ARCHIVE', jsonb_build_object('archived', true));
    end if;
    return jsonb_build_object('ok', true, 'id', p_id, 'archived', true, 'changed', not v_was);
  end if;
  if v_was then
    delete from booking.message_archive where message_id = p_id;
    insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, new_data)
    values (auth.uid(), 'authenticated', 'messages', p_id::text, 'UNARCHIVE', jsonb_build_object('archived', false));
  end if;
  return jsonb_build_object('ok', true, 'id', p_id, 'archived', false, 'changed', v_was);
end $$;

create function booking.admin_list_messages_ex(p_include_archived boolean default false) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform booking._require_permission('messages.edit');
  return jsonb_build_object(
    'timed_enabled', booking._setting('messages.timed_enabled', 'false'::jsonb) = 'true'::jsonb,
    'include_archived', coalesce(p_include_archived, false),
    'archived_count', (select count(*) from booking.message_archive),
    'messages', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', m.id, 'name', m.name, 'category', m.category, 'active', m.active,
        'delivery_mode', m.delivery_mode,
        'subject_fi', m.subject_fi, 'subject_en', m.subject_en,
        'short_fi', m.short_fi, 'short_en', m.short_en,
        'body_fi', m.body_fi, 'body_en', m.body_en,
        'link_url', m.link_url,
        'send_amount', m.send_amount, 'send_unit', m.send_unit,
        'send_direction', m.send_direction, 'send_anchor', m.send_anchor,
        'archived_at', a.archived_at,
        'product_ids', coalesce((select jsonb_agg(mp.product_id order by mp.product_id) from booking.message_products mp where mp.message_id = m.id), '[]'::jsonb)
      ) order by m.category, m.name, m.id)
      from booking.messages m
      left join booking.message_archive a on a.message_id = m.id
      where coalesce(p_include_archived, false) or a.message_id is null
    ), '[]'::jsonb));
end $$;

create function booking.admin_message_preview(
  p_kind text, p_subject_fi text default null, p_short_fi text default null, p_body_fi text default null,
  p_subject_en text default null, p_short_en text default null, p_body_en text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_known text[]; v_fi jsonb; v_en jsonb; v_vars_fi jsonb; v_vars_en jsonb;
  sf text; shf text; bf text; se text; she text; be text;
  u_fi text[]; u_en text[]; k_fi text[]; k_en text[];
  v_en_empty_subject boolean; v_en_empty_body boolean; v_en_empty_short boolean; v_en_any boolean;
begin
  perform booking._require_permission('messages.edit');
  if p_kind is null or p_kind not in ('template', 'customer', 'event') then
    perform booking._err('invalid_kind', 'Tuntematon viestityyppi');
  end if;
  if greatest(char_length(coalesce(p_subject_fi, '')), char_length(coalesce(p_subject_en, ''))) > 400
     or greatest(char_length(coalesce(p_short_fi, '')), char_length(coalesce(p_short_en, '')),
                 char_length(coalesce(p_body_fi, '')), char_length(coalesce(p_body_en, ''))) > 20000 then
    perform booking._err('too_long', 'Teksti on liian pitkä esikatseluun');
  end if;
  v_known := case p_kind
    when 'template' then array['asiakas_nimi', 'tilaus_linkki', 'tuote', 'saapumisaika', 'linkki']
    when 'customer' then array['tuote', 'päivämäärä', 'kellonaika', 'asiakkaan nimi', 'henkilömäärä', 'tilauslinkki']
    else array[]::text[] end;
  sf := btrim(coalesce(p_subject_fi, '')); shf := btrim(coalesce(p_short_fi, '')); bf := btrim(coalesce(p_body_fi, ''));
  se := btrim(coalesce(p_subject_en, '')); she := btrim(coalesce(p_short_en, '')); be := btrim(coalesce(p_body_en, ''));
  v_en_empty_subject := se = ''; v_en_empty_body := be = ''; v_en_empty_short := she = '';
  v_en_any := not (v_en_empty_subject and v_en_empty_body and v_en_empty_short);

  -- Esimerkkiarvot (kiinteät, ei asiakastietoja)
  if p_kind = 'template' then
    v_vars_fi := jsonb_build_object('asiakas_nimi', 'Matti Meikäläinen', 'tilaus_linkki', 'https://saunotus.fi/tilaus/?t=esimerkki',
      'tuote', 'Savusauna', 'saapumisaika', '12.12.2026 klo 17.00', 'linkki', 'https://saunotus.fi/');
    v_vars_en := jsonb_build_object('asiakas_nimi', 'Matti Meikäläinen', 'tilaus_linkki', 'https://saunotus.fi/tilaus/?t=esimerkki',
      'tuote', 'Smoke sauna', 'saapumisaika', '12.12.2026 at 17:00', 'linkki', 'https://saunotus.fi/');
  else
    v_vars_fi := jsonb_build_object('tuote', 'Savusauna', 'paivamaara', '12.12.2026', 'kellonaika', '17.00', 'asiakkaan_nimi', 'Matti Meikäläinen',
      'henkilomaara', '2', 'tilauslinkki', 'https://saunotus.fi/tilaus/?t=esimerkki');
    v_vars_en := jsonb_build_object('tuote', 'Smoke sauna', 'paivamaara', '12.12.2026', 'kellonaika', '17:00', 'asiakkaan_nimi', 'Matti Meikäläinen',
      'henkilomaara', '2', 'tilauslinkki', 'https://saunotus.fi/tilaus/?t=esimerkki');
  end if;

  -- Käytetyt ja tuntemattomat paikkamerkit
  u_fi := array(select q.x from (select distinct m[1] as x from regexp_matches(sf || E'\n' || shf || E'\n' || bf, '\{([^{}\n]{1,40})\}', 'g') as m) q order by q.x collate "C");
  u_en := array(select q.x from (select distinct m[1] as x from regexp_matches(se || E'\n' || she || E'\n' || be, '\{([^{}\n]{1,40})\}', 'g') as m) q order by q.x collate "C");
  k_fi := array(select x from unnest(u_fi) x where x <> all (v_known) order by x collate "C");
  k_en := array(select x from unnest(u_en) x where x <> all (v_known) order by x collate "C");

  -- Täyttö samoilla funktioilla kuin lähetyksessä. EN puuttuu → FI (kuten _message_pick)
  if p_kind = 'template' then
    v_fi := jsonb_build_object('subject', booking._message_fill(sf, v_vars_fi), 'short', booking._message_fill(shf, v_vars_fi), 'body', booking._message_fill(bf, v_vars_fi));
    v_en := jsonb_build_object(
      'subject', booking._message_fill(case when v_en_empty_subject then sf else se end, case when v_en_empty_subject then v_vars_fi else v_vars_en end),
      'short', booking._message_fill(case when v_en_empty_short then shf else she end, case when v_en_empty_short then v_vars_fi else v_vars_en end),
      'body', booking._message_fill(case when v_en_empty_body then bf else be end, case when v_en_empty_body then v_vars_fi else v_vars_en end));
  elsif p_kind = 'customer' then
    v_fi := jsonb_build_object('subject', booking._customer_message_fill(sf, v_vars_fi), 'short', '', 'body', booking._customer_message_fill(bf, v_vars_fi));
    v_en := jsonb_build_object(
      'subject', booking._customer_message_fill(case when v_en_empty_subject then sf else se end, case when v_en_empty_subject then v_vars_fi else v_vars_en end),
      'short', '',
      'body', booking._customer_message_fill(case when v_en_empty_body then bf else be end, case when v_en_empty_body then v_vars_fi else v_vars_en end));
  else
    v_fi := jsonb_build_object('subject', sf, 'short', shf, 'body', bf);
    v_en := jsonb_build_object('subject', case when v_en_empty_subject then sf else se end, 'short', case when v_en_empty_short then shf else she end, 'body', case when v_en_empty_body then bf else be end);
  end if;

  return jsonb_build_object('ok', true, 'kind', p_kind, 'fi', v_fi, 'en', v_en,
    'en_fallback', jsonb_build_object('subject', v_en_empty_subject and sf <> '', 'short', v_en_empty_short and shf <> '', 'body', v_en_empty_body and bf <> ''),
    'known', to_jsonb(v_known),
    'used', jsonb_build_object('fi', to_jsonb(u_fi), 'en', to_jsonb(u_en)),
    'unknown', jsonb_build_object('fi', to_jsonb(k_fi), 'en', to_jsonb(k_en)),
    'only_in_fi', case when v_en_any then to_jsonb(array(select x from unnest(u_fi) x where x <> all (u_en) and x = any (v_known) order by x collate "C")) else '[]'::jsonb end,
    'only_in_en', case when v_en_any then to_jsonb(array(select x from unnest(u_en) x where x <> all (u_fi) and x = any (v_known) order by x collate "C")) else '[]'::jsonb end);
end $$;

create function booking.admin_staff_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform booking._require_permission('staff.manage');
  return jsonb_build_object('ok', true, 'invite_resend_available', false,
    'staff', coalesce((
      select jsonb_agg(jsonb_build_object(
        'user_id', s.user_id, 'email', s.email, 'name', s.name, 'role', s.role,
        'role_label', r.label, 'role_description', r.description, 'active', s.active, 'public_staff_id', s.public_staff_id,
        'invite_status', case
            when not s.active then 'inactive'
            when u.id is null then 'no_auth'
            when u.banned_until is not null and u.banned_until > now() then 'blocked'
            when u.last_sign_in_at is null then 'invited'
            else 'active' end,
        'invited_at', u.invited_at, 'last_sign_in_at', u.last_sign_in_at
      ) order by s.name, s.user_id)
      from booking.staff s
      left join booking.roles r on r.code = s.role
      left join auth.users u on u.id = s.user_id
    ), '[]'::jsonb),
    'roles', coalesce((
      select jsonb_agg(jsonb_build_object(
        'code', r.code, 'label', r.label, 'description', r.description,
        'permissions', coalesce((select jsonb_agg(rp.permission order by rp.permission) from booking.role_permissions rp where rp.role_code = r.code), '[]'::jsonb)
      ) order by r.sort_order, r.code)
      from booking.roles r where r.is_staff and r.active
    ), '[]'::jsonb));
end $$;

create function booking.admin_update_staff(p_user_id uuid, p_name text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_name text := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g'); v booking.staff;
begin
  perform booking._require_permission('staff.manage');
  if char_length(v_name) < 1 or char_length(v_name) > 100 then perform booking._err('invalid_name', 'Anna nimelle 1–100 merkkiä'); end if;
  if v_name ~ '[<>]' then perform booking._err('invalid_name', 'Nimessä ei saa olla merkkejä < tai >'); end if;
  select * into v from booking.staff where user_id = p_user_id for update;
  if not found then perform booking._err('no_such_staff', 'Käyttäjää ei löydy henkilökunnasta (booking.staff)'); end if;
  if v.name is distinct from v_name then
    update booking.staff set name = v_name where user_id = p_user_id;
  end if;
  return jsonb_build_object('ok', true, 'user_id', p_user_id, 'name', v_name, 'changed', v.name is distinct from v_name);
end $$;

revoke all on function booking.admin_archive_message(bigint, boolean) from public, anon;
revoke all on function booking.admin_list_messages_ex(boolean) from public, anon;
revoke all on function booking.admin_message_preview(text, text, text, text, text, text, text) from public, anon;
revoke all on function booking.admin_staff_overview() from public, anon;
revoke all on function booking.admin_update_staff(uuid, text) from public, anon;
grant execute on function booking.admin_archive_message(bigint, boolean) to authenticated, service_role;
grant execute on function booking.admin_list_messages_ex(boolean) to authenticated, service_role;
grant execute on function booking.admin_message_preview(text, text, text, text, text, text, text) to authenticated, service_role;
grant execute on function booking.admin_staff_overview() to authenticated, service_role;
grant execute on function booking.admin_update_staff(uuid, text) to authenticated, service_role;

comment on function booking.admin_message_preview(text, text, text, text, text, text, text) is 'booking_371: viestin esikatselu esimerkkiarvoilla (vain luku, ei lähetä).';
comment on function booking.admin_archive_message(bigint, boolean) is 'booking_371: arkistoi / palauta viestipohja (vain pois käytöstä oleva voidaan arkistoida).';
comment on function booking.admin_list_messages_ex(boolean) is 'booking_371: viestipohjat arkistotiedolla.';
comment on function booking.admin_staff_overview() is 'booking_371: käyttäjälista, roolien kuvaukset ja kutsun tila (vain luku).';
comment on function booking.admin_update_staff(uuid, text) is 'booking_371: vaihtaa käyttäjän näyttönimen (staff.manage).';

notify pgrst, 'reload schema';
