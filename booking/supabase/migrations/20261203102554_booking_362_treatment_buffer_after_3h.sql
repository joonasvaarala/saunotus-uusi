-- booking_362: tunnin tauko kolmen tunnin hoidon jälkeen (backlog #41).
-- Joonas 3.12.2026: "Tee tunnin tauko kolmen tunnin hoidon jälkeen".
-- Palaveri 23.10.2026: kolmen tunnin hoidon jälkeen tunnin tauko ennen seuraavaa
-- hoitoa (nykyinen Raunin tilapuskuri 15 min liian lyhyt).
--
-- Tuotekohtainen booking.product_config.buffer_after_min (oletus 0).
-- 3 h hoidot (category = treatment, kesto >= 180 min): 60 min.
-- Saatavuus ja varaus käyttävät puskurina greatest(tilan buffer_after_min,
-- tuotteen buffer_after_min). Rituaali–rituaali (buffer_ritual_ritual_min)
-- säilyy. Puskuri on "hoidon jälkeen": päättyvän varauksen tuote määrää
-- tauon ennen seuraavaa, alkavan varauksen tuote tauon omansa jälkeen.
-- Saunottajan kapasiteetissa aiemman 3 h hoidon varaus jatkuu tuotteen
-- puskurin verran (sama tauko myös jos seuraava hoito olisi toisessa tilassa).
-- Olemassa olevia varauksia ei muuteta; puskuri vaikuttaa uusiin aikoihin.
-- Ei koske yleisiä saunavuoroja, tapahtumia, seremonioita eikä koulutuksia.

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1) Tuotekohtainen puskuri
-- ---------------------------------------------------------------------------
alter table booking.product_config
  add column if not exists buffer_after_min integer not null default 0;

alter table booking.product_config
  drop constraint if exists product_config_buffer_after_min_check;

alter table booking.product_config
  add constraint product_config_buffer_after_min_check
  check (buffer_after_min >= 0);

comment on column booking.product_config.buffer_after_min is
  'booking_362: minuuttia istunnon jälkeen, jolloin sama tila (ja saunottaja) ei ole vapaana seuraavalle varaukselle. 0 = vain tilan resources.buffer_after_min. 3 h hoidot = 60.';

update booking.product_config pc
   set buffer_after_min = 60,
       updated_at = now()
 where coalesce(pc.buffer_after_min, 0) <> 60
   and exists (
     select 1 from kb.products p
      where p.id = pc.product_id
        and p.category = 'treatment'
        and coalesce(pc.duration_minutes, p.duration_minutes) >= 180
   );

-- ---------------------------------------------------------------------------
-- 2) Apufunktiot
-- ---------------------------------------------------------------------------
create or replace function booking._product_buffer_after_min(p_product_id bigint)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select pc.buffer_after_min from booking.product_config pc where pc.product_id = p_product_id),
    0)
$$;

comment on function booking._product_buffer_after_min(bigint) is
  'booking_362: tuotteen buffer_after_min, puuttuessa 0.';

create or replace function booking._incoming_buffer_after_min(p_res_id bigint default null)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    nullif(current_setting('booking.product_buffer_after_min', true), '')::integer,
    booking._product_buffer_after_min((select r.product_id from booking.reservations r where r.id = p_res_id)),
    0)
$$;

comment on function booking._incoming_buffer_after_min(bigint) is
  'booking_362: tarkistettavan (uuden tai siirrettävän) varauksen tuote-puskuri. _plan_legs asettaa GUC:n; muuten luetaan p_res_id:n tuotteesta.';

revoke all on function booking._product_buffer_after_min(bigint),
  booking._incoming_buffer_after_min(bigint) from public, anon, authenticated;
grant execute on function booking._product_buffer_after_min(bigint),
  booking._incoming_buffer_after_min(bigint) to service_role;

-- ---------------------------------------------------------------------------
-- 3) _plan_legs: GUC, jotta uusi hoito ilman reservation-id:tä saa puskurinsa
-- ---------------------------------------------------------------------------
create or replace function booking._plan_legs(
  p_product_id bigint, p_start timestamp with time zone, p_end timestamp with time zone, p_persons integer,
  p_space_id bigint default null, p_override boolean default false, p_res_id bigint default null,
  p_skip_therapist boolean default false)
