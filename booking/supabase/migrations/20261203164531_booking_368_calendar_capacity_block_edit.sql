-- ============================================================
-- booking_368_calendar_capacity_block_edit: Kalenteri ja sulut (UX-vaihe 3, osa 6; HALL-KALENTERI-01, HALL-SULUT-01).
--  Vain UUSIA funktioita. Ei muuta yhtään nykyistä funktiota, triggeriä, taulua, riviä, sulkua, sääntöä, hintaa, ALV:ia tai osoitetta.
--  1) booking._capacity_range_core(from, to): päiväkohtainen täyttöaste (vain luku). Lähde on sama _sessions(..., false) kuin admin_day_view'ssa,
--     joten kalenterin luvut ja päivänäkymän luvut tulevat samasta laskennasta. Varatut henkilöt = aktiiviset varaukset samalla säännöllä ja alkuajalla.
--     Yksityinen (exclusive) vuoro lasketaan täyteen, kun siihen on varaus. Suljettu / estetty vuoro ilman varauksia ei kasvata kapasiteettia.
--  2) booking.admin_capacity_range(from, to): kuukausinäkymän täyttöasteet + sulut (laji: manual / calendar / event) – staff, vain luku.
--  3) booking.admin_preview_block(space, from, to, block_id): esikatselu ennen sulun tallennusta (blocks.manage, vain luku): estävät varaukset,
--     osuvat vuorot (nykyinen ja sulun jälkeinen tila) ja päällekkäiset sulut. Sama ehto kuin admin_create_block'in has_reservations-tarkistus.
--  4) booking.admin_update_block(id, from, to, reason): käsin tehdyn sulun muokkaus (blocks.manage). Kalenteri- ja tapahtumasulut (closure_event_id /
--     event_block_id) eivät muutu: sama suoja kuin space_blocks_managed_guard. Nykyiset space_blocks-triggerit (jonon avaus, kalenterin kirjoitusjono,
--     audit) hoitavat muutoksen kuten ennenkin; Työvuoro-Tapion polut (shift_offer_ensure_closure, svc_*) eivät muutu.
--  Ei kosketa: _sessions, _resolve_session, admin_create_block, admin_delete_block, admin_calendar_space_blocks, admin_day_view, apply_closure_events, closure_*.
-- Rollback: rollbacks/20261203164531_booking_368_ROLLBACK.sql
-- ============================================================
set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1) Täyttöasteen laskenta (sisäinen, ei anon/authenticated-oikeutta)
-- ---------------------------------------------------------------------------
create function booking._capacity_range_core(p_from date, p_to date) returns jsonb
language sql stable security definer set search_path = '' as $$
  with rv as (
    select r.rule_id, r.starts_at, sum(r.persons)::int as n
      from booking.reservations r
     where r.rule_id is not null
       and r.starts_at >= (p_from::timestamp at time zone 'Europe/Helsinki')
       and r.starts_at < ((p_to + 1)::timestamp at time zone 'Europe/Helsinki')
       and booking._res_active(r.status, r.hold_expires_at)
     group by r.rule_id, r.starts_at
  ), s as (
    select x.session_date, x.status, x.mode, x.max_persons, coalesce(x.remaining, x.max_persons) as rem, coalesce(rv.n, 0) as booked
      from booking._sessions(p_from, p_to, null, false) x
      left join rv on rv.rule_id = x.rule_id and rv.starts_at = x.starts_at
  ), e as (
    select s.*,
           case when s.status = 'unavailable' and s.booked = 0 then 0
                when s.mode = 'exclusive' then s.max_persons
                when s.status = 'unavailable' then s.booked
                else least(s.max_persons, s.booked + greatest(s.rem, 0)) end as cap_eff,
           case when s.mode = 'exclusive' then (case when s.booked > 0 then s.max_persons else 0 end) else s.booked end as booked_eff
      from s
  ), d as (
    select e.session_date,
           count(*)::int as sessions,
           count(*) filter (where e.status = 'available')::int as available,
           count(*) filter (where e.status = 'full')::int as full,
           count(*) filter (where e.status = 'closed')::int as closed,
           count(*) filter (where e.status = 'unavailable')::int as unavailable,
           sum(e.cap_eff)::int as capacity,
           sum(e.booked_eff)::int as booked,
           sum(e.booked)::int as persons
      from e group by e.session_date)
  select coalesce(jsonb_agg(jsonb_build_object(
           'date', g.d, 'sessions', coalesce(d.sessions, 0), 'available', coalesce(d.available, 0), 'full', coalesce(d.full, 0),
           'closed', coalesce(d.closed, 0), 'unavailable', coalesce(d.unavailable, 0),
           'capacity', coalesce(d.capacity, 0), 'booked', coalesce(d.booked, 0), 'persons', coalesce(d.persons, 0),
           'fill_pct', case when coalesce(d.capacity, 0) > 0 then least(100, round(100.0 * d.booked / d.capacity))::int end)
         order by g.d), '[]'::jsonb)
    from (select p_from + i as d from generate_series(0, p_to - p_from) i) g left join d on d.session_date = g.d
