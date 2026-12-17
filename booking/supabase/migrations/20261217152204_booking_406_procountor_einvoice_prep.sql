-- booking_406 (KOO-42, Joonas 17.12.2026 "Joo hoida homma"): Procountor-verkkolaskutuksen valmistelu.
-- Ei muuta yhtään asetusta, tilaa eikä lippua. Ei lähetä mitään.
--  1) invoice_normalized: asiakkaan osoite myös osina (street, zip, city, country) ja laskun laji (kind).
--     Procountorin ELECTRONIC_INVOICE vaatii katuosoitteen, postinumeron ja kaupungin erikseen.
--     Vanha yhdistetty 'address'-teksti säilyy ennallaan (lisäys, ei muutos).
--  2) admin_set_procountor_settings: tila live vaatii ALV-tilan. Myynti- ja maksutapatilit vaaditaan vain,
--     kun päivän myyntikirjaus (daily_enabled) on päällä. Näin pelkkä verkkolaskujen välitys voidaan
--     ottaa käyttöön ilman päiväkirjauksen tilikarttaa. Muu logiikka on sama kuin booking_349.
-- Funktioiden oikeudet säilyvät (create or replace).

CREATE OR REPLACE FUNCTION booking.invoice_normalized(p_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare i booking.invoices; c jsonb; v_notes text;
begin
  select * into i from booking.invoices where id = p_id;
  if not found then return null; end if;
  c := i.customer_snapshot;
  v_notes := nullif(btrim(coalesce(i.notes, '')), '');
  if nullif(btrim(coalesce(i.buyer_reference, c ->> 'buyer_reference', '')), '') is not null then
    v_notes := nullif(concat_ws(E'\n', 'Viitteenne: ' || coalesce(i.buyer_reference, c ->> 'buyer_reference'), v_notes), '');
  end if;
  return jsonb_build_object(
    'customer', jsonb_build_object(
      'name', c ->> 'name',
      'business_id', c ->> 'business_id',
      'vat_id', c ->> 'vat_id',
      'einvoice_address', c ->> 'einvoice_address',
      'einvoice_operator', c ->> 'einvoice_operator',
      'email', c ->> 'email',
      'address', c ->> 'address',
      -- booking_406: osoite osina Procountorin verkkolaskua varten (katu, postinumero ja kaupunki pakollisia)
      'street', nullif(btrim(coalesce(c ->> 'street', '')), ''),
      'zip', nullif(btrim(coalesce(c ->> 'zip', '')), ''),
      'city', nullif(btrim(coalesce(c ->> 'city', '')), ''),
      'country', nullif(btrim(coalesce(c ->> 'country', '')), '')),
    'kind', i.kind,
    'number', i.invoice_no,
    'date', i.invoice_date,
    'due_date', i.due_date,
    'reference', i.reference_no,
    'currency', i.currency,
    'lines', coalesce((select jsonb_agg(jsonb_build_object(
        'description', l.description, 'quantity', l.quantity, 'unit', l.unit,
        'unit_price_net', l.unit_price_net, 'unit_price_gross', l.unit_price_gross,
        'price_basis', l.price_basis, 'vat_rate', l.vat_rate) order by l.line_no)
      from booking.invoice_lines l where l.invoice_id = i.id), '[]'::jsonb),
    'notes', v_notes);
end $function$;

CREATE OR REPLACE FUNCTION booking.admin_set_procountor_settings(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  cur booking.integration_config;
  s jsonb; v_mode text; env text; approved text; vat text; prefix text; iban text;
  accounts jsonb; sales jsonb := '{}'::jsonb; clearing jsonb := '{}'::jsonb; rounding text; vat_rounding text; provider_fee text;
  k text; v text; daily boolean;
  rates text[] := array['25.5','13.5','0','14','24','10'];
  methods text[] := array['cash','card_terminal','mobilepay','bank_transfer','invoice','gift_card','partner_voucher','partner_voucher_kokemuskauppa','partner_voucher_offerilla','partner_voucher_elamyslahjat','visma_pay','montonio','annual_card','pay_later','other'];
begin
  perform booking._require_permission('settings.edit');
  if p is null or jsonb_typeof(p) <> 'object' then perform booking._err('invalid_setting', 'Asetusten pitää olla objekti'); end if;
  if booking._json_has_secret_key(p) then perform booking._err('secrets_not_allowed', 'Salaisuuksia ei tallenneta asetuksiin'); end if;
  select * into cur from booking.integration_config where key = 'procountor';
  if not found then perform booking._err('not_configured', 'procountor-asetus puuttuu'); end if;
  v_mode := coalesce(nullif(btrim(p->>'mode'), ''), cur.mode);
  if v_mode not in ('off', 'dry_run', 'live') then perform booking._err('invalid_setting', 'Tila on off, dry_run tai live'); end if;
  env := lower(btrim(coalesce(p->>'environment', cur.settings->>'environment', 'pts')));
  if env in ('sandbox', '') then env := 'pts'; end if;
  if env not in ('pts', 'prod') then perform booking._err('invalid_setting', 'Ympäristö on pts tai prod'); end if;
  if p ? 'approved_by' then approved := btrim(coalesce(p->>'approved_by', ''));
  else approved := btrim(coalesce(cur.settings->>'approved_by', '')); end if;
  if approved <> '' and (char_length(approved) < 3 or char_length(approved) > 80 or approved like 'eyJ%') then
    perform booking._err('invalid_setting', 'approved_by on nimi ja päivä, ei tunnusta');
  end if;
  if v_mode = 'live' and approved = '' then perform booking._err('approval_required', 'Yhdistetty tila vaatii approved_by'); end if;
  if p ? 'daily_enabled' and jsonb_typeof(p->'daily_enabled') is distinct from 'boolean' then perform booking._err('invalid_setting', 'daily_enabled on totuusarvo'); end if;
  if p ? 'vat_status' then vat := btrim(coalesce(p->>'vat_status', ''));
  else vat := btrim(coalesce(cur.settings->>'vat_status', '')); end if;
  if vat <> '' and vat !~ '^[0-9]{1,4}$' then perform booking._err('invalid_setting', 'ALV-tila on 1–4 numeroa'); end if;
  prefix := btrim(coalesce(nullif(p->>'api_prefix', ''), cur.settings->>'api_prefix', '/supported/api'));
  if prefix !~ '^/api$|^/latest/api$|^/supported/api$|^/v[0-9]{4}/api$' then perform booking._err('invalid_setting', 'API-etuliite ei kelpaa'); end if;
  if p ? 'bank_account' then iban := upper(regexp_replace(coalesce(p->>'bank_account', ''), '\s', '', 'g'));
  else iban := coalesce(cur.settings->>'bank_account', ''); end if;
  if iban <> '' and iban !~ '^[A-Z]{2}[0-9]{2}[A-Z0-9]{10,30}$' then perform booking._err('invalid_setting', 'Tilinumero on IBAN tai tyhjä'); end if;
  accounts := coalesce(p->'accounts', '{}'::jsonb);
  if jsonb_typeof(accounts) <> 'object' then perform booking._err('invalid_setting', 'accounts on objekti'); end if;
  rounding := btrim(coalesce(accounts->>'rounding', ''));
  if rounding <> '' and rounding !~ '^[0-9A-Za-z]{1,20}$' then perform booking._err('invalid_setting', 'Tilinumero ei kelpaa'); end if;
  -- booking_347 (K5): ALV-pyöristystili
  vat_rounding := btrim(coalesce(accounts->>'vat_rounding', ''));
  -- booking_349 (K9): maksunvälityskulujen tili
  -- puuttuva avain säilyttää nykyisen arvon (vanhempi lomake ei lähetä kenttää)
  if accounts ? 'provider_fee' then provider_fee := btrim(coalesce(accounts->>'provider_fee', ''));
  else provider_fee := btrim(coalesce(cur.settings#>>'{accounts,provider_fee}', '')); end if;
  if provider_fee <> '' and provider_fee !~ '^[0-9A-Za-z]{1,20}$' then perform booking._err('invalid_setting', 'Tilinumero ei kelpaa'); end if;
  if vat_rounding <> '' and vat_rounding !~ '^[0-9A-Za-z]{1,20}$' then perform booking._err('invalid_setting', 'Tilinumero ei kelpaa'); end if;
  if accounts ? 'sales_by_vat' then
    if jsonb_typeof(accounts->'sales_by_vat') <> 'object' then perform booking._err('invalid_setting', 'sales_by_vat on objekti'); end if;
    for k, v in select key, btrim(value) from jsonb_each_text(accounts->'sales_by_vat') loop
      if not (k = any (rates)) then perform booking._err('invalid_setting', 'Tuntematon ALV-kanta: ' || k); end if;
      if v <> '' and v !~ '^[0-9A-Za-z]{1,20}$' then perform booking._err('invalid_setting', 'Tilinumero ei kelpaa'); end if;
      if v <> '' then sales := sales || jsonb_build_object(k, v); end if;
    end loop;
  end if;
  if accounts ? 'clearing_by_method' then
    if jsonb_typeof(accounts->'clearing_by_method') <> 'object' then perform booking._err('invalid_setting', 'clearing_by_method on objekti'); end if;
    for k, v in select key, btrim(value) from jsonb_each_text(accounts->'clearing_by_method') loop
      if not (k = any (methods)) then perform booking._err('invalid_setting', 'Tuntematon maksutapa: ' || k); end if;
      if v <> '' and v !~ '^[0-9A-Za-z]{1,20}$' then perform booking._err('invalid_setting', 'Tilinumero ei kelpaa'); end if;
      if v <> '' then clearing := clearing || jsonb_build_object(k, v); end if;
    end loop;
  end if;
  -- booking_406: verkkolaskutus (laskun välitys) tarvitsee vain ALV-tilan. Myynti- ja maksutapatilit
  -- vaaditaan vasta, kun päivän myyntikirjaus (daily_enabled) on päällä.
  daily := case when p ? 'daily_enabled' then (p->>'daily_enabled')::boolean
                else coalesce((cur.settings->>'daily_enabled')::boolean, false) end;
  if v_mode = 'live' and (vat !~ '^[0-9]{1,4}$' or (daily and (sales = '{}'::jsonb or clearing = '{}'::jsonb))) then
    perform booking._err('live_incomplete', 'Yhdistetty tila vaatii ALV-tilan, vähintään yhden myyntitilin ja maksutavan tilin');
  end if;
  s := coalesce(cur.settings, '{}'::jsonb)
    || jsonb_build_object(
         'environment', env,
         'daily_enabled', daily,
         'api_prefix', prefix,
         'vat_status', vat,
         'approved_by', nullif(approved, ''),
         'bank_account', nullif(iban, ''),
         'accounts', jsonb_build_object('rounding', nullif(rounding, ''), 'vat_rounding', nullif(vat_rounding, ''), 'provider_fee', nullif(provider_fee, ''), 'sales_by_vat', sales, 'clearing_by_method', clearing));
  s := jsonb_strip_nulls(s);
  update booking.integration_config
     set mode = v_mode, settings = s, updated_by = auth.uid()
   where key = 'procountor';
  return booking.admin_get_procountor_settings();
end $function$;
