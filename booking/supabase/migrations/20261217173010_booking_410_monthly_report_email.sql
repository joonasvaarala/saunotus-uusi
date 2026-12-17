-- booking_410 (KOO-44, Joonas 17.12.2026 klo 19.16 Bottiavustuksen chatissa): kuukausiraportin automaattilähetys kirjanpitäjälle.
-- Järjestelmän oma automaatio: pg_cron (VAIN TUOTANTO, manual/booking_410_monthly_report_cron_PROD_ONLY.sql)
--   -> booking.monthly_report_dispatch() -> edge monthly-report-dispatch -> Resend (XLSX + PDF).
-- Tämä migraatio EI lähetä mitään eikä ajasta mitään. Kytkin reports.monthly_email_enabled = false.
--  1) asetukset reports.monthly_email_enabled=false, reports.monthly_email_recipients=["ossikronqvist@gmail.com"],
--     reports.monthly_email_formats=["xlsx","pdf"]
--  2) taulu booking.report_deliveries (kind + month yksilöllinen)
--  3) vain palveluroolille: svc_monthly_report_data(kk), svc_monthly_report_claim(...), svc_monthly_report_mark(...)
--  4) booking.monthly_report_dispatch(): kutsuu edge-funktiota cron-salaisuudella (kuten procountor_daily_dispatch)
-- Sisäiset CSV-apurit ovat kopioita admin_report_csv / admin_report_gift_cards(csv) / admin_report_provider_fees(csv)
-- -funktioista ilman henkilökunnan oikeustarkistusta, jotta sarakkeet ovat täsmälleen samat.
-- Rollback: rollbacks/<versio>_booking_410_ROLLBACK.sql

insert into booking.settings (key, value, description, is_public) values
  ('reports.monthly_email_enabled', 'false'::jsonb, 'booking_410 (KOO-44): kuukausiraportin automaattinen sähköposti kirjanpitäjälle. Pois päältä, kunnes Joonas hyväksyy esikatselun jälkeen.', false),
  ('reports.monthly_email_recipients', '["ossikronqvist@gmail.com"]'::jsonb, 'booking_410 (KOO-44): kuukausiraportin vastaanottajat.', false),
  ('reports.monthly_email_formats', '["xlsx","pdf"]'::jsonb, 'booking_410 (KOO-44): kuukausiraportin liitteet (xlsx = taulukko, pdf = hallinnan kuukausiraportti).', false)
on conflict (key) do nothing;

create table booking.report_deliveries (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('monthly', 'monthly_preview', 'monthly_dry_run')),
  month text not null check (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  recipients jsonb not null default '[]'::jsonb,
  status text not null check (status in ('sending', 'sent', 'failed', 'dry_run')),
  attempts integer not null default 0,
  resend_id text,
  error text,
  attachments jsonb,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (kind, month)
);
comment on table booking.report_deliveries is 'booking_410 (KOO-44): raporttien lähetyskirjanpito. monthly = oikea lähetys kirjanpitäjälle, monthly_preview = esikatselu savusauna@, monthly_dry_run = tiedostot tehty, ei lähetetty.';
alter table booking.report_deliveries enable row level security;
revoke all on table booking.report_deliveries from public, anon, authenticated;
grant select, insert, update on table booking.report_deliveries to service_role;

