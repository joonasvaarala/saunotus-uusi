-- booking_358 ROLLBACK (vain tarvittaessa): palauttaa _on_payment_paid (4b2517c3...) ja _enqueue_email (e2eee720...),
-- poistaa uudet funktiot ja sarakkeen orders.receipt_email. Jonossa olevat pos_receipt-rivit jäävät (historia).
set local lock_timeout = '5s';
CREATE OR REPLACE FUNCTION booking._on_payment_paid(p_payment_id bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_id bigint; v_order bigint; v_method text;
begin
  -- booking_224: lasku on myyntitosite, maksuksi merkitseminen ei luo kassakuittia.
  if exists (select 1 from booking.payments where id = p_payment_id and method = 'invoice') then return; end if;
  v_id := booking._issue_receipt(p_payment_id);
  if v_id is not null then
    select order_id, method into v_order, v_method from booking.payments where id = p_payment_id;
    -- booking_174: kumppanilahjakortti → kuitti vain kirjanpitoon, ei kuittisähköpostia
    if booking._is_partner_method(v_method) then return; end if;
    -- booking_176: kumppanilahjakortin erotuksen maksu → kuitti näkyy tilaussivulla, ei kuittisähköpostia. Seuranta tilauksen/pyynnön mukaan: myös korvaava linkki
    -- (uusi payments.id) tai muu tapa maksaa erotus (tilaussivu) erotuslinkin luonnin jälkeen, kun lunastettu pyyntö on yhä voimassa.
    if exists (select 1 from booking.vc_difference_payments d
                where d.payment_id = p_payment_id
                   or (d.order_id = v_order
                       and d.created_at <= (select pp.created_at from booking.payments pp where pp.id = p_payment_id)
                       and (d.claim_id is null or exists (select 1 from booking.voucher_claims vc where vc.id = d.claim_id and vc.status = 'redeemed')))) then
      return;
    end if;
    perform booking._enqueue_email('receipt', v_order, v_id, p_payment_id, 'receipt:' || v_id);
  end if;
end $function$;
CREATE OR REPLACE FUNCTION booking._enqueue_email(p_kind text, p_order_id bigint, p_receipt_id bigint, p_payment_id bigint, p_dedupe text, p_payload jsonb DEFAULT '{}'::jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_mode text; v_loc text; v_email text; v_n int; v_skip boolean := false;
begin
  select o.locale, c.email into v_loc, v_email from booking.orders o left join booking.customers c on c.id = o.customer_id where o.id = p_order_id;
  if v_email is null or not booking._valid_email(v_email) then return false; end if;
  select mode into v_mode from booking.integration_config where key = 'resend';
  -- booking_191 (Joonas 26.10 & 28.10.2026): ei erillistä automaattista kuittisähköpostia varauksista; kuitti luodaan silti kirjanpitoon
  if p_kind = 'receipt' and p_dedupe like 'receipt:%'
     and coalesce((select (s.value)::text from booking.settings s where s.key = 'email.receipt_auto_send'), 'false') <> 'true' then
    v_skip := true;
  end if;
  insert into booking.email_outbox(kind, order_id, receipt_id, payment_id, locale, dedupe_key, status, payload, last_error)
  values (p_kind, p_order_id, p_receipt_id, p_payment_id, coalesce(v_loc, 'fi'), p_dedupe,
          case when v_skip or coalesce(v_mode, 'off') = 'off' then 'skipped' else 'pending' end, coalesce(p_payload, '{}'::jsonb),
          case when v_skip then 'receipt_auto_send disabled' else null end)
  on conflict (dedupe_key) do nothing;
  get diagnostics v_n = row_count;
  return v_n > 0 and not v_skip;
end $function$;
drop function if exists booking.admin_pos_receipt_status(bigint);
drop function if exists booking.admin_pos_set_receipt_email(bigint, text);
drop function if exists booking._pos_enqueue_receipt(bigint, bigint);
alter table booking.orders drop constraint if exists orders_receipt_email_chk;
alter table booking.orders drop column if exists receipt_email;
