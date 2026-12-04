-- booking_375: svc_johku_move_booking – Johku-tuodun maksetun tilauksen varauksen siirto + hintaeron perintä erillisellä natiivitilauksella
-- (Joonas 4.12.2026 Asiakaspalvelun chatissa: "Siirrä ja peri 12 € erotus", tilaus 13930).
-- Malli B: olemassa oleviin funktioihin ei kosketa.
--  * Varaus siirretään Johku-tilauksella (kapasiteetti: samat reservations-triggerit kuin _change_booking_core/_change_product_apply).
--    Johku-tilauksen rivit, summa ja payment_status pysyvät ennallaan (Johku-kirjanpito ei muutu).
--  * Johkussa maksettu summa kirjataan payments-riviksi (provider manual, method other, external_source johku, paid_at = Johkun maksupäivä):
--    _acct_excluded on tosi → ei kuittia, ei accounting_outboxia, ei raportti-/kassatuloa; method ei ole kumppanimaksutapa → ei lahjakorttiraporttiin.
--  * Hintaero: uusi natiivi tilaus (status pending → ei orders_confirmed-viestiä ennen maksua), custom-rivi, ALV varauksen tuotteelta,
--    maksulinkki _create_link_payment-funktiolla, ei linkkiviestiä. Maksun jälkeen olemassa oleva polku (payment_mark_paid) merkitsee tilauksen
--    paid + confirmed, kuitti ja kirjanpito normaalisti.
--  * Idempotentti: Johku-tilauksen external_meta.johku_move; toinen samanlainen kutsu palauttaa saman tuloksen, eri parametrit → already_moved.

-- Numero 375 varattu PR:ää tehdessä; ajettu: DEV 20261204114956, PROD 20261204115209.
-- Rollback: rollbacks/20261204115209_booking_375_ROLLBACK.sql

