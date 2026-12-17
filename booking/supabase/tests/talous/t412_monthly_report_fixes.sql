-- KOO-44 jatkokorjaukset / booking_412. Ajo: psql -d <db> -f talous/t412_monthly_report_fixes.sql (rollback lopussa). Vain paikallisesti.
\set ON_ERROR_STOP 1
begin;

-- Lahjakortit: marraskuun raportissa vain 30.11. mennessä myydyt kortit, tila ja saldo 30.11. lopussa, ALV 0 %
insert into booking.gift_cards(code, initial_amount, balance, status, activated_at, created_at, valid_to, buyer_name, complimentary) values
 ('HHTEST000001', 58, 58, 'active',    '2026-11-05 10:00+02', '2026-11-05 10:00+02', '2027-05-05', 'Marras', false),
 ('HHTEST000002', 50, 0,  'used',      '2026-11-06 10:00+02', '2026-11-06 10:00+02', '2027-05-06', 'KaytettyJoulukuussa', false),
 ('HHTEST000003', 88, 88, 'active',    '2026-12-02 10:00+02', '2026-12-02 10:00+02', '2027-06-02', 'Joulu', false),
 ('HHTEST000004', 30, 0,  'cancelled', null,                 '2026-11-10 10:00+02', null,         'Peruttu', false),
 ('HHTEST000005', 29, 29, 'active',    '2026-11-11 10:00+02', '2026-11-11 10:00+02', '2027-05-11', 'Maksuton', true),
 ('HHTEST000006', 40, 40, 'active',    '2026-12-03 10:00+02', '2026-12-03 10:00+02', '2027-06-03', 'JouluKaytetty', false);
update booking.gift_cards set vat_treatment = 'at_sale' where code like 'HHTEST%';
insert into booking.gift_card_ledger(gift_card_id, delta, balance_after, reason, at)
select g.id, v.d, v.b, v.r, v.at::timestamptz from (values
 ('HHTEST000001', 58, 58, 'purchase', '2026-11-05 10:00+02'),
 ('HHTEST000002', 50, 50, 'purchase', '2026-11-06 10:00+02'),
 ('HHTEST000002', -50, 0, 'redemption', '2026-12-03 10:00+02'),
 ('HHTEST000003', 88, 88, 'purchase', '2026-12-02 10:00+02'),
 ('HHTEST000004', 0, 0, 'cancel', '2026-11-11 10:00+02'),
 ('HHTEST000005', 29, 29, 'manual_issue', '2026-11-11 10:00+02'),
 ('HHTEST000006', 40, 40, 'purchase', '2026-12-03 10:00+02')) v(code, d, b, r, at)
join booking.gift_cards g on g.code = v.code;

create temp table t412_gc as select booking._monthly_report_gift_cards_csv('all', '2026-11-01', '2026-11-30') ->> 'content' c;
select case when c like '%****-****-0003%' or c like '%****-****-0006%' then 'FAIL joulukuun kortti marraskuun listalla' else 'ok ei joulukuun kortteja' end from t412_gc;
select case when c like '%****-****-0001;Marras;;58,00;58,00;58,00;0;0,00;58,00;2026-11-05;2027-05-05;active;at_redemption%' then 'ok marraskuun kortti, ALV 0 %, at_redemption' else 'FAIL marraskuun kortti' end from t412_gc;
select case when c like '%****-****-0002;KaytettyJoulukuussa;;50,00;50,00;50,00;0;0,00;50,00;2026-11-06;2027-05-06;active;%' then 'ok joulukuussa käytetty kortti on marraskuun lopussa active, saldo 50' else 'FAIL tila 30.11.' end from t412_gc;
select case when c like '%****-****-0004;Peruttu;;30,00;0,00;30,00;0;0,00;30,00;2026-11-10;;cancelled;%' then 'ok peruttu kortti cancelled' else 'FAIL peruttu' end from t412_gc;
select case when c like '%****-****-0005;Maksuton;;29,00;29,00;29,00;0;0,00;29,00;2026-11-11;2027-05-11;active;maksuton%' then 'ok maksuton kortti' else 'FAIL maksuton' end from t412_gc;
select case when c like '%yhteenveto;oma!_myynnissa;3;;138,00;108,00;%' escape '!' and c like '%yhteenveto;oma!_maksuton;1;;29,00;%' escape '!' then 'ok yhteenvedot' else 'FAIL yhteenvedot' end from t412_gc;
select case when c not like '%;25,5;%' and c not like '%;at!_sale%' escape '!' then 'ok ei 25,5 % / at_sale' else 'FAIL 25,5 % / at_sale' end from t412_gc;
select case when (booking._monthly_report_gift_cards_csv('all', '2026-12-01', '2026-12-31') ->> 'content') like '%****-****-0003%'
             and (booking._monthly_report_gift_cards_csv('all', '2026-12-01', '2026-12-31') ->> 'content') like '%****-****-0002;KaytettyJoulukuussa;;50,00;0,00;%used;%' then 'ok joulukuun raportissa joulukuun kortit ja used' else 'FAIL joulukuu' end;
