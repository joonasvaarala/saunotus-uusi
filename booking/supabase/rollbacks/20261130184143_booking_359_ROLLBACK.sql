-- booking_359 ROLLBACK (vain tarvittaessa).
-- Poistaa 7.1.2027 tapahtumakerran, siihen liittyvät altaat, product_space_rules- ja
-- event_dates-rivit slugilta naisten-pimean-kuun-saunailta.
-- Tuoteriviä (PROD id 123 oli hallinnan tynkä ennen 359:ää; DEV id 266 syntyi INSERTistä)
-- ei poisteta eikä hintoja palauteta. Exclusive-sulkuja 359 ei luonut.
-- Keskeyttää, jos tuotteella on varauksia tai tilausrivejä.
set local lock_timeout = '5s';
set local timezone = 'Europe/Helsinki';

do $rb$
declare
  v_slug text := 'naisten-pimean-kuun-saunailta';
  v_day  date := date '2027-01-07';
  v_id   bigint;
  v_rule bigint;
  r      record;
begin
  select p.id into v_id from kb.products p where p.slug = v_slug;
  if v_id is null then
    raise notice 'booking_359 rollback: tuotetta % ei ole, ei tehtävää', v_slug;
    return;
  end if;

  if exists (select 1 from booking.reservations res where res.product_id = v_id)
     or exists (select 1 from booking.order_items oi where oi.product_id = v_id) then
    raise exception 'booking_359 rollback: tuotteella % (id %) on varauksia tai tilausrivejä, ei palauteta', v_slug, v_id;
  end if;

  for r in
    select sr.id
      from booking.schedule_rules sr
     where sr.product_id = v_id
       and sr.kind = 'event'
       and sr.valid_from = v_day
       and sr.valid_to = v_day
  loop
    v_rule := r.id;
    delete from booking.event_resource_blocks b where b.rule_id = v_rule;
    delete from booking.schedule_rules sr where sr.id = v_rule;
    delete from booking.resources res
     where res.code = 'event_rule_' || v_rule::text
       and not exists (
         select 1 from booking.product_space_rules psr where psr.pool_id = res.id
       );
  end loop;

  delete from booking.product_space_rules psr where psr.product_id = v_id;
  delete from kb.event_dates d where d.product_id = v_id and d.starts_on = v_day;

  delete from booking.resources res
   where res.code in ('event_' || v_id::text, 'event_' || v_id::text || '_rauni')
     and not exists (
       select 1 from booking.product_space_rules psr where psr.pool_id = res.id
     );

  raise notice 'booking_359 rollback: product_id=%, eventtisääntö poistettu päivältä % (tuote jätetty)', v_id, v_day;
end
$rb$;
