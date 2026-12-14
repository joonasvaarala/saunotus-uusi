-- booking_400 (Joonas 11.12.2026): laskutuksen korjaukset
--  1) Hyvityslasku (kind = 'credit') ei koskaan muutu tilaan overdue:
--     admin_list_invoices merkitsee erääntyneiksi vain veloituslaskut, invoices_lock_trg estää credit → overdue,
--     ja jo virheellisesti erääntyneet hyvityslaskut palautetaan tilaan sent (ainoa sallittu overdue → sent -siirtymä).
--  2) admin_send_invoice: kun Procountor-verkkolaskutus ei ole käytössä (invoice_dispatch_mode <> 'live'),
--     "Lähetä verkkolasku" lähettää laskun PDF:nä sähköpostilla eikä jää dry_run-tilaan.
--  3) orders_invoice_draft_trg: laskutustilauksen luonnoslasku numeroidaan ja lähtee automaattisesti PDF-laskuna
--     myös hallinnan / muiden kanavien tilauksista, kun laskutapa on pdf tai verkkolaskutus ei ole käytössä.
--     Koskee vain jatkossa laskutetuiksi muuttuvia tilauksia; vanhat luonnokset eivät lähde.

create or replace function booking.admin_list_invoices(p_search text default null::text, p_status text default null::text, p_kind text default null::text, p_from date default null::date, p_to date default null::date, p_limit integer default 50, p_offset integer default 0)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_s text := nullif(btrim(coalesce(p_search, '')), '');
  v_like text; v_lim int := coalesce(p_limit, 50); v_off int := greatest(coalesce(p_offset, 0), 0);
  v_total int; v_rows jsonb;
begin
  perform booking._require_permission('invoices.manage');
  if v_lim < 1 or v_lim > 200 then perform booking._err('invalid_param', 'p_limit 1–200'); end if;
  if p_status is not null and p_status not in ('draft','sent','paid','overdue','credited','voided') then
    perform booking._err('invalid_param', 'p_status'); end if;
  if p_kind is not null and p_kind not in ('debit','credit') then perform booking._err('invalid_param', 'p_kind'); end if;
  -- booking_400: vain veloituslasku voi erääntyä; hyvityslasku pysyy tilassa sent
  update booking.invoices set status = 'overdue'
   where status = 'sent' and kind = 'debit' and due_date < (now() at time zone 'Europe/Helsinki')::date;
  if v_s is not null then v_like := '%' || replace(replace(replace(v_s, '\', '\\'), '%', '\%'), '_', '\_') || '%'; end if;
  with base as (
    select i.id
      from booking.invoices i
      join booking.invoice_customers c on c.id = i.customer_id
     where (p_status is null or i.status = p_status)
       and (p_kind is null or i.kind = p_kind)
       and (p_from is null or i.invoice_date >= p_from)
       and (p_to is null or i.invoice_date <= p_to)
       and (v_s is null or i.invoice_no ilike v_like or c.company_name ilike v_like or c.business_id ilike v_like
            or c.email ilike v_like or i.reference_no ilike v_like or i.buyer_reference ilike v_like)
  )
  select (select count(*) from base),
         coalesce((select jsonb_agg(booking._invoice_row(b.id) order by b.id desc)
            from (select id from base order by id desc offset v_off limit v_lim) b), '[]'::jsonb)
    into v_total, v_rows;
  return jsonb_build_object('total', v_total, 'rows', v_rows);
end $function$;

create or replace function booking.invoices_lock_trg()
 returns trigger
 language plpgsql
 set search_path to ''
as $function$
declare v_priv boolean := false;
begin
  if tg_op = 'DELETE' then
    perform booking._err('invoice_locked', 'Laskua ei poisteta. Mitätöi luonnos tai tee hyvityslasku.');
  end if;
  if old.status <> 'draft' then
    -- booking_157: tietosuoja-ajo saa tyhjentää asiakastiedot (customer_snapshot → {"anonymized": true}, notes, buyer_reference)
    -- vain päättyneeltä laskulta, jonka 6 v säilytysaika on päättynyt.
    if coalesce(current_setting('booking.privacy_retention', true), '') = 'on' and old.status in ('paid', 'credited', 'voided') then
      v_priv := booking._privacy_acct_due(greatest(old.invoice_date, (old.paid_at at time zone 'Europe/Helsinki')::date,
                                                   (old.voided_at at time zone 'Europe/Helsinki')::date, (old.sent_at at time zone 'Europe/Helsinki')::date))
                -- booking_160: yrityksen nimi ja Y-/ALV-tunnus säilyvät (booking._privacy_invoice_snapshot)
                and new.customer_snapshot = booking._privacy_invoice_snapshot(old.customer_snapshot) and new.notes is null and new.buyer_reference is null;
    end if;
    if new.customer_id is distinct from old.customer_id
       or new.order_id is distinct from old.order_id
       or new.credit_of_id is distinct from old.credit_of_id
       or new.kind is distinct from old.kind
       or new.invoice_date is distinct from old.invoice_date
       or new.due_date is distinct from old.due_date
       or new.reference_no is distinct from old.reference_no
       or (not v_priv and new.buyer_reference is distinct from old.buyer_reference)
       or new.currency is distinct from old.currency
       or (not v_priv and new.notes is distinct from old.notes)
       or new.locale is distinct from old.locale
       or new.seller_snapshot is distinct from old.seller_snapshot
       or (not v_priv and new.customer_snapshot is distinct from old.customer_snapshot)
       or new.total_net is distinct from old.total_net
       or new.total_vat is distinct from old.total_vat
       or new.total_gross is distinct from old.total_gross
       or new.vat_breakdown is distinct from old.vat_breakdown
       or new.series is distinct from old.series
       or new.seq is distinct from old.seq
       or new.invoice_no is distinct from old.invoice_no
       or new.public_token is distinct from old.public_token
       or new.created_by is distinct from old.created_by
    then
      perform booking._err('invoice_locked', 'Lähetettyä laskua ei voi muokata. Tee hyvityslasku.');
    end if;
    -- booking_400: hyvityslasku ei erääny (credit → overdue estetty); virheellisesti erääntynyt hyvityslasku saa palata tilaan sent.
    if new.status is distinct from old.status and not (
         (old.status = 'sent' and new.status in ('paid', 'overdue', 'credited') and not (old.kind = 'credit' and new.status = 'overdue'))
         or (old.status = 'overdue' and new.status in ('paid', 'credited'))
         or (old.status = 'overdue' and old.kind = 'credit' and new.status = 'sent')
         or (old.status = 'paid' and new.status = 'credited'))
    then
      perform booking._err('invalid_status', 'Laskun tilasiirtymä ei ole sallittu');
    end if;
  elsif new.status is distinct from old.status and new.status not in ('sent', 'voided') then
    perform booking._err('invalid_status', 'Luonnos voidaan lähettää tai mitätöidä');
  end if;
  return new;
end $function$;

create or replace function booking.admin_send_invoice(p_id bigint, p_einvoice boolean default true, p_email boolean default false)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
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
end $function$;

create or replace function booking.orders_invoice_draft_trg()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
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
end $function$;

-- Virheellisesti erääntyneet hyvityslaskut takaisin tilaan sent (hyvityslaskun lopullinen tila; sitä ei merkitä maksetuksi).
update booking.invoices set status = 'sent' where kind = 'credit' and status = 'overdue';
