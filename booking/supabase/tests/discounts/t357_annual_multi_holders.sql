-- t357: usean vuosikortin osto (booking_356) ja kortinhaltijat + alkupäivä (booking_357).
-- Yhteinen koodi: yksi kortti seats N, varaus 1..N henkilölle; oma koodi jokaiselle: kortti kuuluu haltijalle, koodi tarkistetaan haltijan
-- yhteystiedoilla, ostajalle yksi viesti kaikista koodeista ja muille haltijoille oma viesti; alkupäivä myöhemmin → annual_card_not_started.
-- Vanha kutsu (6 parametria) toimii. Kaikki data feikkiä (@example.test). Vain paikallinen testikanta (ei DEV/PROD).
-- Ajetaan migraatioiden (… 354, 355, 356, 357) ja fixtures/10_test_helpers.sql:n JÄLKEEN, transaktiossa. Tulos: TESTRESULT pass=… fail=…
set local lock_timeout = '3s';
set local statement_timeout = '60s';
create temp table t357_r(ok boolean, label text) on commit drop;
grant all on t357_r to public;
create function pg_temp.ck(p_ok boolean, p_label text) returns void language sql as $$ insert into t357_r values (coalesce(p_ok, false), p_label) $$;
create function pg_temp.buy(p_ip text, p_email text, p_qty int default 1, p_mode text default 'shared', p_holders jsonb default null, p_start date default null, p_name text default 'Vuosi Ostaja')
returns jsonb language plpgsql as $$
declare j jsonb; begin perform test.anon(p_ip);
  j := booking.public_buy_annual_card(p_name, p_email, '0405550357', false, 'fi', null, p_qty, p_mode, p_holders, p_start);
  perform test.logout(); return j; end $$;
create function pg_temp.pay(p_tok text) returns bigint language plpgsql as $$
declare v_o bigint; begin select id into v_o from booking.orders where public_token = p_tok::uuid;
  update booking.payments set status = 'paid', paid_at = now() where order_id = v_o and status = 'pending';
  update booking.orders set payment_status = 'paid' where id = v_o; return v_o; end $$;
create function pg_temp.prev(p_code text, p_rule bigint, p_date date, p_persons int, p_email text) returns jsonb language plpgsql as $$
declare j jsonb; begin perform test.anon('198.51.100.157'); j := booking.public_check_code(p_code, p_rule, p_date, p_persons, null, p_email, null); perform test.logout(); return j; end $$;
create function pg_temp.book(p_rule bigint, p_date date, p_persons int, p_email text, p_code text) returns jsonb language plpgsql as $$
declare j jsonb; begin perform test.anon('198.51.100.158');
  j := booking.public_create_booking_code(p_rule, p_date, p_persons, 'Testi Asiakas', p_email, '0401234567', false, 'fi', null, 'private', null, null, p_code);
  perform test.logout(); return j; end $$;
do $t$
declare
  v_adm uuid := test.mk_staff('adm357@example.test', 'admin');
  r_men bigint := 1;   -- Miesten sauna ma (tuote 2, yleinen)
  d_mon date := test.next_dow(1, 3); d_mon2 date := test.next_dow(1, 10);
  v_today date := (now() at time zone 'Europe/Helsinki')::date;
  v_price43 numeric := (select price from kb.products where id = 43);
  j jsonb; j2 jsonb; v_o bigint; a booking.annual_cards; a2 booking.annual_cards; v_n int; v_hold bigint; v_buyer bigint; v_e booking.email_outbox;
