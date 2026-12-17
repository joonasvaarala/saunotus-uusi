-- KOO-44 / booking_410: kuukausiraportin automaattilähetys. Ajo: psql -d <db> -f talous/t410_monthly_report.sql (rollback lopussa).
\set ON_ERROR_STOP 1
begin;

-- asetukset
do $$ begin
  perform test.login(null, 'postgres');
end $$;
select case when (select value from booking.settings where key = 'reports.monthly_email_enabled') = 'false'::jsonb then 'ok enabled=false' else 'FAIL enabled' end;
select case when (select value from booking.settings where key = 'reports.monthly_email_recipients') = '["ossikronqvist@gmail.com"]'::jsonb then 'ok recipients' else 'FAIL recipients' end;
select case when (select value from booking.settings where key = 'reports.monthly_email_formats') = '["xlsx","pdf"]'::jsonb then 'ok formats' else 'FAIL formats' end;

-- oikeudet
select case when has_function_privilege('anon', 'booking.svc_monthly_report_data(text)', 'execute') or has_function_privilege('authenticated', 'booking.svc_monthly_report_data(text)', 'execute') then 'FAIL data grants' else 'ok data grants' end;
select case when has_function_privilege('anon', 'booking.svc_monthly_report_claim(text,text,jsonb)', 'execute') or has_function_privilege('authenticated', 'booking.svc_monthly_report_claim(text,text,jsonb)', 'execute') then 'FAIL claim grants' else 'ok claim grants' end;
select case when has_function_privilege('anon', 'booking.svc_monthly_report_mark(bigint,text,text,text,jsonb)', 'execute') or has_function_privilege('authenticated', 'booking.svc_monthly_report_mark(bigint,text,text,text,jsonb)', 'execute') then 'FAIL mark grants' else 'ok mark grants' end;
select case when has_function_privilege('anon', 'booking.monthly_report_dispatch()', 'execute') or has_function_privilege('authenticated', 'booking.monthly_report_dispatch()', 'execute') then 'FAIL dispatch grants' else 'ok dispatch grants' end;
select case when has_table_privilege('anon', 'booking.report_deliveries', 'select') or has_table_privilege('authenticated', 'booking.report_deliveries', 'select') then 'FAIL table grants' else 'ok table grants' end;

-- data vain palveluroolille
select test.login(test.mk_staff('t410-admin@example.test', 'admin'));
select case when has_function_privilege('authenticated', 'booking.svc_monthly_report_data(text)', 'execute') then 'FAIL admin svc' else 'ok admin ei saa svc dataa' end;
select test.service();

reset role;
insert into booking.johku_refunds(johku_order_no, customer_name, amount, original_payment_method, refund_method, refund_date, note)
values ('J410', 'Testi; "Asiakas"', 45.5, 'MobilePay', 'tilisiirto', '2026-11-15', 'koe');
create temp table t410_d as select booking.svc_monthly_report_data('2026-11') j;
grant select on t410_d to authenticated;
select case when test.code('select booking.svc_monthly_report_data(''2026-13'')') = 'invalid_param' then 'ok virheellinen kk' else 'FAIL kk' end;

