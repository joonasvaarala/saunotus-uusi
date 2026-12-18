-- booking_414_bokun_channel_getyourguide_payment
-- BOT-74: varauskanava bokun (Bokun) + maksutapa getyourguide (GetYourGuide). Joonas hyväksyi 18.12.2026 (t2169u).
-- Vain booking-skeema. Ei olemassa olevan datan tai asetusten muutoksia.

alter table booking.orders drop constraint orders_source_channel_check;
alter table booking.orders add constraint orders_source_channel_check
  check (source_channel = any (array['web'::text, 'admin'::text, 'phone'::text, 'email'::text, 'walk_in'::text, 'johku_import'::text, 'other'::text, 'pikakassa'::text, 'kylmalaite'::text, 'bokun'::text]));

insert into booking.payment_methods (code, label, is_manual, active, sort_order)
values ('getyourguide', 'GetYourGuide', true, true, 85)
on conflict (code) do update set label = excluded.label, is_manual = excluded.is_manual, active = excluded.active, sort_order = excluded.sort_order;

CREATE OR REPLACE FUNCTION booking.svc_create_booking(p_rule_id bigint, p_date date, p_persons integer, p_note text, p_customer_id bigint DEFAULT NULL::bigint, p_customer jsonb DEFAULT NULL::jsonb, p_addons jsonb DEFAULT NULL::jsonb, p_price_override numeric DEFAULT NULL::numeric, p_payment text DEFAULT 'pay_later'::text, p_send_confirmation boolean DEFAULT true, p_internal_note text DEFAULT NULL::text, p_gift_card_code text DEFAULT NULL::text, p_voucher_code text DEFAULT NULL::text, p_voucher_source text DEFAULT NULL::text, p_discount_code text DEFAULT NULL::text, p_channel text DEFAULT 'email'::text, p_invoice_reference text DEFAULT NULL::text, p_actor text DEFAULT 'Asiakaspalvelu'::text, p_allow_overbook boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor text := coalesce(nullif(btrim(p_actor), ''), 'Asiakaspalvelu');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_inote text := nullif(btrim(coalesce(p_internal_note, '')), '');
  v_pay text := lower(btrim(coalesce(nullif(p_payment, ''), 'pay_later')));
  v_gc text := nullif(btrim(coalesce(p_gift_card_code, '')), '');
  v_vc text := nullif(btrim(coalesce(p_voucher_code, '')), '');
  v_vsrc text := nullif(lower(btrim(coalesce(p_voucher_source, ''))), '');
  v_ref text := nullif(btrim(coalesce(p_invoice_reference, '')), '');
  v_channel text := coalesce(nullif(btrim(p_channel), ''), 'email');
  v_send boolean := coalesce(p_send_confirmation, true);
  v_cust bigint := p_customer_id; v_kind text; v_is_company boolean; v_company jsonb; v_email text; v_consent boolean;
  v_locale text; v_res jsonb; v_order bigint; v_res_id bigint; v_item bigint; v_token uuid;
  v_list numeric; v_add numeric; v_disc jsonb; v_total numeric; v_extra jsonb := '{}'::jsonb; v_vres jsonb;
  v_lines text[] := '{}'; v_skipped integer := 0; v_ps text; v_starts timestamptz;
begin
  perform booking._clear_staff_overrides();   -- ei aikataulun ohitusta svc-polulla
  perform set_config('booking.svc_overbook', 'off', true);
  if v_note is null then perform booking._err('note_required', 'Anna syy (p_note)'); end if;
  if p_rule_id is null or p_date is null or p_persons is null then perform booking._err('invalid_input', 'Anna p_rule_id, p_date ja p_persons'); end if;
  if v_pay not in ('pay_later', 'invoice', 'paid_external') then
    perform booking._err('invalid_payment', 'p_payment on pay_later, invoice tai paid_external');
  end if;
  if v_channel not in ('admin', 'phone', 'email', 'walk_in', 'other', 'bokun') then perform booking._err('invalid_channel', 'Virheellinen lähdekanava'); end if;
  if v_gc is not null and v_vc is not null then perform booking._err('payment_conflict', 'Anna joko oma lahjakortti tai kumppanikoodi, ei molempia'); end if;
  if v_pay <> 'pay_later' and (v_gc is not null or v_vc is not null) then
    perform booking._err('payment_conflict', 'Lahjakortti / kumppanikoodi käyttää maksutapaa pay_later (jäljelle jäävä osuus maksetaan myöhemmin)');
  end if;
  if v_vc is not null and v_vsrc is null then perform booking._err('voucher_source_required', 'Anna p_voucher_source (elamyslahjat, kokemuskauppa tai offerilla)'); end if;
  if v_vc is null and v_vsrc is not null then perform booking._err('voucher_code_required', 'Anna p_voucher_code'); end if;
  if p_price_override is not null and (p_price_override < 0 or p_price_override <> round(p_price_override, 2) or p_price_override > 100000) then
    perform booking._err('invalid_price', 'Virheellinen hinta (p_price_override, euroa, enintään 2 desimaalia)');
  end if;
  if v_inote is not null and char_length(v_inote) > 2000 then perform booking._err('invalid_note', 'Sisäinen muistiinpano on liian pitkä (enintään 2000 merkkiä)'); end if;
  if v_ref is not null and char_length(v_ref) > 100 then perform booking._err('invalid_reference', 'Viite on liian pitkä (enintään 100 merkkiä)'); end if;

  -- asiakas: olemassa oleva id tai etsi/luo kuten hallinnan varauksessa (sähköpostilla _upsert_customer)
  if v_cust is null then
    if p_customer is null or jsonb_typeof(p_customer) <> 'object' or char_length(btrim(coalesce(p_customer ->> 'name', ''))) < 2 then
      perform booking._err('customer_required', 'Anna p_customer_id tai p_customer {name, email, phone}');
    end if;
    v_kind := lower(btrim(coalesce(nullif(p_customer ->> 'kind', ''), 'private')));
    select ck.is_company into v_is_company from booking.customer_kinds ck where ck.code = v_kind and ck.active;
    if v_is_company is null then perform booking._err('invalid_customer_kind', 'Valitse asiakastyyppi (yksityinen / yritys)'); end if;
    v_email := lower(nullif(btrim(coalesce(p_customer ->> 'email', '')), ''));
    if v_email is not null and not booking._valid_email(v_email) then perform booking._err('invalid_email', 'Tarkista sähköpostiosoite'); end if;
    v_consent := coalesce((p_customer ->> 'marketing_consent')::boolean, false);
    if v_is_company then
      v_company := booking._clean_company(p_customer -> 'company_details');
      v_cust := booking._upsert_company_customer(v_kind, btrim(p_customer ->> 'name'), v_email, nullif(btrim(coalesce(p_customer ->> 'phone', '')), ''),
                  v_company, v_consent, 'admin', coalesce(p_customer ->> 'language', 'fi'));
    elsif v_email is not null then
      v_cust := booking._upsert_customer(btrim(p_customer ->> 'name'), v_email, nullif(btrim(coalesce(p_customer ->> 'phone', '')), ''),
                 v_consent, 'admin', coalesce(p_customer ->> 'language', 'fi'));
    else
      insert into booking.customers(name, phone, company, language, marketing_consent, marketing_consent_at, marketing_consent_source)
      values (btrim(p_customer ->> 'name'), nullif(btrim(coalesce(p_customer ->> 'phone', '')), ''), nullif(btrim(coalesce(p_customer ->> 'company', '')), ''),
              coalesce(p_customer ->> 'language', 'fi'), v_consent,
              case when v_consent then now() end, case when v_consent then 'admin' end)
      returning id into v_cust;
    end if;
  elsif not exists (select 1 from booking.customers where id = v_cust and anonymized_at is null) then
    perform booking._err('customer_not_found', 'Asiakasta ei löydy');
  end if;
  select case when c.language in ('fi', 'en', 'sv') then c.language else 'fi' end into v_locale from booking.customers c where c.id = v_cust;

  -- varaus (kapasiteetti ja säännöt tarkistetaan ytimessä / triggereissä kuten hallinnassa; ei ylibuukkausta)
  -- booking_244: ylibuukkaus vain yhteisvuoroihin; yksityisvuoron päällekkäisyys estyy edelleen (_check_claim private_booked)
  if coalesce(p_allow_overbook, false) and exists (select 1 from booking.session_overrides so where so.rule_id = p_rule_id and so.closed and so.session_date = p_date) then
    perform booking._err('session_closed', 'Vuoro on suljettu tältä päivältä (ylibuukkaus ohittaa vain kapasiteetin)');
  end if;
  if coalesce(p_allow_overbook, false) then
    perform set_config('booking.allow_overbook', 'on', true);
    perform set_config('booking.svc_overbook', 'on', true);
    v_lines := v_lines || 'YLIBUUKKAUS (Joonaksen pyynnöstä)'::text;
  end if;
  v_res := booking._create_booking_core(p_rule_id, p_date, p_persons, v_cust, v_channel, null, coalesce(v_locale, 'fi'), null,
                                        'confirmed', null, false, null, null, p_price_override);
  perform booking._clear_staff_overrides();
  perform set_config('booking.svc_overbook', 'off', true);
  v_order := (v_res ->> 'order_id')::bigint;
  v_res_id := (v_res ->> 'reservation_id')::bigint;
  v_token := (v_res ->> 'public_token')::uuid;
  v_starts := (v_res ->> 'starts_at')::timestamptz;
  if v_starts <= now() then perform booking._err('not_in_future', 'Varauksen pitää alkaa tulevaisuudessa'); end if;
  perform booking._stamp_order_billing(v_order, v_cust, v_company);
  if v_ref is not null then update booking.orders set invoice_reference = v_ref where id = v_order and customer_kind <> 'private'; end if;

  select pr.total into v_list from booking._rule_price(p_rule_id, p_persons) pr;
  if p_price_override is not null then
    select r.order_item_id into v_item from booking.reservations r where r.id = v_res_id;
    update booking.order_items
       set price_breakdown = coalesce(price_breakdown, '{}'::jsonb)
             || jsonb_build_object('price_override', jsonb_build_object('amount', p_price_override, 'list_total', v_list,
                                                                         'by', v_actor, 'note', v_note, 'at', now()))
     where id = v_item;
    v_lines := v_lines || format('poikkeava hinta %s € (listahinta %s €)', p_price_override, v_list);
  end if;

  v_add := booking._attach_addons(v_res_id, p_addons);
  v_disc := booking._apply_discount_core(v_order, p_discount_code);
  v_total := (v_disc ->> 'total')::numeric;
  v_extra := v_disc;

  if coalesce((v_disc ->> 'payment_inserted')::boolean, false) then
    null;   -- vuosikortti / 100 % alennus: ei maksettavaa
  elsif v_gc is not null then
    v_extra := v_disc || booking._apply_gift_core(v_order, v_gc, 'pay_later', false, v_actor);
    v_total := coalesce((v_extra ->> 'total')::numeric, v_total);
  else
    if v_total > 0.004 and v_pay <> 'paid_external' then
      insert into booking.payments(order_id, method, provider, status, amount, paid_at, created_by)
      values (v_order, case when v_pay = 'invoice' then 'invoice' else 'pay_later' end, 'manual', 'pending', v_total, null, auth.uid());
    end if;
    update booking.orders set payment_status = case when v_total <= 0.004 or v_pay = 'paid_external' then 'paid' else 'unpaid' end where id = v_order;
    if v_pay = 'paid_external' and v_total > 0.004 then v_lines := v_lines || 'maksettu ulkoisesti (ei maksuriviä)'::text; end if;
    if v_vc is not null then
      -- sama polku kuin verkkokaupassa: kumppanilahjakortin lunastuspyyntö tilaukselle
      v_vres := booking.public_submit_voucher_claim(v_token, v_vc, v_vsrc, null);
      if not coalesce((v_vres ->> 'ok')::boolean, false) then
        perform booking._err(coalesce(v_vres ->> 'code', 'voucher_failed'), coalesce(v_vres ->> 'message', 'Kumppanikoodin kirjaus epäonnistui'));
      end if;
      v_extra := v_extra || jsonb_build_object('voucher_claim_id', v_vres -> 'claim_no', 'voucher_source', v_vres -> 'source',
                                               'voucher_code_masked', v_vres -> 'code_masked', 'voucher_source_mismatch', v_vres -> 'source_mismatch');
    end if;
  end if;

  update booking.orders
     set internal_note = concat_ws(E'\n', internal_note,
           to_char(now() at time zone booking._tz(), 'YYYY-MM-DD HH24:MI') || ' ' || v_actor || ': ' || v_note
             || case when cardinality(v_lines) > 0 then ' [' || array_to_string(v_lines, '; ') || ']' else '' end,
           v_inote)
   where id = v_order;

  if not v_send then
    update booking.email_outbox
       set status = 'skipped', last_error = 'booking_239: svc_create_booking p_send_confirmation=false (' || v_actor || ')'
     where order_id = v_order and status = 'pending';
    get diagnostics v_skipped = row_count;
  end if;

  select o.payment_status, o.total_gross into v_ps, v_total from booking.orders o where o.id = v_order;
  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
  values (auth.uid(), coalesce(booking._jwt_role(), 'service_role'), 'orders', v_order::text, 'SVC_CREATE_BOOKING', null,
          jsonb_build_object('order_no', v_res -> 'order_no', 'reservation_id', v_res_id, 'customer_id', v_cust, 'rule_id', p_rule_id,
                             'date', p_date, 'persons', p_persons, 'starts_at', v_starts, 'total', v_total, 'list_total', v_list,
                             'price_override', p_price_override, 'allow_overbook', coalesce(p_allow_overbook, false), 'addons_total', v_add, 'payment', v_pay, 'payment_status', v_ps,
                             'gift_card', v_gc is not null, 'voucher_claim_id', v_extra -> 'voucher_claim_id',
                             'discount_code', v_disc ->> 'discount_code', 'send_confirmation', v_send, 'emails_skipped', v_skipped,
                             'channel', v_channel, 'note', v_note, 'actor', v_actor));

  return (v_res - 'public_token' - 'hold_expires_at' - 'status')
         || jsonb_build_object('ok', true, 'customer_id', v_cust, 'total', v_total, 'list_total', v_list, 'price_override', p_price_override,
                               'addons_total', v_add, 'payment_status', v_ps, 'send_confirmation', v_send, 'emails_skipped', v_skipped)
         || (v_extra - 'payment_inserted' - 'total');
end $function$
;

CREATE OR REPLACE FUNCTION booking.admin_create_booking(p_rule_id bigint, p_date date, p_persons integer, p_customer_id bigint DEFAULT NULL::bigint, p_customer jsonb DEFAULT NULL::jsonb, p_payment_method text DEFAULT 'pay_later'::text, p_paid boolean DEFAULT false, p_note text DEFAULT NULL::text, p_start timestamp with time zone DEFAULT NULL::timestamp with time zone, p_end timestamp with time zone DEFAULT NULL::timestamp with time zone, p_price numeric DEFAULT NULL::numeric, p_channel text DEFAULT 'admin'::text, p_addons jsonb DEFAULT NULL::jsonb, p_invoice_reference text DEFAULT NULL::text, p_discount_code text DEFAULT NULL::text, p_gift_card_code text DEFAULT NULL::text, p_remainder_method text DEFAULT NULL::text, p_allow_overbook boolean DEFAULT false, p_allow_off_schedule boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_cust bigint := p_customer_id; v_res jsonb; v_email text; v_order bigint; v_pm booking.payment_methods;
  v_kind text; v_is_company boolean; v_company jsonb; v_add numeric; v_total numeric; v_consent boolean; v_ref text := nullif(btrim(coalesce(p_invoice_reference, '')), '');
  v_method text := p_payment_method; v_paid boolean := coalesce(p_paid, false); v_gc text := nullif(btrim(coalesce(p_gift_card_code, '')), '');
  v_extra jsonb := '{}'::jsonb; v_disc jsonb;
  v_is_link boolean := false; v_link jsonb; v_pid bigint; v_mail boolean := false;
begin
  perform booking._require_permission('bookings.manage');
  perform booking._arm_staff_overrides(p_allow_overbook, p_allow_off_schedule, p_start, p_end);
  if v_method = 'gift_card' and v_gc is null then perform booking._err('gift_card_code_required', 'Anna lahjakortin koodi.'); end if;
  if v_gc is not null then v_method := 'pay_later'; v_paid := false; end if;
  v_is_link := (v_method = 'payment_link');
  if v_is_link then v_paid := false; end if;
  select * into v_pm from booking.payment_methods where code = v_method and active;
  if not found then perform booking._err('invalid_payment_method', 'Maksutapa ei ole käytössä'); end if;
  if p_channel not in ('admin','phone','email','walk_in','other','bokun') then perform booking._err('invalid_channel', 'Virheellinen lähdekanava'); end if;
  if p_price is not null and p_price < 0 then perform booking._err('invalid_price', 'Virheellinen hinta'); end if;
  if v_ref is not null and char_length(v_ref) > 100 then perform booking._err('invalid_reference', 'Viite on liian pitkä (enintään 100 merkkiä)'); end if;
  if v_cust is null then
    if p_customer is null or char_length(btrim(coalesce(p_customer ->> 'name', ''))) < 2 then
      perform booking._err('customer_required', 'Valitse asiakas tai anna nimi');
    end if;
    v_kind := lower(btrim(coalesce(nullif(p_customer ->> 'kind', ''), 'private')));
    select ck.is_company into v_is_company from booking.customer_kinds ck where ck.code = v_kind and ck.active;
    if v_is_company is null then perform booking._err('invalid_customer_kind', 'Valitse asiakastyyppi (yksityinen / yritys)'); end if;
    v_email := lower(nullif(btrim(coalesce(p_customer ->> 'email', '')), ''));
    if v_is_link and (v_email is null or not booking._valid_email(v_email)) then
      perform booking._err('email_required', 'Maksulinkki vaatii sähköpostiosoitteen');
    end if;
    if v_email is not null and not booking._valid_email(v_email) then perform booking._err('invalid_email', 'Tarkista sähköpostiosoite'); end if;
    v_consent := coalesce((p_customer ->> 'marketing_consent')::boolean, false);
    if v_is_company then
      v_company := booking._clean_company(p_customer -> 'company_details');
      v_cust := booking._upsert_company_customer(v_kind, btrim(p_customer ->> 'name'), v_email, nullif(btrim(coalesce(p_customer ->> 'phone', '')), ''),
                  v_company, v_consent, 'admin', coalesce(p_customer ->> 'language', 'fi'));
    elsif v_email is not null then
      v_cust := booking._upsert_customer(btrim(p_customer ->> 'name'), v_email, nullif(btrim(coalesce(p_customer ->> 'phone', '')), ''),
                 v_consent, 'admin', coalesce(p_customer ->> 'language', 'fi'));
    else
      insert into booking.customers(name, phone, company, language, marketing_consent, marketing_consent_at, marketing_consent_source)
      values (btrim(p_customer ->> 'name'), nullif(btrim(coalesce(p_customer ->> 'phone', '')), ''), nullif(btrim(coalesce(p_customer ->> 'company', '')), ''),
              coalesce(p_customer ->> 'language', 'fi'), v_consent,
              case when v_consent then now() end, case when v_consent then 'admin' end)
      returning id into v_cust;
    end if;
  elsif not exists (select 1 from booking.customers where id = v_cust) then
    perform booking._err('customer_not_found', 'Asiakasta ei löydy');
  end if;

  if v_is_link then
    select lower(nullif(btrim(c.email), '')) into v_email from booking.customers c where c.id = v_cust;
    if v_email is null or not booking._valid_email(v_email) then
      perform booking._err('email_required', 'Maksulinkki vaatii sähköpostiosoitteen');
    end if;
  end if;

  v_res := booking._create_booking_core(p_rule_id, p_date, p_persons, v_cust, p_channel, auth.uid(), 'fi', p_note,
                                        'confirmed', null, false, p_start, p_end, p_price);
  v_order := (v_res ->> 'order_id')::bigint;
  perform booking._stamp_order_billing(v_order, v_cust, v_company);
  if v_ref is not null then update booking.orders set invoice_reference = v_ref where id = v_order and customer_kind <> 'private'; end if;
  v_add := booking._attach_addons((v_res ->> 'reservation_id')::bigint, p_addons);
  v_disc := booking._apply_admin_discount(v_order, p_discount_code);
  v_total := (v_disc ->> 'total')::numeric;
  v_extra := v_disc;
  if coalesce((v_disc ->> 'payment_inserted')::boolean, false) then
    null;
  elsif v_gc is not null then
    v_extra := v_disc || booking._apply_admin_gift(v_order, v_gc, p_remainder_method, p_paid);
    v_total := coalesce((v_extra ->> 'total')::numeric, v_total);
  elsif v_is_link then
    -- Ei manual-pending-maksua: linkkimaksu (montonio/pending) on ainoa avoin rivi.
    if v_total > 0.004 then
      v_link := booking._create_link_payment(v_order, null, p_note);
      v_pid := (v_link ->> 'payment_id')::bigint;
      v_mail := booking._enqueue_email('payment_link', v_order, null, v_pid,
                 'payment_link:' || v_pid || ':' || to_char(now(), 'YYYYMMDDHH24MI'));
      v_extra := v_extra || booking._link_json(v_pid)
                 || jsonb_build_object('email_queued', v_mail, 'payment_link', true,
                                       'online_payment_enabled', booking._montonio_online(),
                                       'link_reused', coalesce((v_link ->> 'reused')::boolean, false));
    else
      update booking.orders set payment_status = 'paid' where id = v_order;
      v_extra := v_extra || jsonb_build_object('payment_link', false, 'email_queued', false);
    end if;
  else
    if v_total > 0.004 then
      insert into booking.payments(order_id, method, provider, status, amount, paid_at, created_by)
      values (v_order, v_method, 'manual', case when v_paid then 'paid' else 'pending' end, v_total,
              case when v_paid then now() end, auth.uid());
    end if;
    update booking.orders set payment_status = case when v_paid or v_total <= 0.004 then 'paid' else 'unpaid' end where id = v_order;
  end if;
  return v_res - 'public_token' || jsonb_build_object('customer_id', v_cust, 'total', v_total, 'addons_total', v_add) || v_extra;
end $function$
;

CREATE OR REPLACE FUNCTION booking.svc_mark_order_paid_external(p_order_no bigint, p_note text, p_amount numeric, p_paid_on date, p_method text, p_actor text DEFAULT 'asiakaspalvelu-bot'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  o booking.orders; v_actor text; v_note text; v_line text; v_id bigint; v_unpaid numeric; v_paid_at timestamptz; v_today date; rc record; v_skipped int;
begin
  v_actor := coalesce(nullif(btrim(p_actor), ''), 'asiakaspalvelu-bot');
  v_note := nullif(btrim(coalesce(p_note, '')), '');
  v_today := (now() at time zone booking._tz())::date;
  if p_order_no is null then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  if v_note is null then perform booking._err('note_required', 'Anna syy (p_note)'); end if;
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then perform booking._err('invalid_amount', 'Anna maksettu summa euroina (yli 0 €, enintään 2 desimaalia)'); end if;
  if p_paid_on is null then perform booking._err('paid_on_required', 'Anna maksupäivä (p_paid_on)'); end if;
  if p_paid_on > v_today or p_paid_on < v_today - 400 then perform booking._err('invalid_paid_on', 'Maksupäivä ei voi olla tulevaisuudessa eikä yli 400 päivää sitten'); end if;
  if p_method is null or p_method not in ('bank_transfer', 'card_terminal', 'mobilepay', 'other', 'getyourguide') then
    perform booking._err('invalid_payment_method', 'Maksutapa: bank_transfer, card_terminal, mobilepay, getyourguide tai other (lasku → laskutus, kumppanikoodi → lunastus)');
  end if;
  if not exists (select 1 from booking.payment_methods m where m.code = p_method and m.active and m.is_manual) then
    perform booking._err('invalid_payment_method', 'Maksutapa ei ole käytössä');
  end if;

  select * into o from booking.orders where order_no = p_order_no for update;
  if not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  if o.status in ('cancelled', 'expired') then perform booking._err('order_cancelled', 'Peruttua tilausta ei merkitä maksetuksi'); end if;
  if o.payment_status in ('paid', 'refunded', 'partially_refunded') then perform booking._err('already_paid', 'Tilaus on jo maksettu tai hyvitetty'); end if;
  if o.status not in ('confirmed', 'completed') then perform booking._err('not_changeable', 'Vain vahvistetun tilauksen voi merkitä maksetuksi'); end if;
  if o.external_source is not null then perform booking._err('order_not_editable', 'Johku-historian tilausta ei merkitä maksetuksi'); end if;
  if o.payment_status = 'invoiced' or booking._order_invoice_locked(o.id) then
    perform booking._err('order_invoiced', 'Laskutettua tilausta ei merkitä maksetuksi; maksu kirjataan laskulle');
  end if;
  if coalesce(o.total_gross, 0) <= 0 then
    perform booking._err('nothing_to_pay', '0 € tilausta ei merkitä maksetuksi: lisää tilaukselle rivit ja hinnat ensin');
  end if;
  v_unpaid := (booking._order_balance(o.id) ->> 'unpaid')::numeric;
  if p_amount > v_unpaid + 0.004 then perform booking._err('amount_exceeds_unpaid', format('Summa ylittää maksamattoman osuuden (%s €)', v_unpaid)); end if;

  -- maksupäivä klo 12 Suomen aikaa, kuitenkin enintään nyt
  v_paid_at := least(now(), (p_paid_on + time '12:00') at time zone booking._tz());
  update booking.payments set status = 'cancelled', note = concat_ws(' | ', note, 'korvattu ulkoisella maksulla')
   where order_id = o.id and status = 'pending' and external_source is null
     and ((provider = 'manual' and not exists (select 1 from booking.payment_lines pl where pl.payment_id = payments.id)) or provider <> 'manual');
  insert into booking.payments(order_id, method, provider, status, amount, rounding, note, created_by)
  values (o.id, p_method, 'manual', 'pending', p_amount, 0, left('Ulkoinen maksu (' || v_actor || '): ' || v_note, 500), auth.uid()) returning id into v_id;
  perform booking._alloc_payment_lines(v_id);
  update booking.payments set status = 'paid', paid_at = v_paid_at where id = v_id;   -- payments_paid_trg → maksurivit + kuitti
  perform booking._sync_placeholder(o.id);
  perform booking._refresh_order_payment(o.id);
  -- ei asiakasviestiä: mahdollinen kuittisähköposti jätetään lähettämättä
  update booking.email_outbox set status = 'skipped', last_error = 'svc_mark_order_paid_external: ei asiakasviestiä'
   where payment_id = v_id and status = 'pending';
  get diagnostics v_skipped = row_count;

  v_line := to_char(now() at time zone booking._tz(), 'YYYY-MM-DD HH24:MI') || ' ' || v_actor || ': ' || v_note
            || ' [ulkoinen maksu ' || to_char(p_amount, 'FM999999990.00') || ' €, ' || p_method || ', ' || to_char(p_paid_on, 'YYYY-MM-DD') || ', maksu #' || v_id || ']';
  update booking.orders set internal_note = concat_ws(E'\n', internal_note, v_line) where id = o.id returning * into o;
  select receipt_no, id into rc from booking.receipts where payment_id = v_id and kind = 'receipt';

  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
  values (auth.uid(), coalesce(booking._jwt_role(), 'service_role'), 'orders', o.id::text, 'SVC_MARK_ORDER_PAID_EXTERNAL',
          jsonb_build_object('order_no', o.order_no, 'unpaid', v_unpaid),
          jsonb_build_object('order_no', o.order_no, 'payment_status', o.payment_status, 'payment_id', v_id, 'amount', p_amount, 'method', p_method,
                             'paid_on', p_paid_on, 'receipt_no', rc.receipt_no, 'note', v_note, 'actor', v_actor, 'emails_skipped', v_skipped));

  return jsonb_build_object('ok', true, 'order_no', o.order_no, 'payment_status', o.payment_status, 'payment_id', v_id,
                            'receipt_id', rc.id, 'receipt_no', rc.receipt_no, 'balance', booking._order_balance(o.id));
end $function$
;

CREATE OR REPLACE FUNCTION booking.svc_mark_order_paid_external(p_order_no bigint, p_note text, p_actor text DEFAULT 'asiakaspalvelu-bot'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  perform booking._err('external_payment_details_required',
    'Ulkoisen maksun merkintä vaatii summan, maksupäivän ja maksutavan: booking.svc_mark_order_paid_external(p_order_no, p_note, p_amount, p_paid_on, p_method[, p_actor]). Maksutavat: bank_transfer, card_terminal, mobilepay, getyourguide, other.');
  return null;
end $function$
;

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
  methods text[] := array['cash','card_terminal','mobilepay','bank_transfer','invoice','gift_card','partner_voucher','partner_voucher_kokemuskauppa','partner_voucher_offerilla','partner_voucher_elamyslahjat','visma_pay','montonio','annual_card','pay_later','other','getyourguide'];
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
end $function$
;
