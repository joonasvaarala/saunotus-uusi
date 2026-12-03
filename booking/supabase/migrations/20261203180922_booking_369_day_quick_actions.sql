-- ============================================================
-- booking_369_day_quick_actions: Päivänäkymän pikatoiminnot (UX-vaihe 3, osa 7; HALL-PAIVA-03).
--  Vain UUSIA funktioita. Ei muuta yhtään nykyistä funktiota, triggeriä, taulua, riviä, hintaa, ALV:ia tai osoitetta.
--  1) booking.admin_day_row_actions(date): päivän varausrivien pikatoimintojen kelpoisuus (staff, vain luku). Tällä hetkellä: voiko rivin tuotteen
--     vaihtaa (sama ehtojärjestys kuin booking._change_product_quote'n varauskohtaiset tarkistukset) + oikeudet ja lippu partial_refunds_enabled.
--  2) booking.admin_change_product_preview(reservation, rule, date): hinnan ja maksutilan esikatselu (bookings.manage, vain luku). Sama
--     booking._change_product_quote kuin svc_change_product'in esikatselussa, joten esikatselun hinta = toteutuksen hinta.
--  3) booking.admin_change_product(...): tuotteen vaihto henkilökunnalta (bookings.manage). Kutsuu olemassa olevaa booking.svc_change_product-polkua
--     (sama hinnoittelu, ALV, lukitus, hyvitysketju ja bot-merkintä tilauksen sisäiseen muistiinpanoon). Rahaliike ja viestit vain nimetyillä,
--     oletuksena pois olevilla valinnoilla: p_create_link (maksulinkki, payments.manage), p_refund_overpaid (hyvitys, payments.refund + lippu),
--     p_notify (asiakasviesti). Mitään ei lähetetä eikä hyvitetä automaattisesti; UI kysyy vahvistuksen ennen kutsua.
--  Ei kosketa: svc_change_product, _change_product_quote/_apply, admin_change_booking, _change_booking_core, admin_cancel_reservation, admin_day_view,
--  _sessions, space_blocks, closure_*.
-- Rollback: rollbacks/20261203180922_booking_369_ROLLBACK.sql
-- ============================================================
set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1) Rivien pikatoimintojen kelpoisuus
-- ---------------------------------------------------------------------------
create function booking.admin_day_row_actions(p_date date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  perform booking._require_staff();
  if p_date is null then perform booking._err('bad_range', 'Anna päivä'); end if;
  select jsonb_build_object(
           'date', p_date,
           'can_manage', booking.has_permission('bookings.manage'),
           'can_refund', booking.has_permission('payments.refund'),
           'can_link', booking.has_permission('payments.manage'),
           'partial_refunds_enabled', booking._flag_on('partial_refunds_enabled'),
           'rows', coalesce(jsonb_agg(jsonb_build_object(
                     'reservation_id', x.id, 'order_id', x.order_id, 'order_no', x.order_no,
                     'change_product', x.blocker is null, 'change_product_block', x.blocker) order by x.starts_at, x.id), '[]'::jsonb))
    into v
    from (
      select r.id, r.order_id, o.order_no, r.starts_at,
             case
               when o.status <> 'confirmed' or r.status <> 'confirmed' or r.hidden_at is not null then 'not_changeable'
               when o.external_source is not null or r.external_source is not null then 'unsupported'
               when booking._order_invoice_locked(o.id) then 'order_invoiced'
               when it.id is null or it.kind <> 'reservation' then 'unsupported'
               when r.parent_reservation_id is not null then 'unsupported'
               when r.checkin_at is not null then 'already_checked_in'
               when r.annual_card_id is not null then 'unsupported'
               when r.product_option_id is not null then 'unsupported'
               when exists (select 1 from booking.reservation_legs l where l.reservation_id = r.id) then 'unsupported'
               when exists (select 1 from booking.reservations c where c.parent_reservation_id = r.id and c.status in ('pending', 'confirmed') and c.hidden_at is null) then 'unsupported'
               when exists (select 1 from booking.training_segments s where s.option_rule_id = r.rule_id) then 'unsupported'
               when it.discount_code_id is not null or o.discount_code_id is not null then 'discount_code_present'
             end as blocker
        from booking.reservations r
        join booking.orders o on o.id = r.order_id
        left join booking.order_items it on it.id = r.order_item_id
       where r.hidden_at is null
         and r.status in ('pending', 'confirmed', 'completed')
         and r.starts_at >= (p_date::timestamp at time zone 'Europe/Helsinki')
         and r.starts_at < ((p_date + 1)::timestamp at time zone 'Europe/Helsinki')
    ) x;
  return v;
end $$;

-- ---------------------------------------------------------------------------
-- 2) Esikatselu (vain luku): sama quote kuin svc_change_product'in esikatselussa
-- ---------------------------------------------------------------------------
create function booking.admin_change_product_preview(p_reservation_id bigint, p_rule_id bigint, p_date date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_q jsonb; v_code text; v_msg text;
begin
  perform booking._require_permission('bookings.manage');
  begin
    v_q := booking._change_product_quote(p_reservation_id, p_rule_id, p_date);
  exception when sqlstate 'BK001' then
    get stacked diagnostics v_code = pg_exception_detail, v_msg = message_text;
    return jsonb_build_object('ok', false, 'error_code', v_code, 'message', v_msg);
  end;
  return jsonb_build_object('ok', true, 'quote', v_q);
end $$;

-- ---------------------------------------------------------------------------
-- 3) Tuotteen vaihto henkilökunnalta: olemassa oleva svc_change_product-polku, rahaliike ja viestit vain nimetyillä valinnoilla
-- ---------------------------------------------------------------------------
create function booking.admin_change_product(
  p_reservation_id bigint, p_rule_id bigint, p_date date, p_note text,
  p_create_link boolean default false, p_refund_overpaid boolean default false, p_refund_reason text default null, p_notify boolean default false)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  r booking.reservations; o booking.orders; v_actor text; v_out jsonb;
