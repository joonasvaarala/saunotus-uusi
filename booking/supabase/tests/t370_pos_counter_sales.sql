begin;
-- t370: Pikakassan tiskimyynti: admin_pos_counter_options, admin_pos_link_qr, admin_pos_mark_paid_terminal (booking_370), 3.12.2026.
-- Vaatii migraatiot + booking_346 (svc_mark_order_paid_external 6 parametria) + booking_370 + fixtures/10_test_helpers.sql.
-- Yksi transaktio; lopuksi rollback. Ei lähetä mitään (ei viestityötä, ei SumUp- eikä Montonio-kutsuja), ei liikuta rahaa, ei muuta pysyvästi mitään.
-- Sulkudataa (space_blocks, closure_*) ei luoda eikä muuteta. Kytkimiä receipt_auto_send, call_button_enabled, annual_card_sale_enabled ei kosketa.
-- Ajo: psql -X -A -t -d <testikanta> -f booking/supabase/tests/t370_pos_counter_sales.sql
set local lock_timeout = '3s';
create temp table t370_r(ok boolean, label text) on commit drop;
create function pg_temp.ck(p_ok boolean, p_label text) returns void language sql as $$ insert into t370_r values (coalesce(p_ok, false), p_label) $$;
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
create function pg_temp.sale(p_uid uuid, p_pid bigint, p_qty int) returns jsonb language plpgsql as $$
begin
  return pg_temp.as_user(p_uid, format('booking.admin_pos_checkout(%L::jsonb, %L, null)', jsonb_build_array(jsonb_build_object('product_id', p_pid, 'quantity', p_qty))::text, 'fi'));
end $$;

do $t$
declare
  u_stf uuid := test.mk_staff('t370-staff@example.test', 'staff');
  u_nop uuid := test.mk_staff('t370-nopos@example.test', 'manager');
  pid bigint; o1 jsonb; o2 jsonb; o3 jsonb; o4 jsonb; v jsonb; v2 jsonb; fn text; exp text; ord booking.orders; n0 int; n1 int; c0 int; c1 int;
  cl0 text; cl1 text; fl0 text; fl1 text; ob0 int; pays int; rc record; pid_pay bigint; setting_before jsonb;