returns setof booking.leg_plan
language plpgsql
security definer
set search_path = ''
as $$
declare
  pc booking.product_config; r record; v_no integer; v_picked boolean; v_cs timestamptz; v_ce timestamptz; v_pool bigint; v_pools bigint[];
  v_sess text; v_code text; v_msg text; v_e_code text; v_e_msg text; v_th bigint; v_row booking.leg_plan;
  v_ob boolean := booking._staff_overbook();
begin
  select * into pc from booking.product_config where product_id = p_product_id;
  if not found or pc.resource_class <> 'resourced' then perform booking._err('not_resourced', 'Tuotteella ei ole resurssisääntöjä'); end if;
  perform set_config('booking.product_buffer_after_min', coalesce(pc.buffer_after_min, 0)::text, true);
  if p_persons is null or p_persons < pc.min_persons then perform booking._err('persons_min', format('Vähimmäishenkilömäärä on %s', pc.min_persons)); end if;
  if pc.max_persons is not null and p_persons > pc.max_persons and not v_ob then perform booking._err('persons_max', format('Enimmäishenkilömäärä on %s', pc.max_persons)); end if;
  v_th := booking._skill_block_resource(pc.required_skill);
  perform booking._lock_resources((select array_agg(x) from (select psr.space_id as x from booking.product_space_rules psr where psr.product_id = p_product_id and psr.active
                                                             union select v_th) q));
  for v_no in select distinct psr.leg_no from booking.product_space_rules psr where psr.product_id = p_product_id and psr.active order by 1 loop
    v_picked := false; v_code := null; v_msg := null;
    for r in select * from booking.product_space_rules psr where psr.product_id = p_product_id and psr.active and psr.leg_no = v_no order by psr.priority loop
      if p_persons < r.min_persons or (r.max_persons is not null and p_persons > r.max_persons and not v_ob) then
        if v_code is null then v_code := 'persons_limit'; v_msg := format('Henkilömäärä %s ei sovi tilaan (%s–%s)', p_persons, r.min_persons, coalesce(r.max_persons::text, '∞')); end if;
        continue;
      end if;
      if v_no = 1 and p_space_id is not null then
        if r.space_id <> p_space_id then continue; end if;
      elsif r.selection = 'manual' then continue; end if;
      v_cs := p_start + make_interval(mins => r.offset_min);
      v_ce := least(p_end, case when r.minutes is null then p_end else v_cs + make_interval(mins => r.minutes) end);
      if r.selection = 'auto_if_blocked' and not (v_no = 1 and p_space_id is not null) then
        if not exists (select 1 from booking.space_blocks b where b.active and b.space_id = r.requires_blocked_space_id and b.during && tstzrange(v_cs, v_ce, '[)')) then
          if v_code is null then v_code := 'lovi_only_when_rauni_closed'; v_msg := 'Lovi tarjotaan vain kun Rauni on suljettu'; end if;
          continue;
        end if;
      end if;
      v_pool := r.pool_id;
      if v_pool is null and v_no = 1 and r.role = 'space' and pc.start_pool_prefix is not null then
        select x.id into v_pool from booking.resources x
         where x.code = pc.start_pool_prefix || to_char(v_cs at time zone booking._tz(), 'HH24MI') and x.parent_id = r.space_id;
        if v_pool is null then
          if v_code is null then v_code := 'no_pool_for_start'; v_msg := 'Alkuajalle ei ole kapasiteettipoolia'; end if;
          continue;
        end if;
      end if;
      v_pools := case when v_pool is null then '{}'::bigint[] else array[v_pool] end;
      v_sess := booking._session_key(v_pools, r.mode, v_cs);
      begin
        perform booking._check_claim(p_res_id, null, r.space_id, r.role, r.mode, v_cs, v_ce, p_persons, v_pools, null, v_sess, false, p_override);
      exception when sqlstate 'BK001' then
        get stacked diagnostics v_e_msg = message_text, v_e_code = pg_exception_detail;
        if v_code is null then v_code := v_e_code; v_msg := v_e_msg; end if;
        continue;
      end;
      v_row := row(v_no, r.role, r.space_id, r.mode, v_pool, r.offset_min, r.minutes, v_cs, v_ce, p_persons, null, v_sess, r.id)::booking.leg_plan;
      return next v_row; v_picked := true; exit;
    end loop;
    if not v_picked then perform booking._err(coalesce(v_code, 'no_space'), coalesce(v_msg, 'Tilaa ei löydy tälle tuotteelle')); end if;
  end loop;

  if pc.required_skill is not null and not p_skip_therapist then
    v_cs := p_start + make_interval(mins => pc.therapist_offset_min);
    v_ce := least(p_end, case when pc.therapist_minutes is null then p_end else v_cs + make_interval(mins => pc.therapist_minutes) end);
    v_sess := case when pc.therapist_session_pool_id is not null then 'T:' || pc.therapist_session_pool_id::text || '@' || extract(epoch from v_cs)::bigint::text end;
    perform booking._check_claim(p_res_id, null, v_th, 'therapist', 'shared', v_cs, v_ce, pc.therapists_needed, '{}'::bigint[], pc.required_skill, v_sess, false, p_override);
    v_row := row(0, 'therapist', v_th, 'shared', null, pc.therapist_offset_min, pc.therapist_minutes, v_cs, v_ce, pc.therapists_needed, pc.required_skill, v_sess, null)::booking.leg_plan;
    return next v_row;
  end if;
  return;
