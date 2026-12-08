-- booking_395_student_ritual_free
-- Joonas 8.12.2026: t2069u "Ei kun se on ilmainen" (hinta 0 €); t2070u poista Terve Löyly -maininta (kansainvälinen englanninkielinen
-- koulutus; nimeä ei löytynyt varmasti kb:stä eikä Rauni-sulun "Koulutus"-tiedoista → yleinen "kansainvälisen saunakoulutuksen opiskelija");
-- t2071u kesto 60 min; t2072u vain yksi kerta pe 11.12. klo 14.00–15.00 Europe/Helsinki (klo 15/16 kerta pois käytöstä).
-- Lisäksi: _public_create_booking_impl vahvistaa 0 €:n tilauksen heti (muuten pitotila hold_until_paid jättää sen pending-tilaan ja pito vanhenee).
do $m$
declare
  v_pid bigint;
  v_note constant text := 'booking_395: Joonas t2069u/t2070u/t2071u 8.12.2026 – ilmainen, kansainvälinen koulutus, 60 min klo 14 ja 16';
  v_short_fi constant text := '<p>Rituaali vedetään englanniksi. Noin tunnin mittainen saunotusrituaali hoitosauna Raunissa kansainvälisen saunakoulutuksen opiskelijan vetämänä, enintään kuusi henkeä.</p>';
  v_short_en constant text := '<p>The ritual is led in English. A sauna ritual of about an hour in the treatment sauna Rauni, led by a student of our international sauna training, for up to six people.</p>';
  v_desc_fi constant text := '<p>Lyhyt saunotusrituaali hoitosauna Raunissa, jonka vetää kansainvälisen saunakoulutuksen opiskelija. <strong>Rituaali vedetään englanniksi.</strong></p><p>Sisältää:</p><ul><li>Löylyntervehdyksen</li><li>Kevyttä lämmittelyvihdontaa</li><li>Vuodenkierron mukaisen minihoidon</li></ul><p>Rituaali kestää noin tunnin, ja siihen mahtuu enintään kuusi henkeä. Saunotusrituaaliin voit tulla uimapuvussa tai alasti.</p>';
  v_rid bigint;
  v_desc_en constant text := '<p>A short guided sauna ritual in the treatment sauna Rauni, led by a student of our international sauna training. <strong>The ritual is led in English.</strong></p><p>Includes:</p><ul><li>A löyly greeting (löylyntervehdys)</li><li>Light warm-up birch whisking (vihdonta)</li><li>A mini treatment following the cycle of the year</li></ul><p>The ritual lasts about an hour and has room for up to six people. You can come to the ritual in swimwear or naked.</p>';
begin
  select id into v_pid from kb.products where slug = 'saunotusrituaali-opiskelijan-vetamana';
  if v_pid is null then raise exception 'booking_395: tuotetta ei löydy'; end if;
  if exists (select 1 from booking.reservations r where r.rule_id in (select id from booking.schedule_rules where product_id = v_pid)) then
    raise exception 'booking_395: kerroilla on varauksia, ei muuteta';
  end if;
  if (select count(*) from booking.schedule_rules where product_id = v_pid and kind = 'event' and start_time in ('14:00', '15:00')) <> 2 then
    raise exception 'booking_395: odotettiin kahta kertaa klo 14 ja 15';
  end if;

  -- hinta 0 € + FI-tekstit (svc päivittää myös price_text)
  perform booking.svc_update_event_product(
    p_product_id => v_pid, p_price => 0,
    p_short_description => v_short_fi, p_description => v_desc_fi,
    p_duration_minutes => 60, p_duration_text => '60 min',
    p_note => v_note, p_actor => 'Bottiavustus');

  -- EN-tekstit ja EN-kesto
  update kb.products set
    short_description_en = v_short_en,
    description_en = v_desc_en,
    duration_text_en = '60 min'
  where id = v_pid;

  -- kerrat: vain yksi kerta pe 11.12. klo 14.00–15.00 (60 min, max 6, closure_exempt). Joonas t2072u.
  update booking.schedule_rules set
    duration_minutes = 60,
    closure_exempt = true,
    max_persons = 6
  where product_id = v_pid and kind = 'event' and start_time = '14:00';

  -- klo 15:n kerta (PROD rule 308) deaktivoidaan ja merkitään perutuksi (kuten admin_event_occurrence_cancel); ei poisteta
  if exists (select 1 from booking.reservations r where r.rule_id in (select id from booking.schedule_rules where product_id = v_pid and kind = 'event' and start_time = '15:00')) then
    raise exception 'booking_395: klo 15:n kerralla on varauksia, ei deaktivoida';
  end if;
  update booking.schedule_rules set
    active = false,
    cancelled_at = coalesce(cancelled_at, now()),
    notes = left(coalesce(notes || ' | ', '') || 'booking_395: Joonas t2072u 8.12.2026 – vain yksi kerta klo 14–15, tämä kerta poistettu käytöstä', 500)
  where product_id = v_pid and kind = 'event' and start_time = '15:00';

  for v_rid in select id from booking.schedule_rules where product_id = v_pid and kind = 'event' loop
    perform booking._event_sync_blocks(v_rid);
  end loop;
  perform booking._texts_register_sources();
