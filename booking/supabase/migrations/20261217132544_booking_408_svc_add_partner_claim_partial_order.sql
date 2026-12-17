-- booking_408_svc_add_partner_claim_partial_order (BOT-67)
-- Toinen (tai useampi) kumppanilahjakortti osittain maksetulle tilaukselle, jolla on avoin erotusmaksulinkki.
-- Esim. tilaus 15682: 58 €, ensimmäinen Elämyslahjat-kortti 25 € lunastettu (pyyntö #248, maksu 1624 paid),
--   avoin 33 €:n erotuslinkki (maksu 1625 pending). Toinen 25 €:n arvokortti -> vanha 33 €:n linkki perutaan,
--   uusi 8 €:n erotuslinkki luodaan.
-- Kirjaus kuten svc_add_partner_claim_paid_order (claim suoraan lunastettuna + kumppanimaksu pending -> rivit -> paid).
-- Vanhan linkin peruutus: status cancelled (payments_reminder_stop_trg ohittaa odottavat muistutukset);
--   lisäksi odottavat/epäonnistuneet payment_link- ja payment_link_reminder-viestit merkitään skipped.
-- Uusi erotuslinkki: booking._create_link_payment (sama kuin _vc_redeem ja svc_create_payment_link),
--   kirjaus booking.vc_difference_payments. Asiakkaalle lähtee erotusviesti (payment_link, variant voucher_difference)
--   vain p_notify_customer = true.
-- Kortti saa kattaa avoimen summan kokonaan (erotus 0): silloin uutta linkkiä ei luoda ja tilaus on maksettu.
-- Ylimaksu (kortti > avoin summa) ja jo käytetty koodi hylätään.

create or replace function booking.svc_add_partner_claim_partial_order(
  p_order_no bigint,
  p_code text,
  p_source text,
  p_value numeric,
  p_note text,
  p_actor text,
  p_value_card boolean default false,
  p_partner_ref text default null,
  p_cancel_payment_id bigint default null,
  p_expires_days integer default null,
  p_notify_customer boolean default false,
  p_idempotency_key text default null,
  p_preview boolean default true
) returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_actor text;
  v_note text;
  v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_preview boolean := coalesce(p_preview, true);
  v_notify boolean := coalesce(p_notify_customer, false);
  v_code text;
  v_src text;
  v_ref text;
  v_card boolean := coalesce(p_value_card, false);
  v_method text;
  o booking.orders;
  cu booking.customers;
  x booking.voucher_claims;
  pc booking.payments;
  v_n int;
  v_req jsonb;
  v_prev jsonb;
  v_paid_net numeric;
  v_open_ref numeric;
  v_open numeric;
  v_diff numeric;
  v_res bigint;
  v_cid bigint;
  v_pid bigint;
  v_left numeric;
  v_use numeric;
  it record;
  v_big record;
  v_ts text := to_char(now() at time zone booking._tz(), 'YYYY-MM-DD HH24:MI');
  v_label text;
  v_skipped jsonb := '[]'::jsonb;
  v_old_mails jsonb;
  v_pend_mails bigint[];
  v_link jsonb;
  v_new_pid bigint;
  v_mail boolean := false;
  v_mail_status text;
  v_base text;
  v_paid_after numeric;
  v_rc record;
  v_out jsonb;
begin
  -- syötteet
  v_actor := booking._svc_bot_args(p_note, p_actor);
  v_note := btrim(p_note);
  if char_length(v_note) > 700 then perform booking._err('invalid_note', 'Muistiinpano enintään 700 merkkiä'); end if;
  if p_order_no is null then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  if v_key is not null and (char_length(v_key) > 100 or v_key !~ '^[A-Za-z0-9_.:-]+$') then
    perform booking._err('invalid_param', 'Idempotenssiavain: enintään 100 merkkiä (A-Z, a-z, 0-9, _ . : -)');
  end if;
  if not v_preview and v_key is null then
    perform booking._err('key_required', 'Anna idempotenssiavain (p_idempotency_key), kun p_preview = false');
  end if;
  if p_expires_days is not null and (p_expires_days < 1 or p_expires_days > 60) then
    perform booking._err('invalid_param', 'Linkin voimassaolo 1–60 päivää (tyhjä = ei takarajaa)');
  end if;
  v_code := booking.gift_code_norm(p_code);
  if v_code !~ '^[A-Z0-9]{6,24}$' then perform booking._err('invalid_code', 'Koodin muoto ei kelpaa'); end if;
  v_src := lower(btrim(coalesce(p_source, '')));
  if v_src not in ('elamyslahjat', 'kokemuskauppa', 'offerilla') then
    perform booking._err('invalid_source', 'source on elamyslahjat, kokemuskauppa tai offerilla');
  end if;
  if p_value is null or p_value <= 0 or p_value > 10000 or p_value <> round(p_value, 2) then
    perform booking._err('invalid_amount', 'Kortin arvon pitää olla yli 0 € (enintään 10000 €, enintään 2 desimaalia)');
  end if;
  v_ref := left(coalesce(nullif(btrim(coalesce(p_partner_ref, '')), ''), v_code), 200);
  v_method := booking._vc_method(v_src);

  -- tilaus
  select * into o from booking.orders where order_no = p_order_no for update;
  if not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;

  -- idempotenssi (ennen tilatarkistusta: ensimmäisen ajon jälkeen maksutila voi olla jo muuttunut)
  v_req := jsonb_build_object('code', v_code, 'source', v_src, 'value', p_value, 'value_card', v_card, 'partner_ref', v_ref,
                              'cancel_payment_id', p_cancel_payment_id, 'expires_days', p_expires_days, 'notify_customer', v_notify);
  if v_key is not null and not v_preview then
    v_prev := o.external_meta -> 'pc_partial_keys' -> v_key;
    if v_prev is not null then
      if v_prev -> 'req' is not distinct from v_req then
        return (v_prev - 'req') || jsonb_build_object('ok', true, 'idempotent', true, 'preview', false);
      end if;
      perform booking._err('idempotency_conflict', 'Idempotenssiavain on jo käytetty eri parametreilla');
    end if;
  end if;

  if o.status not in ('confirmed', 'completed') or o.payment_status is distinct from 'partially_paid' then
    perform booking._err('invalid_order_state',
      format('Tilaus ei ole osittain maksettu (tila %s, maksutila %s). Maksetulle tilaukselle käytä svc_add_partner_claim_paid_order, maksamattomalle svc_add_partner_claims', o.status, o.payment_status));
  end if;
  if o.external_source is not null then perform booking._err('external_order', 'Tuontitilausta ei muuteta'); end if;
  if booking._order_invoice_locked(o.id) then
    perform booking._err('order_invoiced', 'Tilaus on laskutettu: rivejä ja maksuja ei voi muuttaa. Tee korjaus hyvityslaskulla.');
  end if;

  -- koodi: ei jo käytössä missään claimissa, ei oma lahjakortti
  select * into x from booking.voucher_claims c
   where (c.code = v_code or upper(coalesce(c.partner_ref, '')) = v_code) and c.status in ('open', 'processing', 'redeemed', 'problem')
   order by c.id limit 1;
  if found then
    perform booking._err('duplicate_code', format('Koodi %s on jo käytössä (pyyntö #%s, %s)%s', booking._vc_mask(v_code), x.id, x.status,
                         case when x.order_id = o.id then ' tällä tilauksella' else ' toisella tilauksella' end));
  end if;
  if exists (select 1 from booking.gift_cards g where g.code = v_code and g.status not in ('cancelled', 'pending_payment')) then
    perform booking._err('use_own_card', 'Koodi ' || booking._vc_mask(v_code) || ' on oma lahjakortti: käytä lahjakortin lunastusta');
  end if;
  if exists (select 1 from booking.voucher_claims c where c.order_id = o.id and c.status in ('open', 'processing', 'problem')) then
    perform booking._err('open_voucher_claims', 'Tilauksella on käsittelemätön lahjakorttipyyntö; selvitä se ensin');
  end if;

  -- avoin summa = hinta - maksetut (netto) - kesken olevat hyvitykset
  select coalesce(sum(p.amount - p.refunded_amount), 0) into v_paid_net
    from booking.payments p where p.order_id = o.id and p.status in ('paid', 'partially_refunded');
  select coalesce(sum(f.amount), 0) into v_open_ref
    from booking.refunds f where f.order_id = o.id and f.status in ('requested', 'processing');
  v_open := round(o.total_gross - v_paid_net + v_open_ref, 2);
  if v_open <= 0.004 then
    perform booking._err('nothing_open', format('Tilauksella ei ole avointa summaa (hinta %s €, maksettu %s €)', o.total_gross, v_paid_net));
  end if;
  if p_value > v_open + 0.004 then
    perform booking._err('overpayment', format('Kortin arvo %s € ylittää tilauksen avoimen summan %s € (ylimaksu %s €); korttia ei kirjata', p_value, v_open, round(p_value - v_open, 2)));
  end if;
  v_diff := round(greatest(v_open - p_value, 0), 2);
  if v_diff > 0 and v_diff < 0.05 then
    perform booking._err('difference_too_small', format('Erotus %s € on liian pieni maksulinkille; kirjaa erotus muulla tavalla', v_diff));
  end if;

  -- peruttava avoin verkkomaksulinkki
  select count(*) into v_n from booking.payments p
   where p.order_id = o.id and p.status = 'pending'
     and (p.provider = 'montonio' or p.provider = 'visma_pay' or (p.provider = 'mobilepay' and p.provider_ref is null));
  if p_cancel_payment_id is not null then
    select * into pc from booking.payments p where p.id = p_cancel_payment_id and p.order_id = o.id for update;
    if not found then perform booking._err('payment_not_found', 'Maksua ' || p_cancel_payment_id || ' ei löydy tältä tilaukselta'); end if;
    if pc.status <> 'pending' or not (pc.provider = 'montonio' or pc.provider = 'visma_pay' or (pc.provider = 'mobilepay' and pc.provider_ref is null)) then
      perform booking._err('payment_not_open_link', 'Maksu ' || pc.id || ' ei ole avoin verkkomaksulinkki (tila ' || pc.status || ', ' || pc.provider || ')');
    end if;
    if v_n > 1 then perform booking._err('multiple_open_links', 'Tilauksella on useita avoimia maksulinkkejä; selvitä ne ensin'); end if;
  else
    if v_n > 1 then perform booking._err('multiple_open_links', 'Tilauksella on useita avoimia maksulinkkejä; anna p_cancel_payment_id'); end if;
    if v_n = 1 then
      select * into pc from booking.payments p
       where p.order_id = o.id and p.status = 'pending'
         and (p.provider = 'montonio' or p.provider = 'visma_pay' or (p.provider = 'mobilepay' and p.provider_ref is null))
       for update;
    end if;
  end if;
  if pc.id is not null and pc.external_source is not null then perform booking._err('external_order', 'Tuontimaksua ei muuteta'); end if;
  -- maksu käynnissä maksupalvelussa: ei peruta, ettei asiakas maksa peruttua linkkiä
  if pc.id is not null and exists (select 1 from booking.payments p where p.id = pc.id
        and (p.provider_ref is not null or coalesce(p.provider_status, '') in ('pending', 'processing', 'initiated', 'authorized'))
        and p.updated_at > now() - interval '30 minutes') then
    perform booking._err('payment_in_progress', 'Maksu ' || pc.id || ' on käynnissä maksupalvelussa; odota tai tarkista tila ennen muutosta');
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'kind', e.kind, 'status', e.status) order by e.id), '[]'::jsonb) into v_old_mails
    from booking.email_outbox e where e.payment_id = pc.id and e.kind in ('payment_link', 'payment_link_reminder');

  select * into cu from booking.customers where id = o.customer_id;
  v_label := coalesce((select pm.label from booking.payment_methods pm where pm.code = v_method), 'Kumppanin lahjakortti (' || booking._vc_source_label(v_src) || ')');
  v_base := rtrim(booking._setting('site_base_url', to_jsonb('https://saunotus.fi'::text)) #>> '{}', '/');

  if v_preview then
    return jsonb_build_object(
      'ok', true, 'preview', true, 'idempotent', false, 'order_no', o.order_no, 'order_id', o.id,
      'total', o.total_gross, 'paid_net_before', v_paid_net, 'open_before', v_open,
      'claim', jsonb_build_object('source', v_src, 'code_masked', booking._vc_mask(v_code), 'partner_ref', v_ref, 'amount', p_value,
                                  'value_card', v_card, 'status', 'redeemed', 'resolved_by', 'bot'),
      'payment', jsonb_build_object('method', v_method, 'label', v_label, 'provider', 'manual', 'amount', p_value, 'status', 'paid'),
      'cancelled_link', case when pc.id is null then null else jsonb_build_object('payment_id', pc.id, 'amount', pc.amount, 'provider', pc.provider,
                                  'status_before', pc.status, 'status_after', 'cancelled', 'emails', v_old_mails,
                                  'emails_to_skip', (select coalesce(jsonb_agg(e.id order by e.id), '[]'::jsonb) from booking.email_outbox e
                                                      where e.payment_id = pc.id and e.kind in ('payment_link', 'payment_link_reminder') and e.status in ('pending', 'failed'))) end,
      'difference', v_diff,
      'new_link', case when v_diff > 0 then jsonb_build_object('amount', v_diff, 'provider', 'montonio', 'status', 'pending',
                                  'expires', case when p_expires_days is null then 'ei takarajaa' else p_expires_days || ' päivää' end) end,
      'notify_customer', v_notify and v_diff > 0,
      'payment_status_before', o.payment_status,
      'payment_status_after', case when v_diff > 0 then 'partially_paid' else 'paid' end,
      'email_queued', false);
  end if;

  -- ===== kirjoitus =====
  select r.id into v_res from booking.reservations r where r.order_id = o.id and r.status in ('pending', 'confirmed') and r.hidden_at is null order by r.starts_at limit 1;

  -- 1) vanha avoin linkki perutaan; odottavat linkki- ja muistutusviestit ohitetaan
  if pc.id is not null then
    select coalesce(array_agg(e.id), '{}'::bigint[]) into v_pend_mails
      from booking.email_outbox e
     where e.payment_id = pc.id and e.kind in ('payment_link', 'payment_link_reminder') and e.status in ('pending', 'failed');
    update booking.payments
       set status = 'cancelled', note = concat_ws(' | ', note, 'peruttu: uusi kumppanikortti kirjattu, erotus päivitetty')
     where id = pc.id and status = 'pending';
    update booking.email_outbox
         set status = 'skipped', last_error = 'payment_cancelled_partner_claim', locked_at = null
       where payment_id = pc.id and kind in ('payment_link', 'payment_link_reminder') and status in ('pending', 'failed')
    ;
    -- mukaan myös muistutukset, jotka payments_reminder_stop_trg ohitti jo peruutuksen yhteydessä
    select coalesce(jsonb_agg(e.id order by e.id), '[]'::jsonb) into v_skipped
      from booking.email_outbox e where e.id = any (v_pend_mails) and e.status = 'skipped';
  end if;

  -- 2) claim suoraan lunastettuna
  begin
    insert into booking.voucher_claims(order_id, reservation_id, order_item_id, code, source, source_suggested, status, customer_name, customer_email, customer_phone, locale,
                                       voucher_value, amount, partner_ref, value_card, needs_review, resolved_at, resolved_by, last_checked_at, notes)
    values (o.id, v_res, null, v_code, v_src, booking._vc_guess(v_code) ->> 'source', 'redeemed', cu.name, cu.email, cu.phone,
            case when o.locale in ('fi', 'en', 'sv') then o.locale else 'fi' end,
            p_value, p_value, v_ref, v_card, false, now(), 'bot', now(),
            v_ts || ' bot: ' || v_actor || ' kirjasi kumppanikortin osittain maksetulle tilaukselle (svc_add_partner_claim_partial_order): ' || v_note)
    returning id into v_cid;
  exception when unique_violation then
    perform booking._err('duplicate_code', 'Koodi ' || booking._vc_mask(v_code) || ' on jo käytössä');
  end;

  -- 3) kumppanimaksu kuten svc_add_partner_claim_paid_order: pending -> rivit -> paid
  insert into booking.payments(order_id, method, provider, status, amount, note, created_by)
  values (o.id, v_method, 'manual', 'pending', p_value,
          concat_ws(' | ', v_label || ' ' || booking._vc_mask(v_code), 'pyyntö #' || v_cid, v_ref, 'kirjattu jälkikäteen osittain maksetulle tilaukselle'), auth.uid())
  returning id into v_pid;

  v_left := p_value;
  for it in select i.id, i.product_name, i.kind, i.quantity, i.line_total_gross, i.vat_rate
              from booking.order_items i where i.order_id = o.id and i.line_total_gross > 0 order by i.id loop
    exit when v_left <= 0.004;
    v_use := least(it.line_total_gross, v_left);
    insert into booking.payment_lines(payment_id, order_item_id, description, kind, quantity, amount_gross, vat_rate)
    values (v_pid, it.id, it.product_name, it.kind, case when v_use = it.line_total_gross then it.quantity else 1 end, v_use, it.vat_rate);
    v_left := v_left - v_use;
  end loop;
  if v_left > 0.004 then
    select i.vat_rate into v_big from booking.order_items i where i.order_id = o.id order by i.line_total_gross desc, i.id limit 1;
    insert into booking.payment_lines(payment_id, order_item_id, description, kind, quantity, amount_gross, vat_rate)
    values (v_pid, null, 'Maksu', 'other', 1, v_left, coalesce(v_big.vat_rate, 25.5));
  end if;
  update booking.payments set status = 'paid', paid_at = now() where id = v_pid;
  perform booking._sync_placeholder(o.id);
  perform booking._refresh_order_payment(o.id);
  update booking.voucher_claims set payment_id = v_pid where id = v_cid;

  -- 4) uusi erotuslinkki samalla mekanismilla kuin _vc_redeem
  if v_diff > 0 then
    v_link := booking._create_link_payment(o.id, p_expires_days, 'Kumppanilahjakortin erotus, pyyntö #' || v_cid);
    v_new_pid := (v_link ->> 'payment_id')::bigint;
    if abs((v_link ->> 'amount')::numeric - v_diff) > 0.004 then
      perform booking._err('difference_mismatch', format('Uuden linkin summa %s € ei vastaa erotusta %s €; muutos peruttu', v_link ->> 'amount', v_diff));
    end if;
    insert into booking.vc_difference_payments(order_id, claim_id, payment_id) values (o.id, v_cid, v_new_pid) on conflict (payment_id) do nothing;
    if v_notify then
      v_mail := booking._enqueue_email('payment_link', o.id, null, v_new_pid, 'payment_link:voucher_difference:' || v_cid || ':' || v_new_pid,
                  jsonb_build_object('variant', 'voucher_difference', 'claim_id', v_cid, 'voucher_value', p_value, 'difference', v_diff,
                                     'total', p_value + v_diff, 'value_card', v_card));
      select e.status into v_mail_status from booking.email_outbox e where e.dedupe_key = 'payment_link:voucher_difference:' || v_cid || ':' || v_new_pid;
    end if;
  end if;

  -- varmistukset
  select * into o from booking.orders where id = o.id;
  select coalesce(sum(p.amount - p.refunded_amount), 0) into v_paid_after from booking.payments p where p.order_id = o.id and p.status in ('paid', 'partially_refunded');
  if abs(v_paid_after - (v_paid_net + p_value)) > 0.004 then
    perform booking._err('paid_mismatch', format('Maksettu summa olisi %s € (odotettu %s €); muutos peruttu', v_paid_after, v_paid_net + p_value));
  end if;
  if (v_diff > 0 and o.payment_status <> 'partially_paid') or (v_diff = 0 and o.payment_status <> 'paid') then
    perform booking._err('payment_status_changed', 'Tilauksen maksutila olisi ' || o.payment_status || '; muutos peruttu');
  end if;
  if pc.id is not null and (select status from booking.payments where id = pc.id) <> 'cancelled' then
    perform booking._err('old_link_not_cancelled', 'Vanha maksulinkki ei peruuntunut; muutos peruttu');
  end if;
  if exists (select 1 from booking.email_outbox e where e.payment_id = pc.id and e.kind in ('payment_link', 'payment_link_reminder') and e.status in ('pending', 'failed')) then
    perform booking._err('old_email_pending', 'Vanhan linkin viesti on yhä odottamassa; muutos peruttu');
  end if;
  select count(*) into v_n from booking.payments p where p.order_id = o.id and p.status = 'pending'
     and (p.provider = 'montonio' or p.provider = 'visma_pay' or (p.provider = 'mobilepay' and p.provider_ref is null));
  if (v_diff > 0 and v_n <> 1) or (v_diff = 0 and v_n <> 0) then
    perform booking._err('link_count', 'Avoimia maksulinkkejä olisi ' || v_n || '; muutos peruttu');
  end if;
  if not v_notify and exists (select 1 from booking.email_outbox e where e.order_id = o.id and e.status in ('pending', 'failed')
                               and e.created_at >= now() - interval '1 minute' and e.payment_id is distinct from pc.id) then
    perform booking._err('email_queued', 'Toiminto jonotti sähköpostin, vaikka p_notify_customer = false; muutos peruttu');
  end if;

  select * into x from booking.voucher_claims where id = v_cid;
  select r.id, r.receipt_no into v_rc from booking.receipts r where r.payment_id = v_pid order by r.id limit 1;

  perform booking._svc_bot_note(o.id, v_actor,
    'kumppanikortti ' || booking._vc_mask(v_code) || ' (' || v_src || ') ' || p_value || ' € kirjattu osittain maksetulle tilaukselle: claim #' || v_cid || ', maksu #' || v_pid
    || coalesce('; vanha maksulinkki #' || pc.id || ' (' || pc.amount || ' €) peruttu', '')
    || case when v_diff > 0 then '; uusi erotuslinkki #' || v_new_pid || ' (' || v_diff || ' €)' else '; tilaus maksettu kokonaan' end
    || case when v_notify and v_diff > 0 then '; erotusviesti asiakkaalle: ' || coalesce(v_mail_status, 'ei jonossa') else '' end
    || '. Syy: ' || v_note);
  perform booking._svc_bot_audit('SVC_PARTNER_CLAIM_PARTIAL_ORDER', 'orders', o.id::text,
    jsonb_build_object('order_no', o.order_no, 'payment_status', 'partially_paid', 'paid_net', v_paid_net, 'total', o.total_gross,
                       'open_link_payment_id', pc.id, 'open_link_amount', pc.amount),
    jsonb_build_object('order_no', o.order_no, 'by', v_actor, 'note', v_note, 'claim_id', v_cid, 'payment_id', v_pid, 'receipt_id', v_rc.id,
                       'source', v_src, 'code_masked', booking._vc_mask(v_code), 'value', p_value, 'value_card', v_card,
                       'cancelled_payment_id', pc.id, 'skipped_email_ids', v_skipped, 'difference', v_diff, 'new_link_payment_id', v_new_pid,
                       'notify_customer', v_notify, 'email_status', v_mail_status, 'idempotency_key', v_key, 'payment_status', o.payment_status));

  v_out := jsonb_build_object(
    'ok', true, 'preview', false, 'idempotent', false, 'order_no', o.order_no, 'order_id', o.id,
    'total', o.total_gross, 'paid_net_before', v_paid_net, 'paid_net_after', v_paid_after,
    'claim', jsonb_build_object('id', x.id, 'status', x.status, 'source', x.source, 'code_masked', booking._vc_mask(x.code), 'partner_ref', x.partner_ref,
                                'amount', x.amount, 'voucher_value', x.voucher_value, 'value_card', x.value_card, 'payment_id', x.payment_id, 'resolved_by', x.resolved_by),
    'payment', jsonb_build_object('id', v_pid, 'method', v_method, 'amount', p_value, 'status', 'paid', 'receipt_id', v_rc.id, 'receipt_no', v_rc.receipt_no),
    'cancelled_link', case when pc.id is null then null else jsonb_build_object('payment_id', pc.id, 'amount', pc.amount, 'status', 'cancelled', 'skipped_email_ids', v_skipped) end,
    'difference', v_diff,
    'new_link', case when v_new_pid is null then null else booking._link_json(v_new_pid)
                  || jsonb_build_object('payment_url', v_base || (booking._link_json(v_new_pid) ->> 'link_path'), 'online_payment_enabled', booking._montonio_online()) end,
    'notify_customer', v_notify, 'email_queued', v_mail, 'email_status', v_mail_status,
    'payment_status', o.payment_status, 'balance', booking._order_balance(o.id));

  update booking.orders
     set external_meta = coalesce(external_meta, '{}'::jsonb)
           || jsonb_build_object('pc_partial_keys', coalesce(external_meta -> 'pc_partial_keys', '{}'::jsonb)
                || jsonb_build_object(v_key, v_out || jsonb_build_object('req', v_req, 'at', now(), 'by', v_actor)))
   where id = o.id;

  return v_out;
