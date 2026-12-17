begin;
-- t365: admin_save_settings osio events_sale + admin_resend_confirmation (booking_365, 3.12.2026).
-- Vaatii migraatiot + booking_365 + fixtures/10_test_helpers.sql. Yksi transaktio; lopuksi rollback. Ei lähetä mitään: vain email_outbox-rivejä paikallisessa kertakäyttökannassa.
-- Ajo: psql -X -A -t -d <testikanta> -f booking/supabase/tests/t365_events_sale_resend_confirmation.sql
set local lock_timeout = '3s';
create temp table t365_r(ok boolean, label text) on commit drop;
create function pg_temp.ck(p_ok boolean, p_label text) returns void language sql as $$ insert into t365_r values (coalesce(p_ok, false), p_label) $$;
-- ajaa lauseen annetulla käyttäjällä; virhe palautuu {err, msg}
create function pg_temp.as_user(p_uid uuid, p_sql text) returns jsonb language plpgsql as $$
declare v jsonb;
begin
  if p_uid is null then perform test.anon(); else perform test.login(p_uid); end if;
  begin execute 'select (' || p_sql || ')::jsonb' into v;
  exception when others then v := jsonb_build_object('err', sqlstate, 'msg', sqlerrm);
  end;
  perform test.logout();
  return v;
end $$;
do $t$
declare
  u_adm uuid := test.mk_staff('t365-admin@example.test', 'admin');
  u_mgr uuid := test.mk_staff('t365-manager@example.test', 'manager');
  u_stf uuid := test.mk_staff('t365-staff@example.test', 'staff');
  u_cus uuid := test.mk_user('t365-asiakas@example.test');
  c_ok bigint; c_bad bigint; c_none bigint;
  o_ok bigint; o_cancel bigint; o_ext bigint; o_partner bigint; o_bad bigint; o_none bigint; o_draft bigint; o_done bigint;
  v jsonb; v0 jsonb; n0 int; n1 int; sale0 jsonb; a0 int; a1 int; h0 bigint; mode0 text;
  bsha text;
