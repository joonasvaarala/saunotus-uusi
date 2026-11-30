-- booking_357_annual_card_holders_start
-- Joonaksen päätökset 30.11.2026 (15.59 ja t1984u):
--  1) Erilliset koodit ('separate'): jokaisella kortilla oma haltija (nimi, sähköposti, puhelin). Kortti kuuluu haltijalle,
--     koodi tarkistetaan haltijan sähköpostia TAI puhelinta vasten. Malli: p_holders jsonb = haltijat 2..N (ostaja = haltija 1)
--     TAI kaikki N haltijaa. Yhteinen koodi ('shared') jää ostajalle.
--  2) Jatkokorttisääntö haltijakohtaisesti: jos haltijalla on voimassa oleva kortti, uusi alkaa sen päättymisen jälkeen.
--  3) Voimassaolon alku: p_start_date (null = heti), sallittu tänään .. tänään + annual_card_max_start_days (oletus 180 pv).
--     Alku = greatest(valittu päivä tai maksupäivä, maksupäivä, haltijan nykyisen kortin valid_to + 1). Voimassa 1 vuosi alusta.
--  4) Vuoro ennen kortin alkua → annual_card_not_started (+ valid_from), myös esikatselussa.
--  Sähköposti: ostajalle yksi viesti kaikista koodeista ja haltijoista; jokainen muu haltija saa oman koodiviestinsä.

-- 1. Viestit / säännöt
create or replace function booking._code_msg(p_code text)
 returns text
 language sql
 immutable
 set search_path to ''
as $function$
  select case p_code
    when 'invalid_code' then 'Koodia ei löytynyt'
    when 'code_inactive' then 'Koodi ei ole käytössä'
    when 'code_not_started' then 'Koodi ei ole vielä voimassa'
    when 'code_expired' then 'Koodi on vanhentunut'
    when 'code_used_up' then 'Koodi on jo käytetty'
    when 'code_not_applicable' then 'Koodi ei koske valittua palvelua'
    when 'annual_card_product' then 'Vuosikortilla voi varata vain yleisiä saunavuoroja'
    when 'annual_card_expired' then 'Vuosikortti ei ole voimassa vuoron päivänä'
    when 'annual_card_not_started' then 'Vuosikortti ei ole vielä voimassa vuoron päivänä'
    when 'annual_card_inactive' then 'Vuosikortti ei ole voimassa'
    when 'annual_card_customer_mismatch' then 'Koodi ei täsmää annettuihin yhteystietoihin'
    when 'annual_card_limit' then 'Vuosikortilla voi olla vain yksi tuleva varaus kerrallaan'
    when 'annual_card_persons' then 'Vuosikorttivaraus on yhdelle henkilölle'
    when 'annual_card_no_addons' then 'Vuosikorttivaraukseen ei voi lisätä lisäpalveluita'
    when 'annual_card_private_only' then 'Vuosikortti on henkilökohtainen (yksityisasiakas)'
    when 'rate_limited' then 'Liian monta yritystä, yritä hetken kuluttua uudelleen'
    else 'Koodia ei voi käyttää' end
$function$;

create or replace function booking._annual_rule_check(p_rule_id bigint, p_date date, p_card booking.annual_cards, p_code booking.discount_codes)
 returns text
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare r booking.schedule_rules; v_today date := (now() at time zone booking._tz())::date;
begin
  select * into r from booking.schedule_rules where id = p_rule_id;
  if r.id is null or r.mode is distinct from 'shared' or not (r.product_id = any (booking._annual_product_ids())) then return 'annual_card_product'; end if;
  if p_card.id is not null then
    if not p_card.active or p_card.revoked_at is not null then return 'annual_card_inactive'; end if;
    -- booking_357: vuoro ennen kortin alkua → oma virhe
    if p_date is not null and p_date < p_card.valid_from then return 'annual_card_not_started'; end if;
    if p_date is not null and p_date > p_card.valid_to then return 'annual_card_expired'; end if;
    if p_card.valid_to < v_today then return 'annual_card_expired'; end if;
  else
    if booking._discount_state(p_code) is not null then return booking._discount_state(p_code); end if;
    if p_date is not null and p_code.valid_to is not null and p_date > p_code.valid_to then return 'annual_card_expired'; end if;
  end if;
  return null;
end $function$;

create or replace function booking._annual_max_start_days()
 returns integer
 language sql
 stable security definer
 set search_path to ''
