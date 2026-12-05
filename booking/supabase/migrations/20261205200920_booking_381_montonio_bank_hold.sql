-- booking_381: Montonio-verkkomaksu (esim. verkkopankki) kesken → kassapito ei vanhene eikä tilausta peruta kesken maksun (5.12.2026).
-- Syy (tilaukset 15573 ja 15574, 5.12.2026): Montonio-maksun "kesken"-ikkuna oli sama 15 min kuin MobilePayn (checkout_mobilepay_grace_minutes)
--   ja alkoi maksun aloituksesta. CREATED-ilmoitus jatkoi pidon vain aloitus + 15 min. Ikkuna ja pito päättyivät samaan aikaan, joten
--   _expire_holds perui tilauksen (hold_expired), palautti lahjakortin osuuden ja jonotti peruutusviestin, vaikka maksu oli Montoniossa
--   tilassa PENDING ja maksurivi (link_expires_at) oli voimassa vielä 45 min.
-- Muutokset (vain funktiot; ei tauluja, asetuksia, hintoja, ALV:ta, URL-osoitteita eikä kytkimiä; ei kosketa olemassa olevien tilausten dataa):
--   1) uusi booking._montonio_wait_until(bigint): tilauksen keskeneräisen Montonio-maksun voimassaolo =
--      least(maksurivin link_expires_at, yrityksen aloitus + 60 min). Tila initiating / CREATED / PENDING / AUTHORIZED.
--   2) booking._order_mp_inflight: Montonio-maksu on kesken, kunnes yllä oleva voimassaolo päättyy (ennen: aloitus + 15 min). MobilePay ennallaan.
--   3) booking._checkout_extend_hold: kun Montonio-maksu alkaa (prepare / CREATED), pito jatkuu maksun voimassaolon loppuun asti,
--      kuitenkin enintään tilauksen luonti + kassapito (15 min) + 60 min. Vahvistetun tilauksen maksamattoman lisäyksen jatko ennallaan (booking_190).
--   4) booking.payment_mark_failed: kun Montonio-maksu oikeasti epäonnistuu tai perutaan (VOIDED/ABANDONED), pidennetty kassapito lyhenee
--      takaisin: greatest(luonti + kassapito, nyt + 5 min), jos muuta maksua ei ole kesken. Lahjakortti vapautuu siis normaalisti _expire_holdsissa.
--   5) uusi booking._checkout_late_paid_restore(bigint) + booking.payment_mark_paid: jos maksu tulee perille vasta, kun kassapito ehti vanhentua
--      ja tilaus perua (kaikki varaukset cancel_reason hold_expired, hold_kind checkout, peruttu enintään 24 h sitten, ei hyvityksiä),
--      tilaus palautetaan: lahjakortin palautettu osuus veloitetaan kortilta uudelleen (jos saldo riittää ja kortti on voimassa),
--      automaattinen arkistointi (auto:expired_unpaid) ja piilotus puretaan, varaukset palautetaan (kapasiteettitarkistus reservations_validate)
--      ja tilaus vahvistuu tavallista polkua. Jos jokin ehto ei täyty tai aika ei ole enää vapaa, kaikki palautus perutaan (alitransaktio)
--      ja käytös on kuten ennen (booking_263: tilaus pysyy peruttuna, MAKSU PERUTULLE TILAUKSELLE -merkintä, ilmoitus Tapiolle).
-- Numero 381 varattu PR:ää tehdessä; ajettu: DEV 20261205194450, PROD 20261205200920.
-- Rollback: rollbacks/20261205200920_booking_381_ROLLBACK.sql

-- 0) Esitarkistus: muutettavat funktiot ovat tuotannon versiota (def-md5)
do $pre$
declare v_bad text;
begin
  select string_agg(f || '=' || coalesce(m, 'puuttuu'), ', ') into v_bad from (
    select f, (select md5(pg_get_functiondef(to_regprocedure(f)))) m, e from (values
      ('booking._order_mp_inflight(bigint)', '15f53ed473122bd87b7b249f0b877c43'),
      ('booking._checkout_extend_hold(bigint)', '5bf4a9853410cf0c7bfb9dcb4563a92e'),
      ('booking.payment_mark_failed(text,text,text,jsonb)', '2dfe2d2c0757157be90484d60cef8046'),
      ('booking.payment_mark_paid(text,text,numeric,jsonb)', 'b35618b8cd17fa9e7c5902719d0804a2')) v(f, e)) x
   where m is distinct from e;
  if v_bad is not null then raise exception 'booking_381: funktio ei ole odotettu versio (%). Ei muutoksia.', v_bad; end if;
  if to_regprocedure('booking._montonio_wait_until(bigint)') is not null or to_regprocedure('booking._checkout_late_paid_restore(bigint)') is not null then
    raise exception 'booking_381: uusi funktio on jo olemassa. Ei muutoksia.';
  end if;
