-- booking_361 ROLLBACK (vain tarvittaessa): palauttaa Naisten pimeän kuun saunaillan kapasiteetin 9 → 8.
-- Sama vartija kuin 361: virhe, jos jollakin kerralla on myyty enemmän kuin 8.
-- Haku slugilla naisten-pimean-kuun-saunailta.
set local lock_timeout = '5s';

do $rb$
declare
  v_slug constant text := 'naisten-pimean-kuun-saunailta';
  v_new  constant integer := 8;
  v_id   bigint;
  v_cnt  integer;
  v_sold integer;
  r      record;
begin
  select count(*), min(id) into v_cnt, v_id from kb.products where slug = v_slug;
  if v_cnt <> 1 then
    raise notice 'booking_361 rollback: slugilla % ei ole tasan yhtä tuotetta (löytyi %), ei tehtävää', v_slug, v_cnt;
    return;
  end if;

  for r in select s.id from booking.schedule_rules s where s.product_id = v_id and s.kind = 'event' for update loop
    select coalesce(sum(x.persons), 0) into v_sold
      from booking._event_rule_res_ids(r.id) i
      join booking.reservations x on x.id = i.id
     where booking._res_active(x.status, x.hold_expires_at);
    if v_sold > v_new then
      raise exception 'booking_361 rollback: kerralla % on % varattua paikkaa, enemmän kuin 8', r.id, v_sold;
    end if;
  end loop;

  update kb.products set capacity_max = v_new where id = v_id;
  update booking.product_config set max_persons = v_new where product_id = v_id;
  update booking.product_space_rules set max_persons = v_new where product_id = v_id and active;
  update booking.resources
     set capacity = v_new,
         notes = replace(notes, 'max 9 hlö', 'max 8 hlö')
   where code in ('event_' || v_id::text, 'event_' || v_id::text || '_rauni')
     and kind = 'capacity_pool';
  update booking.schedule_rules set max_persons = v_new
   where product_id = v_id and kind = 'event' and max_persons is distinct from v_new;
  for r in select s.id from booking.schedule_rules s where s.product_id = v_id and s.kind = 'event' loop
    perform booking._event_rule_pool_sync(r.id);
  end loop;

  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
  values (auth.uid(), coalesce(booking._jwt_role(), 'service_role'), 'kb.products', v_id::text, 'MIGRATION_361_CAPACITY_ROLLBACK',
          jsonb_build_object('capacity_max', 9), jsonb_build_object('capacity_max', v_new));

  raise notice 'booking_361 rollback valmis: product_id=%, capacity=%', v_id, v_new;
end
$rb$;
