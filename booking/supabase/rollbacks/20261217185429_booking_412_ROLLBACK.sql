-- booking_412 rollback: palauttaa booking_410:n funktiot.
CREATE OR REPLACE FUNCTION booking._monthly_report_gift_cards_csv(p_filter text, p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
end $function$

;
CREATE OR REPLACE FUNCTION booking.svc_monthly_report_data(p_month text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
end $function$

;
revoke all on function booking._monthly_report_gift_cards_csv(text, date, date) from public, anon, authenticated, service_role;
revoke all on function booking.svc_monthly_report_data(text) from public, anon, authenticated;
grant execute on function booking.svc_monthly_report_data(text) to service_role;