end
$$;

-- ---------------------------------------------------------------------------
-- 4) Exclusive-jonopito: tuote-puskuri pidon tuotteesta ja tulevasta varauksesta
-- ---------------------------------------------------------------------------
create or replace function booking._exclusive_hold_blocks(p_space bigint, p_start timestamp with time zone, p_end timestamp with time zone)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from booking.waitlist_entries w
    join booking.schedule_rules sr on sr.id = w.rule_id and sr.mode = 'exclusive'
    join booking.resources res on res.id = p_space
    where w.space_id = p_space and w.status = 'notified' and w.hold_expires_at > now()
      and p_start < w.ends_at + make_interval(mins => greatest(res.buffer_after_min, booking._product_buffer_after_min(w.product_id)))
      and w.starts_at < p_end + make_interval(mins => greatest(res.buffer_after_min, booking._incoming_buffer_after_min(null)))
      and coalesce(current_setting('booking.waitlist_hold_exempt', true), '') is distinct from 'all'
      and coalesce(current_setting('booking.waitlist_hold_exempt', true), '') is distinct from w.id::text)
$$;

comment on function booking._exclusive_hold_blocks(bigint, timestamp with time zone, timestamp with time zone) is
  'booking_194: voimassa oleva exclusive-jonopito (puskuri mukana). Ei väisty ylibuukkauksella eikä staff-roolilla. Haltijan exempt ja ''all'' eivät osu. booking_362: tuotekohtainen buffer_after_min mukana.';

-- ---------------------------------------------------------------------------
-- 5) _private_overlap_code
-- ---------------------------------------------------------------------------
create or replace function booking._private_overlap_code(
  p_space bigint, p_mode text, p_start timestamp with time zone, p_end timestamp with time zone,
  p_exclude bigint default null, p_pools bigint[] default null)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_res booking.resources;
  v_ritual boolean := booking._is_ritual(p_pools);
  v_exist_gap integer;
  v_new_gap integer;
  v_new_buf integer;
  v_maxgap integer;
  v_key text := booking._session_key(p_pools, p_mode, p_start);
  x record;
begin
  select * into v_res from booking.resources where id = p_space;
  if not found or p_start is null or p_end is null or p_end <= p_start then return null; end if;
  v_new_buf := booking._incoming_buffer_after_min(p_exclude);
  v_maxgap := greatest(
    v_res.buffer_after_min,
    coalesce(v_res.buffer_ritual_ritual_min, 0),
    v_new_buf,
    (select coalesce(max(pc.buffer_after_min), 0) from booking.product_config pc));
  for x in
    select c.mode, c.claim_start, c.claim_end, c.session_key, c.pool_ids, c.product_id
      from booking.v_claims c
     where c.resource_id = p_space and c.role = 'space' and c.reservation_id is distinct from p_exclude
       and booking._res_active(c.status, c.hold_expires_at)
       and c.claim_start < p_end + make_interval(mins => v_maxgap)
       and c.claim_end > p_start - make_interval(mins => v_maxgap)
     order by (c.mode = 'exclusive') desc
  loop
    if v_ritual and booking._is_ritual(x.pool_ids) and v_res.buffer_ritual_ritual_min is not null then
      v_exist_gap := v_res.buffer_ritual_ritual_min;
      v_new_gap := v_res.buffer_ritual_ritual_min;
    else
      v_exist_gap := greatest(v_res.buffer_after_min, booking._product_buffer_after_min(x.product_id));
      v_new_gap := greatest(v_res.buffer_after_min, v_new_buf);
    end if;
    if not (p_start < x.claim_end + make_interval(mins => v_exist_gap) and x.claim_start < p_end + make_interval(mins => v_new_gap)) then
      continue;
    end if;
    if x.mode = 'exclusive' then return 'private_booked'; end if;
    if coalesce(p_mode, '') = 'exclusive' then return 'public_shift_booked'; end if;
    if v_res.session_exclusive and (v_key is null or v_key is distinct from x.session_key) then return 'space_busy'; end if;
  end loop;
  if booking._exclusive_hold_blocks(p_space, p_start, p_end) then return 'private_booked'; end if;
  return null;
