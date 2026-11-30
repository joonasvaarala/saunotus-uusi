-- booking_351: Asiakaspalvelu-botin varausmuutokset hallinnan admin_*-funktioiden kautta (Joonas 29.11.2026 t371u).
-- Botin oikeuskonteksti: svc_*-kääre (vain service_role) avaa transaktiokohtaisen kontekstin, jossa has_permission() palauttaa
-- true VAIN oikeuksille bookings.manage, payments.refund ja payments.manage, ja is_staff() true. Konteksti on GUC booking.svc_ctx,
-- jonka arvo on sha256(salaisuus:backend_pid:transaktion alku). Salaisuus on taulussa, jota vain postgres lukee, joten
-- arvoa ei voi väärentää set_configilla. bookings.override, admin-rooli (current_staff_role) ja is_admin eivät muutu.
-- Hallinnan funktiot ennallaan; henkilökunnan oikeudet ennallaan (lisäehto on tosi vain kontekstissa).

create table if not exists booking._svc_ctx_secret (
  id int primary key default 1 check (id = 1),
  secret text not null default (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')),
  created_at timestamptz not null default now()
);
alter table booking._svc_ctx_secret enable row level security;
revoke all on table booking._svc_ctx_secret from public, anon, authenticated, service_role;
insert into booking._svc_ctx_secret(id) values (1) on conflict (id) do nothing;

create or replace function booking._svc_ctx_token()
returns text
language sql
stable
security definer
set search_path = ''
as $function$
  select encode(sha256(convert_to(s.secret || ':' || pg_backend_pid()::text || ':' || extract(epoch from now())::text, 'UTF8')), 'hex')
    from booking._svc_ctx_secret s where s.id = 1
$function$;

create or replace function booking._svc_ctx_active()
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare v text := current_setting('booking.svc_ctx', true);
begin
  if v is null or v = '' then return false; end if;
  return v = booking._svc_ctx_token();
end $function$;

create or replace function booking._svc_ctx_begin()
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  perform set_config('booking.svc_ctx', booking._svc_ctx_token(), true);
end $function$;

create or replace function booking._svc_ctx_end()
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  perform set_config('booking.svc_ctx', '', true);
end $function$;

revoke all on function booking._svc_ctx_token() from public, anon, authenticated, service_role;
revoke all on function booking._svc_ctx_active() from public, anon, authenticated, service_role;
revoke all on function booking._svc_ctx_begin() from public, anon, authenticated, service_role;
revoke all on function booking._svc_ctx_end() from public, anon, authenticated, service_role;

-- has_permission / is_staff: alkuperäinen ehto ensin, botin konteksti lisäehtona (rajattu lista)
create or replace function booking.has_permission(p_permission text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (select 1 from booking.role_permissions rp
                  where rp.role_code = booking.current_staff_role() and rp.permission = p_permission)
      or (p_permission in ('bookings.manage', 'payments.refund', 'payments.manage') and booking._svc_ctx_active())
$function$;

create or replace function booking.is_staff()
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select booking.current_staff_role() is not null or booking._svc_ctx_active()
$function$;

-- yhteiset apurit botin kääreille
create or replace function booking._svc_bot_args(p_note text, p_actor text)
returns text
language plpgsql
stable
set search_path = ''
as $function$
begin
  if nullif(btrim(coalesce(p_note, '')), '') is null then perform booking._err('note_required', 'Anna syy (p_note)'); end if;
  if nullif(btrim(coalesce(p_actor, '')), '') is null then perform booking._err('actor_required', 'Anna tekijä (p_actor)'); end if;
  return btrim(p_actor);
end $function$;

create or replace function booking._svc_bot_audit(p_action text, p_table text, p_pk text, p_old jsonb, p_new jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
  values (null, 'bot', p_table, p_pk, p_action, p_old, coalesce(p_new, '{}'::jsonb));
end $function$;

create or replace function booking._svc_bot_note(p_order_id bigint, p_actor text, p_text text)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  update booking.orders
     set internal_note = concat_ws(E'\n', internal_note, to_char(now() at time zone booking._tz(), 'YYYY-MM-DD HH24:MI') || ' ' || p_actor || ': ' || p_text)
   where id = p_order_id;
end $function$;

revoke all on function booking._svc_bot_args(text, text) from public, anon, authenticated, service_role;
revoke all on function booking._svc_bot_audit(text, text, text, jsonb, jsonb) from public, anon, authenticated, service_role;
revoke all on function booking._svc_bot_note(bigint, text, text) from public, anon, authenticated, service_role;

create or replace function booking.svc_change_booking(
  p_order_no bigint,
  p_reservation_id bigint,
  p_note text,
  p_actor text,
  p_persons integer default null,
  p_rule_id bigint default null,
  p_date date default null,
  p_refund_amount numeric default null,
  p_refund_reason text default null,
  p_preview boolean default false,
  p_notify_customer boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_actor text := nullif(btrim(coalesce(p_actor, '')), '');
  o booking.orders; r booking.reservations; v_pre jsonb; v_out jsonb; v_req jsonb;
begin
  if v_note is null then perform booking._err('note_required', 'Anna syy (p_note)'); end if;
  if v_actor is null then perform booking._err('actor_required', 'Anna tekijä (p_actor)'); end if;
  if p_order_no is null then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  if p_reservation_id is null then perform booking._err('no_reservation', 'Anna varauksen id (p_reservation_id)'); end if;
  if p_rule_id is null and p_date is null and p_persons is null then perform booking._err('invalid_change', 'Ei muutettavaa'); end if;
  if p_persons is not null and p_persons < 1 then perform booking._err('invalid_persons', 'Henkilömäärän pitää olla vähintään 1'); end if;
  select * into o from booking.orders where order_no = p_order_no;
  if not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  select * into r from booking.reservations x where x.id = p_reservation_id;
  if not found or r.order_id is distinct from o.id then perform booking._err('reservation_not_in_order', 'Varaus ei kuulu tälle tilaukselle'); end if;

  v_req := jsonb_build_object('persons', p_persons, 'rule_id', p_rule_id, 'date', p_date, 'refund_amount', p_refund_amount,
                              'refund_reason', p_refund_reason, 'notify_customer', coalesce(p_notify_customer, false));
  v_pre := booking._change_booking_preview_data(r.id, p_rule_id, p_date, p_persons, true);

  if coalesce(p_preview, false) then
    -- ei kirjoituksia: vain STABLE-funktioita
    return v_pre || jsonb_build_object('preview', true, 'order_no', o.order_no, 'request', v_req);
  end if;

  -- booking_351: botin oikeuskonteksti (hyvitys kulkee _do_refunds → admin_refund, joka vaatii payments.refund)
  perform booking._svc_ctx_begin();
  v_out := booking._change_booking_apply(r.id, p_rule_id, p_date, p_persons, false, false, null, null,
                                         p_refund_amount, p_refund_reason, coalesce(p_notify_customer, false),
                                         false, null, 'bot', 'SVC_CHANGE_BOOKING', 'svc_change');
  perform booking._svc_ctx_end();

  update booking.orders
     set internal_note = concat_ws(E'\n', internal_note, to_char(now() at time zone booking._tz(), 'YYYY-MM-DD HH24:MI') || ' ' || v_actor
           || ': varaus ' || r.id || ' muutettu (' || concat_ws(', ',
                case when p_persons is not null then 'henkilöt ' || r.persons || '→' || p_persons end,
                case when p_rule_id is not null then 'vuoro ' || coalesce(r.rule_id::text, '-') || '→' || p_rule_id || ' ' || p_date end,
                case when p_refund_amount is not null then 'hyvitys ' || coalesce(v_out ->> 'refunded_total', '0') || ' €' end)
           || '), summa ' || coalesce(v_pre ->> 'old_total', '?') || ' → ' || coalesce(v_out ->> 'total', '?') || ' €. Syy: ' || v_note)
   where id = o.id;

  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
  values (null, 'bot', 'reservations', r.id::text, 'SVC_CHANGE_BOOKING_REQUEST',
          jsonb_build_object('order_no', o.order_no, 'persons', r.persons, 'rule_id', r.rule_id, 'starts_at', r.starts_at, 'total', o.total_gross),
          jsonb_build_object('order_no', o.order_no, 'by', v_actor, 'note', v_note, 'request', v_req, 'result', v_out));

  return v_out || jsonb_build_object('preview', false, 'order_no', o.order_no, 'request', v_req);
end $function$;


-- ============ (3a) yksittäisen varauksen peruutus hyvitysvalinnoin: admin_cancel_reservation ============
create or replace function booking.svc_cancel_booking(
  p_order_no bigint, p_reservation_id bigint, p_note text, p_actor text,
  p_refund boolean default false, p_refund_amount numeric default null, p_gift_card_keep boolean default null,
  p_refund_reason text default null, p_preview boolean default false, p_notify_customer boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare v_actor text; o booking.orders; r booking.reservations; v_out jsonb; v_req jsonb;
begin
  v_actor := booking._svc_bot_args(p_note, p_actor);
  select * into o from booking.orders where order_no = p_order_no;
  if p_order_no is null or not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  select * into r from booking.reservations x where x.id = p_reservation_id;
  if p_reservation_id is null or not found or r.order_id is distinct from o.id then perform booking._err('reservation_not_in_order', 'Varaus ei kuulu tälle tilaukselle'); end if;
  v_req := jsonb_build_object('refund', coalesce(p_refund, false), 'refund_amount', p_refund_amount, 'gift_card_keep', p_gift_card_keep,
                              'refund_reason', p_refund_reason, 'notify_customer', coalesce(p_notify_customer, false));
  perform booking._svc_ctx_begin();
  if coalesce(p_preview, false) then
    v_out := jsonb_build_object('ok', true, 'preview', true, 'order_no', o.order_no, 'reservation_id', r.id, 'request', v_req,
               'options', booking.admin_reservation_cancel_options(r.id),
               'refund_plan', booking.admin_reservation_refund_preview(r.id),
               'refund_info', booking.admin_order_refund_info(o.id));
    perform booking._svc_ctx_end();
    return v_out;
  end if;
  v_out := booking.admin_cancel_reservation(r.id, btrim(p_note), coalesce(p_refund, false), p_refund_reason, p_gift_card_keep,
                                            coalesce(p_notify_customer, false), p_refund_amount);
  perform booking._svc_ctx_end();
  perform booking._svc_bot_note(o.id, v_actor, 'varaus ' || r.id || ' peruttu'
    || case when (v_out ->> 'refunded_total')::numeric > 0 then ', hyvitetty ' || (v_out ->> 'refunded_total') || ' €' else ', ei rahahyvitystä' end
    || case when jsonb_array_length(coalesce(v_out -> 'gift_card', '[]'::jsonb)) > 0
            then case when p_gift_card_keep then ', lahjakorttiosuus palautettu kortille' else ', lahjakorttiosuus ei jäänyt voimaan' end else '' end
    || '. Syy: ' || btrim(p_note));
  perform booking._svc_bot_audit('SVC_CANCEL_BOOKING', 'reservations', r.id::text,
    jsonb_build_object('order_no', o.order_no, 'status', r.status),
    jsonb_build_object('order_no', o.order_no, 'by', v_actor, 'note', btrim(p_note), 'request', v_req, 'result', v_out));
  return v_out || jsonb_build_object('preview', false, 'order_no', o.order_no, 'request', v_req);
end $function$;

-- ============ (3b) koko tilauksen peruutus hyvitysvalinnoin: admin_cancel_order ============
create or replace function booking.svc_cancel_order(
  p_order_no bigint, p_note text, p_actor text,
  p_refund jsonb default null, p_refund_all boolean default false, p_gift_card_keep boolean default null,
  p_preview boolean default false, p_notify_customer boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare v_actor text; o booking.orders; v_out jsonb; v_info jsonb; v_refund jsonb := p_refund; v_req jsonb;
begin
  v_actor := booking._svc_bot_args(p_note, p_actor);
  select * into o from booking.orders where order_no = p_order_no;
  if p_order_no is null or not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  if coalesce(p_refund_all, false) and p_refund is not null then perform booking._err('invalid_param', 'Anna joko p_refund tai p_refund_all, ei molempia'); end if;
  perform booking._svc_ctx_begin();
  v_info := booking.admin_order_refund_info(o.id);
  if coalesce(p_refund_all, false) then
    -- hallinnan "hyvitä kaikki": jokainen rahamaksu (kind = refundable) sen hyvitettävissä olevalla määrällä (cap)
    select coalesce(jsonb_agg(jsonb_build_object('payment_id', (e ->> 'payment_id')::bigint, 'amount', round((e ->> 'cap')::numeric, 2))
                              order by (e ->> 'payment_id')::bigint), '[]'::jsonb)
      into v_refund from jsonb_array_elements(coalesce(v_info -> 'payments', '[]'::jsonb)) e
     where e ->> 'kind' = 'refundable' and coalesce((e ->> 'cap')::numeric, 0) >= 0.05;
  end if;
  v_req := jsonb_build_object('refund', v_refund, 'refund_all', coalesce(p_refund_all, false), 'gift_card_keep', p_gift_card_keep,
                              'notify_customer', coalesce(p_notify_customer, false));
  if coalesce(p_preview, false) then
    perform booking._svc_ctx_end();
    return jsonb_build_object('ok', true, 'preview', true, 'order_no', o.order_no, 'request', v_req, 'refund_info', v_info);
  end if;
  v_out := booking.admin_cancel_order(o.id, btrim(p_note), v_refund, coalesce(p_notify_customer, false), p_gift_card_keep);
  perform booking._svc_ctx_end();
  perform booking._svc_bot_note(o.id, v_actor, 'tilaus peruttu (varaukset ' || coalesce((v_out -> 'cancelled_reservations')::text, '[]') || ')'
    || case when coalesce((v_out ->> 'refunded_total')::numeric, 0) > 0 then ', hyvitetty ' || (v_out ->> 'refunded_total') || ' €' else ', ei rahahyvitystä' end
    || '. Syy: ' || btrim(p_note));
  perform booking._svc_bot_audit('SVC_CANCEL_ORDER', 'orders', o.id::text,
    jsonb_build_object('order_no', o.order_no, 'status', o.status, 'payment_status', o.payment_status, 'total', o.total_gross),
    jsonb_build_object('order_no', o.order_no, 'by', v_actor, 'note', btrim(p_note), 'request', v_req, 'result', v_out));
  return v_out || jsonb_build_object('preview', false, 'order_no', o.order_no, 'request', v_req);
end $function$;

-- ============ (2) maksun (osa)hyvitys ilman varausmuutosta: _do_refunds → admin_refund ============
create or replace function booking.svc_refund_payment(
  p_order_no bigint, p_payment_id bigint, p_amount numeric, p_note text, p_actor text,
  p_lines jsonb default null, p_preview boolean default false, p_notify_customer boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare v_actor text; o booking.orders; pay booking.payments; v_out jsonb; v_req jsonb; v_plan jsonb; v_code text; v_msg text;
begin
  v_actor := booking._svc_bot_args(p_note, p_actor);
  select * into o from booking.orders where order_no = p_order_no;
  if p_order_no is null or not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  select * into pay from booking.payments where id = p_payment_id;
  if p_payment_id is null or not found or pay.order_id is distinct from o.id then perform booking._err('not_found', 'Maksua ei löydy tältä tilaukselta'); end if;
  if booking._order_invoice_locked(o.id) then
    perform booking._err('order_invoiced', 'Tilaus on laskutettu: rivejä ja maksuja ei voi muuttaa. Tee korjaus hyvityslaskulla.');
  end if;
  v_plan := jsonb_build_array(jsonb_build_object('payment_id', pay.id, 'provider', pay.provider, 'amount', p_amount)
                               || case when p_lines is not null then jsonb_build_object('lines', p_lines) else '{}'::jsonb end);
  v_req := jsonb_build_object('payment_id', pay.id, 'amount', p_amount, 'lines', p_lines, 'notify_customer', coalesce(p_notify_customer, false));
  perform booking._svc_ctx_begin();
  if coalesce(p_preview, false) then
    -- kuivaharjoitus: sama kutsu alitransaktiossa, joka perutaan aina
    begin
      v_out := booking._do_refunds(v_plan, btrim(p_note), coalesce(p_notify_customer, false)) || jsonb_build_object('ok', true, 'balance_after', booking._order_balance(o.id));
      raise exception using errcode = 'BKDRY', message = v_out::text;
    exception
      when sqlstate 'BKDRY' then get stacked diagnostics v_msg = message_text; v_out := v_msg::jsonb;
      when sqlstate 'BK001' then get stacked diagnostics v_code = pg_exception_detail, v_msg = message_text;
        v_out := jsonb_build_object('ok', false, 'error_code', v_code, 'message', v_msg);
    end;
    v_out := jsonb_build_object('ok', v_out -> 'ok', 'preview', true, 'order_no', o.order_no, 'request', v_req, 'dry_run', v_out,
                                'refund_info', booking.admin_order_refund_info(o.id));
    perform booking._svc_ctx_end();
    return v_out;
  end if;
  perform 1 from booking.orders where id = o.id for update;
  v_out := booking._do_refunds(v_plan, btrim(p_note), coalesce(p_notify_customer, false));
  perform booking._svc_ctx_end();
  perform booking._svc_bot_note(o.id, v_actor, 'hyvitys ' || (v_out ->> 'total') || ' € maksusta ' || pay.id || ' (' || pay.provider || '). Syy: ' || btrim(p_note));
  perform booking._svc_bot_audit('SVC_REFUND_PAYMENT', 'payments', pay.id::text,
    jsonb_build_object('order_no', o.order_no, 'status', pay.status, 'refunded_amount', pay.refunded_amount),
    jsonb_build_object('order_no', o.order_no, 'by', v_actor, 'note', btrim(p_note), 'request', v_req, 'result', v_out));
  return jsonb_build_object('ok', true, 'preview', false, 'order_no', o.order_no, 'refunds', v_out -> 'refunds', 'refunded_total', v_out -> 'total',
                            'balance', booking._order_balance(o.id), 'request', v_req);
end $function$;

-- ============ (5a) rivien / varausten / lisäpalveluiden lisäys tilaukseen: admin_add_to_order ============
create or replace function booking.svc_add_order_items(
  p_order_no bigint, p_items jsonb, p_note text, p_actor text,
  p_create_link boolean default false, p_preview boolean default false, p_notify_customer boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare v_actor text; o booking.orders; v_out jsonb; v_req jsonb; v_code text; v_msg text;
begin
  v_actor := booking._svc_bot_args(p_note, p_actor);
  select * into o from booking.orders where order_no = p_order_no;
  if p_order_no is null or not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  v_req := jsonb_build_object('items', p_items, 'create_link', coalesce(p_create_link, false), 'notify_customer', coalesce(p_notify_customer, false));
  perform booking._svc_ctx_begin();
  if coalesce(p_preview, false) then
    begin
      v_out := booking.admin_add_to_order(o.id, p_items, false, false, null);
      raise exception using errcode = 'BKDRY', message = v_out::text;
    exception
      when sqlstate 'BKDRY' then get stacked diagnostics v_msg = message_text; v_out := v_msg::jsonb;
      when sqlstate 'BK001' then get stacked diagnostics v_code = pg_exception_detail, v_msg = message_text;
        v_out := jsonb_build_object('ok', false, 'error_code', v_code, 'message', v_msg);
    end;
    perform booking._svc_ctx_end();
    return jsonb_build_object('ok', v_out -> 'ok', 'preview', true, 'order_no', o.order_no, 'request', v_req, 'dry_run', v_out,
                              'balance_now', booking._order_balance(o.id));
  end if;
  -- p_notify_customer = maksulinkkiviesti (admin_add_to_order: p_send_email luo myös linkin)
  v_out := booking.admin_add_to_order(o.id, p_items, coalesce(p_create_link, false), coalesce(p_notify_customer, false), null);
  perform booking._svc_ctx_end();
  perform booking._svc_bot_note(o.id, v_actor, 'lisätty tilaukseen ' || coalesce(v_out ->> 'added_total', '0') || ' €: '
    || coalesce((select string_agg(e ->> 'name', ', ') from jsonb_array_elements(coalesce(v_out -> 'added', '[]'::jsonb)) e), '-')
    || case when v_out -> 'payment' is not null and v_out -> 'payment' <> 'null'::jsonb then ', maksulinkki ' || coalesce(v_out -> 'payment' ->> 'amount', '?') || ' €' else '' end
    || '. Syy: ' || btrim(p_note));
  perform booking._svc_bot_audit('SVC_ADD_ORDER_ITEMS', 'orders', o.id::text,
    jsonb_build_object('order_no', o.order_no, 'total', o.total_gross),
    jsonb_build_object('order_no', o.order_no, 'by', v_actor, 'note', btrim(p_note), 'request', v_req, 'result', v_out));
  return v_out || jsonb_build_object('preview', false, 'order_no', o.order_no, 'request', v_req);
end $function$;

-- ============ (5b) varauksen lisäpalvelut (lisäys/poisto/määrä): admin_set_reservation_addons ============
create or replace function booking.svc_set_reservation_addons(
  p_order_no bigint, p_reservation_id bigint, p_addons jsonb, p_note text, p_actor text,
  p_create_link boolean default false, p_preview boolean default false, p_notify_customer boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare v_actor text; o booking.orders; r booking.reservations; v_out jsonb; v_req jsonb; v_link jsonb; v_code text; v_msg text; v_old jsonb;
begin
  v_actor := booking._svc_bot_args(p_note, p_actor);
  select * into o from booking.orders where order_no = p_order_no;
  if p_order_no is null or not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  select * into r from booking.reservations x where x.id = p_reservation_id;
  if p_reservation_id is null or not found or r.order_id is distinct from o.id then perform booking._err('reservation_not_in_order', 'Varaus ei kuulu tälle tilaukselle'); end if;
  select coalesce(jsonb_agg(jsonb_build_object('item_id', i.id, 'addon_id', i.addon_id, 'name', i.product_name, 'quantity', i.quantity, 'line_total', i.line_total_gross) order by i.id), '[]'::jsonb)
    into v_old from booking.order_items i where i.parent_item_id = r.order_item_id and i.kind = 'addon';
  v_req := jsonb_build_object('addons', p_addons, 'create_link', coalesce(p_create_link, false), 'notify_customer', coalesce(p_notify_customer, false));
  perform booking._svc_ctx_begin();
  if coalesce(p_preview, false) then
    begin
      v_out := booking.admin_set_reservation_addons(r.id, p_addons)
               || jsonb_build_object('addons_after', (select coalesce(jsonb_agg(jsonb_build_object('addon_id', i.addon_id, 'name', i.product_name, 'quantity', i.quantity, 'line_total', i.line_total_gross) order by i.id), '[]'::jsonb)
                                                        from booking.order_items i where i.parent_item_id = r.order_item_id and i.kind = 'addon'),
                                     'balance_after', booking._order_balance(o.id));
      raise exception using errcode = 'BKDRY', message = v_out::text;
    exception
      when sqlstate 'BKDRY' then get stacked diagnostics v_msg = message_text; v_out := v_msg::jsonb;
      when sqlstate 'BK001' then get stacked diagnostics v_code = pg_exception_detail, v_msg = message_text;
        v_out := jsonb_build_object('ok', false, 'error_code', v_code, 'message', v_msg);
    end;
    perform booking._svc_ctx_end();
    return jsonb_build_object('ok', v_out -> 'ok', 'preview', true, 'order_no', o.order_no, 'reservation_id', r.id, 'request', v_req,
                              'addons_before', v_old, 'dry_run', v_out);
  end if;
  v_out := booking.admin_set_reservation_addons(r.id, p_addons);
  if coalesce(p_create_link, false) or coalesce(p_notify_customer, false) then
    begin
      v_link := booking.admin_create_payment_link(o.id, coalesce(p_notify_customer, false), null, null);
    exception when sqlstate 'BK001' then
      get stacked diagnostics v_code = pg_exception_detail, v_msg = message_text;
      if v_code is distinct from 'nothing_to_pay' then raise; end if;
      v_link := null;
    end;
  end if;
  perform booking._svc_ctx_end();
  perform booking._svc_bot_note(o.id, v_actor, 'varauksen ' || r.id || ' lisäpalvelut asetettu, tilauksen summa ' || coalesce(v_out ->> 'total', '?') || ' €'
    || case when v_link is not null then ', maksulinkki ' || coalesce(v_link ->> 'amount', '?') || ' €' else '' end || '. Syy: ' || btrim(p_note));
  perform booking._svc_bot_audit('SVC_SET_RESERVATION_ADDONS', 'reservations', r.id::text,
    jsonb_build_object('order_no', o.order_no, 'addons', v_old, 'total', o.total_gross),
    jsonb_build_object('order_no', o.order_no, 'by', v_actor, 'note', btrim(p_note), 'request', v_req, 'result', v_out, 'payment_link', v_link - 'lines'));
  return v_out || jsonb_build_object('preview', false, 'order_no', o.order_no, 'reservation_id', r.id, 'request', v_req,
                                     'payment', case when v_link is null then null else v_link - 'lines' end,
                                     'email_queued', coalesce((v_link ->> 'email_queued')::boolean, false),
                                     'balance', booking._order_balance(o.id));
end $function$;

-- ============ (6a) maksamattoman tilauksen poisto (arkistointi): admin_delete_unpaid_order ============
create or replace function booking.svc_delete_unpaid_order(
  p_order_no bigint, p_note text, p_actor text, p_preview boolean default false, p_notify_customer boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare v_actor text; o booking.orders; v_out jsonb; v_req jsonb;
begin
  v_actor := booking._svc_bot_args(p_note, p_actor);
  select * into o from booking.orders where order_no = p_order_no;
  if p_order_no is null or not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  v_req := jsonb_build_object('notify_customer', coalesce(p_notify_customer, false));
  perform booking._svc_ctx_begin();
  if coalesce(p_preview, false) then
    v_out := booking.admin_order_delete_check(o.id);
    perform booking._svc_ctx_end();
    return v_out || jsonb_build_object('preview', true, 'request', v_req);
  end if;
  v_out := booking.admin_delete_unpaid_order(o.id, left(v_actor || ': ' || btrim(p_note), 500), coalesce(p_notify_customer, false));
  perform booking._svc_ctx_end();
  perform booking._svc_bot_audit('SVC_DELETE_UNPAID_ORDER', 'orders', o.id::text,
    jsonb_build_object('order_no', o.order_no, 'status', o.status, 'payment_status', o.payment_status),
    jsonb_build_object('order_no', o.order_no, 'by', v_actor, 'note', btrim(p_note), 'request', v_req, 'result', v_out));
  return v_out || jsonb_build_object('preview', false, 'request', v_req);
end $function$;

-- ============ (6b) varauksen tila (vahvistettu / toteutunut / ei saapunut): admin_set_reservation_status ============
-- Peruutus EI tällä (se ohittaisi lahjakortti- ja hyvitysvalinnat): käytä svc_cancel_booking / svc_cancel_reservation.
create or replace function booking.svc_set_reservation_status(
  p_order_no bigint, p_reservation_id bigint, p_status text, p_note text, p_actor text,
  p_preview boolean default false, p_notify_customer boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare v_actor text; o booking.orders; r booking.reservations; v_out jsonb; v_req jsonb; v_code text; v_msg text;
begin
  v_actor := booking._svc_bot_args(p_note, p_actor);
  if coalesce(p_notify_customer, false) then perform booking._err('notify_not_supported', 'Tilamuutoksesta ei lähde asiakasviestiä'); end if;
  if p_status is null or p_status not in ('confirmed', 'completed', 'no_show') then
    perform booking._err('invalid_status', 'Sallitut tilat: confirmed, completed, no_show (peruutus: svc_cancel_booking)');
  end if;
  select * into o from booking.orders where order_no = p_order_no;
  if p_order_no is null or not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  select * into r from booking.reservations x where x.id = p_reservation_id;
  if p_reservation_id is null or not found or r.order_id is distinct from o.id then perform booking._err('reservation_not_in_order', 'Varaus ei kuulu tälle tilaukselle'); end if;
  if o.archived_at is not null then perform booking._err('order_archived', 'Poistettua tilausta ei voi muuttaa'); end if;
  v_req := jsonb_build_object('status', p_status);
  perform booking._svc_ctx_begin();
  if coalesce(p_preview, false) then
    begin
      v_out := booking.admin_set_reservation_status(r.id, p_status, btrim(p_note))
               || jsonb_build_object('reservation_status_after', (select status from booking.reservations where id = r.id),
                                     'order_status_after', (select status from booking.orders where id = o.id));
      raise exception using errcode = 'BKDRY', message = v_out::text;
    exception
      when sqlstate 'BKDRY' then get stacked diagnostics v_msg = message_text; v_out := v_msg::jsonb;
      when sqlstate 'BK001' then get stacked diagnostics v_code = pg_exception_detail, v_msg = message_text;
        v_out := jsonb_build_object('ok', false, 'error_code', v_code, 'message', v_msg);
    end;
    perform booking._svc_ctx_end();
    return jsonb_build_object('ok', v_out -> 'ok', 'preview', true, 'order_no', o.order_no, 'reservation_id', r.id,
                              'status_before', r.status, 'order_status_before', o.status, 'request', v_req, 'dry_run', v_out);
  end if;
  v_out := booking.admin_set_reservation_status(r.id, p_status, btrim(p_note));
  perform booking._svc_ctx_end();
  perform booking._svc_bot_note(o.id, v_actor, 'varauksen ' || r.id || ' tila ' || r.status || ' → ' || p_status || '. Syy: ' || btrim(p_note));
  perform booking._svc_bot_audit('SVC_SET_RESERVATION_STATUS', 'reservations', r.id::text,
    jsonb_build_object('order_no', o.order_no, 'status', r.status, 'order_status', o.status),
    jsonb_build_object('order_no', o.order_no, 'by', v_actor, 'note', btrim(p_note), 'request', v_req, 'result', v_out,
                       'order_status', (select status from booking.orders where id = o.id)));
  return v_out || jsonb_build_object('preview', false, 'order_no', o.order_no, 'reservation_id', r.id, 'status', p_status,
                                     'order_status', (select status from booking.orders where id = o.id));
end $function$;

-- oikeudet: vain service_role
do $$
declare f text;
begin
  foreach f in array array[
    'booking.svc_change_booking(bigint, bigint, text, text, integer, bigint, date, numeric, text, boolean, boolean)',
    'booking.svc_cancel_booking(bigint, bigint, text, text, boolean, numeric, boolean, text, boolean, boolean)',
    'booking.svc_cancel_order(bigint, text, text, jsonb, boolean, boolean, boolean, boolean)',
    'booking.svc_refund_payment(bigint, bigint, numeric, text, text, jsonb, boolean, boolean)',
    'booking.svc_add_order_items(bigint, jsonb, text, text, boolean, boolean, boolean)',
    'booking.svc_set_reservation_addons(bigint, bigint, jsonb, text, text, boolean, boolean, boolean)',
    'booking.svc_delete_unpaid_order(bigint, text, text, boolean, boolean)',
    'booking.svc_set_reservation_status(bigint, bigint, text, text, text, boolean, boolean)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
