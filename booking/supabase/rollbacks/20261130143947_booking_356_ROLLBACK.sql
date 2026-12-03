-- booking_356 ROLLBACK (usean vuosikortin osto). Palauttaa booking_355-tilan (= PROD ennen 356:ta; funktioiden md5 tarkistettu PRODista 30.11.2026).
-- Ajetaan yhtenä transaktiona. Pysähtyy, jos kannassa on jo monipaikkainen kortti (seats > 1) tai saman tilauksen useita kortteja (separate):
-- ne pitää ensin käsitellä käsin (kortit, koodit, asiakkaan viesti), koska vanha malli ei pysty esittämään niitä.
-- Funktioiden lähde: pg_get_functiondef paikallisesta kannasta 354+355 jälkeen (md5:t = PROD):
--   reservations_validate d37fae35…, _public_create_booking_code_impl de81e9b1…, public_preview_code d7099767…, _apply_discount_core fb9e5ead…,
--   _public_buy_annual_card_impl 206d1983…, public_buy_annual_card ed17572a…, public_annual_card_offer 6c5cc6d1…, _annual_card_from_order addafc5a…,
--   _annual_card_email_trg 1e37a98c…, _annual_card_mail 691b33f1…, public_annual_card_purchase_code ad0a1390…, admin_annual_card_for_order bcb63575…
do $rb$
begin
  if exists (select 1 from booking.annual_cards where seats > 1)
     or exists (select 1 from booking.annual_cards where purchase_order_id is not null group by purchase_order_id having count(*) > 1) then
    raise exception 'booking_356 rollback: kannassa on usean paikan tai saman tilauksen useita vuosikortteja – käsittele ne ensin, ei palauteta';
  end if;
end $rb$;

drop function if exists booking.public_buy_annual_card(text, text, text, boolean, text, jsonb, integer, text);
drop function if exists booking._public_buy_annual_card_impl(text, text, text, boolean, text, integer, text);

CREATE OR REPLACE FUNCTION booking.reservations_validate()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_cs timestamptz := new.starts_at + make_interval(mins => new.claim_offset_min);
  v_ce timestamptz := case when new.claim_minutes is null then new.ends_at else new.starts_at + make_interval(mins => new.claim_offset_min + new.claim_minutes) end;
  v_card booking.annual_cards; v_order_total numeric; v_order_cust bigint;
