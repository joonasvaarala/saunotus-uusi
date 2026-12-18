-- booking_415_partner_gift_card_portal (18.12.2026, Joonas t2176u)
-- 1) Verkkolaskut: hallinnan/kumppanierän verkkolaskut (invoice_method tyhjä + verkkolaskuosoite) lähtevät automaattisesti,
--    kun invoice_einvoice_auto_send = true ja invoice_dispatch_mode = live.
-- 2) Julkinen alennuskoodi KIITOSKAUPPA pois käytöstä (kumppanierä ei lue discount_codes-taulua).
-- 3) Kumppaniportaali: booking.partner_gift_card_portals + julkiset RPC:t.

CREATE OR REPLACE FUNCTION booking.orders_invoice_draft_trg()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_inv bigint; i booking.invoices;
  v_method text := nullif(new.billing ->> 'invoice_method', '');
  v_web boolean := new.source_channel is not distinct from 'web';
  v_live boolean; v_auto_einv boolean; v_is_einv boolean; v_email text; v_name text; v_mode text;
begin
  if new.payment_status = 'invoiced' and (tg_op = 'INSERT' or old.payment_status is distinct from 'invoiced') then
    begin
      v_inv := booking._ensure_draft_invoice(new.id);
    exception when others then
      raise warning 'orders_invoice_draft: tilaus % luonnoslasku epäonnistui: %', new.id, sqlerrm;
      insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, new_data)
      values (auth.uid(), booking._jwt_role(), 'orders', new.id::text, 'invoice_draft_failed',
              jsonb_build_object('order_id', new.id, 'sqlstate', sqlstate, 'error', left(sqlerrm, 500)));
    end;
    -- booking_175 / booking_400: laskun automaattinen lähetys luonnoksen luonnin jälkeen.
    --  * Verkkokauppa (source_channel web, confirmed, billing.invoice_method einvoice/pdf) ja
    --    hallinta / muut kanavat (confirmed tai completed, invoice_method tyhjä, pdf tai einvoice).
    --  * einvoice: laskun asiakaskuvaan tilauksella annettu OVT + välittäjä (vain tämä lasku, customer_snapshot_locked).
    --    Verkkolaskuna lähtee automaattisesti vain, kun invoice_dispatch_mode = live ja invoice_einvoice_auto_send = true.
    --    Kun verkkolaskutus on käytössä (live) mutta automaattilähetys pois, verkkolasku jää luonnokseksi ("Lähetä verkkolasku").
    --  * Muuten (pdf, tai verkkolaskutus ei käytössä): lasku numeroidaan (_invoice_allocate) ja PDF-lasku jonotetaan sähköpostiin
    --    (email_outbox kind invoice_pdf, dedupe_key invoice_pdf:auto:<laskun id> → yksi viesti laskua kohden).
    --    Verkkokauppa: varaajan sähköposti (_enqueue_email). Hallinta: laskun asiakkaan sähköposti (kuten "Lähetä PDF sähköpostilla"),
    --    ja vain jos laskun summa vastaa tilauksen summaa (muuten jää luonnokseksi + audit_log invoice_auto_send_skipped).
    --  * Virhe ei estä varausta: lasku jää luonnokseksi + audit_log invoice_auto_send_failed.
    if v_inv is not null and (
         (v_web and new.status = 'confirmed' and v_method in ('einvoice', 'pdf'))
      or (not v_web and new.status in ('confirmed', 'completed') and coalesce(v_method, 'pdf') in ('einvoice', 'pdf'))) then
      begin
        select * into i from booking.invoices where id = v_inv;
        if found and i.kind = 'debit' and i.status = 'draft' then
          v_live := coalesce(booking._setting('invoice_dispatch_mode', '"dry_run"'::jsonb) #>> '{}', 'dry_run') = 'live';
          v_auto_einv := v_live and booking._setting('invoice_einvoice_auto_send', 'false'::jsonb) = 'true'::jsonb;
          if v_method = 'einvoice' then
            update booking.invoices set
              customer_snapshot = customer_snapshot || jsonb_build_object('einvoice_address', upper(new.billing ->> 'einvoice_address'), 'einvoice_operator', upper(new.billing ->> 'einvoice_operator')),
              customer_snapshot_locked = true
             where id = v_inv and nullif(new.billing ->> 'einvoice_address', '') is not null and nullif(new.billing ->> 'einvoice_operator', '') is not null;
          end if;
          -- booking_415: verkkolasku = invoice_method einvoice, tai (hallinta/kumppanierä/kumppaniportaali) invoice_method tyhjä
          -- ja laskun asiakkaalla on verkkolaskuosoite + välittäjä. Kun invoice_einvoice_auto_send = true ja verkkolaskutus live,
          -- verkkolasku lähtee automaattisesti jonoon ilman henkilökunnan hyväksyntää.
          v_is_einv := v_method = 'einvoice'
            or (v_method is null
                and nullif(i.customer_snapshot ->> 'einvoice_address', '') is not null
                and nullif(i.customer_snapshot ->> 'einvoice_operator', '') is not null);
          if v_is_einv and v_auto_einv then
            perform booking._invoice_allocate(v_inv);
            update booking.invoices set dispatch_channel = 'einvoice' where id = v_inv; -- booking_411
            perform booking._invoice_queue_dispatch(v_inv);
          elsif v_live and (v_is_einv
                            or (v_method is null and nullif(i.customer_snapshot ->> 'einvoice_address', '') is not null)) then
            null; -- verkkolaskutus käytössä: verkkolasku lähetetään hallinnan napista
          elsif not v_web and i.total_gross is distinct from new.total_gross then
            insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, new_data)
            values (auth.uid(), booking._jwt_role(), 'orders', new.id::text, 'invoice_auto_send_skipped',
                    jsonb_build_object('order_id', new.id, 'invoice_id', v_inv, 'reason', 'total_mismatch',
                                       'invoice_total', i.total_gross, 'order_total', new.total_gross));
          elsif booking._invoice_procountor_live() then
            -- booking_411: Procountor-live: sähköpostilasku Procountorin EMAIL-kanavalle, ei omaa PDF-sähköpostia.
            perform booking._invoice_allocate(v_inv);
            update booking.invoices set dispatch_channel = 'email' where id = v_inv;
            perform booking._invoice_queue_dispatch(v_inv);
          elsif v_web then
            perform booking._invoice_allocate(v_inv);
            if not booking._enqueue_email('invoice_pdf', new.id, null, null, 'invoice_pdf:auto:' || v_inv,
                     jsonb_build_object('to_email', (select lower(btrim(c.email)) from booking.customers c where c.id = new.customer_id),
                                        'to_name', coalesce(nullif(new.billing ->> 'contact_name', ''), new.billing ->> 'company'), 'invoice_id', v_inv))
               and not exists (select 1 from booking.email_outbox e where e.dedupe_key = 'invoice_pdf:auto:' || v_inv) then
              perform booking._err('invalid_email', 'Varaajalla ei ole kelvollista sähköpostiosoitetta');
            end if;
          else
            perform booking._invoice_allocate(v_inv);
            select * into i from booking.invoices where id = v_inv;
            v_email := lower(btrim(coalesce(i.customer_snapshot ->> 'email', '')));
            if v_email = '' or not booking._valid_email(v_email) then
              v_email := lower(btrim(coalesce(new.billing ->> 'email', '')));
            end if;
            if v_email = '' or not booking._valid_email(v_email) then
              v_email := (select lower(btrim(coalesce(c.email, ''))) from booking.customers c where c.id = new.customer_id);
            end if;
            if coalesce(v_email, '') = '' or not booking._valid_email(v_email) then
              perform booking._err('invalid_email', 'Laskun asiakkaalla ei ole kelvollista sähköpostiosoitetta');
            end if;
            v_name := coalesce(nullif(i.customer_snapshot ->> 'contact_name', ''), nullif(new.billing ->> 'name', ''),
                               nullif(new.billing ->> 'contact_name', ''), i.customer_snapshot ->> 'name', new.billing ->> 'company');
            select mode into v_mode from booking.integration_config where key = 'resend';
            insert into booking.email_outbox(kind, order_id, locale, dedupe_key, status, payload)
            values ('invoice_pdf', new.id, i.locale, 'invoice_pdf:auto:' || v_inv,
                    case when coalesce(v_mode, 'off') = 'off' then 'skipped' else 'pending' end,
                    jsonb_build_object('to_email', v_email, 'to_name', v_name, 'invoice_id', v_inv))
            on conflict (dedupe_key) do nothing;
          end if;
        end if;
      exception when others then
        raise warning 'orders_invoice_draft: tilaus % laskun automaattinen lähetys epäonnistui: %', new.id, sqlerrm;
        insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, new_data)
        values (auth.uid(), booking._jwt_role(), 'orders', new.id::text, 'invoice_auto_send_failed',
                jsonb_build_object('order_id', new.id, 'invoice_id', v_inv, 'method', v_method, 'channel', new.source_channel,
                                   'sqlstate', sqlstate, 'error', left(sqlerrm, 500)));
      end;
    end if;
  end if;
  return null;