end
$m$;
CREATE OR REPLACE FUNCTION booking._public_create_booking_impl(p_rule_id bigint, p_date date, p_persons integer, p_name text, p_email text, p_phone text, p_marketing_consent boolean DEFAULT false, p_locale text DEFAULT 'fi'::text, p_note text DEFAULT NULL::text, p_customer_kind text DEFAULT 'private'::text, p_company jsonb DEFAULT NULL::jsonb, p_addons jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_mode text := booking._setting('public_payment_mode', '"pay_later"'::jsonb) #>> '{}';
  v_ip text := booking._client_ip();
  v_cust bigint; v_res jsonb; v_status text; v_pay_method text; v_pay_provider text;
  v_email text := lower(btrim(coalesce(p_email, ''))); v_name text := btrim(coalesce(p_name, '')); v_phone text := btrim(coalesce(p_phone, ''));
  v_detail text; v_msg text;
  v_hold int; v_invoice boolean; v_online boolean; v_hold_mode boolean; v_group boolean; v_thr int := booking._checkout_cfg_int('checkout_group_threshold_persons', 0, 0, 1000);
  v_kind text := lower(btrim(coalesce(nullif(p_customer_kind, ''), 'private'))); v_is_company boolean; v_company jsonb; v_add numeric; v_total numeric;
  v_quiet jsonb; v_qamt numeric := 0;  -- booking_162: hiljaisten aikojen ale
begin
  if not coalesce((booking._setting('public_booking_enabled', 'true'::jsonb) #>> '{}')::boolean, true) then
    return jsonb_build_object('ok', false, 'code', 'booking_disabled', 'message', 'Verkkovaraus ei ole tällä hetkellä käytössä');
  end if;

  -- rate limit (kirjataan myös estetyt yritykset)
  if v_ip is not null and not booking._rate_limit('ip:' || v_ip, (booking._setting('rl_ip_per_10min', '12'::jsonb) #>> '{}')::int, interval '10 minutes') then
    return jsonb_build_object('ok', false, 'code', 'rate_limited', 'message', 'Liian monta yritystä, yritä hetken kuluttua uudelleen');
  end if;
  if v_email <> '' and not booking._rate_limit('email:' || v_email, (booking._setting('rl_email_per_10min', '5'::jsonb) #>> '{}')::int, interval '10 minutes') then
    return jsonb_build_object('ok', false, 'code', 'rate_limited', 'message', 'Liian monta yritystä, yritä hetken kuluttua uudelleen');
  end if;

  -- syötteiden validointi
  select k.is_company into v_is_company from booking.customer_kinds k where k.code = v_kind and k.active;
  if v_is_company is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_customer_kind', 'message', 'Valitse asiakastyyppi (yksityinen / yritys)');
  end if;
  if char_length(v_name) < 2 or char_length(v_name) > 120 then
    return jsonb_build_object('ok', false, 'code', 'invalid_name', 'message', case when v_is_company then 'Anna yhteyshenkilön nimi' else 'Anna nimi' end);
  end if;
  if not booking._valid_email(v_email) then
    return jsonb_build_object('ok', false, 'code', 'invalid_email', 'message', 'Tarkista sähköpostiosoite');
  end if;
  if v_phone !~ '^[0-9+()\- ]{6,30}$' then
    return jsonb_build_object('ok', false, 'code', 'invalid_phone', 'message', 'Tarkista puhelinnumero');
  end if;
  if p_persons is null or p_persons < 1 or p_persons > 50 then
    return jsonb_build_object('ok', false, 'code', 'invalid_persons', 'message', 'Tarkista henkilömäärä');
  end if;
  if p_note is not null and char_length(p_note) > 1000 then
    return jsonb_build_object('ok', false, 'code', 'invalid_note', 'message', 'Viesti on liian pitkä');
  end if;
  if p_date is null or p_date < (now() at time zone booking._tz())::date
     or p_date > (now() at time zone booking._tz())::date + (booking._setting('booking_horizon_days', '120'::jsonb) #>> '{}')::int then
    return jsonb_build_object('ok', false, 'code', 'invalid_date', 'message', 'Päivä ei ole varattavissa');
  end if;
  if exists (
    select 1 from booking.schedule_rules r
    join kb.products kp on kp.id = r.product_id
    where r.id = p_rule_id and kp.category = 'training'
  ) then
    return jsonb_build_object('ok', false, 'code', 'training_signup_only', 'message', 'Koulutukseen ilmoittaudutaan kurssisivun kautta');
  end if;
  -- booking_316: julkinen varaus vain, jos tuote on jossain julkisessa varauskanavassa (sales_channels.public_booking)
  if exists (select 1 from booking.schedule_rules r316 where r316.id = p_rule_id and not booking._public_channel_ok(r316.product_id)) then
    return jsonb_build_object('ok', false, 'code', 'not_bookable', 'message', 'Tuotetta ei voi varata verkossa');
  end if;
  -- rajoita samanaikaisia maksamattomia pitoja / sähköposti
  if (select count(*) from booking.orders o join booking.customers c on c.id = o.customer_id
       where lower(c.email) = v_email and o.status = 'pending' and o.created_at > now() - interval '1 hour') >= 3 then
    return jsonb_build_object('ok', false, 'code', 'too_many_pending', 'message', 'Sinulla on jo useita keskeneräisiä varauksia');
  end if;

  -- booking_53: pitotila (public_payment_mode <> 'pay_later'): varaus odottaa maksua; yritysasiakas laskulle jos checkout_company_invoice_enabled
  v_online := v_is_company and lower(btrim(coalesce(p_company ->> 'invoice_method', ''))) = 'online';
  v_invoice := v_is_company and not v_online and coalesce((booking._setting('checkout_company_invoice_enabled', 'true'::jsonb) #>> '{}')::boolean, true);
  v_hold_mode := v_mode <> 'pay_later' and not v_invoice;
  v_group := v_hold_mode and v_thr > 0 and p_persons >= v_thr;
  if v_hold_mode and not v_group and not booking._checkout_online_available() then
    return jsonb_build_object('ok', false, 'code', 'online_payment_unavailable', 'message', 'Verkkomaksu ei ole tilapäisesti käytettävissä – varausta ei voi tehdä juuri nyt');
  end if;
  v_status := case when v_hold_mode then 'pending' else 'confirmed' end;
  v_pay_method := case when v_invoice then 'invoice' else 'pay_later' end;
  v_pay_provider := 'manual';
  v_hold := case when v_group then booking._checkout_cfg_int('checkout_group_hold_days', 7, 1, 60) * 1440 else booking._checkout_hold_minutes() end;

  begin  -- alitransaktio: virhe kumoaa asiakkaan/tilauksen/varauksen luonnin mutta rate limit -kirjaus säilyy
    -- booking_139: jonotuspidon haltija (sama sähköposti, voimassa oleva pito tähän vuoroon) ei kilpaile omaa pitoaan vastaan.
    -- Transaktiokohtainen asetus; virhe kumoaa sen alitransaktion mukana, onnistuneen luonnin jälkeen se nollataan alla.
    perform set_config('booking.waitlist_hold_exempt', coalesce((select w.id::text from booking.waitlist_entries w
      where w.rule_id = p_rule_id and w.session_date = p_date and lower(w.customer_email) = v_email
        and w.status = 'notified' and w.hold_expires_at > now() order by w.id limit 1), ''), true);
    if v_is_company then v_company := booking._clean_company(p_company); end if;
    if v_is_company then
      v_cust := booking._upsert_company_customer(v_kind, v_name, v_email, v_phone, v_company, p_marketing_consent, 'web_booking', p_locale,
                                                 (booking._setting('marketing_consent_text_version', '"v1"'::jsonb) #>> '{}'));
    else
      v_cust := booking._upsert_customer(v_name, v_email, v_phone, p_marketing_consent, 'web_booking', p_locale,
                                         (booking._setting('marketing_consent_text_version', '"v1"'::jsonb) #>> '{}'));
    end if;
    -- booking_162: hiljaisen ajan ale arvioidaan ennen varauksen luontia (tyhjä vuoro); null kun asetus pois tai ei tarjousta
    v_quiet := booking._quiet_for_rule(p_rule_id, p_date);
    v_res := booking._create_booking_core(p_rule_id, p_date, p_persons, v_cust, 'web', null, p_locale, p_note,
                                          v_status, v_hold, true);
    perform booking._stamp_order_billing((v_res ->> 'order_id')::bigint, v_cust, v_company);
    v_add := booking._attach_addons((v_res ->> 'reservation_id')::bigint, p_addons);
    v_qamt := booking._quiet_apply((v_res ->> 'order_id')::bigint, v_quiet);
    v_total := (v_res ->> 'total')::numeric - v_qamt + v_add;
    if not v_hold_mode then   -- pitotilassa ei luoda paikkaajamaksua: maksu syntyy vasta kun asiakas maksaa (MobilePay / lahjakortti)
      insert into booking.payments(order_id, method, provider, status, amount)
      values ((v_res ->> 'order_id')::bigint, v_pay_method, v_pay_provider, 'pending', v_total);
    end if;
    update booking.orders set payment_status = 'unpaid', hold_kind = case when v_hold_mode then (case when v_group then 'preliminary' else 'checkout' end) end
     where id = (v_res ->> 'order_id')::bigint;
    -- booking_395 (Joonas t2069u 8.12.2026: opiskelijan vetämä saunotusrituaali on ilmainen):
    -- 0 €:n tilaus vahvistetaan heti ilman verkkomaksua (malli: 100 % alennuskoodi, booking_217).
    -- payment_status jätetään unpaid, jotta kassan upsell-liitos (vaatii unpaid) toimii, jos asiakas lisää maksullisen lisäpalvelun.
    if coalesce(v_total, 0) <= 0.004 then
      update booking.payments set status = 'cancelled'
       where order_id = (v_res ->> 'order_id')::bigint and status = 'pending' and coalesce(amount, 0) <= 0.004;
      update booking.reservations set status = 'confirmed', hold_expires_at = null
       where order_id = (v_res ->> 'order_id')::bigint and status = 'pending';
      update booking.orders
         set status = 'confirmed', confirmed_at = coalesce(confirmed_at, now()), hold_kind = null
       where id = (v_res ->> 'order_id')::bigint and status = 'pending';
      v_status := 'confirmed';
    end if;
  exception
    when sqlstate 'BK001' then
      get stacked diagnostics v_detail = pg_exception_detail, v_msg = message_text;
      return jsonb_build_object('ok', false, 'code', coalesce(v_detail, 'error'), 'message', v_msg);
  end;
  perform set_config('booking.waitlist_hold_exempt', '', true);

  return jsonb_build_object('ok', true, 'order_no', v_res -> 'order_no', 'token', v_res -> 'public_token',
                            'status', v_status, 'starts_at', v_res -> 'starts_at', 'ends_at', v_res -> 'ends_at',
                            'total', v_total, 'addons_total', v_add, 'hold_expires_at', v_res -> 'hold_expires_at',
                            'payment_mode', v_mode, 'payment_url', null, 'product_name', v_res -> 'product_name', 'customer_kind', v_kind)
         || case when v_qamt > 0 then jsonb_build_object('discount', v_qamt, 'discount_source', 'quiet',
                 'quiet', jsonb_build_object('percent', (v_quiet ->> 'percent')::numeric, 'amount', v_qamt)) else '{}'::jsonb end
         || booking._checkout_state_json((v_res ->> 'order_id')::bigint);
end $function$;
