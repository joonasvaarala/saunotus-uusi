-- booking_386_customer_auto_cancel_refund
-- Asiakkaan oma peruutus peruu ja hyvittää automaattisesti alkuperäiselle maksutavalle (flag customer_auto_cancel_enabled, oletus false).
-- Myöhästyneet peruutusyritykset kirjataan + ilmoitus Asiakaspalvelulle. svc_list_open_order_requests, svc_resolve_notification;
-- svc_resolve_order_request / admin_resolve_order_request ratkaisevat myös ilmoituksen. Kumppanikoodit: booking_385-adapteri.
-- Vartija: korvattavien funktioiden md5 pitää vastata tarkistettua lähtötilaa (DEV = PROD 6.12.2026).
do $guard$
declare r record; v_bad text := '';
begin
  for r in select * from (values
      ('booking.public_request_cancel(uuid,text)', '99139f708a2733dba1373759686f630c'),
      ('booking.public_cancel_booking(uuid)', 'e945c67903c5091e418131c16e667c04'),
      ('booking.svc_resolve_order_request(bigint,text,text,text)', '7629501c4fe4641a2e6ef14313b4367c'),
      ('booking.admin_resolve_order_request(bigint,text,text)', 'c49adfddf74f2705e95afb34be8df932'),
      ('booking._reservation_cancelled_mail(bigint)', '4a944f66279e4c82b3c4aa03707ad3da'),
      ('booking.refunds_stuck_sweep()', '99e243fb8152d476330a41439b4d925c')) as t(sig, md5) loop
    if to_regprocedure(r.sig) is null or md5(pg_get_functiondef(to_regprocedure(r.sig))) <> r.md5 then v_bad := v_bad || ' ' || r.sig; end if;
  end loop;
  -- kutsuttavat rajapinnat pitää löytyä (sisältöä ei lukita: booking_385 voi muuttaa niitä)
  for r in select * from (values ('booking.admin_cancel_order(bigint,text,jsonb,boolean,boolean)'), ('booking._customer_move_blocked(bigint)'),
      ('booking._order_mp_inflight(bigint)'), ('booking._gc_keep_allowed(booking.gift_cards)'), ('booking._payment_free_lines(bigint)'),
      ('booking._svc_ctx_begin()'), ('booking._svc_ctx_end()'), ('booking._enqueue_email(text,bigint,bigint,bigint,text,jsonb)'),
      ('booking._customer_cancel_deadline(bigint)'), ('booking._order_rl(text,uuid,integer,integer)'), ('booking._notify_staff(text,bigint,jsonb)')) as t(sig) loop
    if to_regprocedure(r.sig) is null then v_bad := v_bad || ' missing:' || r.sig; end if;
  end loop;
  if v_bad <> '' then raise exception 'booking_386 guard: lähtötila poikkeaa:%', v_bad; end if;
end $guard$;

-- booking_386: asiakkaan oma peruutus + automaattinen hyvitys alkuperäiselle maksutavalle (Joonas 6.12.2026 klo 15.12, välitti Asiakaspalvelu).
-- Feature flag booking.settings.customer_auto_cancel_enabled (oletus false): kun pois päältä, käytös on täsmälleen kuten ennen (peruutuspyyntö jonoon).
-- Rahamaksu (Montonio / Visma Pay, integraatio päällä) -> booking.refunds 'requested' olemassa olevan admin_refund-polun kautta (edge-funktio hoitaa maksupalvelun).
-- Oma lahjakortti (myös Johkusta siirretyt) -> palautus kortille (_gc_return_to_card, admin_cancel_order p_gift_card_keep = true).
-- Kumppanikoodi -> ei rahaa; arvo jää saldoksi booking_385:n vapautusfunktiolla (adapteri _auto_cancel_partner_credit). Jos 385 puuttuu -> ei automaattia (jonoon).
-- Kaikki muu (laskutettu, käteinen/tilisiirto/lasku, kesken oleva maksu tai hyvitys, luokittelematon tuote, siirretty vuoro, yksityisvuoro < 14 vrk, ...) -> jonoon kuten ennen.