-- sarakkeet ja sisältö samat kuin hallinnan viennit
select test.login(test.mk_staff('t410-admin2@example.test', 'admin'));
select 'summary', case when (select j->'csv'->>'summary' from t410_d) = booking.admin_report_csv('2026-11-01','2026-11-30','summary')->>'content' then 'ok' else 'FAIL' end
-- booking_412: Montonio-rivi nimetään "Montonio"
union all select 'methods', case when replace(replace((select j->'csv'->>'methods' from t410_d), chr(10) || 'Montonio;', chr(10) || 'Maksa verkossa;'), chr(10) || 'Montonio;', chr(10) || 'Pay online;') = booking.admin_report_csv('2026-11-01','2026-11-30','methods')->>'content' or (select j->'csv'->>'methods' from t410_d) = booking.admin_report_csv('2026-11-01','2026-11-30','methods')->>'content' then 'ok' else 'FAIL' end
union all select 'transactions', case when (select j->'csv'->>'transactions' from t410_d) = booking.admin_report_csv('2026-11-01','2026-11-30','lines')->>'content' then 'ok' else 'FAIL' end
union all select 'vat', case when (select j->'csv'->>'vat' from t410_d) = booking.admin_report_csv('2026-11-01','2026-11-30','vat')->>'content' then 'ok' else 'FAIL' end
union all select 'johku_refunds', case when (select j->'csv'->>'johku_refunds' from t410_d) = booking.admin_report_csv('2026-11-01','2026-11-30','johku_refunds')->>'content' then 'ok' else 'FAIL' end
-- booking_412: lahjakortit rajataan kuukauden loppuun ja ALV 0 %, joten ei enää sama kuin hallinnan nykytilan vienti (ks. t412)
union all select 'giftcards', case when (select j->'csv'->>'giftcards' from t410_d) like chr(65279) || 'osio;koodi;ostaja;%' then 'ok' else 'FAIL' end
union all select 'fees', case when (select j->'csv'->>'fees' from t410_d) = booking.admin_report_provider_fees('2026-11-01','2026-11-30','csv')->>'content' then 'ok' else 'FAIL' end
-- booking_412: report sisältää lisäksi totals.split_counts ja kappalemäärät, ja by_method-label Montonio
union all select 'report(pdf)', case when ((select j->'report' from t410_d) #- '{totals,split_counts}' #- '{totals,product_receipts}' #- '{totals,gift_card_receipts}' #- '{totals,product_refund_receipts}' #- '{totals,gift_card_refund_receipts}') - 'by_method' = booking.admin_report_month('2026-11') - 'by_method' then 'ok' else 'FAIL' end;

-- claim / mark
select test.service();
select case when (booking.svc_monthly_report_claim('monthly', '2026-12') ->> 'claimed') = 'true' then 'ok claim 1' else 'FAIL claim 1' end;
select case when (booking.svc_monthly_report_claim('monthly', '2026-12') ->> 'reason') = 'in_progress' then 'ok kesken' else 'FAIL kesken' end;
select booking.svc_monthly_report_mark((select id from booking.report_deliveries where kind = 'monthly' and month = '2026-12'), 'failed', null, 'koe', null);
select case when (booking.svc_monthly_report_claim('monthly', '2026-12') ->> 'attempts') = '2' then 'ok uusi yritys' else 'FAIL yritys' end;
select booking.svc_monthly_report_mark((select id from booking.report_deliveries where kind = 'monthly' and month = '2026-12'), 'sent', 'rid-410', null, '[]');
select case when (booking.svc_monthly_report_claim('monthly', '2026-12') ->> 'reason') = 'already_sent' then 'ok jo lähetetty' else 'FAIL jo lähetetty' end;
select case when (booking.svc_monthly_report_claim('monthly_preview', '2026-12', '["savusauna@saunotus.fi"]') ->> 'claimed') = 'true' then 'ok esikatselu erillinen' else 'FAIL esikatselu' end;
select case when test.code('select booking.svc_monthly_report_claim(''muu'', ''2026-12'')') = 'invalid_param' then 'ok kind' else 'FAIL kind' end;
select kind, month, status, attempts, resend_id from booking.report_deliveries order by id;

-- cron-funktio: jo lähetetty kuukausi -> ei http-kutsua (ja net.http_post puuttuu paikallisesti, joten kutsu kaatuisi)
reset role;
select booking.monthly_report_dispatch();
select 'ok dispatch ohitti lähetetyn kuukauden';
select case when exists (select 1 from cron.job where jobname = 'booking_monthly_report') then 'FAIL cron paikallisesti' else 'ok ei cronia paikallisesti' end;
rollback;
