-- booking_350: svc_change_booking (Asiakaspalvelu-botti) = sama ydin kuin hallinnan "Muuta varausta".
-- Joonas 29.11.2026 (t371u, Asiakaspalvelu). Malli kuten booking_176 (_vc_redeem): admin_* = oikeustarkistus + yhteinen ydin; svc_* = ydin ilman staff-oikeuksia.
-- admin_change_booking ja admin_change_booking_preview: allekirjoitus ja toiminta ennallaan, runko siirretty yhteisiin ydinfunktioihin.

create or replace function booking._change_booking_apply(
  p_reservation_id bigint, p_rule_id bigint, p_date date, p_persons integer,
  p_allow_overbook boolean, p_allow_off_schedule boolean, p_start timestamptz, p_end timestamptz,
  p_refund_amount numeric, p_refund_reason text, p_notify boolean,
  p_staff boolean, p_actor uuid, p_actor_role text, p_via text, p_mail_source text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare v_res booking.reservations; v_out jsonb; v_info jsonb; v_plan jsonb; v_done jsonb := '{"refunds":[],"total":0}'::jsonb; v_reason text; v_items bigint[];
        v_notified boolean := false; v_ids jsonb; v_skip text; v_gp_share boolean;
begin
  if p_rule_id is null and p_date is null and p_persons is null and p_start is null then perform booking._err('invalid_change', 'Ei muutettavaa'); end if;
  if p_refund_amount is not null then
    if not booking._flag_on('partial_refunds_enabled') then perform booking._err('partial_refunds_disabled', 'Osahyvitys ei ole käytössä'); end if;
    if p_refund_amount < 0.05 or p_refund_amount <> round(p_refund_amount, 2) then perform booking._err('invalid_amount', 'Hyvityksen vähimmäissumma on 0,05 €'); end if;
  end if;
  select * into v_res from booking.reservations where id = p_reservation_id;
  if not found then perform booking._err('not_found', 'Varausta ei löydy'); end if;
  -- Lukitus: tilaus ensin (kaikki hyvitysreitit serialisoituvat tähän), sitten ydin lukitsee varauksen
  perform 1 from booking.orders where id = v_res.order_id for update;
  if p_refund_amount is not null and booking._order_invoice_locked(v_res.order_id) then
    perform booking._err('order_invoiced', 'Tilaus on laskutettu: rivejä ja maksuja ei voi muuttaa. Tee korjaus hyvityslaskulla.');
  end if;
  if coalesce(p_staff, false) then
    perform booking._arm_staff_overrides(p_allow_overbook, p_allow_off_schedule, p_start, p_end);
  else
    perform booking._clear_staff_overrides();
  end if;
  v_out := booking._change_booking_core(p_reservation_id, p_rule_id, p_date, p_persons, false, null, p_actor, p_via);
  if p_refund_amount is not null then
    v_info := booking._order_refund_info(v_res.order_id);
    v_gp_share := exists (select 1 from jsonb_array_elements(coalesce(v_info -> 'payments', '[]'::jsonb)) e where e ->> 'kind' in ('gift_card', 'partner_voucher'));
    if (v_info ->> 'refundable_max')::numeric < 0.05 then
      -- booking_307: maksettu kokonaan lahjakortilla/kumppanikoodilla (rahaosuus 0) → muutos tehdään, rahaa ei hyvitetä (0 €), ei virhettä
      if not v_gp_share then perform booking._err('nothing_to_refund', 'Muutoksesta ei synny hyvitettävää ylisuoritusta'); end if;
      v_skip := 'no_money_share';
    end if;
    select array_agg(i.id) into v_items from booking.order_items i where i.order_id = v_res.order_id and (i.id = v_res.order_item_id or i.parent_item_id = v_res.order_item_id);
    -- booking_307: lahjakortti-/kumppaniosuuden tilauksessa summa leikataan rahaosuuteen (_refund_allocate); muuten virhe amount_exceeds_refundable kumoaa koko muutoksen
    v_plan := case when v_skip is null then booking._refund_allocate(v_res.order_id, p_refund_amount, null, v_items) else '[]'::jsonb end;
    v_reason := coalesce(nullif(btrim(p_refund_reason), ''), 'Varauksen muutos (varaus #' || v_res.id || ')');
    v_done := booking._do_refunds(v_plan, v_reason, coalesce(p_notify, false));
    insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
    values (p_actor, p_actor_role, 'reservations', v_res.id::text, p_via || '_REFUND', null,
            jsonb_build_object('refund_total', v_done -> 'total', 'refunds', v_done -> 'refunds', 'reason', v_reason,
                               'refund_requested', p_refund_amount, 'refund_skipped', v_skip));
  end if;
  if coalesce(p_notify, false) then
    select coalesce(jsonb_agg(e -> 'refund_id'), '[]'::jsonb) into v_ids from jsonb_array_elements(v_done -> 'refunds') e;
    v_notified := coalesce(booking._enqueue_email('order_change', v_res.order_id, null, null,
      'order_change:' || v_res.order_id || ':' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISSMS'),
      jsonb_build_object('source', p_mail_source, 'reservation_id', v_res.id, 'refund_ids', v_ids)), false);
  end if;
  return v_out || jsonb_build_object('ok', true, 'refunds', v_done -> 'refunds', 'refunded_total', v_done -> 'total', 'notified', v_notified,
                                     'balance', booking._order_balance(v_res.order_id))
         || case when p_refund_amount is not null then jsonb_build_object('refund_requested', p_refund_amount,
                   'refund_capped', (v_done ->> 'total')::numeric < p_refund_amount - 0.004, 'refund_skipped', v_skip,
                   'non_refundable_amount', (booking._order_refund_info(v_res.order_id) -> 'non_refundable_amount')) else '{}'::jsonb end;
end $function$;

revoke all on function booking._change_booking_apply(bigint, bigint, date, integer, boolean, boolean, timestamptz, timestamptz, numeric, text, boolean, boolean, uuid, text, text, text) from public, anon, authenticated, service_role;

create or replace function booking._change_booking_preview_data(
  p_reservation_id bigint, p_rule_id bigint, p_date date, p_persons integer, p_can_refund boolean)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare res booking.reservations; o booking.orders; v_persons integer; v_pp jsonb;
        v_new numeric; v_old numeric; v_info jsonb; v_plan jsonb := '[]'::jsonb; v_nonref jsonb; v_locked boolean; v_max numeric; v_items bigint[];
begin
  select * into res from booking.reservations where id = p_reservation_id;
  if not found then perform booking._err('not_found', 'Varausta ei löydy'); end if;
  select * into o from booking.orders where id = res.order_id;
  if res.status <> 'confirmed' or o.status <> 'confirmed' then perform booking._err('not_changeable', 'Vain vahvistettua varausta voi muuttaa'); end if;
  if (p_rule_id is null) <> (p_date is null) then perform booking._err('invalid_change', 'Anna sekä uusi vuoro että päivä, tai kumpikaan'); end if;
  v_locked := booking._order_invoice_locked(o.id);
  v_persons := coalesce(p_persons, res.persons);
  v_pp := booking._change_price_preview(res.id, p_rule_id, p_persons);
  v_old := (v_pp ->> 'old_total')::numeric; v_new := (v_pp ->> 'new_total')::numeric;
  v_info := booking._order_refund_info(o.id, v_new);
  v_max := (v_info ->> 'refundable_max')::numeric;
  select array_agg(i.id) into v_items from booking.order_items i where i.order_id = o.id and (i.id = res.order_item_id or i.parent_item_id = res.order_item_id);
  if v_max >= 0.05 and not v_locked then
    begin v_plan := booking._refund_allocate(o.id, v_max, null, v_items, v_new);
    exception when sqlstate 'BK001' then v_plan := '[]'::jsonb; end;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('payment_id', e ->> 'payment_id', 'method', e ->> 'method', 'kind', e ->> 'kind', 'amount', e -> 'cap')), '[]'::jsonb)
    into v_nonref from jsonb_array_elements(v_info -> 'payments') e where e ->> 'kind' <> 'refundable';
  return jsonb_build_object('ok', true, 'reservation_id', res.id, 'order_id', o.id, 'persons_old', res.persons, 'persons_new', v_persons,
    'old_total', v_old, 'new_total', v_new, 'diff', round(v_new - v_old, 2), 'paid', v_info -> 'net_paid',
    'overpaid_after', v_info -> 'overpaid', 'refundable_max', v_max, 'non_refundable_amount', v_info -> 'non_refundable_amount',
    'refund_plan', (select coalesce(jsonb_agg(jsonb_build_object('payment_id', e -> 'payment_id', 'provider', e -> 'provider', 'method', e -> 'method',
                                                                  'amount_max', e -> 'amount', 'lines', e -> 'lines')), '[]'::jsonb) from jsonb_array_elements(v_plan) e),
    'non_refundable', v_nonref, 'invoice_locked', v_locked,
    'partial_refunds_enabled', booking._flag_on('partial_refunds_enabled'),
    'can_refund', coalesce(p_can_refund, false));