insert into booking.settings(key, value, description, is_public)
values ('customer_auto_cancel_enabled', 'false'::jsonb,
        'booking_386: asiakkaan oma peruutus peruu ja hyvittää automaattisesti alkuperäiselle maksutavalle, kun peruutusehdot täyttyvät (false = peruutuspyyntö jonoon kuten ennen)', false),
       ('customer_cancel_late_notify', 'true'::jsonb,
        'booking_386: myöhästynyt peruutusyritys (alle customer_change_hours_before) kirjataan ja siitä tulee ilmoitus Asiakaspalvelulle', false)
on conflict (key) do nothing;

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

-- Myöhästynyt peruutusyritys: kirjaus + ilmoitus Asiakaspalvelulle (yksi ilmoitus / tilaus, toistot kasvattavat laskuria; ratkaistu avautuu uudelleen).
create or replace function booking._log_cancel_too_late(p_order_id bigint, p_source text, p_reason text)
returns void language plpgsql security definer set search_path to '' as $f$
declare o booking.orders; v_first timestamptz; v_dl timestamptz;
begin
  select * into o from booking.orders where id = p_order_id;
  if not found then return; end if;
  select min(r.starts_at) into v_first from booking.reservations r where r.order_id = o.id and booking._res_active(r.status, r.hold_expires_at) and r.ends_at > now();
  v_dl := booking._customer_cancel_deadline(o.id);
  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
  values (null, booking._jwt_role(), 'orders', o.id::text, 'CUSTOMER_CANCEL_TOO_LATE', null,
          jsonb_build_object('source', p_source, 'first_start', v_first, 'deadline', v_dl, 'has_reason', nullif(btrim(coalesce(p_reason, '')), '') is not null));
  if not coalesce((booking._setting('customer_cancel_late_notify', 'true'::jsonb) #>> '{}')::boolean, true) then return; end if;
  insert into booking.notifications_outbox(topic, target, ref_table, ref_id, dedupe_key, payload)
  values ('cancel_too_late', 'asiakaspalvelu', 'orders', o.id, 'cancel_too_late:' || o.id,
          jsonb_build_object('order_id', o.id, 'order_no', o.order_no, 'first_start', v_first, 'deadline', v_dl, 'source', p_source,
                             'reason', left(nullif(btrim(coalesce(p_reason, '')), ''), 1000), 'attempts', 1, 'last_attempt_at', now(),
                             'paid', booking._order_balance(o.id) -> 'net_paid', 'total', o.total_gross))
  on conflict (dedupe_key) do update
     set payload = booking.notifications_outbox.payload
                   || jsonb_build_object('attempts', coalesce((booking.notifications_outbox.payload ->> 'attempts')::int, 1) + 1, 'last_attempt_at', now(),
                                         'first_start', excluded.payload -> 'first_start', 'source', excluded.payload -> 'source')
                   || case when excluded.payload ->> 'reason' is not null then jsonb_build_object('reason', excluded.payload -> 'reason') else '{}'::jsonb end,
         status = case when booking.notifications_outbox.status = 'resolved' then 'new' else booking.notifications_outbox.status end,
         acked_at = case when booking.notifications_outbox.status = 'resolved' then null else booking.notifications_outbox.acked_at end,
         acked_by = case when booking.notifications_outbox.status = 'resolved' then null else booking.notifications_outbox.acked_by end,
         resolved_at = null, resolved_reason = null;
end $f$;

revoke all on function booking._auto_cancel_partner_credit_available() from public, anon, authenticated;
revoke all on function booking._auto_cancel_partner_credit(bigint, uuid) from public, anon, authenticated;
revoke all on function booking._auto_cancel_eval(bigint) from public, anon, authenticated;
revoke all on function booking._customer_auto_cancel(bigint, text) from public, anon, authenticated;
revoke all on function booking._log_cancel_too_late(bigint, text, text) from public, anon, authenticated;
-- public_request_cancel: sama allekirjoitus ja vanhat vastaukset; flag päällä + ehdot täyttyvät -> peruu ja hyvittää heti ({ok, auto:true, ...}).
-- Muuten peruutuspyyntö jonoon kuten ennen (payload.auto_fallback = syy). Myöhästynyt yritys kirjataan + ilmoitus Asiakaspalvelulle.
CREATE OR REPLACE FUNCTION booking.public_request_cancel(p_token uuid, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare o booking.orders; v_id bigint; v_at timestamptz; v_reason text := nullif(btrim(coalesce(p_reason, '')), ''); v_first timestamptz; v_bal jsonb;
  v_hours integer := coalesce((booking._setting('customer_change_hours_before', '48'::jsonb) #>> '{}')::int, 48);   -- booking_149
  v_auto jsonb; v_fb text;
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
    perform booking._log_cancel_too_late(o.id, 'public_request_cancel', v_reason);   -- booking_386
    return booking._order_err('cancel_too_late', format('Peruutus ei ole enää mahdollinen, koska vuoron alkuun on alle %s tuntia. Ota yhteyttä puhelimitse: 010 299 2866.', v_hours));
  end if;
  -- booking_386: automaattinen peruutus ja hyvitys
  if booking._flag_on('customer_auto_cancel_enabled') then
    v_auto := booking._customer_auto_cancel(o.id, v_reason);
    if coalesce((v_auto ->> 'ok')::boolean, false) then
      return jsonb_build_object('ok', true, 'auto', true, 'cancelled', true, 'order_kept', v_auto -> 'order_kept', 'refunds', v_auto -> 'refunds',
                                'request', jsonb_build_object('id', v_auto -> 'request_id', 'status', 'handled', 'created_at', v_auto -> 'request_created_at'));
    end if;
    v_fb := coalesce(v_auto ->> 'reason', v_auto ->> 'code', 'unknown');
  end if;
  insert into booking.order_requests(order_id, kind, reason, payload)
  values (o.id, 'cancel', v_reason, case when v_fb is not null then jsonb_build_object('auto_fallback', v_fb, 'auto_message', v_auto -> 'message') end)
  returning id, created_at into v_id, v_at;
  v_bal := booking._order_balance(o.id);
  perform booking._notify_staff('cancel_request', v_id, jsonb_build_object('request_id', v_id, 'order_id', o.id, 'order_no', o.order_no, 'first_start', v_first, 'total', o.total_gross, 'paid', v_bal -> 'net_paid', 'has_reason', v_reason is not null)
                                                       || case when v_fb is not null then jsonb_build_object('auto_fallback', v_fb) else '{}'::jsonb end);
  perform booking._enqueue_email('cancel_request_ack', o.id, null, null, 'cancel_ack:' || v_id);
  return jsonb_build_object('ok', true, 'request', jsonb_build_object('id', v_id, 'status', 'open', 'created_at', v_at))
         || case when v_fb is not null then jsonb_build_object('auto', false) else '{}'::jsonb end;
end $function$;

-- public_cancel_booking: maksamattoman (pending) varauksen peruutus kuten ennen. booking_386: vahvistettu tilaus + flag päällä -> automaattinen peruutus ja hyvitys
-- (ei jonoon tältä polulta; ei automaattia -> not_cancellable kuten ennen + auto_reason). Myöhästynyt yritys kirjataan.
CREATE OR REPLACE FUNCTION booking.public_cancel_booking(p_token uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare o booking.orders; n int; v_auto jsonb;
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
    -- booking_386: vahvistettu tilaus
    if o.status = 'confirmed' and o.external_source is null
       and exists (select 1 from booking.reservations r where r.order_id = o.id and booking._res_active(r.status, r.hold_expires_at) and r.ends_at > now()) then
      if booking._customer_cancel_deadline(o.id) < now() then
        perform booking._log_cancel_too_late(o.id, 'public_cancel_booking', null);
      elsif booking._flag_on('customer_auto_cancel_enabled') then
        if not booking._order_rl('req', p_token, (booking._setting('rl_order_req_per_10min', '6'::jsonb) #>> '{}')::int * 2, (booking._setting('rl_order_req_per_10min', '6'::jsonb) #>> '{}')::int) then
          return jsonb_build_object('ok', false, 'code', 'rate_limited', 'message', 'Liian monta yritystä, yritä hetken kuluttua uudelleen');
        end if;
        if not exists (select 1 from booking.order_requests q where q.order_id = o.id and q.kind = 'cancel' and q.status = 'open') then
          v_auto := booking._customer_auto_cancel(o.id, null);
          if coalesce((v_auto ->> 'ok')::boolean, false) then
            return jsonb_build_object('ok', true, 'auto', true, 'cancelled', true, 'order_kept', v_auto -> 'order_kept', 'refunds', v_auto -> 'refunds');
          end if;
        end if;
      end if;
    end if;
    return jsonb_build_object('ok', false, 'code', 'not_cancellable',
      'message', format('Vahvistetun varauksen peruutus tehdään sähköpostitse henkilökunnalle. Varausta voi muuttaa itse viimeistään %s tuntia ennen vuoron alkua.', v_hours))
      || case when v_auto is not null then jsonb_build_object('auto_reason', coalesce(v_auto ->> 'reason', v_auto ->> 'code')) else '{}'::jsonb end;
  end if;
  update booking.orders set status = 'cancelled', cancelled_at = now() where id = o.id and status = 'pending';
  update booking.payments set status = 'cancelled' where order_id = o.id and status = 'pending';
  perform booking._checkout_release_gift_cards(array[o.id]);   -- booking_54: lahjakorttiosamaksut palautetaan kortille
  return jsonb_build_object('ok', true);
end $function$;

-- Asiakassivun esikatselu ennen vahvistusta: mitä peruutus tekee (ei kirjoita mitään).
create or replace function booking.public_cancel_preview(p_token uuid)
returns jsonb language plpgsql stable security definer set search_path to '' as $f$
declare o booking.orders; v_ev jsonb; v_first timestamptz; v_dl timestamptz; v_mode text;
  v_hours integer := coalesce((booking._setting('customer_change_hours_before', '48'::jsonb) #>> '{}')::int, 48);
begin
  if p_token is null then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  select * into o from booking.orders where public_token = p_token;
  if not found then return jsonb_build_object('ok', false, 'code', 'not_found'); end if;
  select min(r.starts_at) into v_first from booking.reservations r where r.order_id = o.id and booking._res_active(r.status, r.hold_expires_at) and r.ends_at > now();
  v_dl := booking._customer_cancel_deadline(o.id);
  v_mode := case
    when o.external_source is not null or o.status <> 'confirmed' or v_first is null then 'closed'
    when exists (select 1 from booking.order_requests q where q.order_id = o.id and q.kind = 'cancel' and q.status = 'open') then 'request_exists'
    when v_dl < now() then 'too_late'
  end;
  if v_mode is null then
    v_ev := booking._auto_cancel_eval(o.id);
    v_mode := case when coalesce((v_ev ->> 'eligible')::boolean, false) then 'auto' else 'request' end;
  end if;
  return jsonb_build_object('ok', true, 'mode', v_mode, 'deadline', v_dl, 'hours_before', v_hours,
    'reason', case when v_mode = 'request' then v_ev ->> 'reason' end,
    'refunds', case when v_mode = 'auto' then jsonb_build_object(
        'money_total', (v_ev ->> 'money_total')::numeric,
        'gift_total', (v_ev ->> 'gift_total')::numeric,
        'gift', coalesce((select jsonb_agg(jsonb_build_object('amount', (g ->> 'amount')::numeric, 'code_last4', g ->> 'code_last4', 'valid_to', g ->> 'valid_to')) from jsonb_array_elements(v_ev -> 'gift') g), '[]'::jsonb),
        'partner_total', (v_ev ->> 'partner_total')::numeric) end);
end $f$;
revoke all on function booking.public_cancel_preview(uuid) from public;
grant execute on function booking.public_cancel_preview(uuid) to anon, authenticated, service_role;
-- Asiakaspalvelu: avoimet pyynnöt (ja myöhästyneet peruutusyritykset) yhdellä kutsulla. Vain luku.
create or replace function booking.svc_list_open_order_requests(p_kind text default null, p_limit integer default 50, p_include_late boolean default true)
returns jsonb language plpgsql stable security definer set search_path to '' as $f$
declare v_rows jsonb; v_late jsonb := '[]'::jsonb; v_lim int := greatest(1, least(coalesce(p_limit, 50), 200));
begin
  if p_kind is not null and p_kind not in ('cancel', 'change', 'refund_due') then perform booking._err('invalid_param', 'p_kind: cancel|change|refund_due|null'); end if;
  select coalesce(jsonb_agg(x.j order by x.created_at, x.id), '[]'::jsonb) into v_rows from (
    select q.id, q.created_at, jsonb_build_object(
             'request_id', q.id, 'kind', q.kind, 'created_at', q.created_at, 'reason', q.reason, 'payload', q.payload,
             'order_id', o.id, 'order_no', o.order_no, 'order_status', o.status, 'payment_status', o.payment_status,
             'customer_name', c.name, 'customer_email', c.email, 'customer_phone', c.phone,
             'total', o.total_gross, 'paid', (booking._order_balance(o.id) ->> 'net_paid')::numeric,
             'first_start', (select min(r.starts_at) from booking.reservations r where r.order_id = o.id and booking._res_active(r.status, r.hold_expires_at)),
             'cancel_deadline', booking._customer_cancel_deadline(o.id),
             'auto_fallback', q.payload ->> 'auto_fallback',
             'notification', (select jsonb_build_object('id', n.id, 'status', n.status, 'acked_at', n.acked_at, 'acked_by', n.acked_by)
                                from booking.notifications_outbox n where n.ref_table = 'order_requests' and n.ref_id = q.id order by n.id desc limit 1)) as j
      from booking.order_requests q join booking.orders o on o.id = q.order_id left join booking.customers c on c.id = o.customer_id
     where q.status = 'open' and (p_kind is null or q.kind = p_kind)
     order by q.created_at, q.id limit v_lim) x;
  if coalesce(p_include_late, true) then
    select coalesce(jsonb_agg(jsonb_build_object('notification_id', n.id, 'status', n.status, 'created_at', n.created_at, 'order_id', n.ref_id,
             'order_no', n.payload -> 'order_no', 'first_start', n.payload -> 'first_start', 'attempts', n.payload -> 'attempts',
             'last_attempt_at', n.payload -> 'last_attempt_at', 'reason', n.payload -> 'reason', 'paid', n.payload -> 'paid',
             'customer_name', c.name, 'customer_email', c.email, 'customer_phone', c.phone) order by n.created_at, n.id), '[]'::jsonb)
      into v_late
      from booking.notifications_outbox n left join booking.orders o on o.id = n.ref_id left join booking.customers c on c.id = o.customer_id
     where n.topic = 'cancel_too_late' and n.target = 'asiakaspalvelu' and n.status <> 'resolved';
  end if;
  return jsonb_build_object('ok', true, 'count', jsonb_array_length(v_rows), 'requests', v_rows,
                            'late_attempts', v_late, 'late_count', jsonb_array_length(v_late),
                            'auto_cancel_enabled', booking._flag_on('customer_auto_cancel_enabled'));
end $f$;

-- Pyynnön ratkaisu kuittaa myös siihen liittyvän ilmoituksen ratkaistuksi (ennen ilmoitusjono tiesi vain luettu/ei luettu).
CREATE OR REPLACE FUNCTION booking.svc_resolve_order_request(p_request_id bigint, p_resolution text, p_note text, p_actor text DEFAULT 'Asiakaspalvelu'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare q booking.order_requests; v_status text; v_n int := 0;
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
  -- booking_386: liittyvä ilmoitus ratkaistuksi
  update booking.notifications_outbox
     set status = 'resolved', resolved_at = now(), resolved_reason = left('request_' || v_status || ': ' || btrim(p_actor), 200),
         acked_at = coalesce(acked_at, now()), acked_by = coalesce(acked_by, left(btrim(p_actor), 60))
   where ref_table = 'order_requests' and ref_id = q.id and status <> 'resolved';
  get diagnostics v_n = row_count;
  return jsonb_build_object('ok', true, 'request_id', q.id, 'order_id', q.order_id, 'kind', q.kind, 'status', v_status,
    'order_no', (select order_no from booking.orders where id = q.order_id), 'notifications_resolved', v_n);
end $function$;

-- Asiakaspalvelun ilmoituksen (esim. myöhästynyt peruutusyritys) ratkaisu. Pyyntöön liittyvä ilmoitus ratkaistaan svc_resolve_order_request-kutsulla.
create or replace function booking.svc_resolve_notification(p_notification_id bigint, p_note text, p_actor text default 'Asiakaspalvelu')
returns jsonb language plpgsql security definer set search_path to '' as $f$
declare n booking.notifications_outbox;
begin
  if nullif(btrim(coalesce(p_note, '')), '') is null then perform booking._err('invalid_param', 'p_note pakollinen (mitä tehtiin)'); end if;
  if nullif(btrim(coalesce(p_actor, '')), '') is null then perform booking._err('invalid_param', 'p_actor pakollinen'); end if;
  select * into n from booking.notifications_outbox where id = p_notification_id for update;
  if not found then perform booking._err('not_found', 'Ilmoitusta ei löydy'); end if;
  if n.target <> 'asiakaspalvelu' then perform booking._err('forbidden', 'Vain Asiakaspalvelun ilmoitukset'); end if;
  if n.ref_table = 'order_requests' and exists (select 1 from booking.order_requests q where q.id = n.ref_id and q.status = 'open') then
    perform booking._err('request_open', 'Pyyntö on vielä auki: ratkaise se svc_resolve_order_request-kutsulla');
  end if;
  if n.status = 'resolved' then
    return jsonb_build_object('ok', true, 'notification_id', n.id, 'status', 'resolved', 'already', true);
  end if;
  update booking.notifications_outbox
     set status = 'resolved', resolved_at = now(), resolved_reason = left(btrim(p_note) || ' [' || btrim(p_actor) || ']', 500),
         acked_at = coalesce(acked_at, now()), acked_by = coalesce(acked_by, left(btrim(p_actor), 60))
   where id = n.id;
  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
  values (null, 'bot', 'notifications_outbox', n.id::text, 'SVC_RESOLVE_NOTIFICATION', jsonb_build_object('status', n.status, 'topic', n.topic),
          jsonb_build_object('note', btrim(p_note), 'actor', btrim(p_actor)));
  return jsonb_build_object('ok', true, 'notification_id', n.id, 'topic', n.topic, 'status', 'resolved', 'already', false);
end $f$;

revoke all on function booking.svc_list_open_order_requests(text, integer, boolean) from public, anon, authenticated;
revoke all on function booking.svc_resolve_notification(bigint, text, text) from public, anon, authenticated;
grant execute on function booking.svc_list_open_order_requests(text, integer, boolean) to service_role;
grant execute on function booking.svc_resolve_notification(bigint, text, text) to service_role;

-- Kertaluonteinen siivous: jo käsiteltyjen pyyntöjen ilmoitukset ratkaistuiksi.
update booking.notifications_outbox n
   set status = 'resolved', resolved_at = now(), resolved_reason = 'booking_386: request_' || q.status
  from booking.order_requests q
 where n.ref_table = 'order_requests' and n.ref_id = q.id and q.status <> 'open' and n.status <> 'resolved';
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
  -- booking_386: liittyvä ilmoitus ratkaistuksi
  update booking.notifications_outbox
     set status = 'resolved', resolved_at = now(), resolved_reason = 'request_' || case when p_action = 'approve' then 'handled' else 'rejected' end || ': hallinta',
         acked_at = coalesce(acked_at, now()), acked_by = coalesce(acked_by, 'hallinta')
   where ref_table = 'order_requests' and ref_id = q.id and status <> 'resolved';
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
    'order_kept', coalesce((e.payload ->> 'order_kept')::boolean, false),
    -- booking_386: kumppanikoodin arvo jäi saldoksi (booking_385) + automaattisen peruutuksen merkintä
    'partner_credit', coalesce(e.payload -> 'partner_credit', '[]'::jsonb),
    'partner_credit_total', coalesce((e.payload ->> 'partner_credit_total')::numeric, 0),
    'auto_cancel', coalesce((e.payload ->> 'auto_cancel')::boolean, false))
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
           (f.created_by is null and (f.reason = 'customer_reduce' or f.reason like 'Asiakkaan peruutus verkossa%')) as customer_initiated, p.method,
           floor(extract(epoch from f.updated_at))::bigint as since_epoch
      from booking.refunds f
      join booking.orders o on o.id = f.order_id
      join booking.payments p on p.id = f.payment_id
     where o.external_source is null and o.johku_order_no is null and o.source_channel is distinct from 'johku_import' and p.external_source is null
       and ((f.status = 'requested'
             and f.updated_at < now() - make_interval(hours => case when f.created_by is null and (f.reason = 'customer_reduce' or f.reason like 'Asiakkaan peruutus verkossa%') then v_cust else v_req end))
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
      || case when r.customer_initiated then ' Asiakkaan oma pienennys tai peruutus: asiakkaalle on kerrottu, että hyvitys on käsittelyssä.' else '' end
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
