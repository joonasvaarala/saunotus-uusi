-- booking_361: Naisten pimeän kuun saunailta 8 -> 9 paikkaa (Joonas 30.11.2026 klo 19.57: "Nostetaan yhdeksään paikkaan").
-- Haku slugilla naisten-pimean-kuun-saunailta (PROD id 123, DEV id 266), sama tiedosto molempiin.
-- Muutetaan kaikki rajat: kb.products.capacity_max, product_config.max_persons, product_space_rules.max_persons,
-- tapahtumakertojen schedule_rules.max_persons, poolit event_<id>, event_<id>_rauni ja event_rule_<rule>.
-- Vartija: vain tämä yksi event-tuote; virhe, jos jollakin kerralla on myyty enemmän kuin uusi raja.

set local lock_timeout = '5s';

do $mig$
declare
  v_slug constant text := 'naisten-pimean-kuun-saunailta';
  v_new  constant integer := 9;
  v_id   bigint;
  v_cnt  integer;
  v_cat  text;
  v_sold integer;
  r      record;
begin
  select count(*), min(id) into v_cnt, v_id from kb.products where slug = v_slug;
  if v_cnt <> 1 then raise exception 'booking_361: slugilla % pitää olla tasan yksi tuote (löytyi %)', v_slug, v_cnt; end if;
  select category into v_cat from kb.products where id = v_id for update;
  if v_cat is distinct from 'event' then raise exception 'booking_361: tuote % ei ole tapahtuma', v_id; end if;

  for r in select s.id from booking.schedule_rules s where s.product_id = v_id and s.kind = 'event' for update loop
    select coalesce(sum(x.persons), 0) into v_sold
      from booking._event_rule_res_ids(r.id) i
      join booking.reservations x on x.id = i.id
     where booking._res_active(x.status, x.hold_expires_at);
    if v_sold > v_new then
      raise exception 'booking_361: kerralla % on % varattua paikkaa, enemmän kuin uusi raja %', r.id, v_sold, v_new;
    end if;
  end loop;

  update kb.products set capacity_max = v_new where id = v_id;
  update booking.product_config set max_persons = v_new where product_id = v_id;
  update booking.product_space_rules set max_persons = v_new where product_id = v_id and active;

  update booking.resources
     set capacity = v_new,
         notes = replace(notes, 'max 8 hlö', 'max 9 hlö')
   where code in ('event_' || v_id::text, 'event_' || v_id::text || '_rauni')
     and kind = 'capacity_pool';

  -- Trigger zz_event_sync -> _event_rule_pool_sync päivittää event_rule_<id>-poolin; varmistetaan vielä suoraan.
  update booking.schedule_rules set max_persons = v_new
   where product_id = v_id and kind = 'event' and max_persons is distinct from v_new;
  for r in select s.id from booking.schedule_rules s where s.product_id = v_id and s.kind = 'event' loop
    perform booking._event_rule_pool_sync(r.id);
  end loop;

  perform booking._texts_register_sources();

  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
  values (auth.uid(), coalesce(booking._jwt_role(), 'service_role'), 'kb.products', v_id::text, 'MIGRATION_361_CAPACITY',
          jsonb_build_object('capacity_max', 8),
          jsonb_build_object('capacity_max', v_new, 'note', 'Joonas 30.11.2026 klo 19.57: Nostetaan yhdeksään paikkaan'));

  -- Jälkitarkistus
  if exists (select 1 from booking.schedule_rules s where s.product_id = v_id and s.kind = 'event' and s.max_persons <> v_new)
     or exists (select 1 from booking.resources x where x.capacity <> v_new
                  and (x.code in ('event_' || v_id::text, 'event_' || v_id::text || '_rauni')
                       or x.code in (select 'event_rule_' || s.id::text from booking.schedule_rules s where s.product_id = v_id and s.kind = 'event')))
     or (select max_persons from booking.product_config where product_id = v_id) <> v_new then
    raise exception 'booking_361: jälkitarkistus epäonnistui';
  end if;

  raise notice 'booking_361 valmis: product_id=%, capacity=%', v_id, v_new;
end
$mig$;
