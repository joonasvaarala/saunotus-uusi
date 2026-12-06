-- booking_386b_auto_cancel_partner_credit_385
-- Jatko booking_386:lle: kumppanikortin saldo -adapteri sovitettu booking_385:n lopulliseen toteutukseen (vapautus 385:n
-- reservations_pvc_release-triggerillä; 386 vain tarkistaa vapautuksen eikä kutsu sitä itse). Lisäksi kumppanimaksun rivijaon tarkistus arviossa.
-- Ajo: 386:n jälkeen. Toimii myös ilman 385:tä (kumppanimaksulliset tilaukset jonoon).
do $guard$
declare r record; v_bad text := '';
begin
  for r in select * from (values
      ('booking._auto_cancel_partner_credit_available()', '74a8bb5961830eabbedeec6ba822d918'),
      ('booking._auto_cancel_partner_credit(bigint,uuid)', '76f8c8fc7a9f43baa868959aaebe5e0f'),
      ('booking._auto_cancel_eval(bigint)', '925f8a13262423c4d77ff5daf01a33d4'),
      ('booking._customer_auto_cancel(bigint,text)', 'e21ec0bbe0c90d8a88eb9818ff0fba5f')) as t(sig, md5) loop
    if to_regprocedure(r.sig) is null or md5(pg_get_functiondef(to_regprocedure(r.sig))) <> r.md5 then v_bad := v_bad || ' ' || r.sig; end if;
  end loop;
  if v_bad <> '' then raise exception 'booking_386b guard: booking_386 ei ole ajettu tai lähtötila poikkeaa:%', v_bad; end if;
end $guard$;

-- 385-adapteri (booking_386b, sovitettu booking_385:n toteutukseen): kumppaniosuus vapautuu saldoksi 385:n triggerillä
-- reservations_pvc_release (_pvc_reservation_cancel_trg -> _pvc_release_payment, refunds.provider_status = 'partner_credit_keep'),
-- kun admin_cancel_order peruu varaukset. 386 ei kutsu vapautusta itse (ei tuplavapautusta), vaan tarkistaa että koko kumppaniosuus vapautui;
-- muuten BK001 -> koko automaattinen peruutus kumoutuu ja pyyntö menee jonoon. Ilman 385:tä (tai kun partner_credit.enabled /
-- partner_credit.auto_release_on_cancel on pois) kumppanimaksulliset tilaukset menevät jonoon kuten ennen.
create or replace function booking._auto_cancel_partner_credit_available()
returns boolean language plpgsql stable security definer set search_path to '' as $f$
declare v boolean;
begin
  if to_regprocedure('booking._pvc_release_payment(bigint,jsonb,text,text,text,boolean)') is null or to_regprocedure('booking._pvc_enabled()') is null then return false; end if;
  if not exists (select 1 from pg_trigger t where t.tgrelid = 'booking.reservations'::regclass and t.tgname = 'reservations_pvc_release' and t.tgenabled <> 'D') then return false; end if;
  execute 'select booking._pvc_enabled()' into v;
  return coalesce(v, false) and coalesce((booking._setting('partner_credit.auto_release_on_cancel', 'true'::jsonb) #>> '{}')::boolean, true);
end $f$;

drop function if exists booking._auto_cancel_partner_credit(bigint, uuid);
create or replace function booking._auto_cancel_partner_credit(p_order_id bigint, p_expected numeric)
returns jsonb language plpgsql security definer set search_path to '' as $f$
declare v_total numeric; v_rel jsonb;
begin
  if not booking._auto_cancel_partner_credit_available() then
    perform booking._err('partner_credit_unavailable', 'Kumppanikortin saldomalli (booking_385) ei ole käytössä');
  end if;
  -- tämän transaktion vapautukset (refunds.created_at = transaktion alkuhetki)
  select coalesce(sum(f.amount), 0) into v_total from booking.refunds f
   where f.order_id = p_order_id and f.provider_status = 'partner_credit_keep' and f.status = 'done' and f.created_at = now();
  if abs(v_total - coalesce(p_expected, 0)) > 0.004 then
    perform booking._err('partner_credit_failed', format('Kumppaniosuus ei vapautunut saldoksi kokonaan (%s / %s €)', v_total, p_expected));
  end if;
  execute $q$
    select coalesce(jsonb_agg(jsonb_build_object('credit_id', c.id, 'source', c.source, 'code_masked', booking._vc_mask(c.code), 'amount', l.delta,
             'balance_after', l.balance_after, 'valid_to', c.valid_to, 'refund_id', l.refund_id) order by l.id), '[]'::jsonb)
      from booking.partner_voucher_credit_ledger l join booking.partner_voucher_credits c on c.id = l.credit_id
      join booking.refunds f on f.id = l.refund_id
     where l.order_id = $1 and l.reason = 'release' and f.provider_status = 'partner_credit_keep' and f.created_at = now()$q$
    into v_rel using p_order_id;
  return jsonb_build_object('ok', true, 'total', round(v_total, 2), 'released', v_rel);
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
      if abs((booking._payment_free_lines(p.id) ->> 'amount')::numeric - v_cap) > 0.004 then v_reason := 'payment_unallocated'; exit; end if;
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
      v_pc := booking._auto_cancel_partner_credit(o.id, (v_ev ->> 'partner_total')::numeric);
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
revoke all on function booking._auto_cancel_partner_credit(bigint, numeric) from public, anon, authenticated;
revoke all on function booking._auto_cancel_eval(bigint) from public, anon, authenticated;
revoke all on function booking._customer_auto_cancel(bigint, text) from public, anon, authenticated;
