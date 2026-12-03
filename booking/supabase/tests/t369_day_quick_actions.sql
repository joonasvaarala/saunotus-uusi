begin;
-- t369: Päivänäkymän pikatoiminnot: admin_day_row_actions, admin_change_product_preview, admin_change_product, booking_369, 3.12.2026.
-- Vaatii migraatiot + booking_369 + fixtures/10_test_helpers.sql. Yksi transaktio; lopuksi rollback. Ei lähetä mitään (ei viestityötä, ei maksupalvelua),
-- ei muuta pysyvästi mitään. Sulkudataa (space_blocks, closure_*) ei luoda eikä muuteta.
-- Ajo: psql -X -A -t -d <testikanta> -f booking/supabase/tests/t369_day_quick_actions.sql
set local lock_timeout = '3s';
create temp table t369_r(ok boolean, label text) on commit drop;
create function pg_temp.ck(p_ok boolean, p_label text) returns void language sql as $$ insert into t369_r values (coalesce(p_ok, false), p_label) $$;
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
create function pg_temp.book(p_rule bigint, p_date date, p_persons int) returns jsonb language plpgsql as $$
declare v jsonb; v_det text;
begin
  perform test.anon(); perform test.reset_rl();
  begin v := test.pub_book(p_rule, p_date, p_persons);
  exception when others then get stacked diagnostics v_det = pg_exception_detail; v := jsonb_build_object('err', sqlstate, 'code', v_det, 'msg', sqlerrm); end;
  perform test.logout();
  return v;
end $$;
create function pg_temp.rowof(p_rows jsonb, p_res bigint) returns jsonb language sql as $$ select e from jsonb_array_elements(p_rows -> 'rows') e where (e ->> 'reservation_id')::bigint = p_res $$;

do $t$
declare
  u_adm uuid := test.mk_staff('t369-admin@example.test', 'admin');
  u_stf uuid := test.mk_staff('t369-staff@example.test', 'staff');
  u_txt uuid := test.mk_staff('t369-viewer@example.test', 'manager');
  u_cus uuid := test.mk_user('t369-customer@example.test');
  r_h14 bigint := test.rule('Tunnin saunavuoro la–su 14:00');       -- tuote 6, jaettu, 10 hlö
  r_y14 bigint := test.rule('Yleinen vuoro la–su 14:00%');         -- tuote 1
  r_y1430 bigint := test.rule('Yleinen vuoro la–su 14:30%');        -- tuote 1
  r_men bigint := test.rule('Miesten sauna%');
  dS date := test.next_dow(6, 8);
  tok1 uuid; tok2 uuid; tok3 uuid; tok4 uuid; tok5 uuid; v jsonb; v2 jsonb; v3 jsonb; rid1 bigint; rid2 bigint; rid3 bigint; rid4 bigint; rid5 bigint;
  t0 text; t1 text; t2 text; fn text; exp text; n0 int; n1 int; n2 int; p0 int; p1 int; total0 numeric; item0 numeric; rows jsonb; blk text; ok boolean;
  mails0 int; pays0 int; refs0 int; cl0 text; cl1 text; note text;
