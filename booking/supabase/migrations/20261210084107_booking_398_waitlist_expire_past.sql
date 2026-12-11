-- booking_398_waitlist_expire_past
-- Menneiden vuorojen jonorivit (waiting/notified) merkitään expired-tilaan jonon sweepissä.
CREATE OR REPLACE FUNCTION booking.waitlist_sweep()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  k record;
  v_n integer := 0;
begin
  delete from booking.waitlist_session_state where session_date < current_date - 2;
  update booking.waitlist_entries set status='expired', updated_at=now() where status in ('waiting','notified') and starts_at <= now();
  if booking._setting('waitlist_enabled','true'::jsonb) <> 'true'::jsonb then return 0; end if;
  for k in select e.rule_id, e.session_date from booking.waitlist_entries e
    where e.status in ('waiting','notified') and e.starts_at>now()
    group by e.rule_id, e.session_date
    order by min(e.created_at), min(e.id)
  loop
    v_n := v_n + booking._waitlist_process_session(k.rule_id, k.session_date);
  end loop;
  return v_n;
end $function$
;
