-- booking_358: pikakassan kuitti sähköpostilla (Joonas 30.11.2026 t1988u).
-- Kun pikakassassa maksetaan kortilla (SumUp-pääte tai maksulinkki) ja henkilökunta antaa asiakkaan
-- sähköpostin, maksun kuitti (booking._issue_receipt, K-sarja, ALV-erittely, PDF-liite) lähetetään
-- tähän osoitteeseen. Tyhjä kenttä = ei sähköpostia (kuitti syntyy silti kirjanpitoon kuten ennenkin).
-- Yleinen email.receipt_auto_send (booking_191) pysyy false: tämä on asiakkaan erikseen pyytämä kuitti.
--
-- 1) booking.orders.receipt_email: pyydetty kuittiosoite (vain pikakassa). Muutos kirjautuu audit_trg:llä.
-- 2) booking._pos_enqueue_receipt(order, payment): jonottaa kuitin osoitteeseen payload.to_email,
--    dedupe 'pos_receipt:<receipt_id>' (yksi viesti per maksun kuitti). Ei luo asiakasriviä.
-- 3) booking._on_payment_paid: pikakassatilaus, jolla receipt_email → _pos_enqueue_receipt. Muu ennallaan.
-- 4) booking.admin_pos_set_receipt_email(p_order_id, p_email): asettaa/tyhjentää osoitteen ennen tai
--    jälkeen maksun; jos maksu on jo kirjattu, kuitti jonotetaan heti. Oikeus _require_pos_operator.
-- 5) booking.admin_pos_receipt_status(p_order_id): kuittiviestin tila (maskattu osoite).
-- 6) booking._enqueue_email: korjaus. admin_resend_receipt-dedupe 'receipt:<id>:resend:<ts>' osui
--    booking_191:n 'receipt:%'-ohitukseen, joten "Lähetä kuitti uudelleen" ei koskaan lähtenyt.
--    Manuaalinen uudelleenlähetys ohitetaan nyt ehdosta; automaattinen kuitti ennallaan.
-- Hakutoiminto on jo olemassa: booking.admin_search_customers(p_search, p_limit) (booking_172), ei muutosta.

set local lock_timeout = '5s';

do $guard$
declare v text;
begin
  select md5(pg_get_functiondef('booking._on_payment_paid(bigint)'::regprocedure)) into v;
  if v is distinct from '4b2517c30dfabeae29b1df62f21a7dd9' then raise exception 'booking_358: _on_payment_paid md5 % (odotettu 4b2517c3...)', v; end if;
  select md5(pg_get_functiondef('booking._enqueue_email(text,bigint,bigint,bigint,text,jsonb)'::regprocedure)) into v;
  if v is distinct from 'e2eee7206bd6006ed93a81b1cdeecb32' then raise exception 'booking_358: _enqueue_email md5 % (odotettu e2eee720...)', v; end if;
end $guard$;

alter table booking.orders add column if not exists receipt_email text;
alter table booking.orders drop constraint if exists orders_receipt_email_chk;
alter table booking.orders add constraint orders_receipt_email_chk
  check (receipt_email is null or (char_length(receipt_email) between 3 and 254 and receipt_email = lower(btrim(receipt_email))));
comment on column booking.orders.receipt_email is 'booking_358: pikakassassa asiakkaan pyytämä kuittiosoite; null = kuittia ei lähetetä sähköpostilla';

-- 2) jonotus
create or replace function booking._pos_enqueue_receipt(p_order_id bigint, p_payment_id bigint)
 returns boolean
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare o booking.orders; v_rc bigint; v_mode text; v_n int;
begin
  select * into o from booking.orders where id = p_order_id;
  if not found or o.source_channel is distinct from 'pikakassa' or o.receipt_email is null
     or not booking._valid_email(o.receipt_email) then
    return false;
  end if;
  select rc.id into v_rc from booking.receipts rc
   where rc.payment_id = p_payment_id and rc.order_id = o.id and rc.kind = 'receipt'
   order by rc.id limit 1;
  if v_rc is null then return false; end if;
  select mode into v_mode from booking.integration_config where key = 'resend';
  insert into booking.email_outbox(kind, order_id, receipt_id, payment_id, locale, dedupe_key, status, payload)
  values ('receipt', o.id, v_rc, p_payment_id, coalesce(o.locale, 'fi'), 'pos_receipt:' || v_rc,
          case when coalesce(v_mode, 'off') = 'off' then 'skipped' else 'pending' end,
          jsonb_build_object('to_email', o.receipt_email, 'source', 'pikakassa'))
  on conflict (dedupe_key) do nothing;
  get diagnostics v_n = row_count;
  return v_n > 0;
