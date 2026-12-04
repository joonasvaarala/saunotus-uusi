-- booking_377: svc_create_partner_gift_card_batch + Kiitoskauppa Oy laskutusasiakkaaksi
-- Luo YHDEN yritystilauksen, jossa N avointa lahjakorttia (face value, oletus 29 €) ja yksi laskuluonnos.
-- Tilauksen hinta = round(N * face * (1 - alennus-% / 100), 2) tai round(N * yksikköhinta, 2). Alennus on oma tilausrivi (kind discount),
-- kuten Johku-tuoduissa Kiitoskauppa-tilauksissa ("Alennus (KIITOSKAUPPA)"). Alennuskoodia ei käytetä (koodi ei sovellu lahjakorttitilaukseen).
-- Rivit ja ALV samoin kuin natiivi lahjakorttimyynti (_gc_sell): vat_rate 0, "monikäyttöinen arvoseteli, ei ALV"; kortit at_sale / sale_vat_rate 25,5
-- (_gc_create_card), joten lahjakorttivelka (face value) näkyy raporteissa kuten tavallinen myynti.
-- Maksu: method invoice, provider manual, status pending -> tilaus invoiced -> laskuluonnos (_ensure_draft_invoice). Kuittia ei synny.
-- Kortit aktivoidaan heti (kumppanierä, lasku 14 pv; Johku-käytännön mukaan), kuukausimäärä p_valid_months (oletus 6).
-- Ei sähköposteja: tilaus luodaan tilaan completed, joten orders_confirmed_mail_trg (tilausvahvistus) ei laukea; source_channel admin -> ei automaattista laskulähetystä;
-- lasku jää luonnokseksi (ei numeroa, ei Procountor-/verkkolaskulähetystä). Funktio varmistaa lopuksi, ettei email_outbox kasvanut.
-- max_cards_per_order (10) ohitetaan vain tässä polussa (1–100 kpl); globaalia asetusta ei muuteta.
-- Vain service_role. Idempotenssi: p_idempotency_key (tilauksen internal_note [partner_batch:avain]). Hyväksyntä: Joonas 4.12.2026 19:45.

-- Numero 377 varattu PR:ää tehdessä; ajettu: DEV 20261204175130, PROD 20261204175206.
-- Rollback: rollbacks/20261204175206_booking_377_ROLLBACK.sql

create or replace function booking.svc_create_partner_gift_card_batch(
  p_company text,
  p_business_id text,
  p_quantity integer,
  p_note text,
  p_idempotency_key text,
  p_contact_name text default null,
  p_contact_email text default null,
  p_einvoice_address text default null,
  p_einvoice_operator text default null,
  p_invoice_email text default null,
  p_face_value numeric default 29,
  p_discount_pct numeric default null,
  p_unit_price_gross numeric default null,
  p_discount_name text default null,
  p_valid_months integer default 6,
  p_invoice_reference text default null,
  p_actor text default 'Asiakaspalvelu')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor text := coalesce(nullif(btrim(p_actor), ''), 'Asiakaspalvelu');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_company text := nullif(btrim(coalesce(p_company, '')), '');
  v_bid text := booking._norm_business_id(p_business_id);
  v_cname text := nullif(btrim(coalesce(p_contact_name, '')), '');
  v_cemail text := nullif(lower(btrim(coalesce(p_contact_email, ''))), '');
  v_iemail text := nullif(lower(btrim(coalesce(p_invoice_email, ''))), '');
  v_eaddr text := nullif(upper(btrim(coalesce(p_einvoice_address, ''))), '');
  v_eop text := nullif(upper(btrim(coalesce(p_einvoice_operator, ''))), '');
  v_ref text := nullif(btrim(coalesce(p_invoice_reference, '')), '');
  v_dname text := nullif(btrim(coalesce(p_discount_name, '')), '');
  v_ts text := to_char(now() at time zone booking._tz(), 'YYYY-MM-DD HH24:MI');
  v_marker text;
  pkg booking.gift_card_packages;
  o booking.orders;
  g booking.gift_cards;
  v_cust bigint;
  v_oi bigint;
  v_di bigint;
  v_inv bigint;
  v_full numeric;
  v_total numeric;
  v_disc numeric;
  v_i int;
  v_cards jsonb;
  v_outbox_before bigint;
  v_outbox_after bigint;
  v_ledger numeric;
  v_n int;
  v_inv_total numeric;
  v_already boolean := false;
