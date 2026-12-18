-- booking_416 paikallinen SQL-testi (ajetaan vain paikallisessa testikannassa, EI DEV/PROD)
begin;

do $t$
declare
  v_ic_id bigint;
  v_token text := 'test_partner_portal_token_416_abcdefghijklmnopqrstuvwxyz01234567';
  v_res jsonb;
  v_order_id bigint;
  v_codes_row booking.email_outbox;
  v_staff_row booking.email_outbox;
  v_pdf_count int;
  v_claimed jsonb;
  v_claimed_codes jsonb;
  v_claimed_staff jsonb;
  v_codes_check jsonb;
begin
  -- Varmista etta resend ei ole 'off' jotta outbox-rivit menevat 'pending'-tilaan
  update booking.integration_config set mode = 'dry_run' where key = 'resend';

  -- Luo testilaskutusasiakas + kumppaniportaali
  insert into booking.invoice_customers(company_name, business_id, contact_name, email, einvoice_address, einvoice_operator)
  values ('Testi Kumppani Oy', '0123456-2', 'Testi Kontakti', 'default@kumppani.test', '003799999991', '003721291126')
  returning id into v_ic_id;

  insert into booking.partner_gift_card_portals(
    token, partner_name, invoice_customer_id, contact_name, contact_email,
    package_key, unit_price_cents, discount_percent, discount_label,
    min_qty, max_qty, validity_months, activate_immediately, auto_send_einvoice, active
  )
  values (
    v_token, 'Testi Kumppani Oy', v_ic_id, 'Testi Kontakti', 'default@kumppani.test',
    'open', 2900, 20.68, 'TESTIKUMPPANI',
    1, 100, 6, true, true, true
  );

  -- Luo tilaus 5 kpl mukautetulla sahkopostilla ja viitteella
  v_res := booking.public_create_partner_gift_card_order(v_token, 5, 'koodit@kumppani.test', 'PO-2026-416');
  assert coalesce((v_res ->> 'ok')::boolean, false), 'tilauksen luonti epaonnistui: ' || coalesce(v_res::text, 'null');
  assert (v_res ->> 'quantity')::int = 5, 'maara vaarin';
  assert (v_res ->> 'total_cents')::int = 11501, 'summa vaarin: ' || coalesce(v_res ->> 'total_cents', 'null');
  assert jsonb_array_length(v_res -> 'codes') = 5, 'koodien maara vaarin';

  v_order_id := (v_res ->> 'order_id')::bigint;

  -- 1) Ei PDF-lahjakorttisahkoposteja
  select count(*) into v_pdf_count from booking.email_outbox
   where order_id = v_order_id and kind in ('gift_card_buyer', 'gift_card_recipient');
  assert v_pdf_count = 0, 'PDF-lahjakorttiviesteja ei saa jonottaa';

  -- 2) Kumppanin koodilistasahkoposti jonotettu
  select * into v_codes_row from booking.email_outbox
   where order_id = v_order_id and kind = 'partner_gift_card_codes';
  assert found, 'partner_gift_card_codes puuttuu outboxista';
  assert v_codes_row.status = 'pending', 'codes status pitaisi olla pending, oli: ' || v_codes_row.status;
  assert v_codes_row.dedupe_key = 'partner_gift_card_codes:' || v_order_id, 'dedupe_key vaarin';
  assert v_codes_row.payload ->> 'to_email' = 'koodit@kumppani.test', 'to_email vaarin';
  assert v_codes_row.payload ->> 'reference' = 'PO-2026-416', 'reference vaarin';
  assert jsonb_array_length(v_codes_row.payload -> 'codes') = 5, 'payload.codes pituus vaarin';

  -- 3) Henkilokunnan tiedoksi-ilmoitus jonotettu
  select * into v_staff_row from booking.email_outbox
   where order_id = v_order_id and kind = 'partner_gift_card_order_staff_fyi';
  assert found, 'partner_gift_card_order_staff_fyi puuttuu outboxista';
  assert v_staff_row.status = 'pending', 'staff status pitaisi olla pending';
  assert v_staff_row.payload ->> 'partner_name' = 'Testi Kumppani Oy', 'staff partner_name vaarin';
  assert (v_staff_row.payload -> 'codes') is null, 'staff FYI ei tarvitse koodilistaa';

  -- 4) email_outbox_claim palauttaa molemmat oikein (ei gift_cards PDF-kenttaa)
  update booking.email_outbox set status = 'skipped' where id not in (v_codes_row.id, v_staff_row.id) and status in ('pending', 'failed');
  v_claimed := booking.email_outbox_claim(10);
  select x into v_claimed_codes from jsonb_array_elements(v_claimed) x where (x ->> 'id')::bigint = v_codes_row.id;
  select x into v_claimed_staff from jsonb_array_elements(v_claimed) x where (x ->> 'id')::bigint = v_staff_row.id;

  assert v_claimed_codes is not null, 'partner_gift_card_codes ei tullut claimista';
  assert v_claimed_codes ->> 'to' = 'koodit@kumppani.test', 'claim to vaarin: ' || coalesce(v_claimed_codes ->> 'to', 'null');
  assert (v_claimed_codes -> 'gift_cards') is null or v_claimed_codes ->> 'gift_cards' is null, 'gift_cards pitaisi olla null';
  assert jsonb_array_length(v_claimed_codes #> '{partner_gift_cards,codes}') = 5, 'claim partner_gift_cards.codes puuttuu';
  assert (v_claimed_codes #>> '{order,order_url}') like '%/tilaus/?t=%', 'order_url puuttuu';

  assert v_claimed_staff is not null, 'partner_gift_card_order_staff_fyi ei tullut claimista';
  assert v_claimed_staff ->> 'to' = 'savusauna@saunotus.fi', 'staff claim to vaarin: ' || coalesce(v_claimed_staff ->> 'to', 'null');
  assert (v_claimed_staff #>> '{partner_gift_cards,quantity}')::int = 5, 'staff claim quantity vaarin';

  -- 5) public_get_partner_order_codes toimii yhdenmukaisesti
  v_codes_check := booking.public_get_partner_order_codes((v_res ->> 'order_token')::uuid);
  assert coalesce((v_codes_check ->> 'ok')::boolean, false), 'public_get_partner_order_codes epaonnistui';
  assert jsonb_array_length(v_codes_check -> 'codes') = 5, 'get_partner_order_codes maara vaarin';

  raise notice 't416_partner_gift_card_emails: OK';
end $t$;

rollback;