end $function$;
revoke all on function booking._pos_enqueue_receipt(bigint, bigint) from public, anon, authenticated;
grant execute on function booking._pos_enqueue_receipt(bigint, bigint) to service_role;

-- 3) maksun kirjaus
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
    -- booking_358: pikakassa + asiakkaan pyytämä kuittiosoite → kuitti tähän osoitteeseen (receipt_auto_send ei koske)
    if exists (select 1 from booking.orders o where o.id = v_order and o.source_channel = 'pikakassa' and o.receipt_email is not null) then
      perform booking._pos_enqueue_receipt(v_order, p_payment_id);
      return;
    end if;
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

-- 6) uudelleenlähetyksen korjaus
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
  -- booking_358: henkilökunnan "Lähetä kuitti uudelleen" (admin_resend_receipt, dedupe receipt:<id>:resend:<ts>) ei ole automaattinen → ei ohiteta
  if p_kind = 'receipt' and p_dedupe like 'receipt:%' and p_dedupe not like 'receipt:%:resend:%'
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

-- 4) osoitteen asetus
create or replace function booking.admin_pos_set_receipt_email(p_order_id bigint, p_email text default null)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  o booking.orders;
  v_email text := nullif(lower(btrim(coalesce(p_email, ''))), '');
  v_q int := 0;
  r record;
  v_local text; v_dom text; v_masked text;
begin
  perform booking._require_pos_operator();
  if p_order_id is null then perform booking._err('not_found', 'Kassatilausta ei löydy'); end if;
  select * into o from booking.orders where id = p_order_id and source_channel = 'pikakassa' for update;
  if not found then perform booking._err('not_found', 'Kassatilausta ei löydy'); end if;
  if o.status in ('cancelled', 'expired') then perform booking._err('order_not_editable', 'Tilaus on peruttu'); end if;
  if v_email is not null and (char_length(v_email) > 254 or not booking._valid_email(v_email)) then
    perform booking._err('invalid_email', 'Sähköposti ei ole kelvollinen');
  end if;
  if o.receipt_email is distinct from v_email then
    update booking.orders set receipt_email = v_email where id = o.id;   -- audit_trg kirjaa muutoksen
  end if;
  if v_email is not null then
    for r in select p.id from booking.payments p
              where p.order_id = o.id and p.status in ('paid', 'partially_refunded', 'refunded')
              order by p.id loop
      if booking._pos_enqueue_receipt(o.id, r.id) then v_q := v_q + 1; end if;
    end loop;
    v_local := split_part(v_email, '@', 1);
    v_dom := split_part(v_email, '@', 2);
    v_masked := left(v_local, 1) || '***@' || left(v_dom, 1) || '***' || coalesce(substring(v_dom from '\.[^.]*$'), '');
  end if;
  return jsonb_build_object('ok', true, 'order_id', o.id, 'receipt_email_set', v_email is not null,
                            'masked_to', v_masked, 'queued_now', v_q);
end $function$;
revoke all on function booking.admin_pos_set_receipt_email(bigint, text) from public, anon;
grant execute on function booking.admin_pos_set_receipt_email(bigint, text) to authenticated, service_role;

-- 5) kuittiviestin tila
create or replace function booking.admin_pos_receipt_status(p_order_id bigint)
 returns jsonb
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare o booking.orders; v jsonb; v_local text; v_dom text; v_masked text;
begin
  perform booking._require_pos_operator();
  select * into o from booking.orders where id = p_order_id and source_channel = 'pikakassa';
  if not found then perform booking._err('not_found', 'Kassatilausta ei löydy'); end if;
  if o.receipt_email is not null then
    v_local := split_part(o.receipt_email, '@', 1);
    v_dom := split_part(o.receipt_email, '@', 2);
    v_masked := left(v_local, 1) || '***@' || left(v_dom, 1) || '***' || coalesce(substring(v_dom from '\.[^.]*$'), '');
  end if;
  select jsonb_build_object('status', e.status, 'attempts', e.attempts, 'max_attempts', e.max_attempts,
                            'sent_at', e.sent_at, 'last_error', left(e.last_error, 120), 'receipt_id', e.receipt_id,
                            'receipt_no', rc.receipt_no)
    into v
    from booking.email_outbox e left join booking.receipts rc on rc.id = e.receipt_id
   where e.order_id = o.id and e.kind = 'receipt' and e.dedupe_key like 'pos_receipt:%'
   order by e.id desc limit 1;
  return jsonb_build_object('ok', true, 'receipt_email_set', o.receipt_email is not null, 'masked_to', v_masked)
         || coalesce(v, jsonb_build_object('status', null));
end $function$;
revoke all on function booking.admin_pos_receipt_status(bigint) from public, anon;
grant execute on function booking.admin_pos_receipt_status(bigint) to authenticated, service_role;