select c from t412_gc;

-- Tositteet: 2 tuotemyyntiä (Montonio, kuitin kieliversiot "Pay online" ja "Maksa verkossa") ja 1 pelkkä lahjakorttimyynti
insert into booking.orders(order_no, status, payment_status, total_gross) values (994121,'confirmed','paid',58), (994122,'confirmed','paid',50), (994123,'confirmed','paid',58);
insert into booking.payments(order_id, method, provider, status, amount, paid_at) select id, 'montonio', 'montonio', 'paid', total_gross, '2026-11-10 12:00+02' from booking.orders where order_no in (994121,994122,994123);
alter table booking.receipts disable trigger receipts_guard;
update booking.receipts r set issued_at = '2026-11-10 12:00+02',
  snapshot = jsonb_set(jsonb_set(r.snapshot, '{lines,0,kind}', (case when o.order_no = 994122 then '"gift_card"' else '"other"' end)::jsonb),
                       '{payment,method_label}', (case when o.order_no = 994121 then '"Pay online"' else '"Maksa verkossa"' end)::jsonb)
  from booking.orders o where o.id = r.order_id and o.order_no in (994121,994122,994123);
alter table booking.receipts enable trigger receipts_guard;

select test.service();
create temp table t412_d as select booking.svc_monthly_report_data('2026-11') j;
select case when (j->'report'->'totals'->>'receipts')::int = 3 and (j->'report'->'totals'->>'product_receipts')::int = 2
             and (j->'report'->'totals'->>'gift_card_receipts')::int = 1 and (j->'report'->'totals'->>'split_counts') = 'true'
             and (j->'report'->'totals'->>'product_refund_receipts')::int = 0 then 'ok kappalemäärät erikseen (3 = 2 tuotetta + 1 lahjakortti)' else 'FAIL kappalemäärät' end from t412_d;
select case when (j->'csv'->>'methods') like '%Montonio;3;%' and (j->'csv'->>'methods') not like '%Pay online%' and (j->'csv'->>'methods') not like '%Maksa verkossa%'
             and (j->'report'->'by_method'->0->>'label') = 'Montonio' then 'ok Montonio' else 'FAIL Montonio' end from t412_d;
select case when (j->'csv'->>'giftcards') not like '%****-****-0003%' then 'ok svc lahjakortit rajattu' else 'FAIL svc lahjakortit' end from t412_d;
select case when has_function_privilege('authenticated', 'booking.svc_monthly_report_data(text)', 'execute')
             or has_function_privilege('anon', 'booking._monthly_report_gift_cards_csv(text,date,date)', 'execute')
             or has_function_privilege('service_role', 'booking._monthly_report_gift_cards_csv(text,date,date)', 'execute') then 'FAIL oikeudet' else 'ok oikeudet' end;
select case when (select value from booking.settings where key = 'reports.monthly_email_enabled') = 'false'::jsonb then 'ok enabled=false' else 'FAIL enabled' end;
rollback;
