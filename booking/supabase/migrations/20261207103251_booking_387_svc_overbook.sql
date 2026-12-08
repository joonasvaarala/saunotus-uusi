-- booking_387_svc_overbook: svc_add_person_to_booking sai p_allow_overbook (viimeisenä, default false). svc_create_booking sisältää sen jo (booking_244).
-- Ohittaa vain kapasiteettitarkistuksen (persons_max / capacity_exceeded / capacity_full); p_note ja p_actor vaaditaan aina.
-- Audit: SVC_OVERBOOK (booking.audit_log) + STAFF_OVERRIDE-trigger (reservations.overbooked).
-- Numero 387 varattu PR:ää tehdessä; ajettu: DEV 20261207103224, PROD 20261207103251.
-- Rollback: rollbacks/20261207103251_booking_387_ROLLBACK.sql
DROP FUNCTION IF EXISTS booking.svc_add_person_to_booking(bigint, integer, text, text, text, bigint, boolean, integer);
DROP FUNCTION IF EXISTS booking.svc_add_person_to_booking(bigint, integer, text, text, text, bigint, boolean, integer, boolean);

CREATE FUNCTION booking.svc_add_person_to_booking(p_order_no bigint, p_add_count integer, p_note text, p_actor text, p_idempotency_key text DEFAULT NULL::text, p_reservation_id bigint DEFAULT NULL::bigint, p_preview boolean DEFAULT true, p_expires_days integer DEFAULT NULL::integer, p_allow_overbook boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor text; v_note text; v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), ''); v_preview boolean := coalesce(p_preview, true);
  o booking.orders; res booking.reservations; it booking.order_items; rl booking.schedule_rules; rs record;
  v_n int; v_cat text; v_prev jsonb; v_old_persons int; v_new_persons int;
  v_unit numeric; v_full numeric; v_disc numeric; v_add numeric; v_vat numeric; v_prod_name text;
  v_is_johku boolean; v_days int; v_exp int;
  v_code text; v_msg text; v_mail0 bigint; v_mail1 bigint;
  v_dorder booking.orders; v_ditem bigint; v_pay jsonb; v_pid bigint; v_link jsonb; v_url text; v_base text;
  v_out jsonb; v_dry boolean := false; v_target bigint;
  v_ob boolean := coalesce(p_allow_overbook, false); v_caps jsonb := '[]'::jsonb; v_exceeded boolean := false;
  v_pool bigint; v_capv integer; v_peak integer; v_sess_cap integer; v_pc_max integer;