create or replace function booking.svc_johku_move_booking(
  p_order_no bigint,
  p_reservation_id bigint,
  p_rule_id bigint,
  p_date date,
  p_note text,
  p_actor text,
  p_expected_total numeric default null,
  p_expires_days integer default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text; v_note text;
  o booking.orders; res booking.reservations; v_old booking.reservations; it booking.order_items; rs record; pr record;
  v_jm jsonb; v_prev jsonb; v_johku_amt numeric; v_johku_paid_at timestamptz; v_method text;
  v_other numeric; v_new_total numeric; v_diff numeric; v_vat numeric; v_prod_name text; v_rule_label text;
  v_jpay bigint; v_dorder booking.orders; v_ditem bigint; v_link jsonb; v_pay jsonb; v_pid bigint;
  v_base text; v_url text; v_exp int; v_code text; v_msg text; v_idem boolean := false; v_out jsonb;
begin
  v_actor := booking._svc_bot_args(p_note, p_actor);
  v_note := btrim(p_note);
  if p_order_no is null then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  if p_reservation_id is null then perform booking._err('no_reservation', 'Anna varauksen id (p_reservation_id)'); end if;
  if p_rule_id is null or p_date is null then perform booking._err('invalid_change', 'Anna uusi vuoromalli (p_rule_id) ja päivä (p_date)'); end if;
  if p_expires_days is not null and (p_expires_days < 1 or p_expires_days > 60) then perform booking._err('invalid_param', 'Linkin voimassaolo 1–60 päivää'); end if;

  select * into o from booking.orders where order_no = p_order_no for update;
  if not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  select * into res from booking.reservations x where x.id = p_reservation_id for update;
  if not found or res.order_id is distinct from o.id then perform booking._err('reservation_not_in_order', 'Varaus ei kuulu tälle tilaukselle'); end if;

  -- Idempotenssi
  v_prev := o.external_meta -> 'johku_move';
  if v_prev is not null then
    if (v_prev ->> 'reservation_id')::bigint = res.id and (v_prev ->> 'rule_id')::bigint = p_rule_id and (v_prev ->> 'date')::date = p_date then
      v_idem := true;
    else
      perform booking._err('already_moved', 'Tilaus on jo siirretty tällä toiminnolla (' || coalesce(v_prev ->> 'date', '?') || '): muuta hallinnan kautta');
    end if;
  end if;

  if not v_idem then
    -- Tilauksen validointi
    if o.external_source is distinct from 'johku' then perform booking._err('unsupported', 'Vain Johku-tuodulle tilaukselle (external_source = johku)'); end if;
    if o.status <> 'confirmed' then perform booking._err('not_changeable', 'Vain vahvistettu tilaus'); end if;
    if o.payment_status <> 'paid' then perform booking._err('not_paid', 'Johku-tilaus ei ole maksettu (payment_status ' || o.payment_status || ')'); end if;
    if booking._order_invoice_locked(o.id) then perform booking._err('order_invoiced', 'Tilaus on laskutettu'); end if;
    v_jm := coalesce(o.external_meta -> 'johku', '{}'::jsonb);
    if coalesce(v_jm ->> 'paid', '') <> 'true' then perform booking._err('not_paid', 'Johku-tiedoissa tilaus ei ole maksettu'); end if;
    if coalesce(v_jm ->> 'amount', '') !~ '^\d+(\.\d+)?$' then perform booking._err('unsupported', 'Johku-maksun summa puuttuu'); end if;
    v_johku_amt := (v_jm ->> 'amount')::numeric;
    if round(v_johku_amt, 2) <> round(o.total_gross, 2) or v_johku_amt <= 0 then
      perform booking._err('unsupported', format('Johku-maksu (%s €) ei vastaa tilauksen summaa (%s €)', v_johku_amt, o.total_gross));
    end if;
    if exists (select 1 from booking.payments p where p.order_id = o.id and p.status not in ('cancelled', 'failed')) then
      perform booking._err('unsupported', 'Tilauksella on jo maksurivejä: siirrä hallinnan kautta');
    end if;
    v_johku_paid_at := coalesce(booking._try_ts(v_jm ->> 'paid_at'), o.confirmed_at, o.created_at);

    -- Varauksen validointi
    if res.status <> 'confirmed' or res.hidden_at is not null then perform booking._err('not_changeable', 'Vain vahvistettu (näkyvä) varaus'); end if;
    if res.checkin_at is not null then perform booking._err('already_checked_in', 'Varaus on jo sisäänkirjattu'); end if;
    if res.starts_at <= now() then perform booking._err('not_changeable', 'Alkuperäinen vuoro on jo alkanut'); end if;
    if res.parent_reservation_id is not null or res.annual_card_id is not null or res.product_option_id is not null then
      perform booking._err('unsupported', 'Lisäpalvelu-, vuosikortti- tai tuotevalintavarausta ei siirretä tällä toiminnolla');
    end if;
    if exists (select 1 from booking.reservation_legs l where l.reservation_id = res.id)
       or exists (select 1 from booking.reservations c where c.parent_reservation_id = res.id and c.status in ('pending', 'confirmed'))
       or exists (select 1 from booking.reservations r2 where r2.order_id = o.id and r2.id <> res.id and r2.status in ('pending', 'confirmed')) then
      perform booking._err('unsupported', 'Tilauksella on muita varauksia, legejä tai lisäpalveluja: siirrä hallinnan kautta');
    end if;
    select * into it from booking.order_items where id = res.order_item_id;
    if it.id is null or it.kind <> 'reservation' then perform booking._err('unsupported', 'Varauksella ei ole omaa varausriviä'); end if;
    if exists (select 1 from booking.order_items i where i.order_id = o.id and (i.parent_item_id = it.id or i.kind = 'addon')) then
      perform booking._err('unsupported', 'Tilauksella on lisäpalvelurivejä: siirrä hallinnan kautta');
    end if;

    -- Kohdevuoro ja hinta (sama logiikka kuin _change_booking_core / _change_product_quote)
    begin
      select * into rs from booking._resolve_session(p_rule_id, p_date, res.persons, false);
    exception when sqlstate 'BK001' then
      get stacked diagnostics v_code = pg_exception_detail, v_msg = message_text;
      if v_code in ('no_session', 'not_bookable', 'product_inactive', 'rule_not_found', 'sale_closed') then perform booking._err('slot_invalid', v_msg); end if;
      raise;
    end;
    if rs.o_starts_at <= now() then perform booking._err('not_in_future', 'Uuden vuoron pitää alkaa tulevaisuudessa'); end if;
    if rs.o_product_id is distinct from res.product_id then
      perform booking._err('product_mismatch', 'Varauksen voi siirtää vain saman tuotteen toiseen vuoroon');
    end if;
    select * into pr from booking._rule_price(rs.o_rule_id, res.persons);
    select coalesce(sum(i.line_total_gross), 0) into v_other from booking.order_items i where i.order_id = o.id and i.id <> it.id;
    v_new_total := v_other + pr.total;
    if p_expected_total is not null and round(p_expected_total, 2) <> round(v_new_total, 2) then
      perform booking._err('price_mismatch', format('Uuden vuoron hinta on %s € (odotettu %s €)', v_new_total, p_expected_total));
    end if;
    v_diff := round(v_new_total - o.total_gross, 2);
    if v_diff < 0 then perform booking._err('unsupported', format('Uusi hinta (%s €) on pienempi kuin maksettu (%s €): hyvitystä ei tehdä tällä toiminnolla', v_new_total, o.total_gross)); end if;
    select p.vat_rate, p.name into v_vat, v_prod_name from kb.products p where p.id = rs.o_product_id;
    if v_diff > 0 and (v_vat is null or not booking._vat_active(v_vat)) then perform booking._err('invalid_vat', 'Tuotteen ALV-kanta puuttuu tai ei ole sallittu'); end if;
    select label into v_rule_label from booking.schedule_rules where id = rs.o_rule_id;

    -- 1) Siirto (kapasiteetti, sulut ja päällekkäisyys: reservations_validate / _session_override_guard)
    v_old := res;
    perform booking._clear_staff_overrides();
    perform set_config('booking.svc_overbook', 'off', true);
    perform booking._svc_ctx_begin();
    begin
      update booking.reservations set
        rule_id = rs.o_rule_id, space_id = rs.o_space_id, mode = rs.o_mode,
        starts_at = rs.o_starts_at, ends_at = rs.o_ends_at, pool_ids = rs.o_pool_ids,
        claim_offset_min = 0, claim_minutes = null, off_schedule = false, off_schedule_by = null
       where id = res.id returning * into res;
    exception when sqlstate 'BK001' then
      get stacked diagnostics v_code = pg_exception_detail, v_msg = message_text;
      perform booking._svc_ctx_end();
      if v_code in ('private_booked', 'public_shift_booked', 'space_busy', 'capacity_exceeded', 'capacity_full', 'session_closed', 'space_closed') then
        perform booking._err('slot_taken', v_msg);
      end if;
      raise;
    end;
    perform booking._svc_ctx_end();

    -- 2) Johkussa maksettu summa maksuriviksi (kirjanpidon ulkopuolella, _acct_excluded)
    insert into booking.payments(order_id, method, provider, status, amount, currency, paid_at, raw, note, external_source, external_id)
    values (o.id, 'other', 'manual', 'paid', v_johku_amt, o.currency, v_johku_paid_at,
            jsonb_build_object('johku_import', true, 'johku_payment_method', v_jm ->> 'payment_method', 'johku_bill_id', v_jm ->> 'bill_id',
                               'source', 'svc_johku_move_booking'),
            'Johkussa maksettu (' || coalesce(v_jm ->> 'payment_method', '?') || '), kirjattu siirron yhteydessä – ei kirjanpitoon',
            'johku', 'johku-paid:' || o.external_id)
    returning id into v_jpay;

    -- 3) Hintaero erillisellä natiivitilauksella
    if v_diff > 0 then
      insert into booking.orders(customer_id, status, payment_status, total_gross, currency, source_channel, locale, customer_kind, external_meta, internal_note)
      values (o.customer_id, 'pending', 'unpaid', 0, o.currency, 'admin', o.locale, o.customer_kind,
              jsonb_build_object('related_order', jsonb_build_object('order_id', o.id, 'order_no', o.order_no, 'reservation_id', res.id,
                                 'kind', 'johku_move_difference')),
              to_char(now() at time zone booking._tz(), 'YYYY-MM-DD HH24:MI') || ' ' || v_actor || ': hintaero tilauksen ' || o.order_no
                || ' (Johku) varauksen ' || res.id || ' siirrosta. Syy: ' || v_note)
      returning * into v_dorder;
      insert into booking.order_items(order_id, product_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate, price_breakdown)
      values (v_dorder.id, null,
              left(coalesce(v_prod_name, 'Vuoro') || ' – hintaero (siirto ' || to_char(rs.o_starts_at at time zone booking._tz(), 'DD.MM.YYYY HH24:MI')
                   || ', tilaus ' || o.order_no || ')', 200),
              'custom', 1, v_diff, v_diff, v_vat,
              jsonb_build_object('custom', true, 'source', 'svc_johku_move_booking', 'related_order_no', o.order_no, 'reservation_id', res.id,
                                 'rule_id', rs.o_rule_id, 'new_item_total', pr.total, 'old_total', o.total_gross, 'product_id', rs.o_product_id))
      returning id into v_ditem;
      update booking.orders set total_gross = v_diff where id = v_dorder.id;
      v_exp := coalesce(p_expires_days, least(greatest(((rs.o_starts_at at time zone booking._tz())::date - (now() at time zone booking._tz())::date) - 1, 1), 60));
      v_pay := booking._create_link_payment(v_dorder.id, v_exp, 'Hintaero: tilauksen ' || o.order_no || ' varauksen siirto');
      v_pid := (v_pay ->> 'payment_id')::bigint;
    end if;

    -- 4) Linkitys, muistiinpanot ja audit
    update booking.orders
       set external_meta = coalesce(external_meta, '{}'::jsonb) || jsonb_build_object('johku_move', jsonb_build_object(
             'reservation_id', res.id, 'rule_id', rs.o_rule_id, 'date', p_date, 'from_starts_at', v_old.starts_at, 'to_starts_at', res.starts_at,
             'old_total', o.total_gross, 'new_total', v_new_total, 'diff', v_diff, 'johku_payment_id', v_jpay,
             'difference_order_id', v_dorder.id, 'difference_order_no', v_dorder.order_no, 'difference_payment_id', v_pid,
             'by', v_actor, 'at', now()))
     where id = o.id;
    perform booking._svc_bot_note(o.id, v_actor, 'varaus ' || res.id || ' siirretty '
      || to_char(v_old.starts_at at time zone booking._tz(), 'DD.MM.YYYY HH24:MI') || ' → ' || to_char(res.starts_at at time zone booking._tz(), 'DD.MM.YYYY HH24:MI')
      || ' (sääntö ' || rs.o_rule_id || ', ' || pr.total || ' €). Johku-maksu ' || v_johku_amt || ' € kirjattu riviksi ' || v_jpay
      || case when v_diff > 0 then '. Hintaero ' || v_diff || ' € erillisellä tilauksella ' || v_dorder.order_no || ' (maksulinkki, ei lähetetty)' else '' end
      || '. Syy: ' || v_note);
    perform booking._svc_bot_audit('SVC_JOHKU_MOVE_BOOKING', 'reservations', res.id::text,
      jsonb_build_object('order_no', o.order_no, 'reservation', to_jsonb(v_old), 'total', o.total_gross, 'payment_status', o.payment_status),
      jsonb_build_object('order_no', o.order_no, 'by', v_actor, 'note', v_note, 'rule_id', rs.o_rule_id, 'starts_at', res.starts_at, 'ends_at', res.ends_at,
                         'new_total', v_new_total, 'diff', v_diff, 'johku_payment_id', v_jpay, 'johku_amount', v_johku_amt,
                         'difference_order_id', v_dorder.id, 'difference_order_no', v_dorder.order_no, 'difference_payment_id', v_pid,
                         'link_expires_days', v_exp, 'email_queued', false));
    select * into o from booking.orders where id = o.id;
    v_prev := o.external_meta -> 'johku_move';
  end if;

  -- Tulos (myös idempotentille toistolle)
  select * into res from booking.reservations where id = (v_prev ->> 'reservation_id')::bigint;
  select * into v_dorder from booking.orders where id = (v_prev ->> 'difference_order_id')::bigint;
  if v_dorder.id is not null then
    select p.id into v_pid from booking.payments p
     where p.order_id = v_dorder.id and p.status in ('pending', 'paid') and p.provider <> 'manual'
     order by (p.status = 'pending') desc, p.id desc limit 1;
    if v_pid is not null then
      v_link := booking._link_json(v_pid);
      v_base := rtrim(booking._setting('site_base_url', to_jsonb('https://saunotus.fi'::text)) #>> '{}', '/');
      v_url := v_base || (v_link ->> 'link_path');
    end if;
  end if;

  v_out := jsonb_build_object(
    'ok', true, 'idempotent', v_idem, 'order_no', o.order_no, 'reservation_id', res.id,
    'starts_at', res.starts_at, 'ends_at', res.ends_at, 'rule_id', res.rule_id, 'persons', res.persons,
    'old_total', (v_prev ->> 'old_total')::numeric, 'new_total', (v_prev ->> 'new_total')::numeric,
    'johku_payment_id', (v_prev ->> 'johku_payment_id')::bigint,
    'payment_status', o.payment_status, 'balance', booking._order_balance(o.id),
    'difference_order_no', v_dorder.order_no, 'difference_order_id', v_dorder.id,
    'difference_payment_status', v_dorder.payment_status,
    'amount', coalesce((v_link ->> 'amount')::numeric, (v_prev ->> 'diff')::numeric),
    'payment_id', v_pid, 'link_url', v_url, 'expires_at', v_link -> 'expires_at',
    'link_status', (select p.status from booking.payments p where p.id = v_pid),
    'email_queued', false);
  return v_out;
end
$$;

revoke all on function booking.svc_johku_move_booking(bigint, bigint, bigint, date, text, text, numeric, integer) from public, anon, authenticated;
grant execute on function booking.svc_johku_move_booking(bigint, bigint, bigint, date, text, text, numeric, integer) to service_role;
comment on function booking.svc_johku_move_booking(bigint, bigint, bigint, date, text, text, numeric, integer) is
  'booking_375: Johku-tuodun maksetun tilauksen varauksen siirto; Johku-maksu kirjanpidon ulkopuoliseksi riviksi; hintaero erillisellä natiivitilauksella + maksulinkki (ei sähköpostia). Idempotentti (external_meta.johku_move). Vain service_role.';
