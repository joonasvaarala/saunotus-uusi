-- booking_356_annual_card_multi_seat
-- Joonaksen päätös 30.11.2026 (t1982u + vastaus t1982s8400): kun vuosikortteja ostetaan kerralla ≥ 2, kassa kysyy
-- yhden yhteisen koodin vai oman koodin jokaiselle kortille. Oletus = yhteinen koodi.
--   shared   : yksi annual_cards-rivi, seats = N. Koodilla voi varata 1..N × annual_card_max_persons henkilöä (0 €),
--              edelleen vain yksi tuleva varaus kerrallaan (annual_card_limit), vain yleiset vuorot (annual_card_product).
--   separate : N annual_cards-riviä (seats 1), jokaisella oma nisäkäskoodi (booking_354), kaikki koodit yhdessä sähköpostissa.
-- Taaksepäin yhteensopiva: p_quantity oletus 1, p_code_mode oletus 'shared' → nykyinen yhden kortin osto toimii kuten ennen.
-- Omistajatarkistus (booking_355: sähköposti TAI puhelin) ennallaan.

-- 1. Taulu: paikkamäärä, ostotilauksen indeksi (ei enää uniikki), päällekkäisyyssääntö sallii saman oston sisarkortit
alter table booking.annual_cards add column if not exists seats integer not null default 1;
alter table booking.annual_cards drop constraint if exists annual_cards_seats_ck;
alter table booking.annual_cards add constraint annual_cards_seats_ck check (seats between 1 and 10);
comment on column booking.annual_cards.seats is 'booking_356: yhteiskoodin henkilöpaikat (ostettu määrä). Varauksen max henkilöt = seats × annual_card_max_persons.';

drop index if exists booking.annual_cards_purchase_order_uq;
create index if not exists annual_cards_purchase_order_idx on booking.annual_cards (purchase_order_id) where purchase_order_id is not null;

-- Sama asiakas ei voi omistaa päällekkäisiä aktiivisia kortteja, PAITSI saman ostotilauksen erilliset koodit (separate).
-- coalesce(purchase_order_id, -id): hallinnan kortit (ei tilausta) saavat oman negatiivisen avaimen → käytös ennallaan.
alter table booking.annual_cards drop constraint if exists annual_cards_no_overlap;
alter table booking.annual_cards add constraint annual_cards_no_overlap
  exclude using gist (customer_id with =, daterange(valid_from, valid_to, '[]') with &&, (coalesce(purchase_order_id, -id)) with <>)
  where (active);

-- 2. Apufunktiot
create or replace function booking._annual_card_max_persons(p_card booking.annual_cards)
 returns integer
 language sql
 stable security definer
 set search_path to ''
as $function$
  select greatest(coalesce(p_card.seats, 1), 1) * booking._annual_max_persons()
$function$;

-- Henkilökohtaisen kortin "yksi tuleva varaus" -tarkistus. Sama kuin _annual_limit(card.customer_id, email, phone), mutta
-- saman ostotilauksen erilliset sisarkortit eivät rajoita toisiaan (jokaisella oma tuleva varaus).
create or replace function booking._annual_limit_card(p_card booking.annual_cards, p_email text, p_phone text)
 returns boolean
 language sql
 stable security definer
 set search_path to ''
as $function$
  select exists (
    select 1 from booking.reservations r join booking.orders o on o.id = r.order_id
      left join booking.customers c on c.id = o.customer_id
      left join booking.discount_codes d on d.id = o.discount_code_id
      left join booking.annual_cards s on s.id = r.annual_card_id
     where r.starts_at > now() and booking._res_active(r.status, r.hold_expires_at)
       and (r.annual_card_id is not null or coalesce(d.is_annual_card_code, false))
       and not (s.id is not null and s.id <> p_card.id and p_card.purchase_order_id is not null
                and s.purchase_order_id = p_card.purchase_order_id)
       and (r.annual_card_id = p_card.id
            or (p_card.customer_id is not null and o.customer_id = p_card.customer_id)
            or (nullif(lower(btrim(coalesce(p_email, ''))), '') is not null and lower(c.email) = lower(btrim(p_email)))
            or (booking._phone_key(p_phone) is not null and booking._phone_key(c.phone) = booking._phone_key(p_phone))))
