-- booking_422: päivänäkymä näyttää myös saapuneeksi merkityt (status 'completed') varaukset ja niiden lisäpalvelut.
-- Syy: saapumismerkintä asettaa varauksen tilaksi 'completed', ja admin_day_view otti mukaan vain _res_active-varaukset
-- (confirmed tai voimassa oleva pending). Siksi saapuneen asiakkaan lisäpalvelut katosivat varausriviltä ja valmisteluosiosta.
-- Muutos koskee vain admin_day_view-funktion kahta suodatinta (prep/addon_totals ja reservations). Ei datamuutoksia.
CREATE OR REPLACE FUNCTION booking.admin_day_view(p_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_from timestamptz := p_date::timestamp at time zone 'Europe/Helsinki';
        v_to timestamptz := (p_date + 1)::timestamp at time zone 'Europe/Helsinki';
        v_prep jsonb; v_totals jsonb;
begin
  perform booking._require_staff();
  with rs as (
    select r.rule_id, r.starts_at, r.ends_at, r.order_item_id, coalesce(it.product_name, '') as product_name
      from booking.reservations r left join booking.order_items it on it.id = r.order_item_id
     where r.starts_at < v_to and r.ends_at > v_from and (booking._res_active(r.status, r.hold_expires_at) or r.status = 'completed')),
  per as (
    select rs.rule_id, rs.starts_at, rs.ends_at, rs.product_name, ai.addon_id, min(ad.code) as code, min(ai.product_name) as name, sum(ai.quantity)::int as qty
      from rs join booking.order_items ai on ai.parent_item_id = rs.order_item_id and ai.kind = 'addon'
      left join booking.addons ad on ad.id = ai.addon_id
     group by rs.rule_id, rs.starts_at, rs.ends_at, rs.product_name, ai.addon_id),
  grp as (
    select rule_id, starts_at, ends_at, product_name,
           jsonb_agg(jsonb_build_object('addon_id', addon_id, 'code', code, 'name', name, 'quantity', qty) order by name) as items
      from per group by rule_id, starts_at, ends_at, product_name)
  select (select coalesce(jsonb_agg(jsonb_build_object('rule_id', g.rule_id, 'starts_at', g.starts_at, 'ends_at', g.ends_at,
                    'product_name', g.product_name, 'items', g.items) order by g.starts_at, g.rule_id), '[]'::jsonb) from grp g),
         (select coalesce(jsonb_agg(jsonb_build_object('addon_id', t.addon_id, 'code', t.code, 'name', t.name, 'quantity', t.qty) order by t.name), '[]'::jsonb)
            from (select addon_id, min(code) as code, min(name) as name, sum(qty)::int as qty from per group by addon_id) t)
    into v_prep, v_totals;
  return jsonb_build_object(
    'date', p_date,
    'sessions', coalesce((select jsonb_agg(
        to_jsonb(s) || jsonb_build_object(
          'pool_capacity', cap.pool_capacity,
          'pool_peak', cap.pool_peak,
          'blocked', cap.blocked,
          'private_conflict', cap.private_conflict)
        order by s.starts_at, s.rule_id)
      from booking._sessions(p_date, p_date, null, false) s
      -- booking_267: pool_capacity ja pool_peak samasta (sitovimmasta) poolista = pienin capacity - peak.
      -- Aiemmin min(capacity) ja max(peak) tulivat eri pooleista (Turvetorstai: turve 8 + yleinen_arki-peak) -> väärä "x/8"-varoitus.
      left join lateral (
        select res.capacity as pool_capacity, booking._pool_peak(rp.pool_id, s.starts_at, s.ends_at) as pool_peak
          from booking.schedule_rule_pools rp join booking.resources res on res.id = rp.pool_id
         where rp.rule_id = s.rule_id and res.capacity is not null
         order by res.capacity - booking._pool_peak(rp.pool_id, s.starts_at, s.ends_at), rp.pool_id
         limit 1
      ) bp on true
      cross join lateral (
        select bp.pool_capacity,
               coalesce(bp.pool_peak, 0) as pool_peak,
               exists (select 1 from booking.space_blocks b
                         join booking.schedule_rules sr on sr.id = s.rule_id
                        where b.active and b.space_id = sr.space_id
                          and b.starts_at < s.ends_at and b.ends_at > s.starts_at) as blocked,
               booking._private_overlap_code((select sr.space_id from booking.schedule_rules sr where sr.id = s.rule_id),
                                            s.mode, s.starts_at, s.ends_at, null,
                                            (select array_agg(rp.pool_id) from booking.schedule_rule_pools rp where rp.rule_id = s.rule_id)) is not null as private_conflict
      ) cap), '[]'::jsonb),
    'reservations', coalesce((select jsonb_agg(jsonb_build_object(
        'reservation_id', r.id, 'order_id', o.id, 'order_no', o.order_no, 'status', r.status, 'payment_status', o.payment_status,
        'product_name', coalesce(it.product_name, p.name), 'mode', r.mode, 'starts_at', r.starts_at, 'ends_at', r.ends_at,
        'persons', r.persons, 'customer_name', c.name, 'customer_phone', c.phone, 'rule_id', r.rule_id, 'notes', r.notes,
        'annual_card', r.annual_card_id is not null, 'hold_expires_at', r.hold_expires_at,
        'source', coalesce(r.external_source, 'native'), 'external_id', r.external_id,
        'customer_kind', o.customer_kind, 'company', case when o.customer_kind <> 'private' then coalesce(o.billing ->> 'company', c.company) end,
        'space_code', sp.code, 'lifecycle', pcf.lifecycle, 'quota_exempt', r.quota_exempt, 'override_reason', r.override_reason,
        'overbooked', r.overbooked, 'off_schedule', r.off_schedule,
        'therapist_missing', r.therapist_missing, 'therapist_exception_at', r.therapist_exception_at, 'therapist_exception_note', r.therapist_exception_note,
        'therapist_missing_open', (r.therapist_missing and r.therapist_exception_at is null and not exists (select 1 from booking.reservation_legs tl where tl.reservation_id = r.id and tl.role = 'therapist')),
        'claim_offset_min', r.claim_offset_min, 'claim_minutes', r.claim_minutes, 'parent_reservation_id', r.parent_reservation_id,
        'option', booking._option_json(r.product_option_id),
        'option_missing', (r.product_option_id is null and exists (select 1 from booking.product_options x where x.product_id = r.product_id and x.active)),
        'legs', coalesce((select jsonb_agg(jsonb_build_object('leg_id', l.id, 'role', l.role, 'resource_code', lr.code, 'starts_at', l.starts_at, 'ends_at', l.ends_at,
                                  'persons', l.persons, 'skill', l.skill) order by l.starts_at, l.id)
                            from booking.reservation_legs l join booking.resources lr on lr.id = l.resource_id where l.reservation_id = r.id), '[]'::jsonb),
        'addons', coalesce((select jsonb_agg(jsonb_build_object('addon_id', ai.addon_id, 'code', (select a2.code from booking.addons a2 where a2.id = ai.addon_id), 'name', ai.product_name, 'quantity', ai.quantity) order by ai.id)
                              from booking.order_items ai where ai.parent_item_id = r.order_item_id and ai.kind = 'addon'), '[]'::jsonb))
        order by r.starts_at, r.id)
        from booking.reservations r join booking.orders o on o.id = r.order_id join booking.resources sp on sp.id = r.space_id
        left join booking.order_items it on it.id = r.order_item_id left join kb.products p on p.id = r.product_id
        left join booking.product_config pcf on pcf.product_id = r.product_id
        left join booking.customers c on c.id = o.customer_id
        where r.starts_at < v_to and r.ends_at > v_from and (booking._res_active(r.status, r.hold_expires_at) or r.status = 'completed')), '[]'::jsonb),
    'prep', v_prep, 'addon_totals', v_totals,
    'waitlist_holds', coalesce((select jsonb_agg(jsonb_build_object('rule_id', w.rule_id, 'starts_at', w.starts_at, 'persons', w.persons,
        'hold_expires_at', w.hold_expires_at) order by w.starts_at, w.id)
        from booking.waitlist_entries w where w.status = 'notified' and w.hold_expires_at > now()
         and w.starts_at < v_to and w.ends_at > v_from), '[]'::jsonb),
    'blocks', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'space_id', b.space_id, 'resource_code', br.code, 'closure_event_id', b.closure_event_id, 'starts_at', b.starts_at,
        'ends_at', b.ends_at, 'reason', b.reason) order by b.starts_at)
        from booking.space_blocks b join booking.resources br on br.id = b.space_id where b.active and b.starts_at < v_to and b.ends_at > v_from), '[]'::jsonb));
end $function$
;