end
$$;

comment on function booking._private_overlap_code(bigint, text, timestamp with time zone, timestamp with time zone, bigint, bigint[]) is
  'booking_194: sama ikkuna kuin _check_claim (buffer_after_min, rituaali–rituaali buffer_ritual_ritual_min, exclusive-jonopito). null = kortti ei ole varattu. booking_362: tuotekohtainen buffer_after_min.';

-- ---------------------------------------------------------------------------
-- 6) _check_claim
-- ---------------------------------------------------------------------------
create or replace function booking._check_claim(
  p_res_id bigint, p_leg_id bigint, p_resource bigint, p_role text, p_mode text,
  p_start timestamp with time zone, p_end timestamp with time zone, p_persons integer, p_pools bigint[],
  p_skill text, p_session_key text, p_quota_exempt boolean default false, p_override boolean default false,
  p_phase text default 'all')
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_res booking.resources; v_range tstzrange := tstzrange(p_start, p_end, '[)');
  x record; v_pool bigint; v_cap integer; v_peak integer; v_exist_gap integer; v_new_gap integer; v_maxgap integer; v_ritual boolean;
  v_new_buf integer;
  v_ob boolean := booking._staff_overbook(); v_os boolean := booking._staff_off_schedule();
begin
  select * into v_res from booking.resources where id = p_resource;
  if not found then perform booking._err('resource_not_found', 'Resurssia ei löydy'); end if;
  perform pg_advisory_xact_lock(hashtextextended('booking:space:' || p_resource::text, 0));

  if p_phase in ('all', 'blocks') then
    if not p_override and not v_os and exists (select 1 from booking.space_blocks b where b.active and b.space_id = p_resource and b.during && v_range
                                    and not booking._event_block_is_own(b.event_block_id, p_res_id, p_pools)) then
      if p_role = 'therapist' then perform booking._err('therapist_closed', 'Saunottajat eivät ole saatavilla tälle ajalle (hoidot kiinni)');
      else perform booking._err('space_closed', 'Aika ei ole varattavissa (tila suljettu)'); end if;
    end if;
    if p_phase = 'blocks' then return; end if;
  end if;

  if p_role = 'therapist' then
    -- Ylibuukkaus ei vapauta saunottajaa kahteen varaukseen. Erillinen ylitys (p_override + perustelu) säilyy.
    if not p_override and booking._therapist_slack(p_skill, p_start, p_end, p_persons, p_session_key, p_leg_id, p_res_id) < 0 then
      perform booking._err('no_therapist', 'Ei vapaata saunottajaa tälle ajalle');
    end if;
    return;
  elsif p_role = 'group' then
    return;
  end if;

  v_ritual := booking._is_ritual(p_pools);
  v_new_buf := booking._incoming_buffer_after_min(p_res_id);
  v_maxgap := greatest(
    v_res.buffer_after_min,
    coalesce(v_res.buffer_ritual_ritual_min, 0),
    v_new_buf,
    (select coalesce(max(pc.buffer_after_min), 0) from booking.product_config pc));
  -- booking_194: exclusive ja session_exclusive eivät riipu ylibuukkauslipusta. Kapasiteetti (shared, sama istunto) riippuu.
  -- booking_362: tuotekohtainen puskuri, epäsymmetrinen (päättyvän ja alkavan tuotteen buffer_after_min).
  for x in
    select c.mode, c.claim_start, c.claim_end, c.session_key, c.pool_ids, c.product_id
      from booking.v_claims c
     where c.resource_id = p_resource and c.role = 'space' and c.reservation_id is distinct from p_res_id
       and booking._res_active(c.status, c.hold_expires_at)
       and c.claim_start < p_end + make_interval(mins => v_maxgap) and c.claim_end > p_start - make_interval(mins => v_maxgap)
     order by (c.mode = 'exclusive') desc
  loop
    if v_ritual and booking._is_ritual(x.pool_ids) and v_res.buffer_ritual_ritual_min is not null then
      v_exist_gap := v_res.buffer_ritual_ritual_min;
      v_new_gap := v_res.buffer_ritual_ritual_min;
    else
      v_exist_gap := greatest(v_res.buffer_after_min, booking._product_buffer_after_min(x.product_id));
      v_new_gap := greatest(v_res.buffer_after_min, v_new_buf);
    end if;
    if not (p_start < x.claim_end + make_interval(mins => v_exist_gap) and x.claim_start < p_end + make_interval(mins => v_new_gap)) then continue; end if;
    if p_mode = 'exclusive' and x.mode = 'exclusive' then
      perform booking._err('private_booked', 'Ajalle on jo yksityinen varaus – päällekkäistä varausta ei voi tehdä.');
    elsif p_mode = 'exclusive' then
      perform booking._err('public_shift_booked', 'Tälle ajalle on jo varaus – yksityisvuoroa ei voi varata päällekkäin.');
    elsif x.mode = 'exclusive' then
      perform booking._err('private_booked', 'Ajalle on jo yksityinen varaus – päällekkäistä varausta ei voi tehdä.');
    elsif v_res.session_exclusive and (p_session_key is null or p_session_key is distinct from x.session_key) then
      perform booking._err('space_busy', 'Tilassa on toinen istunto tälle ajalle – päällekkäistä varausta ei voi tehdä.');
    end if;
  end loop;

  -- Exclusive-jonopito on yksityinen claim: ylibuukkaus ei ohita (eikä _waitlist_hold_countsin staff-poikkeus).
  if booking._exclusive_hold_blocks(p_resource, p_start, p_end) then
    perform booking._err('private_booked', 'Ajalle on jo yksityinen varaus – päällekkäistä varausta ei voi tehdä.');
  end if;

  if p_mode = 'shared' and not v_ob then
    foreach v_pool in array coalesce(p_pools, '{}') loop
      select r.capacity into v_cap from booking.resources r where r.id = v_pool and r.kind = 'capacity_pool' and r.parent_id = p_resource;
      if v_cap is null then perform booking._err('bad_pool', 'Kapasiteettipooli ' || v_pool::text || ' ei kuulu tähän tilaan'); end if;
      if not p_quota_exempt then
        v_peak := booking._pool_peak(v_pool, p_start, p_end, p_res_id);
        if v_peak + p_persons > v_cap then
          perform booking._err('capacity_exceeded', format('Ei tarpeeksi vapaita paikkoja (vapaana %s, pyydetty %s)', greatest(v_cap - v_peak, 0), p_persons));
        end if;
      end if;
    end loop;
  end if;