begin
  update booking.settings set value = 'true'::jsonb where key = 'annual_card_sale_enabled';
  insert into booking.settings(key, value) values ('public_payment_mode', '"pay_later"'::jsonb) on conflict (key) do update set value = excluded.value;
  update booking.integration_config set mode = 'dry_run' where key = 'resend';

  -- ===== tarjous =====
  perform test.anon(); j := booking.public_annual_card_offer(); perform test.logout();
  perform pg_temp.ck((j ->> 'max_quantity')::int = 10 and j -> 'code_modes' = '["shared","separate"]'::jsonb and j ->> 'default_code_mode' = 'shared'
    and (j ->> 'min_start_date')::date = v_today and (j ->> 'max_start_date')::date = v_today + 180 and (j ->> 'price')::numeric = v_price43, 'T1: tarjous: määrä 10, koodimuodot, alkupäivät 0–180');

  -- ===== virheet =====
  perform pg_temp.ck(pg_temp.buy('198.51.100.1', 'e1.357@example.test', 11) @> '{"code":"invalid_quantity","max_quantity":10}', 'E1: määrä 11 → invalid_quantity');
  perform pg_temp.ck(pg_temp.buy('198.51.100.2', 'e2.357@example.test', 2, 'kaikki') ->> 'code' = 'invalid_code_mode', 'E2: tuntematon koodimuoto');
  perform pg_temp.ck(pg_temp.buy('198.51.100.3', 'e3.357@example.test', 1, 'shared', null, v_today - 1) ->> 'code' = 'invalid_start_date', 'E3: alkupäivä menneisyydessä');
  perform pg_temp.ck(pg_temp.buy('198.51.100.4', 'e4.357@example.test', 1, 'shared', null, v_today + 181) ->> 'code' = 'invalid_start_date', 'E4: alkupäivä > 180 pv');
  perform pg_temp.ck(pg_temp.buy('198.51.100.5', 'e5.357@example.test', 3, 'separate', '[]') ->> 'code' = 'invalid_holders', 'E5: erilliset ilman haltijoita');
  j := pg_temp.buy('198.51.100.6', 'e6.357@example.test', 2, 'separate', '[{"name":"Toinen","email":"ei-osoite","phone":"0401110357"}]');
  perform pg_temp.ck(j ->> 'code' = 'holder_invalid_email' and (j ->> 'holder_index')::int = 2, 'E6: haltija 2 sähköposti → holder_index 2');
  j := pg_temp.buy('198.51.100.7', 'e7.357@example.test', 2, 'separate', '[{"name":"Sama","email":"E7.357@example.test","phone":"0401110357"}]');
  perform pg_temp.ck(j ->> 'code' = 'holder_duplicate' and (j ->> 'holder_index')::int = 2, 'E7: sama sähköposti kuin ostajalla → holder_duplicate 2');
  j := pg_temp.buy('198.51.100.8', 'e8.357@example.test', 2, 'separate', '[{"name":"Yksi","email":"y.357@example.test","phone":"x"},{"name":"Kaksi","email":"k.357@example.test","phone":"0401110357"}]');
  perform pg_temp.ck(j ->> 'code' = 'holder_invalid_phone' and (j ->> 'holder_index')::int = 1, 'E8: kaikki N (ostaja ei haltija): haltija 1 puhelin → holder_index 1');
  perform pg_temp.ck(not exists (select 1 from booking.orders o join booking.customers c on c.id = o.customer_id where c.email like 'e_.357@example.test'), 'E9: virheet eivät luo tilauksia');

  -- ===== vanha kutsu (6 parametria) =====
  perform test.anon('198.51.100.9');
  j := booking.public_buy_annual_card('Vanha Kutsu', 'vanha.357@example.test', '0405550358', false, 'fi', null);
  perform test.logout();
  perform pg_temp.ck((j ->> 'ok')::boolean and (j ->> 'quantity')::int = 1 and (j ->> 'total')::numeric = v_price43 and j ->> 'code_mode' = 'shared', 'V1: vanha kutsu toimii (1 kortti)');

  -- ===== yhteinen koodi 3 hengelle =====
  j := pg_temp.buy('198.51.100.10', 'ryhma.357@example.test', 3, 'shared');
  perform pg_temp.ck((j ->> 'ok')::boolean and (j ->> 'total')::numeric = v_price43 * 3 and (j ->> 'max_persons')::int = 3, 'S1: 3 korttia yhteisellä koodilla: hinta = yksikköhinta × 3');
  v_o := pg_temp.pay(j ->> 'token');
  select count(*) into v_n from booking.annual_cards where purchase_order_id = v_o;
  select * into a from booking.annual_cards where purchase_order_id = v_o;
  perform pg_temp.ck(v_n = 1 and a.seats = 3 and a.valid_from = v_today, 'S2: yksi kortti, seats 3, voimassa tänään');
  perform test.anon(); j2 := booking.public_annual_card_purchase_code((j ->> 'token')::uuid); perform test.logout();
  perform pg_temp.ck(jsonb_array_length(j2 -> 'codes') = 1 and (j2 -> 'codes' -> 0 ->> 'max_persons')::int = 3 and (j2 ->> 'card_count')::int = 1 and j2 ->> 'code' = a.code, 'S3: kiitossivu: codes[1], max_persons 3');
  perform pg_temp.ck((select count(*) from booking.email_outbox where kind = 'annual_card_code' and order_id = v_o) = 1, 'S4: yksi koodiviesti ostajalle');
  j := pg_temp.prev(a.code, r_men, d_mon, 5, 'ryhma.357@example.test');
  perform pg_temp.ck((j ->> 'ok')::boolean and (j ->> 'persons')::int = 3 and (j ->> 'min_persons')::int = 1 and (j ->> 'max_persons')::int = 3 and (j ->> 'total')::numeric = 0, 'S5: esikatselu: 5 → 3 henkilöä, 1..3, 0 €');
  j := pg_temp.book(r_men, d_mon, 4, 'ryhma.357@example.test', a.code);
  perform pg_temp.ck(j ->> 'code' = 'annual_card_persons' and (j ->> 'max_persons')::int = 3, 'S6: 4 henkilöä → annual_card_persons (max 3): ' || coalesce(j ->> 'code', j::text));
  j := pg_temp.book(r_men, d_mon, 3, 'ryhma.357@example.test', a.code);
  perform pg_temp.ck((j ->> 'ok')::boolean and (j ->> 'total')::numeric = 0, 'S7: 3 henkilön varaus yhteisellä koodilla 0 €: ' || coalesce(j ->> 'code', 'ok'));
  j := pg_temp.book(r_men, d_mon2, 1, 'ryhma.357@example.test', a.code);
  perform pg_temp.ck(j ->> 'code' = 'annual_card_limit', 'S8: toinen tuleva varaus → annual_card_limit');

  -- ===== oma koodi jokaiselle: ostaja = haltija 1 + haltija 2 =====
  j := pg_temp.buy('198.51.100.11', 'ostaja.357@example.test', 2, 'separate', '[{"name":"Haltija Kaksi","email":"haltija2.357@example.test","phone":"0405550359"}]', null, 'Ostaja Erillinen');
  perform pg_temp.ck((j ->> 'ok')::boolean and (j ->> 'total')::numeric = v_price43 * 2 and jsonb_array_length(j -> 'holders') = 2
    and (j -> 'holders' -> 0 ->> 'is_buyer')::boolean and not (j -> 'holders' -> 1 ->> 'is_buyer')::boolean, 'H1: osto haltijoineen, haltija 1 = ostaja');
  v_o := pg_temp.pay(j ->> 'token');
  select customer_id into v_buyer from booking.orders where id = v_o;
  select * into a from booking.annual_cards where purchase_order_id = v_o order by id limit 1;
  select * into a2 from booking.annual_cards where purchase_order_id = v_o order by id desc limit 1;
  select id into v_hold from booking.customers where email = 'haltija2.357@example.test';
  perform pg_temp.ck(a.id <> a2.id and a.customer_id = v_buyer and a2.customer_id = v_hold and a.seats = 1 and a2.seats = 1, 'H2: kaksi korttia, kortti 2 kuuluu haltijalle');
  perform pg_temp.ck((select count(*) from booking.email_outbox where kind = 'annual_card_code' and order_id = v_o) = 1
    and exists (select 1 from booking.email_outbox where dedupe_key = 'annual_card_code:holder:' || a2.id and order_id is null)
    and not exists (select 1 from booking.email_outbox where dedupe_key = 'annual_card_code:holder:' || a.id), 'H3: ostajalle yksi viesti, haltija 2:lle oma viesti, ostajalle ei haltijaviestiä');
  select * into v_e from booking.email_outbox where dedupe_key = 'annual_card_code:holder:' || a2.id;
  j2 := booking._annual_card_mail(v_e.id);
  perform pg_temp.ck(j2 ->> 'recipient_role' = 'holder' and j2 ->> 'source' = 'admin' and j2 ->> 'holder_name' = 'Haltija Kaksi' and j2 ->> 'code' = a2.code,
    'H4: haltijaviestin data: recipient_role holder, source admin, oma koodi');
  perform pg_temp.ck(booking._annual_card_admin_to(v_e.id) ->> 'to' = 'haltija2.357@example.test', 'H5: haltijaviesti menee haltijalle');
  select * into v_e from booking.email_outbox where kind = 'annual_card_code' and order_id = v_o;
  j2 := booking._annual_card_mail(v_e.id);
  perform pg_temp.ck(j2 ->> 'recipient_role' = 'buyer' and (j2 ->> 'card_count')::int = 2 and j2 -> 'codes' -> 1 ->> 'holder_name' = 'Haltija Kaksi'
    and (j2 -> 'codes' -> 0 ->> 'holder_is_buyer')::boolean, 'H6: ostajan viesti: molemmat koodit haltijoineen');
  perform test.anon(); j2 := booking.public_annual_card_purchase_code((j ->> 'token')::uuid); perform test.logout();
  perform pg_temp.ck((j2 ->> 'card_count')::int = 2 and j2 ->> 'code_mode' = 'separate' and j2 -> 'codes' -> 1 ->> 'holder_name' = 'Haltija Kaksi', 'H7: kiitossivu: 2 koodia haltijoineen');
  perform test.login(v_adm); j2 := booking.admin_annual_card_for_order(v_o); perform test.logout();
  perform pg_temp.ck(jsonb_array_length(j2 -> 'cards') = 2 and j2 -> 'cards' -> 1 -> 'holder' ->> 'email' = 'haltija2.357@example.test'
    and not (j2 -> 'cards' -> 1 -> 'holder' ->> 'is_buyer')::boolean, 'H8: hallinta: cards[].holder');
  j := pg_temp.prev(a2.code, r_men, d_mon, 1, 'haltija2.357@example.test');
  perform pg_temp.ck((j ->> 'ok')::boolean and (j ->> 'max_persons')::int = 1, 'H9: haltijan koodi kelpaa haltijan sähköpostilla');
  j := pg_temp.prev(a2.code, r_men, d_mon, 1, 'ostaja.357@example.test');
  perform pg_temp.ck(not (j ->> 'ok')::boolean, 'H10: haltijan koodi ei kelpaa ostajan sähköpostilla: ' || coalesce(j ->> 'code', ''));

  -- ===== alkupäivä myöhemmin =====
  j := pg_temp.buy('198.51.100.12', 'myohemmin.357@example.test', 1, 'shared', null, d_mon2);
  perform pg_temp.ck((j ->> 'ok')::boolean and (j ->> 'start_date')::date = d_mon2, 'A1: osto alkupäivällä');
  perform test.anon(); j2 := booking.public_annual_card_purchase_code((j ->> 'token')::uuid); perform test.logout();
  perform pg_temp.ck((j2 ->> 'start_date')::date = d_mon2 and j2 ->> 'code' is null, 'A2: maksamaton: kiitossivulla valittu alkupäivä');
  v_o := pg_temp.pay(j ->> 'token');
  select * into a from booking.annual_cards where purchase_order_id = v_o;
  perform pg_temp.ck(a.valid_from = d_mon2 and a.valid_to = (d_mon2 + interval '1 year' - interval '1 day')::date, 'A3: kortti voimassa alkupäivästä vuoden');
  j := pg_temp.prev(a.code, r_men, d_mon, 1, 'myohemmin.357@example.test');
  perform pg_temp.ck(j ->> 'code' = 'annual_card_not_started' and (j ->> 'valid_from')::date = d_mon2, 'A4: esikatselu ennen alkua → annual_card_not_started + valid_from');
  j := pg_temp.book(r_men, d_mon, 1, 'myohemmin.357@example.test', a.code);
  perform pg_temp.ck(j ->> 'code' = 'annual_card_not_started' and (j ->> 'valid_from')::date = d_mon2, 'A5: varaus ennen alkua → annual_card_not_started + valid_from: ' || coalesce(j ->> 'code', 'ok'));
  j := pg_temp.prev(a.code, r_men, d_mon2, 1, 'myohemmin.357@example.test');
  perform pg_temp.ck((j ->> 'ok')::boolean and (j ->> 'valid_from')::date = d_mon2, 'A6: alkupäivänä kelpaa, esikatselu palauttaa valid_from');
  select * into v_e from booking.email_outbox where kind = 'annual_card_code' and order_id = v_o;
  perform pg_temp.ck((booking._annual_card_mail(v_e.id) ->> 'starts_later')::boolean, 'A7: viestin data: starts_later');

  raise exception 'TESTRESULT pass=% fail=% :: %', (select count(*) from t357_r where ok), (select count(*) from t357_r where not ok),
    coalesce((select string_agg(label, ' | ') from t357_r where not ok), '');
end $t$;