begin
  -- syötteet
  if v_note is null or char_length(v_note) < 3 or char_length(v_note) > 900 then perform booking._err('note_required', 'Anna syy (p_note, 3–900 merkkiä)'); end if;
  if char_length(v_actor) > 100 then perform booking._err('invalid_actor', 'p_actor enintään 100 merkkiä'); end if;
  if v_key is null or v_key !~ '^[A-Za-z0-9._:-]{8,80}$' then perform booking._err('idempotency_key_required', 'Anna p_idempotency_key (8–80 merkkiä: kirjaimet, numerot, . _ : -)'); end if;
  if v_company is null or char_length(v_company) < 2 or char_length(v_company) > 200 then perform booking._err('invalid_company', 'Yrityksen nimi 2–200 merkkiä'); end if;
  if v_bid is null or not booking._business_id_ok(v_bid) then perform booking._err('invalid_business_id', 'Y-tunnus ei kelpaa'); end if;
  if p_quantity is null or p_quantity < 1 or p_quantity > 100 then perform booking._err('invalid_quantity', 'Määrä 1–100'); end if;
  if v_cname is not null and char_length(v_cname) > 120 then perform booking._err('invalid_name', 'Yhteyshenkilön nimi enintään 120 merkkiä'); end if;
  if v_cemail is not null and not booking._valid_email(v_cemail) then perform booking._err('invalid_email', 'Tarkista yhteyshenkilön sähköposti'); end if;
  if v_iemail is not null and not booking._valid_email(v_iemail) then perform booking._err('invalid_email', 'Tarkista laskun sähköposti'); end if;
  if (v_eaddr is null) <> (v_eop is null) then perform booking._err('invalid_einvoice', 'Anna verkkolaskuosoite ja operaattori yhdessä'); end if;
  if v_eaddr is not null and (v_eaddr !~ '^[A-Z0-9]{6,40}$' or v_eop !~ '^[A-Z0-9]{4,20}$') then perform booking._err('invalid_einvoice', 'Verkkolaskuosoite tai operaattori ei kelpaa'); end if;
  if p_valid_months is null or p_valid_months < 1 or p_valid_months > 36 then perform booking._err('invalid_param', 'Voimassaolo 1–36 kk'); end if;
  if v_ref is not null and char_length(v_ref) > 100 then perform booking._err('invalid_reference', 'Viite enintään 100 merkkiä'); end if;
  if v_dname is not null and char_length(v_dname) > 100 then perform booking._err('invalid_param', 'Alennuksen nimi enintään 100 merkkiä'); end if;
  if p_discount_pct is not null and p_unit_price_gross is not null then perform booking._err('invalid_discount', 'Anna joko p_discount_pct tai p_unit_price_gross, ei molempia'); end if;
  if p_discount_pct is not null and (p_discount_pct <= 0 or p_discount_pct >= 100 or p_discount_pct <> round(p_discount_pct, 4)) then perform booking._err('invalid_discount', 'Alennus-% väliltä 0–100 (enintään 4 desimaalia)'); end if;

  select * into pkg from booking.gift_card_packages where code = 'open';
  if not found or not pkg.active or not pkg.is_open then perform booking._err('invalid_package', 'Avoin lahjakorttipaketti ei ole käytössä'); end if;
  if p_face_value is null or p_face_value <> round(p_face_value, 2) or p_face_value < pkg.min_amount or p_face_value > pkg.max_amount then
    perform booking._err('invalid_amount', format('Kortin arvo %s–%s € (enintään 2 desimaalia)', pkg.min_amount, pkg.max_amount));
  end if;
  if p_unit_price_gross is not null and (p_unit_price_gross <= 0 or p_unit_price_gross > p_face_value or p_unit_price_gross <> round(p_unit_price_gross, 2)) then
    perform booking._err('invalid_discount', 'Yksikköhinta pitää olla yli 0 € ja enintään kortin arvo (2 desimaalia)');
  end if;

  -- hinta
  v_full := round(p_quantity * p_face_value, 2);
  v_total := case when p_discount_pct is not null then round(v_full * (1 - p_discount_pct / 100), 2)
                  when p_unit_price_gross is not null then round(p_quantity * p_unit_price_gross, 2)
                  else v_full end;
  v_disc := v_full - v_total;
  if v_total <= 0 or v_disc < 0 then perform booking._err('invalid_discount', 'Laskun loppusumma pitää olla yli 0 €'); end if;

  -- idempotenssi
  perform pg_advisory_xact_lock(hashtextextended('partner_gift_card_batch:' || v_key, 0));
  v_marker := '[partner_batch:' || v_key || ']';
  select * into o from booking.orders where position(v_marker in coalesce(internal_note, '')) > 0 order by id limit 1;
  if found then
    v_already := true;
  else
    select count(*) into v_outbox_before from booking.email_outbox;
    if v_cemail is not null then
      v_cust := booking._upsert_customer(coalesce(v_cname, v_company), v_cemail, null, false, 'partner_batch', 'fi');
    end if;
    insert into booking.orders(customer_id, status, payment_status, total_gross, source_channel, locale, customer_kind, billing, invoice_reference, internal_note, confirmed_at, created_by)
    values (v_cust, 'completed', 'unpaid', v_total, 'admin', 'fi', 'company',
            jsonb_strip_nulls(jsonb_build_object('name', v_cname, 'email', coalesce(v_iemail, v_cemail), 'company', v_company, 'country', 'FI', 'business_id', v_bid,
                                                 'einvoice_address', v_eaddr, 'einvoice_operator', v_eop)),
            v_ref,
            v_marker || E'\n' || v_ts || ' ' || v_actor || ': kumppanierä ' || p_quantity || ' x ' || p_face_value || ' € (svc_create_partner_gift_card_batch): ' || v_note,
            now(), auth.uid())
    returning * into o;

    insert into booking.order_items(order_id, product_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate, price_breakdown)
    values (o.id, pkg.kb_product_id, 'Avoin lahjakortti ' || p_face_value || ' € (monikäyttöinen arvoseteli, ei ALV)', 'gift_card', p_quantity, p_face_value, v_full, 0,
            jsonb_build_object('gift_card_package', pkg.code, 'vat_treatment', 'at_sale', 'partner_batch', true))
    returning id into v_oi;
    if v_disc > 0 then
      insert into booking.order_items(order_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate, price_breakdown)
      values (o.id, 'Alennus (' || coalesce(v_dname, 'kumppanierä') || ')', 'discount', 1, -v_disc, -v_disc, 0,
              jsonb_strip_nulls(jsonb_build_object('partner_batch', true, 'discount_pct', p_discount_pct, 'unit_price_gross', p_unit_price_gross)))
      returning id into v_di;
    end if;

    for v_i in 1 .. p_quantity loop
      g := booking._gc_create_card(pkg, p_face_value, 'active', o.id, v_oi, v_cust, v_company, v_cemail, null, null, null, 'fi', p_valid_months, 'at_sale',
                                   left('Kumppanierä: ' || v_company, 300), 'purchase', 'buyer', null, null, null);
    end loop;

    -- lasku (14 pv, maksuehto invoice_due_days); maksu pending -> orders_invoice_status_trg -> payment_status invoiced -> orders_invoice_draft_trg
    insert into booking.payments(order_id, method, provider, status, amount, note, created_by)
    values (o.id, 'invoice', 'manual', 'pending', v_total, left('Kumppanierä ' || v_company || ' (' || v_key || '): ' || v_note, 500), auth.uid());
    perform booking._refresh_order_payment(o.id);
    select id into v_inv from booking.invoices where order_id = o.id and kind = 'debit' and status <> 'voided' order by id limit 1;
    if v_inv is null then v_inv := booking._ensure_draft_invoice(o.id); end if;
    if v_inv is null then perform booking._err('invoice_failed', 'Laskuluonnoksen luonti epäonnistui'); end if;

    -- jälkitarkistukset: kaikki tai ei mitään
    select total_gross into v_inv_total from booking.invoices where id = v_inv and status = 'draft';
    if v_inv_total is distinct from v_total then perform booking._err('invoice_mismatch', format('Laskuluonnoksen summa %s ei vastaa tilauksen summaa %s', v_inv_total, v_total)); end if;
    select count(*), coalesce(sum(l.delta), 0) into v_n, v_ledger
      from booking.gift_cards c left join booking.gift_card_ledger l on l.gift_card_id = c.id where c.purchase_order_id = o.id and c.status = 'active' and c.initial_amount = p_face_value;
    if v_n <> p_quantity or v_ledger <> v_full then perform booking._err('card_mismatch', 'Korttien määrä tai arvo ei täsmää'); end if;
    select count(*) into v_outbox_after from booking.email_outbox;
    if v_outbox_after <> v_outbox_before then perform booking._err('email_queued', 'Sähköposteja olisi jonotettu: peruttu'); end if;
    if exists (select 1 from booking.receipts r where r.order_id = o.id) then perform booking._err('receipt_created', 'Kuitti olisi syntynyt: peruttu'); end if;

    insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
    values (auth.uid(), coalesce(booking._jwt_role(), 'service_role'), 'orders', o.id::text, 'SVC_CREATE_PARTNER_GIFT_CARD_BATCH', null,
            jsonb_build_object('order_no', o.order_no, 'company', v_company, 'quantity', p_quantity, 'face_value', p_face_value, 'gross_full', v_full, 'discount', v_disc,
                               'discount_pct', p_discount_pct, 'unit_price_gross', p_unit_price_gross, 'total', v_total, 'valid_months', p_valid_months,
                               'invoice_id', v_inv, 'idempotency_key', v_key, 'actor', v_actor, 'note', v_note));
    select * into o from booking.orders where id = o.id;
  end if;

  if v_inv is null then
    select id into v_inv from booking.invoices where order_id = o.id and kind = 'debit' and status <> 'voided' order by id limit 1;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'code', c.code, 'initial_amount', c.initial_amount, 'balance', c.balance, 'status', c.status,
                                              'valid_from', c.valid_from, 'valid_to', c.valid_to) order by c.id), '[]'::jsonb)
    into v_cards from booking.gift_cards c where c.purchase_order_id = o.id;

  return jsonb_build_object('ok', true, 'already', v_already, 'order_id', o.id, 'order_no', o.order_no, 'order_status', o.status, 'payment_status', o.payment_status,
                            'total', o.total_gross, 'gross_full', (select sum(i.line_total_gross) from booking.order_items i where i.order_id = o.id and i.kind = 'gift_card'),
                            'discount', (select -sum(i.line_total_gross) from booking.order_items i where i.order_id = o.id and i.kind = 'discount'),
                            'invoice_id', v_inv, 'invoice_status', (select i.status from booking.invoices i where i.id = v_inv),
                            'invoice_no', (select i.invoice_no from booking.invoices i where i.id = v_inv),
                            'invoice_total', (select i.total_gross from booking.invoices i where i.id = v_inv),
                            'invoice_due', (select i.due_date from booking.invoices i where i.id = v_inv),
                            'card_count', jsonb_array_length(v_cards), 'cards', v_cards, 'email_queued', false, 'receipt', false);
end
$function$;

revoke all on function booking.svc_create_partner_gift_card_batch(text, text, integer, text, text, text, text, text, text, text, numeric, numeric, numeric, text, integer, text, text) from public, anon, authenticated;
grant execute on function booking.svc_create_partner_gift_card_batch(text, text, integer, text, text, text, text, text, text, text, numeric, numeric, numeric, text, integer, text, text) to service_role;

-- Kiitoskauppa Oy laskutusasiakkaaksi (Y-tunnus 2933183-1, verkkolasku 003729331831 / 003723327487, skannausosoite laskujen vastaanottoon).
-- Idempotentti: jos Y-tunnus on jo rekisterissä, ei tehdä mitään.
insert into booking.invoice_customers(company_name, contact_name, business_id, vat_id, email, einvoice_address, einvoice_operator, country)
select 'Kiitoskauppa Oy', 'Antti Aarvala', '2933183-1', 'FI29331831', 'fi29331831@scan.emce365.fi', '003729331831', '003723327487', 'FI'
 where not exists (select 1 from booking.invoice_customers ic where booking._norm_business_id(ic.business_id) = '2933183-1');