begin
  select md5(coalesce(string_agg(to_jsonb(b)::text, '|' order by b.id), '-')) into cl0 from booking.space_blocks b;
  select md5(string_agg(s.key || '=' || s.value::text, '|' order by s.key)) into fl0 from booking.settings s where s.key in ('receipt_auto_send', 'call_button_enabled', 'annual_card_sale_enabled', 'partial_refunds_enabled') or s.key ilike '%procountor%';
  delete from booking.role_permissions where role_code = 'manager' and permission in ('pos.use', 'settings.edit');   -- vain tämän transaktion ajan: manager ilman pos.use- ja settings.edit-oikeutta

  -- ===== A: nykyiset funktiot muuttumattomia (md5 = PROD-tila ennen booking_370) =====
  for fn, exp in select * from (values
      ('admin_pos_send_link', 'fae0c5f3b44ffa15d211847183aac1ff'), ('admin_pos_checkout', 'caecad15c91d17baea0f112afb5723ef'),
      ('admin_pos_status', 'cc108187ac30997a7a93e6fd04155b95'), ('admin_pos_void', '2019930660ddcc5ea8ad11cc67c60ba5'),
      ('sumup_pos_apply', '7b95ee2c40075a6abe045627e9c4e6a3'), ('payment_mark_paid', 'b35618b8cd17fa9e7c5902719d0804a2'),
      ('_create_link_payment', 'adc14e6983e60d80498508c9b969f60d'), ('_enqueue_email', 'e2eee7206bd6006ed93a81b1cdeecb32'),
      ('_counter_checkout', 'c330df1b8d7b0b3d580f8facedb1331e'), ('_counter_expire', '0fab9c6890939446f1284252cbf6088e'),
      ('_link_json', '6244354a24ab97f251f9f80c4b240e1b'), ('_alloc_payment_lines', '0ee36ef034d14beca18b82fe0a18de6e'),
      ('_sync_placeholder', '08c2adec0b15d12118ac6d0bcd67b573'), ('_refresh_order_payment', '0b2be467ff5b2ef4fb0bc15793206413'),
      ('_issue_receipt', '5d0961cfcc85e0f2e1b13edc95973cf8'), ('_require_pos_operator', '0a4dc7d6bdfa130418452a90e85137b8'),
      ('admin_pos_set_receipt_email', null)) f(a, b)
  loop
    if exp is null then continue; end if;
    perform pg_temp.ck((select md5(pg_get_functiondef(p.oid)) from pg_proc p where p.pronamespace = 'booking'::regnamespace and p.proname = fn limit 1) = exp, 'A: ' || fn || ' ennallaan');
  end loop;
  perform pg_temp.ck((select md5(pg_get_functiondef(p.oid)) from pg_proc p where p.pronamespace = 'booking'::regnamespace and p.proname = 'svc_mark_order_paid_external' and p.pronargs = 6) = '0f28b85886bfd9cb8b484c05a5747b0d', 'A: svc_mark_order_paid_external (6) ennallaan');

  -- ===== B: oikeudet ja rakenne =====
  perform pg_temp.ck(not has_function_privilege('anon', 'booking.admin_pos_counter_options()', 'execute') and not has_function_privilege('anon', 'booking.admin_pos_link_qr(bigint)', 'execute')
    and not has_function_privilege('anon', 'booking.admin_pos_mark_paid_terminal(bigint,numeric,text)', 'execute'), 'B1 anon ei pääse');
  perform pg_temp.ck(not has_function_privilege('public', 'booking.admin_pos_counter_options()', 'execute') and not has_function_privilege('public', 'booking.admin_pos_link_qr(bigint)', 'execute')
    and not has_function_privilege('public', 'booking.admin_pos_mark_paid_terminal(bigint,numeric,text)', 'execute'), 'B2 public ei pääse');
  perform pg_temp.ck(has_function_privilege('authenticated', 'booking.admin_pos_link_qr(bigint)', 'execute') and has_function_privilege('authenticated', 'booking.admin_pos_mark_paid_terminal(bigint,numeric,text)', 'execute'), 'B3 authenticated saa kutsua (oikeudet tarkistetaan funktiossa)');
  perform pg_temp.ck((select count(*) from pg_proc p where p.pronamespace = 'booking'::regnamespace and p.proname in ('admin_pos_counter_options', 'admin_pos_link_qr', 'admin_pos_mark_paid_terminal') and p.prosecdef and p.proconfig::text like '%search_path=%') = 3, 'B4 kolme funktiota definer + search_path');
  perform pg_temp.ck((select value = 'false'::jsonb from booking.settings where key = 'pos_external_terminal_enabled'), 'B5 uusi kytkin on oletuksena false');

  insert into kb.products(name, category, price, vat_rate, active) values ('T370 juoma', 'other', 3.50, 13.5, true) returning id into pid;
  insert into booking.product_config(product_id, sale_kind, bookable, pos_enabled, pos_sort, fridge_sale) values (pid, 'other', false, true, 10, true);

  -- ===== C: admin_pos_counter_options =====
  v := pg_temp.as_user(u_stf, 'booking.admin_pos_counter_options()');
  perform pg_temp.ck((v ->> 'ok')::boolean and (v ->> 'link_qr')::boolean and not (v ->> 'external_terminal_enabled')::boolean and not (v ->> 'can_mark_external')::boolean, 'C1 kytkin pois → päätekirjaus ei käytössä');
  perform pg_temp.ck(pg_temp.as_user(u_nop, 'booking.admin_pos_counter_options()') ->> 'err' = 'BK001', 'C2 ilman pos.use kielletty');
  perform pg_temp.ck(pg_temp.as_user(null, 'booking.admin_pos_counter_options()') ->> 'err' is not null, 'C3 anon kielletty');

  -- ===== D: maksulinkki pelkkänä QR-koodina =====
  select count(*) into c0 from booking.customers;
  o1 := pg_temp.sale(u_stf, pid, 2);
  perform pg_temp.ck((o1 ->> 'total')::numeric = 7.00, 'D0 kassatilaus 2 × 3,50 = 7,00');
  select count(*) into ob0 from booking.email_outbox;
  v := pg_temp.as_user(u_stf, format('booking.admin_pos_link_qr(%s)', o1 ->> 'order_id'));
  perform pg_temp.ck((v ->> 'ok')::boolean and (v ->> 'amount')::numeric = 7.00 and v ->> 'link_path' like '%?p=%' and (v ->> 'qr_only')::boolean and not (v ->> 'email_queued')::boolean, 'D1 QR-linkki: polku ja summa, ei sähköpostia');
  select count(*) into c1 from booking.customers;
  perform pg_temp.ck(c1 = c0 and (select customer_id from booking.orders where id = (o1 ->> 'order_id')::bigint) is null, 'D2 ei asiakasrekisterimerkintää eikä asiakasta tilauksella');
  perform pg_temp.ck((select count(*) from booking.email_outbox) = ob0, 'D3 ei outbox-riviä (ei sähköpostia)');
  v2 := pg_temp.as_user(u_stf, format('booking.admin_pos_link_qr(%s)', o1 ->> 'order_id'));
  perform pg_temp.ck((v2 ->> 'payment_id') = (v ->> 'payment_id') and (select count(*) from booking.payments where order_id = (o1 ->> 'order_id')::bigint and status = 'pending') = 1, 'D4 toinen kutsu käyttää samaa linkkiä (ei tuplamaksua)');
  perform pg_temp.ck(pg_temp.as_user(u_nop, format('booking.admin_pos_link_qr(%s)', o1 ->> 'order_id')) ->> 'err' = 'BK001', 'D5 ilman pos.use kielletty');
  perform pg_temp.ck(pg_temp.as_user(null, format('booking.admin_pos_link_qr(%s)', o1 ->> 'order_id')) ->> 'err' is not null, 'D6 anon kielletty');
  perform pg_temp.ck(pg_temp.as_user(u_stf, 'booking.admin_pos_link_qr(999999999)') ->> 'code' = 'not_found', 'D7 tuntematon tilaus → not_found');
  perform pg_temp.ck(pg_temp.as_user(u_stf, 'booking.admin_pos_link_qr(null)') ->> 'code' = 'not_found', 'D8 null → not_found');
  -- maksettu linkki (simuloitu tietokannassa, ei maksupalvelua): ei asiakasviestejä
  select id into pid_pay from booking.payments where order_id = (o1 ->> 'order_id')::bigint and status = 'pending' limit 1;
  perform booking.payment_mark_paid((select provider from booking.payments where id = pid_pay), (select provider_ref from booking.payments where id = pid_pay), 7.00, null) where (select provider_ref from booking.payments where id = pid_pay) is not null;
  if (select provider_ref from booking.payments where id = pid_pay) is null then update booking.payments set status = 'paid', paid_at = now() where id = pid_pay; update booking.orders set status = 'confirmed' where id = (o1 ->> 'order_id')::bigint; end if;
  perform pg_temp.ck((select count(*) from booking.email_outbox where status <> 'skipped') = ob0, 'D9 maksun jälkeenkään ei asiakasviestiä jonossa (asiakkaaton kassatilaus)');
  perform pg_temp.ck(pg_temp.as_user(u_stf, format('booking.admin_pos_link_qr(%s)', o1 ->> 'order_id')) ->> 'code' = 'order_not_editable', 'D10 maksettu tilaus ei saa uutta linkkiä');
  -- ei pikakassatilaus
  o4 := pg_temp.sale(u_stf, pid, 1);
  update booking.orders set source_channel = 'walk_in' where id = (o4 ->> 'order_id')::bigint;
  perform pg_temp.ck(pg_temp.as_user(u_stf, format('booking.admin_pos_link_qr(%s)', o4 ->> 'order_id')) ->> 'code' = 'not_found', 'D11 muu kuin pikakassatilaus → not_found');

  -- ===== E: maksettu erillisellä päätteellä (kytkin pois) =====
  o2 := pg_temp.sale(u_stf, pid, 1);
  select count(*) into pays from booking.payments where order_id = (o2 ->> 'order_id')::bigint;
  v := pg_temp.as_user(u_stf, format('booking.admin_pos_mark_paid_terminal(%s, 3.50, null)', o2 ->> 'order_id'));
  perform pg_temp.ck(v ->> 'code' = 'external_terminal_disabled', 'E1 kytkin pois → ei toimi');
  perform pg_temp.ck((select count(*) from booking.payments where order_id = (o2 ->> 'order_id')::bigint) = pays and (select payment_status from booking.orders where id = (o2 ->> 'order_id')::bigint) = 'unpaid', 'E2 kytkin pois → ei maksua eikä muutosta');

  -- ===== F: kytkin päällä (vain tässä transaktiossa) =====
  update booking.settings set value = 'true'::jsonb where key = 'pos_external_terminal_enabled';
  v := pg_temp.as_user(u_stf, 'booking.admin_pos_counter_options()');
  perform pg_temp.ck((v ->> 'external_terminal_enabled')::boolean and (v ->> 'can_mark_external')::boolean, 'F1 kytkin päällä → can_mark_external');
  v := pg_temp.as_user(u_nop, 'booking.admin_pos_counter_options()');
  perform pg_temp.ck(v ->> 'err' = 'BK001', 'F1b ilman pos.use ei näe valintaa');
  perform pg_temp.ck(pg_temp.as_user(u_nop, format('booking.admin_pos_mark_paid_terminal(%s, 3.50, null)', o2 ->> 'order_id')) ->> 'err' = 'BK001', 'F2 ilman pos.use kielletty');
  perform pg_temp.ck(pg_temp.as_user(null, format('booking.admin_pos_mark_paid_terminal(%s, 3.50, null)', o2 ->> 'order_id')) ->> 'err' is not null, 'F3 anon kielletty');
  perform pg_temp.ck(pg_temp.as_user(u_stf, format('booking.admin_pos_mark_paid_terminal(%s, 3.49, null)', o2 ->> 'order_id')) ->> 'code' = 'amount_mismatch', 'F4 väärä summa → amount_mismatch');
  perform pg_temp.ck(pg_temp.as_user(u_stf, format('booking.admin_pos_mark_paid_terminal(%s, null, null)', o2 ->> 'order_id')) ->> 'code' = 'amount_mismatch', 'F5 summa puuttuu → amount_mismatch');
  perform pg_temp.ck(pg_temp.as_user(u_stf, 'booking.admin_pos_mark_paid_terminal(999999999, 1, null)') ->> 'code' = 'not_found', 'F6 tuntematon tilaus');
  perform pg_temp.ck((select count(*) from booking.payments where order_id = (o2 ->> 'order_id')::bigint) = pays, 'F7 virhekutsut eivät luoneet maksuja');
  -- avoin verkkomaksu estää
  o3 := pg_temp.sale(u_stf, pid, 1);
  perform pg_temp.as_user(u_stf, format('booking.admin_pos_link_qr(%s)', o3 ->> 'order_id'));
  perform pg_temp.ck(pg_temp.as_user(u_stf, format('booking.admin_pos_mark_paid_terminal(%s, 3.50, null)', o3 ->> 'order_id')) ->> 'code' = 'payment_in_progress', 'F8 avoin linkkimaksu → payment_in_progress');
  perform pg_temp.ck((select payment_status from booking.orders where id = (o3 ->> 'order_id')::bigint) <> 'paid', 'F9 tilaus ei muuttunut maksetuksi');
  -- onnistunut kirjaus
  select count(*) into ob0 from booking.email_outbox;
  select count(*) into c0 from booking.customers;
  v := pg_temp.as_user(u_stf, format('booking.admin_pos_mark_paid_terminal(%s, 3.50, %L)', o2 ->> 'order_id', 'slip 0042'));
  perform pg_temp.ck((v ->> 'ok')::boolean and v ->> 'status' = 'confirmed' and v ->> 'payment_status' = 'paid' and v ->> 'receipt_no' is not null and not (v ->> 'needs_manual_review')::boolean, 'F10 kirjaus onnistuu: vahvistettu, maksettu, kuitti');
  select * into ord from booking.orders where id = (o2 ->> 'order_id')::bigint;
  perform pg_temp.ck(ord.status = 'confirmed' and ord.payment_status = 'paid' and ord.total_gross = 3.50, 'F11 tilaus vahvistettu ja maksettu, summa ennallaan');
  perform pg_temp.ck((select count(*) from booking.payments where order_id = ord.id and status = 'paid' and method = 'card_terminal' and provider = 'manual' and amount = 3.50) = 1
    and (select count(*) from booking.payments where order_id = ord.id) = 1, 'F12 yksi maksu: card_terminal/manual, summa = tilaus');
  select * into rc from booking.receipts where order_id = ord.id and kind = 'receipt';
  perform pg_temp.ck(rc.total_gross = 3.50 and rc.receipt_no is not null, 'F13 kuitti syntyi ja summa täsmää');
  perform pg_temp.ck((select count(*) from booking.payment_lines pl join booking.payments p on p.id = pl.payment_id where p.order_id = ord.id and pl.vat_rate = 13.5 and pl.amount_gross = 3.50) = 1, 'F14 ALV 13,5 % rivillä ennallaan (ei uutta hinnoittelua)');
  perform pg_temp.ck((select count(*) from booking.email_outbox) = ob0, 'F15 ei asiakasviestiä eikä outbox-riviä');
  perform pg_temp.ck((select count(*) from booking.customers) = c0 and ord.customer_id is null, 'F16 ei asiakasmerkintää');
  perform pg_temp.ck((select count(*) from booking.audit_log where action = 'POS_MARK_PAID_TERMINAL' and row_pk = ord.id::text) = 1 and ord.internal_note like '%erillisellä päätteellä%slip 0042%', 'F17 audit-rivi ja sisäinen merkintä (viite mukana)');
  perform pg_temp.ck(pg_temp.as_user(u_stf, format('booking.admin_pos_mark_paid_terminal(%s, 3.50, null)', ord.id)) ->> 'code' = 'order_not_editable'
    and (select count(*) from booking.payments where order_id = ord.id) = 1, 'F18 toinen kirjaus samalle tilaukselle estetty (ei tuplamaksua)');
  -- ei muiden maksutapojen suojien kiertoa: SumUp-maksu vaatii yhä rajapinnan vahvistuksen
  perform pg_temp.ck((select pg_get_functiondef(p.oid) like '%Maksua ei voi merkitä maksetuksi ilman SumUpin rajapinnan vahvistusta%' from pg_proc p where p.proname = 'sumup_pos_apply' and p.pronamespace = 'booking'::regnamespace), 'F19 SumUp-suoja ennallaan');
  -- peruttu / vanhentunut tilaus
  o4 := pg_temp.sale(u_stf, pid, 1);
  perform pg_temp.as_user(u_stf, format('booking.admin_pos_void(%s)', o4 ->> 'order_id'));
  perform pg_temp.ck(pg_temp.as_user(u_stf, format('booking.admin_pos_mark_paid_terminal(%s, 3.50, null)', o4 ->> 'order_id')) ->> 'code' = 'order_not_editable', 'F20 mitätöity kassatilaus ei kirjaudu maksetuksi');

  -- ===== G: ei sivuvaikutuksia =====
  select md5(coalesce(string_agg(to_jsonb(b)::text, '|' order by b.id), '-')) into cl1 from booking.space_blocks b;
  perform pg_temp.ck(cl0 = cl1, 'G1 sulkudata (space_blocks) ennallaan');
  select md5(string_agg(s.key || '=' || s.value::text, '|' order by s.key)) into fl1 from booking.settings s where s.key in ('receipt_auto_send', 'call_button_enabled', 'annual_card_sale_enabled', 'partial_refunds_enabled') or s.key ilike '%procountor%';
  perform pg_temp.ck(fl0 = fl1, 'G2 receipt_auto_send, call_button_enabled, annual_card_sale_enabled, Procountor ennallaan');
  perform pg_temp.ck((select price = 3.50 and vat_rate = 13.5 from kb.products where id = pid), 'G3 tuotteen hinta ja ALV ennallaan');
end $t$;

select (case when ok then 'ok  ' else 'FAIL' end) || ' ' || label from t370_r order by (not ok) desc, label;
select 'yhteensä ' || count(*) filter (where ok) || ' ok / ' || count(*) filter (where not ok) || ' virhettä' from t370_r;
rollback;
