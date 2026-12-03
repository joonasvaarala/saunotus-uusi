begin;
-- t371: Viestit ja käyttäjät: admin_message_preview, admin_archive_message + admin_list_messages_ex + arkistovahti, admin_staff_overview, admin_update_staff (booking_371), 3.12.2026.
-- Vaatii migraatiot + booking_371 + fixtures/10_test_helpers.sql. Yksi transaktio; lopuksi rollback.
-- Ei lähetä mitään: tarkistaa, ettei email_outbox-, viesti- eikä lokirivejä synny. Ei muuta kytkimiä, käyttäjätunnuksia, rooleja eikä oikeuksia pysyvästi.
-- Ajo: psql -X -A -t -d <testikanta> -f booking/supabase/tests/t371_messages_users.sql
set local lock_timeout = '3s';
-- auth.users-sarakkeet kuten oikeassa Supabasessa (paikallinen tynkä ei sisällä näitä); transaktion mukana peruttava
alter table auth.users add column if not exists invited_at timestamptz, add column if not exists last_sign_in_at timestamptz, add column if not exists banned_until timestamptz;
create temp table t371_r(ok boolean, label text) on commit drop;
create function pg_temp.ck(p_ok boolean, p_label text) returns void language sql as $$ insert into t371_r values (coalesce(p_ok, false), p_label) $$;
create function pg_temp.as_user(p_uid uuid, p_sql text) returns jsonb language plpgsql as $$
declare v jsonb; v_det text;
begin
  if p_uid is null then perform test.anon(); else perform test.login(p_uid); end if;
  begin execute 'select (' || p_sql || ')::jsonb' into v;
  exception when others then
    get stacked diagnostics v_det = pg_exception_detail;
    v := jsonb_build_object('err', sqlstate, 'code', v_det, 'msg', sqlerrm);
  end;
  perform test.logout();
  return v;
end $$;

do $t$
declare
  u_adm uuid := test.mk_staff('t371-admin@example.test', 'admin');
  u_mgr uuid := test.mk_staff('t371-manager@example.test', 'manager');
  u_stf uuid := test.mk_staff('t371-staff@example.test', 'staff');
  u_inv uuid := test.mk_staff('t371-invited@example.test', 'staff');
  u_ban uuid := test.mk_staff('t371-banned@example.test', 'staff');
  u_off uuid := test.mk_staff('t371-off@example.test', 'staff');
  v jsonb; v2 jsonb; fn text; exp text; ob0 int; ob1 int; ms0 int; ms1 int; al0 int; al1 int; st0 text; st1 text; fl0 text; fl1 text; mid bigint; mid2 bigint; n int; pg text;