$$;
comment on function booking._capacity_range_core(date, date) is 'booking_368: päiväkohtainen täyttöaste samasta _sessions-laskennasta kuin admin_day_view. Vain luku.';
revoke all on function booking._capacity_range_core(date, date) from public, anon, authenticated;
grant execute on function booking._capacity_range_core(date, date) to service_role;

-- ---------------------------------------------------------------------------
-- 2) Kuukausinäkymän luku
-- ---------------------------------------------------------------------------
create function booking.admin_capacity_range(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform booking._require_staff();
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 99 then perform booking._err('bad_range', 'Virheellinen aikaväli (enintään 100 päivää)'); end if;
  return jsonb_build_object(
    'from', p_from, 'to', p_to,
    'can_edit', coalesce(booking.has_permission('blocks.manage'), false),
    'days', booking._capacity_range_core(p_from, p_to),
    'blocks', coalesce((select jsonb_agg(jsonb_build_object(
                'id', b.id, 'space_id', b.space_id, 'space_name', r.name, 'resource_code', r.code, 'starts_at', b.starts_at, 'ends_at', b.ends_at, 'reason', b.reason,
                'kind', case when b.closure_event_id is not null then 'calendar' when b.event_block_id is not null then 'event' else 'manual' end)
                order by b.starts_at, b.id)
              from booking.space_blocks b join booking.resources r on r.id = b.space_id
             where b.active and b.starts_at < ((p_to + 1)::timestamp at time zone 'Europe/Helsinki') and b.ends_at > (p_from::timestamp at time zone 'Europe/Helsinki')), '[]'::jsonb));
end $$;
comment on function booking.admin_capacity_range(date, date) is 'booking_368: kalenterin kuukausinäkymän täyttöasteet ja sulut (laji manual/calendar/event). Vain luku.';
revoke all on function booking.admin_capacity_range(date, date) from public, anon;
grant execute on function booking.admin_capacity_range(date, date) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3) Sulun esikatselu (uusi sulku tai muokkaus)
-- ---------------------------------------------------------------------------
create function booking.admin_preview_block(p_space_id bigint, p_starts_at timestamptz, p_ends_at timestamptz, p_block_id bigint default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_space booking.resources; v_old booking.space_blocks;
  v_res jsonb; v_ses jsonb; v_rel jsonb; v_ovl jsonb;
  v_from date; v_to date; v_cut boolean := false;
begin
  perform booking._require_permission('blocks.manage');
  select * into v_space from booking.resources where id = p_space_id;
  if not found then perform booking._err('not_found', 'Kohdetta ei löydy'); end if;
  if p_starts_at is null or p_ends_at is null or p_ends_at <= p_starts_at then perform booking._err('bad_range', 'Sulun loppuajan on oltava alkuajan jälkeen'); end if;
  if p_ends_at - p_starts_at > interval '400 days' then perform booking._err('bad_range', 'Sulku voi olla enintään 400 päivää'); end if;
  if p_block_id is not null then
    select * into v_old from booking.space_blocks where id = p_block_id;
    if not found or not v_old.active then perform booking._err('not_found', 'Sulkua ei löydy'); end if;
    if v_old.closure_event_id is not null then perform booking._err('closure_managed', 'Tämä sulku tulee sulkukalenterista – muuta tai poista tapahtuma kalenterissa (tai merkitse tapahtuma ohitettavaksi)'); end if;
    if v_old.event_block_id is not null then perform booking._err('event_managed', 'Tämä sulku tulee tapahtumasta – muuta tapahtuman resurssivarauksia tapahtumien hallinnassa'); end if;
  end if;
  -- estävät varaukset: sama ehto kuin admin_create_block (v_claims, aktiivinen, päällekkäinen)
  select coalesce(jsonb_agg(jsonb_build_object(
           'reservation_id', x.reservation_id, 'order_no', o.order_no, 'status', x.status, 'persons', x.persons, 'starts_at', r.starts_at, 'ends_at', r.ends_at,
           'claim_start', x.claim_start, 'claim_end', x.claim_end, 'customer_name', cu.name, 'product_name', coalesce(it.product_name, p.name), 'role', x.role)
           order by x.claim_start, x.reservation_id), '[]'::jsonb)
    into v_res
    from booking.v_claims x
    join booking.reservations r on r.id = x.reservation_id
    left join booking.orders o on o.id = x.order_id
    left join booking.customers cu on cu.id = o.customer_id
    left join booking.order_items it on it.id = r.order_item_id
    left join kb.products p on p.id = r.product_id
   where x.resource_id = p_space_id and booking._res_active(x.status, x.hold_expires_at)
     and tstzrange(x.claim_start, x.claim_end, '[)') && tstzrange(p_starts_at, p_ends_at, '[)');
  -- osuvat vuorot (vain tämän tilan säännöt): jaettu vuoro näkyy täytenä (jonoon), yksityinen suljetaan – kuten _sessions
  v_from := (p_starts_at at time zone 'Europe/Helsinki')::date;
  v_to := least((p_ends_at at time zone 'Europe/Helsinki')::date, v_from + 89);
  v_cut := (p_ends_at at time zone 'Europe/Helsinki')::date > v_to;
  select coalesce(jsonb_agg(jsonb_build_object('rule_id', s.rule_id, 'label', s.label, 'mode', s.mode, 'starts_at', s.starts_at, 'ends_at', s.ends_at,
           'status_now', s.status, 'status_after', case when s.status = 'closed' then 'closed' when s.mode = 'exclusive' then 'unavailable' when s.status = 'unavailable' then 'unavailable' else 'full' end)
           order by s.starts_at, s.rule_id), '[]'::jsonb)
    into v_ses
    from booking._sessions(v_from, v_to, null, false) s join booking.schedule_rules sr on sr.id = s.rule_id
   where sr.space_id = p_space_id and s.starts_at < p_ends_at and s.ends_at > p_starts_at;
  if v_old.id is not null then
    select coalesce(jsonb_agg(jsonb_build_object('rule_id', s.rule_id, 'label', s.label, 'mode', s.mode, 'starts_at', s.starts_at, 'ends_at', s.ends_at, 'status_now', s.status)
             order by s.starts_at, s.rule_id), '[]'::jsonb)
      into v_rel
      from booking._sessions((v_old.starts_at at time zone 'Europe/Helsinki')::date, least((v_old.ends_at at time zone 'Europe/Helsinki')::date, (v_old.starts_at at time zone 'Europe/Helsinki')::date + 89), null, false) s
      join booking.schedule_rules sr on sr.id = s.rule_id
     where sr.space_id = p_space_id and s.starts_at < v_old.ends_at and s.ends_at > v_old.starts_at
       and not (s.starts_at < p_ends_at and s.ends_at > p_starts_at);
  else v_rel := '[]'::jsonb; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'starts_at', b.starts_at, 'ends_at', b.ends_at, 'reason', b.reason,
           'kind', case when b.closure_event_id is not null then 'calendar' when b.event_block_id is not null then 'event' else 'manual' end) order by b.starts_at, b.id), '[]'::jsonb)
    into v_ovl
    from booking.space_blocks b
   where b.active and b.space_id = p_space_id and b.id is distinct from p_block_id and b.starts_at < p_ends_at and b.ends_at > p_starts_at;
  return jsonb_build_object('ok', true, 'space', jsonb_build_object('id', v_space.id, 'code', v_space.code, 'name', v_space.name),
    'starts_at', p_starts_at, 'ends_at', p_ends_at, 'block_id', p_block_id,
    'can_save', jsonb_array_length(v_res) = 0, 'reservations', v_res,
    'sessions', v_ses, 'sessions_truncated', v_cut, 'sessions_released', v_rel, 'overlapping_blocks', v_ovl);
