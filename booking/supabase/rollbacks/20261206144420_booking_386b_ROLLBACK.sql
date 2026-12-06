-- booking_386b ROLLBACK: palauttaa booking_386:n alkuperäiset adapteri-, arvio- ja ydinfunktiot. Aja ennen 386:n ROLLBACKia.
drop function if exists booking._auto_cancel_partner_credit(bigint, numeric);
-- 385-adapteri: kumppanikoodin arvon vapautus saldoksi. Sopimus: booking._vc_release_order_credit(p_order_id bigint, p_reason text, p_actor text, p_idem text) returns jsonb
--   -> {ok boolean, total numeric, released: [{claim_id, source, code_masked, amount, valid_to}]}; idempotentti p_idem-avaimella; kutsutaan samassa transaktiossa
--   varausten perumisen jälkeen; virhe = BK001 (koko automaattinen peruutus kumoutuu ja pyyntö menee jonoon).
create or replace function booking._auto_cancel_partner_credit_available()
returns boolean language sql stable security definer set search_path to '' as $f$
  select to_regprocedure('booking._vc_release_order_credit(bigint,text,text,text)') is not null
$f$;

create or replace function booking._auto_cancel_partner_credit(p_order_id bigint, p_action_id uuid)
returns jsonb language plpgsql security definer set search_path to '' as $f$
declare v jsonb;
begin
  if not booking._auto_cancel_partner_credit_available() then
    perform booking._err('partner_credit_unavailable', 'Kumppanikoodin saldomalli (booking_385) ei ole käytössä');
  end if;
  execute 'select booking._vc_release_order_credit($1, $2, $3, $4)' into v
    using p_order_id, 'Asiakkaan peruutus verkossa', 'auto_cancel', 'auto-cancel:' || p_order_id || ':' || p_action_id;
  if v is null or coalesce((v ->> 'ok')::boolean, false) is not true then
    perform booking._err('partner_credit_failed', 'Kumppanikoodin saldon vapautus epäonnistui: ' || coalesce(v ->> 'code', v ->> 'message', 'tuntematon'));
  end if;
  return v;
end $f$;