$function$;

revoke all on function booking._annual_card_max_persons(booking.annual_cards) from public, anon, authenticated, service_role;
revoke all on function booking._annual_limit_card(booking.annual_cards, text, text) from public, anon, authenticated, service_role;

-- 3. Osto: määrä + koodimuoto
drop function if exists booking.public_buy_annual_card(text, text, text, boolean, text, jsonb);
drop function if exists booking._public_buy_annual_card_impl(text, text, text, boolean, text);

create or replace function booking._public_buy_annual_card_impl(p_name text, p_email text, p_phone text, p_marketing_consent boolean DEFAULT false,
  p_locale text DEFAULT 'fi'::text, p_quantity integer DEFAULT 1, p_code_mode text DEFAULT 'shared'::text)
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
  -- booking_356
  v_qty integer := coalesce(p_quantity, 1); v_cmode text := lower(btrim(coalesce(nullif(p_code_mode, ''), 'shared')));
  v_maxq integer := least(greatest(coalesce((booking._setting('annual_card_max_quantity', '10'::jsonb) #>> '{}')::int, 10), 1), 10);
  v_total numeric;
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
  if char_length(v_name) < 2 or char_length(v_name) > 120 then return jsonb_build_object('ok', false, 'code', 'invalid_name', 'message', 'Anna nimi'); end if;
  if not booking._valid_email(v_email) then return jsonb_build_object('ok', false, 'code', 'invalid_email', 'message', 'Tarkista sähköpostiosoite'); end if;
  if v_phone !~ '^[0-9+()\- ]{6,30}$' then return jsonb_build_object('ok', false, 'code', 'invalid_phone', 'message', 'Tarkista puhelinnumero'); end if;
  v_status := case when v_mode = 'pay_later' then 'confirmed' else 'pending' end;
  v_total := p.price * v_qty;
  begin
    v_cust := booking._upsert_customer(v_name, v_email, v_phone, p_marketing_consent, 'web_annual_card', v_locale,
                                       (booking._setting('marketing_consent_text_version', '"v1"'::jsonb) #>> '{}'));
    insert into booking.orders(customer_id, status, payment_status, total_gross, source_channel, locale)
    values (v_cust, v_status, 'unpaid', v_total, 'web', v_locale) returning * into v_order;
    if v_status = 'confirmed' then update booking.orders set confirmed_at = now() where id = v_order.id; end if;
    insert into booking.order_items(order_id, product_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate, price_breakdown)
    values (v_order.id, p.id, p.name, 'product', v_qty, p.price, v_total, p.vat_rate,
            jsonb_build_object('annual_card', true, 'name_en', p.name_en, 'quantity', v_qty, 'code_mode', v_cmode));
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
                            'quantity', v_qty, 'unit_price', p.price, 'code_mode', v_cmode,
                            'max_persons', case when v_cmode = 'shared' then v_qty * booking._annual_max_persons() else booking._annual_max_persons() end,
                            'note', case when v_qty > 1 then 'Vuosikortit ja koodit myönnetään kun tilaus on maksettu'
                                         else 'Vuosikortti ja sen koodi myönnetään kun tilaus on maksettu' end);
end $function$;

create or replace function booking.public_buy_annual_card(p_name text, p_email text, p_phone text, p_marketing_consent boolean DEFAULT false,
  p_locale text DEFAULT 'fi'::text, p_attribution jsonb DEFAULT NULL::jsonb, p_quantity integer DEFAULT 1, p_code_mode text DEFAULT 'shared'::text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  -- booking_241: p_attribution on valinnainen eikä koskaan kaada tilausta (ks. booking._order_attach_attribution).
  -- booking_356: p_quantity (1–10) ja p_code_mode ('shared' oletus | 'separate').
  return booking._order_attach_attribution(booking._public_buy_annual_card_impl(p_name => p_name, p_email => p_email, p_phone => p_phone,
           p_marketing_consent => p_marketing_consent, p_locale => p_locale, p_quantity => p_quantity, p_code_mode => p_code_mode), p_attribution);
end $function$;

revoke all on function booking._public_buy_annual_card_impl(text, text, text, boolean, text, integer, text) from public, anon, authenticated;
grant execute on function booking._public_buy_annual_card_impl(text, text, text, boolean, text, integer, text) to service_role;
revoke all on function booking.public_buy_annual_card(text, text, text, boolean, text, jsonb, integer, text) from public;
grant execute on function booking.public_buy_annual_card(text, text, text, boolean, text, jsonb, integer, text) to anon, authenticated, service_role;

create or replace function booking.public_annual_card_offer()
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare p kb.products := booking._annual_sale_product();
begin
  if not coalesce((booking._setting('annual_card_sale_enabled', 'false'::jsonb) #>> '{}')::boolean, false) or p.id is null then
    return jsonb_build_object('ok', true, 'available', false);
  end if;
  return jsonb_build_object('ok', true, 'available', true, 'product_id', p.id, 'name', p.name, 'name_en', p.name_en,
                            'price', p.price, 'vat_rate', p.vat_rate, 'valid_months', 12,
                            -- booking_356
                            'max_quantity', least(greatest(coalesce((booking._setting('annual_card_max_quantity', '10'::jsonb) #>> '{}')::int, 10), 1), 10),
                            'code_modes', jsonb_build_array('shared', 'separate'), 'default_code_mode', 'shared',
                            'max_persons_per_card', booking._annual_max_persons());
end $function$;

-- 4. Kortin myöntäminen maksun jälkeen (orders_annual_paid → _annual_orders_paid_trg → tämä)
create or replace function booking._annual_card_from_order(p_order_id bigint)
 returns bigint
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare o booking.orders; n integer; v_today date := (now() at time zone booking._tz())::date; v_from date; v_id bigint;
  v_cmode text; v_ids bigint[] := '{}'; v_new bigint; v_seats integer; v_prev text; i integer;
begin
  select * into o from booking.orders where id = p_order_id;
  if o.id is null or o.customer_id is null or o.payment_status <> 'paid' or o.status in ('cancelled', 'expired') then return null; end if;
  select min(id) into v_id from booking.annual_cards where purchase_order_id = o.id;
  if v_id is not null then return v_id; end if;
  select coalesce(sum(oi.quantity), 0)::int,
         case when bool_or(oi.price_breakdown ->> 'code_mode' = 'separate') then 'separate' else 'shared' end
    into n, v_cmode
    from booking.order_items oi join kb.products p on p.id = oi.product_id
   where oi.order_id = o.id and p.category = 'season_card';
  if n < 1 then return null; end if;
  if n = 1 then v_cmode := 'shared'; end if;
  perform pg_advisory_xact_lock(hashtextextended('booking:annual:customer:' || o.customer_id::text, 0));
  -- jatkokortti: alkaa nykyisen (aktiivisen) kortin päättymisen jälkeen
  select greatest(v_today, coalesce(max(a.valid_to) + 1, v_today)) into v_from from booking.annual_cards a
   where a.customer_id = o.customer_id and a.active and a.valid_to >= v_today;
  begin
    if v_cmode = 'separate' then
      -- booking_356: N korttia, jokaisella oma koodi; yksi yhteinen sähköposti kaikista koodeista
      v_prev := current_setting('booking.annual_card_email', true);
      perform set_config('booking.annual_card_email', 'skip_purchase', true);
      for i in 1..n loop
        insert into booking.annual_cards(customer_id, valid_from, valid_to, active, notes, purchase_order_id, seats)
        values (o.customer_id, v_from, (v_from + interval '1 year' - interval '1 day')::date, true,
                'Verkko-osto, tilaus ' || coalesce(o.order_no::text, o.id::text) || format(' (oma koodi, kortti %s/%s)', i, n), o.id, 1)
        returning id into v_new;
        v_ids := v_ids || v_new;
      end loop;
      perform set_config('booking.annual_card_email', coalesce(v_prev, ''), true);
      begin
        perform booking._enqueue_email('annual_card_code', o.id, null, null, 'annual_card_code:order:' || o.id::text,
                                       jsonb_build_object('card_id', v_ids[1], 'card_ids', to_jsonb(v_ids)));
      exception when others then   -- viesti ei saa kaataa korttien myöntämistä
        insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
        values (null, booking._jwt_role(), 'annual_cards', v_ids[1]::text, 'annual_card_email_failed', null,
                jsonb_build_object('order_id', o.id, 'card_ids', to_jsonb(v_ids), 'error', sqlerrm));
      end;
    else
      -- yksi kortti; ostettu määrä = henkilöpaikat (yhteinen koodi)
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
    if n > 1 then
      insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
      values (null, booking._jwt_role(), 'annual_cards', v_id::text, 'annual_card_issued_multi', null,
              jsonb_build_object('order_id', o.id, 'quantity', n, 'code_mode', v_cmode, 'card_ids', to_jsonb(v_ids)));
    end if;
  exception when others then   -- maksun kirjaus ei saa kaatua kortin myöntämiseen; kirjataan audit-lokiin henkilökunnalle
    insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
    values (null, booking._jwt_role(), 'annual_cards', o.id::text, 'annual_card_issue_failed', null,
            jsonb_build_object('order_id', o.id, 'error', sqlerrm));
    return null;
  end;
  return v_id;
end $function$;

create or replace function booking._annual_card_email_trg()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare v_email text; v_lang text; v_mode text;
begin
  if new.purchase_order_id is not null then   -- ostettu kortti: booking_146:n polku sellaisenaan
    -- booking_356: erilliset koodit → _annual_card_from_order jonottaa yhden yhteisen viestin
    if coalesce(current_setting('booking.annual_card_email', true), '') = 'skip_purchase' then return new; end if;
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

-- Sähköpostin data. Uudet kentät: seats, max_persons, code_mode, card_count, codes[].
-- 'code' = kaikki koodit pilkulla eroteltuna, jos viestissä on useampi kortti (vanha pohja näyttää silloinkin kaikki koodit).
create or replace function booking._annual_card_mail(p_outbox_id bigint)
 returns jsonb
 language sql
 stable security definer
 set search_path to ''
as $function$
  select jsonb_build_object('card_id', a.id, 'code', case when g.n > 1 then g.joined else a.code end,
           'valid_from', a.valid_from, 'valid_to', a.valid_to,
           'active', a.active, 'revoked', a.revoked_at is not null,
           'source', case when a.purchase_order_id is null then 'admin' else 'purchase' end,
           'booking_url', rtrim(coalesce(booking._setting('site_base_url') #>> '{}', ''), '/')
                          || case when e.locale = 'en' then '/en/book/' else '/varaa/' end,
           'seats', a.seats, 'max_persons', booking._annual_card_max_persons(a),
           'code_mode', case when g.n > 1 then 'separate' else 'shared' end, 'card_count', g.n, 'codes', g.codes)
    from booking.email_outbox e
    join booking.annual_cards a on a.id = case when e.payload ->> 'card_id' ~ '^[0-9]+$' then (e.payload ->> 'card_id')::bigint end
    cross join lateral (
      select count(*)::int n, string_agg(s.code, ', ' order by s.id) joined,
             jsonb_agg(jsonb_build_object('card_id', s.id, 'code', s.code, 'valid_from', s.valid_from, 'valid_to', s.valid_to,
                                          'seats', s.seats, 'max_persons', booking._annual_card_max_persons(s),
                                          'active', s.active and s.revoked_at is null) order by s.id) codes
        from booking.annual_cards s
       where s.id = a.id
          or (jsonb_typeof(e.payload -> 'card_ids') = 'array'
              and s.purchase_order_id is not distinct from a.purchase_order_id
              and s.id::text in (select x from jsonb_array_elements_text(e.payload -> 'card_ids') x))) g
   where e.id = p_outbox_id;
$function$;

-- Kiitossivu: kaikki tilauksen koodit
create or replace function booking.public_annual_card_purchase_code(p_token uuid)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare o booking.orders; a booking.annual_cards; v_n int; v_codes jsonb; v_joined text; v_qty int; v_cmode text;
begin
  select * into o from booking.orders where public_token = p_token;
  if o.id is null then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  select * into a from booking.annual_cards where purchase_order_id = o.id order by id limit 1;
  if a.id is null then
    select sum(oi.quantity)::int, case when bool_or(oi.price_breakdown ->> 'code_mode' = 'separate') then 'separate' else 'shared' end
      into v_qty, v_cmode
      from booking.order_items oi join kb.products p on p.id = oi.product_id
     where oi.order_id = o.id and p.category = 'season_card';
    return jsonb_build_object('ok', true, 'has_card', v_qty is not null, 'code', null, 'codes', '[]'::jsonb,
                              'quantity', v_qty, 'code_mode', case when coalesce(v_qty, 1) > 1 then v_cmode else 'shared' end);
  end if;
  select count(*)::int, string_agg(s.code, ', ' order by s.id),
         jsonb_agg(jsonb_build_object('code', s.code, 'valid_from', s.valid_from, 'valid_to', s.valid_to, 'active', s.active,
                                      'seats', s.seats, 'max_persons', booking._annual_card_max_persons(s)) order by s.id)
    into v_n, v_joined, v_codes
    from booking.annual_cards s where s.purchase_order_id = o.id;
  return jsonb_build_object('ok', true, 'has_card', true, 'code', case when v_n > 1 then v_joined else a.code end,
                            'valid_from', a.valid_from, 'valid_to', a.valid_to, 'active', a.active,
                            'seats', a.seats, 'max_persons', booking._annual_card_max_persons(a),
                            'code_mode', case when v_n > 1 then 'separate' else 'shared' end, 'card_count', v_n, 'codes', v_codes);
end $function$;

-- Hallinta: tilauksen kortit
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
  select * into c from booking.customers where id = coalesce(a.customer_id, o.customer_id);
  if a.id is null then
    return jsonb_build_object('ok', true, 'has_season_card', v_has, 'card', null, 'cards', '[]'::jsonb, 'payment_status', o.payment_status,
                              'has_customer', o.customer_id is not null);
  end if;
  select jsonb_agg(jsonb_build_object('id', s.id, 'code', s.code, 'valid_from', s.valid_from, 'valid_to', s.valid_to,
                                      'active', s.active, 'revoked', s.revoked_at is not null, 'seats', s.seats,
                                      'max_persons', booking._annual_card_max_persons(s)) order by s.id)
    into v_cards from booking.annual_cards s where s.purchase_order_id = o.id;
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

-- 5. Varauspolun funktiot: tarkat, md5-vartioidut korvaukset (lähde = booking_355-tila; poikkeama → migraatio kaatuu)
do $patch$
declare
  v_fn regprocedure; v_md5 text; d text; v_old text; v_new text; k int;
begin
  -- reservations_validate: henkilöraja kortin paikkojen mukaan
  v_fn := 'booking.reservations_validate()'::regprocedure; v_md5 := 'd37fae35504d29e4694b90648634f718';
  d := pg_get_functiondef(v_fn);
  if md5(d) <> v_md5 then raise exception 'booking_356: % on muuttunut (md5 %), ei korvata', v_fn, md5(d); end if;
  v_old := $o$    if new.persons > coalesce((booking._setting('annual_card_max_persons', '1'::jsonb) #>> '{}')::int, 1) then
      perform booking._err('annual_card_persons', format('Vuosikorttivarauksessa enintään %s henkilöä',
              coalesce((booking._setting('annual_card_max_persons', '1'::jsonb) #>> '{}')::int, 1)));
    end if;$o$;
  v_new := $n$    -- booking_356: yhteiskoodin kortti (seats N) → enintään N × annual_card_max_persons
    if new.persons > booking._annual_card_max_persons(v_card) then
      perform booking._err('annual_card_persons', format('Vuosikorttivarauksessa enintään %s henkilöä', booking._annual_card_max_persons(v_card)));
    end if;$n$;
  if position(v_old in d) = 0 then raise exception 'booking_356: reservations_validate fragmentti puuttuu'; end if;
  d := replace(d, v_old, v_new);
  execute d;

  -- _public_create_booking_code_impl: 1..max henkilöä kortilla, sisarkorttien raja
  v_fn := 'booking._public_create_booking_code_impl(bigint,date,integer,text,text,text,boolean,text,text,text,jsonb,jsonb,text)'::regprocedure;
  v_md5 := 'de81e9b1f0dc29553f9c30e82bb49d2f';
  d := pg_get_functiondef(v_fn);
  if md5(d) <> v_md5 then raise exception 'booking_356: % on muuttunut (md5 %), ei korvata', v_fn, md5(d); end if;
  v_old := $o$      when p_persons is distinct from booking._annual_max_persons() then 'annual_card_persons'$o$;
  v_new := $n$      when v_card.id is null and p_persons is distinct from booking._annual_max_persons() then 'annual_card_persons'
      when v_card.id is not null and (p_persons is null or p_persons < 1 or p_persons > booking._annual_card_max_persons(v_card)) then 'annual_card_persons'$n$;
  if position(v_old in d) = 0 then raise exception 'booking_356: code_impl fragmentti 1 puuttuu'; end if;
  d := replace(d, v_old, v_new);
  v_old := $o$    if v_err is not null then return jsonb_build_object('ok', false, 'code', v_err, 'message', booking._code_msg(v_err)); end if;
    begin
      if v_card.id is not null then v_cust := v_card.customer_id;$o$;
  v_new := $n$    if v_err is not null then
      return jsonb_build_object('ok', false, 'code', v_err,
        'message', case when v_err = 'annual_card_persons' and v_card.id is not null and booking._annual_card_max_persons(v_card) > 1
                        then format('Tällä vuosikorttikoodilla voi varata 1–%s henkilöä', booking._annual_card_max_persons(v_card))
                        else booking._code_msg(v_err) end)
        || case when v_err = 'annual_card_persons' then jsonb_build_object('max_persons',
             case when v_card.id is not null then booking._annual_card_max_persons(v_card) else booking._annual_max_persons() end) else '{}'::jsonb end;
    end if;
    begin
      if v_card.id is not null then v_cust := v_card.customer_id;$n$;
  if position(v_old in d) = 0 then raise exception 'booking_356: code_impl fragmentti 2 puuttuu'; end if;
  d := replace(d, v_old, v_new);
  v_old := $o$      if booking._annual_limit(v_cust, v_email, v_phone) then perform$o$;
  v_new := $n$      if (case when v_card.id is not null then booking._annual_limit_card(v_card, v_email, v_phone)
               else booking._annual_limit(v_cust, v_email, v_phone) end) then perform$n$;
  if position(v_old in d) = 0 then raise exception 'booking_356: code_impl fragmentti 3 puuttuu'; end if;
  d := replace(d, v_old, v_new);
  execute d;

  -- public_preview_code: kerro kassalle koodin henkilöraja
  v_fn := 'booking.public_preview_code(text,bigint,date,integer,jsonb,text,text)'::regprocedure; v_md5 := 'd709976779dce58c831d1cbe7bfec127';
  d := pg_get_functiondef(v_fn);
  if md5(d) <> v_md5 then raise exception 'booking_356: % on muuttunut (md5 %), ei korvata', v_fn, md5(d); end if;
  v_old := $o$  v_quiet jsonb; v_qamt numeric := 0;  -- booking_162
$o$;
  v_new := $n$  v_quiet jsonb; v_qamt numeric := 0;  -- booking_162
  v_amax int; v_apers int;  -- booking_356
$n$;
  if position(v_old in d) = 0 then raise exception 'booking_356: preview fragmentti 1 puuttuu'; end if;
  d := replace(d, v_old, v_new);
  v_old := $o$       and booking._annual_limit(v_card.customer_id, p_email, p_phone) then v_err := 'annual_card_limit'; end if;$o$;
  v_new := $n$       and (case when v_card.id is not null then booking._annual_limit_card(v_card, p_email, p_phone)
                 else booking._annual_limit(null, p_email, p_phone) end) then v_err := 'annual_card_limit'; end if;$n$;
  if position(v_old in d) = 0 then raise exception 'booking_356: preview fragmentti 2 puuttuu'; end if;
  d := replace(d, v_old, v_new);
  v_old := $o$    select * into pr from booking._rule_price(p_rule_id, booking._annual_max_persons());
    return jsonb_build_object('ok', true, 'type', case when v_card.id is not null then 'annual_card' else 'annual_code' end, 'code', v_code,
      'persons', booking._annual_max_persons(), 'addons_allowed', false, 'subtotal', pr.total, 'discount', pr.total, 'total', 0,
      'valid_to', coalesce(v_card.valid_to, d.valid_to));$o$;
  v_new := $n$    -- booking_356: henkilökohtainen kortti 1..seats × max; yhteinen vuosikorttikoodi (discount_codes) ennallaan = max
    v_amax := case when v_card.id is not null then booking._annual_card_max_persons(v_card) else booking._annual_max_persons() end;
    v_apers := case when v_card.id is not null then least(greatest(p_persons, 1), v_amax) else v_amax end;
    select * into pr from booking._rule_price(p_rule_id, v_apers);
    return jsonb_build_object('ok', true, 'type', case when v_card.id is not null then 'annual_card' else 'annual_code' end, 'code', v_code,
      'persons', v_apers, 'min_persons', case when v_card.id is not null then 1 else v_amax end, 'max_persons', v_amax,
      'seats', coalesce(v_card.seats, 1),
      'addons_allowed', false, 'subtotal', pr.total, 'discount', pr.total, 'total', 0,
      'valid_to', coalesce(v_card.valid_to, d.valid_to));$n$;
  if position(v_old in d) = 0 then raise exception 'booking_356: preview fragmentti 3 puuttuu'; end if;
  d := replace(d, v_old, v_new);
  execute d;

  -- _apply_discount_core (hallinnan koodin liitos tilaukseen): sama henkilösääntö
  v_fn := 'booking._apply_discount_core(bigint,text)'::regprocedure; v_md5 := 'fb9e5ead9e0938627b12a3ba54563455';
  d := pg_get_functiondef(v_fn);
  if md5(d) <> v_md5 then raise exception 'booking_356: % on muuttunut (md5 %), ei korvata', v_fn, md5(d); end if;
  v_old := $o$    if r.persons is distinct from booking._annual_max_persons() then perform booking._err('annual_card_persons', booking._code_msg('annual_card_persons')); end if;$o$;
  v_new := $n$    if (v_card.id is null and r.persons is distinct from booking._annual_max_persons())
       or (v_card.id is not null and (r.persons < 1 or r.persons > booking._annual_card_max_persons(v_card))) then
      perform booking._err('annual_card_persons', booking._code_msg('annual_card_persons'));
    end if;$n$;
  if position(v_old in d) = 0 then raise exception 'booking_356: apply_discount fragmentti puuttuu'; end if;
  d := replace(d, v_old, v_new);
  execute d;
end $patch$;

notify pgrst, 'reload schema';