as $function$
  select least(greatest(coalesce((booking._setting('annual_card_max_start_days', '180'::jsonb) #>> '{}')::int, 180), 0), 366)
$function$;
revoke all on function booking._annual_max_start_days() from public, anon, authenticated, service_role;

-- 2. Osto: haltijat + alkupäivä
drop function if exists booking.public_buy_annual_card(text, text, text, boolean, text, jsonb, integer, text);
drop function if exists booking._public_buy_annual_card_impl(text, text, text, boolean, text, integer, text);

create or replace function booking._public_buy_annual_card_impl(p_name text, p_email text, p_phone text, p_marketing_consent boolean DEFAULT false,
  p_locale text DEFAULT 'fi'::text, p_quantity integer DEFAULT 1, p_code_mode text DEFAULT 'shared'::text,
  p_holders jsonb DEFAULT NULL::jsonb, p_start_date date DEFAULT NULL::date)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_mode text := booking._setting('public_payment_mode', '"pay_later"'::jsonb) #>> '{}'; v_ip text := booking._client_ip();
  v_email text := lower(btrim(coalesce(p_email, ''))); v_name text := btrim(coalesce(p_name, '')); v_phone text := btrim(coalesce(p_phone, ''));
  v_locale text := case when p_locale in ('fi', 'en', 'sv') then p_locale else 'fi' end;
  p kb.products := booking._annual_sale_product(); v_cust bigint; v_order booking.orders; v_status text; v_detail text; v_msg text;
  v_qty integer := coalesce(p_quantity, 1); v_cmode text := lower(btrim(coalesce(nullif(p_code_mode, ''), 'shared')));
  v_maxq integer := least(greatest(coalesce((booking._setting('annual_card_max_quantity', '10'::jsonb) #>> '{}')::int, 10), 1), 10);
  v_total numeric;
  -- booking_357
  v_today date := (now() at time zone booking._tz())::date; v_maxs integer := booking._annual_max_start_days();
  v_h jsonb := '[]'::jsonb; v_hn text; v_he text; v_hp text; i integer; v_hids bigint[] := '{}'; v_hid bigint; v_hout jsonb := '[]'::jsonb;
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
  if v_qty < 1 or v_qty > v_maxq then
    return jsonb_build_object('ok', false, 'code', 'invalid_quantity', 'message', format('Vuosikortteja voi ostaa kerralla 1–%s', v_maxq), 'max_quantity', v_maxq);
  end if;
  if v_cmode not in ('shared', 'separate') then
    return jsonb_build_object('ok', false, 'code', 'invalid_code_mode', 'message', 'Valitse yhteinen koodi tai oma koodi jokaiselle');
  end if;
  if v_qty = 1 then v_cmode := 'shared'; end if;
  if p_start_date is not null and (p_start_date < v_today or p_start_date > v_today + v_maxs) then
    return jsonb_build_object('ok', false, 'code', 'invalid_start_date',
      'message', format('Valitse alkupäivä väliltä %s–%s', to_char(v_today, 'DD.MM.YYYY'), to_char(v_today + v_maxs, 'DD.MM.YYYY')),
      'min_start_date', v_today, 'max_start_date', v_today + v_maxs);
  end if;
  if char_length(v_name) < 2 or char_length(v_name) > 120 then return jsonb_build_object('ok', false, 'code', 'invalid_name', 'message', 'Anna nimi'); end if;
  if not booking._valid_email(v_email) then return jsonb_build_object('ok', false, 'code', 'invalid_email', 'message', 'Tarkista sähköpostiosoite'); end if;
  if v_phone !~ '^[0-9+()\- ]{6,30}$' then return jsonb_build_object('ok', false, 'code', 'invalid_phone', 'message', 'Tarkista puhelinnumero'); end if;

  -- booking_357: erillisten koodien haltijat. p_holders = haltijat 2..N (ostaja = haltija 1) tai kaikki N.
  if v_cmode = 'separate' then
    v_h := case when jsonb_typeof(p_holders) = 'array' then p_holders else '[]'::jsonb end;
    if jsonb_array_length(v_h) = v_qty - 1 then
      v_h := jsonb_build_array(jsonb_build_object('name', v_name, 'email', v_email, 'phone', v_phone)) || v_h;
    elsif jsonb_array_length(v_h) <> v_qty then
      return jsonb_build_object('ok', false, 'code', 'invalid_holders',
        'message', format('Anna jokaisen kortinhaltijan nimi, sähköposti ja puhelinnumero (%s haltijaa)', v_qty),
        'holders_expected', v_qty - 1, 'holders_expected_all', v_qty);
    end if;
    for i in 1..v_qty loop
      continue when jsonb_typeof(v_h -> (i - 1)) = 'object';
      return jsonb_build_object('ok', false, 'code', 'invalid_holders', 'message', format('Kortinhaltija %s: tiedot puuttuvat', i), 'holder_index', i);
    end loop;
    for i in 1..v_qty loop
      v_hn := btrim(coalesce(v_h -> (i - 1) ->> 'name', '')); v_he := lower(btrim(coalesce(v_h -> (i - 1) ->> 'email', '')));
      v_hp := btrim(coalesce(v_h -> (i - 1) ->> 'phone', ''));
      if char_length(v_hn) < 2 or char_length(v_hn) > 120 then
        return jsonb_build_object('ok', false, 'code', 'holder_invalid_name', 'message', format('Kortinhaltija %s: anna nimi', i), 'holder_index', i);
      end if;
      if not booking._valid_email(v_he) then
        return jsonb_build_object('ok', false, 'code', 'holder_invalid_email', 'message', format('Kortinhaltija %s: tarkista sähköpostiosoite', i), 'holder_index', i);
      end if;
      if v_hp !~ '^[0-9+()\- ]{6,30}$' then
        return jsonb_build_object('ok', false, 'code', 'holder_invalid_phone', 'message', format('Kortinhaltija %s: tarkista puhelinnumero', i), 'holder_index', i);
      end if;
      if exists (select 1 from jsonb_array_elements(v_h) with ordinality x(e, n)
                  where x.n < i and lower(btrim(coalesce(x.e ->> 'email', ''))) = v_he) then
        return jsonb_build_object('ok', false, 'code', 'holder_duplicate',
          'message', format('Kortinhaltija %s: sama sähköposti kuin toisella haltijalla. Jokaisella kortilla on oma haltija.', i), 'holder_index', i);
      end if;
      v_h := jsonb_set(v_h, array[(i - 1)::text], jsonb_build_object('name', v_hn, 'email', v_he, 'phone', v_hp));
    end loop;
  end if;

  v_status := case when v_mode = 'pay_later' then 'confirmed' else 'pending' end;
  v_total := p.price * v_qty;
  begin
    v_cust := booking._upsert_customer(v_name, v_email, v_phone, p_marketing_consent, 'web_annual_card', v_locale,
                                       (booking._setting('marketing_consent_text_version', '"v1"'::jsonb) #>> '{}'));
    if v_cmode = 'separate' then
      for i in 1..v_qty loop
        if v_h -> (i - 1) ->> 'email' = v_email then v_hid := v_cust;
        else
          v_hid := booking._upsert_customer(v_h -> (i - 1) ->> 'name', v_h -> (i - 1) ->> 'email', v_h -> (i - 1) ->> 'phone', false,
                                            'web_annual_card_holder', v_locale, null);
        end if;
        v_hids := v_hids || v_hid;
        v_hout := v_hout || jsonb_build_array(jsonb_build_object('index', i, 'name', v_h -> (i - 1) ->> 'name', 'is_buyer', v_hid = v_cust));
      end loop;
    end if;
    insert into booking.orders(customer_id, status, payment_status, total_gross, source_channel, locale)
    values (v_cust, v_status, 'unpaid', v_total, 'web', v_locale) returning * into v_order;
    if v_status = 'confirmed' then update booking.orders set confirmed_at = now() where id = v_order.id; end if;
    insert into booking.order_items(order_id, product_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate, price_breakdown)
    values (v_order.id, p.id, p.name, 'product', v_qty, p.price, v_total, p.vat_rate,
            jsonb_build_object('annual_card', true, 'name_en', p.name_en, 'quantity', v_qty, 'code_mode', v_cmode, 'start_date', p_start_date)
            || case when v_cmode = 'separate' then jsonb_build_object('holder_customer_ids', to_jsonb(v_hids)) else '{}'::jsonb end);
    insert into booking.payments(order_id, method, provider, status, amount)
    values (v_order.id, case when v_mode = 'pay_later' then 'pay_later' else 'visma_pay' end, case when v_mode = 'pay_later' then 'manual' else 'visma_pay' end,
            'pending', v_total);
    update booking.orders set payment_status = case when v_mode = 'pay_later' then 'unpaid' else 'pending' end where id = v_order.id;
  exception when sqlstate 'BK001' then
    get stacked diagnostics v_detail = pg_exception_detail, v_msg = message_text;
    return jsonb_build_object('ok', false, 'code', coalesce(v_detail, 'error'), 'message', v_msg);
  end;
  return jsonb_build_object('ok', true, 'order_no', v_order.order_no, 'token', v_order.public_token, 'status', v_status, 'total', v_total,
                            'payment_mode', v_mode, 'payment_url', null,
                            'quantity', v_qty, 'unit_price', p.price, 'code_mode', v_cmode, 'start_date', p_start_date,
                            'holders', case when v_cmode = 'separate' then v_hout else null end,
                            'max_persons', case when v_cmode = 'shared' then v_qty * booking._annual_max_persons() else booking._annual_max_persons() end,
                            'note', case when v_qty > 1 then 'Vuosikortit ja koodit myönnetään kun tilaus on maksettu'
                                         else 'Vuosikortti ja sen koodi myönnetään kun tilaus on maksettu' end);
end $function$;

create or replace function booking.public_buy_annual_card(p_name text, p_email text, p_phone text, p_marketing_consent boolean DEFAULT false,
  p_locale text DEFAULT 'fi'::text, p_attribution jsonb DEFAULT NULL::jsonb, p_quantity integer DEFAULT 1, p_code_mode text DEFAULT 'shared'::text,
  p_holders jsonb DEFAULT NULL::jsonb, p_start_date date DEFAULT NULL::date)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  -- booking_241: p_attribution on valinnainen eikä koskaan kaada tilausta (ks. booking._order_attach_attribution).
  -- booking_356: p_quantity (1–10), p_code_mode ('shared' oletus | 'separate').
  -- booking_357: p_holders (separate: haltijat 2..N tai 1..N, [{name,email,phone}]), p_start_date (null = heti).
  return booking._order_attach_attribution(booking._public_buy_annual_card_impl(p_name => p_name, p_email => p_email, p_phone => p_phone,
           p_marketing_consent => p_marketing_consent, p_locale => p_locale, p_quantity => p_quantity, p_code_mode => p_code_mode,
           p_holders => p_holders, p_start_date => p_start_date), p_attribution);
end $function$;

revoke all on function booking._public_buy_annual_card_impl(text, text, text, boolean, text, integer, text, jsonb, date) from public, anon, authenticated;
grant execute on function booking._public_buy_annual_card_impl(text, text, text, boolean, text, integer, text, jsonb, date) to service_role;
revoke all on function booking.public_buy_annual_card(text, text, text, boolean, text, jsonb, integer, text, jsonb, date) from public;
grant execute on function booking.public_buy_annual_card(text, text, text, boolean, text, jsonb, integer, text, jsonb, date) to anon, authenticated, service_role;

create or replace function booking.public_annual_card_offer()
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare p kb.products := booking._annual_sale_product(); v_today date := (now() at time zone booking._tz())::date;
begin
  if not coalesce((booking._setting('annual_card_sale_enabled', 'false'::jsonb) #>> '{}')::boolean, false) or p.id is null then
    return jsonb_build_object('ok', true, 'available', false);
  end if;
  return jsonb_build_object('ok', true, 'available', true, 'product_id', p.id, 'name', p.name, 'name_en', p.name_en,
                            'price', p.price, 'vat_rate', p.vat_rate, 'valid_months', 12,
                            'max_quantity', least(greatest(coalesce((booking._setting('annual_card_max_quantity', '10'::jsonb) #>> '{}')::int, 10), 1), 10),
                            'code_modes', jsonb_build_array('shared', 'separate'), 'default_code_mode', 'shared',
                            'max_persons_per_card', booking._annual_max_persons(),
                            -- booking_357
                            'max_start_days', booking._annual_max_start_days(), 'min_start_date', v_today,
                            'max_start_date', v_today + booking._annual_max_start_days(), 'separate_requires_holders', true);
end $function$;

-- 3. Kortin myöntäminen: haltijat, alkupäivä, haltijakohtainen jatkokortti, haltijaviestit
create or replace function booking._annual_card_from_order(p_order_id bigint)
 returns bigint
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare o booking.orders; n integer; v_today date := (now() at time zone booking._tz())::date; v_from date; v_id bigint;
  v_cmode text; v_ids bigint[] := '{}'; v_new bigint; v_seats integer; v_prev text; i integer;
  v_bd jsonb; v_start date; v_hids bigint[] := '{}'; v_holder bigint; v_rmode text; c booking.customers;
begin
  select * into o from booking.orders where id = p_order_id;
  if o.id is null or o.customer_id is null or o.payment_status <> 'paid' or o.status in ('cancelled', 'expired') then return null; end if;
  select min(id) into v_id from booking.annual_cards where purchase_order_id = o.id;
  if v_id is not null then return v_id; end if;
  select coalesce(sum(oi.quantity), 0)::int,
         case when bool_or(oi.price_breakdown ->> 'code_mode' = 'separate') then 'separate' else 'shared' end,
         (array_agg(oi.price_breakdown order by (oi.price_breakdown ->> 'code_mode' = 'separate') desc, oi.id))[1]
    into n, v_cmode, v_bd
    from booking.order_items oi join kb.products p on p.id = oi.product_id
   where oi.order_id = o.id and p.category = 'season_card';
  if n < 1 then return null; end if;
  if n = 1 then v_cmode := 'shared'; end if;
  -- booking_357: alku = greatest(valittu päivä tai tänään, tänään); haltijakohtainen jatkokortti alla
  v_start := greatest(coalesce(case when coalesce(v_bd ->> 'start_date', '') ~ '^\d{4}-\d{2}-\d{2}$' then (v_bd ->> 'start_date')::date end, v_today), v_today);
  if v_cmode = 'separate' and jsonb_typeof(v_bd -> 'holder_customer_ids') = 'array' then
    select coalesce(array_agg(x::bigint order by ord), '{}') into v_hids
      from jsonb_array_elements_text(v_bd -> 'holder_customer_ids') with ordinality t(x, ord) where x ~ '^\d{1,18}$';
  end if;
  begin
    if v_cmode = 'separate' then
      v_prev := current_setting('booking.annual_card_email', true);
      perform set_config('booking.annual_card_email', 'skip_purchase', true);
      for i in 1..n loop
        v_holder := coalesce(v_hids[i], o.customer_id);
        if not exists (select 1 from booking.customers where id = v_holder and anonymized_at is null) then v_holder := o.customer_id; end if;
        perform pg_advisory_xact_lock(hashtextextended('booking:annual:customer:' || v_holder::text, 0));
        select greatest(v_start, coalesce(max(a.valid_to) + 1, v_start)) into v_from from booking.annual_cards a
         where a.customer_id = v_holder and a.active and a.valid_to >= v_start and a.purchase_order_id is distinct from o.id;
        insert into booking.annual_cards(customer_id, valid_from, valid_to, active, notes, purchase_order_id, seats)
        values (v_holder, v_from, (v_from + interval '1 year' - interval '1 day')::date, true,
                'Verkko-osto, tilaus ' || coalesce(o.order_no::text, o.id::text) || format(' (oma koodi, kortti %s/%s)', i, n), o.id, 1)
        returning id into v_new;
        v_ids := v_ids || v_new;
      end loop;
      perform set_config('booking.annual_card_email', coalesce(v_prev, ''), true);
      begin   -- ostajalle yksi viesti kaikista koodeista
        perform booking._enqueue_email('annual_card_code', o.id, null, null, 'annual_card_code:order:' || o.id::text,
                                       jsonb_build_object('card_id', v_ids[1], 'card_ids', to_jsonb(v_ids)));
        -- muut haltijat: oma koodiviesti (order_id null, vastaanottaja _annual_card_admin_to)
        select mode into v_rmode from booking.integration_config where key = 'resend';
        for i in 1..array_length(v_ids, 1) loop
          select c2.* into c from booking.customers c2 join booking.annual_cards a on a.customer_id = c2.id where a.id = v_ids[i];
          continue when c.id is null or c.id = o.customer_id or c.anonymized_at is not null or not coalesce(booking._valid_email(c.email), false);
          insert into booking.email_outbox(kind, order_id, receipt_id, payment_id, locale, dedupe_key, status, payload)
          values ('annual_card_code', null, null, null, coalesce(nullif(o.locale, ''), 'fi'), 'annual_card_code:holder:' || v_ids[i]::text,
                  case when coalesce(v_rmode, 'off') = 'off' then 'skipped' else 'pending' end,
                  jsonb_build_object('card_id', v_ids[i], 'source', 'holder', 'order_id', o.id))
          on conflict (dedupe_key) do nothing;
        end loop;
      exception when others then   -- viesti ei saa kaataa korttien myöntämistä
        insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
        values (null, booking._jwt_role(), 'annual_cards', v_ids[1]::text, 'annual_card_email_failed', null,
                jsonb_build_object('order_id', o.id, 'card_ids', to_jsonb(v_ids), 'error', sqlerrm));
      end;
    else
      perform pg_advisory_xact_lock(hashtextextended('booking:annual:customer:' || o.customer_id::text, 0));
      select greatest(v_start, coalesce(max(a.valid_to) + 1, v_start)) into v_from from booking.annual_cards a
       where a.customer_id = o.customer_id and a.active and a.valid_to >= v_start;
      v_seats := least(n, 10);
      insert into booking.annual_cards(customer_id, valid_from, valid_to, active, notes, purchase_order_id, seats)
      values (o.customer_id, v_from, (v_from + interval '1 year' - interval '1 day')::date, true,
              'Verkko-osto, tilaus ' || coalesce(o.order_no::text, o.id::text)
                || case when n > 1 then format(' (yhteinen koodi, %s henkilöä)', v_seats) else '' end
                || case when n > 10 then format(' – ostettu määrä %s, paikkoja enintään 10: tarkista', n) else '' end,
              o.id, v_seats)
      returning id into v_new;
      v_ids := array[v_new];
    end if;
    v_id := v_ids[1];
    if n > 1 or v_start > v_today then
      insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
      values (null, booking._jwt_role(), 'annual_cards', v_id::text, 'annual_card_issued_multi', null,
              jsonb_build_object('order_id', o.id, 'quantity', n, 'code_mode', v_cmode, 'card_ids', to_jsonb(v_ids),
                                 'start_date', v_bd ->> 'start_date', 'holder_customer_ids', to_jsonb(v_hids)));
    end if;
  exception when others then
    insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
    values (null, booking._jwt_role(), 'annual_cards', o.id::text, 'annual_card_issue_failed', null,
            jsonb_build_object('order_id', o.id, 'error', sqlerrm));
    return null;
  end;
  return v_id;
end $function$;

-- Haltijaviestin vastaanottaja = kortin haltija (kuten hallinnan korteissa)
create or replace function booking._annual_card_admin_to(p_outbox_id bigint)
 returns jsonb
 language sql
 stable security definer
 set search_path to ''
as $function$
  select jsonb_build_object('to', case when booking._valid_email(c.email) then c.email end, 'to_name', c.name)
    from booking.email_outbox e
    join booking.annual_cards a on a.id = case when e.payload ->> 'card_id' ~ '^[0-9]+$' then (e.payload ->> 'card_id')::bigint end
    join booking.customers c on c.id = a.customer_id and c.anonymized_at is null
   where e.id = p_outbox_id and e.order_id is null
     and (a.purchase_order_id is null or e.payload ->> 'source' = 'holder');
$function$;

-- Viestin data: haltijat mukaan. Haltijaviestissä source = 'admin' (nykyinen pohja: "Sinulle on myönnetty vuosikortti"),
-- recipient_role kertoo oikean roolin ('buyer' | 'holder' | 'admin').
create or replace function booking._annual_card_mail(p_outbox_id bigint)
 returns jsonb
 language sql
 stable security definer
 set search_path to ''
as $function$
  select jsonb_build_object('card_id', a.id, 'code', case when g.n > 1 then g.joined else a.code end,
           'valid_from', a.valid_from, 'valid_to', a.valid_to,
           'active', a.active, 'revoked', a.revoked_at is not null,
           'source', case when a.purchase_order_id is null or e.payload ->> 'source' = 'holder' then 'admin' else 'purchase' end,
           'recipient_role', case when e.payload ->> 'source' = 'holder' then 'holder' when a.purchase_order_id is null then 'admin' else 'buyer' end,
           'booking_url', rtrim(coalesce(booking._setting('site_base_url') #>> '{}', ''), '/')
                          || case when e.locale = 'en' then '/en/book/' else '/varaa/' end,
           'seats', a.seats, 'max_persons', booking._annual_card_max_persons(a),
           'starts_later', a.valid_from > (now() at time zone booking._tz())::date,
           'holder_name', hc.name,
           'code_mode', case when g.n > 1 then 'separate' else 'shared' end, 'card_count', g.n, 'codes', g.codes)
    from booking.email_outbox e
    join booking.annual_cards a on a.id = case when e.payload ->> 'card_id' ~ '^[0-9]+$' then (e.payload ->> 'card_id')::bigint end
    left join booking.customers hc on hc.id = a.customer_id and hc.anonymized_at is null
    cross join lateral (
      select count(*)::int n, string_agg(s.code, ', ' order by s.id) joined,
             jsonb_agg(jsonb_build_object('card_id', s.id, 'code', s.code, 'valid_from', s.valid_from, 'valid_to', s.valid_to,
                                          'seats', s.seats, 'max_persons', booking._annual_card_max_persons(s),
                                          'active', s.active and s.revoked_at is null,
                                          'holder_name', sc.name, 'holder_is_buyer', s.customer_id = o.customer_id) order by s.id) codes
        from booking.annual_cards s
        left join booking.customers sc on sc.id = s.customer_id and sc.anonymized_at is null
        left join booking.orders o on o.id = s.purchase_order_id
       where s.id = a.id
          or (jsonb_typeof(e.payload -> 'card_ids') = 'array'
              and s.purchase_order_id is not distinct from a.purchase_order_id
              and s.id::text in (select x from jsonb_array_elements_text(e.payload -> 'card_ids') x))) g
   where e.id = p_outbox_id;
$function$;

create or replace function booking.public_annual_card_purchase_code(p_token uuid)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare o booking.orders; a booking.annual_cards; v_n int; v_codes jsonb; v_joined text; v_qty int; v_cmode text; v_start text;
begin
  select * into o from booking.orders where public_token = p_token;
  if o.id is null then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  select * into a from booking.annual_cards where purchase_order_id = o.id order by id limit 1;
  if a.id is null then
    select sum(oi.quantity)::int, case when bool_or(oi.price_breakdown ->> 'code_mode' = 'separate') then 'separate' else 'shared' end,
           max(oi.price_breakdown ->> 'start_date')
      into v_qty, v_cmode, v_start
      from booking.order_items oi join kb.products p on p.id = oi.product_id
     where oi.order_id = o.id and p.category = 'season_card';
    return jsonb_build_object('ok', true, 'has_card', v_qty is not null, 'code', null, 'codes', '[]'::jsonb,
                              'quantity', v_qty, 'code_mode', case when coalesce(v_qty, 1) > 1 then v_cmode else 'shared' end,
                              'start_date', v_start);
  end if;
  select count(*)::int, string_agg(s.code, ', ' order by s.id),
         jsonb_agg(jsonb_build_object('code', s.code, 'valid_from', s.valid_from, 'valid_to', s.valid_to, 'active', s.active,
                                      'seats', s.seats, 'max_persons', booking._annual_card_max_persons(s),
                                      'holder_name', sc.name, 'holder_is_buyer', s.customer_id = o.customer_id) order by s.id)
    into v_n, v_joined, v_codes
    from booking.annual_cards s left join booking.customers sc on sc.id = s.customer_id and sc.anonymized_at is null
   where s.purchase_order_id = o.id;
  return jsonb_build_object('ok', true, 'has_card', true, 'code', case when v_n > 1 then v_joined else a.code end,
                            'valid_from', a.valid_from, 'valid_to', a.valid_to, 'active', a.active,
                            'seats', a.seats, 'max_persons', booking._annual_card_max_persons(a),
                            'code_mode', case when v_n > 1 then 'separate' else 'shared' end, 'card_count', v_n, 'codes', v_codes);
end $function$;

create or replace function booking.admin_annual_card_for_order(p_order_id bigint)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare o booking.orders; a booking.annual_cards; c booking.customers; e booking.email_outbox; v_has boolean; v_status text; v_cards jsonb;
begin
  if not (booking.has_permission('payments.manage') or booking.has_permission('annual_cards.manage')) then
    perform booking._require_permission('payments.manage');
  end if;
  select * into o from booking.orders where id = p_order_id;
  if o.id is null then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  v_has := exists (select 1 from booking.order_items oi join kb.products p on p.id = oi.product_id
                    where oi.order_id = o.id and p.category = 'season_card');
  select * into a from booking.annual_cards where purchase_order_id = o.id order by id limit 1;
  select * into c from booking.customers where id = o.customer_id;
  if a.id is null then
    return jsonb_build_object('ok', true, 'has_season_card', v_has, 'card', null, 'cards', '[]'::jsonb, 'payment_status', o.payment_status,
                              'has_customer', o.customer_id is not null);
  end if;
  select jsonb_agg(jsonb_build_object('id', s.id, 'code', s.code, 'valid_from', s.valid_from, 'valid_to', s.valid_to,
                                      'active', s.active, 'revoked', s.revoked_at is not null, 'seats', s.seats,
                                      'max_persons', booking._annual_card_max_persons(s),
                                      'holder', jsonb_build_object('customer_id', s.customer_id, 'name', hc.name, 'email', hc.email, 'phone', hc.phone,
                                                                   'is_buyer', s.customer_id = o.customer_id),
                                      'holder_email_status', (select he.status from booking.email_outbox he where he.dedupe_key = 'annual_card_code:holder:' || s.id::text))
                   order by s.id)
    into v_cards from booking.annual_cards s left join booking.customers hc on hc.id = s.customer_id
   where s.purchase_order_id = o.id;
  select * into e from booking.email_outbox
   where dedupe_key in ('annual_card_code:' || a.id::text, 'annual_card_code:order:' || o.id::text) order by id limit 1;
  v_status := case when e.id is not null then e.status
                   when c.email is null or not booking._valid_email(c.email) then 'no_email'
                   else 'not_queued' end;
  return jsonb_build_object('ok', true, 'has_season_card', v_has, 'payment_status', o.payment_status, 'has_customer', true,
    'card', jsonb_build_object('id', a.id, 'code', a.code, 'valid_from', a.valid_from, 'valid_to', a.valid_to,
                               'active', a.active, 'revoked', a.revoked_at is not null, 'seats', a.seats,
                               'max_persons', booking._annual_card_max_persons(a)),
    'cards', v_cards, 'code_mode', case when jsonb_array_length(v_cards) > 1 then 'separate' else 'shared' end,
    'email', jsonb_build_object('status', v_status, 'to', case when c.email is not null and booking._valid_email(c.email) then c.email end,
                                'sent_at', e.sent_at, 'queued_at', e.created_at));
end $function$;

-- 4. Varauspolku: annual_card_not_started (+ valid_from). md5-vartioidut korvaukset booking_356-tilasta.
do $patch$
declare v_fn regprocedure; v_md5 text; d text; v_old text; v_new text;
begin
  v_fn := 'booking.reservations_validate()'::regprocedure; v_md5 := 'a6152c918b1f6aa97255ae8fa82f3466';
  d := pg_get_functiondef(v_fn);
  if md5(d) <> v_md5 then raise exception 'booking_357: % on muuttunut (md5 %), ei korvata', v_fn, md5(d); end if;
  v_old := $o$    if (new.starts_at at time zone booking._tz())::date not between v_card.valid_from and v_card.valid_to then$o$;
  v_new := $n$    -- booking_357: vuoro ennen kortin alkua
    if (new.starts_at at time zone booking._tz())::date < v_card.valid_from then
      perform booking._err('annual_card_not_started', format('Vuosikortti on voimassa %s alkaen', to_char(v_card.valid_from, 'DD.MM.YYYY')));
    end if;
    if (new.starts_at at time zone booking._tz())::date not between v_card.valid_from and v_card.valid_to then$n$;
  if position(v_old in d) = 0 then raise exception 'booking_357: reservations_validate fragmentti puuttuu'; end if;
  d := replace(d, v_old, v_new);
  execute d;

  v_fn := 'booking._public_create_booking_code_impl(bigint,date,integer,text,text,text,boolean,text,text,text,jsonb,jsonb,text)'::regprocedure;
  v_md5 := '564874bc47843b6cf1d18731836d7744';
  d := pg_get_functiondef(v_fn);
  if md5(d) <> v_md5 then raise exception 'booking_357: % on muuttunut (md5 %), ei korvata', v_fn, md5(d); end if;
  v_old := $o$             case when v_card.id is not null then booking._annual_card_max_persons(v_card) else booking._annual_max_persons() end) else '{}'::jsonb end;$o$;
  v_new := $n$             case when v_card.id is not null then booking._annual_card_max_persons(v_card) else booking._annual_max_persons() end) else '{}'::jsonb end
        || case when v_err = 'annual_card_not_started' and v_card.id is not null then jsonb_build_object('valid_from', v_card.valid_from,
             'message', format('Vuosikortti on voimassa %s alkaen', to_char(v_card.valid_from, 'DD.MM.YYYY'))) else '{}'::jsonb end;$n$;
  if position(v_old in d) = 0 then raise exception 'booking_357: code_impl fragmentti puuttuu'; end if;
  d := replace(d, v_old, v_new);
  execute d;

  v_fn := 'booking.public_preview_code(text,bigint,date,integer,jsonb,text,text)'::regprocedure; v_md5 := 'a45f4a9c673044cfc8cec54bbb5d1330';
  d := pg_get_functiondef(v_fn);
  if md5(d) <> v_md5 then raise exception 'booking_357: % on muuttunut (md5 %), ei korvata', v_fn, md5(d); end if;
  v_old := $o$then v_err := 'annual_card_limit'; end if;
    if v_err is not null then return jsonb_build_object('ok', false, 'code', v_err, 'message', booking._code_msg(v_err)); end if;$o$;
  v_new := $n$then v_err := 'annual_card_limit'; end if;
    if v_err is not null then
      return jsonb_build_object('ok', false, 'code', v_err, 'message', booking._code_msg(v_err))
        || case when v_err = 'annual_card_not_started' and v_card.id is not null then jsonb_build_object('valid_from', v_card.valid_from,
             'message', format('Vuosikortti on voimassa %s alkaen', to_char(v_card.valid_from, 'DD.MM.YYYY'))) else '{}'::jsonb end;
    end if;$n$;
  if position(v_old in d) = 0 then raise exception 'booking_357: preview fragmentti 1 puuttuu'; end if;
  d := replace(d, v_old, v_new);
  v_old := $o$      'seats', coalesce(v_card.seats, 1),$o$;
  v_new := $n$      'seats', coalesce(v_card.seats, 1), 'valid_from', v_card.valid_from,$n$;
  if position(v_old in d) = 0 then raise exception 'booking_357: preview fragmentti 2 puuttuu'; end if;
  d := replace(d, v_old, v_new);
  execute d;
end $patch$;

notify pgrst, 'reload schema';
