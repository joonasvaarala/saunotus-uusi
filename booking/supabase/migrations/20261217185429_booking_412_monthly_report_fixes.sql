-- KOO-44 jatkokorjaukset (booking_412): kuukausiraportin Lahjakortit-välilehti raporttikuukauden lopun tilanteessa ja omat lahjakortit
-- monikäyttöisinä arvoseteleinä (ALV 0 % myynnissä), tuote- ja lahjakorttitositteiden kappalemäärät erikseen, Montonio nimellä "Montonio".
-- Ei muuta asetuksia (reports.monthly_email_enabled pysyy ennallaan), hintoja, ALV-kantoja eikä URL-osoitteita.

-- KOO-44 korjaus 1–2: Lahjakortit-välilehti raporttikuukauden lopun tilanteessa, omat lahjakortit monikäyttöisinä arvoseteleinä (ALV 0 % myynnissä).
create or replace function booking._monthly_report_gift_cards_csv(p_filter text, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $function$
declare
  rep jsonb; bal jsonb; act jsonb; v_from date; v_to date; v_body text := ''; v_cr text := E'\r\n'; el jsonb; ev jsonb; bucket text; b jsonb;
  v_t1 timestamptz; v_rows jsonb; v_paid jsonb; v_comp jsonb;
begin
  if p_filter is null or p_filter not in ('open', 'used', 'all') then perform booking._err('invalid_param', 'p_filter: open|used|all'); end if;
  v_to := coalesce(p_to, (timezone('Europe/Helsinki', now()))::date);
  v_from := coalesce(p_from, v_to);
  if v_to < v_from or v_to - v_from > 366 then perform booking._err('invalid_param', 'Virheellinen aikaväli (enintään 366 päivää)'); end if;
  v_t1 := ((v_to + 1)::timestamp at time zone 'Europe/Helsinki');
  bal := booking._gc_period_balance(v_from, v_to);
  act := booking._gc_period_activity(v_from, v_to);
  -- omat kortit, jotka on myyty (tai luotu) viimeistään v_to; saldo ja tila tilanteessa v_to lopussa
  with c as (
    select g.*,
           (coalesce(g.activated_at, g.created_at) at time zone 'Europe/Helsinki')::date as sold_on,
           coalesce((select l.balance_after from booking.gift_card_ledger l where l.gift_card_id = g.id and l.at < v_t1 order by l.at desc, l.id desc limit 1), 0) as bal_end,
           (select l.reason from booking.gift_card_ledger l where l.gift_card_id = g.id and l.at < v_t1 and l.reason in ('cancel', 'cancel_refund', 'reactivate') order by l.at desc, l.id desc limit 1) as last_cancel,
           coalesce((select l.old_valid_to from booking.gift_card_ledger l where l.gift_card_id = g.id and l.at >= v_t1 and l.reason = 'expiry_change' and l.old_valid_to is not null order by l.at, l.id limit 1), g.valid_to) as valid_end,
           (g.activated_at is not null and g.activated_at < v_t1) as activated_end
      from booking.gift_cards g
     where not (g.source = 'johku' or g.accounting_origin = 'johku')
  ), s as (
    select c.*,
           case when c.last_cancel in ('cancel', 'cancel_refund')
                       or (c.status = 'cancelled' and c.last_cancel is null and (c.updated_at < v_t1 or not exists (select 1 from booking.gift_card_ledger l where l.gift_card_id = c.id))) then 'cancelled'
                when not c.activated_end then 'pending_payment'
                when c.valid_end is not null and c.valid_end < v_to then 'expired'
                when c.bal_end <= 0 then 'used'
                else 'active' end as st
      from c
     where c.sold_on <= v_to
  ), f as (
    select * from s
     where case p_filter
             when 'open' then st = 'active' and bal_end > 0
             when 'used' then st = 'used'
             else true end
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'code_masked', '****-****-' || right(f.code, 4),
           'buyer', coalesce(nullif(btrim(f.buyer_name), ''), (select cu.name from booking.customers cu where cu.id = f.buyer_customer_id), ''),
           'package', coalesce((select p.name from booking.gift_card_packages p where p.code = f.package_code), f.package_code, ''),
           'initial', f.initial_amount,
           'balance', f.bal_end,
           -- omat lahjakortit ovat monikäyttöisiä arvoseteleitä: ALV 0 % myynnissä, ALV vasta lunastuksessa (Joonas 17.12.2026)
           'net', f.initial_amount,
           'vat_rate', 0,
           'vat', 0,
           'gross', f.initial_amount,
           'sold_on', to_char(f.sold_on, 'YYYY-MM-DD'),
           'valid_to', f.valid_end,
           'status', f.st,
           'complimentary', f.complimentary,
           'vat_treatment', case when f.complimentary then 'maksuton' else 'at_redemption' end) order by f.sold_on, right(f.code, 4)), '[]'::jsonb),
         (select jsonb_build_object('count', count(*), 'initial', coalesce(sum(x.initial_amount), 0), 'balance', coalesce(sum(x.bal_end), 0), 'net', coalesce(sum(x.initial_amount), 0), 'vat', 0, 'gross', coalesce(sum(x.initial_amount), 0)) from f x where not x.complimentary),
         (select jsonb_build_object('count', count(*), 'initial', coalesce(sum(x.initial_amount), 0), 'balance', coalesce(sum(x.bal_end), 0), 'net', coalesce(sum(x.initial_amount), 0), 'vat', 0, 'gross', coalesce(sum(x.initial_amount), 0)) from f x where x.complimentary)
    into v_rows, v_paid, v_comp
    from f;
  rep := jsonb_build_object('own', jsonb_build_object('rows', v_rows, 'at_sale', v_paid, 'complimentary', v_comp),
    'balance', jsonb_build_object('native_paid', bal -> 'native_paid', 'native_complimentary', bal -> 'native_complimentary'),
    'activity', act);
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
revoke all on function booking._monthly_report_gift_cards_csv(text, date, date) from public, anon, authenticated, service_role;