end $$;
comment on function booking.admin_preview_block(bigint, timestamptz, timestamptz, bigint) is 'booking_368: sulun esikatselu (estävät varaukset, osuvat vuorot, päällekkäiset sulut). Vain luku.';
revoke all on function booking.admin_preview_block(bigint, timestamptz, timestamptz, bigint) from public, anon;
grant execute on function booking.admin_preview_block(bigint, timestamptz, timestamptz, bigint) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4) Käsin tehdyn sulun muokkaus
-- ---------------------------------------------------------------------------
create function booking.admin_update_block(p_id bigint, p_starts_at timestamptz, p_ends_at timestamptz, p_reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_old booking.space_blocks; v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  perform booking._require_permission('blocks.manage');
  if p_starts_at is null or p_ends_at is null or p_ends_at <= p_starts_at then perform booking._err('bad_range', 'Sulun loppuajan on oltava alkuajan jälkeen'); end if;
  if p_ends_at - p_starts_at > interval '400 days' then perform booking._err('bad_range', 'Sulku voi olla enintään 400 päivää'); end if;
  if char_length(coalesce(v_reason, '')) > 300 then perform booking._err('invalid_value', 'Syy enintään 300 merkkiä'); end if;
  select * into v_old from booking.space_blocks where id = p_id;
  if not found or not v_old.active then perform booking._err('not_found', 'Sulkua ei löydy'); end if;
  if v_old.closure_event_id is not null then perform booking._err('closure_managed', 'Tämä sulku tulee sulkukalenterista – muuta tai poista tapahtuma kalenterissa (tai merkitse tapahtuma ohitettavaksi)'); end if;
  if v_old.event_block_id is not null then perform booking._err('event_managed', 'Tämä sulku tulee tapahtumasta – muuta tapahtuman resurssivarauksia tapahtumien hallinnassa'); end if;
  perform pg_advisory_xact_lock(hashtextextended('booking:space:' || v_old.space_id::text, 0));
  -- sama tarkistus kuin admin_create_block: uudella ajalla ei saa olla varauksia
  perform booking._expire_holds(v_old.space_id);
  if exists (select 1 from booking.v_claims c where c.resource_id = v_old.space_id and booking._res_active(c.status, c.hold_expires_at)
              and tstzrange(c.claim_start, c.claim_end, '[)') && tstzrange(p_starts_at, p_ends_at, '[)')) then
    perform booking._err('has_reservations', 'Ajalla on varauksia – peru ne ensin');
  end if;
  if (v_old.starts_at, v_old.ends_at, v_old.reason) is not distinct from (p_starts_at, p_ends_at, v_reason) then
    return jsonb_build_object('ok', true, 'id', p_id, 'unchanged', true);
  end if;
  update booking.space_blocks set starts_at = p_starts_at, ends_at = p_ends_at, reason = v_reason where id = p_id;
  return jsonb_build_object('ok', true, 'id', p_id);
end $$;
comment on function booking.admin_update_block(bigint, timestamptz, timestamptz, text) is 'booking_368: käsin tehdyn sulun ajan ja syyn muokkaus. Kalenteri- ja tapahtumasulut eivät muutu.';
revoke all on function booking.admin_update_block(bigint, timestamptz, timestamptz, text) from public, anon;
grant execute on function booking.admin_update_block(bigint, timestamptz, timestamptz, text) to authenticated, service_role;
