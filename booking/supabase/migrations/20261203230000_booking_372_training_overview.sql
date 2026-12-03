-- booking_372: Koulutukset-yhteenveto (HALL-KOULUTUKSET, UX-vaihe 3 / osa 10), 3.12.2026.
-- Vain luku, yksi uusi funktio. Ei muutoksia olemassa oleviin funktioihin, tauluihin, asetuksiin, rooleihin tai tunnuksiin.
-- EI lähetä mitään, ei kirjoita mihinkään (stable): ei _enqueue_email, ei email_outbox, ei maksuja, ei kytkimiä.
--   * booking.admin_training_overview(p_include_past, p_rule_id, p_group)
--       Yksi rivi per koulutusjakso (ei osakertoja): täyttöaste, vapaat paikat, osallistujat, maksettu, avoin saatava ja sähköpostivastaanottajat.
--       Luvut tulevat samoista funktioista kuin Koulutukset-työkalun Osallistujat- ja Maksut-välilehdet (admin_training_people,
--       _event_rule_json, _training_option_seats_left, _training_message_recipients), mutta tilaus lasketaan vain kerran
--       (Full-koulutuksen tilaus voi näkyä osallistujalistassa usealla varauksella: yksi rivi per osakerta).
--       Johku-tuodut tilaukset (orders.external_source) eivät ole viestin vastaanottajia eikä niillä ole kaupan maksukirjauksia:
--       ne lasketaan mukaan summiin kuten Maksut-välilehdellä, mutta niiden määrä ja avoin summa annetaan myös erikseen
--       (external_orders, due_external), jotta käyttöliittymä voi kertoa luvun olevan arvio.
--       Yhteenveto (totals) lasketaan eri tilauksista koko listan yli: sama tilaus voi näkyä usealla jaksolla
--       (esim. Full-koulutus näkyy myös osakerran Intro-jaksolla), eikä sitä lasketa kahdesti.
--       p_rule_id: yksi jakso (myös menneet); muuten tulevat ja käynnissä olevat (p_include_past: kaikki).
--       p_group: 'training' tai 'trip' (Koulutukset / Matkat -välilehti); null = molemmat. Yhteenveto lasketaan vain valitusta ryhmästä.
-- Rollback: rollbacks/20261203230000_booking_372_ROLLBACK.sql