end
$$;

comment on function booking._check_claim(bigint, bigint, bigint, text, text, timestamp with time zone, timestamp with time zone, integer, bigint[], text, text, boolean, boolean, text) is
  'Varausjalan tarkistus. Rooli therapist + aktiivinen space_blocks sulkuresurssilla → therapist_closed (hoidot kiinni), ei no_therapist. no_therapist vain kun slack < 0 eikä sulkua ole. p_override ohittaa sulun. Joonas 1.11.2026: sama sulku koskee jokaista tuotetta, jonka required_skill osoittaa tähän resurssiin. booking_362: tuotekohtainen buffer_after_min.';

-- ---------------------------------------------------------------------------
-- 7) _therapist_slack: aiemman hoidon tuote-puskuri jatkaa saunottajan varausta
-- ---------------------------------------------------------------------------
create or replace function booking._therapist_slack(
  p_skill text, p_from timestamp with time zone, p_to timestamp with time zone,
  p_persons integer default 1, p_session_key text default null,
  p_exclude_leg bigint default null, p_exclude_res bigint default null)
returns integer
language plpgsql
stable
security definer
set search_path = ''
set jit = 'off'
as $$
declare v_shift boolean; v_th bigint; v_slack integer;
begin
  select s.shift_based into v_shift from booking.skills s where s.code = p_skill and s.active;
  if v_shift is null then perform booking._err('skill_unknown', 'Saunottajan taitoa ei tunneta: ' || coalesce(p_skill, '?')); end if;
  v_th := booking._skill_block_resource(p_skill);                    -- booking_18: vuoropohjaiset -> saunottaja; henkilömääräpohjaiset (laura) -> oma resurssi

  if not v_shift then
    with dem0 as (
      select coalesce(c.session_key, 'L' || c.leg_id::text) as k, c.claim_start as s,
             c.claim_end + make_interval(mins => booking._product_buffer_after_min(c.product_id)) as e, max(c.persons) as n
        from booking.v_claims c
       where c.role = 'therapist' and c.skill = p_skill and booking._res_active(c.status, c.hold_expires_at)
         and c.claim_start < p_to and c.claim_end + make_interval(mins => booking._product_buffer_after_min(c.product_id)) > p_from
         and (p_exclude_leg is null or c.leg_id is distinct from p_exclude_leg) and c.reservation_id is distinct from p_exclude_res
       group by 1, 2, 3
      union all select coalesce(p_session_key, 'NEW'), p_from, p_to, p_persons),
    dem as (select k, s, e, max(n) as n from dem0 group by k, s, e),
    pts as (select p_from as t union select s from dem where s > p_from and s < p_to
            union select b.starts_at from booking.space_blocks b where b.active and b.space_id = v_th and b.starts_at > p_from and b.starts_at < p_to
            union select b.ends_at from booking.space_blocks b where b.active and b.space_id = v_th and b.ends_at > p_from and b.ends_at < p_to),
    cap as (select count(distinct ts.staff_id)::int as c from booking.therapist_skills() ts where ts.skill = p_skill)
    select min(case when exists (select 1 from booking.space_blocks b where b.active and b.space_id = v_th and b.during @> pts.t) then 0 else (select c from cap) end
               - (select coalesce(sum(dem.n), 0) from dem where dem.s <= pts.t and dem.e > pts.t))::int
      into v_slack from pts;
    return v_slack;
  end if;

  with sk as (select s.code, (row_number() over (order by s.code) - 1)::int as i from booking.skills s where s.active and s.shift_based),
  me as (select (1 << sk.i) as bit from sk where sk.code = p_skill),
  duty as (select d.starts_at as s, d.ends_at as e,
                  coalesce((select sum(1 << sk.i) from sk where sk.code = any (d.skills)), 0)::int as mask
             from booking.therapist_on_duty(p_from, p_to) d),
  dem0 as (
    select coalesce(c.session_key, 'L' || c.leg_id::text) as k, c.claim_start as s,
           c.claim_end + make_interval(mins => booking._product_buffer_after_min(c.product_id)) as e, max(c.persons) as n, (1 << sk.i) as bit
      from booking.v_claims c join sk on sk.code = c.skill
     where c.role = 'therapist' and booking._res_active(c.status, c.hold_expires_at)
       and c.claim_start < p_to and c.claim_end + make_interval(mins => booking._product_buffer_after_min(c.product_id)) > p_from
       and (p_exclude_leg is null or c.leg_id is distinct from p_exclude_leg) and c.reservation_id is distinct from p_exclude_res
     group by 1, 2, 3, sk.i
    union all select coalesce(p_session_key, 'NEW'), p_from, p_to, p_persons, (select bit from me)),
  dem as (select k, s, e, bit, max(n) as n from dem0 group by k, s, e, bit),
  pts as (select p_from as t
          union select dem.s from dem where dem.s > p_from and dem.s < p_to
          union select duty.s from duty where duty.s > p_from and duty.s < p_to
          union select duty.e from duty where duty.e > p_from and duty.e < p_to
          union select b.starts_at from booking.space_blocks b where b.active and b.space_id = v_th and b.starts_at > p_from and b.starts_at < p_to
          union select b.ends_at from booking.space_blocks b where b.active and b.space_id = v_th and b.ends_at > p_from and b.ends_at < p_to),
  subs as (select m from generate_series(1, (1 << (select count(*)::int from sk)) - 1) m where (m & (select bit from me)) <> 0)
  select min(case when exists (select 1 from booking.space_blocks b where b.active and b.space_id = v_th and b.during @> pts.t) then 0
                  else (select count(*) from duty where duty.s <= pts.t and duty.e > pts.t and (duty.mask & subs.m) <> 0) end
             - (select coalesce(sum(dem.n), 0) from dem where dem.s <= pts.t and dem.e > pts.t and (dem.bit & subs.m) <> 0))::int
    into v_slack from pts cross join subs;
  return v_slack;
end
$$;

comment on function booking._therapist_slack(text, timestamp with time zone, timestamp with time zone, integer, text, bigint, bigint) is
  'booking_227b: null p_exclude_leg does not drop claims whose leg_id is null. booking_362: aiemman varauksen tuote-puskuri jatkaa saunottajan varausta.';