begin
  select md5(coalesce(string_agg(to_jsonb(b)::text, '|' order by b.id), '-')) into cl0 from booking.space_blocks b;
  delete from booking.role_permissions where role_code = 'manager' and permission = 'bookings.manage';   -- vain tämän transaktion ajan: manager ilman bookings.manage

  -- ===== A: nykyiset funktiot muuttumattomia (md5 = booking_368-tila) =====
  for fn, exp in select * from (values
      ('svc_change_product', '5a00f84e9c70e508e9bf47ec38d3e7d1'), ('_change_product_quote', '0fa3224c8829725a9caf1a978c2cf277'),
      ('_change_product_apply', '62c4c50ae40c6f949beda7391d471ca7'), ('admin_change_booking', 'f14cf020088ced25104e1d8e5dca48a9'),
      ('admin_change_booking_preview', 'b4b774e6fa678eab286360c514391e4f'), ('_change_booking_core', '48cbd6b82162225c82571d8cf811bc38'),
      ('admin_cancel_reservation', 'e8f3a5bbf6a6ffe6403b89f990572d1f'), ('admin_set_reservation_status', '9a63771574d6a03f665078c5895010d5'),
      ('admin_day_view', '4a691b38457df692fe1903f301769d0a'), ('svc_change_booking', 'ad72236d01bac5a0f75a1ff9716ad4c6'),
      ('_sessions', '5f93616c60bbdc566baf00ff38e1de6a'), ('has_permission', '9697530576f456499fc286f633d63fda'),
      ('is_staff', 'd5d905d00c2fe676caed875ba9f936c5'), ('_enqueue_email', 'e2eee7206bd6006ed93a81b1cdeecb32'),
      ('admin_refund_order', 'b77f3c4116f6f1ef64267ce4ebde20a1'), ('_do_refunds', 'd6136adbafc2d1ddbcc4d5ff46863808'),
      ('admin_reservation_refund_preview', '4a15cc26dd10ec6fb1ca74b0bdffa27d')) f(a, b)
  loop
    perform pg_temp.ck((select md5(string_agg(pg_get_functiondef(p.oid), '' order by p.oid::regprocedure::text)) from pg_proc p where p.proname = fn and p.pronamespace = 'booking'::regnamespace) = exp, 'A1: ' || fn || ' ennallaan');
  end loop;

  -- ===== B: oikeudet =====
  perform pg_temp.ck(not has_function_privilege('anon', 'booking.admin_day_row_actions(date)', 'execute')
                 and not has_function_privilege('anon', 'booking.admin_change_product_preview(bigint, bigint, date)', 'execute')
                 and not has_function_privilege('anon', 'booking.admin_change_product(bigint, bigint, date, text, boolean, boolean, text, boolean)', 'execute'), 'B1: anon ei voi kutsua uusia funktioita');
  perform pg_temp.ck(has_function_privilege('authenticated', 'booking.admin_day_row_actions(date)', 'execute')
                 and has_function_privilege('authenticated', 'booking.admin_change_product(bigint, bigint, date, text, boolean, boolean, text, boolean)', 'execute'), 'B2: authenticated voi kutsua (sisäinen oikeustarkistus)');
  v := pg_temp.as_user(null, format('booking.admin_day_row_actions(%L::date)', dS));
  perform pg_temp.ck(v ->> 'err' = '42501', 'B3: anon → 42501');
  v := pg_temp.as_user(u_cus, format('booking.admin_day_row_actions(%L::date)', dS));
  perform pg_temp.ck(v ->> 'err' is not null and v ->> 'msg' ilike '%Ei oikeuksia%', 'B4: ei-henkilöstö hylätään (row_actions)');
  v := pg_temp.as_user(u_cus, format('booking.admin_change_product_preview(1, %s, %L::date)', r_y1430, dS));
  perform pg_temp.ck(v ->> 'err' is not null, 'B5: ei-henkilöstö hylätään (preview)');
  v := pg_temp.as_user(u_txt, format('booking.admin_change_product_preview(1, %s, %L::date)', r_y1430, dS));
  perform pg_temp.ck(v ->> 'err' is not null and v ->> 'msg' ilike '%bookings.manage%', 'B6: ilman bookings.manage hylätään (preview)');
  v := pg_temp.as_user(u_txt, format('booking.admin_change_product(1, %s, %L::date, ''syy'')', r_y1430, dS));
  perform pg_temp.ck(v ->> 'err' is not null and v ->> 'msg' ilike '%bookings.manage%', 'B7: ilman bookings.manage hylätään (change)');
  v := pg_temp.as_user(u_txt, format('booking.admin_day_row_actions(%L::date)', dS));
  perform pg_temp.ck(v ->> 'err' is null and (v ->> 'can_manage')::boolean = false, 'B8: row_actions kertoo ettei oikeudeton henkilöstö voi muokata (can_manage=false)');
  v := pg_temp.as_user(u_stf, format('booking.admin_day_row_actions(%L::date)', dS));
  perform pg_temp.ck((v ->> 'can_manage')::boolean and (v ->> 'can_link')::boolean and not (v ->> 'can_refund')::boolean and (v ->> 'partial_refunds_enabled')::boolean = false,
                     'B9: staff: voi hallita ja luoda linkin, ei hyvittää; lippu partial_refunds_enabled pois');

  -- ===== C: testivaraukset =====
  v := pg_temp.book(r_h14, dS, 2); tok1 := (v ->> 'token')::uuid; rid1 := (test.res(tok1)).id;
  v := pg_temp.book(r_h14, dS, 2); tok2 := (v ->> 'token')::uuid; rid2 := (test.res(tok2)).id;
  v := pg_temp.book(r_h14, dS, 3); tok3 := (v ->> 'token')::uuid; rid3 := (test.res(tok3)).id;
  v := pg_temp.book(r_h14, dS, 1); tok4 := (v ->> 'token')::uuid; rid4 := (test.res(tok4)).id;
  v := pg_temp.book(r_h14, dS, 1); tok5 := (v ->> 'token')::uuid; rid5 := (test.res(tok5)).id;
  perform pg_temp.ck(rid1 is not null and rid5 is not null and (test.res(tok1)).status = 'confirmed', 'C0: testivaraukset luotu ja vahvistettu');
  -- rid2: sisäänkirjattu; rid3: Johku-tuotu; rid4: alennuskoodi tilauksella (sarake asetetaan suoraan)
  update booking.reservations set checkin_at = now() where id = rid2;
  update booking.orders set external_source = 'johku', external_id = 't369-o' where id = (test.res(tok3)).order_id;
  update booking.reservations set external_source = 'johku', external_id = 't369-r' where id = rid3;
  v := pg_temp.as_user(u_stf, format('booking.admin_day_row_actions(%L::date)', dS));
  rows := v;
  perform pg_temp.ck(pg_temp.rowof(rows, rid1) ->> 'change_product' = 'true' and pg_temp.rowof(rows, rid1) -> 'change_product_block' = 'null'::jsonb, 'C1: tavallinen vahvistettu varaus: tuotteen vaihto sallittu');
  perform pg_temp.ck(pg_temp.rowof(rows, rid2) ->> 'change_product_block' = 'already_checked_in', 'C2: sisäänkirjattu → already_checked_in');
  perform pg_temp.ck(pg_temp.rowof(rows, rid3) ->> 'change_product_block' = 'unsupported', 'C3: Johku-varaus → unsupported');
  perform pg_temp.ck(jsonb_array_length(rows -> 'rows') >= 5, 'C4: kaikki päivän aktiiviset varaukset listattu');
  perform pg_temp.ck((pg_temp.rowof(rows, rid1) ->> 'order_no')::bigint = (test.ord(tok1)).order_no, 'C5: rivillä tilausnumero');
  -- pariteetti: esikatselu antaa saman koodin kuin kelpoisuus
  for rid1 in select (e ->> 'reservation_id')::bigint from jsonb_array_elements(rows -> 'rows') e where (e ->> 'reservation_id')::bigint in (rid2, rid3) loop
    v2 := pg_temp.as_user(u_adm, format('booking.admin_change_product_preview(%s, %s, %L::date)', rid1, r_y1430, dS));
    perform pg_temp.ck(v2 ->> 'ok' = 'false' and v2 ->> 'error_code' = pg_temp.rowof(rows, rid1) ->> 'change_product_block', 'C6: esikatselun virhekoodi = kelpoisuuden syy (' || rid1 || ')');
  end loop;
  select (test.res(tok1)).id into rid1;
  v2 := pg_temp.as_user(u_adm, format('booking.admin_change_product_preview(%s, %s, %L::date)', rid1, r_y1430, dS));
  perform pg_temp.ck(v2 ->> 'ok' = 'true', 'C7: sallitulle riville esikatselu onnistuu: ' || coalesce(v2::text, ''));
  -- vahvistamaton / peruttu ei ole kelpoinen
  update booking.reservations set status = 'cancelled', cancelled_at = now() where id = rid5;
  v := pg_temp.as_user(u_stf, format('booking.admin_day_row_actions(%L::date)', dS));
  perform pg_temp.ck(pg_temp.rowof(v, rid5) is null, 'C8: peruttu varaus ei näy pikatoimintolistassa');
  update booking.reservations set status = 'confirmed', cancelled_at = null where id = rid5;

  -- ===== D: esikatselu: hinta = toteutuksen hinta; vain luku =====
  select md5(string_agg(to_jsonb(x)::text, '|' order by x.id)) into t0 from (select r.*, 0 as z from booking.reservations r where r.id in (rid1, rid4)) x;
  v2 := pg_temp.as_user(u_adm, format('booking.admin_change_product_preview(%s, %s, %L::date)', rid1, r_y1430, dS));
  v3 := pg_temp.as_user(u_adm, format('booking.admin_change_product_preview(%s, %s, %L::date)', rid1, r_h14, dS));
  select md5(string_agg(to_jsonb(x)::text, '|' order by x.id)) into t1 from (select r.*, 0 as z from booking.reservations r where r.id in (rid1, rid4)) x;
  perform pg_temp.ck(t0 = t1, 'D1: esikatselu ei muuta varauksia');
  perform pg_temp.ck(v3 ->> 'ok' = 'false' and v3 ->> 'error_code' = 'same_product', 'D2: sama tuote → same_product (käytä Siirrä)');
  perform pg_temp.ck(pg_temp.as_user(u_adm, format('booking.admin_change_product_preview(%s, %s, %L::date)', rid1, r_men, dS)) ->> 'error_code' in ('slot_invalid', 'no_session'), 'D3: väärä viikonpäivä → slot_invalid');
  perform pg_temp.ck(pg_temp.as_user(u_adm, format('booking.admin_change_product_preview(%s, null, null)', rid1)) ->> 'error_code' = 'invalid_change', 'D4: ilman kohdetta invalid_change');
  perform pg_temp.ck(pg_temp.as_user(u_adm, 'booking.admin_change_product_preview(99999999, 1, current_date + 7)') ->> 'error_code' = 'not_found', 'D5: tuntematon varaus → not_found');
  perform pg_temp.ck((v2 -> 'quote' -> 'new' ->> 'product_id')::bigint = (select product_id from booking.schedule_rules where id = r_y1430), 'D6: esikatselun uusi tuote = kohdesäännön tuote');
  perform pg_temp.ck((v2 -> 'quote' ->> 'new_total')::numeric = (v2 -> 'quote' ->> 'old_total')::numeric + (v2 -> 'quote' ->> 'diff')::numeric, 'D7: new_total = old_total + diff');
  total0 := (v2 -> 'quote' ->> 'new_total')::numeric; item0 := (v2 -> 'quote' -> 'new' ->> 'item_total')::numeric;

  -- ===== E: oletuksilla ei viestejä, linkkejä eikä hyvityksiä =====
  select count(*) into mails0 from booking.email_outbox; select count(*) into pays0 from booking.payments;
  select count(*) into refs0 from booking.audit_log where action like '%REFUND%';
  v := pg_temp.as_user(u_stf, format('booking.admin_change_product(%s, %s, %L::date, ''Asiakas halusi vaihtaa'')', rid1, r_y1430, dS));
  perform pg_temp.ck(v ->> 'ok' = 'true', 'E1: staff vaihtaa tuotteen: ' || coalesce(v::text, ''));
  perform pg_temp.ck((test.res(tok1)).product_id = (select product_id from booking.schedule_rules where id = r_y1430) and (test.res(tok1)).rule_id = r_y1430, 'E2: varaus on uudella tuotteella ja säännöllä');
  perform pg_temp.ck((test.ord(tok1)).total_gross = total0 and (test.item(tok1)).line_total_gross = item0, 'E3: toteutuksen hinta = esikatselun hinta (tilaus ja rivi)');
  perform pg_temp.ck((select count(*) from booking.email_outbox) = mails0, 'E4: oletuksilla ei yhtään viestiä jonoon');
  perform pg_temp.ck((select count(*) from booking.payments) = pays0, 'E5: oletuksilla ei uutta maksua eikä maksulinkkiä');
  perform pg_temp.ck((select count(*) from booking.audit_log where action like '%REFUND%') = refs0, 'E6: oletuksilla ei hyvitystä');
  perform pg_temp.ck(coalesce((v ->> 'notified')::boolean, false) = false and coalesce((v ->> 'refunded_total')::numeric, 0) = 0, 'E7: vastaus: ei viestiä, ei hyvitystä');
  select internal_note into note from booking.orders where id = (test.res(tok1)).order_id;
  perform pg_temp.ck(note like '%henkilökunta: t369-staff@example.test%' and note like '%Asiakas halusi vaihtaa%', 'E8: sisäinen muistiinpano: tekijä ja syy');
  perform pg_temp.ck(exists (select 1 from booking.audit_log where action = 'ADMIN_CHANGE_PRODUCT' and row_pk = rid1::text and actor = u_stf)
                 and exists (select 1 from booking.audit_log where action = 'SVC_CHANGE_PRODUCT' and row_pk = rid1::text), 'E9: audit: ADMIN_CHANGE_PRODUCT (tekijä) + SVC_CHANGE_PRODUCT');
  v2 := pg_temp.as_user(u_stf, format('booking.admin_day_row_actions(%L::date)', dS));
  perform pg_temp.ck(pg_temp.rowof(v2, rid1) ->> 'change_product' = 'true', 'E10: vaihdettu varaus on yhä kelpoinen (uusi tuote)');

  -- ===== F: rahaliike ja viestit vain nimetyillä valinnoilla =====
  select md5(string_agg(to_jsonb(x)::text, '|' order by x.id)) into t0 from (select r.*, 0 as z from booking.reservations r where r.id = rid4) x;
  v := pg_temp.as_user(u_stf, format('booking.admin_change_product(%s, %s, %L::date, ''x'', false, true)', rid4, r_y1430, dS));
  perform pg_temp.ck(v ->> 'err' is not null and v ->> 'msg' ilike '%payments.refund%', 'F1: hyvitys ilman payments.refund hylätään (staff)');
  v := pg_temp.as_user(u_adm, format('booking.admin_change_product(%s, %s, %L::date, ''x'', false, true)', rid4, r_y1430, dS));
  perform pg_temp.ck(v ->> 'err' is not null and v ->> 'msg' ilike '%Osahyvitys ei ole käytössä%', 'F2: hyvitys kun lippu partial_refunds_enabled pois → hylätään: ' || coalesce(v::text, ''));
  select md5(string_agg(to_jsonb(x)::text, '|' order by x.id)) into t1 from (select r.*, 0 as z from booking.reservations r where r.id = rid4) x;
  perform pg_temp.ck(t0 = t1, 'F3: hylätty hyvityspyyntö ei muuttanut varausta (atominen)');
  v := pg_temp.as_user(u_adm, format('booking.admin_change_product(%s, %s, %L::date, ''   '')', rid4, r_y1430, dS));
  perform pg_temp.ck(v ->> 'code' = 'note_required' or v ->> 'msg' ilike '%Anna syy%', 'F4: syy vaaditaan');
  v := pg_temp.as_user(u_adm, format('booking.admin_change_product(%s, %s, %L::date, %L)', rid4, r_y1430, dS, repeat('x', 301)));
  perform pg_temp.ck(v ->> 'msg' ilike '%300%', 'F5: syy enintään 300 merkkiä');
  -- maksulinkki: staff saa luoda (payments.manage) vain pyydettäessä; viestiä ei jonoon
  select count(*) into mails0 from booking.email_outbox; select count(*) into pays0 from booking.payments;
  v := pg_temp.as_user(u_stf, format('booking.admin_change_product(%s, %s, %L::date, ''Lisämaksu'', true)', rid4, r_y1430, dS));
  perform pg_temp.ck(v ->> 'ok' = 'true', 'F6: linkkipyyntö onnistuu: ' || left(coalesce(v::text, ''), 160));
  perform pg_temp.ck(v -> 'payment' is not null and v ->> 'payment' is not null and (select count(*) from booking.payments) = pays0 + 1, 'F6b: p_create_link=true → yksi maksulinkki luotu: ' || coalesce(v ->> 'payment', '-'));
  perform pg_temp.ck(coalesce((v ->> 'payment_link_email_queued')::boolean, false) = false and (select count(*) from booking.email_outbox) = mails0, 'F7: maksulinkki luotu mutta sähköpostia ei jonoon (notify pois)');
  -- asiakasviesti vain p_notify = true: rivi jonoon (ei lähetystä; testikannassa ei lähetystyötä)
  select count(*) into mails0 from booking.email_outbox;
  v := pg_temp.as_user(u_adm, format('booking.admin_change_product(%s, %s, %L::date, ''Viesti asiakkaalle'', false, false, null, true)', rid5, r_y1430, dS));
  perform pg_temp.ck(v ->> 'ok' = 'true', 'F8: vaihto p_notify=true onnistuu: ' || left(coalesce(v::text, ''), 160));
  perform pg_temp.ck((select count(*) from booking.email_outbox) = mails0 + 1 and exists (select 1 from booking.email_outbox where kind = 'order_change' and order_id = (test.res(tok5)).order_id and status = 'pending'), 'F9: p_notify=true → yksi order_change-rivi jonoon (ei lähetetty)');

  -- ===== H: hyvitys vain nimetyllä valinnalla (lippu päällä, kirjattu korttimaksu, ei maksupalvelua) =====
  update booking.settings set value = 'true'::jsonb where key = 'partial_refunds_enabled';
  v := pg_temp.as_user(u_stf, format('booking.admin_record_payment(%s, ''card_terminal'', %s)', (test.res(tok1)).order_id, (test.ord(tok1)).total_gross));
  perform pg_temp.ck(v ->> 'ok' = 'true', 'H0: korttimaksu kirjattu: ' || left(coalesce(v::text, ''), 120));
  v := pg_temp.as_user(u_adm, format('booking.admin_change_product_preview(%s, %s, %L::date)', rid1, r_h14, dS));
  perform pg_temp.ck((v -> 'quote' ->> 'overpaid_after')::numeric > 0 and (v -> 'quote' ->> 'refundable_after')::numeric > 0, 'H1: esikatselu näyttää ylimaksun ja hyvitettävän: ' || left(coalesce(v::text, ''), 200));
  select count(*) into refs0 from booking.refunds; select count(*) into mails0 from booking.email_outbox where status <> 'skipped';
  v2 := pg_temp.as_user(u_stf, format('booking.admin_change_product(%s, %s, %L::date, ''Takaisin'', false, true)', rid1, r_h14, dS));
  perform pg_temp.ck(v2 ->> 'err' is not null and (test.res(tok1)).rule_id = r_y1430 and (select count(*) from booking.refunds) = refs0, 'H2: staff ei voi hyvittää (ei payments.refund), varaus ja hyvitykset ennallaan');
  v2 := pg_temp.as_user(u_adm, format('booking.admin_change_product(%s, %s, %L::date, ''Takaisin'')', rid1, r_h14, dS));
  perform pg_temp.ck(v2 ->> 'ok' = 'true' and coalesce((v2 ->> 'refunded_total')::numeric, 0) = 0 and (select count(*) from booking.refunds) = refs0 and (select count(*) from booking.email_outbox where status <> 'skipped') = mails0,
                     'H3: ilman p_refund_overpaid ylimaksu ei hyvity eikä viestiä lähde: ' || left(coalesce(v2::text, ''), 200));
  v2 := pg_temp.as_user(u_adm, format('booking.admin_change_product(%s, %s, %L::date, ''Taas vaihto'')', rid1, r_y1430, dS));
  v := pg_temp.as_user(u_adm, format('booking.admin_change_product(%s, %s, %L::date, ''Takaisin hyvityksellä'', false, true, ''Tuotteen vaihto'')', rid1, r_h14, dS));
  perform pg_temp.ck(v ->> 'ok' = 'true' and (v ->> 'refunded_total')::numeric > 0 and (select count(*) from booking.refunds) > refs0, 'H4: p_refund_overpaid=true (admin, lippu päällä) → hyvitys kirjattu: ' || left(coalesce(v::text, ''), 240));
  perform pg_temp.ck((select count(*) from booking.email_outbox where status <> 'skipped') = mails0 and coalesce((v ->> 'notified')::boolean, false) = false, 'H5: hyvitys ilman p_notify → ei lähtevää asiakasviestiä jonossa (vain status skipped -rivi)');

  -- ===== G: sulkudata ja Tapion polku ennallaan =====
  select md5(coalesce(string_agg(to_jsonb(b)::text, '|' order by b.id), '-')) into cl1 from booking.space_blocks b;
  perform pg_temp.ck(cl0 = cl1, 'G1: space_blocks ennallaan koko testin ajan');
  perform pg_temp.ck(public.shift_offer_ensure_closure('hoidot', dS + 20, 'Tarjousmoottori', true) ->> 'action' = 'would_close', 'G2: Tapion shift_offer_ensure_closure (kuiva-ajo) toimii ennallaan');
  perform pg_temp.ck(not exists (select 1 from booking.closure_events), 'G3: closure_events ennallaan (tyhjä)');
end $t$;

select case when ok then 'ok' else 'NOT OK' end || ' - ' || label from t369_r;
select 'SUMMARY|' || count(*) filter (where ok) || ' ok / ' || count(*) filter (where not ok) || ' errors' from t369_r;
rollback;