begin
  if new.status not in ('pending','confirmed') then
    return new;
  end if;
  -- Ei tarvetta tarkistaa uudelleen, jos aktiivinen varaus ei muuta aikaa/tilaa/määrää (legit validoidaan omassa triggerissään)
  if tg_op = 'UPDATE' and booking._res_active(old.status, old.hold_expires_at)
     and old.space_id = new.space_id and old.mode = new.mode
     and old.starts_at = new.starts_at and old.ends_at = new.ends_at
     and old.claim_offset_min = new.claim_offset_min and old.claim_minutes is not distinct from new.claim_minutes
     and old.persons = new.persons and old.pool_ids = new.pool_ids and old.quota_exempt = new.quota_exempt
     and old.override_reason is not distinct from new.override_reason
     and old.annual_card_id is not distinct from new.annual_card_id then
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('booking:space:' || new.space_id::text, 0));
  perform booking._expire_holds(new.space_id, new.id);

  if new.status = 'pending' and (new.hold_expires_at is null or new.hold_expires_at <= now()) then
    perform booking._err('hold_expired', 'Varauksen pitoaika on jo päättynyt');
  end if;

  -- 4. sulku (claim-ikkunalle)
  -- booking_291: closure_exempt-vuoron varausta ei sulje kalenterisulku (closure_event_id); muut sulut tarkistetaan kuten _check_claim.
  if booking._rule_closure_exempt(new.rule_id, new.space_id) then
    if new.override_reason is null and not booking._staff_off_schedule()
       and exists (select 1 from booking.space_blocks b where b.active and b.space_id = new.space_id and b.during && tstzrange(v_cs, v_ce, '[)')
                      and b.closure_event_id is null and not booking._event_block_is_own(b.event_block_id, new.id, new.pool_ids)) then
      perform booking._err('space_closed', 'Aika ei ole varattavissa (tila suljettu)');
    end if;
  else
    perform booking._check_claim(new.id, null, new.space_id, 'space', new.mode, v_cs, v_ce, new.persons, new.pool_ids, null,
                                 booking._session_key(new.pool_ids, new.mode, v_cs), new.quota_exempt, (new.override_reason is not null), 'blocks');
  end if;

  -- 5. vuosikortti (ennallaan)
  if new.annual_card_id is not null then
    perform pg_advisory_xact_lock(hashtextextended('booking:card:' || new.annual_card_id::text, 0));
    select * into v_card from booking.annual_cards where id = new.annual_card_id;
    if not found or not v_card.active then
      perform booking._err('annual_card_inactive', 'Vuosikortti ei ole voimassa');
    end if;
    if new.mode <> 'shared' then
      perform booking._err('annual_card_shared_only', 'Vuosikortilla voi varata vain yleisiä vuoroja (ei yksityisvuoroja)');
    end if;
    if (new.starts_at at time zone booking._tz())::date not between v_card.valid_from and v_card.valid_to then
      perform booking._err('annual_card_expired', 'Vuosikortti ei ole voimassa vuoron päivänä');
    end if;
    select o.total_gross, o.customer_id into v_order_total, v_order_cust from booking.orders o where o.id = new.order_id;
    if v_order_total is distinct from 0 then
      perform booking._err('annual_card_must_be_free', 'Vuosikorttivarauksen hinta on 0 €');
    end if;
    if v_order_cust is distinct from v_card.customer_id then
      perform booking._err('annual_card_customer_mismatch', 'Vuosikortti kuuluu toiselle asiakkaalle');
    end if;
    if new.persons > coalesce((booking._setting('annual_card_max_persons', '1'::jsonb) #>> '{}')::int, 1) then
      perform booking._err('annual_card_persons', format('Vuosikorttivarauksessa enintään %s henkilöä',
              coalesce((booking._setting('annual_card_max_persons', '1'::jsonb) #>> '{}')::int, 1)));
    end if;
    if new.starts_at > now() and exists (
         select 1 from booking.reservations r
          where r.annual_card_id = new.annual_card_id and r.id is distinct from new.id
            and booking._res_active(r.status, r.hold_expires_at) and r.starts_at > now()) then
      perform booking._err('annual_card_limit', 'Vuosikortilla voi olla vain yksi tuleva varaus kerrallaan');
    end if;
  end if;

  -- 1–3. päällekkäisyys (claimit: myös muiden varausten legit samassa tilassa), Rauni-puskuri, poolikapasiteetti (ei quota_exempt)
  perform booking._check_claim(new.id, null, new.space_id, 'space', new.mode, v_cs, v_ce, new.persons, new.pool_ids, null,
                               booking._session_key(new.pool_ids, new.mode, v_cs), new.quota_exempt, (new.override_reason is not null), 'rest');
  return new;
end $function$;

CREATE OR REPLACE FUNCTION booking._public_create_booking_code_impl(p_rule_id bigint, p_date date, p_persons integer, p_name text, p_email text, p_phone text, p_marketing_consent boolean DEFAULT false, p_locale text DEFAULT 'fi'::text, p_note text DEFAULT NULL::text, p_customer_kind text DEFAULT 'private'::text, p_company jsonb DEFAULT NULL::jsonb, p_addons jsonb DEFAULT NULL::jsonb, p_code text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_code text := booking._norm_code(p_code); v_ip text := booking._client_ip();
  v_email text := lower(btrim(coalesce(p_email, ''))); v_name text := btrim(coalesce(p_name, '')); v_phone text := btrim(coalesce(p_phone, ''));
  v_kind text := lower(btrim(coalesce(nullif(p_customer_kind, ''), 'private')));
  v_card booking.annual_cards; d booking.discount_codes; v_res jsonb; v_order booking.orders; v_cust bigint; v_err text; v_detail text; v_msg text;
  v_lines jsonb; v_calc jsonb; s jsonb; v_disc numeric; v_total numeric; pr record; v_mode text := booking._setting('public_payment_mode', '"pay_later"'::jsonb) #>> '{}';
  v_qamt numeric := 0; v_qitem bigint;  -- booking_162: hiljaisen ajan ale (ei pinoudu koodin kanssa, suurempi etu voittaa)
begin
  -- booking_316: julkinen varaus vain, jos tuote on jossain julkisessa varauskanavassa (sales_channels.public_booking)
  if exists (select 1 from booking.schedule_rules r316 where r316.id = p_rule_id and not booking._public_channel_ok(r316.product_id)) then
    return jsonb_build_object('ok', false, 'code', 'not_bookable', 'message', 'Tuotetta ei voi varata verkossa');
  end if;
  if v_code = '' then
    return booking.public_create_booking(p_rule_id, p_date, p_persons, p_name, p_email, p_phone, p_marketing_consent, p_locale, p_note,
                                         p_customer_kind, p_company, p_addons);
  end if;
  if char_length(v_code) > 40 then return jsonb_build_object('ok', false, 'code', 'invalid_code', 'message', booking._code_msg('invalid_code')); end if;
  if not booking._code_rate_ok(v_code, v_email, v_phone, v_ip) then
    return jsonb_build_object('ok', false, 'code', 'rate_limited', 'message', booking._code_msg('rate_limited'));
  end if;
  select * into v_card from booking.annual_cards where code = v_code;
  if v_card.id is null then select * into d from booking.discount_codes where code = v_code for update; end if;
  if v_card.id is null and d.id is null then return jsonb_build_object('ok', false, 'code', 'invalid_code', 'message', booking._code_msg('invalid_code')); end if;
  -- booking_143: henkilökohtainen kortti, jonka omistaja ei täsmää → sama vastaus kuin tuntemattomalla koodilla (ennen muita tarkistuksia)
  if v_card.id is not null and not booking._annual_card_owner_ok(v_card, v_email, v_phone) then
    return jsonb_build_object('ok', false, 'code', 'invalid_code', 'message', booking._code_msg('invalid_code'));
  end if;

  -- ---- vuosikortti / yhteinen vuosikorttikoodi
  if v_card.id is not null or d.is_annual_card_code then
    if not coalesce((booking._setting('public_booking_enabled', 'true'::jsonb) #>> '{}')::boolean, true) then
      return jsonb_build_object('ok', false, 'code', 'booking_disabled', 'message', 'Verkkovaraus ei ole tällä hetkellä käytössä');
    end if;
    if v_ip is not null and not booking._rate_limit('ip:' || v_ip, (booking._setting('rl_ip_per_10min', '12'::jsonb) #>> '{}')::int, interval '10 minutes') then
      return jsonb_build_object('ok', false, 'code', 'rate_limited', 'message', booking._code_msg('rate_limited'));
    end if;
    if v_email <> '' and not booking._rate_limit('email:' || v_email, (booking._setting('rl_email_per_10min', '5'::jsonb) #>> '{}')::int, interval '10 minutes') then
      return jsonb_build_object('ok', false, 'code', 'rate_limited', 'message', booking._code_msg('rate_limited'));
    end if;
    if char_length(v_name) < 2 or char_length(v_name) > 120 then return jsonb_build_object('ok', false, 'code', 'invalid_name', 'message', 'Anna nimi'); end if;
    if not booking._valid_email(v_email) then return jsonb_build_object('ok', false, 'code', 'invalid_email', 'message', 'Tarkista sähköpostiosoite'); end if;
    if v_phone !~ '^[0-9+()\- ]{6,30}$' then return jsonb_build_object('ok', false, 'code', 'invalid_phone', 'message', 'Tarkista puhelinnumero'); end if;
    if p_note is not null and char_length(p_note) > 1000 then return jsonb_build_object('ok', false, 'code', 'invalid_note', 'message', 'Viesti on liian pitkä'); end if;
    if p_date is null or p_date < (now() at time zone booking._tz())::date
       or p_date > (now() at time zone booking._tz())::date + (booking._setting('booking_horizon_days', '120'::jsonb) #>> '{}')::int then
      return jsonb_build_object('ok', false, 'code', 'invalid_date', 'message', 'Päivä ei ole varattavissa');
    end if;
    v_err := case
      when v_kind <> 'private' then 'annual_card_private_only'
      when p_addons is not null and jsonb_typeof(p_addons) = 'array' and exists (select 1 from jsonb_array_elements(p_addons) x where coalesce(x ->> 'quantity', '0') <> '0') then 'annual_card_no_addons'
      when p_persons is distinct from booking._annual_max_persons() then 'annual_card_persons'
      else booking._annual_rule_check(p_rule_id, p_date, v_card, d) end;
    if v_err is not null then return jsonb_build_object('ok', false, 'code', v_err, 'message', booking._code_msg(v_err)); end if;
    begin
      if v_card.id is not null then v_cust := v_card.customer_id;
      else
        v_cust := booking._upsert_customer(v_name, v_email, v_phone, p_marketing_consent, 'web_booking', p_locale,
                                           (booking._setting('marketing_consent_text_version', '"v1"'::jsonb) #>> '{}'));
      end if;
      perform booking._annual_lock_identity(v_cust, v_email, v_phone);
      if booking._annual_limit(v_cust, v_email, v_phone) then perform booking._err('annual_card_limit', booking._code_msg('annual_card_limit')); end if;
      -- henkilökohtaisen kortin rivin alennus (alkuperäinen hinta) kirjataan triggerissä reservations_annual_discount
      v_res := booking._create_booking_core(p_rule_id, p_date, p_persons, v_cust, 'web', null, p_locale, p_note, 'confirmed', null, true,
                                            null, null, case when v_card.id is null then 0 end, v_card.id);
      if d.id is not null then
        select * into pr from booking._rule_price(p_rule_id, p_persons);
        update booking.order_items set discount_code_id = d.id, discount_amount = pr.total
         where order_id = (v_res ->> 'order_id')::bigint and kind = 'reservation';
        update booking.orders set discount_code_id = d.id where id = (v_res ->> 'order_id')::bigint;
        update booking.discount_codes set used_count = used_count + 1 where id = d.id;
      end if;
      insert into booking.payments(order_id, method, provider, status, amount, paid_at, note)
      values ((v_res ->> 'order_id')::bigint, 'annual_card', 'manual', 'paid', 0, now(), 'Vuosikorttivaraus verkossa (' || v_code || ')');
      update booking.orders set payment_status = 'paid' where id = (v_res ->> 'order_id')::bigint;
    exception when sqlstate 'BK001' then
      get stacked diagnostics v_detail = pg_exception_detail, v_msg = message_text;
      return jsonb_build_object('ok', false, 'code', coalesce(v_detail, 'error'), 'message', v_msg);
    end;
    return jsonb_build_object('ok', true, 'order_no', v_res -> 'order_no', 'token', v_res -> 'public_token', 'status', 'confirmed',
                              'starts_at', v_res -> 'starts_at', 'ends_at', v_res -> 'ends_at', 'total', 0, 'addons_total', 0,
                              'hold_expires_at', null, 'payment_mode', v_mode, 'payment_url', null, 'product_name', v_res -> 'product_name',
                              'customer_kind', 'private', 'code_type', case when v_card.id is not null then 'annual_card' else 'annual_code' end,
                              'discount', (select coalesce(sum(discount_amount), 0) from booking.order_items where order_id = (v_res ->> 'order_id')::bigint))
           || booking._checkout_state_json((v_res ->> 'order_id')::bigint);
  end if;

  -- ---- alennuskoodi
  v_err := booking._discount_state(d);
  if v_err is not null then return jsonb_build_object('ok', false, 'code', v_err, 'message', booking._code_msg(v_err)); end if;
  begin
    v_res := booking.public_create_booking(p_rule_id, p_date, p_persons, p_name, p_email, p_phone, p_marketing_consent, p_locale, p_note,
                                           p_customer_kind, p_company, p_addons);
    if not coalesce((v_res ->> 'ok')::boolean, false) then return v_res; end if;
    select * into v_order from booking.orders where public_token = (v_res ->> 'token')::uuid for update;
    -- booking_162: koodin alennus lasketaan alennuksettomista riveistä (hiljaisen ajan ale lisätään takaisin)
    select oi.id, coalesce((oi.price_breakdown #>> '{quiet,amount}')::numeric, 0) into v_qitem, v_qamt
      from booking.order_items oi where oi.order_id = v_order.id and oi.kind = 'reservation' and oi.price_breakdown ? 'quiet' order by oi.id limit 1;
    v_qamt := coalesce(v_qamt, 0);
    select coalesce(jsonb_agg(jsonb_build_object('key', oi.id, 'product_id', oi.product_id, 'kind', oi.kind,
             'gross', oi.line_total_gross + case when oi.id = v_qitem then v_qamt else 0 end) order by oi.id), '[]'::jsonb)
      into v_lines from booking.order_items oi where oi.order_id = v_order.id;
    v_calc := booking._discount_split(d, v_lines);
    v_disc := (v_calc ->> 'discount')::numeric;
    if v_disc <= 0 then perform booking._err('code_not_applicable', booking._code_msg('code_not_applicable')); end if;
    if v_qamt > 0 and v_qamt >= v_disc then
      -- hiljaisen ajan ale on vähintään yhtä suuri etu: koodia ei käytetä (käyttökertaa ei kuluteta), varaus jää alennettuun hintaan
      return v_res || jsonb_build_object('code_applied', false, 'discount_source', 'quiet', 'code_discount', v_disc, 'discount_code', null, 'code_type', 'discount');
    end if;
    if v_qamt > 0 then   -- koodi on suurempi etu: hiljaisen ajan ale perutaan riviltä ennen koodin alennusta
      update booking.order_items
         set line_total_gross = line_total_gross + v_qamt, discount_amount = 0,
             price_breakdown = (price_breakdown - 'quiet') || jsonb_build_object('quiet_superseded', (price_breakdown -> 'quiet') || jsonb_build_object('by', 'code'))
       where id = v_qitem;
    end if;
    for s in select x from jsonb_array_elements(v_calc -> 'shares') x loop
      update booking.order_items set discount_code_id = d.id, discount_amount = coalesce(discount_amount, 0) + (s ->> 'amount')::numeric,
             line_total_gross = line_total_gross - (s ->> 'amount')::numeric
       where id = (s ->> 'key')::bigint and order_id = v_order.id;
    end loop;
    update booking.orders set discount_code_id = d.id,
           total_gross = coalesce((select sum(line_total_gross) from booking.order_items where order_id = v_order.id), 0)
     where id = v_order.id returning total_gross into v_total;
    update booking.discount_codes set used_count = used_count + 1 where id = d.id;
    if v_total > 0 then
      update booking.payments set amount = v_total where order_id = v_order.id and status = 'pending' and provider = 'manual';
    else   -- 100 % alennus: ei maksettavaa → vahvistetaan heti, ilman 0 €:n paid-maksua (booking_217)
      update booking.payments set status = 'cancelled' where order_id = v_order.id and status = 'pending';
      update booking.reservations set status = 'confirmed', hold_expires_at = null where order_id = v_order.id and status = 'pending';
      update booking.orders set status = 'confirmed', confirmed_at = coalesce(confirmed_at, now()), hold_kind = null where id = v_order.id and status = 'pending';
      update booking.orders set payment_status = 'paid' where id = v_order.id;
    end if;
  exception when sqlstate 'BK001' then
    get stacked diagnostics v_detail = pg_exception_detail, v_msg = message_text;
    return jsonb_build_object('ok', false, 'code', coalesce(v_detail, 'error'), 'message', v_msg);
  end;
  select * into v_order from booking.orders where id = v_order.id;
  return v_res || jsonb_build_object('total', v_total, 'status', v_order.status, 'hold_expires_at',
                    (select min(hold_expires_at) from booking.reservations where order_id = v_order.id and status = 'pending'),
                    'discount', v_disc, 'discount_code', d.code, 'code_type', 'discount',
                    'addons_total', (select coalesce(sum(line_total_gross), 0) from booking.order_items where order_id = v_order.id and kind = 'addon'))
                || case when v_qamt > 0 then jsonb_build_object('discount_source', 'code', 'quiet', null) else '{}'::jsonb end
                || booking._checkout_state_json(v_order.id);
end $function$;

CREATE OR REPLACE FUNCTION booking.public_preview_code(p_code text, p_rule_id bigint, p_date date, p_persons integer, p_addons jsonb DEFAULT NULL::jsonb, p_email text DEFAULT NULL::text, p_phone text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_code text := booking._norm_code(p_code); v_ip text := booking._client_ip(); v_card booking.annual_cards; d booking.discount_codes;
  r booking.schedule_rules; pr record; v_lines jsonb := '[]'::jsonb; v_sub numeric; v_err text; v_calc jsonb; e jsonb; a booking.addons; v_q int;
  v_quiet jsonb; v_qamt numeric := 0;  -- booking_162
begin
  if v_code = '' or char_length(v_code) > 40 then return jsonb_build_object('ok', false, 'code', 'invalid_code', 'message', booking._code_msg('invalid_code')); end if;
  select * into r from booking.schedule_rules where id = p_rule_id and active;
  if r.id is null or p_persons is null or p_persons < 1 or p_persons > 50 then
    return jsonb_build_object('ok', false, 'code', 'invalid_session', 'message', 'Valitse vuoro ja henkilömäärä');
  end if;
  select * into pr from booking._rule_price(p_rule_id, p_persons);
  v_lines := jsonb_build_array(jsonb_build_object('key', 0, 'product_id', r.product_id, 'kind', 'reservation', 'gross', pr.total));
  v_sub := pr.total;
  if p_addons is not null and jsonb_typeof(p_addons) = 'array' then
    for e in select x from jsonb_array_elements(p_addons) x limit 20 loop
      -- booking_166: saunarituaali-elementti mukaan esikatseluun samana rivinä kuin varauksessa (tuote + palvelimen hinta)
      if jsonb_typeof(e) = 'object' and e ? 'ritual_start' and coalesce(e ->> 'quantity', '') ~ '^\d{1,3}$' and (e ->> 'quantity')::int > 0 then
        v_lines := v_lines || jsonb_build_array(jsonb_build_object('key', -1, 'product_id', (booking._ritual_addon_cfg() ->> 'product_id')::bigint, 'kind', 'reservation',
                     'gross', round(booking._treatment_price((booking._ritual_addon_cfg() ->> 'product_id')::bigint, least((e ->> 'quantity')::int, p_persons)), 2)));
        v_sub := v_sub + round(booking._treatment_price((booking._ritual_addon_cfg() ->> 'product_id')::bigint, least((e ->> 'quantity')::int, p_persons)), 2);
        continue;
      end if;
      continue when jsonb_typeof(e) <> 'object' or coalesce(e ->> 'quantity', '') !~ '^\d{1,4}$' or coalesce(e ->> 'id', '') !~ '^\d{1,18}$';
      v_q := (e ->> 'quantity')::int; continue when v_q = 0;
      select * into a from booking.addons where id = (e ->> 'id')::bigint and active;
      continue when a.id is null;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('key', a.id, 'product_id', null, 'kind', 'addon', 'gross', a.price_gross * v_q));
      v_sub := v_sub + a.price_gross * v_q;
    end loop;
  end if;

  select * into v_card from booking.annual_cards where code = v_code;
  if v_card.id is null then select * into d from booking.discount_codes where code = v_code; end if;
  if v_card.id is null and d.id is null then return jsonb_build_object('ok', false, 'code', 'invalid_code', 'message', booking._code_msg('invalid_code')); end if;
  -- booking_143: henkilökohtainen kortti + yhteystiedot, jotka eivät ole omistajan → sama vastaus kuin tuntemattomalla koodilla
  -- booking_355: henkilökohtainen kortti vaatii aina omistajan sähköpostin tai puhelimen; muuten sama vastaus kuin tuntemattomalla koodilla
  if v_card.id is not null and not coalesce(booking._annual_card_owner_ok(v_card, p_email, p_phone), false) then
    return jsonb_build_object('ok', false, 'code', 'invalid_code', 'message', booking._code_msg('invalid_code'));
  end if;

  if v_card.id is not null or d.is_annual_card_code then
    v_err := booking._annual_rule_check(p_rule_id, p_date, v_card, d);
    if v_err is null and (nullif(btrim(coalesce(p_email, '')), '') is not null or booking._phone_key(p_phone) is not null)
       and booking._annual_limit(v_card.customer_id, p_email, p_phone) then v_err := 'annual_card_limit'; end if;
    if v_err is not null then return jsonb_build_object('ok', false, 'code', v_err, 'message', booking._code_msg(v_err)); end if;
    select * into pr from booking._rule_price(p_rule_id, booking._annual_max_persons());
    return jsonb_build_object('ok', true, 'type', case when v_card.id is not null then 'annual_card' else 'annual_code' end, 'code', v_code,
      'persons', booking._annual_max_persons(), 'addons_allowed', false, 'subtotal', pr.total, 'discount', pr.total, 'total', 0,
      'valid_to', coalesce(v_card.valid_to, d.valid_to));
  end if;

  v_err := booking._discount_state(d);
  if v_err is not null then return jsonb_build_object('ok', false, 'code', v_err, 'message', booking._code_msg(v_err)); end if;
  v_calc := booking._discount_split(d, v_lines);
  if (v_calc ->> 'discount')::numeric <= 0 then
    return jsonb_build_object('ok', false, 'code', 'code_not_applicable', 'message', booking._code_msg('code_not_applicable'));
  end if;
  -- booking_162: hiljaisen ajan ale ei pinoudu koodin kanssa; koodi voittaa vain jos se on suurempi etu
  v_quiet := booking._quiet_for_rule(p_rule_id, p_date);
  -- booking_171: ale vain vuoron perushinnasta (lisähenkilöt täyshintaisia), sama kuin _quiet_apply
  if v_quiet is not null then
    v_qamt := least(booking._quiet_base(pr.breakdown, pr.total), round(booking._quiet_base(pr.breakdown, pr.total) * (v_quiet ->> 'percent')::numeric / 100, 2));
  end if;
  if v_qamt > 0 and v_qamt >= (v_calc ->> 'discount')::numeric then
    return jsonb_build_object('ok', true, 'type', 'discount', 'code', v_code, 'kind', d.kind, 'value', d.value, 'subtotal', v_sub,
      'discount', v_qamt, 'total', v_sub - v_qamt, 'addons_allowed', true, 'discount_source', 'quiet', 'code_applied', false,
      'code_discount', (v_calc ->> 'discount')::numeric, 'quiet', jsonb_build_object('percent', (v_quiet ->> 'percent')::numeric, 'amount', v_qamt));
  end if;
  return jsonb_build_object('ok', true, 'type', 'discount', 'code', v_code, 'kind', d.kind, 'value', d.value, 'subtotal', v_sub,
    'discount', (v_calc ->> 'discount')::numeric, 'total', v_sub - (v_calc ->> 'discount')::numeric, 'addons_allowed', true)
    || case when v_qamt > 0 then jsonb_build_object('discount_source', 'code', 'code_applied', true,
         'quiet', jsonb_build_object('percent', (v_quiet ->> 'percent')::numeric, 'amount', v_qamt)) else '{}'::jsonb end;
end $function$;

CREATE OR REPLACE FUNCTION booking._apply_discount_core(p_order_id bigint, p_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_code text := booking._norm_code(p_code);
  v_card booking.annual_cards; d booking.discount_codes; v_err text;
  r booking.reservations; v_day date; v_lines jsonb; v_calc jsonb; s jsonb;
  v_disc numeric := 0; v_total numeric; pr record; v_inserted boolean := false;
begin
  -- booking_239: oikeustarkistus kutsujassa (_apply_admin_discount / svc_create_booking)
  select total_gross into v_total from booking.orders where id = p_order_id;
  if v_code is null or v_code = '' then
    return jsonb_build_object('total', v_total, 'discount', 0, 'payment_inserted', false);
  end if;
  if char_length(v_code) > 40 then perform booking._err('invalid_code', booking._code_msg('invalid_code')); end if;
  select * into r from booking.reservations where order_id = p_order_id order by id limit 1;
  if r.id is null then perform booking._err('not_found', 'Varausta ei löydy'); end if;
  v_day := (r.starts_at at time zone booking._tz())::date;
  select * into v_card from booking.annual_cards where code = v_code;
  if v_card.id is null then select * into d from booking.discount_codes where code = v_code for update; end if;
  if v_card.id is null and d.id is null then perform booking._err('invalid_code', booking._code_msg('invalid_code')); end if;

  if v_card.id is not null or coalesce(d.is_annual_card_code, false) then
    if r.persons is distinct from booking._annual_max_persons() then perform booking._err('annual_card_persons', booking._code_msg('annual_card_persons')); end if;
    if exists (select 1 from booking.order_items oi where oi.order_id = p_order_id and oi.kind = 'addon' and oi.quantity > 0) then
      perform booking._err('annual_card_no_addons', booking._code_msg('annual_card_no_addons'));
    end if;
    v_err := booking._annual_rule_check(r.rule_id, v_day, v_card, d);
    if v_err is not null then perform booking._err(v_err, booking._code_msg(v_err)); end if;
    if v_card.id is not null and (select customer_id from booking.orders where id = p_order_id) is distinct from v_card.customer_id then
      perform booking._err('annual_card_customer_mismatch', booking._code_msg('annual_card_customer_mismatch'));
    end if;
    select * into pr from booking._rule_price(r.rule_id, r.persons);
    update booking.order_items set line_total_gross = 0, unit_price_gross = 0,
           discount_amount = case when v_card.id is not null then pr.total else line_total_gross end,
           discount_code_id = d.id
     where order_id = p_order_id and kind = 'reservation';
    update booking.order_items set line_total_gross = 0, discount_amount = line_total_gross where order_id = p_order_id and kind = 'addon';
    update booking.orders set total_gross = 0, discount_code_id = d.id, payment_status = 'paid' where id = p_order_id;
    if d.id is not null then update booking.discount_codes set used_count = used_count + 1 where id = d.id; end if;
    if v_card.id is not null then update booking.reservations set annual_card_id = v_card.id where id = r.id; end if;
    update booking.payments set status = 'cancelled' where order_id = p_order_id and status = 'pending';
    insert into booking.payments(order_id, method, provider, status, amount, paid_at, note, created_by)
    values (p_order_id, 'annual_card', 'manual', 'paid', 0, now(), 'Vuosikortti / koodi ' || v_code, auth.uid());
    return jsonb_build_object('total', 0, 'discount', coalesce(pr.total, v_total), 'discount_code', v_code,
                              'code_type', case when v_card.id is not null then 'annual_card' else 'annual_code' end,
                              'payment_inserted', true);
  end if;

  v_err := booking._discount_state(d);
  if v_err is not null then perform booking._err(v_err, booking._code_msg(v_err)); end if;
  select coalesce(jsonb_agg(jsonb_build_object('key', oi.id, 'product_id', oi.product_id, 'kind', oi.kind, 'gross', oi.line_total_gross) order by oi.id), '[]'::jsonb)
    into v_lines from booking.order_items oi where oi.order_id = p_order_id;
  v_calc := booking._discount_split(d, v_lines);
  v_disc := (v_calc ->> 'discount')::numeric;
  if v_disc <= 0 then perform booking._err('code_not_applicable', booking._code_msg('code_not_applicable')); end if;
  for s in select x from jsonb_array_elements(v_calc -> 'shares') x loop
    update booking.order_items set discount_code_id = d.id, discount_amount = coalesce(discount_amount, 0) + (s ->> 'amount')::numeric,
           line_total_gross = line_total_gross - (s ->> 'amount')::numeric
     where id = (s ->> 'key')::bigint and order_id = p_order_id;
  end loop;
  update booking.orders set discount_code_id = d.id,
         total_gross = coalesce((select sum(line_total_gross) from booking.order_items where order_id = p_order_id), 0)
   where id = p_order_id returning total_gross into v_total;
  update booking.discount_codes set used_count = used_count + 1 where id = d.id;
  if v_total <= 0 then
    update booking.payments set status = 'cancelled' where order_id = p_order_id and status = 'pending';
    -- booking_217: 100 % alennus ei kirjaa 0 €:n paid-maksua (se jäi raporttiin kuittittomana, kun tilauksen summa myöhemmin muuttui).
    update booking.orders set payment_status = 'paid' where id = p_order_id;
    v_inserted := true;
  end if;
  return jsonb_build_object('total', v_total, 'discount', v_disc, 'discount_code', d.code, 'code_type', 'discount', 'payment_inserted', v_inserted);
end $function$;

CREATE OR REPLACE FUNCTION booking._public_buy_annual_card_impl(p_name text, p_email text, p_phone text, p_marketing_consent boolean DEFAULT false, p_locale text DEFAULT 'fi'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_mode text := booking._setting('public_payment_mode', '"pay_later"'::jsonb) #>> '{}'; v_ip text := booking._client_ip();
  v_email text := lower(btrim(coalesce(p_email, ''))); v_name text := btrim(coalesce(p_name, '')); v_phone text := btrim(coalesce(p_phone, ''));
  v_locale text := case when p_locale in ('fi', 'en', 'sv') then p_locale else 'fi' end;
  p kb.products := booking._annual_sale_product(); v_cust bigint; v_order booking.orders; v_status text; v_detail text; v_msg text;
begin
  if not coalesce((booking._setting('annual_card_sale_enabled', 'false'::jsonb) #>> '{}')::boolean, false) or p.id is null then
    return jsonb_build_object('ok', false, 'code', 'sale_disabled', 'message', 'Vuosikorttien verkkomyynti ei ole käytössä');
  end if;
  if v_ip is not null and not booking._rate_limit('annualbuy:ip:' || v_ip, 6, interval '10 minutes') then
    return jsonb_build_object('ok', false, 'code', 'rate_limited', 'message', booking._code_msg('rate_limited'));
  end if;
  if v_email <> '' and not booking._rate_limit('annualbuy:email:' || v_email, 4, interval '10 minutes') then
    return jsonb_build_object('ok', false, 'code', 'rate_limited', 'message', booking._code_msg('rate_limited'));
  end if;
  if char_length(v_name) < 2 or char_length(v_name) > 120 then return jsonb_build_object('ok', false, 'code', 'invalid_name', 'message', 'Anna nimi'); end if;
  if not booking._valid_email(v_email) then return jsonb_build_object('ok', false, 'code', 'invalid_email', 'message', 'Tarkista sähköpostiosoite'); end if;
  if v_phone !~ '^[0-9+()\- ]{6,30}$' then return jsonb_build_object('ok', false, 'code', 'invalid_phone', 'message', 'Tarkista puhelinnumero'); end if;
  v_status := case when v_mode = 'pay_later' then 'confirmed' else 'pending' end;
  begin
    v_cust := booking._upsert_customer(v_name, v_email, v_phone, p_marketing_consent, 'web_annual_card', v_locale,
                                       (booking._setting('marketing_consent_text_version', '"v1"'::jsonb) #>> '{}'));
    insert into booking.orders(customer_id, status, payment_status, total_gross, source_channel, locale)
    values (v_cust, v_status, 'unpaid', p.price, 'web', v_locale) returning * into v_order;
    if v_status = 'confirmed' then update booking.orders set confirmed_at = now() where id = v_order.id; end if;
    insert into booking.order_items(order_id, product_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate, price_breakdown)
    values (v_order.id, p.id, p.name, 'product', 1, p.price, p.price, p.vat_rate, jsonb_build_object('annual_card', true, 'name_en', p.name_en));
    insert into booking.payments(order_id, method, provider, status, amount)
    values (v_order.id, case when v_mode = 'pay_later' then 'pay_later' else 'visma_pay' end, case when v_mode = 'pay_later' then 'manual' else 'visma_pay' end,
            'pending', p.price);
    update booking.orders set payment_status = case when v_mode = 'pay_later' then 'unpaid' else 'pending' end where id = v_order.id;
  exception when sqlstate 'BK001' then
    get stacked diagnostics v_detail = pg_exception_detail, v_msg = message_text;
    return jsonb_build_object('ok', false, 'code', coalesce(v_detail, 'error'), 'message', v_msg);
  end;
  return jsonb_build_object('ok', true, 'order_no', v_order.order_no, 'token', v_order.public_token, 'status', v_status, 'total', p.price,
                            'payment_mode', v_mode, 'payment_url', null, 'note', 'Vuosikortti ja sen koodi myönnetään kun tilaus on maksettu');
end $function$;

CREATE OR REPLACE FUNCTION booking.public_buy_annual_card(p_name text, p_email text, p_phone text, p_marketing_consent boolean DEFAULT false, p_locale text DEFAULT 'fi'::text, p_attribution jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  -- booking_241: p_attribution on valinnainen eikä koskaan kaada tilausta (ks. booking._order_attach_attribution).
  return booking._order_attach_attribution(booking._public_buy_annual_card_impl(p_name => p_name, p_email => p_email, p_phone => p_phone, p_marketing_consent => p_marketing_consent, p_locale => p_locale), p_attribution);
end $function$;

CREATE OR REPLACE FUNCTION booking.public_annual_card_offer()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare p kb.products := booking._annual_sale_product();
begin
  if not coalesce((booking._setting('annual_card_sale_enabled', 'false'::jsonb) #>> '{}')::boolean, false) or p.id is null then
    return jsonb_build_object('ok', true, 'available', false);
  end if;
  return jsonb_build_object('ok', true, 'available', true, 'product_id', p.id, 'name', p.name, 'name_en', p.name_en,
                            'price', p.price, 'vat_rate', p.vat_rate, 'valid_months', 12);
end $function$;

CREATE OR REPLACE FUNCTION booking._annual_card_from_order(p_order_id bigint)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare o booking.orders; n integer; v_today date := (now() at time zone booking._tz())::date; v_from date; v_id bigint;
begin
  select * into o from booking.orders where id = p_order_id;
  if o.id is null or o.customer_id is null or o.payment_status <> 'paid' or o.status in ('cancelled', 'expired') then return null; end if;
  select id into v_id from booking.annual_cards where purchase_order_id = o.id;
  if v_id is not null then return v_id; end if;
  select coalesce(sum(oi.quantity), 0)::int into n from booking.order_items oi join kb.products p on p.id = oi.product_id
   where oi.order_id = o.id and p.category = 'season_card';
  if n < 1 then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended('booking:annual:customer:' || o.customer_id::text, 0));
  -- jatkokortti: alkaa nykyisen (aktiivisen) kortin päättymisen jälkeen
  select greatest(v_today, coalesce(max(a.valid_to) + 1, v_today)) into v_from from booking.annual_cards a
   where a.customer_id = o.customer_id and a.active and a.valid_to >= v_today;
  begin
    insert into booking.annual_cards(customer_id, valid_from, valid_to, active, notes, purchase_order_id)
    values (o.customer_id, v_from, (v_from + interval '1 year' - interval '1 day')::date, true,
            'Verkko-osto, tilaus ' || coalesce(o.order_no::text, o.id::text) || case when n > 1 then format(' (määrä %s: vain yksi kortti myönnetty)', n) else '' end,
            o.id)
    returning id into v_id;
  exception when others then   -- maksun kirjaus ei saa kaatua kortin myöntämiseen; kirjataan audit-lokiin henkilökunnalle
    insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
    values (null, booking._jwt_role(), 'annual_cards', o.id::text, 'annual_card_issue_failed', null,
            jsonb_build_object('order_id', o.id, 'error', sqlerrm));
    return null;
  end;
  return v_id;
end $function$;

CREATE OR REPLACE FUNCTION booking._annual_card_email_trg()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_email text; v_lang text; v_mode text;
begin
  if new.purchase_order_id is not null then   -- ostettu kortti: booking_146:n polku sellaisenaan
    begin
      perform booking._enqueue_email('annual_card_code', new.purchase_order_id, null, null,
                                     'annual_card_code:' || new.id::text, jsonb_build_object('card_id', new.id));
    exception when others then   -- viesti ei saa kaataa kortin myöntämistä eikä maksun kirjausta
      insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
      values (null, booking._jwt_role(), 'annual_cards', new.id::text, 'annual_card_email_failed', null,
              jsonb_build_object('order_id', new.purchase_order_id, 'error', sqlerrm));
    end;
    return new;
  end if;
  -- booking_154: hallinnasta myönnetty kortti
  if coalesce(current_setting('booking.annual_card_email', true), '') = 'skip' then return new; end if;
  if new.active is distinct from true or new.revoked_at is not null or btrim(coalesce(new.code, '')) = '' then return new; end if;
  begin
    select c.email, c.language into v_email, v_lang
      from booking.customers c where c.id = new.customer_id and c.anonymized_at is null;
    if v_email is null or not booking._valid_email(v_email) then return new; end if;
    select mode into v_mode from booking.integration_config where key = 'resend';
    insert into booking.email_outbox(kind, order_id, receipt_id, payment_id, locale, dedupe_key, status, payload)
    values ('annual_card_code', null, null, null, case when lower(coalesce(v_lang, '')) like 'en%' then 'en' else 'fi' end,
            'annual_card_code:' || new.id::text, case when coalesce(v_mode, 'off') = 'off' then 'skipped' else 'pending' end,
            jsonb_build_object('card_id', new.id, 'source', 'admin'))
    on conflict (dedupe_key) do nothing;
  exception when others then
    insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
    values (null, booking._jwt_role(), 'annual_cards', new.id::text, 'annual_card_email_failed', null,
            jsonb_build_object('source', 'admin', 'error', sqlerrm));
  end;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION booking._annual_card_mail(p_outbox_id bigint)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object('card_id', a.id, 'code', a.code, 'valid_from', a.valid_from, 'valid_to', a.valid_to,
           'active', a.active, 'revoked', a.revoked_at is not null,
           'source', case when a.purchase_order_id is null then 'admin' else 'purchase' end,
           'booking_url', rtrim(coalesce(booking._setting('site_base_url') #>> '{}', ''), '/')
                          || case when e.locale = 'en' then '/en/book/' else '/varaa/' end)
    from booking.email_outbox e
    join booking.annual_cards a on a.id = case when e.payload ->> 'card_id' ~ '^[0-9]+$' then (e.payload ->> 'card_id')::bigint end
   where e.id = p_outbox_id;
$function$;

CREATE OR REPLACE FUNCTION booking.public_annual_card_purchase_code(p_token uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare o booking.orders; a booking.annual_cards;
begin
  select * into o from booking.orders where public_token = p_token;
  if o.id is null then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  select * into a from booking.annual_cards where purchase_order_id = o.id;
  if a.id is null then
    return jsonb_build_object('ok', true, 'has_card', exists (select 1 from booking.order_items oi join kb.products p on p.id = oi.product_id
                                                               where oi.order_id = o.id and p.category = 'season_card'), 'code', null);
  end if;
  return jsonb_build_object('ok', true, 'has_card', true, 'code', a.code, 'valid_from', a.valid_from, 'valid_to', a.valid_to, 'active', a.active);
end $function$;

CREATE OR REPLACE FUNCTION booking.admin_annual_card_for_order(p_order_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare o booking.orders; a booking.annual_cards; c booking.customers; e booking.email_outbox; v_has boolean; v_status text;
begin
  if not (booking.has_permission('payments.manage') or booking.has_permission('annual_cards.manage')) then
    perform booking._require_permission('payments.manage');
  end if;
  select * into o from booking.orders where id = p_order_id;
  if o.id is null then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  v_has := exists (select 1 from booking.order_items oi join kb.products p on p.id = oi.product_id
                    where oi.order_id = o.id and p.category = 'season_card');
  select * into a from booking.annual_cards where purchase_order_id = o.id;
  select * into c from booking.customers where id = coalesce(a.customer_id, o.customer_id);
  if a.id is null then
    return jsonb_build_object('ok', true, 'has_season_card', v_has, 'card', null, 'payment_status', o.payment_status,
                              'has_customer', o.customer_id is not null);
  end if;
  select * into e from booking.email_outbox where dedupe_key = 'annual_card_code:' || a.id::text;
  v_status := case when e.id is not null then e.status
                   when c.email is null or not booking._valid_email(c.email) then 'no_email'
                   else 'not_queued' end;
  return jsonb_build_object('ok', true, 'has_season_card', v_has, 'payment_status', o.payment_status, 'has_customer', true,
    'card', jsonb_build_object('id', a.id, 'code', a.code, 'valid_from', a.valid_from, 'valid_to', a.valid_to,
                               'active', a.active, 'revoked', a.revoked_at is not null),
    'email', jsonb_build_object('status', v_status, 'to', case when c.email is not null and booking._valid_email(c.email) then c.email end,
                                'sent_at', e.sent_at, 'queued_at', e.created_at));
end $function$;


revoke all on function booking._public_buy_annual_card_impl(text, text, text, boolean, text) from public, anon, authenticated;
grant execute on function booking._public_buy_annual_card_impl(text, text, text, boolean, text) to service_role;
revoke all on function booking.public_buy_annual_card(text, text, text, boolean, text, jsonb) from public;
grant execute on function booking.public_buy_annual_card(text, text, text, boolean, text, jsonb) to anon, authenticated, service_role;

drop function if exists booking._annual_limit_card(booking.annual_cards, text, text);
drop function if exists booking._annual_card_max_persons(booking.annual_cards);

alter table booking.annual_cards drop constraint if exists annual_cards_no_overlap;
alter table booking.annual_cards add constraint annual_cards_no_overlap
  exclude using gist (customer_id with =, daterange(valid_from, valid_to, '[]') with &&) where (active);
drop index if exists booking.annual_cards_purchase_order_idx;
create unique index if not exists annual_cards_purchase_order_uq on booking.annual_cards (purchase_order_id) where purchase_order_id is not null;
alter table booking.annual_cards drop constraint if exists annual_cards_seats_ck;
alter table booking.annual_cards drop column if exists seats;

notify pgrst, 'reload schema';