create function booking.admin_training_overview(p_include_past boolean default false, p_rule_id bigint default null, p_group text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_today date := (now() at time zone booking._tz())::date;
  v_rows jsonb := '[]'::jsonb; v_orders jsonb := '[]'::jsonb; v_t jsonb;
  rr record; v_people jsonb; v_rec jsonb; v_json jsonb; v_end timestamptz; v_ag record; v_noemail int; v_sold int; v_fill int;
begin
  perform booking._require_staff();
  if p_rule_id is not null then perform booking._training_work_rule(p_rule_id); end if;
  if p_group is not null and p_group not in ('training', 'trip') then perform booking._err('invalid_param', 'Tuntematon ryhmä'); end if;
  for rr in
    select r.id, r.product_id, r.max_persons, (r.valid_from + r.start_time) at time zone booking._tz() starts_at, coalesce(g.group_kind, 'training') group_kind
      from booking.schedule_rules r
      join kb.products p on p.id = r.product_id and p.category = 'training'
      left join booking.training_product_groups g on g.product_id = p.id
     where r.kind = 'event'
       and (p_rule_id is null or r.id = p_rule_id)
       and (p_group is null or coalesce(g.group_kind, 'training') = p_group)
       and (p_rule_id is not null or (r.training_segment_only is not true and r.cancelled_at is null))
     order by (r.valid_from + r.start_time), r.id
  loop
    v_end := greatest(upper(booking._training_rule_range(rr.id)),
      (select max(upper(booking._training_rule_range(s.rule_id))) from booking._training_segments_of(rr.id) s));
    if p_rule_id is null and not coalesce(p_include_past, false)
       and coalesce((v_end at time zone booking._tz())::date, v_today) < v_today then
      continue;
    end if;
    v_people := booking.admin_training_people(rr.id);
    v_rec := booking._training_message_recipients(rr.id);
    v_json := booking._event_rule_json(rr.id);
    v_sold := (v_json->>'sold_persons')::int;
    select count(*)::int participants, coalesce(sum(u.persons), 0)::int persons,
           coalesce(sum(u.paid_actual), 0) paid_total, coalesce(sum(u.due_actual), 0) due_total,
           (count(*) filter (where u.due_actual > 0.004))::int open_orders,
           (count(*) filter (where u.ext))::int external_orders,
           coalesce(sum(u.due_actual) filter (where u.ext), 0) due_external,
           (count(*) filter (where not u.ext and u.order_id not in (select e.order_id from jsonb_to_recordset(v_rec) as e(order_id bigint))))::int no_email
      into v_ag
      from (select distinct on (d.order_id) d.order_id, d.persons, d.paid_actual, d.due_actual, (oo.external_source is not null) ext
              from jsonb_to_recordset(v_people) as d(order_id bigint, persons int, paid_actual numeric, due_actual numeric)
              join booking.orders oo on oo.id = d.order_id
             order by d.order_id) u;
    v_noemail := v_ag.no_email;
    v_fill := case when coalesce(rr.max_persons, 0) > 0 then least(round(100.0 * v_sold / rr.max_persons)::int, 999) end;
    v_rows := v_rows || jsonb_build_array(jsonb_build_object(
      'rule_id', rr.id, 'product_id', rr.product_id, 'group_kind', rr.group_kind,
      'starts_at', rr.starts_at, 'session_ends_at', v_end,
      'max_persons', rr.max_persons, 'sold_persons', v_sold, 'seats_remaining', booking._training_option_seats_left(rr.id),
      'fill_percent', v_fill, 'participants', v_ag.participants, 'persons', v_ag.persons,
      'paid_total', v_ag.paid_total, 'due_total', v_ag.due_total, 'open_orders', v_ag.open_orders,
      'external_orders', v_ag.external_orders, 'due_external', v_ag.due_external,
      'email_recipients', jsonb_array_length(v_rec), 'no_email_orders', v_noemail,
      'waitlist_count', (v_json->>'waitlist_count')::int));
    v_orders := v_orders || coalesce((select jsonb_agg(jsonb_build_object('o', d.order_id, 'p', d.paid_actual, 'd', d.due_actual, 'x', oo.external_source is not null,
        'e', d.order_id in (select e.order_id from jsonb_to_recordset(v_rec) as e(order_id bigint))))
      from jsonb_to_recordset(v_people) as d(order_id bigint, paid_actual numeric, due_actual numeric)
      join booking.orders oo on oo.id = d.order_id), '[]'::jsonb);
  end loop;
  -- Yhteenveto: jokainen tilaus kerran koko listan yli
  select jsonb_build_object(
    'participants', count(*), 'paid_total', coalesce(sum((q.x->>'p')::numeric), 0), 'due_total', coalesce(sum((q.x->>'d')::numeric), 0),
    'open_orders', count(*) filter (where (q.x->>'d')::numeric > 0.004),
    'external_orders', count(*) filter (where (q.x->>'x')::boolean),
    'due_external', coalesce(sum((q.x->>'d')::numeric) filter (where (q.x->>'x')::boolean), 0),
    'no_email_orders', count(*) filter (where not (q.x->>'x')::boolean and not (q.x->>'e')::boolean))
    into v_t
    from (select distinct on (x->>'o') x from jsonb_array_elements(v_orders) x order by x->>'o') q;
  select v_t || jsonb_build_object(
    'rules', jsonb_array_length(v_rows),
    'sold_persons', coalesce(sum((x->>'sold_persons')::int), 0),
    'capped_sold', coalesce(sum((x->>'sold_persons')::int) filter (where coalesce((x->>'max_persons')::int, 0) > 0), 0),
    'capped_max', coalesce(sum((x->>'max_persons')::int) filter (where coalesce((x->>'max_persons')::int, 0) > 0), 0))
    into v_t from jsonb_array_elements(v_rows) x;
  return jsonb_build_object('ok', true, 'today', v_today, 'include_past', coalesce(p_include_past, false),
    'rows', v_rows, 'totals', v_t || jsonb_build_object('fill_percent',
      case when (v_t->>'capped_max')::int > 0 then least(round(100.0 * (v_t->>'capped_sold')::int / (v_t->>'capped_max')::int)::int, 999) end));
end $$;
revoke all on function booking.admin_training_overview(boolean, bigint, text) from public, anon;
grant execute on function booking.admin_training_overview(boolean, bigint, text) to authenticated, service_role;
comment on function booking.admin_training_overview(boolean, bigint, text) is
  'booking_372: Koulutukset-yhteenveto per jakso (täyttöaste, maksettu, avoin saatava, sähköpostivastaanottajat). Vain luku, staff.';
notify pgrst, 'reload schema';