begin
  v_actor := booking._svc_bot_args(p_note, p_actor);
  v_note := btrim(p_note);
  if p_order_no is null then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  if p_add_count is null or p_add_count < 1 or p_add_count > 20 then perform booking._err('invalid_persons', 'Lisättävien henkilöiden määrä on 1–20'); end if;
  if p_expires_days is not null and (p_expires_days < 1 or p_expires_days > 60) then perform booking._err('invalid_param', 'Linkin voimassaolo 1–60 päivää'); end if;
  if v_key is not null and char_length(v_key) > 100 then perform booking._err('invalid_param', 'Idempotenssiavain enintään 100 merkkiä'); end if;
  if not v_preview and v_key is null then perform booking._err('key_required', 'Anna idempotenssiavain (p_idempotency_key), kun p_preview = false'); end if;

  select * into o from booking.orders where order_no = p_order_no for update;
  if not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;

  -- Idempotenssi: sama avain + samat parametrit palauttaa saman tuloksen
  if v_key is not null then v_prev := o.external_meta -> 'add_person_keys' -> v_key; end if;
  if v_prev is not null then
    if (v_prev ->> 'add_count')::int = p_add_count and (p_reservation_id is null or (v_prev ->> 'reservation_id')::bigint = p_reservation_id) then
      v_pid := nullif(v_prev ->> 'payment_id', '')::bigint;
      if v_pid is not null then
        v_link := booking._link_json(v_pid);
        v_base := rtrim(booking._setting('site_base_url', to_jsonb('https://saunotus.fi'::text)) #>> '{}', '/');
        v_url := v_base || (v_link ->> 'link_path');
      end if;
      return jsonb_build_object('overbooked', false, 'allow_overbook', false) || v_prev || jsonb_build_object('ok', true, 'idempotent', true, 'preview', false, 'link_url', v_url,
               'link_status', (select p.status from booking.payments p where p.id = v_pid),
               'expires_at', v_link -> 'expires_at', 'email_queued', false,
               'balance', booking._order_balance(coalesce(nullif(v_prev ->> 'difference_order_id', '')::bigint, o.id)));
    end if;
    perform booking._err('idempotency_conflict', 'Idempotenssiavain on jo käytetty eri parametreilla');
  end if;

  -- Tilaus
  if o.external_source is not null and o.external_source is distinct from 'johku' then perform booking._err('unsupported', 'Tilaus on tuotu muusta lähteestä: hoida hallinnan kautta'); end if;
  v_is_johku := coalesce(o.external_source = 'johku', false);
  if o.status <> 'confirmed' then perform booking._err('not_changeable', 'Vain vahvistettuun tilaukseen voi lisätä henkilön (tila ' || o.status || ')'); end if;
  -- avoin maksulinkki ensin, jotta virhekoodi on täsmällinen (avoin linkki jättää tilauksen myös tilaan partially_paid)
  if not v_is_johku and exists (select 1 from booking.payments p where p.order_id = o.id and p.status = 'pending' and p.provider <> 'manual' and (p.link_expires_at is null or p.link_expires_at > now())) then
    perform booking._err('open_link_exists', 'Tilauksella on jo avoin maksulinkki: hoida hallinnan kautta');
  end if;
  if o.payment_status <> 'paid' then perform booking._err('not_paid', 'Tilaus ei ole täysin maksettu (payment_status ' || o.payment_status || '): hoida hallinnan kautta'); end if;
  if booking._order_invoice_locked(o.id) then perform booking._err('order_invoiced', 'Tilaus on laskutettu: rivejä ja maksuja ei voi muuttaa'); end if;

  if v_is_johku then
    if coalesce(o.external_meta #>> '{johku,paid}', '') <> 'true' then perform booking._err('not_paid', 'Johku-tiedoissa tilaus ei ole maksettu'); end if;
    if exists (select 1 from booking.orders d
                where d.external_meta #>> '{related_order,order_id}' = o.id::text and d.external_meta #>> '{related_order,kind}' = 'add_person_difference'
                  and d.status = 'pending' and d.payment_status <> 'paid') then
      perform booking._err('open_difference_order', 'Edellinen lisähenkilön erotustilaus on vielä maksamatta');
    end if;
  else
    if exists (select 1 from booking.payments p where p.order_id = o.id and p.status in ('paid', 'partially_refunded', 'refunded') and p.method like 'partner\_voucher%') then
      perform booking._err('partner_voucher_order', 'Kumppanikoodilla maksettu tilaus: hoida hallinnan kautta');
    end if;
    if exists (select 1 from booking.payments p where p.order_id = o.id and coalesce(p.refunded_amount, 0) > 0) then perform booking._err('has_refunds', 'Tilauksella on hyvityksiä: hoida hallinnan kautta'); end if;
    if coalesce((booking._order_balance(o.id) ->> 'unpaid')::numeric, 0) > 0.004 then perform booking._err('not_paid', 'Tilauksella on maksamatonta saldoa'); end if;
  end if;

  -- Varaus
  if p_reservation_id is null then
    select count(*), min(r.id) into v_n, v_target from booking.reservations r
     where r.order_id = o.id and booking._res_active(r.status, r.hold_expires_at) and r.parent_reservation_id is null;
    if v_n <> 1 then perform booking._err('no_reservation', 'Anna varauksen id (p_reservation_id)'); end if;
  else
    v_target := p_reservation_id;
  end if;
  select * into res from booking.reservations x where x.id = v_target for update;
  if not found or res.order_id is distinct from o.id then perform booking._err('reservation_not_in_order', 'Varaus ei kuulu tälle tilaukselle'); end if;
  if res.status <> 'confirmed' or res.hidden_at is not null then perform booking._err('not_changeable', 'Vain vahvistettu (näkyvä) varaus'); end if;
  if res.starts_at <= now() then perform booking._err('session_started', 'Vuoro on jo alkanut tai mennyt'); end if;
  if res.checkin_at is not null then perform booking._err('already_checked_in', 'Varaus on jo sisäänkirjattu'); end if;
  if res.annual_card_id is not null then perform booking._err('annual_card', 'Vuosikorttivarausta ei käsitellä tällä toiminnolla'); end if;
  if res.parent_reservation_id is not null or res.product_option_id is not null or res.rule_id is null then
    perform booking._err('unsupported', 'Lisäpalvelu-, tuotevalinta- tai sääntöön sitomaton varaus: hoida hallinnan kautta');
  end if;
  if exists (select 1 from booking.reservation_legs l where l.reservation_id = res.id)
     or exists (select 1 from booking.reservations c where c.parent_reservation_id = res.id and c.status in ('pending', 'confirmed')) then
    perform booking._err('unsupported', 'Varauksella on legejä tai lisäpalveluvarauksia: hoida hallinnan kautta');
  end if;
  select * into rl from booking.schedule_rules where id = res.rule_id;
  if not found then perform booking._err('unsupported', 'Vuoromallia ei löydy'); end if;
  select p.category, p.vat_rate, p.name into v_cat, v_vat, v_prod_name from kb.products p where p.id = res.product_id;
  if v_cat is distinct from 'public_sauna' or rl.kind <> 'regular' or rl.mode <> 'shared' then
    perform booking._err('product_out_of_scope', 'Vain yleisen saunavuoron varaukseen (ei yksityis-, tapahtuma-, hoito-, koulutus- eikä rituaalivarauksia)');
  end if;
  if rl.price_mode <> 'per_person' then perform booking._err('price_mode_unsupported', 'Vuoron hinta ei ole henkilökohtainen (' || rl.price_mode || '): hoida hallinnan kautta'); end if;

  -- Hinta: tehollinen henkilöhinta alkuperäiseltä riviltä
  select * into it from booking.order_items where id = res.order_item_id and order_id = o.id;
  if not found or it.kind <> 'reservation' or it.quantity <> 1 then perform booking._err('unsupported', 'Varauksella ei ole yksinkertaista varausriviä'); end if;
  if it.discount_code_id is not null then perform booking._err('discount_code', 'Rivillä on alennuskoodi: hoida hallinnan kautta'); end if;
  if res.persons < 1 or it.line_total_gross <= 0 then perform booking._err('price_not_uniform', 'Rivin hinta on 0 € tai henkilömäärä virheellinen: hoida hallinnan kautta'); end if;
  v_unit := round(it.line_total_gross / res.persons, 2);
  v_full := round(it.unit_price_gross / res.persons, 2);
  v_disc := round(coalesce(it.discount_amount, 0) / res.persons, 2);
  if v_unit * res.persons <> it.line_total_gross or v_full * res.persons <> it.unit_price_gross or v_disc * res.persons <> coalesce(it.discount_amount, 0)
     or it.unit_price_gross - coalesce(it.discount_amount, 0) <> it.line_total_gross or v_full - v_disc <> v_unit then
    perform booking._err('price_not_uniform', 'Rivin summa ei jakaudu tasan henkilöille: hoida hallinnan kautta');
  end if;
  v_add := v_unit * p_add_count;
  if v_is_johku and (v_vat is null or not booking._vat_active(v_vat)) then perform booking._err('invalid_vat', 'Tuotteen ALV-kanta puuttuu tai ei ole sallittu'); end if;

  -- Kapasiteetti: ylibuukkaus vain, kun p_allow_overbook = true (booking_387); muita tarkistuksia (sulut, tila, maksu, hinnoittelu) ei ohiteta
  v_old_persons := res.persons; v_new_persons := res.persons + p_add_count;
  perform booking._clear_staff_overrides();
  perform set_config('booking.svc_overbook', 'off', true);
  -- ylibuukkaus ohittaa vain kapasiteetin: suljettu vuoro (session_overrides.closed) ei ohitu, vaikka _session_override_guard muuten päästäisi ylibuukkauksen läpi
  if v_ob and exists (select 1 from booking.session_overrides so where so.rule_id = rl.id and so.closed
                       and so.session_date = (res.starts_at at time zone booking._tz())::date) then
    perform booking._err('session_closed', 'Vuoro on suljettu tältä päivältä (ylibuukkaus ohittaa vain kapasiteetin)');
  end if;
  if v_ob then
    perform set_config('booking.allow_overbook', 'on', true);
    perform set_config('booking.svc_overbook', 'on', true);
  end if;
  begin
    select * into rs from booking._resolve_session(rl.id, null, v_new_persons, false, res.starts_at, res.ends_at, true);
  exception when sqlstate 'BK001' then
    get stacked diagnostics v_code = pg_exception_detail, v_msg = message_text;
    if v_code in ('persons_max', 'persons_min') then perform booking._err('no_capacity', v_msg); end if;
    raise;
  end;
  if v_ob then
    -- kapasiteetti ennen/jälkeen audit-lokia varten
    foreach v_pool in array coalesce(rs.o_pool_ids, '{}'::bigint[]) loop
      select r2.capacity into v_capv from booking.resources r2 where r2.id = v_pool;
      v_peak := booking._pool_peak(v_pool, res.starts_at, res.ends_at, res.id);
      v_caps := v_caps || jsonb_build_array(jsonb_build_object('pool_id', v_pool, 'capacity', v_capv,
                  'booked_before', v_peak + v_old_persons, 'booked_after', v_peak + v_new_persons));
      if v_capv is not null and v_peak + v_new_persons > v_capv then v_exceeded := true; end if;
    end loop;
    select pc.max_persons into v_pc_max from booking.product_config pc where pc.product_id = rl.product_id;
    if (rl.max_persons is not null and v_new_persons > rl.max_persons) or (v_pc_max is not null and v_new_persons > v_pc_max) then v_exceeded := true; end if;
    select so.capacity into v_sess_cap from booking.session_overrides so
     where so.rule_id = rl.id and so.session_date = (res.starts_at at time zone booking._tz())::date;
    if v_sess_cap is not null and booking._session_override_booked(rl.id, res.starts_at, res.id) + v_new_persons > v_sess_cap then v_exceeded := true; end if;
    v_caps := jsonb_build_object('pools', v_caps, 'rule_max_persons', rl.max_persons, 'product_max_persons', v_pc_max,
                                 'session_capacity', v_sess_cap, 'persons_before', v_old_persons, 'persons_after', v_new_persons);
  end if;

  v_days := (res.starts_at at time zone booking._tz())::date - (now() at time zone booking._tz())::date;
  v_exp := least(coalesce(p_expires_days, 60), greatest(v_days - 1, 1));
  select count(*) into v_mail0 from booking.email_outbox;

  -- Kirjoitus (esikatselussa perutaan alitransaktiossa)
  begin
    perform booking._svc_ctx_begin();
    begin
      update booking.reservations set persons = v_new_persons where id = res.id returning * into res;
    exception when sqlstate 'BK001' then
      get stacked diagnostics v_code = pg_exception_detail, v_msg = message_text;
      perform booking._svc_ctx_end();
      if v_code in ('private_booked', 'public_shift_booked', 'space_busy', 'capacity_exceeded', 'capacity_full', 'session_closed', 'space_closed', 'persons_max', 'pool_full', 'pool_capacity') then
        perform booking._err('no_capacity', v_msg);
      end if;
      raise;
    end;
    perform booking._svc_ctx_end();
    perform booking._clear_staff_overrides();
    perform set_config('booking.svc_overbook', 'off', true);

    if not v_is_johku then
      update booking.order_items
         set unit_price_gross = unit_price_gross + v_full * p_add_count,
             discount_amount = coalesce(discount_amount, 0) + v_disc * p_add_count,
             line_total_gross = line_total_gross + v_add,
             price_breakdown = coalesce(price_breakdown, '{}'::jsonb) || jsonb_build_object('persons', v_new_persons,
               'add_person', coalesce(price_breakdown -> 'add_person', '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
                 'n', p_add_count, 'unit', v_unit, 'amount', v_add, 'by', v_actor, 'at', now())))
       where id = it.id;
      update booking.orders set total_gross = coalesce((select sum(line_total_gross) from booking.order_items where order_id = o.id), 0)
       where id = o.id returning * into o;
      perform booking._refresh_order_payment(o.id);
      v_pay := booking._create_link_payment(o.id, v_exp, 'Lisähenkilö: varaus ' || res.id || ' (' || v_old_persons || '→' || v_new_persons || ' hlö)');
      v_pid := (v_pay ->> 'payment_id')::bigint;
    else
      insert into booking.orders(customer_id, status, payment_status, total_gross, currency, source_channel, locale, customer_kind, external_meta, internal_note)
      values (o.customer_id, 'pending', 'unpaid', 0, o.currency, 'admin', o.locale, o.customer_kind,
              jsonb_build_object('related_order', jsonb_build_object('order_id', o.id, 'order_no', o.order_no, 'reservation_id', res.id, 'kind', 'add_person_difference')),
              to_char(now() at time zone booking._tz(), 'YYYY-MM-DD HH24:MI') || ' ' || v_actor || ': lisähenkilö tilauksen ' || o.order_no
                || ' (Johku) varaukseen ' || res.id || ' (' || v_old_persons || '→' || v_new_persons || ' hlö). Syy: ' || v_note)
      returning * into v_dorder;
      insert into booking.order_items(order_id, product_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate, price_breakdown)
      values (v_dorder.id, null,
              left(coalesce(v_prod_name, 'Vuoro') || ' – lisähenkilö (' || p_add_count || ' hlö, ' || to_char(res.starts_at at time zone booking._tz(), 'DD.MM.YYYY HH24:MI')
                   || ', tilaus ' || o.order_no || ')', 200),
              'custom', 1, v_add, v_add, v_vat,
              jsonb_build_object('custom', true, 'source', 'svc_add_person_to_booking', 'related_order_no', o.order_no, 'reservation_id', res.id,
                                 'add_count', p_add_count, 'unit', v_unit, 'product_id', res.product_id))
      returning id into v_ditem;
      update booking.orders set total_gross = v_add where id = v_dorder.id returning * into v_dorder;
      v_pay := booking._create_link_payment(v_dorder.id, v_exp, 'Lisähenkilö: tilauksen ' || o.order_no || ' varaus ' || res.id);
      v_pid := (v_pay ->> 'payment_id')::bigint;
    end if;

    v_out := jsonb_build_object('ok', true, 'order_no', o.order_no, 'reservation_id', res.id, 'path', case when v_is_johku then 'difference_order' else 'same_order' end,
      'persons_old', v_old_persons, 'persons_new', v_new_persons, 'add_count', p_add_count, 'unit_price', v_unit, 'add_amount', v_add,
      'starts_at', res.starts_at, 'ends_at', res.ends_at, 'expires_days', v_exp,
      'payment_id', v_pid, 'amount', (v_pay ->> 'amount')::numeric,
      'difference_order_no', v_dorder.order_no, 'difference_order_id', v_dorder.id, 'email_queued', false,
      'allow_overbook', v_ob, 'overbooked', (v_ob and v_exceeded));

    if v_key is not null then
      update booking.orders
         set external_meta = coalesce(external_meta, '{}'::jsonb)
               || jsonb_build_object('add_person_keys', coalesce(external_meta -> 'add_person_keys', '{}'::jsonb) || jsonb_build_object(v_key, v_out || jsonb_build_object('at', now(), 'by', v_actor)))
       where id = o.id;
    end if;
    perform booking._svc_bot_note(o.id, v_actor, 'varaukseen ' || res.id || ' lisätty ' || p_add_count || ' hlö (' || v_old_persons || '→' || v_new_persons || '), '
      || v_add || ' € maksulinkillä' || case when v_is_johku then ' erillisellä tilauksella ' || v_dorder.order_no else '' end || ' (ei lähetetty).' || case when v_ob then ' YLIBUUKKAUS (Joonaksen pyynnöstä' || case when v_exceeded then ', kapasiteetti ylittyi' else '' end || ').' else '' end || ' Syy: ' || v_note);
    perform booking._svc_bot_audit('SVC_ADD_PERSON_TO_BOOKING', 'reservations', res.id::text,
      jsonb_build_object('order_no', o.order_no, 'persons', v_old_persons),
      jsonb_build_object('order_no', o.order_no, 'by', v_actor, 'note', v_note, 'result', v_out, 'idempotency_key', v_key, 'preview', false));
    if v_ob then
      perform booking._svc_bot_audit('SVC_OVERBOOK', 'reservations', res.id::text,
        jsonb_build_object('order_no', o.order_no, 'persons', v_old_persons, 'capacity', v_caps),
        jsonb_build_object('order_no', o.order_no, 'reservation_id', res.id, 'rule_id', rl.id, 'starts_at', res.starts_at,
                           'persons', v_new_persons, 'add_count', p_add_count, 'capacity', v_caps, 'capacity_exceeded', v_exceeded,
                           'by', v_actor, 'note', v_note, 'idempotency_key', v_key, 'preview', false));
    end if;

    select count(*) into v_mail1 from booking.email_outbox;
    if v_mail1 <> v_mail0 then perform booking._err('email_guard', 'Toiminto ei saa jonottaa sähköpostia'); end if;

    if v_preview then raise exception using errcode = 'BKDRY', message = v_out::text; end if;
  exception when sqlstate 'BKDRY' then
    get stacked diagnostics v_msg = message_text;
    v_out := v_msg::jsonb; v_dry := true;
  end;

  perform booking._clear_staff_overrides();
  perform set_config('booking.svc_overbook', 'off', true);

  if v_dry then
    return v_out || jsonb_build_object('preview', true, 'idempotent', false, 'payment_id', null, 'difference_order_no', null, 'difference_order_id', null, 'link_url', null);
  end if;

  v_link := booking._link_json(v_pid);
  v_base := rtrim(booking._setting('site_base_url', to_jsonb('https://saunotus.fi'::text)) #>> '{}', '/');
  v_url := v_base || (v_link ->> 'link_path');
  return v_out || jsonb_build_object('preview', false, 'idempotent', false, 'link_url', v_url, 'expires_at', v_link -> 'expires_at',
    'link_status', (select p.status from booking.payments p where p.id = v_pid),
    'balance', booking._order_balance(coalesce(v_dorder.id, o.id)));
end
$function$;

REVOKE ALL ON FUNCTION booking.svc_add_person_to_booking(bigint, integer, text, text, text, bigint, boolean, integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION booking.svc_add_person_to_booking(bigint, integer, text, text, text, bigint, boolean, integer, boolean) TO postgres, service_role;
ALTER FUNCTION booking.svc_add_person_to_booking(bigint, integer, text, text, text, bigint, boolean, integer, boolean) OWNER TO postgres;

-- svc_create_booking: sama suljetun vuoron suojaus (allekirjoitus ja oikeudet ennallaan, CREATE OR REPLACE säilyttää GRANTit)
CREATE OR REPLACE FUNCTION booking.svc_create_booking(p_rule_id bigint, p_date date, p_persons integer, p_note text, p_customer_id bigint DEFAULT NULL::bigint, p_customer jsonb DEFAULT NULL::jsonb, p_addons jsonb DEFAULT NULL::jsonb, p_price_override numeric DEFAULT NULL::numeric, p_payment text DEFAULT 'pay_later'::text, p_send_confirmation boolean DEFAULT true, p_internal_note text DEFAULT NULL::text, p_gift_card_code text DEFAULT NULL::text, p_voucher_code text DEFAULT NULL::text, p_voucher_source text DEFAULT NULL::text, p_discount_code text DEFAULT NULL::text, p_channel text DEFAULT 'email'::text, p_invoice_reference text DEFAULT NULL::text, p_actor text DEFAULT 'Asiakaspalvelu'::text, p_allow_overbook boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor text := coalesce(nullif(btrim(p_actor), ''), 'Asiakaspalvelu');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_inote text := nullif(btrim(coalesce(p_internal_note, '')), '');
  v_pay text := lower(btrim(coalesce(nullif(p_payment, ''), 'pay_later')));
  v_gc text := nullif(btrim(coalesce(p_gift_card_code, '')), '');
  v_vc text := nullif(btrim(coalesce(p_voucher_code, '')), '');
  v_vsrc text := nullif(lower(btrim(coalesce(p_voucher_source, ''))), '');
  v_ref text := nullif(btrim(coalesce(p_invoice_reference, '')), '');
  v_channel text := coalesce(nullif(btrim(p_channel), ''), 'email');
  v_send boolean := coalesce(p_send_confirmation, true);
  v_cust bigint := p_customer_id; v_kind text; v_is_company boolean; v_company jsonb; v_email text; v_consent boolean;
  v_locale text; v_res jsonb; v_order bigint; v_res_id bigint; v_item bigint; v_token uuid;
  v_list numeric; v_add numeric; v_disc jsonb; v_total numeric; v_extra jsonb := '{}'::jsonb; v_vres jsonb;
  v_lines text[] := '{}'; v_skipped integer := 0; v_ps text; v_starts timestamptz;
begin
  perform booking._clear_staff_overrides();   -- ei aikataulun ohitusta svc-polulla
  perform set_config('booking.svc_overbook', 'off', true);
  if v_note is null then perform booking._err('note_required', 'Anna syy (p_note)'); end if;
  if p_rule_id is null or p_date is null or p_persons is null then perform booking._err('invalid_input', 'Anna p_rule_id, p_date ja p_persons'); end if;
  if v_pay not in ('pay_later', 'invoice', 'paid_external') then
    perform booking._err('invalid_payment', 'p_payment on pay_later, invoice tai paid_external');
  end if;
  if v_channel not in ('admin', 'phone', 'email', 'walk_in', 'other') then perform booking._err('invalid_channel', 'Virheellinen lähdekanava'); end if;
  if v_gc is not null and v_vc is not null then perform booking._err('payment_conflict', 'Anna joko oma lahjakortti tai kumppanikoodi, ei molempia'); end if;
  if v_pay <> 'pay_later' and (v_gc is not null or v_vc is not null) then
    perform booking._err('payment_conflict', 'Lahjakortti / kumppanikoodi käyttää maksutapaa pay_later (jäljelle jäävä osuus maksetaan myöhemmin)');
  end if;
  if v_vc is not null and v_vsrc is null then perform booking._err('voucher_source_required', 'Anna p_voucher_source (elamyslahjat, kokemuskauppa tai offerilla)'); end if;
  if v_vc is null and v_vsrc is not null then perform booking._err('voucher_code_required', 'Anna p_voucher_code'); end if;
  if p_price_override is not null and (p_price_override < 0 or p_price_override <> round(p_price_override, 2) or p_price_override > 100000) then
    perform booking._err('invalid_price', 'Virheellinen hinta (p_price_override, euroa, enintään 2 desimaalia)');
  end if;
  if v_inote is not null and char_length(v_inote) > 2000 then perform booking._err('invalid_note', 'Sisäinen muistiinpano on liian pitkä (enintään 2000 merkkiä)'); end if;
  if v_ref is not null and char_length(v_ref) > 100 then perform booking._err('invalid_reference', 'Viite on liian pitkä (enintään 100 merkkiä)'); end if;

  -- asiakas: olemassa oleva id tai etsi/luo kuten hallinnan varauksessa (sähköpostilla _upsert_customer)
  if v_cust is null then
    if p_customer is null or jsonb_typeof(p_customer) <> 'object' or char_length(btrim(coalesce(p_customer ->> 'name', ''))) < 2 then
      perform booking._err('customer_required', 'Anna p_customer_id tai p_customer {name, email, phone}');
    end if;
    v_kind := lower(btrim(coalesce(nullif(p_customer ->> 'kind', ''), 'private')));
    select ck.is_company into v_is_company from booking.customer_kinds ck where ck.code = v_kind and ck.active;
    if v_is_company is null then perform booking._err('invalid_customer_kind', 'Valitse asiakastyyppi (yksityinen / yritys)'); end if;
    v_email := lower(nullif(btrim(coalesce(p_customer ->> 'email', '')), ''));
    if v_email is not null and not booking._valid_email(v_email) then perform booking._err('invalid_email', 'Tarkista sähköpostiosoite'); end if;
    v_consent := coalesce((p_customer ->> 'marketing_consent')::boolean, false);
    if v_is_company then
      v_company := booking._clean_company(p_customer -> 'company_details');
      v_cust := booking._upsert_company_customer(v_kind, btrim(p_customer ->> 'name'), v_email, nullif(btrim(coalesce(p_customer ->> 'phone', '')), ''),
                  v_company, v_consent, 'admin', coalesce(p_customer ->> 'language', 'fi'));
    elsif v_email is not null then
      v_cust := booking._upsert_customer(btrim(p_customer ->> 'name'), v_email, nullif(btrim(coalesce(p_customer ->> 'phone', '')), ''),
                 v_consent, 'admin', coalesce(p_customer ->> 'language', 'fi'));
    else
      insert into booking.customers(name, phone, company, language, marketing_consent, marketing_consent_at, marketing_consent_source)
      values (btrim(p_customer ->> 'name'), nullif(btrim(coalesce(p_customer ->> 'phone', '')), ''), nullif(btrim(coalesce(p_customer ->> 'company', '')), ''),
              coalesce(p_customer ->> 'language', 'fi'), v_consent,
              case when v_consent then now() end, case when v_consent then 'admin' end)
      returning id into v_cust;
    end if;
  elsif not exists (select 1 from booking.customers where id = v_cust and anonymized_at is null) then
    perform booking._err('customer_not_found', 'Asiakasta ei löydy');
  end if;
  select case when c.language in ('fi', 'en', 'sv') then c.language else 'fi' end into v_locale from booking.customers c where c.id = v_cust;

  -- varaus (kapasiteetti ja säännöt tarkistetaan ytimessä / triggereissä kuten hallinnassa; ei ylibuukkausta)
  -- booking_244: ylibuukkaus vain yhteisvuoroihin; yksityisvuoron päällekkäisyys estyy edelleen (_check_claim private_booked)
  if coalesce(p_allow_overbook, false) and exists (select 1 from booking.session_overrides so where so.rule_id = p_rule_id and so.closed and so.session_date = p_date) then
    perform booking._err('session_closed', 'Vuoro on suljettu tältä päivältä (ylibuukkaus ohittaa vain kapasiteetin)');
  end if;
  if coalesce(p_allow_overbook, false) then
    perform set_config('booking.allow_overbook', 'on', true);
    perform set_config('booking.svc_overbook', 'on', true);
    v_lines := v_lines || 'YLIBUUKKAUS (Joonaksen pyynnöstä)'::text;
  end if;
  v_res := booking._create_booking_core(p_rule_id, p_date, p_persons, v_cust, v_channel, null, coalesce(v_locale, 'fi'), null,
                                        'confirmed', null, false, null, null, p_price_override);
  perform booking._clear_staff_overrides();
  perform set_config('booking.svc_overbook', 'off', true);
  v_order := (v_res ->> 'order_id')::bigint;
  v_res_id := (v_res ->> 'reservation_id')::bigint;
  v_token := (v_res ->> 'public_token')::uuid;
  v_starts := (v_res ->> 'starts_at')::timestamptz;
  if v_starts <= now() then perform booking._err('not_in_future', 'Varauksen pitää alkaa tulevaisuudessa'); end if;
  perform booking._stamp_order_billing(v_order, v_cust, v_company);
  if v_ref is not null then update booking.orders set invoice_reference = v_ref where id = v_order and customer_kind <> 'private'; end if;

  select pr.total into v_list from booking._rule_price(p_rule_id, p_persons) pr;
  if p_price_override is not null then
    select r.order_item_id into v_item from booking.reservations r where r.id = v_res_id;
    update booking.order_items
       set price_breakdown = coalesce(price_breakdown, '{}'::jsonb)
             || jsonb_build_object('price_override', jsonb_build_object('amount', p_price_override, 'list_total', v_list,
                                                                         'by', v_actor, 'note', v_note, 'at', now()))
     where id = v_item;
    v_lines := v_lines || format('poikkeava hinta %s € (listahinta %s €)', p_price_override, v_list);
  end if;

  v_add := booking._attach_addons(v_res_id, p_addons);
  v_disc := booking._apply_discount_core(v_order, p_discount_code);
  v_total := (v_disc ->> 'total')::numeric;
  v_extra := v_disc;

  if coalesce((v_disc ->> 'payment_inserted')::boolean, false) then
    null;   -- vuosikortti / 100 % alennus: ei maksettavaa
  elsif v_gc is not null then
    v_extra := v_disc || booking._apply_gift_core(v_order, v_gc, 'pay_later', false, v_actor);
    v_total := coalesce((v_extra ->> 'total')::numeric, v_total);
  else
    if v_total > 0.004 and v_pay <> 'paid_external' then
      insert into booking.payments(order_id, method, provider, status, amount, paid_at, created_by)
      values (v_order, case when v_pay = 'invoice' then 'invoice' else 'pay_later' end, 'manual', 'pending', v_total, null, auth.uid());
    end if;
    update booking.orders set payment_status = case when v_total <= 0.004 or v_pay = 'paid_external' then 'paid' else 'unpaid' end where id = v_order;
    if v_pay = 'paid_external' and v_total > 0.004 then v_lines := v_lines || 'maksettu ulkoisesti (ei maksuriviä)'::text; end if;
    if v_vc is not null then
      -- sama polku kuin verkkokaupassa: kumppanilahjakortin lunastuspyyntö tilaukselle
      v_vres := booking.public_submit_voucher_claim(v_token, v_vc, v_vsrc, null);
      if not coalesce((v_vres ->> 'ok')::boolean, false) then
        perform booking._err(coalesce(v_vres ->> 'code', 'voucher_failed'), coalesce(v_vres ->> 'message', 'Kumppanikoodin kirjaus epäonnistui'));
      end if;
      v_extra := v_extra || jsonb_build_object('voucher_claim_id', v_vres -> 'claim_no', 'voucher_source', v_vres -> 'source',
                                               'voucher_code_masked', v_vres -> 'code_masked', 'voucher_source_mismatch', v_vres -> 'source_mismatch');
    end if;
  end if;

  update booking.orders
     set internal_note = concat_ws(E'\n', internal_note,
           to_char(now() at time zone booking._tz(), 'YYYY-MM-DD HH24:MI') || ' ' || v_actor || ': ' || v_note
             || case when cardinality(v_lines) > 0 then ' [' || array_to_string(v_lines, '; ') || ']' else '' end,
           v_inote)
   where id = v_order;

  if not v_send then
    update booking.email_outbox
       set status = 'skipped', last_error = 'booking_239: svc_create_booking p_send_confirmation=false (' || v_actor || ')'
     where order_id = v_order and status = 'pending';
    get diagnostics v_skipped = row_count;
  end if;

  select o.payment_status, o.total_gross into v_ps, v_total from booking.orders o where o.id = v_order;
  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
  values (auth.uid(), coalesce(booking._jwt_role(), 'service_role'), 'orders', v_order::text, 'SVC_CREATE_BOOKING', null,
          jsonb_build_object('order_no', v_res -> 'order_no', 'reservation_id', v_res_id, 'customer_id', v_cust, 'rule_id', p_rule_id,
                             'date', p_date, 'persons', p_persons, 'starts_at', v_starts, 'total', v_total, 'list_total', v_list,
                             'price_override', p_price_override, 'allow_overbook', coalesce(p_allow_overbook, false), 'addons_total', v_add, 'payment', v_pay, 'payment_status', v_ps,
                             'gift_card', v_gc is not null, 'voucher_claim_id', v_extra -> 'voucher_claim_id',
                             'discount_code', v_disc ->> 'discount_code', 'send_confirmation', v_send, 'emails_skipped', v_skipped,
                             'channel', v_channel, 'note', v_note, 'actor', v_actor));

  return (v_res - 'public_token' - 'hold_expires_at' - 'status')
         || jsonb_build_object('ok', true, 'customer_id', v_cust, 'total', v_total, 'list_total', v_list, 'price_override', p_price_override,
                               'addons_total', v_add, 'payment_status', v_ps, 'send_confirmation', v_send, 'emails_skipped', v_skipped)
         || (v_extra - 'payment_inserted' - 'total');
end $function$;
