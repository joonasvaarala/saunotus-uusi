-- booking_411 ROLLBACK (KOO-45). Palauttaa funktiot booking_406/400-tilaan ja poistaa uudet funktiot, triggerin ja sarakkeen.
-- Huom: jos Procountor-live on jo päällä, palauta ensin invoice_dispatch_mode = dry_run, muuten sähköpostilaskut jäävät jonoon ilman kanavaa.
drop trigger if exists email_outbox_invoice_pdf_guard on booking.email_outbox;
drop function if exists booking.email_outbox_invoice_pdf_guard_trg();
drop function if exists booking.invoice_procountor_mark_paid(bigint, text, date, text);
drop function if exists booking.invoice_procountor_payment_candidates(integer);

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
end $function$

;

CREATE OR REPLACE FUNCTION booking._invoice_queue_dispatch(p_id bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare i booking.invoices; v_mode text := coalesce(booking._setting('invoice_dispatch_mode', '"dry_run"'::jsonb) #>> '{}', 'dry_run');
        v_payload jsonb; v_status text;
begin
  select * into i from booking.invoices where id = p_id for update;
  if i.customer_snapshot ->> 'einvoice_address' is null or i.customer_snapshot ->> 'einvoice_operator' is null then
    perform booking._err('einvoice_incomplete', 'Verkkolasku tarvitsee OVT-tunnuksen ja välittäjätunnuksen');
  end if;
  v_payload := booking.invoice_normalized(p_id);
  if v_mode = 'live' then
    v_status := 'queued';
  else
    v_status := 'dry_run';
  end if;
  update booking.invoices set dispatch_status = v_status, dispatch_attempts = dispatch_attempts + 1,
         dispatch_error = case when v_status = 'dry_run' then 'dry_run' else null end
   where id = p_id;
  insert into booking.invoice_dispatch_log(invoice_id, attempt, status, provider, error, payload)
  values (p_id, (select dispatch_attempts from booking.invoices where id = p_id), v_status,
          case when v_status = 'dry_run' then 'dry_run' else 'provider' end,
          case when v_status = 'dry_run' then 'dry_run: Procountor-adapteri ei ole kytketty' else null end,
          v_payload);
end $function$

;

CREATE OR REPLACE FUNCTION booking.admin_send_invoice(p_id bigint, p_einvoice boolean DEFAULT true, p_email boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare i booking.invoices; v_email text;
        v_einv boolean := coalesce(p_einvoice, false); v_mail boolean := coalesce(p_email, false);
        v_live boolean := coalesce(booking._setting('invoice_dispatch_mode', '"dry_run"'::jsonb) #>> '{}', 'dry_run') = 'live';
begin
  perform booking._require_permission('invoices.manage');
  if not v_einv and not v_mail then
    perform booking._err('invalid_param', 'Valitse verkkolasku tai sähköposti');
  end if;
  -- booking_400: kun Procountor-verkkolaskutus ei ole käytössä (invoice_dispatch_mode <> 'live'),
  -- verkkolaskupyyntö lähetetään PDF-laskuna sähköpostilla (ei dry_run-verkkolaskua).
  if v_einv and not v_live then
    v_einv := false; v_mail := true;
  end if;
  select * into i from booking.invoices where id = p_id for update;
  if not found then perform booking._err('not_found', 'Laskua ei löydy'); end if;
  if i.status = 'draft' then
    perform booking._invoice_allocate(p_id);
  elsif i.status not in ('sent', 'overdue') then
    perform booking._err('invalid_status', 'Tätä laskua ei voi lähettää');
  end if;
  select * into i from booking.invoices where id = p_id;
  if v_einv then
    if i.dispatch_status in ('sent', 'dry_run', 'sending', 'queued') then
      perform booking._err('already_sent', 'Verkkolasku on jo jonossa tai lähetetty');
    end if;
    perform booking._invoice_queue_dispatch(p_id);
  end if;
  if v_mail then
    v_email := nullif(i.customer_snapshot ->> 'email', '');
    if v_email is null or not booking._valid_email(v_email) then perform booking._err('invalid_email', 'Asiakkaalla ei ole sähköpostia'); end if;
    insert into booking.email_outbox(kind, order_id, locale, dedupe_key, payload)
    values ('invoice_pdf', i.order_id, i.locale,
            'invoice_pdf:' || i.id || ':' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISSMS'),
            jsonb_build_object('to_email', v_email, 'to_name', coalesce(i.customer_snapshot ->> 'contact_name', i.customer_snapshot ->> 'name'), 'invoice_id', i.id));
  end if;
  if i.credit_of_id is not null then
    update booking.invoices set status = 'credited' where id = i.credit_of_id and status in ('sent', 'paid', 'overdue');
  end if;
  return booking._invoice_row(p_id);
end $function$

;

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
  v_live boolean; v_auto_einv boolean; v_email text; v_name text; v_mode text;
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
          if v_method = 'einvoice' and v_auto_einv then
            perform booking._invoice_allocate(v_inv);
            perform booking._invoice_queue_dispatch(v_inv);
          elsif v_live and (v_method = 'einvoice'
                            or (v_method is null and nullif(i.customer_snapshot ->> 'einvoice_address', '') is not null)) then
            null; -- verkkolaskutus käytössä: verkkolasku lähetetään hallinnan napista
          elsif not v_web and i.total_gross is distinct from new.total_gross then
            insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, new_data)
            values (auth.uid(), booking._jwt_role(), 'orders', new.id::text, 'invoice_auto_send_skipped',
                    jsonb_build_object('order_id', new.id, 'invoice_id', v_inv, 'reason', 'total_mismatch',
                                       'invoice_total', i.total_gross, 'order_total', new.total_gross));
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

drop function if exists booking._invoice_pdf_mailed(bigint);
drop function if exists booking._invoice_procountor_live();
alter table booking.invoices drop constraint if exists invoices_dispatch_channel_check;
alter table booking.invoices drop column if exists dispatch_channel;
