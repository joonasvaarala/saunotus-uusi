-- booking_385 rollback (vain jos migraatio perutaan): palauttaa tuotannon (booking_384) versiot, poistaa triggerit, uudet funktiot, taulut ja asetukset.
-- HUOM: jos saldoja on jo syntynyt (partner_voucher_credits-rivejä), niiden hyvitysrivit (refunds provider_status 'partner_credit_keep') jäävät; tarkista ennen ajoa.
drop trigger if exists reservations_pvc_release on booking.reservations;
drop trigger if exists orders_pvc_return on booking.orders;

-- public_check_gift_card: def-md5 b409c5e008c5edbf3c798a9636edf18c
CREATE OR REPLACE FUNCTION booking.public_check_gift_card(p_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare g booking.gift_cards; v_norm text := booking.gift_code_norm(p_code); v_eff text; v_red boolean; v_why text;
begin
  if booking._gc_rl_blocked() then
    return jsonb_build_object('ok', false, 'code', 'rate_limited', 'message', 'Liian monta yritystä, yritä hetken kuluttua uudelleen');
  end if;
  if v_norm !~ '^[A-Z0-9]{12}$' then
    perform booking._gc_log('invalid');
    return jsonb_build_object('ok', false, 'code', 'invalid_code', 'message', 'Koodia ei löydy tai se ei ole käytettävissä');
  end if;
  select * into g from booking.gift_cards where code = v_norm;
  if not found or g.status in ('cancelled', 'pending_payment', 'suspended') then   -- booking_345: hyvityksessä oleva kortti ei käytettävissä
    perform booking._gc_log('invalid');
    return jsonb_build_object('ok', false, 'code', 'invalid_code', 'message', 'Koodia ei löydy tai se ei ole käytettävissä');
  end if;
  perform booking._gc_log('ok');
  v_eff := case when g.status = 'active' and g.valid_to is not null and g.valid_to < booking._gc_today() then 'expired' else g.status end;
  v_why := case when not booking._gc_flag('gift_cards.redeem_enabled') then 'redeem_disabled'
                when g.source = 'johku' and not booking._gc_flag('gift_cards.johku_cards_redeemable') then 'johku_cards_closed'
                when v_eff = 'expired' then 'expired' when v_eff = 'used' or g.balance <= 0 then 'empty'
                when v_eff = 'pending_verification' or not g.balance_verified then 'verification_pending' end;
  v_red := v_why is null and v_eff = 'active';
  return jsonb_build_object('ok', true, 'code', booking.gift_code_fmt(g.code), 'type', g.kind, 'package_code', g.package_code,
    'package_name', (select p.name from booking.gift_card_packages p where p.code = g.package_code), 'status', v_eff,
    'initial_amount', g.initial_amount, 'balance', g.balance, 'currency', g.currency, 'valid_to', g.valid_to, 'redeemable', v_red, 'not_redeemable_reason', v_why,
    'balance_verified', g.balance_verified, 'restrictions', booking._gc_rules_json(g.package_code));  -- booking_330
end $function$
;

-- public_apply_gift_card: def-md5 408bf21b62cb7385dca39079c4f22907
CREATE OR REPLACE FUNCTION booking.public_apply_gift_card(p_token uuid, p_code text, p_amount numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare o booking.orders; g booking.gift_cards; v_norm text := booking.gift_code_norm(p_code); v_res jsonb; v_detail text; v_msg text;
begin
  if booking._gc_rl_blocked() then
    return jsonb_build_object('ok', false, 'code', 'rate_limited', 'message', 'Liian monta yritystä, yritä hetken kuluttua uudelleen');
  end if;
  select * into o from booking.orders where public_token = p_token;
  if not found then
    perform booking._gc_log('invalid');
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Tilausta ei löydy');
  end if;
  select * into g from booking.gift_cards where code = v_norm and v_norm ~ '^[A-Z0-9]{12}$';
  if not found or g.status in ('cancelled', 'pending_payment') then
    perform booking._gc_log('invalid');
    return jsonb_build_object('ok', false, 'code', 'invalid_code', 'message', 'Koodia ei löydy tai se ei ole käytettävissä');
  end if;
  begin
    v_res := booking._gc_redeem(o.id, g.id, p_amount, 'Verkkokauppa', true);
  exception when sqlstate 'BK001' then
    get stacked diagnostics v_detail = pg_exception_detail, v_msg = message_text;
    perform booking._gc_log('ok');
    return jsonb_build_object('ok', false, 'code', coalesce(v_detail, 'error'), 'message', v_msg);
  end;
  perform booking._gc_log('ok');
  return jsonb_build_object('ok', true, 'amount', v_res -> 'amount', 'balance', v_res -> 'balance', 'gift_card', (v_res -> 'gift_card') - 'id', 'payment_id', v_res -> 'payment_id',
    'order_confirmed', v_res -> 'confirmed', 'remaining', v_res -> 'remaining') || booking._checkout_state_json(o.id);
end $function$
;

-- public_submit_voucher_claim: def-md5 ae9e0fc42301619305a513c557199845
CREATE OR REPLACE FUNCTION booking.public_submit_voucher_claim(p_token uuid, p_code text, p_source text, p_order_item_id bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare o booking.orders; v_norm text := booking.gift_code_norm(p_code); v_src text := lower(btrim(coalesce(p_source, ''))); c booking.voucher_claims; ex booking.voucher_claims; cu booking.customers;
        v_guess jsonb; v_unpaid numeric; v_n int; v_max int; v_res bigint; v_detail text; v_msg text;
begin
  if booking._gc_rl_blocked() then return jsonb_build_object('ok', false, 'code', 'rate_limited', 'message', 'Liian monta yritystä, yritä hetken kuluttua uudelleen'); end if;
  if not booking._gc_flag('voucher_claims.enabled') then return jsonb_build_object('ok', false, 'code', 'voucher_claims_disabled', 'message', 'Kumppanilahjakorttien lunastus verkossa ei ole vielä käytössä'); end if;
  if p_token is null or not booking._order_rl('vcsub', p_token, 30, 10) then return jsonb_build_object('ok', false, 'code', 'rate_limited', 'message', 'Liian monta yritystä, yritä hetken kuluttua uudelleen'); end if;
  begin
    select * into o from booking.orders where public_token = p_token for update;
    if not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
    if booking._order_invoice_locked(o.id) then perform booking._err('order_invoiced', 'Tilaus on laskutettu: rivejä ja maksuja ei voi muuttaa. Tee korjaus hyvityslaskulla.'); end if;
    if v_src not in ('elamyslahjat', 'kokemuskauppa', 'offerilla') then perform booking._err('invalid_source', 'Valitse lahjakortin myyjä (Kokemuskauppa, Offerilla tai Elämyslahjat)'); end if;
    if v_norm !~ '^[A-Z0-9]{6,24}$' then perform booking._err('invalid_code', 'Tarkista koodi'); end if;
    if o.external_source is not null or o.status not in ('pending', 'confirmed') then perform booking._err('order_not_editable', 'Tilaukselle ei voi kirjata maksua'); end if;
    if o.status = 'pending' and not exists (select 1 from booking.reservations r where r.order_id = o.id and r.status = 'pending' and r.hold_expires_at > now()) then perform booking._err('order_expired', 'Varaus on vanhentunut'); end if;
    if exists (select 1 from booking.order_items oi where oi.order_id = o.id and oi.kind = 'gift_card') then perform booking._err('gift_card_not_allowed', 'Lahjakortilla ei voi ostaa lahjakorttia'); end if;
    if exists (select 1 from booking.gift_cards g where g.code = v_norm and g.status not in ('cancelled', 'pending_payment')) then perform booking._err('use_own_card', 'Koodi on oma lahjakortti: käytä lahjakortin lunastusta'); end if;
    if p_order_item_id is not null and not exists (select 1 from booking.order_items oi where oi.id = p_order_item_id and oi.order_id = o.id) then perform booking._err('invalid_item', 'Tilausriviä ei löydy'); end if;
    v_unpaid := case when o.status = 'pending' then greatest(o.total_gross - (booking._order_balance(o.id) ->> 'net_paid')::numeric, 0) else (booking._order_balance(o.id) ->> 'unpaid')::numeric end;
    if v_unpaid <= 0 then perform booking._err('nothing_to_pay', 'Tilauksella ei ole maksettavaa'); end if;
    -- sama koodi jo aktiivisena tällä tilauksella -> idempotentti; muulla tilauksella tai jo lunastettu -> virhe
    select * into ex from booking.voucher_claims where code = v_norm and status in ('open', 'processing', 'redeemed') limit 1;
    if found then
      if ex.order_id = o.id and ex.status in ('open', 'processing') then
        perform booking._gc_log('ok');
        return jsonb_build_object('ok', true, 'already', true, 'claim_no', ex.id, 'status', 'open', 'source', ex.source, 'source_label', booking._vc_source_label(ex.source), 'code_masked', booking._vc_mask(ex.code), 'hold_until', null);
      end if;
      perform booking._err('code_already_claimed', 'Tämä koodi on jo käytössä toisella varauksella');
    end if;
    select count(*) into v_n from booking.voucher_claims where order_id = o.id and status in ('open', 'processing', 'problem');
    v_max := coalesce((booking._setting('voucher_claims.max_per_order', '10'::jsonb) #>> '{}')::int, 10);
    if v_n >= v_max then perform booking._err('too_many_claims', 'Liian monta lahjakoodia tilauksella'); end if;
    -- ongelmatilassa oleva pyyntö korvataan uudella koodilla/lähteellä
    update booking.voucher_claims set status = 'cancelled', resolved_at = now(), resolved_by = 'customer', notes = concat_ws(E'\n', notes, to_char(now() at time zone 'Europe/Helsinki', 'YYYY-MM-DD HH24:MI') || ' customer: korvattu uudella koodilla')
     where order_id = o.id and status = 'problem' and order_item_id is not distinct from p_order_item_id;
    v_guess := booking._vc_guess(v_norm);
    select * into cu from booking.customers where id = o.customer_id;
    select r.id into v_res from booking.reservations r where r.order_id = o.id and r.status in ('pending', 'confirmed') and r.hidden_at is null order by r.starts_at limit 1;
    insert into booking.voucher_claims(order_id, reservation_id, order_item_id, code, source, source_suggested, customer_name, customer_email, customer_phone, locale)
    values (o.id, v_res, p_order_item_id, v_norm, v_src, v_guess ->> 'source', cu.name, cu.email, cu.phone, case when o.locale in ('fi', 'en', 'sv') then o.locale else 'fi' end) returning * into c;
    perform booking._vc_keep_reserved(o.id);   -- booking_48: varaus ei vanhene pyynnön vuoksi (odottava varaus vahvistetaan, maksamaton saldo jää)
    -- booking_176: yksi varausvahvistus tilausta kohden. Lähettämätön tilausvahvistus ohitetaan; voucher_claim_received jonoon vain, jos tilauksella ei ole jo jonossa tai lähetettyä vahvistusta.
    update booking.email_outbox set status = 'skipped', last_error = 'booking_176: kumppanilahjakorttivaraus, vahvistus voucher_claim_received'
     where dedupe_key = 'order_confirmation:' || o.id and status = 'pending' and attempts = 0;
    if not exists (select 1 from booking.email_outbox e where e.order_id = o.id and e.kind = 'voucher_claim_received' and e.status in ('pending', 'sending', 'sent', 'dry_run', 'failed')) then
      perform booking._enqueue_email('voucher_claim_received', o.id, null, null, 'vcrecv:' || c.id, jsonb_build_object('claim_id', c.id));
    end if;
  exception when sqlstate 'BK001' then
    get stacked diagnostics v_detail = pg_exception_detail, v_msg = message_text;
    if v_detail in ('invalid_code', 'invalid_source', 'not_found') then perform booking._gc_log('invalid'); end if;
    return jsonb_build_object('ok', false, 'code', coalesce(v_detail, 'error'), 'message', v_msg);
  end;
  perform booking._gc_log('ok');
  return jsonb_build_object('ok', true, 'claim_no', c.id, 'status', 'open', 'source', c.source, 'source_label', booking._vc_source_label(c.source), 'code_masked', booking._vc_mask(c.code),
    'payment_method', booking._vc_method(c.source), 'payment_method_label', (select pm.label from booking.payment_methods pm where pm.code = booking._vc_method(c.source)),
    'hold_until', null, 'source_mismatch', (c.source_suggested is not null and c.source_suggested <> c.source and coalesce(v_guess ->> 'confidence', '') in ('high', 'medium')));
end $function$
;

-- payments_paid_trg: def-md5 a9996283f508318d87cb6b28c67b62d2
CREATE OR REPLACE FUNCTION booking.payments_paid_trg()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_info boolean;
begin
  if new.method = 'invoice' then
    return null;
  end if;
  v_info := false;
  if booking._acct_excluded(new.order_id, new.id) then
    return null;
  end if;
  perform booking._alloc_payment_lines(new.id);
  if new.method = 'gift_card' and exists (select 1 from booking.orders o where o.id = new.order_id and o.status = 'pending') then return null; end if;
  perform booking._on_payment_paid(new.id);
  return null;
end $function$
;

-- _expire_holds: def-md5 716a9f0236789788b7a6c517d7b5a521
CREATE OR REPLACE FUNCTION booking._expire_holds(p_space bigint DEFAULT NULL::bigint, p_except bigint DEFAULT NULL::bigint)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare n integer := 0; v_res_orders bigint[] := '{}'; v_orders bigint[] := '{}';
        v_maxwait int := booking._checkout_cfg_int('checkout_mobilepay_max_wait_minutes', 30, 0, 120);
        v_id bigint;
begin
  with e as (
    update booking.reservations r
       set status = 'cancelled', cancelled_at = coalesce(r.cancelled_at, now()), cancel_reason = coalesce(r.cancel_reason, 'hold_expired')
     where r.status = 'pending' and r.hold_expires_at <= now()
       and (p_space is null or r.space_id = p_space)
       and r.id is distinct from p_except
       and not (booking._order_mp_inflight(r.order_id) and r.hold_expires_at > now() - make_interval(mins => v_maxwait))
    returning r.order_id
  )
  select count(*), coalesce(array_agg(distinct order_id), '{}') into n, v_res_orders from e;
  if n > 0 then
    with o as (
      update booking.orders o set status = 'cancelled', cancelled_at = coalesce(o.cancelled_at, now())
       where o.id = any (v_res_orders) and o.status = 'pending' and o.payment_status in ('unpaid', 'pending', 'partially_paid')
         and not exists (select 1 from booking.reservations x where x.order_id = o.id and x.status in ('pending', 'confirmed'))
         and not exists (select 1 from booking.payments p where p.order_id = o.id and p.status in ('paid', 'partially_refunded', 'refunded')
                            and not (p.method = 'gift_card' and not exists (select 1 from booking.receipts rc where rc.payment_id = p.id)))
      returning o.id
    )
    select coalesce(array_agg(id), '{}') into v_orders from o;
    if cardinality(v_orders) > 0 then
      update booking.payments set status = 'cancelled' where order_id = any (v_orders) and status = 'pending';
      perform booking._checkout_release_gift_cards(v_orders);
      foreach v_id in array v_orders loop
        perform booking._enqueue_unpaid_booking_email(v_id);
      end loop;
    end if;
  end if;
  -- lisäykset vahvistetussa tilauksessa: kapasiteetti ja rivi pois, tilausta ei peruta eikä viestiä lähde
  perform booking._release_unpaid_additions(null, null, 'hold_expired');
  return n;
end $function$
;

-- _cancel_unpaid_expired_orders: def-md5 786c1cfff97bade7fdedc44001182214
CREATE OR REPLACE FUNCTION booking._cancel_unpaid_expired_orders()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_id bigint; v_n int; n int := 0; v_ids bigint[] := '{}';
begin
  for v_id in
    select o.id from booking.orders o
     where o.status = 'expired'
       and o.payment_status in ('unpaid', 'pending')
       and o.external_source is null
       and o.hold_kind is not null
       and not exists (select 1 from booking.receipts rc where rc.order_id = o.id)
       and not exists (
         select 1 from booking.payments p
          where p.order_id = o.id and p.status in ('paid', 'partially_refunded', 'refunded')
            and not (p.method = 'gift_card' and not exists (select 1 from booking.receipts rc where rc.payment_id = p.id)))
       and not exists (select 1 from booking.reservations r where r.order_id = o.id and r.status in ('confirmed', 'completed'))
       and not booking._order_mp_inflight(o.id)
       and not (coalesce(o.external_meta, '{}'::jsonb) ? 'booking_70')
     order by o.id
     for update of o
  loop
    update booking.reservations r
       set status = 'cancelled',
           cancelled_at = coalesce(r.cancelled_at, now()),
           cancel_reason = coalesce(r.cancel_reason, 'hold_expired'),
           external_meta = coalesce(r.external_meta, '{}'::jsonb) || jsonb_build_object('booking_70', jsonb_build_object(
             'prev_status', r.status, 'prev_cancel_reason', r.cancel_reason, 'prev_cancelled_at', r.cancelled_at))
     where r.order_id = v_id and r.status in ('expired', 'pending')
       and not (coalesce(r.external_meta, '{}'::jsonb) ? 'booking_70');
    update booking.payments p
       set status = 'cancelled',
           raw = coalesce(case when jsonb_typeof(p.raw) = 'object' then p.raw end, '{}'::jsonb)
                || jsonb_build_object('booking_70', jsonb_build_object('prev_status', p.status))
     where p.order_id = v_id and p.status = 'pending'
       and not (coalesce(case when jsonb_typeof(p.raw) = 'object' then p.raw end, '{}'::jsonb) ? 'booking_70');
    update booking.orders o
       set status = 'cancelled',
           cancelled_at = coalesce(o.cancelled_at, now()),
           external_meta = coalesce(o.external_meta, '{}'::jsonb) || jsonb_build_object('booking_70', jsonb_build_object(
             'prev_status', o.status, 'prev_cancelled_at', o.cancelled_at, 'prev_payment_status', o.payment_status, 'at', now()))
     where o.id = v_id and o.status = 'expired'
       and o.external_source is null and o.hold_kind is not null;
    get diagnostics v_n = row_count;
    if v_n = 1 then n := n + 1; v_ids := v_ids || v_id; end if;
  end loop;
  if n > 0 then perform booking._checkout_release_gift_cards(v_ids); end if;
  return n;
end $function$
;
drop function if exists booking.admin_partner_credit_apply(bigint,text,numeric,text);
drop function if exists booking.admin_partner_credit_release(bigint,bigint,text,boolean,numeric,boolean);
drop function if exists booking.admin_get_partner_credit(bigint,text);
drop function if exists booking.admin_list_partner_credits(text,text,integer,integer);
drop function if exists booking.svc_get_partner_credit(text,bigint,bigint);
drop function if exists booking.svc_apply_partner_credit(bigint,text,text,text,numeric,boolean,text);
drop function if exists booking.svc_release_partner_credit(bigint,text,text,boolean,text,bigint,numeric,boolean);
drop function if exists booking._pvc_release_order(bigint,bigint,numeric,text,text,text,boolean,boolean);
drop function if exists booking._pvc_ledger_json(bigint);
drop function if exists booking._pvc_json(booking.partner_voucher_credits,boolean);
drop function if exists booking._pvc_orders_cancel_trg();
drop function if exists booking._pvc_reservation_cancel_trg();
drop function if exists booking._pvc_redeem(bigint,bigint,numeric,text,boolean,text);
drop function if exists booking._pvc_release_payment(bigint,jsonb,text,text,text,boolean);
drop function if exists booking._pvc_public_json(text);
drop function if exists booking._pvc_apply(bigint,numeric,text,bigint,bigint,bigint,text,text,jsonb,boolean);
drop function if exists booking._pvc_eff_status(booking.partner_voucher_credits);
drop function if exists booking._pvc_partial_use();
drop function if exists booking._pvc_valid_months();
drop function if exists booking._pvc_credit_id(jsonb);
drop function if exists booking._pvc_enabled();
drop table if exists booking.partner_voucher_credit_ledger;
drop function if exists booking._pvc_ledger_append_only_trg();
drop table if exists booking.partner_voucher_credits;
delete from booking.settings where key in ('partner_credit.enabled', 'partner_credit.valid_months', 'partner_credit.auto_release_on_cancel', 'partner_credit.partial_use');
