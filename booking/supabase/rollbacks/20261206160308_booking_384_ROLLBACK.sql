-- booking_384 rollback (vain jos migraatio perutaan): palauttaa booking_369/tuotannon version (def-md5 66f6714449ab6c509fb2f1718285a30f)
-- supabase_migrations.schema_migrations: delete from supabase_migrations.schema_migrations where name='booking_384_day_row_change_product_legs';

CREATE OR REPLACE FUNCTION booking.admin_day_row_actions(p_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
end $function$
;

revoke all on function booking.admin_day_row_actions(date) from public, anon;
grant execute on function booking.admin_day_row_actions(date) to authenticated, service_role;
comment on function booking.admin_day_row_actions(date) is null;
