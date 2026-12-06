-- booking_386 ROLLBACK: palauttaa korvatut funktiot tarkalleen lähtötilaan (DEV = PROD 6.12.2026 ennen 386:ta) ja poistaa uudet.
-- Ei koske dataan paitsi: asetukset customer_auto_cancel_enabled / customer_cancel_late_notify poistetaan. Ilmoitusten siivousta (resolved) ei peruta.
-- Automaattisesti tehtyjä peruutuksia/hyvityksiä EI peruta (ne ovat oikeita kirjauksia).

CREATE OR REPLACE FUNCTION booking.public_request_cancel(p_token uuid, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare o booking.orders; v_id bigint; v_at timestamptz; v_reason text := nullif(btrim(coalesce(p_reason, '')), ''); v_first timestamptz; v_bal jsonb;
  v_hours integer := coalesce((booking._setting('customer_change_hours_before', '48'::jsonb) #>> '{}')::int, 48);   -- booking_149
begin
  if p_token is null then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  if not booking._order_rl('req', p_token, (booking._setting('rl_order_req_per_10min', '6'::jsonb) #>> '{}')::int * 2, (booking._setting('rl_order_req_per_10min', '6'::jsonb) #>> '{}')::int) then
    return jsonb_build_object('ok', false, 'code', 'rate_limited', 'message', 'Liian monta yritystä, yritä hetken kuluttua uudelleen');
  end if;
  if v_reason is not null and char_length(v_reason) > 1000 then return booking._order_err('invalid_reason', 'Syy on liian pitkä (enintään 1000 merkkiä)'); end if;
  select * into o from booking.orders where public_token = p_token for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  select min(r.starts_at) into v_first from booking.reservations r where r.order_id = o.id and booking._res_active(r.status, r.hold_expires_at) and r.ends_at > now();
  if o.external_source is not null or o.status <> 'confirmed' or v_first is null then
    return booking._order_err('order_closed', 'Tilausta ei voi enää peruuttaa verkossa – ota yhteyttä sähköpostitse');
  end if;
  if exists (select 1 from booking.order_requests q where q.order_id = o.id and q.kind = 'cancel' and q.status = 'open') then
    return booking._order_err('request_exists', 'Peruutuspyyntö on jo lähetetty ja odottaa käsittelyä');
  end if;
  -- booking_149: alle customer_change_hours_before (oletus 48) tuntia ennen vuoron alkua asiakas ei voi enää perua eikä pyytää hyvitystä itse.
  if booking._customer_cancel_deadline(o.id) < now() then
    return booking._order_err('cancel_too_late', format('Peruutus ei ole enää mahdollinen, koska vuoron alkuun on alle %s tuntia. Ota yhteyttä puhelimitse: 010 299 2866.', v_hours));
  end if;
  insert into booking.order_requests(order_id, kind, reason) values (o.id, 'cancel', v_reason) returning id, created_at into v_id, v_at;
  v_bal := booking._order_balance(o.id);
  perform booking._notify_staff('cancel_request', v_id, jsonb_build_object('request_id', v_id, 'order_id', o.id, 'order_no', o.order_no, 'first_start', v_first, 'total', o.total_gross, 'paid', v_bal -> 'net_paid', 'has_reason', v_reason is not null));
  perform booking._enqueue_email('cancel_request_ack', o.id, null, null, 'cancel_ack:' || v_id);
  return jsonb_build_object('ok', true, 'request', jsonb_build_object('id', v_id, 'status', 'open', 'created_at', v_at));
end $function$;

CREATE OR REPLACE FUNCTION booking.public_cancel_booking(p_token uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare o booking.orders; n int;
  v_hours integer := coalesce((booking._setting('customer_change_hours_before', '48'::jsonb) #>> '{}')::int, 48);
begin
  select * into o from booking.orders where public_token = p_token;
  if not found then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  if booking._order_invoice_locked(o.id) then
    return jsonb_build_object('ok', false, 'code', 'order_invoiced', 'message', 'Tilaus on laskutettu – peruutus tehdään henkilökunnan kautta');
  end if;
  -- booking_54: MobilePay-maksu kesken => ei peruuteta (raha menisi hukkaan); asiakas odottaa maksun lopputulosta
  if o.status = 'pending' and booking._order_mp_inflight(o.id) then
    return jsonb_build_object('ok', false, 'code', 'payment_in_progress', 'message', 'Maksu on kesken – odota hetki ja yritä uudelleen');
  end if;
  update booking.reservations set status = 'cancelled', cancelled_at = now(), cancel_reason = 'customer_cancelled_pending'
   where order_id = o.id and status = 'pending';
  get diagnostics n = row_count;
  if n = 0 then
    return jsonb_build_object('ok', false, 'code', 'not_cancellable',
      'message', format('Vahvistetun varauksen peruutus tehdään sähköpostitse henkilökunnalle. Varausta voi muuttaa itse viimeistään %s tuntia ennen vuoron alkua.', v_hours));
  end if;
  update booking.orders set status = 'cancelled', cancelled_at = now() where id = o.id and status = 'pending';
  update booking.payments set status = 'cancelled' where order_id = o.id and status = 'pending';
  perform booking._checkout_release_gift_cards(array[o.id]);   -- booking_54: lahjakorttiosamaksut palautetaan kortille
  return jsonb_build_object('ok', true);
end $function$;

CREATE OR REPLACE FUNCTION booking.svc_resolve_order_request(p_request_id bigint, p_resolution text, p_note text, p_actor text DEFAULT 'Asiakaspalvelu'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare q booking.order_requests; v_status text;
begin
  if p_resolution is null or p_resolution not in ('handled', 'rejected') then perform booking._err('invalid_param', 'p_resolution: handled|rejected'); end if;
  if nullif(btrim(coalesce(p_note, '')), '') is null then perform booking._err('invalid_param', 'p_note pakollinen (mitä tehtiin)'); end if;
  if nullif(btrim(coalesce(p_actor, '')), '') is null then perform booking._err('invalid_param', 'p_actor pakollinen'); end if;
  select * into q from booking.order_requests where id = p_request_id for update;
  if not found then perform booking._err('not_found', 'Pyyntöä ei löydy'); end if;
  if q.status <> 'open' then perform booking._err('request_closed', 'Pyyntö on jo käsitelty'); end if;
  v_status := p_resolution;
  update booking.order_requests
     set status = v_status, handled_at = now(),
         note = left(btrim(p_note) || ' [' || btrim(p_actor) || ']', 2000)
   where id = q.id;
  return jsonb_build_object('ok', true, 'request_id', q.id, 'order_id', q.order_id, 'kind', q.kind, 'status', v_status,
    'order_no', (select order_no from booking.orders where id = q.order_id));
end $function$;

CREATE OR REPLACE FUNCTION booking.admin_resolve_order_request(p_request_id bigint, p_action text, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare q booking.order_requests; o booking.orders; r record; v_n int := 0; v_bal jsonb;
begin
  perform booking._require_permission('bookings.manage');
  if p_action is null or p_action not in ('approve', 'reject') then perform booking._err('invalid_param', 'p_action: approve|reject'); end if;
  select * into q from booking.order_requests where id = p_request_id for update;
  if not found then perform booking._err('not_found', 'Pyyntöä ei löydy'); end if;
  if q.status <> 'open' then perform booking._err('request_closed', 'Pyyntö on jo käsitelty'); end if;
  select * into o from booking.orders where id = q.order_id for update;
  if p_action = 'approve' and q.kind = 'cancel' and o.status in ('pending', 'confirmed') then
    for r in select id from booking.reservations where order_id = o.id and status in ('pending', 'confirmed') loop
      perform booking.admin_set_reservation_status(r.id, 'cancelled', 'Asiakkaan peruutuspyyntö #' || q.id);
      v_n := v_n + 1;
    end loop;
    update booking.payments set status = 'cancelled', note = concat_ws(' | ', note, 'tilaus peruttu') where order_id = o.id and status = 'pending' and provider = 'visma_pay';
    perform booking._sync_placeholder(o.id);
  end if;
  update booking.order_requests set status = case when p_action = 'approve' then 'handled' else 'rejected' end, handled_by = auth.uid(), handled_at = now(), note = nullif(btrim(coalesce(p_note, '')), '') where id = q.id;
  v_bal := booking._order_balance(o.id);
  return jsonb_build_object('ok', true, 'status', case when p_action = 'approve' then 'handled' else 'rejected' end, 'cancelled_reservations', v_n,
    'order_status', (select status from booking.orders where id = o.id), 'balance', v_bal,
    'refund_needed', p_action = 'approve' and q.kind = 'cancel' and (v_bal ->> 'net_paid')::numeric > 0 and (select status from booking.orders where id = o.id) = 'cancelled');
end $function$;

CREATE OR REPLACE FUNCTION booking._reservation_cancelled_mail(p_outbox_id bigint)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'reservations', coalesce((select jsonb_agg(jsonb_build_object('product_name', coalesce(it.product_name, p.name), 'product_name_en', p.name_en,
                         'starts_at', r.starts_at, 'ends_at', r.ends_at, 'persons', r.persons, 'option', booking._option_json(r.product_option_id)) order by r.starts_at, r.id)
                       from booking.reservations r left join booking.order_items it on it.id = r.order_item_id left join kb.products p on p.id = r.product_id
                      where r.order_id = e.order_id
                        and r.id in (select x::bigint from jsonb_array_elements_text(coalesce(e.payload -> 'reservation_ids', '[]'::jsonb)) x)), '[]'::jsonb),
    'refunds', coalesce((select jsonb_agg(jsonb_build_object('refund_id', f.id, 'amount', f.amount, 'status', f.status,
                         'kind', case when f.provider_status = 'gift_card_keep' then 'gift_card' else 'money' end,
                         -- kuitti liitteeksi vain valmiille hyvitykselle, jonka kuittia ei ole jo lähetetty erikseen
                         'receipt', case when f.status = 'done' and rc.id is not null and not rc_sent.sent
                                         then jsonb_build_object('receipt_no', rc.receipt_no, 'public_token', rc.public_token, 'total', rc.total_gross) end,
                         'receipt_sent_separately', f.status = 'done' and rc.id is not null and rc_sent.sent) order by f.id)
                       from booking.refunds f
                       left join booking.receipts rc on rc.refund_id = f.id
                       cross join lateral (select exists (select 1 from booking.email_outbox s where s.kind = 'refund_receipt' and s.receipt_id = rc.id
                                                            and s.status in ('sent', 'sending')) as sent) rc_sent
                      where f.order_id = e.order_id
                        and f.id in (select x::bigint from jsonb_array_elements_text(coalesce(e.payload -> 'refund_ids', '[]'::jsonb)) x)), '[]'::jsonb),
    'gift_card', coalesce((select jsonb_agg(jsonb_build_object('action', g ->> 'action', 'amount', (g ->> 'amount')::numeric,
                           'valid_to', gc.valid_to, 'code_last4', right(gc.code, 4)) order by (g ->> 'payment_id')::bigint)
                         from jsonb_array_elements(coalesce(e.payload -> 'gift_card', '[]'::jsonb)) g
                         left join booking.payments pay on pay.id = (g ->> 'payment_id')::bigint
                         left join booking.gift_cards gc on gc.id = pay.gift_card_id), '[]'::jsonb),
    'order_kept', coalesce((e.payload ->> 'order_kept')::boolean, false))
  from booking.email_outbox e where e.id = p_outbox_id
$function$;

CREATE OR REPLACE FUNCTION booking.refunds_stuck_sweep()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_req int := greatest(coalesce((booking._setting('refund_stuck_requested_hours', '24'::jsonb) #>> '{}')::int, 24), 1);
  v_cust int := greatest(coalesce((booking._setting('refund_stuck_customer_hours', '2'::jsonb) #>> '{}')::int, 2), 1);
  v_proc int := greatest(coalesce((booking._setting('refund_stuck_processing_hours', '48'::jsonb) #>> '{}')::int, 48), 1);
  r record; v_open int := 0; v_new int := 0; v_n int; v_resolved int := 0; v_msg text; v_amt text; v_age numeric;
begin
  if booking._jwt_role() in ('anon', 'authenticated') then perform booking._err('forbidden', 'Vain palvelu'); end if;
  for r in
    select f.id, f.order_id, o.order_no, f.amount, f.provider, f.status, f.provider_status, f.reason, f.created_at, f.updated_at,
           (f.created_by is null and f.reason = 'customer_reduce') as customer_initiated, p.method,
           floor(extract(epoch from f.updated_at))::bigint as since_epoch
      from booking.refunds f
      join booking.orders o on o.id = f.order_id
      join booking.payments p on p.id = f.payment_id
     where o.external_source is null and o.johku_order_no is null and o.source_channel is distinct from 'johku_import' and p.external_source is null
       and ((f.status = 'requested'
             and f.updated_at < now() - make_interval(hours => case when f.created_by is null and f.reason = 'customer_reduce' then v_cust else v_req end))
         or (f.status = 'processing' and f.updated_at < now() - make_interval(hours => v_proc))
         or f.status = 'failed')
     order by f.id
  loop
    v_open := v_open + 1;
    v_amt := replace(to_char(r.amount, 'FM999999990.00'), '.', ',') || ' €';
    v_age := round(extract(epoch from (now() - r.updated_at)) / 3600.0, 1);
    v_msg := format('Hyvitys #%s (tilaus %s, %s, %s) ', r.id, r.order_no, v_amt, r.provider)
      || case r.status
           when 'requested' then format('on odottanut lähetystä maksupalveluun %s h (tila requested).', replace(v_age::text, '.', ','))
           when 'processing' then format('on ollut maksupalvelussa vahvistamatta %s h (tila processing%s).', replace(v_age::text, '.', ','), coalesce(', ' || r.provider_status, ''))
           else 'epäonnistui (tila failed): rahaa ei ole palautettu.' end
      || case when r.customer_initiated then ' Asiakkaan oma pienennys: asiakkaalle on kerrottu, että hyvitys on käsittelyssä.' else '' end
      || ' Avaa hallinta → Hyvitykset ja yritä uudelleen tai kirjaa käsin tehty hyvitys. Asiakkaalle ei ole lähetetty mitään tästä hälytyksestä.';
    insert into booking.notifications_outbox(topic, target, ref_table, ref_id, dedupe_key, payload)
    values ('refund_stuck', 'tapio', 'refunds', r.id, format('refund_stuck:%s:%s:%s', r.id, r.status, r.since_epoch),
            jsonb_build_object('refund_id', r.id, 'order_id', r.order_id, 'order_no', r.order_no, 'amount', r.amount, 'provider', r.provider,
                               'method', r.method, 'refund_status', r.status, 'provider_status', r.provider_status, 'reason', r.reason,
                               'customer_initiated', r.customer_initiated, 'since', r.updated_at, 'since_epoch', r.since_epoch,
                               'age_hours', v_age, 'created_at', r.created_at, 'message', v_msg))
    on conflict (dedupe_key) do nothing;
    get diagnostics v_n = row_count;
    v_new := v_new + v_n;
  end loop;
  -- hyvitys eteni (tila tai tilan alkuhetki muuttui): avoin hälytys merkitään ratkaistuksi
  update booking.notifications_outbox n
     set status = 'resolved', resolved_at = now(), resolved_reason = 'refund_' || f.status
    from booking.refunds f
   where n.topic = 'refund_stuck' and n.ref_table = 'refunds' and n.ref_id = f.id and n.status in ('new', 'acked')
     and (f.status is distinct from n.payload ->> 'refund_status'
          or floor(extract(epoch from f.updated_at))::bigint is distinct from (n.payload ->> 'since_epoch')::bigint);
  get diagnostics v_resolved = row_count;
  return jsonb_build_object('ok', true, 'open_stuck', v_open, 'alerts_queued', v_new, 'alerts_resolved', v_resolved,
                            'thresholds_hours', jsonb_build_object('requested', v_req, 'customer_requested', v_cust, 'processing', v_proc));
end $function$;

drop function if exists booking.public_cancel_preview(uuid);
drop function if exists booking.svc_list_open_order_requests(text, integer, boolean);
drop function if exists booking.svc_resolve_notification(bigint, text, text);
drop function if exists booking._customer_auto_cancel(bigint, text);
drop function if exists booking._auto_cancel_eval(bigint);
drop function if exists booking._auto_cancel_partner_credit(bigint, uuid);
drop function if exists booking._auto_cancel_partner_credit_available();
drop function if exists booking._log_cancel_too_late(bigint, text, text);
delete from booking.settings where key in ('customer_auto_cancel_enabled', 'customer_cancel_late_notify');
-- tarkistus: korvatut funktiot lähtötilassa
do $chk$
declare r record; v_bad text := '';
begin
  for r in select * from (values
      ('booking.public_request_cancel(uuid,text)', '99139f708a2733dba1373759686f630c'),
      ('booking.public_cancel_booking(uuid)', 'e945c67903c5091e418131c16e667c04'),
      ('booking.svc_resolve_order_request(bigint,text,text,text)', '7629501c4fe4641a2e6ef14313b4367c'),
      ('booking.admin_resolve_order_request(bigint,text,text)', 'c49adfddf74f2705e95afb34be8df932'),
      ('booking._reservation_cancelled_mail(bigint)', '4a944f66279e4c82b3c4aa03707ad3da'),
      ('booking.refunds_stuck_sweep()', '99e243fb8152d476330a41439b4d925c')) as t(sig, md5) loop
    if md5(pg_get_functiondef(to_regprocedure(r.sig))) <> r.md5 then v_bad := v_bad || ' ' || r.sig; end if;
  end loop;
  if v_bad <> '' then raise exception 'booking_386 rollback: md5 ei täsmää:%', v_bad; end if;
end $chk$;
