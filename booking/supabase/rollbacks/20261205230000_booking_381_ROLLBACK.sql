-- Rollback booking_381: palauttaa tuotannon aiemmat määritelmät (def-md5 15f53ed4…, 5bf4a985…, 2dfe2d2c…, b35618b8…) ja poistaa uudet funktiot.
-- Ei koske dataan: jo palautetut tilaukset (audit LATE_PAID_ORDER_RESTORED) jäävät ennalleen.
set local lock_timeout = '5s';
CREATE OR REPLACE FUNCTION booking._order_mp_inflight(p_order bigint)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1 from booking.payments p
     where p.order_id = p_order and p.status = 'pending' and p.provider_ref is not null
       and (
         (p.provider = 'mobilepay'
           and coalesce(p.raw #>> '{mobilepay,last_state}', 'CREATED') in ('CREATED', 'AUTHORIZED')
           and coalesce(nullif(p.raw #>> '{mobilepay,attempt_started_at}', '')::timestamptz, p.created_at)
               > now() - make_interval(mins => booking._checkout_cfg_int('checkout_mobilepay_grace_minutes', 15, 0, 60)))
         or
         (p.provider = 'montonio'
           and coalesce(p.raw ->> 'last_state', 'CREATED') in ('CREATED', 'PENDING', 'AUTHORIZED')
           and coalesce(nullif(p.raw ->> 'attempt_started_at', '')::timestamptz, p.created_at)
               > now() - make_interval(mins => booking._checkout_cfg_int('checkout_mobilepay_grace_minutes', 15, 0, 60)))
       ))
$function$
;

CREATE OR REPLACE FUNCTION booking._checkout_extend_hold(p_order bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare o booking.orders; v_to timestamptz; v_grace int; v_max int;
begin
  select * into o from booking.orders where id = p_order;
  if not found then return; end if;
  v_grace := booking._checkout_cfg_int('checkout_mobilepay_grace_minutes', 15, 0, 60);
  v_max := booking._checkout_cfg_int('checkout_mobilepay_max_wait_minutes', 30, 0, 120);
  if o.status = 'pending' and o.hold_kind is not distinct from 'checkout' then
    v_to := least(now() + make_interval(mins => v_grace),
                  o.created_at + make_interval(mins => booking._checkout_hold_minutes() + v_max));
    update booking.reservations set hold_expires_at = v_to where order_id = p_order and status = 'pending' and hold_expires_at < v_to;
    return;
  end if;
  -- booking_190: vahvistetun tilauksen maksamaton lisäys saa saman jatkon, kun verkkomaksu alkaa
  if o.status = 'confirmed' then
    v_to := now() + make_interval(mins => v_grace);
    update booking.order_items i
       set hold_expires_at = v_to
     where i.order_id = p_order and i.hold_expires_at is not null and i.hold_expires_at < v_to
       and i.hold_expires_at > now() - make_interval(mins => v_max);
    update booking.reservations r
       set hold_expires_at = i.hold_expires_at
      from booking.order_items i
     where r.order_item_id = i.id and r.order_id = p_order and r.status = 'pending'
       and i.hold_expires_at is not null
       and (r.hold_expires_at is null or r.hold_expires_at < i.hold_expires_at);
  end if;
end $function$
;

CREATE OR REPLACE FUNCTION booking.payment_mark_failed(p_provider text, p_provider_ref text, p_status text DEFAULT 'failed'::text, p_raw jsonb DEFAULT NULL::jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  update booking.payments set status = case when p_status in ('failed','cancelled') then p_status else 'failed' end,
         provider_status = p_status, raw = coalesce(p_raw, raw)
   where provider = p_provider and provider_ref = p_provider_ref and status = 'pending';
end $function$
;

CREATE OR REPLACE FUNCTION booking.payment_mark_paid(p_provider text, p_provider_ref text, p_amount numeric, p_raw jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare pay booking.payments; v_over numeric; v_ostatus text; v_total numeric; v_paid numeric; v_refunded numeric; v_pending int;
begin
  select * into pay from booking.payments where provider = p_provider and provider_ref = p_provider_ref for update;
  if not found then perform booking._err('payment_not_found', 'Maksua ei löydy'); end if;
  if pay.status = 'paid' then return jsonb_build_object('ok', true, 'already', true); end if;
  if p_amount is not null and p_amount <> pay.amount then perform booking._err('amount_mismatch', 'Summa ei täsmää'); end if;
  update booking.payments set status = 'paid', paid_at = now(), provider_status = 'paid', raw = coalesce(p_raw, raw) where id = pay.id;
  -- booking_263: tilaus lukitaan ja luetaan tuoreena tässä, missä baseline siirtyy tilauksen päivitykseen (sama lukkotaso kuin UPDATE)
  select o.status into v_ostatus from booking.orders o where o.id = pay.order_id for no key update;
  if v_ostatus = 'cancelled' then
    -- booking_263: vain payment_status (kaava = _refresh_order_payment), ei varausten vahvistusta eikä rivipitojen purkua
    select o.total_gross into v_total from booking.orders o where o.id = pay.order_id;
    select coalesce(sum(p.amount) filter (where p.status in ('paid','partially_refunded','refunded')), 0), coalesce(sum(p.refunded_amount), 0), count(*) filter (where p.status = 'pending')
      into v_paid, v_refunded, v_pending from booking.payments p where p.order_id = pay.order_id;
    update booking.orders set payment_status = case
        when v_paid > 0 and v_refunded >= v_paid then 'refunded'
        when v_refunded > 0 then 'partially_refunded'
        when coalesce(v_total, 0) <= 0.004 then 'paid'
        when v_paid >= v_total and v_total > 0 then 'paid'
        when v_paid > 0 then 'partially_paid'
        when v_pending > 0 and exists (select 1 from booking.payments x where x.order_id = pay.order_id and x.status = 'pending' and x.provider <> 'manual') then 'pending'
        else 'unpaid' end
     where id = pay.order_id;
  else
    perform booking._refresh_order_payment(pay.order_id);
  end if;
  -- booking_53: ylimaksun vartija – ei hylätä jo veloitettua maksua, mutta merkitään tilaukselle palautettavaksi
  select coalesce(sum(p.amount) filter (where p.status in ('paid', 'partially_refunded', 'refunded')), 0) - coalesce(sum(p.refunded_amount), 0) - max(o.total_gross)
    into v_over from booking.payments p join booking.orders o on o.id = p.order_id where p.order_id = pay.order_id;
  if v_over > 0.004 then
    update booking.orders set internal_note = coalesce(internal_note || E'\n', '') || format('YLIMAKSU %s € – palauta asiakkaalle (admin_refund)', round(v_over, 2)) where id = pay.order_id;
  else v_over := 0; end if;
  if v_ostatus = 'cancelled' then
    -- booking_263: perutulle tilaukselle ei automaattista kuittiviestiä; käsin tarkistettavaksi
    update booking.email_outbox set status = 'skipped', last_error = 'late_paid_cancelled_order: ei automaattista kuittia perutulle tilaukselle'
     where payment_id = pay.id and kind = 'receipt' and status = 'pending';
    update booking.orders set internal_note = coalesce(internal_note || E'\n', '') || format('MAKSU PERUTULLE TILAUKSELLE %s € (%s %s) – tilaus pysyy peruttuna, tarkista käsin / palauta maksu', round(pay.amount, 2), p_provider, p_provider_ref)
     where id = pay.order_id;
    insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, new_data)
    values (null, booking._jwt_role(), 'payments', pay.id::text, 'LATE_PAID_CANCELLED_ORDER',
            jsonb_build_object('order_id', pay.order_id, 'provider', p_provider, 'provider_ref', p_provider_ref, 'amount', pay.amount, 'payment_status_before', pay.status));
    return jsonb_build_object('ok', true, 'needs_manual_review', true, 'order_cancelled', true, 'overpaid_amount', v_over);
  end if;
  -- vahvista pitovaraukset; jos pito ehti vanhentua ja aika on mennyt, trigger estää → tilaus jää tarkistettavaksi
  begin
    update booking.reservations set status = 'confirmed', hold_expires_at = null where order_id = pay.order_id and status in ('pending','expired');
    update booking.orders set status = 'confirmed', confirmed_at = coalesce(confirmed_at, now()) where id = pay.order_id;
  exception when sqlstate 'BK001' then
    update booking.orders set internal_note = coalesce(internal_note || E'\n', '') || 'MAKSETTU MUTTA AIKA EI ENÄÄ VAPAA – tarkista käsin / palauta maksu' where id = pay.order_id;
    return jsonb_build_object('ok', true, 'needs_manual_review', true, 'overpaid_amount', v_over);
  end;
  return jsonb_build_object('ok', true, 'overpaid_amount', v_over);
end $function$
;

drop function if exists booking._checkout_late_paid_restore(bigint);
drop function if exists booking._montonio_wait_until(bigint);