end
$function$;

revoke all on function booking.svc_add_partner_claim_partial_order(bigint, text, text, numeric, text, text, boolean, text, bigint, integer, boolean, text, boolean) from public, anon, authenticated;
grant execute on function booking.svc_add_partner_claim_partial_order(bigint, text, text, numeric, text, text, boolean, text, bigint, integer, boolean, text, boolean) to service_role;

comment on function booking.svc_add_partner_claim_partial_order(bigint, text, text, numeric, text, text, boolean, text, bigint, integer, boolean, text, boolean) is
'booking_408 (BOT-67): kirjaa kumppanilahjakortin (elamyslahjat/kokemuskauppa/offerilla) osittain maksetulle tilaukselle (confirmed/completed, partially_paid). Peruu tilauksen avoimen verkkomaksulinkin (p_cancel_payment_id tai ainoa avoin) ja ohittaa sen odottavat payment_link- ja payment_link_reminder-viestit. Jos erotusta jää, luo uuden erotuslinkin (_create_link_payment, vc_difference_payments); erotusviesti asiakkaalle vain p_notify_customer=true. Kortti saa kattaa avoimen summan kokonaan; ylimaksu ja jo käytetty koodi hylätään. p_preview=true (oletus) ei kirjoita. Oikea ajo vaatii p_idempotency_key. Loki: audit_log SVC_PARTNER_CLAIM_PARTIAL_ORDER + tilauksen sisäinen muistiinpano. Vain service_role.';
