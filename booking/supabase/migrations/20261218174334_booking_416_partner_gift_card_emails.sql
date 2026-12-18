-- booking_416_partner_gift_card_emails (18.12.2026, KOO-49)
-- 1) Lisaa booking.email_outbox.kind -sallittuihin arvoihin kumppaniportaalin koodilistaviestin
--    (partner_gift_card_codes) ja henkilokunnan tiedoksi-ilmoituksen (partner_gift_card_order_staff_fyi).
-- 2) Laajentaa booking.email_outbox_claim(integer) -funktion palauttamaan partner_gift_cards -payloadin
--    naita viestityyppeja varten (ei gift_cards PDF-liitteita).
-- 3) Kytkee booking.public_create_partner_gift_card_order -funktioon automaattisen jonotuksen:
--    a) tekstilistasahkoposti delivery_email-osoitteeseen (ilman PDF-liitteita)
--    b) lyhyt tiedoksi-ilmoitus henkilokunnalle (business_quote_notify_email / savusauna@saunotus.fi).

alter table booking.email_outbox drop constraint if exists email_outbox_kind_check;
alter table booking.email_outbox add constraint email_outbox_kind_check check (kind = any (array[
  'newsletter'::text,
  'payment_link_reminder'::text,
  'event_message'::text,
  'waitlist_joined'::text,
  'order_confirmation'::text,
  'payment_link'::text,
  'receipt'::text,
  'refund_receipt'::text,
  'cancel_request_ack'::text,
  'order_change'::text,
  'gift_card_buyer'::text,
  'gift_card_recipient'::text,
  'voucher_claim_received'::text,
  'voucher_claim_problem'::text,
  'business_quote_ack'::text,
  'business_quote_notify'::text,
  'invoice_pdf'::text,
  'product_message'::text,
  'waitlist_spot_freed'::text,
  'annual_card_code'::text,
  'staff_shift_notice'::text,
  'unpaid_booking_cancelled'::text,
  'reservation_cancelled'::text,
  'partner_gift_card_codes'::text,
  'partner_gift_card_order_staff_fyi'::text
]));

CREATE OR REPLACE FUNCTION booking.email_outbox_claim(p_limit integer DEFAULT 20)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_rows jsonb;
begin
  -- Separate SPI statement: observe actual post-trigger statuses, not the caller SELECT snapshot.
  v_rows := booking.email_outbox_claim_base_215(p_limit);
  -- booking_281 (Joonas 11.11.2026): peruutusviestin hyvitysteksti riippuu tilasta LÄHETYSHETKELLÄ. Jos hyvitys on jo vahvistettu (done) ja
  -- kuitti on olemassa, kuitti kulkee peruutusviestin liitteenä → saman kuitin erillinen refund_receipt-rivi ohitetaan (jonossa, epäonnistunut
  -- tai tässä erässä otettu). Jo lähetettyä/toisen työntekijän lähettämää kuittia ei liitetä uudelleen.
  update booking.email_outbox rr
     set status = 'skipped', locked_at = null, last_error = 'booking_281: hyvityskuitti peruutusviestin liitteenä (#' || c.id || ')'
    from booking.email_outbox c, booking.refunds f, booking.receipts rc
   where c.id in (select (x ->> 'id')::bigint from jsonb_array_elements(v_rows) x where x ->> 'kind' = 'reservation_cancelled')
     and c.status = 'sending'
     and f.id in (select y::bigint from jsonb_array_elements_text(coalesce(c.payload -> 'refund_ids', '[]'::jsonb)) y) and f.status = 'done'
     and f.order_id = c.order_id and rc.refund_id = f.id
     and rr.kind = 'refund_receipt' and rr.receipt_id = rc.id
     and (rr.status in ('pending', 'failed')
          or (rr.status = 'sending' and rr.id in (select (x ->> 'id')::bigint from jsonb_array_elements(v_rows) x)));
  return (
  select coalesce(jsonb_agg(
    case when z.item->>'kind' = 'payment_link_reminder' then
      (case when exists (
          select 1 from booking.email_outbox e
          join booking.payments p on p.id = e.payment_id
          join booking.orders o on o.id = e.order_id
         where e.id = (z.item->>'id')::bigint
           and p.status = 'pending' and p.provider <> 'manual' and p.external_source is null and o.external_source is null
           and (p.link_expires_at is null or p.link_expires_at > now()))
        then z.item
        else z.item || jsonb_build_object('payment', (coalesce(z.item->'payment', '{}'::jsonb) - 'link_url'))
       end)
      || coalesce((select jsonb_build_object('payment_reminder', jsonb_build_object(
            'n', e.payload -> 'reminder_no', 'kind', e.payload ->> 'reminder_kind',
            'cancel_if_unpaid', coalesce((e.payload ->> 'cancel_if_unpaid')::boolean, false),
            'due_at', e.payload -> 'due_at'))
          from booking.email_outbox e where e.id = (z.item->>'id')::bigint), '{}'::jsonb)
    else case when z.item->>'kind' = 'order_confirmation' then
      z.item || coalesce((
        select jsonb_build_object('order', coalesce(z.item->'order', '{}'::jsonb) || jsonb_build_object(
          'deposit', true,
          'training', jsonb_build_object(
            'course_price', tp.course_price, 'addons_total', tp.addons_total, 'total', tp.total,
            'deposit_paid', tp.deposit_paid, 'remaining', tp.remaining, 'addons', tp.addons,
            'segments', tp.segments)))
          from booking.email_outbox e
          join booking.training_participants tp on tp.order_id = e.order_id
         where e.id = (z.item->>'id')::bigint
         order by tp.id limit 1
      ), '{}'::jsonb)
    -- booking_281: peruutusviesti (perutut varaukset, hyvitykset tilan mukaan + valmiiden kuitit, lahjakortin ja kumppanilunastuksen tila)
    when z.item->>'kind' = 'reservation_cancelled' then
      z.item || jsonb_build_object('cancellation', booking._reservation_cancelled_mail((z.item->>'id')::bigint))
    -- booking_416: kumppaniportaalin koodilistasahkoposti ja henkilokunnan tiedoksi-ilmoitus
    when z.item->>'kind' in ('partner_gift_card_codes', 'partner_gift_card_order_staff_fyi') then
      z.item || coalesce((select jsonb_build_object('partner_gift_cards', e.payload)
                            from booking.email_outbox e where e.id = (z.item->>'id')::bigint), '{}'::jsonb)
    else z.item end end
  order by z.ord), '[]'::jsonb)
  from jsonb_array_elements(v_rows) with ordinality as z(item, ord)
  where exists (select 1 from booking.email_outbox e where e.id=(z.item->>'id')::bigint and e.status='sending')
  );