end $pre$;

-- 1) Keskeneräisen Montonio-maksun voimassaolo
create function booking._montonio_wait_until(p_order bigint) returns timestamptz
language sql stable security definer set search_path = '' as $function$
  select max(least(coalesce(p.link_expires_at, 'infinity'::timestamptz),
                   coalesce(nullif(p.raw ->> 'attempt_started_at', '')::timestamptz, p.created_at) + interval '60 minutes'))
    from booking.payments p
   where p.order_id = p_order and p.status = 'pending' and p.provider = 'montonio' and p.provider_ref is not null
     and p.provider_ref not like 'dryrun-%'
     and coalesce(p.raw ->> 'last_state', 'CREATED') in ('initiating', 'CREATED', 'PENDING', 'AUTHORIZED')
$function$;
revoke all on function booking._montonio_wait_until(bigint) from public, anon, authenticated;

-- 2) Kesken-tila: Montonio maksun voimassaolon loppuun (MobilePay ennallaan)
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
         -- booking_381: Montonio-maksu (esim. verkkopankki PENDING) on kesken maksurivin voimassaolon loppuun, enintään aloitus + 60 min
         (p.provider = 'montonio'
           and coalesce(p.raw ->> 'last_state', 'CREATED') in ('CREATED', 'PENDING', 'AUTHORIZED')
           and now() < least(coalesce(p.link_expires_at, 'infinity'::timestamptz),
                             coalesce(nullif(p.raw ->> 'attempt_started_at', '')::timestamptz, p.created_at) + interval '60 minutes'))
       ))
$function$;