end $function$;

revoke all on function booking._change_booking_preview_data(bigint, bigint, date, integer, boolean) from public, anon, authenticated, service_role;

-- Hallinta: allekirjoitus, oikeudet ja paluuarvo ennallaan
create or replace function booking.admin_change_booking(p_reservation_id bigint, p_rule_id bigint DEFAULT NULL::bigint, p_date date DEFAULT NULL::date, p_persons integer DEFAULT NULL::integer, p_allow_overbook boolean DEFAULT false, p_allow_off_schedule boolean DEFAULT false, p_start timestamp with time zone DEFAULT NULL::timestamp with time zone, p_end timestamp with time zone DEFAULT NULL::timestamp with time zone, p_refund_amount numeric DEFAULT NULL::numeric, p_refund_reason text DEFAULT NULL::text, p_notify boolean DEFAULT false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
begin
  perform booking._require_permission('bookings.manage');
  if p_refund_amount is not null then perform booking._require_permission('payments.refund'); end if;
  -- booking_350: runko yhteisessä ytimessä (sama botille: svc_change_booking)
  return booking._change_booking_apply(p_reservation_id, p_rule_id, p_date, p_persons, p_allow_overbook, p_allow_off_schedule, p_start, p_end,
                                       p_refund_amount, p_refund_reason, p_notify, true, auth.uid(), booking._jwt_role(), 'ADMIN_CHANGE', 'admin_change');
end $function$;

create or replace function booking.admin_change_booking_preview(p_reservation_id bigint, p_rule_id bigint DEFAULT NULL::bigint, p_date date DEFAULT NULL::date, p_persons integer DEFAULT NULL::integer, p_start timestamp with time zone DEFAULT NULL::timestamp with time zone)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  perform booking._require_permission('bookings.manage');
  -- booking_350: runko yhteisessä ytimessä (sama botille: svc_change_booking p_preview => true)
  return booking._change_booking_preview_data(p_reservation_id, p_rule_id, p_date, p_persons, coalesce(booking.has_permission('payments.refund'), false));
end $function$;

-- Botti (Asiakaspalvelu)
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

  v_out := booking._change_booking_apply(r.id, p_rule_id, p_date, p_persons, false, false, null, null,
                                         p_refund_amount, p_refund_reason, coalesce(p_notify_customer, false),
                                         false, null, 'bot', 'SVC_CHANGE_BOOKING', 'svc_change');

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

revoke all on function booking.svc_change_booking(bigint, bigint, text, text, integer, bigint, date, numeric, text, boolean, boolean) from public, anon, authenticated;
grant execute on function booking.svc_change_booking(bigint, bigint, text, text, integer, bigint, date, numeric, text, boolean, boolean) to service_role;