end $function$
;

-- Asetus: päälle vain ympäristössä, jossa verkkolaskutus on live (PROD). DEV jää ennalleen (ei live-lähetyksiä).
update booking.settings
   set value = 'true'::jsonb, updated_at = now()
 where key = 'invoice_einvoice_auto_send'
   and coalesce(booking._setting('invoice_dispatch_mode', '"dry_run"'::jsonb) #>> '{}', 'dry_run') = 'live';

-- Julkinen KIITOSKAUPPA-alennuskoodi pois käytöstä
update booking.discount_codes set active = false, updated_at = now()
 where code = 'KIITOSKAUPPA' and active;

-- Kumppaniportaalin asetukset
create table if not exists booking.partner_gift_card_portals (
  id bigint generated always as identity primary key,
  token text not null unique check (char_length(token) >= 32),
  partner_name text not null,
  invoice_customer_id bigint not null references booking.invoice_customers(id),
  contact_name text,
  contact_email text not null check (booking._valid_email(contact_email)),
  package_key text not null default 'open' references booking.gift_card_packages(code),
  unit_price_cents integer not null check (unit_price_cents > 0),
  discount_percent numeric(7,4) not null default 0 check (discount_percent >= 0 and discount_percent < 100),
  discount_label text,
  min_qty integer not null default 1 check (min_qty >= 1),
  max_qty integer not null default 100 check (max_qty <= 100),
  validity_months integer not null default 6 check (validity_months between 1 and 36),
  activate_immediately boolean not null default true,
  auto_send_einvoice boolean not null default true,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (max_qty >= min_qty)
);
comment on table booking.partner_gift_card_portals is
  'booking_415: kumppanin salainen lahjakorttien ostosivu (token = URL-avain). Pääsy vain SECURITY DEFINER RPC:iden kautta.';
alter table booking.partner_gift_card_portals enable row level security;
revoke all on booking.partner_gift_card_portals from public, anon, authenticated;
grant select on booking.partner_gift_card_portals to service_role;

drop trigger if exists partner_gift_card_portals_updated on booking.partner_gift_card_portals;
create trigger partner_gift_card_portals_updated before update on booking.partner_gift_card_portals
  for each row execute function booking.set_updated_at();

-- Tilaukset, jotka on tehty portaalin kautta
create table if not exists booking.partner_gift_card_portal_orders (
  order_id bigint primary key references booking.orders(id) on delete cascade,
  portal_id bigint not null references booking.partner_gift_card_portals(id),
  quantity integer not null,
  delivery_email text not null,
  reference text,
  created_at timestamptz not null default now()
);
alter table booking.partner_gift_card_portal_orders enable row level security;
revoke all on booking.partner_gift_card_portal_orders from public, anon, authenticated;
grant select on booking.partner_gift_card_portal_orders to service_role;
create index if not exists partner_gift_card_portal_orders_portal_idx
  on booking.partner_gift_card_portal_orders(portal_id, created_at desc);

-- Seed Kiitoskauppa: laskutusasiakas haetaan Y-tunnuksella (ei kovakoodattua id:tä)
insert into booking.partner_gift_card_portals(token, partner_name, invoice_customer_id, contact_name, contact_email,
  package_key, unit_price_cents, discount_percent, discount_label, min_qty, max_qty, validity_months,
  activate_immediately, auto_send_einvoice, active)
select encode(extensions.gen_random_bytes(32), 'hex'), 'Kiitoskauppa Oy', ic.id, 'Antti Aarvala', 'antti.aarvala@kiitoskauppa.fi',
       'open', 2900, 20.68, 'KIITOSKAUPPA', 1, 100, 6, true, true, true
  from booking.invoice_customers ic
 where booking._norm_business_id(ic.business_id) = '2933183-1'
   and not exists (select 1 from booking.partner_gift_card_portals p where p.invoice_customer_id = ic.id)
 order by ic.id limit 1;

-- Apufunktio: tilauksen koodilista
create or replace function booking._partner_portal_order_json(p_order_id bigint)
returns jsonb
language plpgsql
stable security definer
set search_path to ''
as $function$
declare o booking.orders; po booking.partner_gift_card_portal_orders; p booking.partner_gift_card_portals;
        v_inv booking.invoices; v_codes jsonb;
begin
  select * into po from booking.partner_gift_card_portal_orders where order_id = p_order_id;
  if not found then return null; end if;
  select * into o from booking.orders where id = p_order_id;
  select * into p from booking.partner_gift_card_portals where id = po.portal_id;
  select * into v_inv from booking.invoices where order_id = o.id and kind = 'debit' and status <> 'voided' order by id limit 1;
  select coalesce(jsonb_agg(jsonb_build_object('code', c.code, 'value_cents', round(c.initial_amount * 100)::int,
                                              'valid_to', c.valid_to, 'status', c.status) order by c.id), '[]'::jsonb)
    into v_codes from booking.gift_cards c where c.purchase_order_id = o.id;
  return jsonb_build_object(
    'ok', true,
    'order_id', o.id,
    'order_number', o.order_no,
    'order_token', o.public_token,
    'order_status', o.status,
    'payment_status', o.payment_status,
    'partner_name', p.partner_name,
    'quantity', po.quantity,
    'unit_price_cents', p.unit_price_cents,
    'discount_percent', p.discount_percent,
    'total_cents', round(o.total_gross * 100)::int,
    'invoice_id', v_inv.id,
    'invoice_status', v_inv.status,
    'invoice_dispatch_status', v_inv.dispatch_status,
    'payment_method', 'Verkkolasku',
    'expires_at', (select max(c.valid_to) from booking.gift_cards c where c.purchase_order_id = o.id),
    'delivery_email', po.delivery_email,
    'reference', po.reference,
    'created_at', po.created_at,
    'codes', v_codes);
end $function$;
revoke all on function booking._partner_portal_order_json(bigint) from public, anon, authenticated;

-- Portaalin näyttötiedot
create or replace function booking.public_get_partner_portal(p_token text)
returns jsonb
language plpgsql
stable security definer
set search_path to ''
as $function$
declare p booking.partner_gift_card_portals; ic booking.invoice_customers; pkg booking.gift_card_packages;
        v_unit numeric; v_net_unit numeric;
begin
  if p_token is null or char_length(p_token) < 32 or char_length(p_token) > 128 then
    return jsonb_build_object('ok', false, 'code', 'portal_not_found', 'message', 'Ostosivua ei löydy');
  end if;
  select * into p from booking.partner_gift_card_portals where token = p_token;
  if not found or not p.active then
    return jsonb_build_object('ok', false, 'code', 'portal_not_found', 'message', 'Ostosivua ei löydy tai se ei ole käytössä');
  end if;
  select * into pkg from booking.gift_card_packages where code = p.package_key;
  if not found or not pkg.active then
    return jsonb_build_object('ok', false, 'code', 'portal_not_found', 'message', 'Tuote ei ole käytössä');
  end if;
  select * into ic from booking.invoice_customers where id = p.invoice_customer_id;
  v_unit := p.unit_price_cents / 100.0;
  v_net_unit := round(v_unit * (1 - p.discount_percent / 100), 2);
  return jsonb_build_object(
    'ok', true,
    'partner_name', p.partner_name,
    'contact_name', p.contact_name,
    'product_name', 'Avoin lahjakortti ' || trim(to_char(v_unit, 'FM999990')) || ' €',
    'package_key', p.package_key,
    'unit_price_cents', p.unit_price_cents,
    'discount_percent', p.discount_percent,
    'net_unit_price_cents', round(v_net_unit * 100)::int,
    'min_qty', p.min_qty,
    'max_qty', p.max_qty,
    'validity_months', p.validity_months,
    'payment_method', 'Verkkolasku',
    'invoice_company', ic.company_name,
    'default_delivery_email', p.contact_email);
end $function$;

-- Tilauksen luonti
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
  select total_gross into v_inv_total from booking.invoices where id = v_inv;
  if v_inv_total is distinct from v_total then perform booking._err('invoice_mismatch', 'Laskun summa ei vastaa tilauksen summaa'); end if;
  if p.activate_immediately then
    select count(*), coalesce(sum(l.delta), 0) into v_n, v_ledger
      from booking.gift_cards c left join booking.gift_card_ledger l on l.gift_card_id = c.id
     where c.purchase_order_id = o.id and c.status = 'active' and c.initial_amount = v_unit;
    if v_n <> p_qty or v_ledger <> v_full then perform booking._err('card_mismatch', 'Korttien määrä tai arvo ei täsmää'); end if;
  end if;

  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, new_data)
  values (auth.uid(), coalesce(booking._jwt_role(), 'anon'), 'orders', o.id::text, 'PARTNER_PORTAL_GIFT_CARD_ORDER',
          jsonb_build_object('order_no', o.order_no, 'portal_id', p.id, 'partner', p.partner_name, 'quantity', p_qty,
                             'total', v_total, 'invoice_id', v_inv, 'delivery_email', v_email));

  return booking._partner_portal_order_json(o.id);
end $function$;

-- Koodilista tilaussivulle myöhemmin (tilaustokenilla, vain portaalin tilaukset)
create or replace function booking.public_get_partner_order_codes(p_order_token uuid)
returns jsonb
language plpgsql
stable security definer
set search_path to ''
as $function$
declare v_id bigint; v jsonb;
begin
  select o.id into v_id from booking.orders o
    join booking.partner_gift_card_portal_orders po on po.order_id = o.id
   where o.public_token = p_order_token;
  if v_id is null then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Tilausta ei löydy');
  end if;
  v := booking._partner_portal_order_json(v_id);
  return v;
end $function$;

revoke all on function booking.public_get_partner_portal(text) from public;
revoke all on function booking.public_create_partner_gift_card_order(text, integer, text, text) from public;
revoke all on function booking.public_get_partner_order_codes(uuid) from public;
grant execute on function booking.public_get_partner_portal(text) to anon, authenticated, service_role;
grant execute on function booking.public_create_partner_gift_card_order(text, integer, text, text) to anon, authenticated, service_role;
grant execute on function booking.public_get_partner_order_codes(uuid) to anon, authenticated, service_role;