-- Sisäiset apurit (ei oikeustarkistusta; kutsutaan vain svc_monthly_report_data-funktiosta).
create function booking._monthly_report_csv(p_from date, p_to date, p_kind text default 'lines') returns jsonb
language plpgsql stable security definer set search_path = '' as $function$
declare v_body text := ''; v_hdr text; v_cr text := E'\r\n'; rep jsonb; el jsonb; rec jsonb; fn text;
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then perform booking._err('invalid_param', 'Virheellinen aikaväli (enintään 366 päivää)'); end if;
  if p_kind is null or p_kind not in ('lines', 'transactions', 'summary', 'vat', 'methods', 'johku_refunds') then perform booking._err('invalid_param', 'p_kind: lines|transactions|summary|vat|methods|johku_refunds'); end if;
  if p_kind in ('lines', 'transactions') then
    v_hdr := 'tosite;pvm;asiakas;tuote;maara;netto;alv_%;alv_eur;brutto;maksutapa;tila;laji';
    fn := format('tapahtumat_%s_%s.csv', p_from, p_to);
    select coalesce(string_agg(concat_ws(';',
             booking._csv(t.x ->> 'voucher'),
             to_char((t.x ->> 'date')::date, 'DD.MM.YYYY'),
             booking._csv(t.x ->> 'customer'),
             booking._csv(t.x ->> 'product'),
             booking._csvnum(coalesce((t.x ->> 'quantity')::numeric, 0)),
             booking._csvmoney(coalesce((t.x ->> 'net')::numeric, 0)),
             booking._csvnum(coalesce((t.x ->> 'vat_rate')::numeric, 0)),
             booking._csvmoney(coalesce((t.x ->> 'vat')::numeric, 0)),
             booking._csvmoney(coalesce((t.x ->> 'gross')::numeric, 0)),
             booking._csv(coalesce(nullif(t.x ->> 'method_label', ''), t.x ->> 'method')),
             case t.x ->> 'status' when 'open' then 'avoin' else 'maksettu' end,
             case when t.x ->> 'doc_kind' = 'correction' then 'oikaisu' else case t.x ->> 'kind' when 'refund' then 'hyvitys' when 'redemption' then 'lunastus' else 'myynti' end end), v_cr order by t.n), '')
      into v_body
      from jsonb_array_elements(booking._report_tx(p_from, p_to)) with ordinality as t(x, n);
  elsif p_kind = 'summary' then
    v_hdr := 'osio;nimi;alv_%;maara;netto;alv_eur;brutto';
    fn := case when p_from = p_to then format('myynti_%s.csv', p_from) else format('myynti_%s_%s.csv', p_from, p_to) end;
    rep := booking._report_json(p_from, p_to, false, false);
    for el in select * from jsonb_array_elements(rep -> 'by_product') loop
      v_body := v_body || concat_ws(';', 'myynti', booking._csv(el ->> 'product'), booking._csvnum(coalesce((el ->> 'rate')::numeric, 0)), booking._csvnum(coalesce((el ->> 'quantity')::numeric, 0)),
        booking._csvmoney(coalesce((el ->> 'net')::numeric, 0)), booking._csvmoney(coalesce((el ->> 'vat')::numeric, 0)), booking._csvmoney(coalesce((el ->> 'gross')::numeric, 0))) || v_cr;
    end loop;
    for el in select * from jsonb_array_elements(rep -> 'refunds_by_product') loop
      v_body := v_body || concat_ws(';', 'hyvitys', booking._csv(el ->> 'product'), booking._csvnum(coalesce((el ->> 'rate')::numeric, 0)), booking._csvnum(coalesce((el ->> 'quantity')::numeric, 0)),
        booking._csvmoney(coalesce((el ->> 'net')::numeric, 0)), booking._csvmoney(coalesce((el ->> 'vat')::numeric, 0)), booking._csvmoney(coalesce((el ->> 'gross')::numeric, 0))) || v_cr;
    end loop;
    for el in select * from jsonb_array_elements(rep -> 'prepaid_redemptions' -> 'lines') loop
      v_body := v_body || concat_ws(';', 'lunastus', booking._csv(el ->> 'product'), booking._csvnum(coalesce((el ->> 'rate')::numeric, 0)), booking._csvnum(coalesce((el ->> 'quantity')::numeric, 0)),
        booking._csvmoney(coalesce((el ->> 'net')::numeric, 0)), booking._csvmoney(coalesce((el ->> 'vat')::numeric, 0)), booking._csvmoney(coalesce((el ->> 'gross')::numeric, 0))) || v_cr;
    end loop;
    for el in select * from jsonb_array_elements(rep -> 'by_vat_sales') loop
      v_body := v_body || concat_ws(';', 'alv_myynti', '', booking._csvnum(coalesce((el ->> 'rate')::numeric, 0)), '',
        booking._csvmoney(coalesce((el ->> 'net')::numeric, 0)), booking._csvmoney(coalesce((el ->> 'vat')::numeric, 0)), booking._csvmoney(coalesce((el ->> 'gross')::numeric, 0))) || v_cr;
    end loop;
    for el in select * from jsonb_array_elements(rep -> 'by_vat_refunds') loop
      v_body := v_body || concat_ws(';', 'alv_hyvitys', '', booking._csvnum(coalesce((el ->> 'rate')::numeric, 0)), '',
        booking._csvmoney(coalesce((el ->> 'net')::numeric, 0)), booking._csvmoney(coalesce((el ->> 'vat')::numeric, 0)), booking._csvmoney(coalesce((el ->> 'gross')::numeric, 0))) || v_cr;
    end loop;
    for el in select * from jsonb_array_elements(rep -> 'by_vat') loop
      v_body := v_body || concat_ws(';', 'alv', '', booking._csvnum(coalesce((el ->> 'rate')::numeric, 0)), '',
        booking._csvmoney(coalesce((el ->> 'net')::numeric, 0)), booking._csvmoney(coalesce((el ->> 'vat')::numeric, 0)), booking._csvmoney(coalesce((el ->> 'gross')::numeric, 0))) || v_cr;
    end loop;
    for el in select * from jsonb_array_elements(rep -> 'gift_card_period' -> 'sold' -> 'by_vat') loop
      v_body := v_body || concat_ws(';', 'lahjakortti_myyty', '', booking._csvnum(coalesce((el ->> 'rate')::numeric, 0)), booking._csvnum(coalesce((el ->> 'quantity')::numeric, 0)),
        booking._csvmoney(coalesce((el ->> 'net')::numeric, 0)), booking._csvmoney(coalesce((el ->> 'vat')::numeric, 0)), booking._csvmoney(coalesce((el ->> 'gross')::numeric, 0))) || v_cr;
    end loop;
    for el in select * from jsonb_array_elements(rep -> 'prepaid_redemptions' -> 'by_vat') loop
      v_body := v_body || concat_ws(';', 'lahjakortti_lunastus', '', booking._csvnum(coalesce((el ->> 'rate')::numeric, 0)), booking._csvnum(coalesce((el ->> 'quantity')::numeric, 0)),
        booking._csvmoney(coalesce((el ->> 'net')::numeric, 0)), booking._csvmoney(coalesce((el ->> 'vat')::numeric, 0)), booking._csvmoney(coalesce((el ->> 'gross')::numeric, 0))) || v_cr;
    end loop;
    rec := rep -> 'reconciliation';
    v_body := v_body || concat_ws(';', 'tasmaytys', 'myynti_brutto', '', '', '', '', booking._csvmoney((rec ->> 'sales_gross')::numeric)) || v_cr;
    v_body := v_body || concat_ws(';', 'tasmaytys', 'hyvitykset_brutto', '', '', '', '', booking._csvmoney((rec ->> 'refunds_gross')::numeric)) || v_cr;
    v_body := v_body || concat_ws(';', 'tasmaytys', 'tuotteet', '', '', '', '', booking._csvmoney((rec ->> 'product_gross')::numeric)) || v_cr;
    v_body := v_body || concat_ws(';', 'tasmaytys', 'alv_rivi', '', '', '', booking._csvmoney((rec ->> 'line_vat')::numeric), '') || v_cr;
    v_body := v_body || concat_ws(';', 'tasmaytys', 'alv_myynti', '', '', '', booking._csvmoney((rec ->> 'receipt_vat')::numeric), '') || v_cr;
    v_body := v_body || concat_ws(';', 'tasmaytys', coalesce(rec ->> 'rounding_code', 'alv_pyoristys'), '', '', '', booking._csvmoney((rec ->> 'vat_rounding')::numeric), '') || v_cr;
    if abs(coalesce((rec ->> 'cash_rounding')::numeric, 0)) >= 0.005 then
      v_body := v_body || concat_ws(';', 'tasmaytys', 'kateispyoristys', '', '', '', '', booking._csvmoney((rec ->> 'cash_rounding')::numeric)) || v_cr;
    end if;
    v_body := v_body || concat_ws(';', 'lahjakortti_avoin', 'oma_alkusaldo', '', '', '', '', booking._csvmoney(coalesce((rep #>> '{gift_card_period,open,native_paid,opening}')::numeric, 0))) || v_cr;
    v_body := v_body || concat_ws(';', 'lahjakortti_avoin', 'oma_loppusaldo', '', '', '', '', booking._csvmoney(coalesce((rep #>> '{gift_card_period,open,native_paid,closing}')::numeric, 0))) || v_cr;
    v_body := v_body || concat_ws(';', 'lahjakortti_vanhentunut', 'oma', '', '', '', '', booking._csvmoney(coalesce((rep #>> '{gift_card_period,open,native_paid,expired}')::numeric, 0))) || v_cr;
  elsif p_kind = 'methods' then
    v_hdr := 'maksutapa;maksuja;myynti_brutto;hyvitykset;netto';
    fn := case when p_from = p_to then format('maksutavat_%s.csv', p_from) else format('maksutavat_%s_%s.csv', p_from, p_to) end;
    rep := booking._report_json(p_from, p_to, false, false);
    for el in select * from jsonb_array_elements(rep -> 'by_method') loop
      v_body := v_body || concat_ws(';', booking._csv(coalesce(el ->> 'label', el ->> 'method')),
        booking._csvnum(coalesce((el ->> 'payments')::numeric, 0)),
        booking._csvmoney(coalesce((el ->> 'gross')::numeric, 0)),
        booking._csvmoney(coalesce((el ->> 'refunds')::numeric, 0)),
        booking._csvmoney(coalesce((el ->> 'gross')::numeric, 0) + coalesce((el ->> 'refunds')::numeric, 0))) || v_cr;
    end loop;
    v_body := v_body || concat_ws(';', 'tasmaytys', '', '', '', booking._csvmoney(coalesce((rep #>> '{reconciliation,money_received}')::numeric, 0))) || v_cr;
    v_body := v_body || concat_ws(';', 'myynti_hyvitysten_jalkeen', '', '', '', booking._csvmoney(coalesce((rep #>> '{totals,net_after_refunds}')::numeric, 0))) || v_cr;
    v_body := v_body || concat_ws(';', 'lahjakortti_lunastus', '', '', '', booking._csvmoney(coalesce((rep #>> '{reconciliation,gift_card_redemptions}')::numeric, 0))) || v_cr;
    v_body := v_body || concat_ws(';', 'lahjakortti_myyty', '', '', '', booking._csvmoney(coalesce((rep #>> '{reconciliation,gift_card_sales}')::numeric, 0))) || v_cr;
    v_body := v_body || concat_ws(';', 'laskutettu', '', '', '', booking._csvmoney(coalesce((rep #>> '{reconciliation,invoiced}')::numeric, 0))) || v_cr;
    v_body := v_body || concat_ws(';', 'erotus', '', '', '', booking._csvmoney(coalesce((rep #>> '{reconciliation,methods_difference}')::numeric, 0))) || v_cr;
    for el in select * from jsonb_array_elements(coalesce(rep -> 'open' -> 'rows', '[]'::jsonb)) loop
      v_body := v_body || concat_ws(';', 'avoin', booking._csv(el ->> 'voucher'), booking._csv(el ->> 'product'),
        booking._csvmoney(coalesce((el ->> 'gross')::numeric, 0)), booking._csv(el ->> 'customer')) || v_cr;
    end loop;
    for el in select * from jsonb_array_elements(rep -> 'by_method_vat') loop
      v_body := v_body || concat_ws(';', 'alv_' || booking._csv(el ->> 'method'), booking._csvnum(coalesce((el ->> 'rate')::numeric, 0)),
        booking._csvmoney(coalesce((el ->> 'net')::numeric, 0)), booking._csvmoney(coalesce((el ->> 'vat')::numeric, 0)), booking._csvmoney(coalesce((el ->> 'gross')::numeric, 0))) || v_cr;
    end loop;
  elsif p_kind = 'johku_refunds' then
    v_hdr := 'hyvityspvm;johku_tilaus;tilaus;asiakas;summa;alkuperainen_maksutapa;hyvitystapa;selite';
    fn := case when p_from = p_to then format('johku_hyvitykset_%s.csv', p_from) else format('johku_hyvitykset_%s_%s.csv', p_from, p_to) end;
    rep := booking._report_johku_refunds(p_from, p_to);
    for el in select * from jsonb_array_elements(rep -> 'rows') loop
      v_body := v_body || concat_ws(';', to_char((el ->> 'refund_date')::date, 'DD.MM.YYYY'), booking._csv(el ->> 'johku_order_no'), booking._csv(el ->> 'order_no'),
        booking._csv(el ->> 'customer_name'), booking._csvmoney((el ->> 'amount')::numeric), booking._csv(el ->> 'original_payment_method'),
        booking._csv(el ->> 'refund_method'), booking._csv(el ->> 'note')) || v_cr;
    end loop;
    v_body := v_body || concat_ws(';', 'yhteensa', '', '', '', booking._csvmoney(coalesce((rep ->> 'total')::numeric, 0)), '', '', '') || v_cr;
  else
    v_hdr := 'pvm;tosite;tilaus;tyyppi;maksutapa;alv_prosentti;netto;alv_eur;brutto';
    fn := format('myynti_vat_%s_%s.csv', p_from, p_to);
    select coalesce(string_agg(concat_ws(';', to_char(r.issued_at at time zone 'Europe/Helsinki', 'DD.MM.YYYY'), r.receipt_no, o.order_no::text, case r.kind when 'receipt' then 'myynti' when 'correction' then 'oikaisu' else 'hyvitys' end,
             booking._csv(r.snapshot -> 'payment' ->> 'method_label'), booking._csvnum((v.e ->> 'rate')::numeric), booking._csvmoney((v.e ->> 'net')::numeric),
             booking._csvmoney((v.e ->> 'vat')::numeric), booking._csvmoney((v.e ->> 'gross')::numeric)), v_cr order by r.issued_at, r.id, v.n), '') into v_body
      from booking.receipts r join booking.orders o on o.id = r.order_id, jsonb_array_elements(r.snapshot -> 'vat') with ordinality as v(e, n)
     where (r.issued_at at time zone 'Europe/Helsinki')::date between p_from and p_to
       and not booking._acct_excluded(r.order_id, r.payment_id)
       and coalesce(r.snapshot -> 'payment' ->> 'method', '') is distinct from 'invoice'
       and coalesce((r.snapshot ->> 'informational')::boolean, false) = false;
  end if;
  return jsonb_build_object('filename', fn, 'mime', 'text/csv;charset=utf-8',
                            'content', chr(65279) || v_hdr || v_cr || v_body || case when v_body <> '' then v_cr else '' end);
end $function$;

create function booking._monthly_report_gift_cards_csv(p_filter text, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $function$
declare
  rep jsonb; bal jsonb; act jsonb; v_from date; v_to date; v_body text := ''; v_cr text := E'\r\n'; el jsonb; ev jsonb; bucket text; b jsonb;
begin
  if p_filter is null or p_filter not in ('open', 'used', 'all') then perform booking._err('invalid_param', 'p_filter: open|used|all'); end if;
  
  v_to := coalesce(p_to, (timezone('Europe/Helsinki', now()))::date);
  v_from := coalesce(p_from, v_to);
  if v_to < v_from or v_to - v_from > 366 then perform booking._err('invalid_param', 'Virheellinen aikaväli (enintään 366 päivää)'); end if;
  rep := booking._gc_stock_report(p_filter);
  bal := booking._gc_period_balance(v_from, v_to);
  act := booking._gc_period_activity(v_from, v_to);
  rep := jsonb_build_object(
    'filter', p_filter,
    'period', jsonb_build_object('from', v_from, 'to', v_to, 'tz', 'Europe/Helsinki', 'kind', 'giftcards'),
    'generated_at', coalesce(rep -> 'generated_at', to_jsonb(now())),
    'own', rep -> 'own',
    'balance', jsonb_build_object('native_paid', bal -> 'native_paid', 'native_complimentary', bal -> 'native_complimentary'),
    'statistics', jsonb_build_object('johku', coalesce(rep -> 'johku', '{}'::jsonb) || jsonb_build_object('balance', bal -> 'johku')),
    'activity', act);
  if false then return rep; end if;
  for el in select * from jsonb_array_elements(rep -> 'own' -> 'rows') loop
    v_body := v_body || concat_ws(';', 'oma', booking._csv(el ->> 'code_masked'), booking._csv(el ->> 'buyer'), booking._csv(el ->> 'package'),
      booking._csvmoney(coalesce((el ->> 'initial')::numeric, 0)), booking._csvmoney(coalesce((el ->> 'balance')::numeric, 0)), booking._csvmoney(coalesce((el ->> 'net')::numeric, 0)),
      booking._csvnum(coalesce((el ->> 'vat_rate')::numeric, 0)), booking._csvmoney(coalesce((el ->> 'vat')::numeric, 0)), booking._csvmoney(coalesce((el ->> 'gross')::numeric, 0)),
      booking._csv(el ->> 'sold_on'), booking._csv(el ->> 'valid_to'), booking._csv(el ->> 'status'), booking._csv(el ->> 'vat_treatment')) || v_cr;
  end loop;
  foreach bucket in array array['oma_myynnissa', 'oma_maksuton'] loop
    b := case bucket when 'oma_myynnissa' then rep -> 'own' -> 'at_sale' else rep -> 'own' -> 'complimentary' end;
    v_body := v_body || concat_ws(';', 'yhteenveto', bucket, b ->> 'count', '',
      booking._csvmoney((b ->> 'initial')::numeric), booking._csvmoney((b ->> 'balance')::numeric), booking._csvmoney((b ->> 'net')::numeric),
      '', booking._csvmoney((b ->> 'vat')::numeric), booking._csvmoney((b ->> 'gross')::numeric), '', '', '', '') || v_cr;
  end loop;
  foreach bucket in array array['native_paid', 'native_complimentary'] loop
    b := rep -> 'balance' -> bucket;
    v_body := v_body || concat_ws(';', 'saldo', case bucket when 'native_paid' then 'oma_maksettu' else 'oma_maksuton' end,
      'alkusaldo', '', '', '', '', booking._csvmoney(coalesce((b ->> 'opening')::numeric, 0))) || v_cr;
    v_body := v_body || concat_ws(';', 'saldo', case bucket when 'native_paid' then 'oma_maksettu' else 'oma_maksuton' end,
      'myyty', '', '', '', '', booking._csvmoney(coalesce((b ->> 'sold')::numeric, 0))) || v_cr;
    v_body := v_body || concat_ws(';', 'saldo', case bucket when 'native_paid' then 'oma_maksettu' else 'oma_maksuton' end,
      'lunastettu', '', '', '', '', booking._csvmoney(coalesce((b ->> 'redeemed')::numeric, 0))) || v_cr;
    v_body := v_body || concat_ws(';', 'saldo', case bucket when 'native_paid' then 'oma_maksettu' else 'oma_maksuton' end,
      'muu', '', '', '', '', booking._csvmoney(coalesce((b ->> 'other')::numeric, 0))) || v_cr;
    v_body := v_body || concat_ws(';', 'saldo', case bucket when 'native_paid' then 'oma_maksettu' else 'oma_maksuton' end,
      'vanhentunut', '', '', '', '', booking._csvmoney(coalesce((b ->> 'expired')::numeric, 0))) || v_cr;
    v_body := v_body || concat_ws(';', 'saldo', case bucket when 'native_paid' then 'oma_maksettu' else 'oma_maksuton' end,
      'loppusaldo', '', '', '', '', booking._csvmoney(coalesce((b ->> 'closing')::numeric, 0))) || v_cr;
  end loop;
  v_body := v_body || 'aktiviteetti_otsikko;lahde;merkinta;myyty_kpl;myyty_eur;kaytetty_kpl;kaytetty_eur;vanhentunut_kpl;vanhentunut_eur;muut;alkusaldo;loppusaldo' || v_cr;
  for el in select value from jsonb_array_elements(act -> 'rows') loop
    v_body := v_body || concat_ws(';', 'aktiviteetti', booking._gc_activity_csv_source(el ->> 'source'),
      case when coalesce((el ->> 'accounting')::boolean, false) then 'kirjanpito' else 'tiedoksi' end,
      case when coalesce((el ->> 'sold_applicable')::boolean, false) then coalesce(el ->> 'sold_count', '0') else '' end,
      case when coalesce((el ->> 'sold_applicable')::boolean, false) then booking._csvmoney(coalesce((el ->> 'sold_gross')::numeric, 0)) else '' end,
      coalesce(el ->> 'redeemed_count', '0'),
      booking._csvmoney(coalesce((el ->> 'redeemed_gross')::numeric, 0)),
      case when coalesce((el ->> 'balance_applicable')::boolean, false) then coalesce(el ->> 'expired_count', '0') else '' end,
      case when coalesce((el ->> 'balance_applicable')::boolean, false) then booking._csvmoney(coalesce((el ->> 'expired_gross')::numeric, 0)) else '' end,
      case when coalesce((el ->> 'balance_applicable')::boolean, false) and abs(coalesce((el ->> 'other_gross')::numeric, 0)) >= 0.005 then booking._csvmoney((el ->> 'other_gross')::numeric) else '' end,
      case when coalesce((el ->> 'balance_applicable')::boolean, false) then booking._csvmoney(coalesce((el ->> 'opening')::numeric, 0)) else '' end,
      case when coalesce((el ->> 'balance_applicable')::boolean, false) then booking._csvmoney(coalesce((el ->> 'closing')::numeric, 0)) else '' end) || v_cr;
    for ev in select value from jsonb_array_elements(coalesce(el -> 'events', '[]'::jsonb)) loop
      v_body := v_body || concat_ws(';', 'tapahtuma', booking._gc_activity_csv_source(el ->> 'source'),
        ev ->> 'kind', ev ->> 'date', coalesce(ev ->> 'order_no', ''),
        booking._csvmoney(coalesce((ev ->> 'amount')::numeric, 0)), booking._csv(ev ->> 'code_masked'),
        case when coalesce((ev ->> 'value_card')::boolean, false) then 'arvolahjakortti' else '' end,
        case when ev ->> 'kind' = 'other' then coalesce(ev ->> 'reason', '') else '' end) || v_cr;
    end loop;
  end loop;
  b := act -> 'totals';
  v_body := v_body || concat_ws(';', 'yhteensa', 'kaikki', 'ei_kirjanpitosumma',
    coalesce(b ->> 'sold_count', '0'), booking._csvmoney(coalesce((b ->> 'sold_gross')::numeric, 0)),
    coalesce(b ->> 'redeemed_count', '0'), booking._csvmoney(coalesce((b ->> 'redeemed_gross')::numeric, 0)),
    coalesce(b ->> 'expired_count', '0'), booking._csvmoney(coalesce((b ->> 'expired_gross')::numeric, 0)),
    case when abs(coalesce((b ->> 'other_gross')::numeric, 0)) >= 0.005 then booking._csvmoney((b ->> 'other_gross')::numeric) else '' end,
    booking._csvmoney(coalesce((b ->> 'opening')::numeric, 0)), booking._csvmoney(coalesce((b ->> 'closing')::numeric, 0))) || v_cr;
  return jsonb_build_object('filename', format('lahjakortit_%s_%s.csv', v_to, p_filter), 'mime', 'text/csv;charset=utf-8',
                            'content', chr(65279) || 'osio;koodi;ostaja;paketti;alkuperainen;saldo;netto;alv_%;alv_eur;brutto;myyntipaiva;voimassa;tila;alv_kasittely' || v_cr || v_body);
end $function$;

create function booking._monthly_report_fees_csv(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $function$
declare
  v_rep jsonb; v_body text := ''; v_cr text := E'\r\n';
begin
  if p_from is null or p_to is null or p_to < p_from or (p_to - p_from) > 366 then
    perform booking._err('invalid_param', 'Virheellinen aikaväli (enintään 366 päivää)');
  end if;
  

  with lines as (
    select 'sale'::text as direction, p.provider, p.method, pm.label as method_label, p.amount as gross,
           case when p.provider_fee is not null then 'actual' when rule.id is not null then 'estimated' else 'missing' end as basis,
           case when p.provider_fee is not null then round(p.provider_fee, 2)
                when rule.id is not null then round(rule.fixed_eur + p.amount * rule.percent / 100, 2)
                else null end as fee
      from booking.payments p
      left join booking.payment_methods pm on pm.code = p.method
      left join lateral (
        select f.id, f.fixed_eur, f.percent
          from booking.payment_fee_rules f
         where f.active and f.provider = p.provider and (f.method = p.method or f.method = '*')
         order by case when f.method = p.method then 0 else 1 end, f.id
         limit 1
      ) rule on true
     where p.status in ('paid', 'partially_refunded', 'refunded')
       and p.paid_at is not null
       and (p.paid_at at time zone 'Europe/Helsinki')::date between p_from and p_to
       and p.method is distinct from 'gift_card'
       and p.gift_card_id is null
       and not booking._acct_excluded(p.order_id, p.id)
    union all
    select 'refund', p.provider, p.method, pm.label, f.amount,
           case when f.provider_fee is not null then 'actual' when rule.id is not null then 'estimated' else 'missing' end,
           case when f.provider_fee is not null then round(f.provider_fee, 2)
                when rule.id is not null then round(rule.fixed_eur + f.amount * rule.percent / 100, 2)
                else null end
      from booking.refunds f
      join booking.payments p on p.id = f.payment_id
      left join booking.payment_methods pm on pm.code = p.method
      left join lateral (
        select r.id, r.fixed_eur, r.percent
          from booking.payment_fee_rules r
         where r.active and r.provider = p.provider and (r.method = p.method or r.method = '*')
         order by case when r.method = p.method then 0 else 1 end, r.id
         limit 1
      ) rule on true
     where f.status = 'done' and f.done_at is not null
       and (f.done_at at time zone 'Europe/Helsinki')::date between p_from and p_to
       and p.method is distinct from 'gift_card'
       and p.gift_card_id is null
       and not booking._acct_excluded(p.order_id, p.id)
  ),
  agg as (
    select direction, provider, method, max(method_label) as method_label, basis,
           count(*)::int as n,
           round(sum(gross), 2) as gross,
           case when bool_or(fee is null) then null else round(sum(fee), 2) end as fee
      from lines
     group by direction, provider, method, basis
  ),
  tot as (
    select
      count(*) filter (where direction = 'sale')::int as sales_count,
      coalesce(round(sum(gross) filter (where direction = 'sale'), 2), 0) as sales_gross,
      count(*) filter (where direction = 'sale' and fee is null)::int as sales_missing,
      coalesce(round(sum(fee) filter (where direction = 'sale'), 2), 0) as sales_fee_sum,
      count(*) filter (where direction = 'refund')::int as refund_count,
      coalesce(round(sum(gross) filter (where direction = 'refund'), 2), 0) as refund_gross,
      count(*) filter (where direction = 'refund' and fee is null)::int as refund_missing,
      coalesce(round(sum(fee) filter (where direction = 'refund'), 2), 0) as refund_fee_sum
    from lines
  )
  select jsonb_build_object(
    'period', jsonb_build_object('from', p_from, 'to', p_to, 'kind', 'range'),
    'timezone', 'Europe/Helsinki',
    'basis', 'paid_at',
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
               'provider', a.provider,
               'provider_label', booking._provider_admin_label(a.provider),
               'method', a.method,
               'method_label', coalesce(a.method_label, a.method),
               'direction', a.direction,
               'basis', a.basis,
               'count', a.n,
               'gross', a.gross,
               'fee', a.fee,
               'net', case when a.fee is null then null
                           when a.direction = 'sale' then round(a.gross - a.fee, 2)
                           else round(-(a.gross + a.fee), 2) end)
             order by case a.direction when 'sale' then 0 else 1 end, a.provider, a.method,
                      case a.basis when 'actual' then 0 when 'estimated' then 1 else 2 end)
        from agg a), '[]'::jsonb),
    'totals', (
      select jsonb_build_object(
        'sales_count', t.sales_count,
        'sales_gross', t.sales_gross,
        'sales_fee', case when t.sales_missing > 0 then null else t.sales_fee_sum end,
        'sales_net', case when t.sales_missing > 0 then null else round(t.sales_gross - t.sales_fee_sum, 2) end,
        'refund_count', t.refund_count,
        'refund_gross', t.refund_gross,
        'refund_fee', case when t.refund_missing > 0 then null else t.refund_fee_sum end,
        'refund_net', case when t.refund_missing > 0 then null else round(-(t.refund_gross + t.refund_fee_sum), 2) end,
        'settlement', case when t.sales_missing > 0 or t.refund_missing > 0 then null
                           else round((t.sales_gross - t.sales_fee_sum) - (t.refund_gross + t.refund_fee_sum), 2) end,
        'missing', t.sales_missing + t.refund_missing)
      from tot t)
  ) into v_rep;

  

  select coalesce((
    select string_agg(concat_ws(';',
             booking._csv(x ->> 'provider_label'),
             booking._csv(x ->> 'method_label'),
             case x ->> 'direction' when 'refund' then 'hyvitys' else 'maksu' end,
             case x ->> 'basis' when 'actual' then 'toteutunut' when 'estimated' then 'arvio' else 'puuttuu' end,
             coalesce(x ->> 'count', '0'),
             booking._csvmoney(coalesce((x ->> 'gross')::numeric, 0)),
             case when x ->> 'fee' is null then '' else booking._csvmoney((x ->> 'fee')::numeric) end,
             case when x ->> 'net' is null then '' else booking._csvmoney((x ->> 'net')::numeric) end),
           v_cr order by t.n) || v_cr
      from jsonb_array_elements(v_rep -> 'rows') with ordinality as t(x, n)
  ), '') into v_body;
  return jsonb_build_object(
    'filename', format('palkkiot_%s_%s.csv', p_from, p_to),
    'mime', 'text/csv;charset=utf-8',
    'content', chr(65279) || 'palvelu;maksutapa;laji;lahde;kpl;brutto;provisio;netto' || v_cr || v_body);
end $function$;

revoke all on function booking._monthly_report_csv(date, date, text) from public, anon, authenticated, service_role;
revoke all on function booking._monthly_report_gift_cards_csv(text, date, date) from public, anon, authenticated, service_role;
revoke all on function booking._monthly_report_fees_csv(date, date) from public, anon, authenticated, service_role;

-- Kuukauden tiedot edge-funktiolle (vain service_role).
create function booking.svc_monthly_report_data(p_month text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_from date; v_to date; v jsonb;
begin
  if booking._jwt_role() is distinct from 'service_role' then perform booking._err('forbidden', 'Vain palvelurooli'); end if;
  if p_month is null or p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' then perform booking._err('invalid_param', 'Kuukausi muodossa YYYY-MM'); end if;
  v_from := (p_month || '-01')::date;
  v_to := (v_from + interval '1 month' - interval '1 day')::date;
  -- sama sisältö kuin hallinnan admin_report_month
  v := booking._report_json(v_from, v_to, false, true);
  v := jsonb_set(v, '{totals,gross_after_refunds}', v -> 'totals' -> 'net_after_refunds');
  v := v || jsonb_build_object('johku_refunds', booking._report_johku_refunds(v_from, v_to));
  v := jsonb_set(v, '{period,kind}', '"month"'::jsonb);
  return jsonb_build_object(
    'month', p_month, 'from', v_from, 'to', v_to,
    'enabled', booking._flag_on('reports.monthly_email_enabled'),
    'recipients', coalesce(booking._setting('reports.monthly_email_recipients', '[]'::jsonb), '[]'::jsonb),
    'formats', coalesce(booking._setting('reports.monthly_email_formats', '["xlsx","pdf"]'::jsonb), '["xlsx","pdf"]'::jsonb),
    'report', v,
    'csv', jsonb_build_object(
      'summary', booking._monthly_report_csv(v_from, v_to, 'summary') ->> 'content',
      'methods', booking._monthly_report_csv(v_from, v_to, 'methods') ->> 'content',
      'transactions', booking._monthly_report_csv(v_from, v_to, 'lines') ->> 'content',
      'vat', booking._monthly_report_csv(v_from, v_to, 'vat') ->> 'content',
      'giftcards', booking._monthly_report_gift_cards_csv('all', v_from, v_to) ->> 'content',
      'fees', booking._monthly_report_fees_csv(v_from, v_to) ->> 'content',
      'johku_refunds', booking._monthly_report_csv(v_from, v_to, 'johku_refunds') ->> 'content'));
end $$;
revoke all on function booking.svc_monthly_report_data(text) from public, anon, authenticated;
grant execute on function booking.svc_monthly_report_data(text) to service_role;

-- Varaus ennen lähetystä. Palauttaa claimed=false, jos kuukausi on jo lähetetty tai lähetys on kesken.
create function booking.svc_monthly_report_claim(p_kind text, p_month text, p_recipients jsonb default '[]'::jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r booking.report_deliveries; v_new boolean;
begin
  if booking._jwt_role() is distinct from 'service_role' then perform booking._err('forbidden', 'Vain palvelurooli'); end if;
  if p_kind is null or p_kind not in ('monthly', 'monthly_preview', 'monthly_dry_run') then perform booking._err('invalid_param', 'kind'); end if;
  if p_month is null or p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' then perform booking._err('invalid_param', 'Kuukausi muodossa YYYY-MM'); end if;
  insert into booking.report_deliveries (kind, month, recipients, status, attempts)
  values (p_kind, p_month, coalesce(p_recipients, '[]'::jsonb), case when p_kind = 'monthly_dry_run' then 'dry_run' else 'sending' end, 1)
  on conflict (kind, month) do nothing
  returning * into r;
  v_new := found;
  if not v_new then
    select * into r from booking.report_deliveries where kind = p_kind and month = p_month for update;
    if p_kind = 'monthly_dry_run' then
      update booking.report_deliveries set attempts = attempts + 1, recipients = coalesce(p_recipients, recipients), status = 'dry_run', updated_at = now()
       where id = r.id returning * into r;
    elsif r.status = 'sent' then
      return jsonb_build_object('claimed', false, 'reason', 'already_sent', 'id', r.id, 'resend_id', r.resend_id, 'sent_at', r.sent_at);
    elsif r.status = 'sending' and r.updated_at > now() - interval '15 minutes' then
      return jsonb_build_object('claimed', false, 'reason', 'in_progress', 'id', r.id);
    else
      update booking.report_deliveries set status = 'sending', attempts = attempts + 1, recipients = coalesce(p_recipients, recipients), error = null, updated_at = now()
       where id = r.id returning * into r;
    end if;
  end if;
  return jsonb_build_object('claimed', true, 'id', r.id, 'attempts', r.attempts, 'status', r.status);
end $$;
revoke all on function booking.svc_monthly_report_claim(text, text, jsonb) from public, anon, authenticated;
grant execute on function booking.svc_monthly_report_claim(text, text, jsonb) to service_role;

create function booking.svc_monthly_report_mark(p_id bigint, p_status text, p_resend_id text default null, p_error text default null, p_attachments jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r booking.report_deliveries;
begin
  if booking._jwt_role() is distinct from 'service_role' then perform booking._err('forbidden', 'Vain palvelurooli'); end if;
  if p_status is null or p_status not in ('sent', 'failed', 'dry_run') then perform booking._err('invalid_param', 'status'); end if;
  update booking.report_deliveries
     set status = p_status,
         resend_id = coalesce(p_resend_id, resend_id),
         error = left(p_error, 1000),
         attachments = coalesce(p_attachments, attachments),
         sent_at = case when p_status = 'sent' then now() else sent_at end,
         updated_at = now()
   where id = p_id
  returning * into r;
  if not found then perform booking._err('not_found', 'Lähetysriviä ei löydy'); end if;
  return jsonb_build_object('ok', true, 'id', r.id, 'status', r.status);
end $$;
revoke all on function booking.svc_monthly_report_mark(bigint, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function booking.svc_monthly_report_mark(bigint, text, text, text, jsonb) to service_role;

-- pg_cron kutsuu tätä (VAIN TUOTANTO). Kutsuu edge-funktiota; ei lähetä itse mitään.
-- Ohittaa kutsun, jos edellisen kuukauden oikea lähetys on jo kirjattu lähetetyksi.
create function booking.monthly_report_dispatch() returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_secret text;
  v_url text;
  v_month text := to_char((date_trunc('month', (now() at time zone 'Europe/Helsinki')) - interval '1 month'), 'YYYY-MM');
begin
  if exists (select 1 from booking.report_deliveries d where d.kind = 'monthly' and d.month = v_month and d.status = 'sent') then
    return;
  end if;
  select s.decrypted_secret into v_secret
    from vault.decrypted_secrets s
   where s.name = 'calendar_sync_cron_secret';
  if v_secret is null or v_secret = '' then
    raise notice 'monthly_report: calendar_sync_cron_secret puuttuu, ajo ohitetaan';
    return;
  end if;
  v_url := rtrim(coalesce(booking._setting('functions_base_url') #>> '{}', ''), '/') || '/monthly-report-dispatch';
  if v_url = '/monthly-report-dispatch' then
    raise notice 'monthly_report: functions_base_url puuttuu, ajo ohitetaan';
    return;
  end if;
  perform net.http_post(
    url := v_url,
    body := jsonb_build_object('source', 'cron'),
    headers := jsonb_build_object('content-type', 'application/json', 'x-sync-secret', v_secret),
    timeout_milliseconds := 120000);
end $$;
revoke all on function booking.monthly_report_dispatch() from public, anon, authenticated;
