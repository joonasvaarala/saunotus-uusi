-- booking_413 (KOO-48, Joonas 18.12.2026): hyvityslaskut Procountorin kautta.
-- Ei muuta yhtään asetusta, lippua eikä olemassa olevan laskun tilaa. Ei lähetä mitään.
--  1) admin_send_invoice: Procountor-livessä (invoice_dispatch_mode = 'live' JA integration_config.procountor.mode = 'live')
--     myös hyvityslaskun sähköpostilähetys ("Lähetä PDF sähköpostilla") jonotetaan Procountorin EMAIL-kanavalle
--     (dispatch_channel = 'email'), kuten veloituslaskuilla booking_411:ssä. Muuten hyvitys lähtee kuten ennen omana PDF-sähköpostina.
--     Hyvityslaskun vanhentunut eräpäivä ei estä lähetystä: invoice-dispatch siirtää sen Procountor-aineistossa huomiseen
--     (hyvityksellä ei peritä mitään). Veloituslaskun eräpäiväsääntö pysyy ennallaan.
--  2) Verkkolasku ("Lähetä verkkolasku") jonottaa hyvityslaskun jo nyt; invoice-dispatch ei enää hylkää hyvityksiä
--     (credit_einvoice_unsupported poistettu, KOO-48).
--  3) svc_credit_invoice (asiakaspalvelun hyvitys) ei lähetä asiakkaalle mitään, kuten ennenkin (booking_339).

create or replace FUNCTION booking.admin_send_invoice(p_id bigint, p_einvoice boolean DEFAULT true, p_email boolean DEFAULT false)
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
    update booking.invoices set dispatch_channel = 'einvoice' where id = p_id;
    perform booking._invoice_queue_dispatch(p_id);
  end if;
  -- booking_411: Procountor-livessä veloituslaskun sähköpostilähetys menee Procountorin EMAIL-kanavalle (ei omaa PDF-sähköpostia).
  -- booking_413 (KOO-48): sama myös hyvityslaskulle.
  if v_mail and i.kind in ('debit', 'credit') and booking._invoice_procountor_live() then
    v_email := nullif(i.customer_snapshot ->> 'email', '');
    if v_email is null or not booking._valid_email(v_email) then perform booking._err('invalid_email', 'Asiakkaalla ei ole sähköpostia'); end if;
    if i.dispatch_status in ('sent', 'sending', 'queued') then
      perform booking._err('already_sent', 'Lasku on jo jonossa tai lähetetty Procountoriin');
    end if;
    if i.dispatch_status = 'none' and booking._invoice_pdf_mailed(p_id) then
      perform booking._err('already_sent_pdf', 'Lasku on jo lähetetty PDF-sähköpostina ennen Procountor-käyttöönottoa. Sitä ei lähetetä Procountorin kautta, jotta asiakas ei saa tuplalaskua.');
    end if;
    if i.kind = 'debit' and i.due_date <= (now() at time zone 'Europe/Helsinki')::date then
      perform booking._err('due_date_too_close', 'Eräpäivän pitää olla lähetyspäivän jälkeen (Procountor hylkää laskun)');
    end if;
    update booking.invoices set dispatch_channel = 'email' where id = p_id;
    perform booking._invoice_queue_dispatch(p_id);
    v_mail := false;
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
end $function$;