begin
  select value into sale0 from booking.settings where key = 'events.sale_enabled';
  select mode into mode0 from booking.integration_config where key = 'resend';

  -- ===== Osa A: admin_save_settings osio events_sale =====
  perform pg_temp.ck(sale0 is not null, 'A0: events.sale_enabled-rivi on olemassa');
  update booking.settings set value = 'true'::jsonb where key = 'events.sale_enabled';

  v := pg_temp.as_user(u_mgr, $q$booking.admin_save_settings('events_sale', '{"sale_enabled": true}'::jsonb)$q$);
  perform pg_temp.ck((v ->> 'ok')::boolean and (v ->> 'changed')::boolean is false and (select value from booking.settings where key = 'events.sale_enabled') = 'true'::jsonb,
    'A1: sama arvo ilman confirm-kenttää ei muuta mitään (changed=false)');
  v := pg_temp.as_user(u_mgr, $q$booking.admin_save_settings('events_sale', '{"sale_enabled": false}'::jsonb)$q$);
  perform pg_temp.ck(v ->> 'msg' = 'Vahvista verkkomyynnin muutos' and (select value from booking.settings where key = 'events.sale_enabled') = 'true'::jsonb,
    'A2: sulku ilman confirm-kenttää hylätään (confirm_required), arvo ennallaan: ' || coalesce(v::text, ''));
  v := pg_temp.as_user(u_mgr, $q$booking.admin_save_settings('events_sale', '{"sale_enabled": false, "confirm": false}'::jsonb)$q$);
  perform pg_temp.ck(v ? 'err' and (select value from booking.settings where key = 'events.sale_enabled') = 'true'::jsonb, 'A3: confirm=false hylätään');
  v := pg_temp.as_user(u_mgr, $q$booking.admin_save_settings('events_sale', '{"sale_enabled": false, "confirm": "true"}'::jsonb)$q$);
  perform pg_temp.ck(v ? 'err' and (select value from booking.settings where key = 'events.sale_enabled') = 'true'::jsonb, 'A4: confirm merkkijonona hylätään');
  select count(*) into a0 from booking.audit_log where action = 'SETTINGS_SECTION' and row_pk = 'events_sale';
  v := pg_temp.as_user(u_mgr, $q$booking.admin_save_settings('events_sale', '{"sale_enabled": false, "confirm": true}'::jsonb)$q$);
  select count(*) into a1 from booking.audit_log where action = 'SETTINGS_SECTION' and row_pk = 'events_sale';
  perform pg_temp.ck((v ->> 'ok')::boolean and (v ->> 'changed')::boolean and (select value from booking.settings where key = 'events.sale_enabled') = 'false'::jsonb and a1 = a0 + 1,
    'A5: manager sulkee vahvistuksella, audit-rivi syntyy');
  perform pg_temp.ck(booking._events_sale_enabled() is false, 'A6: _events_sale_enabled() seuraa asetusta (kiinni)');
  v := pg_temp.as_user(u_adm, $q$booking.admin_save_settings('events_sale', '{"sale_enabled": true, "confirm": true}'::jsonb)$q$);
  perform pg_temp.ck((v ->> 'ok')::boolean and booking._events_sale_enabled() is true, 'A7: admin avaa vahvistuksella');
  v := pg_temp.as_user(u_stf, $q$booking.admin_save_settings('events_sale', '{"sale_enabled": false, "confirm": true}'::jsonb)$q$);
  perform pg_temp.ck(v ? 'err' and booking._events_sale_enabled() is true, 'A8: peruskäyttäjä (staff) ei voi muuttaa');
  v := pg_temp.as_user(u_cus, $q$booking.admin_save_settings('events_sale', '{"sale_enabled": false, "confirm": true}'::jsonb)$q$);
  perform pg_temp.ck(v ? 'err' and booking._events_sale_enabled() is true, 'A9: ei-henkilökunta ei voi muuttaa');
  v := pg_temp.as_user(null, $q$booking.admin_save_settings('events_sale', '{"sale_enabled": false, "confirm": true}'::jsonb)$q$);
  perform pg_temp.ck(v ? 'err' and booking._events_sale_enabled() is true, 'A10: anon ei voi muuttaa');
  v := pg_temp.as_user(u_mgr, $q$booking.admin_save_settings('events_sale', '{"sale_enabled": "false", "confirm": true}'::jsonb)$q$);
  perform pg_temp.ck(v ? 'err' and booking._events_sale_enabled() is true, 'A11: merkkijono-arvo hylätään');
  v := pg_temp.as_user(u_mgr, $q$booking.admin_save_settings('events_sale', '{"sale_enabled": false, "confirm": true, "extra": 1}'::jsonb)$q$);
  perform pg_temp.ck(v ? 'err' and booking._events_sale_enabled() is true, 'A12: ylimääräinen kenttä hylätään');
  -- muut osiot välittyvät perusfunktiolle ja toimivat kuten ennen
  v := pg_temp.as_user(u_mgr, $q$booking.admin_save_settings('pause', '{"public_booking_enabled": true}'::jsonb)$q$);
  perform pg_temp.ck((v ->> 'ok')::boolean and v ->> 'section' = 'pause', 'A13: osio pause toimii perusfunktion kautta');
  v := pg_temp.as_user(u_mgr, $q$booking.admin_save_settings('tuntematon', '{}'::jsonb)$q$);
  perform pg_temp.ck(v ? 'err' and v ->> 'msg' = 'Tätä osiota ei voi tallentaa', 'A14: tuntematon osio hylätään perusfunktion viestillä');
  v := pg_temp.as_user(null, $q$booking.admin_save_settings('pause', '{"public_booking_enabled": true}'::jsonb)$q$);
  perform pg_temp.ck(v ? 'err', 'A15: anon ei tallenna muitakaan osioita');
  v := pg_temp.as_user(u_mgr, $q$booking.admin_save_settings(null, '{}'::jsonb)$q$);
  perform pg_temp.ck(v ? 'err', 'A16: null-osio hylätään');
  perform pg_temp.ck(not has_function_privilege('anon', 'booking.admin_save_settings_base_365(text, jsonb)', 'execute')
     and not has_function_privilege('authenticated', 'booking.admin_save_settings_base_365(text, jsonb)', 'execute')
     and has_function_privilege('authenticated', 'booking.admin_save_settings(text, jsonb)', 'execute')
     and not has_function_privilege('anon', 'booking.admin_save_settings(text, jsonb)', 'execute'), 'A17: oikeudet: perusfunktio vain service_role, kääre authenticated');
  v := pg_temp.as_user(u_mgr, $q$booking.admin_settings_bundle()$q$);
  perform pg_temp.ck(v #> '{settings,events.sale_enabled}' = 'true'::jsonb, 'A18: bundle palauttaa events.sale_enabled');

  -- ===== Osa B: admin_resend_confirmation =====
  insert into booking.customers(name, email) values ('T365 Hyvä', 't365-hyva@example.test') returning id into c_ok;
  insert into booking.customers(name, email) values ('T365 Huono', 'ei-sahkoposti') returning id into c_bad;
  insert into booking.customers(name) values ('T365 Ei osoitetta') returning id into c_none;
  insert into booking.orders(customer_id, status, payment_status, total_gross, locale) values (c_ok, 'pending', 'unpaid', 10, 'fi') returning id into o_ok;
  insert into booking.orders(customer_id, status, payment_status, total_gross, locale) values (c_ok, 'pending', 'unpaid', 10, 'fi') returning id into o_cancel;
  insert into booking.orders(customer_id, status, payment_status, total_gross, locale) values (c_ok, 'pending', 'unpaid', 10, 'en') returning id into o_done;
  insert into booking.orders(customer_id, status, payment_status, total_gross, locale) values (c_ok, 'draft', 'unpaid', 10, 'fi') returning id into o_draft;
  insert into booking.orders(customer_id, status, payment_status, total_gross, locale, external_source, external_id) values (c_ok, 'pending', 'unpaid', 10, 'fi', 'johku', 't365-ext') returning id into o_ext;
  insert into booking.orders(customer_id, status, payment_status, total_gross, locale) values (c_ok, 'pending', 'unpaid', 10, 'fi') returning id into o_partner;
  insert into booking.orders(customer_id, status, payment_status, total_gross, locale) values (c_bad, 'pending', 'unpaid', 10, 'fi') returning id into o_bad;
  insert into booking.orders(customer_id, status, payment_status, total_gross, locale) values (c_none, 'pending', 'unpaid', 10, 'fi') returning id into o_none;
  -- vahvistetuiksi (trigger jonottaa alkuperäisen vahvistuksen yhdellä rivillä; ulkoisille ei)
  update booking.orders set status = 'confirmed' where id in (o_ok, o_cancel, o_ext, o_partner, o_bad, o_none);
  update booking.orders set status = 'completed' where id = o_done;
  update booking.orders set status = 'cancelled' where id = o_cancel;
  insert into booking.voucher_claims(order_id, status, source, code, customer_name) values (o_partner, 'open', 'elamyslahjat', 'T365CODE01', 'T365');
  update booking.integration_config set mode = 'dry_run' where key = 'resend';

  select count(*) into n0 from booking.email_outbox where order_id = o_ok and kind = 'order_confirmation';
  perform pg_temp.ck(n0 = 1, 'B0: alkuperäinen vahvistus on jonossa täsmälleen kerran (' || n0 || ')');

  v := pg_temp.as_user(u_stf, format('booking.admin_resend_confirmation(%s)', o_ok));
  perform pg_temp.ck((v ->> 'ok')::boolean and (v ->> 'email_queued')::boolean and v ->> 'status' = 'pending' and v ->> 'mode' = 'dry_run', 'B1: staff jonottaa uudelleenlähetyksen: ' || coalesce(v::text, ''));
  select count(*) into n1 from booking.email_outbox where order_id = o_ok and kind = 'order_confirmation';
  perform pg_temp.ck(n1 = 2, 'B2: uusi order_confirmation-rivi, vanha ennallaan');
  perform pg_temp.ck(exists (select 1 from booking.email_outbox where id = (v ->> 'outbox_id')::bigint and dedupe_key like 'order_confirmation:' || o_ok || ':resend:%' and status = 'pending' and locale = 'fi'),
    'B3: dedupe-avain order_confirmation:<id>:resend:<aika>, locale fi');
  perform pg_temp.ck((select count(*) from booking.audit_log where action = 'RESEND_CONFIRMATION' and table_name = 'orders' and row_pk = o_ok::text and actor = u_stf
        and new_data ->> 'outbox_id' = v ->> 'outbox_id' and not (new_data::text like '%@%')) = 1, 'B4: audit-rivi tekijällä, ilman sähköpostiosoitetta');
  v := pg_temp.as_user(u_stf, format('booking.admin_resend_confirmation(%s)', o_ok));
  perform pg_temp.ck(v ->> 'msg' = 'Vahvistus lähetettiin juuri. Odota pari minuuttia.' and (select count(*) from booking.email_outbox where order_id = o_ok and kind = 'order_confirmation') = 2,
    'B5: toinen uudelleenlähetys heti hylätään (resend_too_soon), ei uutta riviä: ' || coalesce(v::text, ''));
  -- 2 min jälkeen taas sallittu
  update booking.email_outbox set created_at = now() - interval '3 minutes' where order_id = o_ok and dedupe_key like '%:resend:%';
  v := pg_temp.as_user(u_mgr, format('booking.admin_resend_confirmation(%s)', o_ok));
  perform pg_temp.ck((v ->> 'ok')::boolean and (v ->> 'email_queued')::boolean and (select count(*) from booking.email_outbox where order_id = o_ok and kind = 'order_confirmation') = 3,
    'B6: 2 min jälkeen manager voi jonottaa uudelleen (3 riviä)');
  -- mode off: rivi syntyy skipped-tilassa, ei jonoon
  update booking.integration_config set mode = 'off' where key = 'resend';
  update booking.email_outbox set created_at = now() - interval '3 minutes' where order_id = o_ok and dedupe_key like '%:resend:%';
  v := pg_temp.as_user(u_adm, format('booking.admin_resend_confirmation(%s)', o_ok));
  perform pg_temp.ck((v ->> 'ok')::boolean and (v ->> 'email_queued') = 'false' and v ->> 'status' = 'skipped' and v ->> 'mode' = 'off', 'B7: resend.mode=off → rivi skipped, email_queued=false: ' || coalesce(v::text, ''));
  update booking.integration_config set mode = 'dry_run' where key = 'resend';

  v := pg_temp.as_user(u_stf, format('booking.admin_resend_confirmation(%s)', o_done));
  perform pg_temp.ck((v ->> 'ok')::boolean and (v ->> 'email_queued')::boolean and exists (select 1 from booking.email_outbox where id = (v ->> 'outbox_id')::bigint and locale = 'en'), 'B8: suoritettu (completed) tilaus sallittu, locale en');
  v := pg_temp.as_user(u_stf, format('booking.admin_resend_confirmation(%s)', o_cancel));
  perform pg_temp.ck(v ->> 'msg' = 'Vahvistuksen voi lähettää vain vahvistetulle tilaukselle', 'B9: peruttu tilaus hylätään');
  v := pg_temp.as_user(u_stf, format('booking.admin_resend_confirmation(%s)', o_draft));
  perform pg_temp.ck(v ->> 'msg' = 'Vahvistuksen voi lähettää vain vahvistetulle tilaukselle', 'B10: luonnostilaus hylätään');
  v := pg_temp.as_user(u_stf, format('booking.admin_resend_confirmation(%s)', o_ext));
  -- KOO-43 (booking_409): Johku-tuodun tilauksen vahvistuksen voi nyt lähettää uudelleen.
  perform pg_temp.ck((v ->> 'ok')::boolean and v ->> 'msg' is null, 'B11: ulkoinen (Johku) tilaus sallitaan (KOO-43): ' || coalesce(v::text, ''));
  v := pg_temp.as_user(u_stf, format('booking.admin_resend_confirmation(%s)', o_partner));
  perform pg_temp.ck(v ->> 'msg' = 'Kumppanikoodin tilaukselle lähtee oma vastaanottoviesti', 'B12: kumppanikoodin tilaus hylätään');
  v := pg_temp.as_user(u_stf, format('booking.admin_resend_confirmation(%s)', o_bad));
  perform pg_temp.ck((v ->> 'ok')::boolean and v ->> 'email_queued' = 'false' and v ->> 'reason' = 'no_email'
     and not exists (select 1 from booking.email_outbox where order_id = o_bad and dedupe_key like '%:resend:%'), 'B13: virheellinen sähköposti → ei jonoa (no_email)');
  v := pg_temp.as_user(u_stf, format('booking.admin_resend_confirmation(%s)', o_none));
  perform pg_temp.ck(v ->> 'reason' = 'no_email' and not exists (select 1 from booking.email_outbox where order_id = o_none and dedupe_key like '%:resend:%'), 'B14: ei sähköpostiosoitetta → ei jonoa');
  v := pg_temp.as_user(u_stf, 'booking.admin_resend_confirmation(999999999)');
  perform pg_temp.ck(v ->> 'msg' = 'Tilausta ei löydy', 'B15: tuntematon tilaus');
  v := pg_temp.as_user(u_stf, 'booking.admin_resend_confirmation(null)');
  perform pg_temp.ck(v ->> 'msg' = 'Tilausta ei löydy', 'B16: null-tilaus');
  v := pg_temp.as_user(u_cus, format('booking.admin_resend_confirmation(%s)', o_ok));
  perform pg_temp.ck(v ? 'err', 'B17: ei-henkilökunta hylätään');
  v := pg_temp.as_user(null, format('booking.admin_resend_confirmation(%s)', o_ok));
  perform pg_temp.ck(v ? 'err', 'B18: anon hylätään');
  perform pg_temp.ck(not has_function_privilege('anon', 'booking.admin_resend_confirmation(bigint)', 'execute') and has_function_privilege('authenticated', 'booking.admin_resend_confirmation(bigint)', 'execute'), 'B19: oikeudet');

  -- vain yksi tilaus muuttui: toisen tilauksen rivit ennallaan; mitään ei lähetetty (status ei sent)
  perform pg_temp.ck(not exists (select 1 from booking.email_outbox where dedupe_key like '%:resend:%' and status in ('sent', 'sending')), 'B20: yksikään uudelleenlähetysrivi ei ole lähetetty tai lähetyksessä');
  -- admin_order_history näyttää audit-rivin tekijän nimellä
  v := pg_temp.as_user(u_stf, format('booking.admin_order_history(%s)', o_ok));
  perform pg_temp.ck(exists (select 1 from jsonb_array_elements(v -> 'events') e where e ->> 'action' = 'RESEND_CONFIRMATION' and e ->> 'actor_kind' = 'staff' and e ->> 'table' = 'orders'),
    'B21: tilaushistoria näyttää RESEND_CONFIRMATION-tapahtuman (staff)');
  -- uudelleenlähetys ei muuta tilausta eikä rahaa
  perform pg_temp.ck((select status from booking.orders where id = o_ok) = 'confirmed' and (select count(*) from booking.payments where order_id = o_ok) = 0 and (select count(*) from booking.receipts where order_id = o_ok) = 0,
    'B22: tilaus, maksut ja kuitit ennallaan');

  -- palautus
  update booking.integration_config set mode = mode0 where key = 'resend';
  update booking.settings set value = sale0 where key = 'events.sale_enabled';
end
$t$;
select (case when ok then 'ok ' else 'not ok ' end) || label from t365_r order by ctid;
select 'YHTEENVETO ' || count(*) filter (where ok) || ' ok / ' || count(*) filter (where not ok) || ' virhettä' from t365_r;
rollback;