-- Arvio: voiko tilauksen perua ja hyvittää automaattisesti. Ei kirjoita mitään. Palauttaa suunnitelman (money / gift / partner).
create or replace function booking._auto_cancel_eval(p_order_id bigint)
returns jsonb language plpgsql stable security definer set search_path to '' as $f$
declare
  o booking.orders; r record; p record; v_reason text; v_cap numeric; v_mode text; g booking.gift_cards;
  v_hours int := coalesce((booking._setting('customer_change_hours_before', '48'::jsonb) #>> '{}')::int, 48);
  v_days int := coalesce((booking._setting('customer_reduce_full_refund_days_private', '14'::jsonb) #>> '{}')::int, 14);
  v_money jsonb := '[]'::jsonb; v_gift jsonb := '[]'::jsonb; v_partner jsonb := '[]'::jsonb;
  v_mt numeric := 0; v_gt numeric := 0; v_pt numeric := 0; v_n int := 0;
begin
  select * into o from booking.orders where id = p_order_id;
  if not found then return jsonb_build_object('eligible', false, 'reason', 'not_found'); end if;
  v_reason := case
    when not booking._flag_on('customer_auto_cancel_enabled') then 'disabled'
    when o.external_source is not null or o.johku_order_no is not null or o.source_channel is not distinct from 'johku_import' then 'not_supported'
    when o.status <> 'confirmed' then 'order_closed'
    when booking._order_invoice_locked(o.id) then 'order_invoiced'
    when exists (select 1 from booking.order_items i where i.order_id = o.id and i.kind = 'gift_card') then 'gift_card_sale_order'
    when exists (select 1 from booking.training_participants tp where tp.order_id = o.id) then 'training'
    when booking._order_mp_inflight(o.id) then 'payment_in_progress'
    when exists (select 1 from booking.payments x where x.order_id = o.id and x.status = 'pending' and x.provider <> 'manual') then 'open_payment'
    when exists (select 1 from booking.refunds f where f.order_id = o.id and f.status in ('requested', 'processing')) then 'refund_in_progress'
    when exists (select 1 from booking.voucher_claims v where v.order_id = o.id and v.status in ('processing', 'problem')) then 'voucher_claim_in_progress'
  end;
  if v_reason is not null then return jsonb_build_object('eligible', false, 'reason', v_reason); end if;

  -- varaukset: kaikkien voimassa olevien pitää täyttää oman ehtoluokkansa maksuton peruutus (kb.policies 3/18)
  for r in select x.id, x.starts_at, x.product_id, pc.cancellation_tier as tier
             from booking.reservations x left join booking.product_config pc on pc.product_id = x.product_id
            where x.order_id = o.id and booking._res_active(x.status, x.hold_expires_at) and x.ends_at > now() order by x.id loop
    v_n := v_n + 1;
    v_reason := case
      when r.tier is null then 'not_classified'
      when r.tier not in ('general', 'private_event') then 'not_classified'
      when r.starts_at - make_interval(hours => v_hours) < now() then 'too_late'
      when r.tier = 'private_event' and r.starts_at - make_interval(days => v_days) < now() then 'private_late_fee'
      when booking._customer_move_blocked(r.id) then 'moved_reservation'
    end;
    exit when v_reason is not null;
  end loop;
  if v_reason is null and v_n = 0 then v_reason := 'order_closed'; end if;
  if v_reason is not null then return jsonb_build_object('eligible', false, 'reason', v_reason); end if;

  -- maksut: jokaiselle hyvitettävissä olevalle osuudelle pitää olla automaattinen tapa
  for p in select x.* from booking.payments x where x.order_id = o.id and x.status in ('paid', 'partially_refunded') and x.external_source is null order by x.id loop
    v_cap := round(p.amount - p.refunded_amount, 2);
    continue when v_cap <= 0.004;
    if p.gift_card_id is not null or p.method = 'gift_card' then
      select * into g from booking.gift_cards where id = p.gift_card_id;
      if not booking._gc_keep_allowed(g) then v_reason := 'gift_card_expired'; exit; end if;
      if abs((booking._payment_free_lines(p.id) ->> 'amount')::numeric - v_cap) > 0.004 then v_reason := 'payment_unallocated'; exit; end if;
      v_gift := v_gift || jsonb_build_object('payment_id', p.id, 'amount', v_cap, 'gift_card_id', g.id, 'code_last4', right(g.code, 4), 'valid_to', g.valid_to);
      v_gt := v_gt + v_cap;
    elsif p.method = 'partner_voucher' or p.method like 'partner\_voucher\_%' then
      if not booking._auto_cancel_partner_credit_available() then v_reason := 'partner_credit_unavailable'; exit; end if;
      v_partner := v_partner || jsonb_build_object('payment_id', p.id, 'amount', v_cap, 'method', p.method);
      v_pt := v_pt + v_cap;
    elsif p.provider in ('montonio', 'visma_pay') then
      select c.mode into v_mode from booking.integration_config c where c.key = replace(p.provider, '_', '');
      if coalesce(v_mode, 'off') = 'off' then v_reason := 'online_refund_off'; exit; end if;
      if not exists (select 1 from booking.payment_lines pl where pl.payment_id = p.id) then v_reason := 'payment_unallocated'; exit; end if;
      v_money := v_money || jsonb_build_object('payment_id', p.id, 'amount', v_cap, 'provider', p.provider);
      v_mt := v_mt + v_cap;
    else
      v_reason := 'unsupported_payment'; exit;   -- käteinen, tilisiirto, lasku, SumUp, MobilePay, muu: henkilökunta hoitaa
    end if;
  end loop;
  if v_reason is null and jsonb_array_length(v_money) > 0 and not booking._flag_on('partial_refunds_enabled') then v_reason := 'partial_refunds_disabled'; end if;
  if v_reason is not null then return jsonb_build_object('eligible', false, 'reason', v_reason); end if;
  return jsonb_build_object('eligible', true, 'reason', null, 'reservations', v_n,
    'money', v_money, 'gift', v_gift, 'partner', v_partner,
    'money_total', round(v_mt, 2), 'gift_total', round(v_gt, 2), 'partner_total', round(v_pt, 2));
end $f$;

-- Ydin: peruu ja hyvittää. Kutsujan pitää lukita tilaus (FOR UPDATE) ennen kutsua. Virhe -> {ok:false} ja mikään ei muutu (alitransaktio).
create or replace function booking._customer_auto_cancel(p_order_id bigint, p_reason text)
returns jsonb language plpgsql security definer set search_path to '' as $f$
declare
  o booking.orders; v_ev jsonb; v_out jsonb; v_pc jsonb := null; v_action uuid := gen_random_uuid(); v_req bigint; v_req_at timestamptz;
  v_plan jsonb; v_kept boolean; v_detail text; v_msg text; v_mail boolean := false; v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_note text; v_ids jsonb;
begin
  select * into o from booking.orders where id = p_order_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  if exists (select 1 from booking.order_requests q where q.order_id = o.id and q.kind = 'cancel' and q.status = 'open') then
    return jsonb_build_object('ok', false, 'code', 'not_auto', 'reason', 'request_exists');
  end if;
  v_ev := booking._auto_cancel_eval(o.id);
  if not coalesce((v_ev ->> 'eligible')::boolean, false) then
    return jsonb_build_object('ok', false, 'code', 'not_auto', 'reason', v_ev ->> 'reason');
  end if;
  v_note := 'Asiakkaan peruutus verkossa (tilaus #' || o.order_no || ')';
  begin
    perform booking._svc_ctx_begin();
    select case when jsonb_array_length(v_ev -> 'money') = 0 then null
                else jsonb_agg(jsonb_build_object('payment_id', (e ->> 'payment_id')::bigint, 'amount', (e ->> 'amount')::numeric) order by (e ->> 'payment_id')::bigint) end
      into v_plan from jsonb_array_elements(v_ev -> 'money') e;
    v_out := booking.admin_cancel_order(o.id, v_note, v_plan, null,
                                        case when jsonb_array_length(v_ev -> 'gift') > 0 then true end);
    -- tarkistus: rahahyvitys vastaa suunnitelmaa (ei tuplahyvitystä, ei vajausta)
    if abs(coalesce((v_out ->> 'refunded_total')::numeric, 0) - (v_ev ->> 'money_total')::numeric) > 0.004 then
      perform booking._err('refund_mismatch', 'Hyvityssumma ei vastaa suunnitelmaa');
    end if;
    if (v_ev ->> 'partner_total')::numeric > 0 then
      v_pc := booking._auto_cancel_partner_credit(o.id, v_action);
    end if;
    -- tilaus peruttiin kokonaan: avoimet käsimaksurivit (esim. pay_later) suljetaan kuten public_cancel_booking
    if (select status from booking.orders where id = o.id) = 'cancelled' then
      update booking.payments set status = 'cancelled', note = concat_ws(' | ', note, 'booking_386: tilaus peruttu asiakkaan toimesta')
       where order_id = o.id and status = 'pending' and provider = 'manual';
    end if;
    perform booking._svc_ctx_end();
  exception when others then
    get stacked diagnostics v_detail = pg_exception_detail, v_msg = message_text;
    perform booking._svc_ctx_end();
    return jsonb_build_object('ok', false, 'code', 'auto_failed', 'reason', coalesce(nullif(v_detail, ''), 'error'), 'message', left(v_msg, 300));
  end;
  v_kept := coalesce((v_out ->> 'order_kept')::boolean, false) and v_pc is null;
  insert into booking.order_requests(order_id, kind, status, reason, payload, handled_at, note)
  values (o.id, 'cancel', 'handled', v_reason,
          jsonb_build_object('auto', true, 'action_id', v_action, 'plan', v_ev, 'refunds', v_out -> 'refunds', 'gift_card', v_out -> 'gift_card', 'partner_credit', v_pc),
          now(), 'booking_386: automaattinen peruutus ja hyvitys')
  returning id, created_at into v_req, v_req_at;
  select coalesce(jsonb_agg(e) filter (where e ->> 'refund_id' ~ '^[0-9]+$'), '[]'::jsonb) into v_ids
    from jsonb_array_elements(coalesce(v_out -> 'refunds', '[]'::jsonb) || coalesce(v_out -> 'gift_card', '[]'::jsonb)) e;
  v_mail := coalesce(booking._enqueue_email('reservation_cancelled', o.id, null, null, 'reservation_cancelled:' || o.id::text || ':' || v_action::text,
    jsonb_build_object('action_id', v_action, 'reservation_ids', coalesce(v_out -> 'cancelled_reservations', '[]'::jsonb),
                       'refund_ids', coalesce((select jsonb_agg((e ->> 'refund_id')::bigint) from jsonb_array_elements(v_ids) e), '[]'::jsonb),
                       'gift_card', coalesce(v_out -> 'gift_card', '[]'::jsonb), 'order_kept', v_kept,
                       'partner_credit', coalesce(v_pc -> 'released', '[]'::jsonb), 'partner_credit_total', coalesce((v_pc ->> 'total')::numeric, 0),
                       'auto_cancel', true, 'request_id', v_req)), false);
  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
  values (null, booking._jwt_role(), 'orders', o.id::text, 'CUSTOMER_AUTO_CANCEL', jsonb_build_object('status', o.status, 'payment_status', o.payment_status),
          jsonb_build_object('request_id', v_req, 'action_id', v_action, 'plan', v_ev, 'result', v_out, 'partner_credit', v_pc, 'mail_queued', v_mail));
  return jsonb_build_object('ok', true, 'auto', true, 'request_id', v_req, 'request_created_at', v_req_at, 'action_id', v_action,
    'order_kept', v_kept, 'order_status', (select status from booking.orders where id = o.id),
    'refunds', jsonb_build_object(
      'money_total', (v_ev ->> 'money_total')::numeric,
      'money_pending', exists (select 1 from booking.refunds f where f.order_id = o.id and f.status in ('requested', 'processing')),
      'gift_total', (v_ev ->> 'gift_total')::numeric,
      'gift', coalesce((select jsonb_agg(jsonb_build_object('amount', (g ->> 'amount')::numeric, 'code_last4', g ->> 'code_last4', 'valid_to', g ->> 'valid_to')) from jsonb_array_elements(v_ev -> 'gift') g), '[]'::jsonb),
      'partner_total', (v_ev ->> 'partner_total')::numeric,
      'partner', coalesce(v_pc -> 'released', '[]'::jsonb)),
    'mail_queued', v_mail);
end $f$;

revoke all on function booking._auto_cancel_partner_credit_available() from public, anon, authenticated;
revoke all on function booking._auto_cancel_partner_credit(bigint, uuid) from public, anon, authenticated;
revoke all on function booking._auto_cancel_eval(bigint) from public, anon, authenticated;
revoke all on function booking._customer_auto_cancel(bigint, text) from public, anon, authenticated;
do $chk$ begin
  if md5(pg_get_functiondef('booking._customer_auto_cancel(bigint,text)'::regprocedure)) <> 'e21ec0bbe0c90d8a88eb9818ff0fba5f'
     or md5(pg_get_functiondef('booking._auto_cancel_eval(bigint)'::regprocedure)) <> '925f8a13262423c4d77ff5daf01a33d4'
     or md5(pg_get_functiondef('booking._auto_cancel_partner_credit(bigint,uuid)'::regprocedure)) <> '76f8c8fc7a9f43baa868959aaebe5e0f'
     or md5(pg_get_functiondef('booking._auto_cancel_partner_credit_available()'::regprocedure)) <> '74a8bb5961830eabbedeec6ba822d918'
  then raise exception 'booking_386b rollback: md5 ei täsmää'; end if;
end $chk$;