create or replace FUNCTION booking.orders_invoice_draft_trg()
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
            update booking.invoices set dispatch_channel = 'einvoice' where id = v_inv; -- booking_411
            perform booking._invoice_queue_dispatch(v_inv);
          elsif v_live and (v_method = 'einvoice'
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
end $function$;


-- booking_411: verkkolaskun automaattilähetys kirjaa kanavan.
-- (orders_invoice_draft_trg: einvoice-haara merkitsee dispatch_channel = 'einvoice')

-- Turvaverkko tuplalähetystä vastaan: jos veloituslasku on Procountor-livessä jonossa, lähetyksessä tai lähetetty Procountoriin,
-- siihen liittyvä odottava oma PDF-sähköposti ohitetaan lähetyshetkellä.
create or replace function booking.email_outbox_invoice_pdf_guard_trg()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_inv bigint;
begin
  if new.kind = 'invoice_pdf' and new.status in ('pending', 'failed') and booking._invoice_procountor_live() then
    v_inv := nullif(new.payload ->> 'invoice_id', '')::bigint;
    if v_inv is not null and exists (select 1 from booking.invoices i where i.id = v_inv and i.kind = 'debit'
                                      and i.dispatch_status in ('queued', 'sending', 'sent')) then
      new.status := 'skipped';
      new.last_error := 'booking_411: lasku välitetään Procountorin kautta, oma PDF-sähköposti ohitettu';
    end if;
  end if;
  return new;
end $$;
revoke all on function booking.email_outbox_invoice_pdf_guard_trg() from public, anon, authenticated;
drop trigger if exists email_outbox_invoice_pdf_guard on booking.email_outbox;
create trigger email_outbox_invoice_pdf_guard before insert or update of status on booking.email_outbox
  for each row execute function booking.email_outbox_invoice_pdf_guard_trg();

-- ---------- maksusynkronointi Procountor → booking (booking_411) ----------
-- Avoimet veloituslaskut, jotka on lähetetty Procountorin kautta (dispatch_status = sent, provider_ref = Procountorin laskun id).
create or replace function booking.invoice_procountor_payment_candidates(p_limit integer default 100)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if booking._jwt_role() in ('anon', 'authenticated') then
    perform booking._err('forbidden', 'Vain palvelu');
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'provider_ref', x.provider_ref, 'invoice_no', x.invoice_no,
                                                       'reference_no', x.reference_no, 'total_gross', x.total_gross) order by x.id)
    from (select i.id, i.provider_ref, i.invoice_no, i.reference_no, i.total_gross
            from booking.invoices i
           where i.kind = 'debit' and i.status in ('sent', 'overdue')
             and i.dispatch_status = 'sent' and i.provider_ref ~ '^[0-9]{1,12}$'
           order by i.id limit greatest(least(coalesce(p_limit, 100), 200), 1)) x), '[]'::jsonb);
end $$;

-- Merkitsee laskun maksetuksi, kun Procountor kertoo sen maksetuksi (PAID / MARKED_PAID). Idempotentti.
-- Sama kirjaus kuin hallinnan admin_mark_invoice_paid (booking_224): lasku paid, tilauksen odottava laskumaksu paid,
-- tilauksen maksutila päivitetään. Laskumaksu ei tee kuittia (payments_paid_trg ohittaa method = 'invoice').
create or replace function booking.invoice_procountor_mark_paid(p_id bigint, p_provider_ref text, p_paid_date date default null,
                                                               p_procountor_status text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare i booking.invoices; n int := 0; v_paid_at timestamptz;
begin
  if booking._jwt_role() in ('anon', 'authenticated') then
    perform booking._err('forbidden', 'Vain palvelu');
  end if;
  select * into i from booking.invoices where id = p_id for update;
  if not found then return jsonb_build_object('ok', false, 'result', 'not_found'); end if;
  if i.kind <> 'debit' then return jsonb_build_object('ok', false, 'result', 'credit_invoice'); end if;
  if i.dispatch_status <> 'sent' or i.provider_ref is distinct from nullif(btrim(coalesce(p_provider_ref, '')), '') then
    return jsonb_build_object('ok', false, 'result', 'provider_ref_mismatch');
  end if;
  if i.status = 'paid' then return jsonb_build_object('ok', true, 'result', 'already_paid'); end if;
  if i.status not in ('sent', 'overdue') then return jsonb_build_object('ok', false, 'result', 'status_' || i.status); end if;
  v_paid_at := case when p_paid_date is null then now()
                    else least(now(), (p_paid_date::timestamp + interval '12 hours') at time zone 'Europe/Helsinki') end;
  update booking.invoices set status = 'paid', paid_at = v_paid_at where id = p_id;
  if i.order_id is not null then
    update booking.payments set status = 'paid', paid_at = v_paid_at,
           note = left(concat_ws(' | ', note, 'Lasku maksettu Procountorin mukaan. Myynti on laskussa, ei kassakuitissa.'), 500)
     where order_id = i.order_id and method = 'invoice' and status = 'pending';
    get diagnostics n = row_count;
    perform booking._refresh_order_payment(i.order_id);
  end if;
  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, new_data)
  values (null, 'service_role', 'invoices', p_id::text, 'INVOICE_MARK_PAID_PROCOUNTOR',
          jsonb_build_object('invoice_no', i.invoice_no, 'provider_ref', i.provider_ref, 'procountor_status', p_procountor_status,
                             'paid_at', v_paid_at, 'payments_updated', n, 'receipt', false));
  return jsonb_build_object('ok', true, 'result', 'paid', 'payments_updated', n);
end $$;

revoke all on function booking.invoice_procountor_payment_candidates(integer) from public, anon, authenticated;
revoke all on function booking.invoice_procountor_mark_paid(bigint, text, date, text) from public, anon, authenticated;
grant execute on function booking.invoice_procountor_payment_candidates(integer) to service_role;
grant execute on function booking.invoice_procountor_mark_paid(bigint, text, date, text) to service_role;

-- Palautus (booking_411:n admin_send_invoice): aja booking_411-migraation admin_send_invoice-määrittely uudelleen.