end $function$;

create or replace function booking.public_create_partner_gift_card_order(
  p_token text, p_qty integer, p_delivery_email text default null, p_reference text default null)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  p booking.partner_gift_card_portals;
  ic booking.invoice_customers;
  pkg booking.gift_card_packages;
  o booking.orders;
  g booking.gift_cards;
  v_email text := nullif(lower(btrim(coalesce(p_delivery_email, ''))), '');
  v_ref text := nullif(btrim(coalesce(p_reference, '')), '');
  v_unit numeric; v_full numeric; v_total numeric; v_disc numeric;
  v_cust bigint; v_oi bigint; v_inv bigint; v_inv_total numeric; v_n int; v_ledger numeric;
  v_ip text := booking._client_ip();
  v_auto boolean;
  v_recent int;
  v_expires_at date;
  v_codes_arr jsonb;
  v_staff_email text;
  v_inv_dispatch text;
begin
  if p_token is null or char_length(p_token) < 32 or char_length(p_token) > 128 then
    return jsonb_build_object('ok', false, 'code', 'portal_not_found', 'message', 'Ostosivua ei löydy');
  end if;
  select * into p from booking.partner_gift_card_portals where token = p_token for update;
  if not found or not p.active then
    return jsonb_build_object('ok', false, 'code', 'portal_not_found', 'message', 'Ostosivua ei löydy tai se ei ole käytössä');
  end if;
  if p_qty is null or p_qty < p.min_qty or p_qty > p.max_qty then
    return jsonb_build_object('ok', false, 'code', 'invalid_quantity', 'message', format('Määrä %s–%s kpl', p.min_qty, p.max_qty));
  end if;
  if v_email is null then v_email := lower(p.contact_email); end if;
  if not booking._valid_email(v_email) then
    return jsonb_build_object('ok', false, 'code', 'invalid_email', 'message', 'Tarkista sähköpostiosoite');
  end if;
  if v_ref is not null and char_length(v_ref) > 100 then
    return jsonb_build_object('ok', false, 'code', 'invalid_reference', 'message', 'Viite enintään 100 merkkiä');
  end if;

  -- tuplaklikkaus: sama portaali + sama määrä 60 s sisällä
  select count(*) into v_recent from booking.partner_gift_card_portal_orders
   where portal_id = p.id and quantity = p_qty and created_at > now() - interval '60 seconds';
  if v_recent > 0 then
    return jsonb_build_object('ok', false, 'code', 'duplicate_order', 'message', 'Sama tilaus tehtiin juuri. Odota hetki ennen uutta tilausta.');
  end if;
  -- rate limit: enintään 10 tilausta / tunti / portaali, 20 / tunti / IP
  if not booking._rate_limit('partner_portal:' || p.id, 10, interval '1 hour') then
    return jsonb_build_object('ok', false, 'code', 'rate_limited', 'message', 'Liian monta tilausta lyhyessä ajassa. Yritä myöhemmin uudelleen.');
  end if;
  if v_ip is not null and not booking._rate_limit('partner_portal_ip:' || v_ip, 20, interval '1 hour') then
    return jsonb_build_object('ok', false, 'code', 'rate_limited', 'message', 'Liian monta tilausta lyhyessä ajassa. Yritä myöhemmin uudelleen.');
  end if;

  select * into ic from booking.invoice_customers where id = p.invoice_customer_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'invoice_customer_missing', 'message', 'Laskutusasiakasta ei löydy');
  end if;
  if nullif(ic.einvoice_address, '') is null or nullif(ic.einvoice_operator, '') is null then
    return jsonb_build_object('ok', false, 'code', 'einvoice_incomplete', 'message', 'Laskutusasiakkaalta puuttuu verkkolaskuosoite');
  end if;
  select * into pkg from booking.gift_card_packages where code = p.package_key;
  if not found or not pkg.active or not pkg.is_open then
    return jsonb_build_object('ok', false, 'code', 'invalid_package', 'message', 'Tuote ei ole käytössä');
  end if;

  v_unit := p.unit_price_cents / 100.0;
  v_full := round(p_qty * v_unit, 2);
  v_total := round(v_full * (1 - p.discount_percent / 100), 2);
  v_disc := v_full - v_total;

  v_cust := booking._upsert_customer(coalesce(p.contact_name, p.partner_name), v_email, null, false, 'partner_portal', 'fi');

  insert into booking.orders(customer_id, status, payment_status, total_gross, source_channel, locale, customer_kind, billing,
                             invoice_reference, internal_note, confirmed_at, external_meta)
  values (v_cust, 'completed', 'unpaid', v_total, 'admin', 'fi', 'company',
          jsonb_strip_nulls(jsonb_build_object('name', ic.contact_name, 'email', ic.email, 'company', ic.company_name, 'country', 'FI',
                                               'business_id', ic.business_id,
                                               'einvoice_address', upper(ic.einvoice_address), 'einvoice_operator', upper(ic.einvoice_operator))),
          v_ref,
          '[partner_portal:' || p.id || '] ' || to_char(now() at time zone booking._tz(), 'YYYY-MM-DD HH24:MI') || ': '
            || p.partner_name || ' ostosivu, ' || p_qty || ' x ' || v_unit || ' € avoin lahjakortti',
          now(), jsonb_build_object('partner_portal_id', p.id))
  returning * into o;

  insert into booking.order_items(order_id, product_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate, price_breakdown)
  values (o.id, pkg.kb_product_id, 'Avoin lahjakortti ' || trim(to_char(v_unit, 'FM999990')) || ' € (monikäyttöinen arvoseteli, ei ALV)', 'gift_card', p_qty, v_unit, v_full, 0,
          jsonb_build_object('gift_card_package', pkg.code, 'vat_treatment', 'at_sale', 'partner_batch', true, 'partner_portal', true))
  returning id into v_oi;

  if v_disc > 0 then
    insert into booking.order_items(order_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate, price_breakdown)
    values (o.id, 'Alennus (' || coalesce(p.discount_label, p.partner_name) || ')', 'discount', 1, -v_disc, -v_disc, 0,
            jsonb_build_object('partner_batch', true, 'partner_portal', true, 'discount_pct', p.discount_percent));
  end if;

  for i in 1 .. p_qty loop
    g := booking._gc_create_card(pkg, v_unit, case when p.activate_immediately then 'active' else 'pending_payment' end,
                                 o.id, v_oi, v_cust, p.partner_name, v_email, null, null, null, 'fi', p.validity_months, 'at_sale',
                                 left('Kumppaniportaali: ' || p.partner_name, 300), 'purchase', 'buyer', null, null, null);
  end loop;

  insert into booking.partner_gift_card_portal_orders(order_id, portal_id, quantity, delivery_email, reference)
  values (o.id, p.id, p_qty, v_email, v_ref);

  -- lasku: maksu pending -> payment_status invoiced -> luonnoslasku (+ automaattinen verkkolaskulähetys triggerissä)
  insert into booking.payments(order_id, method, provider, status, amount, note)
  values (o.id, 'invoice', 'manual', 'pending', v_total, left('Kumppaniportaali ' || p.partner_name || ': verkkolasku', 500));
  perform booking._refresh_order_payment(o.id);
  select id into v_inv from booking.invoices where order_id = o.id and kind = 'debit' and status <> 'voided' order by id limit 1;
  if v_inv is null then v_inv := booking._ensure_draft_invoice(o.id); end if;
  if v_inv is null then perform booking._err('invoice_failed', 'Laskun luonti epäonnistui'); end if;

  -- jos trigger ei jonottanut (esim. asetus pois) mutta portaali haluaa automaattilähetyksen ja verkkolaskutus on live
  select * into o from booking.orders where id = o.id;
  v_auto := p.auto_send_einvoice
        and coalesce(booking._setting('invoice_dispatch_mode', '"dry_run"'::jsonb) #>> '{}', 'dry_run') = 'live';
  if v_auto and exists (select 1 from booking.invoices where id = v_inv and status = 'draft' and dispatch_status = 'none') then
    perform booking._invoice_allocate(v_inv);
    update booking.invoices set dispatch_channel = 'einvoice' where id = v_inv;
    perform booking._invoice_queue_dispatch(v_inv);
  end if;

  -- jälkitarkistukset
  select total_gross, dispatch_status into v_inv_total, v_inv_dispatch from booking.invoices where id = v_inv;
  if v_inv_total is distinct from v_total then perform booking._err('invoice_mismatch', 'Laskun summa ei vastaa tilauksen summaa'); end if;
  if p.activate_immediately then
    select count(*), coalesce(sum(l.delta), 0) into v_n, v_ledger
      from booking.gift_cards c left join booking.gift_card_ledger l on l.gift_card_id = c.id
     where c.purchase_order_id = o.id and c.status = 'active' and c.initial_amount = v_unit;
    if v_n <> p_qty or v_ledger <> v_full then perform booking._err('card_mismatch', 'Korttien määrä tai arvo ei täsmää'); end if;
  end if;

  -- booking_416: jonota koodilistasähköposti kumppanille (tekstilista, ei PDF-liitteitä) ja tiedoksi-ilmoitus henkilökunnalle
  select max(c.valid_to), coalesce(jsonb_agg(c.code order by c.id), '[]'::jsonb)
    into v_expires_at, v_codes_arr
    from booking.gift_cards c
   where c.purchase_order_id = o.id;

  perform booking._enqueue_email(
    'partner_gift_card_codes',
    o.id,
    null,
    null,
    'partner_gift_card_codes:' || o.id,
    jsonb_strip_nulls(jsonb_build_object(
      'to_email', v_email,
      'to_name', coalesce(p.contact_name, p.partner_name),
      'partner_name', p.partner_name,
      'quantity', p_qty,
      'unit_price_cents', p.unit_price_cents,
      'discount_percent', p.discount_percent,
      'total_cents', round(v_total * 100)::int,
      'expires_at', v_expires_at,
      'delivery_email', v_email,
      'reference', v_ref,
      'codes', v_codes_arr
    ))
  );

  v_staff_email := coalesce(
    nullif(btrim(booking._setting('business_quote_notify_email', '"savusauna@saunotus.fi"'::jsonb) #>> '{}'), ''),
    'savusauna@saunotus.fi'
  );
  if booking._valid_email(v_staff_email) then
    perform booking._enqueue_email(
      'partner_gift_card_order_staff_fyi',
      o.id,
      null,
      null,
      'partner_gift_card_order_staff_fyi:' || o.id,
      jsonb_strip_nulls(jsonb_build_object(
        'to_email', v_staff_email,
        'to_name', 'Sipoonjoen Perinnesauna',
        'partner_name', p.partner_name,
        'quantity', p_qty,
        'unit_price_cents', p.unit_price_cents,
        'discount_percent', p.discount_percent,
        'total_cents', round(v_total * 100)::int,
        'expires_at', v_expires_at,
        'delivery_email', v_email,
        'reference', v_ref,
        'auto_send_einvoice', p.auto_send_einvoice,
        'invoice_dispatch_status', v_inv_dispatch
      ))
    );
  end if;

  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, new_data)
  values (auth.uid(), coalesce(booking._jwt_role(), 'anon'), 'orders', o.id::text, 'PARTNER_PORTAL_GIFT_CARD_ORDER',
          jsonb_build_object('order_no', o.order_no, 'portal_id', p.id, 'partner', p.partner_name, 'quantity', p_qty,
                             'total', v_total, 'invoice_id', v_inv, 'delivery_email', v_email));

  return booking._partner_portal_order_json(o.id);
end $function$;