begin
  perform booking._require_permission('bookings.manage');
  if coalesce(p_refund_overpaid, false) then perform booking._require_permission('payments.refund'); end if;
  if coalesce(p_create_link, false) then perform booking._require_permission('payments.manage'); end if;
  if v_note is null then perform booking._err('note_required', 'Anna syy'); end if;
  if length(v_note) > 300 then perform booking._err('note_too_long', 'Syy saa olla enintään 300 merkkiä'); end if;
  select * into r from booking.reservations where id = p_reservation_id;
  if not found then perform booking._err('not_found', 'Varausta ei löydy'); end if;
  select * into o from booking.orders where id = r.order_id;
  v_actor := 'henkilökunta: ' || coalesce((select s.name from booking.staff s where s.user_id = auth.uid()), 'tuntematon');
  v_out := booking.svc_change_product(o.order_no, r.id, p_rule_id, p_date, v_note, v_actor,
                                      coalesce(p_create_link, false), coalesce(p_refund_overpaid, false), p_refund_reason, false, coalesce(p_notify, false));
  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
  values (auth.uid(), booking._jwt_role(), 'reservations', r.id::text, 'ADMIN_CHANGE_PRODUCT', null,
          jsonb_build_object('order_no', o.order_no, 'rule_id', p_rule_id, 'date', p_date, 'note', v_note, 'create_link', coalesce(p_create_link, false),
                             'refund_overpaid', coalesce(p_refund_overpaid, false), 'notify', coalesce(p_notify, false),
                             'old_total', v_out -> 'old_total', 'total', v_out -> 'total', 'refunded_total', v_out -> 'refunded_total'));
  return v_out;
end $$;

comment on function booking.admin_day_row_actions(date) is 'booking_369: päivän varausrivien pikatoimintojen kelpoisuus (tuotteen vaihto). Vain luku.';
comment on function booking.admin_change_product_preview(bigint, bigint, date) is 'booking_369: tuotteen vaihdon hinnan esikatselu (_change_product_quote). Vain luku.';
comment on function booking.admin_change_product(bigint, bigint, date, text, boolean, boolean, text, boolean) is 'booking_369: tuotteen vaihto henkilökunnalta svc_change_product-polulla; linkki, hyvitys ja viesti vain nimetyillä valinnoilla.';

revoke all on function booking.admin_day_row_actions(date) from public, anon;
revoke all on function booking.admin_change_product_preview(bigint, bigint, date) from public, anon;
revoke all on function booking.admin_change_product(bigint, bigint, date, text, boolean, boolean, text, boolean) from public, anon;
grant execute on function booking.admin_day_row_actions(date) to authenticated, service_role;
grant execute on function booking.admin_change_product_preview(bigint, bigint, date) to authenticated, service_role;
grant execute on function booking.admin_change_product(bigint, bigint, date, text, boolean, boolean, text, boolean) to authenticated, service_role;

notify pgrst, 'reload schema';