revoke all on function booking.svc_monthly_report_data(text) from public, anon, authenticated;
-- KOO-44 korjaus 3: tuote- ja lahjakorttitositteiden kappalemäärät erikseen PDF:n yhteenvetoon.
create or replace function booking.svc_monthly_report_data(p_month text) returns jsonb
language plpgsql stable security definer set search_path = '' as $function$
declare
  v_from date; v_to date; v jsonb; v_methods text; c jsonb;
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
  -- korjaus 3: kappalemäärät erikseen tuotemyynnille ja lahjakorttimyynnille (tosite, jonka kaikki rivit ovat lahjakortteja)
  with rc as (
    select r.kind as doc_kind, r.snapshot s
      from booking.receipts r
     where (r.issued_at at time zone 'Europe/Helsinki')::date between v_from and v_to
       and not booking._acct_excluded(r.order_id, r.payment_id)
       and coalesce(r.snapshot -> 'payment' ->> 'method', '') is distinct from 'invoice'
       and coalesce((r.snapshot ->> 'informational')::boolean, false) = false
  ), x as (
    select doc_kind,
           exists (select 1 from jsonb_array_elements(coalesce(s -> 'lines', '[]'::jsonb)) l where coalesce(l ->> 'kind', '') = 'gift_card')
           and not exists (select 1 from jsonb_array_elements(coalesce(s -> 'lines', '[]'::jsonb)) l where coalesce(l ->> 'kind', '') <> 'gift_card') as gc_only
      from rc
  )
  select jsonb_build_object(
    'product_receipts', count(*) filter (where doc_kind = 'receipt' and not gc_only),
    'gift_card_receipts', count(*) filter (where doc_kind = 'receipt' and gc_only),
    'product_refund_receipts', count(*) filter (where doc_kind = 'refund_receipt' and not gc_only),
    'gift_card_refund_receipts', count(*) filter (where doc_kind = 'refund_receipt' and gc_only))
    into c from x;
  v := jsonb_set(v, '{totals}', coalesce(v -> 'totals', '{}'::jsonb) || c || jsonb_build_object('split_counts', true));
  -- korjaus 4: Montonio näkyy nimellä "Montonio" (ei kuitin kieliversion mukaista "Pay online" / "Maksa verkossa")
  v_methods := booking._monthly_report_csv(v_from, v_to, 'methods') ->> 'content';
  v_methods := replace(replace(replace(replace(v_methods, chr(10) || 'Pay online;', chr(10) || 'Montonio;'), chr(10) || '"Pay online";', chr(10) || 'Montonio;'),
                               chr(10) || 'Maksa verkossa;', chr(10) || 'Montonio;'), chr(10) || '"Maksa verkossa";', chr(10) || 'Montonio;');
  v := jsonb_set(v, '{by_method}', coalesce((select jsonb_agg(case when e ->> 'method' = 'montonio' then e || '{"label":"Montonio"}'::jsonb else e end order by n)
                                              from jsonb_array_elements(coalesce(v -> 'by_method', '[]'::jsonb)) with ordinality t(e, n)), '[]'::jsonb));
  return jsonb_build_object(
    'month', p_month, 'from', v_from, 'to', v_to,
    'enabled', booking._flag_on('reports.monthly_email_enabled'),
    'recipients', coalesce(booking._setting('reports.monthly_email_recipients', '[]'::jsonb), '[]'::jsonb),
    'formats', coalesce(booking._setting('reports.monthly_email_formats', '["xlsx","pdf"]'::jsonb), '["xlsx","pdf"]'::jsonb),
    'report', v,
    'csv', jsonb_build_object(
      'summary', booking._monthly_report_csv(v_from, v_to, 'summary') ->> 'content',
      'methods', v_methods,
      'transactions', booking._monthly_report_csv(v_from, v_to, 'lines') ->> 'content',
      'vat', booking._monthly_report_csv(v_from, v_to, 'vat') ->> 'content',
      'giftcards', booking._monthly_report_gift_cards_csv('all', v_from, v_to) ->> 'content',
      'fees', booking._monthly_report_fees_csv(v_from, v_to) ->> 'content',
      'johku_refunds', booking._monthly_report_csv(v_from, v_to, 'johku_refunds') ->> 'content'));
end $function$;
grant execute on function booking.svc_monthly_report_data(text) to service_role;