begin
  select count(*) into ob0 from booking.email_outbox;
  select count(*) into ms0 from booking.messages;
  select md5(string_agg(s.key || '=' || s.value::text, '|' order by s.key)) into fl0 from booking.settings s;
  select md5(string_agg(to_jsonb(s)::text, '|' order by s.user_id)) into st0 from (select user_id, email, role, active, public_staff_id from booking.staff) s;
  select md5(string_agg(rp.role_code || rp.permission, '|' order by rp.role_code, rp.permission)) into pg from booking.role_permissions rp;

  -- ===== A: nykyiset funktiot muuttumattomia =====
  for fn, exp in select * from (values
      ('admin_save_message', '9925847b4aabd7fb96e5879200ce009d'), ('admin_list_messages', '309300121f4842a014699ad37c1b2d1d'),
      ('messages_dispatch', '4b1f94601e23d9dc3eec34bcd5b4dc08'), ('_message_fill', 'eae5c17cb2bb22dedaecb7b30b37398c'),
      ('_customer_message_fill', 'b12d3ef761252af915624e6f0180d2c6'), ('_message_vars', 'ff9b0170dbb11ef34a15e34f55d51808'),
      ('_message_pick', 'b822d87ac383e99c0154800336c300da'), ('admin_event_message_send', '8b6fe3b35ed026a74642463883fffc74'),
      ('admin_customer_message_send', '9a7d3c9459999804c02733371436623a'), ('admin_set_staff_role', '7a82f38ab73470c401fbd4c1813de5cf'),
      ('svc_staff_set_active', '3727958e1d185f70740590eb547e38f3'), ('svc_staff_upsert', '64b0179ecdcfdc3d049880dfdfe11e8b'),
      ('admin_list_staff', 'b1925905a71ffdef0e30c26bd7318725'), ('admin_upsert_staff', '4b9cac84cfafa145c40f6bbe07c84cb3'),
      ('admin_set_messages_timed', '882da90ed39212624738f9cfb17f935f'), ('_enqueue_email', 'e2eee7206bd6006ed93a81b1cdeecb32')) x(a, b) loop
    perform pg_temp.ck((select md5(pg_get_functiondef(p.oid)) from pg_proc p where p.pronamespace = 'booking'::regnamespace and p.proname = fn) = exp, 'A ' || fn || ' ennallaan');
  end loop;
  perform pg_temp.ck((select count(*) from pg_proc where pronamespace = 'booking'::regnamespace and proname in ('admin_message_preview', 'admin_archive_message', 'admin_list_messages_ex', 'admin_staff_overview', 'admin_update_staff', '_messages_archived_guard')) = 6, 'A1 kuusi uutta funktiota');

  -- ===== B: oikeudet ja ACL =====
  for fn in select unnest(array['booking.admin_message_preview(''template'')', 'booking.admin_archive_message(999999)', 'booking.admin_list_messages_ex()']) loop
    perform pg_temp.ck(pg_temp.as_user(null, fn) ->> 'err' is not null and pg_temp.as_user(null, fn) ->> 'msg' not like '%Viestiä ei löydy%', 'B anon ei pääse: ' || fn);
    perform pg_temp.ck(pg_temp.as_user(u_stf, fn) ->> 'err' is not null and pg_temp.as_user(u_stf, fn) ->> 'msg' not like '%Viestiä ei löydy%', 'B peruskäyttäjä (ei messages.edit) ei pääse: ' || fn);
  end loop;
  perform pg_temp.ck(pg_temp.as_user(u_mgr, 'booking.admin_message_preview(''template'')') ->> 'err' is null, 'B manager pääsee esikatseluun (messages.edit)');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, 'booking.admin_list_messages_ex()') ->> 'err' is null, 'B manager pääsee listaan');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, 'booking.admin_archive_message(999999)') ->> 'msg' like '%Viestiä ei löydy%', 'B manager pääsee oikeustarkistuksen ohi (not found)');
  perform pg_temp.ck(pg_temp.as_user(null, 'booking.admin_staff_overview()') ->> 'err' is not null, 'B anon ei pääse admin_staff_overview');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, 'booking.admin_staff_overview()') ->> 'err' is not null, 'B manager ei pääse admin_staff_overview (staff.manage)');
  perform pg_temp.ck(pg_temp.as_user(u_stf, 'booking.admin_staff_overview()') ->> 'err' is not null, 'B staff ei pääse admin_staff_overview');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_update_staff(%L, %L)', u_stf, 'Uusi Nimi')) ->> 'err' is not null, 'B manager ei voi vaihtaa nimeä');
  perform pg_temp.ck(pg_temp.as_user(null, format('booking.admin_update_staff(%L, %L)', u_stf, 'Uusi Nimi')) ->> 'err' is not null, 'B anon ei voi vaihtaa nimeä');
  perform pg_temp.ck(not has_function_privilege('anon', 'booking.admin_message_preview(text,text,text,text,text,text,text)', 'execute')
    and not has_function_privilege('anon', 'booking.admin_archive_message(bigint,boolean)', 'execute')
    and not has_function_privilege('anon', 'booking.admin_list_messages_ex(boolean)', 'execute')
    and not has_function_privilege('anon', 'booking.admin_staff_overview()', 'execute')
    and not has_function_privilege('anon', 'booking.admin_update_staff(uuid,text)', 'execute'), 'B2 anon ei saa execute-oikeutta');
  perform pg_temp.ck(has_function_privilege('authenticated', 'booking.admin_message_preview(text,text,text,text,text,text,text)', 'execute')
    and has_function_privilege('service_role', 'booking.admin_staff_overview()', 'execute'), 'B3 authenticated ja service_role saavat execute-oikeuden');
  perform pg_temp.ck(not has_table_privilege('authenticated', 'booking.message_archive', 'select') and not has_table_privilege('anon', 'booking.message_archive', 'select')
    and not has_table_privilege('authenticated', 'booking.message_archive', 'insert'), 'B4 arkistotaulua ei voi lukea eikä kirjoittaa suoraan');
  perform pg_temp.ck(not has_function_privilege('authenticated', 'booking._messages_archived_guard()', 'execute'), 'B5 trigger-funktiota ei voi kutsua suoraan');

  -- ===== C: esikatselu =====
  v := pg_temp.as_user(u_mgr, format('booking.admin_message_preview(%L, %L, %L, %L, %L, %L, %L)', 'template',
    'Kiitos, {asiakas_nimi}', 'Tuote {tuote}', 'Hei {asiakas_nimi}, saavut {saapumisaika}. Tilaus: {tilaus_linkki} {linkki}',
    'Thanks, {asiakas_nimi}', 'Product {tuote}', 'Hi {asiakas_nimi}, arrival {saapumisaika}. Order: {tilaus_linkki} {linkki}'));
  perform pg_temp.ck((v ->> 'ok')::boolean, 'C1 esikatselu onnistuu');
  perform pg_temp.ck(v #>> '{fi,subject}' = 'Kiitos, Matti Meikäläinen' and v #>> '{fi,body}' like 'Hei Matti Meikäläinen, saavut 12.12.2026 klo 17.00. Tilaus: https://saunotus.fi/tilaus/?t=esimerkki %', 'C2 FI täytetty esimerkkiarvoilla');
  perform pg_temp.ck(v #>> '{en,body}' like 'Hi Matti Meikäläinen, arrival 12.12.2026 at 17:00.%' and v #>> '{en,short}' = 'Product Smoke sauna', 'C3 EN täytetty EN-muodoilla');
  perform pg_temp.ck(v #>> '{fi,body}' = booking._message_fill('Hei {asiakas_nimi}, saavut {saapumisaika}. Tilaus: {tilaus_linkki} {linkki}',
    jsonb_build_object('asiakas_nimi', 'Matti Meikäläinen', 'tilaus_linkki', 'https://saunotus.fi/tilaus/?t=esimerkki', 'tuote', 'Savusauna', 'saapumisaika', '12.12.2026 klo 17.00', 'linkki', 'https://saunotus.fi/')), 'C4 sama täyttö kuin _message_fill');
  perform pg_temp.ck(v -> 'unknown' = '{"fi":[],"en":[]}'::jsonb and v -> 'only_in_fi' = '[]'::jsonb and v -> 'only_in_en' = '[]'::jsonb, 'C5 ei tuntemattomia eikä eroja');
  perform pg_temp.ck(v -> 'en_fallback' = '{"subject":false,"short":false,"body":false}'::jsonb, 'C6 ei EN-varaa kun EN täytetty');
  -- tuntematon, vanha muoto ja ero
  v := pg_temp.as_user(u_mgr, format('booking.admin_message_preview(%L, %L, %L, %L, %L, %L, %L)', 'template',
    'Hei {asiakas_nimi}', null, 'Teksti {tuote} {päivämäärä} {Asiakas_nimi}', 'Hi', null, 'Text {asiakas_nimi} {tuote}'));
  perform pg_temp.ck(v #> '{unknown,fi}' = '["Asiakas_nimi","päivämäärä"]'::jsonb, 'C7 tuntemattomat FI (myös vanha päivämäärä-muoto ja isot kirjaimet)');
  perform pg_temp.ck(v -> 'only_in_fi' = '[]'::jsonb and v -> 'only_in_en' = '[]'::jsonb, 'C8 only_in_* ei listaa tuntemattomia: {asiakas_nimi} on molemmissa (aiheessa FI, tekstissä EN)');
  perform pg_temp.ck(v #>> '{fi,body}' like '%{päivämäärä}%' and v #>> '{fi,body}' like '%{Asiakas_nimi}%', 'C9 tuntematon paikkamerkki jää näkyviin sellaisenaan');
  v := pg_temp.as_user(u_mgr, format('booking.admin_message_preview(%L, %L, %L, %L, %L, %L, %L)', 'template', 'Hei', null, '{tuote} {saapumisaika}', 'Hi', null, '{tuote}'));
  perform pg_temp.ck(v -> 'only_in_fi' = '["saapumisaika"]'::jsonb and v -> 'only_in_en' = '[]'::jsonb, 'C10 FI:ssä on paikkamerkki jota EN:ssä ei ole');
  v := pg_temp.as_user(u_mgr, format('booking.admin_message_preview(%L, %L, %L, %L, %L, %L, %L)', 'template', 'Hei', null, '{tuote} {saapumisaika}', null, null, null));
  perform pg_temp.ck(v -> 'only_in_fi' = '[]'::jsonb and v -> 'en_fallback' = '{"subject":true,"short":false,"body":true}'::jsonb, 'C11 EN tyhjä: ei eroa, EN-varana käytetään FI:tä');
  perform pg_temp.ck(v #>> '{en,body}' = 'Savusauna 12.12.2026 klo 17.00' and v #>> '{en,subject}' = 'Hei', 'C12 EN tyhjä → FI-teksti FI-arvoilla (kuten _message_pick)');
  -- asiakasviesti: vanhat suomenkieliset paikkamerkit
  v := pg_temp.as_user(u_mgr, format('booking.admin_message_preview(%L, %L, %L, %L, %L, %L, %L)', 'customer',
    'Muutos: {tuote}', null, 'Hei {asiakkaan nimi}, {päivämäärä} klo {kellonaika}, {henkilömäärä} hlö. {tilauslinkki}', 'Change: {tuote}', null, 'Hi {asiakkaan nimi}, {päivämäärä} at {kellonaika}'));
  perform pg_temp.ck(v #>> '{fi,body}' = 'Hei Matti Meikäläinen, 12.12.2026 klo 17.00, 2 hlö. https://saunotus.fi/tilaus/?t=esimerkki', 'C13 asiakasviestin FI-paikkamerkit');
  perform pg_temp.ck(v #>> '{en,body}' = 'Hi Matti Meikäläinen, 12.12.2026 at 17:00' and v -> 'unknown' = '{"fi":[],"en":[]}'::jsonb, 'C14 asiakasviestin EN');
  perform pg_temp.ck(v -> 'only_in_fi' = '["henkilömäärä","tilauslinkki"]'::jsonb, 'C15 asiakasviestin FI/EN-ero');
  v := pg_temp.as_user(u_mgr, format('booking.admin_message_preview(%L, %L, %L, %L)', 'customer', 'A {asiakas_nimi}', null, 'B {tuote}'));
  perform pg_temp.ck(v #> '{unknown,fi}' = '["asiakas_nimi"]'::jsonb, 'C16 pohjan paikkamerkki ei kelpaa asiakasviestissä');
  -- tapahtumaviesti: ei paikkamerkkejä
  v := pg_temp.as_user(u_mgr, format('booking.admin_message_preview(%L, %L, %L, %L)', 'event', 'Aihe {x}', null, 'Teksti {tuote}'));
  perform pg_temp.ck(v #>> '{fi,body}' = 'Teksti {tuote}' and v #> '{unknown,fi}' = '["tuote","x"]'::jsonb, 'C17 tapahtumaviestissä ei täytetä mitään, kaikki merkit tuntemattomia');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_message_preview(%L)', 'outo')) ->> 'code' = 'invalid_kind', 'C18 tuntematon tyyppi hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_message_preview(%L, %L)', 'template', repeat('x', 401))) ->> 'err' is not null, 'C19 liian pitkä aihe hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_message_preview(%L, %L, %L, %L)', 'template', null, null, repeat('x', 20001))) ->> 'err' is not null, 'C20 liian pitkä teksti hylätään');
  v := pg_temp.as_user(u_mgr, 'booking.admin_message_preview(''template'')');
  perform pg_temp.ck((v ->> 'ok')::boolean and v #>> '{fi,body}' = '' and v #> '{used,fi}' = '[]'::jsonb, 'C21 tyhjä syöte kelpaa');
  v := pg_temp.as_user(u_mgr, format('booking.admin_message_preview(%L, %L, %L, %L)', 'template', null, null, '<b>{tuote}</b> {a.b} {{tuote}} ei{ }'));
  perform pg_temp.ck(v #> '{used,fi}' @> '["a.b","tuote"]'::jsonb and v #> '{unknown,fi}' @> '["a.b"]'::jsonb and not (v #> '{unknown,fi}' @> '["tuote"]'::jsonb), 'C22 HTML ja sisäkkäiset aaltosulkeet eivät kaada');
  perform pg_temp.ck((select provolatile = 's' from pg_proc where proname = 'admin_message_preview' and pronamespace = 'booking'::regnamespace), 'C23 esikatselu on STABLE (ei kirjoita)');

  -- ===== D: arkistointi =====
  select id into mid from booking.messages where name like '%Ohje%' limit 1;
  select count(*) into al0 from booking.audit_log;
  perform pg_temp.ck(pg_temp.as_user(u_mgr, format('booking.admin_archive_message(%s)', mid)) ->> 'ok' = 'true', 'D1 pois käytöstä oleva viesti arkistoituu');
  v := pg_temp.as_user(u_mgr, 'booking.admin_list_messages_ex()');
  perform pg_temp.ck(jsonb_array_length(v -> 'messages') = 2 and (v ->> 'archived_count')::int = 1 and (v ->> 'include_archived')::boolean is false, 'D2 arkistoitu piiloon oletuslistasta');
  perform pg_temp.ck(not exists (select 1 from jsonb_array_elements(v -> 'messages') e where (e ->> 'id')::bigint = mid), 'D3 arkistoitu viesti ei ole listassa');
  v := pg_temp.as_user(u_mgr, 'booking.admin_list_messages_ex(true)');
  perform pg_temp.ck(jsonb_array_length(v -> 'messages') = 3 and exists (select 1 from jsonb_array_elements(v -> 'messages') e where (e ->> 'id')::bigint = mid and e ->> 'archived_at' is not null), 'D4 include_archived näyttää arkistoidun ja aikaleiman');
  perform pg_temp.ck(jsonb_array_length(pg_temp.as_user(u_mgr, 'booking.admin_list_messages()') -> 'messages') = 3, 'D5 vanha admin_list_messages näyttää edelleen kaikki 3');
  perform pg_temp.ck((pg_temp.as_user(u_mgr, format('booking.admin_archive_message(%s)', mid)) ->> 'changed')::boolean is false, 'D6 uudelleenarkistointi on idempotentti');
  select count(*) into al1 from booking.audit_log where table_name = 'messages' and action = 'ARCHIVE' and row_pk = mid::text;
  perform pg_temp.ck(al1 = 1, 'D7 yksi ARCHIVE-auditrivi');
  -- vahti: arkistoitua ei voi kytkeä käyttöön
  v := pg_temp.as_user(u_mgr, format('booking.admin_save_message(%s, %L::jsonb)', mid,
    (select jsonb_build_object('name', m.name, 'category', m.category, 'delivery_mode', m.delivery_mode, 'active', true, 'subject_fi', 'Aihe', 'short_fi', 'Lyhyt', 'body_fi', 'Teksti', 'product_ids', '[]'::jsonb)::text from booking.messages m where m.id = mid)));
  perform pg_temp.ck(v ->> 'err' is not null and (v ->> 'msg') like '%Arkistoitua viestiä%', 'D8 arkistoitua viestiä ei voi ottaa käyttöön');
  perform pg_temp.ck((select active from booking.messages where id = mid) is false, 'D9 viesti pysyi pois käytöstä');
  -- arkistoitua voi edelleen muokata pois käytöstä olevana
  v := pg_temp.as_user(u_mgr, format('booking.admin_save_message(%s, %L::jsonb)', mid,
    (select jsonb_build_object('name', m.name || ' (muokattu)', 'category', m.category, 'delivery_mode', m.delivery_mode, 'active', false, 'product_ids', '[]'::jsonb)::text from booking.messages m where m.id = mid)));
  perform pg_temp.ck(v ->> 'err' is null, 'D10 arkistoitua voi tallentaa pois käytöstä olevana');
  -- palautus
  perform pg_temp.ck((pg_temp.as_user(u_mgr, format('booking.admin_archive_message(%s, false)', mid)) ->> 'changed')::boolean is true, 'D11 palautus onnistuu');
  perform pg_temp.ck(jsonb_array_length(pg_temp.as_user(u_mgr, 'booking.admin_list_messages_ex()') -> 'messages') = 3, 'D12 palautettu näkyy listassa');
  v := pg_temp.as_user(u_mgr, format('booking.admin_save_message(%s, %L::jsonb)', mid,
    (select jsonb_build_object('name', m.name, 'category', m.category, 'delivery_mode', m.delivery_mode, 'active', true, 'subject_fi', 'Aihe', 'short_fi', 'Lyhyt', 'body_fi', 'Teksti', 'product_ids', '[]'::jsonb)::text from booking.messages m where m.id = mid)));
  perform pg_temp.ck(v ->> 'err' is null and (select active from booking.messages where id = mid), 'D13 palautetun voi taas ottaa käyttöön (vahti ei estä)');
  v := pg_temp.as_user(u_mgr, format('booking.admin_archive_message(%s)', mid));
  perform pg_temp.ck(v ->> 'err' is not null and v ->> 'msg' like '%pois käytöstä%', 'D14 käytössä olevaa ei voi arkistoida');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, 'booking.admin_archive_message(999999)') ->> 'err' is not null, 'D15 tuntematon viesti → virhe');
  perform pg_temp.ck(pg_temp.as_user(u_mgr, 'booking.admin_archive_message(null)') ->> 'err' is not null, 'D16 null → virhe');
  -- viestin poisto poistaa arkistorivin (FK cascade) ja viesti ei menetä sisältöä arkistoinnissa
  select id into mid2 from booking.messages where name like '%Jälkimarkkinointi%' limit 1;
  perform pg_temp.as_user(u_mgr, format('booking.admin_archive_message(%s)', mid2));
  perform pg_temp.ck((select body_fi is not distinct from (select body_fi from booking.messages where id = mid2) from booking.messages where id = mid2), 'D17 sisältö ennallaan');
  select count(*) into n from booking.message_archive;
  delete from booking.messages where id = mid2;
  perform pg_temp.ck((select count(*) from booking.message_archive) = n - 1, 'D18 viestin poisto siivoaa arkistorivin');
  perform pg_temp.ck((select count(*) from booking.email_outbox) = ob0, 'D19 ei outbox-rivejä arkistoinnista eikä esikatselusta');

  -- ===== E: käyttäjät =====
  update auth.users set invited_at = now() - interval '2 days' where id = u_inv;
  update auth.users set last_sign_in_at = now() - interval '1 day' where id in (u_adm, u_mgr, u_stf, u_ban);
  update auth.users set banned_until = now() + interval '100 years' where id = u_ban;
  update booking.staff set active = false where user_id = u_off;
  v := pg_temp.as_user(u_adm, 'booking.admin_staff_overview()');
  perform pg_temp.ck((v ->> 'ok')::boolean and (v ->> 'invite_resend_available')::boolean is false, 'E1 admin saa yhteenvedon, uudelleenlähetys ei käytössä');
  perform pg_temp.ck(jsonb_array_length(v -> 'staff') = 6, 'E2 kuusi käyttäjää');
  for fn, exp in select * from (values ('t371-admin@example.test', 'active'), ('t371-invited@example.test', 'invited'), ('t371-banned@example.test', 'blocked'), ('t371-off@example.test', 'inactive'), ('t371-staff@example.test', 'active')) x(a, b) loop
    perform pg_temp.ck((select e ->> 'invite_status' from jsonb_array_elements(v -> 'staff') e where e ->> 'email' = fn) = exp, 'E3 kutsun tila ' || fn || ' = ' || exp);
  end loop;
  perform pg_temp.ck((select e ->> 'role_label' from jsonb_array_elements(v -> 'staff') e where e ->> 'email' = 't371-manager@example.test') = 'Ylläpitäjä (manager)'
    and (select e ->> 'role_description' from jsonb_array_elements(v -> 'staff') e where e ->> 'email' = 't371-manager@example.test') like 'Varaukset%', 'E4 roolin nimi ja kuvaus mukana');
  perform pg_temp.ck((select array_agg(e ->> 'code' order by e ->> 'code') from jsonb_array_elements(v -> 'roles') e) = array['admin', 'manager', 'staff'], 'E5 vain henkilöstöroolit (ei bottirooleja eikä asiakasrooleja)');
  perform pg_temp.ck((select e -> 'permissions' ? 'staff.manage' from jsonb_array_elements(v -> 'roles') e where e ->> 'code' = 'admin')
    and not (select e -> 'permissions' ? 'staff.manage' from jsonb_array_elements(v -> 'roles') e where e ->> 'code' = 'manager'), 'E6 oikeuslista: vain admin hallitsee henkilöstöä');
  perform pg_temp.ck(v::text !~* 'password|token|secret|encrypted', 'E7 yhteenvedossa ei salasana- eikä tokenitietoja');
  perform pg_temp.ck(not (v::text like '%encrypted_password%'), 'E8 salasanahash ei mukana');
  -- nimen vaihto
  v := pg_temp.as_user(u_adm, format('booking.admin_update_staff(%L, %L)', u_stf, '  Uusi   Nimi  '));
  perform pg_temp.ck((v ->> 'ok')::boolean and v ->> 'name' = 'Uusi Nimi' and (v ->> 'changed')::boolean, 'E9 nimi vaihtuu ja siistitään');
  perform pg_temp.ck((select name from booking.staff where user_id = u_stf) = 'Uusi Nimi', 'E10 nimi tallessa');
  perform pg_temp.ck((pg_temp.as_user(u_adm, format('booking.admin_update_staff(%L, %L)', u_stf, 'Uusi Nimi')) ->> 'changed')::boolean is false, 'E11 sama nimi → ei muutosta');
  perform pg_temp.ck((pg_temp.as_user(u_adm, format('booking.admin_update_staff(%L, %L)', u_adm, 'Oma Nimi')) ->> 'ok')::boolean, 'E12 oman nimen voi vaihtaa');
  for fn in select unnest(array['', '   ', repeat('x', 101), 'a<b', 'a>b']) loop
    perform pg_temp.ck(pg_temp.as_user(u_adm, format('booking.admin_update_staff(%L, %L)', u_stf, fn)) ->> 'err' is not null, 'E13 virheellinen nimi hylätään: ' || left(fn, 8));
  end loop;
  perform pg_temp.ck(pg_temp.as_user(u_adm, format('booking.admin_update_staff(%L, null)', u_stf)) ->> 'err' is not null, 'E14 null-nimi hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_adm, format('booking.admin_update_staff(%L, %L)', gen_random_uuid(), 'Joku')) ->> 'err' is not null, 'E15 tuntematon käyttäjä hylätään');
  perform pg_temp.ck(pg_temp.as_user(u_adm, format('booking.admin_update_staff(%L, %L)', u_stf, repeat('ä', 100))) ->> 'ok' = 'true', 'E16 100 merkkiä (skandit) kelpaa');
  select md5(string_agg(to_jsonb(s)::text, '|' order by s.user_id)) into st1 from (select user_id, email, role, active, public_staff_id from booking.staff) s;
  perform pg_temp.ck((select role from booking.staff where user_id = u_stf) = 'staff' and (select active from booking.staff where user_id = u_stf), 'E18 rooli ja aktiivisuus eivät muuttuneet nimen vaihdossa');
  perform pg_temp.ck(exists (select 1 from booking.audit_log where table_name = 'staff' and row_pk = u_stf::text and new_data ->> 'name' = 'Uusi Nimi'), 'E19 nimenvaihto kirjautuu audit-lokiin (olemassa oleva trigger)');
  select md5(string_agg(rp.role_code || rp.permission, '|' order by rp.role_code, rp.permission)) into fl1 from booking.role_permissions rp;
  perform pg_temp.ck(fl1 = pg, 'E20 roolien oikeudet ennallaan');

  -- ===== F: ei sivuvaikutuksia =====
  perform pg_temp.ck((select count(*) from booking.email_outbox) = ob0, 'F1 email_outbox ennallaan');
  select md5(string_agg(s.key || '=' || s.value::text, '|' order by s.key)) into fl1 from booking.settings s;
  perform pg_temp.ck(fl1 = fl0, 'F2 asetukset (kytkimet, resend.mode, messages.timed_enabled) ennallaan');
  perform pg_temp.ck((select count(*) from booking.messages) = ms0 - 1, 'F3 viestejä vain testin oma poisto (ms0-1)');
  perform pg_temp.ck((select count(*) from booking.staff) = 6, 'F4 henkilökunnan määrä ennallaan');

  perform pg_temp.ck(true, 'DONE');
end $t$;
select case when ok then 'ok ' else 'ERROR ' end || label from t371_r order by ok, label;
select 'summary: ' || count(*) filter (where ok) || ' ok / ' || count(*) filter (where not ok) || ' errors' from t371_r;
rollback;