-- 3) Pidon jatko: Montonio maksun voimassaolon loppuun
CREATE OR REPLACE FUNCTION booking._checkout_extend_hold(p_order bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare o booking.orders; v_to timestamptz; v_grace int; v_max int; v_mt timestamptz;
begin
  select * into o from booking.orders where id = p_order;
  if not found then return; end if;
  v_grace := booking._checkout_cfg_int('checkout_mobilepay_grace_minutes', 15, 0, 60);
  v_max := booking._checkout_cfg_int('checkout_mobilepay_max_wait_minutes', 30, 0, 120);
  -- booking_381: keskeneräinen Montonio-maksu pitää ajan maksun voimassaolon loppuun
  v_mt := booking._montonio_wait_until(p_order);
  if o.status = 'pending' and o.hold_kind is not distinct from 'checkout' then
    v_to := least(now() + make_interval(mins => v_grace),
                  o.created_at + make_interval(mins => booking._checkout_hold_minutes() + v_max));
    if v_mt is not null then
      v_to := greatest(v_to, least(v_mt, o.created_at + make_interval(mins => booking._checkout_hold_minutes() + 60)));
    end if;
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
end $function$;

-- 4) Epäonnistunut / peruttu Montonio-maksu: pidennetty kassapito lyhenee takaisin
CREATE OR REPLACE FUNCTION booking.payment_mark_failed(p_provider text, p_provider_ref text, p_status text DEFAULT 'failed'::text, p_raw jsonb DEFAULT NULL::jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_order bigint; v_to timestamptz;
begin
  with u as (
    update booking.payments set status = case when p_status in ('failed','cancelled') then p_status else 'failed' end,
           provider_status = p_status, raw = coalesce(p_raw, raw)
     where provider = p_provider and provider_ref = p_provider_ref and status = 'pending'
    returning order_id)
  select max(order_id) into v_order from u;
  -- booking_381: kassapito (checkout) palaa normaaliksi, kun Montonio-maksu ei ole enää kesken (lahjakortti vapautuu _expire_holdsissa)
  if v_order is not null and p_provider = 'montonio' and not booking._order_mp_inflight(v_order) then
    select greatest(o.created_at + make_interval(mins => booking._checkout_hold_minutes()), now() + interval '5 minutes') into v_to
      from booking.orders o where o.id = v_order and o.status = 'pending' and o.hold_kind is not distinct from 'checkout';
    if v_to is not null then
      update booking.reservations set hold_expires_at = v_to where order_id = v_order and status = 'pending' and hold_expires_at > v_to;
    end if;
  end if;
end $function$;

-- 5a) Myöhästynyt maksu vanhentuneelle kassapidolle: tilauksen palautus (alitransaktio; false = ei palautettu, ei muutoksia)
create function booking._checkout_late_paid_restore(p_order bigint) returns boolean
language plpgsql security definer set search_path = '' as $function$
declare o booking.orders; gp record; v_hold timestamptz := now() + interval '5 minutes';
begin
  select * into o from booking.orders where id = p_order for update;
  if not found or o.status <> 'cancelled' or o.hold_kind is distinct from 'checkout' or o.external_source is not null
     or o.cancelled_at is null or o.cancelled_at < now() - interval '24 hours'
     or (o.archived_at is not null and o.archive_reason is distinct from 'auto:expired_unpaid') then
    return false;
  end if;
  if not exists (select 1 from booking.reservations r where r.order_id = o.id)
     or exists (select 1 from booking.reservations r where r.order_id = o.id and (r.status <> 'cancelled' or r.cancel_reason is distinct from 'hold_expired'))
     or exists (select 1 from booking.refunds rf where rf.order_id = o.id) then
    return false;
  end if;
  -- kertakäyttökortin jäännöksen palautusta ei palauteta automaattisesti
  if exists (select 1 from booking.payments p join booking.gift_card_ledger l on l.payment_id = p.id
              where p.order_id = o.id and p.method = 'gift_card' and l.reason = 'single_order_forfeit') then
    return false;
  end if;
  begin
    update booking.orders
       set status = 'pending', cancelled_at = null,
           archived_at = null, archived_by = null, archive_reason = null,
           internal_note = coalesce(internal_note || E'\n', '') || 'MYÖHÄSTYNYT VERKKOMAKSU: kassapito ehti vanhentua ennen maksua; tilaus palautettiin ja vahvistettiin automaattisesti (asiakas sai aiemmin peruutusviestin).',
           external_meta = coalesce(external_meta, '{}'::jsonb) || jsonb_build_object('booking_381', jsonb_build_object(
             'restored_at', now(), 'prev_cancelled_at', o.cancelled_at, 'prev_archived_at', o.archived_at, 'prev_archive_reason', o.archive_reason))
     where id = o.id;
    -- kassapidon vanhetessa palautettu lahjakorttiosuus veloitetaan uudelleen (_checkout_release_gift_cards)
    for gp in select p.* from booking.payments p
               where p.order_id = o.id and p.method = 'gift_card' and p.status = 'cancelled' and p.gift_card_id is not null
                 and exists (select 1 from booking.gift_card_ledger l where l.payment_id = p.id and l.reason = 'refund' and l.note = 'Pito vanheni – osuus palautettu kortille')
               order by p.id for update loop
      if not exists (select 1 from booking.gift_cards g where g.id = gp.gift_card_id and g.status = 'active' and (g.valid_to is null or g.valid_to >= booking._gc_today())) then
        raise exception using errcode = 'BK381', message = 'gift_card_unavailable';
      end if;
      perform booking._gc_apply(gp.gift_card_id, -gp.amount, 'redemption', o.id, gp.id, 'Myöhästynyt verkkomaksu – tilaus palautettu');
      update booking.payments set status = 'paid', note = concat_ws(' | ', note, 'myöhästynyt verkkomaksu: osuus veloitettu kortilta uudelleen') where id = gp.id;
    end loop;
    update booking.reservations
       set status = 'pending', hold_expires_at = v_hold, cancelled_at = null, cancel_reason = null,
           hidden_at = case when hidden_reason = 'expired_unpaid_auto' then null else hidden_at end,
           hidden_reason = case when hidden_reason = 'expired_unpaid_auto' then null else hidden_reason end
     where order_id = o.id;
    insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, new_data)
    values (null, coalesce(booking._jwt_role(), 'service_role'), 'orders', o.id::text, 'LATE_PAID_ORDER_RESTORED',
            jsonb_build_object('order_no', o.order_no, 'prev_cancelled_at', o.cancelled_at, 'prev_archived_at', o.archived_at));
    update booking.email_outbox set status = 'skipped', last_error = 'booking_381: tilaus palautettu myöhästyneen maksun jälkeen'
     where order_id = o.id and kind = 'unpaid_booking_cancelled' and status = 'pending';
    return true;
  exception when others then
    -- mikä tahansa este (aika ei vapaa, kortin saldo ei riitä, ...) → palautus perutaan kokonaan, maksu kirjataan kuten ennen (booking_263)
    insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, new_data)
    values (null, coalesce(booking._jwt_role(), 'service_role'), 'orders', o.id::text, 'LATE_PAID_RESTORE_SKIPPED',
            jsonb_build_object('order_no', o.order_no, 'sqlstate', sqlstate, 'reason', left(sqlerrm, 300)));
    return false;
  end;
end $function$;
revoke all on function booking._checkout_late_paid_restore(bigint) from public, anon, authenticated;

-- 5b) payment_mark_paid: perutun kassapidon palautusyritys ennen booking_263-käsittelyä (muuten ennallaan)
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
  -- booking_381: kassapito ehti vanhentua kesken maksun → palautetaan tilaus, jos mahdollista (muuten booking_263 kuten ennen)
  if v_ostatus = 'cancelled' and booking._checkout_late_paid_restore(pay.order_id) then
    v_ostatus := 'pending';
  end if;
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
end $function$;
