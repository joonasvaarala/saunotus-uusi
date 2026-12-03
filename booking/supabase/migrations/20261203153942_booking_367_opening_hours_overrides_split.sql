-- ============================================================
-- booking_367_opening_hours_overrides_split: Aukiolot-näkymän tausta (UX-vaihe 3, osa 5 + 5b; HALL-TILAT-01/02, luonnos 03).
--  Lähde pysyy samana: booking.schedule_rules on viikkopohja sellaisenaan. Dataa ei siirretä eikä yhtään nykyistä sääntöä,
--  hintaa, ALV-arvoa, varianttia, osoitetta tai varausta muuteta. Uudet toiminnot ovat henkilökunnan käyttöön (rules.edit).
--  1) Poikkeuspäivät: booking.session_overrides (vuoro + päivä): suljettu (closed) tai yhden päivän kapasiteetti (capacity, vain
--     yleiset vuorot). Taulu on tyhjä, joten saatavuus ei muutu ennen kuin henkilökunta lisää rivin.
--     - _sessions: nykyinen funktio nimetään _sessions_base_367:ksi (runko ennallaan, ei kopioida) ja uusi _sessions lukee sen tulokset
--       sellaisenaan ja soveltaa vain ohitusrivin: suljettu → 'unavailable' / remaining 0 ('closed' = myynti päättynyt säilyy),
--       kapasiteetti → remaining = min(nykyinen, kapasiteetti − varatut), alle min_persons → 'full'. Ilman ohitusriviä tulos on sama rivi.
--     - Varauksen tarkistus: uusi BEFORE-triggeri reservations_session_override estää uuden varauksen / siirron / henkilömäärän
--       kasvun suljettuun tai täyteen poikkeusvuoroon (ohitus: henkilökunnan ylivaraus, override_reason, off-schedule, quota_exempt).
--       Ei koske maksun vahvistusta (pending → confirmed samalla vuorolla) eikä olemassa olevia varauksia. Ilman ohitusrivejä ei tee mitään.
--     - admin_session_override_set(rule_ids, date, closed, capacity, note, preview): esikatselu (vuorot, varaukset) ja tallennus/poisto.
--  2) Kertavuorot: schedule_rules.kind sallii arvon 'extra' (muoto kuten tapahtumalla: yksi päivä). admin_extra_session_create
--     kopioi pohjasäännön (tuote, tila, tyyppi, hinnoittelu, poolit) yhdelle päivälle; admin_extra_session_cancel peruu varauksettoman.
--  3) Vuoron muutos "voimassa alkaen": admin_schedule_rule_split(rule, from, until, patch, preview). Vanha sääntö päättyy päivää ennen,
--     uusi alkaa (muutetut kentät: alkamisaika, kesto, viikonpäivät, henkilömäärät, myynnin sulkeutuminen, nimi, hintavariantti), ja
--     until-päivän jälkeen jatkuu vanhan säännön tarkka kopio. Tällä liitetään hintavariantti (kausihinta) vuoroon. Varaukset säilyvät:
--     saman aikaiset varaukset (ja jonot, poikkeukset) siirtyvät uuteen sääntöön ennallaan, eri aikaan jäävät vanhaan sääntöön
--     varattuun aikaansa. Esikatselu näyttää päivät ja varaukset ennen tallennusta.
--  4) admin_opening_hours_overview: viikkopohja, kertavuorot, poikkeukset ja sivuston aukiolotekstit (kb.opening_hours) varoitusta varten.
--  Ei kosketa: _resolve_session, _rule_price, _pools_remaining, _check_claim, reservations_validate, public_*-funktiot, hinnat.
-- Rollback: rollbacks/20261203153942_booking_367_ROLLBACK.sql
-- ============================================================
set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 1) Poikkeuspäivät: taulu
-- ---------------------------------------------------------------------------
create table booking.session_overrides (
  id bigint generated always as identity primary key,
  rule_id bigint not null references booking.schedule_rules(id) on delete cascade,
  session_date date not null,
  closed boolean not null default false,
  capacity integer,
  note text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint session_overrides_uq unique (rule_id, session_date),
  constraint session_overrides_capacity_check check (capacity is null or (capacity >= 0 and capacity <= 1000)),
  constraint session_overrides_one_kind check (closed or capacity is not null),
  constraint session_overrides_not_both check (not (closed and capacity is not null)),
  constraint session_overrides_note_len check (note is null or char_length(note) <= 300)
);
comment on table booking.session_overrides is 'booking_367: yhden päivän poikkeus vuorolle (suljettu tai kapasiteetti). Tyhjä taulu = saatavuus kuten viikkopohja.';
alter table booking.session_overrides enable row level security;
create policy staff_read on booking.session_overrides for select to authenticated using ((select booking.is_staff()));
revoke all on booking.session_overrides from anon, public;
grant select on booking.session_overrides to authenticated;
grant all on booking.session_overrides to service_role;
create trigger audit_trg after insert or delete or update on booking.session_overrides for each row execute function booking.audit_trg();
create trigger session_overrides_updated before update on booking.session_overrides for each row execute function booking.set_updated_at();

-- Varatut henkilöt samassa vuorossa (sama tuote, tila ja alkamishetki; myös split-segmenttien vanhat varaukset)
create function booking._session_override_booked(p_rule_id bigint, p_starts_at timestamptz, p_exclude bigint default null) returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(r.persons), 0)::integer
    from booking.reservations r
    join booking.schedule_rules sr on sr.id = r.rule_id
    join booking.schedule_rules me on me.id = p_rule_id
   where sr.product_id = me.product_id and r.space_id = me.space_id and r.starts_at = p_starts_at
     and r.status in ('pending', 'confirmed') and booking._res_active(r.status, r.hold_expires_at)
     and r.id is distinct from p_exclude
$$;
revoke all on function booking._session_override_booked(bigint, timestamptz, bigint) from public, anon, authenticated;
grant execute on function booking._session_override_booked(bigint, timestamptz, bigint) to service_role;

-- ---------------------------------------------------------------------------
-- 1b) _sessions: nykyinen runko _sessions_base_367:ksi, uusi kääre soveltaa ohitusrivit
-- ---------------------------------------------------------------------------
alter function booking._sessions(date, date, bigint, boolean) rename to _sessions_base_367;
revoke all on function booking._sessions_base_367(date, date, bigint, boolean) from public, anon, authenticated;
grant execute on function booking._sessions_base_367(date, date, bigint, boolean) to service_role;

create function booking._sessions(p_from date, p_to date, p_product_id bigint default null::bigint, p_only_bookable boolean default true)
 returns table(rule_id bigint, product_id bigint, label text, mode text, session_date date, starts_at timestamp with time zone, ends_at timestamp with time zone, status text, remaining integer, min_persons integer, max_persons integer, price_mode text, unit_price numeric, base_price numeric, included_persons integer, extra_person_price numeric, sale_closes_at timestamp with time zone, label_en text)
 language sql stable security definer set search_path to ''
as $function$
  -- booking_367: ohitusrivi (session_overrides) sovelletaan perusfunktion riviin; ilman riviä tulos on täsmälleen perusfunktion rivi.
  select b.rule_id, b.product_id, b.label, b.mode, b.session_date, b.starts_at, b.ends_at,
         case when o.id is null then b.status
              when b.status = 'closed' then b.status
              when o.closed then 'unavailable'
              when b.status = 'available' and b.mode <> 'exclusive' and o.capacity is not null
                   and least(coalesce(b.remaining, 1000), greatest(o.capacity - booking._session_override_booked(b.rule_id, b.starts_at), 0)) < b.min_persons then 'full'
              else b.status end as status,
         case when o.id is null then b.remaining
              when o.closed then 0
              when b.mode <> 'exclusive' and o.capacity is not null
                   then least(coalesce(b.remaining, 1000), greatest(o.capacity - booking._session_override_booked(b.rule_id, b.starts_at), 0))
              else b.remaining end as remaining,
         b.min_persons, b.max_persons, b.price_mode, b.unit_price, b.base_price, b.included_persons, b.extra_person_price, b.sale_closes_at, b.label_en
    from booking._sessions_base_367(p_from, p_to, p_product_id, p_only_bookable) with ordinality as b(rule_id, product_id, label, mode, session_date, starts_at, ends_at, status, remaining, min_persons, max_persons, price_mode, unit_price, base_price, included_persons, extra_person_price, sale_closes_at, label_en, ord)
    left join booking.session_overrides o on o.rule_id = b.rule_id and o.session_date = b.session_date
   order by b.ord
$function$;
comment on function booking._sessions(date, date, bigint, boolean) is 'booking_367: _sessions_base_367 + päiväkohtaiset poikkeukset (session_overrides). Ilman poikkeusrivejä tulos sama kuin ennen.';
revoke all on function booking._sessions(date, date, bigint, boolean) from public, anon, authenticated;
grant execute on function booking._sessions(date, date, bigint, boolean) to service_role;

-- ---------------------------------------------------------------------------
-- 1c) Varauksen tarkistus poikkeusvuoroon (uusi triggeri; olemassa oleviin triggereihin ei kosketa)
-- ---------------------------------------------------------------------------
create function booking._session_override_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare o booking.session_overrides; v_date date; v_booked integer;
begin
  if new.rule_id is null or new.status not in ('pending', 'confirmed') then return new; end if;
  if not exists (select 1 from booking.session_overrides) then return new; end if;
  if coalesce(current_setting('booking.rule_split', true), '') = 'on' then return new; end if;
  if tg_op = 'UPDATE' then
    if old.status in ('pending', 'confirmed') and booking._res_active(old.status, old.hold_expires_at)
       and old.rule_id is not distinct from new.rule_id and old.starts_at = new.starts_at and new.persons <= old.persons then
      return new;
    end if;
  end if;
  v_date := (new.starts_at at time zone booking._tz())::date;
  select * into o from booking.session_overrides where rule_id = new.rule_id and session_date = v_date;
  if not found then return new; end if;
  if booking._staff_overbook() or booking._staff_off_schedule() or new.override_reason is not null then return new; end if;
  if o.closed then
    perform booking._err('session_closed', 'Vuoro on suljettu tältä päivältä');
  end if;
  if o.capacity is not null and not new.quota_exempt then
    perform pg_advisory_xact_lock(hashtextextended('booking:space:' || new.space_id::text, 0));
    v_booked := booking._session_override_booked(new.rule_id, new.starts_at, new.id);
    if v_booked + new.persons > o.capacity then
      perform booking._err('capacity_full', format('Vuorossa on tänä päivänä tilaa enintään %s henkilölle', greatest(o.capacity - v_booked, 0)));
    end if;
  end if;
  return new;
end $$;
revoke all on function booking._session_override_guard() from public, anon, authenticated;
create trigger reservations_session_override before insert or update of rule_id, starts_at, persons, status on booking.reservations
  for each row execute function booking._session_override_guard();

-- ---------------------------------------------------------------------------
-- 2) Kertavuorot: kind 'extra' (yhden päivän muoto)
-- ---------------------------------------------------------------------------
alter table booking.schedule_rules drop constraint schedule_rules_kind_check;
alter table booking.schedule_rules add constraint schedule_rules_kind_check check (kind = any (array['regular'::text, 'event'::text, 'extra'::text]));
alter table booking.schedule_rules add constraint schedule_rules_extra_shape check (kind <> 'extra' or (valid_from is not null and valid_to = valid_from and weekdays = array[extract(isodow from valid_from)::smallint]));

-- Yhteiset apurit
create function booking._oh_today() returns date language sql stable set search_path = '' as $$ select (now() at time zone booking._tz())::date $$;

create function booking._oh_rule_session_on(r booking.schedule_rules, p_date date) returns boolean
language sql stable set search_path = '' as $$
  select r.active and extract(isodow from p_date)::smallint = any (r.weekdays)
     and (r.valid_from is null or p_date >= r.valid_from) and (r.valid_to is null or p_date <= r.valid_to)
$$;

-- Patch-kentät vuorolle: palauttaa tarkistetun rivin (r) muutoksineen. Sallitut avaimet p_allowed.
create function booking._oh_apply_patch(r booking.schedule_rules, p_patch jsonb, p_allowed text[]) returns booking.schedule_rules
language plpgsql stable security definer set search_path = '' as $$
declare k text; v kb.product_price_variants; n numeric; wd smallint[];
begin
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then perform booking._err('invalid_param', 'Muutokset puuttuvat'); end if;
  for k in select jsonb_object_keys(p_patch) loop
    if not (k = any (p_allowed)) then perform booking._err('unknown_field', 'Kenttää ei saa muuttaa: ' || k); end if;
  end loop;
  if p_patch ? 'start_time' then
    if jsonb_typeof(p_patch -> 'start_time') <> 'string' or (p_patch ->> 'start_time') !~ '^([01][0-9]|2[0-3]):[0-5][0-9](:00)?$' then
      perform booking._err('invalid_value', 'Alkamisaika muodossa HH:MM');
    end if;
    r.start_time := (p_patch ->> 'start_time')::time;
  end if;
  if p_patch ? 'duration_minutes' then
    if jsonb_typeof(p_patch -> 'duration_minutes') <> 'number' then perform booking._err('invalid_value', 'Kesto: anna kokonaisluku'); end if;
    n := (p_patch ->> 'duration_minutes')::numeric;
    if n <> trunc(n) or n < 15 or n > 1440 then perform booking._err('invalid_value', 'Kesto: 15–1440 minuuttia'); end if;
    r.duration_minutes := n::int;
  end if;
  if (extract(epoch from r.start_time) / 60 + r.duration_minutes) > 1440 then
    perform booking._err('invalid_value', 'Vuoro ei voi jatkua yli keskiyön');
  end if;
  if p_patch ? 'weekdays' then
    if jsonb_typeof(p_patch -> 'weekdays') <> 'array' or jsonb_array_length(p_patch -> 'weekdays') = 0
       or exists (select 1 from jsonb_array_elements(p_patch -> 'weekdays') e where jsonb_typeof(e) <> 'number' or (e #>> '{}') !~ '^[1-7]$') then
      perform booking._err('invalid_value', 'Viikonpäivät 1–7 (ma–su), vähintään yksi');
    end if;
    select array_agg(distinct (e #>> '{}')::smallint order by (e #>> '{}')::smallint) into wd from jsonb_array_elements(p_patch -> 'weekdays') e;
    r.weekdays := wd;
  end if;
  if p_patch ? 'min_persons' then
    if jsonb_typeof(p_patch -> 'min_persons') <> 'number' then perform booking._err('invalid_value', 'Vähimmäishenkilömäärä: anna kokonaisluku'); end if;
    n := (p_patch ->> 'min_persons')::numeric;
    if n <> trunc(n) or n < 1 or n > 1000 then perform booking._err('invalid_value', 'Vähimmäishenkilömäärä ≥ 1'); end if;
    r.min_persons := n::int;
  end if;
  if p_patch ? 'max_persons' then
    if jsonb_typeof(p_patch -> 'max_persons') = 'null' then r.max_persons := null;
    else
      if jsonb_typeof(p_patch -> 'max_persons') <> 'number' then perform booking._err('invalid_value', 'Enimmäishenkilömäärä: anna kokonaisluku'); end if;
      n := (p_patch ->> 'max_persons')::numeric;
      if n <> trunc(n) or n < 1 or n > 1000 then perform booking._err('invalid_value', 'Enimmäishenkilömäärä ≥ 1'); end if;
      r.max_persons := n::int;
    end if;
  end if;
  if r.max_persons is not null and r.max_persons < r.min_persons then
    perform booking._err('invalid_value', 'Enimmäishenkilömäärä on pienempi kuin vähimmäismäärä');
  end if;
  if p_patch ? 'deadline_minutes' then
    if jsonb_typeof(p_patch -> 'deadline_minutes') <> 'number' then perform booking._err('invalid_value', 'Myynnin sulkeutuminen: anna kokonaisluku'); end if;
    n := (p_patch ->> 'deadline_minutes')::numeric;
    if n <> trunc(n) or n < 0 or n > 10080 then perform booking._err('invalid_value', 'Myynnin sulkeutuminen 0–10080 min ennen alkua'); end if;
    r.deadline_minutes := n::int;
  end if;
  if p_patch ? 'label' then
    if char_length(btrim(coalesce(p_patch ->> 'label', ''))) = 0 or char_length(p_patch ->> 'label') > 200 then
      perform booking._err('invalid_name', 'Nimi ei voi olla tyhjä (enintään 200 merkkiä)');
    end if;
    r.label := btrim(p_patch ->> 'label');
  end if;
  if p_patch ? 'label_en' then
    r.label_en := nullif(btrim(coalesce(p_patch ->> 'label_en', '')), '');
    if char_length(coalesce(r.label_en, '')) > 200 then perform booking._err('invalid_name', 'Nimi (EN) enintään 200 merkkiä'); end if;
  end if;
  if p_patch ? 'price_variant_id' then
    if jsonb_typeof(p_patch -> 'price_variant_id') = 'null' then r.price_variant_id := null;
    else
      if jsonb_typeof(p_patch -> 'price_variant_id') <> 'number' then perform booking._err('invalid_value', 'Hintavariantti: tunniste puuttuu'); end if;
      select * into v from kb.product_price_variants where id = (p_patch ->> 'price_variant_id')::bigint;
      if not found or v.product_id <> r.product_id then perform booking._err('variant_not_found', 'Hintavarianttia ei löydy tälle tuotteelle'); end if;
      if not v.active then perform booking._err('variant_inactive', 'Hintavariantti ei ole käytössä'); end if;
      r.price_variant_id := v.id;
    end if;
  end if;
  return r;
end $$;
revoke all on function booking._oh_apply_patch(booking.schedule_rules, jsonb, text[]) from public, anon, authenticated;
revoke all on function booking._oh_today() from public, anon;
revoke all on function booking._oh_rule_session_on(booking.schedule_rules, date) from public, anon, authenticated;

-- Variantin voimassaolo kattaa jakson [p_from, p_to] (p_to null = toistaiseksi)
create function booking._oh_variant_covers(p_variant bigint, p_from date, p_to date) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_variant is null or exists (select 1 from kb.product_price_variants v where v.id = p_variant and v.active
           and (v.valid_from is null or v.valid_from <= p_from)
           and (v.valid_to is null or (p_to is not null and v.valid_to >= p_to)))
$$;
revoke all on function booking._oh_variant_covers(bigint, date, date) from public, anon, authenticated;

-- Vuoron perushinta (vain näyttöön): variantti tai tuotteen hinta
create function booking._oh_rule_price_json(r booking.schedule_rules) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('price_mode', r.price_mode, 'price', coalesce(v.price, p.price), 'variant_id', r.price_variant_id, 'variant_label', v.label)
    from kb.products p left join kb.product_price_variants v on v.id = r.price_variant_id where p.id = r.product_id
$$;
revoke all on function booking._oh_rule_price_json(booking.schedule_rules) from public, anon, authenticated;

create function booking._oh_rule_json(r booking.schedule_rules) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', r.id, 'product_id', r.product_id, 'product_name', (select p.name from kb.products p where p.id = r.product_id),
    'label', r.label, 'label_en', r.label_en, 'kind', r.kind, 'mode', r.mode, 'space_id', r.space_id,
    'space_name', (select s.name from booking.resources s where s.id = r.space_id),
    'weekdays', r.weekdays, 'start_time', to_char(r.start_time, 'HH24:MI'), 'duration_minutes', r.duration_minutes,
    'valid_from', r.valid_from, 'valid_to', r.valid_to, 'min_persons', r.min_persons, 'max_persons', r.max_persons,
    'deadline_minutes', r.deadline_minutes, 'active', r.active, 'sort_order', r.sort_order, 'price', booking._oh_rule_price_json(r),
    'pools', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'capacity', s.capacity) order by s.id), '[]'::jsonb)
                from booking.schedule_rule_pools rp join booking.resources s on s.id = rp.pool_id where rp.rule_id = r.id),
    'splittable', (r.kind = 'regular' and not r.training_segment_only
                   and not exists (select 1 from booking.training_segments t where t.option_rule_id = r.id or t.segment_rule_id = r.id)
                   and not exists (select 1 from booking.event_resource_blocks e where e.rule_id = r.id)))
$$;
revoke all on function booking._oh_rule_json(booking.schedule_rules) from public, anon, authenticated;

-- Aktiiviset varaukset vuorossa annettuna päivänä (sama tuote, tila ja alkamishetki)
create function booking._oh_session_reservations(p_rule_id bigint, p_date date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'order_no', o.order_no, 'starts_at', r.starts_at, 'persons', r.persons, 'status', r.status,
           'customer_name', c.name) order by r.starts_at, r.id), '[]'::jsonb)
    from booking.schedule_rules me
    join booking.reservations r on r.space_id = me.space_id
     and r.starts_at = ((p_date + me.start_time) at time zone booking._tz())
    join booking.schedule_rules sr on sr.id = r.rule_id and sr.product_id = me.product_id
    join booking.orders o on o.id = r.order_id
    left join booking.customers c on c.id = o.customer_id
   where me.id = p_rule_id and r.status in ('pending', 'confirmed') and booking._res_active(r.status, r.hold_expires_at)
$$;
revoke all on function booking._oh_session_reservations(bigint, date) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 1d) admin_session_override_set: päivän sulku / kapasiteetti (esikatselu + tallennus) ja poisto
-- ---------------------------------------------------------------------------
create function booking.admin_session_override_set(p_rule_ids bigint[], p_date date, p_closed boolean default false, p_capacity integer default null,
                                                  p_note text default null, p_preview boolean default true) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r booking.schedule_rules; v_out jsonb := '[]'::jsonb; v_clear boolean := not coalesce(p_closed, false) and p_capacity is null;
  v_res jsonb; v_n int := 0; rid bigint;
begin
  perform booking._require_permission('rules.edit');
  if p_rule_ids is null or cardinality(p_rule_ids) = 0 or cardinality(p_rule_ids) > 200 then perform booking._err('invalid_param', 'Valitse vähintään yksi vuoro'); end if;
  if p_date is null or p_date < booking._oh_today() then perform booking._err('invalid_date', 'Päivä ei voi olla menneisyydessä'); end if;
  if p_date > booking._oh_today() + 730 then perform booking._err('invalid_date', 'Päivä on liian kaukana (enintään 2 vuotta)'); end if;
  if coalesce(p_closed, false) and p_capacity is not null then perform booking._err('invalid_param', 'Valitse joko sulku tai kapasiteetti'); end if;
  if p_capacity is not null and (p_capacity < 0 or p_capacity > 1000) then perform booking._err('invalid_value', 'Kapasiteetti 0–1000 henkilöä'); end if;
  if char_length(coalesce(p_note, '')) > 300 then perform booking._err('invalid_value', 'Huomautus enintään 300 merkkiä'); end if;
  foreach rid in array (select array_agg(distinct x order by x) from unnest(p_rule_ids) x) loop
    select * into r from booking.schedule_rules where id = rid for update;
    if not found then perform booking._err('not_found', 'Vuoroa ei löydy'); end if;
    if not booking._oh_rule_session_on(r, p_date) and not (v_clear and exists (select 1 from booking.session_overrides o where o.rule_id = rid and o.session_date = p_date)) then
      perform booking._err('no_session', format('Vuoroa %s ei ole päivänä %s', r.label, to_char(p_date, 'DD.MM.YYYY')));
    end if;
    if p_capacity is not null and r.mode = 'exclusive' then
      perform booking._err('capacity_shared_only', 'Kapasiteetin voi muuttaa vain yleiselle vuorolle');
    end if;
    v_res := booking._oh_session_reservations(rid, p_date);
    v_out := v_out || jsonb_build_object('rule_id', rid, 'label', r.label, 'mode', r.mode, 'start_time', to_char(r.start_time, 'HH24:MI'),
      'duration_minutes', r.duration_minutes, 'reservations', v_res,
      'reserved_persons', (select coalesce(sum((e ->> 'persons')::int), 0) from jsonb_array_elements(v_res) e),
      'current', (select jsonb_build_object('closed', o.closed, 'capacity', o.capacity, 'note', o.note) from booking.session_overrides o where o.rule_id = rid and o.session_date = p_date));
    if not p_preview then
      if v_clear then
        delete from booking.session_overrides where rule_id = rid and session_date = p_date;
      else
        insert into booking.session_overrides(rule_id, session_date, closed, capacity, note)
        values (rid, p_date, coalesce(p_closed, false), p_capacity, nullif(btrim(coalesce(p_note, '')), ''))
        on conflict (rule_id, session_date) do update set closed = excluded.closed, capacity = excluded.capacity, note = excluded.note, created_by = auth.uid();
      end if;
      v_n := v_n + 1;
    end if;
  end loop;
  return jsonb_build_object('ok', true, 'preview', p_preview, 'date', p_date, 'action', case when v_clear then 'clear' when coalesce(p_closed, false) then 'close' else 'capacity' end,
                            'capacity', p_capacity, 'sessions', v_out, 'saved', v_n);
end $$;
comment on function booking.admin_session_override_set(bigint[], date, boolean, integer, text, boolean) is 'booking_367: päiväkohtainen poikkeus vuoroille (sulku tai kapasiteetti, tai poisto). p_preview = true ei tallenna. Olemassa olevat varaukset säilyvät.';
revoke all on function booking.admin_session_override_set(bigint[], date, boolean, integer, text, boolean) from public, anon;
grant execute on function booking.admin_session_override_set(bigint[], date, boolean, integer, text, boolean) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2b) Kertavuoro: luonti ja peruminen
-- ---------------------------------------------------------------------------
create function booking.admin_extra_session_create(p_template_rule_id bigint, p_date date, p_patch jsonb default '{}'::jsonb, p_preview boolean default true) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare t booking.schedule_rules; n booking.schedule_rules; v_id bigint; v_start timestamptz; v_end timestamptz; v_conf jsonb;
begin
  perform booking._require_permission('rules.edit');
  select * into t from booking.schedule_rules where id = p_template_rule_id;
  if not found then perform booking._err('not_found', 'Pohjavuoroa ei löydy'); end if;
  if t.kind <> 'regular' or t.training_segment_only then perform booking._err('template_not_supported', 'Pohjaksi käy vain tavallinen viikkovuoro'); end if;
  if p_date is null or p_date < booking._oh_today() then perform booking._err('invalid_date', 'Päivä ei voi olla menneisyydessä'); end if;
  if p_date > booking._oh_today() + 730 then perform booking._err('invalid_date', 'Päivä on liian kaukana (enintään 2 vuotta)'); end if;
  n := booking._oh_apply_patch(t, coalesce(p_patch, '{}'::jsonb), array['start_time','duration_minutes','min_persons','max_persons','deadline_minutes','label','label_en','price_variant_id']);
  n.kind := 'extra'; n.active := true; n.valid_from := p_date; n.valid_to := p_date; n.weekdays := array[extract(isodow from p_date)::smallint];
  if not booking._oh_variant_covers(n.price_variant_id, p_date, p_date) then
    perform booking._err('variant_not_valid', 'Hintavariantti ei ole voimassa tänä päivänä');
  end if;
  v_start := (p_date + n.start_time) at time zone booking._tz();
  v_end := (p_date + n.start_time + make_interval(mins => n.duration_minutes)) at time zone booking._tz();
  if v_start - make_interval(mins => n.deadline_minutes) <= now() then perform booking._err('invalid_date', 'Vuoron myynti olisi jo päättynyt'); end if;
  -- Päällekkäiset vuorot ja sulut samassa tilassa (varoitukseksi)
  select jsonb_build_object(
    'sessions', coalesce((select jsonb_agg(jsonb_build_object('rule_id', s.rule_id, 'label', s.label, 'mode', s.mode, 'starts_at', s.starts_at, 'ends_at', s.ends_at, 'status', s.status) order by s.starts_at)
                 from booking._sessions(p_date, p_date, null, false) s join booking.schedule_rules sr on sr.id = s.rule_id
                where sr.space_id = n.space_id and s.starts_at < v_end and s.ends_at > v_start), '[]'::jsonb),
    'blocks', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'starts_at', b.starts_at, 'ends_at', b.ends_at, 'reason', b.reason) order by b.starts_at)
                 from booking.space_blocks b where b.active and b.space_id = n.space_id and b.starts_at < v_end and b.ends_at > v_start), '[]'::jsonb)) into v_conf;
  if p_preview then
    return jsonb_build_object('ok', true, 'preview', true, 'rule', booking._oh_rule_json(n), 'starts_at', v_start, 'ends_at', v_end, 'conflicts', v_conf);
  end if;
  insert into booking.schedule_rules(product_id, label, mode, space_id, weekdays, start_time, duration_minutes, valid_from, valid_to, min_persons, max_persons,
       price_mode, price_variant_id, included_persons, extra_person_price, deadline_minutes, active, sort_order, notes, label_en, kind, single_room_max,
       training_segment_only, closure_exempt)
  values (n.product_id, n.label, n.mode, n.space_id, n.weekdays, n.start_time, n.duration_minutes, n.valid_from, n.valid_to, n.min_persons, n.max_persons,
       n.price_mode, n.price_variant_id, n.included_persons, n.extra_person_price, n.deadline_minutes, true, n.sort_order,
       'Kertavuoro (pohja: vuoro ' || t.id || ')', n.label_en, 'extra', n.single_room_max, false, n.closure_exempt)
  returning id into v_id;
  insert into booking.schedule_rule_pools(rule_id, pool_id) select v_id, rp.pool_id from booking.schedule_rule_pools rp where rp.rule_id = t.id;
  return jsonb_build_object('ok', true, 'preview', false, 'id', v_id, 'starts_at', v_start, 'ends_at', v_end, 'conflicts', v_conf);
end $$;
comment on function booking.admin_extra_session_create(bigint, date, jsonb, boolean) is 'booking_367: kertavuoro (kind extra) pohjavuoron kopiona yhdelle päivälle. p_preview = true ei tallenna.';
revoke all on function booking.admin_extra_session_create(bigint, date, jsonb, boolean) from public, anon;
grant execute on function booking.admin_extra_session_create(bigint, date, jsonb, boolean) to authenticated, service_role;

create function booking.admin_extra_session_cancel(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r booking.schedule_rules;
begin
  perform booking._require_permission('rules.edit');
  select * into r from booking.schedule_rules where id = p_id for update;
  if not found or r.kind <> 'extra' then perform booking._err('not_found', 'Kertavuoroa ei löydy'); end if;
  if not r.active then return jsonb_build_object('ok', true, 'already', true); end if;
  if exists (select 1 from booking.reservations x where x.rule_id = p_id and x.status in ('pending', 'confirmed') and booking._res_active(x.status, x.hold_expires_at))
     or exists (select 1 from booking.waitlist_entries w where w.rule_id = p_id and w.status in ('waiting', 'notified')) then
    perform booking._err('has_reservations', 'Kertavuorossa on varauksia tai jonossa olevia. Siirrä tai peru ne ensin.');
  end if;
  update booking.schedule_rules set active = false, cancelled_at = now() where id = p_id;
  return jsonb_build_object('ok', true);
end $$;
comment on function booking.admin_extra_session_cancel(bigint) is 'booking_367: peruu kertavuoron, jossa ei ole aktiivisia varauksia eikä jonoa.';
revoke all on function booking.admin_extra_session_cancel(bigint) from public, anon;
grant execute on function booking.admin_extra_session_cancel(bigint) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3) Vuoron muutos "voimassa alkaen" (ja kausihinta: hintavariantin liitos jaksolle)
-- ---------------------------------------------------------------------------
create function booking.admin_schedule_rule_split(p_id bigint, p_from date, p_until date default null, p_patch jsonb default '{}'::jsonb, p_preview boolean default true) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r booking.schedule_rules; n booking.schedule_rules; v_mid_to date; v_tail boolean; v_mid bigint; v_tail_id bigint;
  v_same_time boolean; v_res jsonb; v_wl int; v_ov int; v_moved int := 0; v_kept int := 0; v_dates int; v_changes jsonb := '{}'::jsonb; k text;
  v_cols text[] := array['start_time','duration_minutes','weekdays','min_persons','max_persons','deadline_minutes','label','label_en','price_variant_id'];
begin
  perform booking._require_permission('rules.edit');
  select * into r from booking.schedule_rules where id = p_id for update;
  if not found then perform booking._err('not_found', 'Vuorosääntöä ei löydy'); end if;
  if r.kind <> 'regular' or not r.active or r.training_segment_only
     or exists (select 1 from booking.training_segments t where t.option_rule_id = r.id or t.segment_rule_id = r.id)
     or exists (select 1 from booking.event_resource_blocks e where e.rule_id = r.id) then
    perform booking._err('split_not_supported', 'Tätä vuoroa ei voi muuttaa tällä toiminnolla (vain aktiiviset tavalliset viikkovuorot)');
  end if;
  if p_from is null or p_from <= booking._oh_today() then perform booking._err('invalid_date', 'Muutos voi alkaa aikaisintaan huomenna'); end if;
  if (r.valid_from is not null and p_from <= r.valid_from) or (r.valid_to is not null and p_from > r.valid_to) then
    perform booking._err('invalid_date', 'Alkupäivän on oltava vuoron voimassaolon sisällä (ei ensimmäinen päivä)');
  end if;
  if p_until is not null and (p_until < p_from or (r.valid_to is not null and p_until > r.valid_to)) then
    perform booking._err('invalid_date', 'Loppupäivän on oltava alkupäivän jälkeen ja vuoron voimassaolon sisällä');
  end if;
  n := booking._oh_apply_patch(r, coalesce(p_patch, '{}'::jsonb), v_cols);
  foreach k in array v_cols loop
    if (to_jsonb(n) -> k) is distinct from (to_jsonb(r) -> k) then
      v_changes := v_changes || jsonb_build_object(k, jsonb_build_object('from', to_jsonb(r) -> k, 'to', to_jsonb(n) -> k));
    end if;
  end loop;
  if v_changes = '{}'::jsonb then perform booking._err('no_change', 'Muutoksia ei ole'); end if;
  v_mid_to := coalesce(p_until, r.valid_to);
  v_tail := p_until is not null and (r.valid_to is null or p_until < r.valid_to);
  if not booking._oh_variant_covers(n.price_variant_id, p_from, v_mid_to) then
    perform booking._err('variant_not_valid', 'Hintavariantin voimassaolo ei kata koko jaksoa. Aseta loppupäivä variantin voimassaolon sisään.');
  end if;
  v_same_time := n.start_time = r.start_time and n.duration_minutes = r.duration_minutes;

  -- Varaukset jakson alusta eteenpäin: siirtyvät (sama aika, viikonpäivä mukana) vai jäävät vanhaan sääntöön varattuun aikaansa
  with x as (
    select res.id, o.order_no, res.starts_at, res.persons, res.status, (res.starts_at at time zone booking._tz())::date as d
      from booking.reservations res join booking.orders o on o.id = res.order_id
     where res.rule_id = r.id and res.status in ('pending', 'confirmed') and booking._res_active(res.status, res.hold_expires_at)
       and (res.starts_at at time zone booking._tz())::date >= p_from
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'order_no', x.order_no, 'starts_at', x.starts_at, 'persons', x.persons, 'status', x.status,
           'segment', case when v_tail and x.d > p_until then 'tail' else 'new' end,
           'action', case when v_tail and x.d > p_until then 'move'
                          when v_same_time and extract(isodow from x.d)::smallint = any (n.weekdays) then 'move' else 'keep' end) order by x.starts_at, x.id), '[]'::jsonb)
    into v_res from x;
  select count(*) into v_wl from booking.waitlist_entries w where w.rule_id = r.id and w.status in ('waiting', 'notified') and w.session_date >= p_from;
  select count(*) into v_ov from booking.session_overrides o where o.rule_id = r.id and o.session_date >= p_from;
  select count(*) into v_dates from generate_series(p_from, least(coalesce(v_mid_to, p_from + 364), p_from + 364), interval '1 day') g(d)
   where extract(isodow from g.d)::smallint = any (r.weekdays) or extract(isodow from g.d)::smallint = any (n.weekdays);

  if p_preview then
    return jsonb_build_object('ok', true, 'preview', true, 'rule', booking._oh_rule_json(r), 'changes', v_changes,
      'segments', jsonb_build_array(
         jsonb_build_object('kind', 'old', 'valid_from', r.valid_from, 'valid_to', p_from - 1),
         jsonb_build_object('kind', 'new', 'valid_from', p_from, 'valid_to', v_mid_to, 'rule', booking._oh_rule_json(n)))
        || case when v_tail then jsonb_build_array(jsonb_build_object('kind', 'tail', 'valid_from', p_until + 1, 'valid_to', r.valid_to)) else '[]'::jsonb end,
      'price_before', booking._oh_rule_price_json(r), 'price_after', booking._oh_rule_price_json(n),
      'dates_affected', v_dates, 'reservations', v_res,
      'move_count', (select count(*) from jsonb_array_elements(v_res) e where e ->> 'action' = 'move'),
      'keep_count', (select count(*) from jsonb_array_elements(v_res) e where e ->> 'action' = 'keep'),
      'waitlist_count', v_wl, 'override_count', v_ov);
  end if;

  perform set_config('booking.rule_split', 'on', true);
  update booking.schedule_rules set valid_to = p_from - 1 where id = r.id;
  insert into booking.schedule_rules(product_id, label, mode, space_id, weekdays, start_time, duration_minutes, valid_from, valid_to, min_persons, max_persons,
       price_mode, price_variant_id, included_persons, extra_person_price, deadline_minutes, active, sort_order, notes, label_en, kind, single_room_max,
       training_segment_only, closure_exempt)
  values (n.product_id, n.label, n.mode, n.space_id, n.weekdays, n.start_time, n.duration_minutes, p_from, v_mid_to, n.min_persons, n.max_persons,
       n.price_mode, n.price_variant_id, n.included_persons, n.extra_person_price, n.deadline_minutes, true, n.sort_order,
       concat_ws(E'\n', r.notes, format('Jatkoa vuorolle %s (muutos alkaen %s)', r.id, to_char(p_from, 'DD.MM.YYYY'))), n.label_en, 'regular', n.single_room_max, false, n.closure_exempt)
  returning id into v_mid;
  insert into booking.schedule_rule_pools(rule_id, pool_id) select v_mid, rp.pool_id from booking.schedule_rule_pools rp where rp.rule_id = r.id;
  if v_tail then
    insert into booking.schedule_rules(product_id, label, mode, space_id, weekdays, start_time, duration_minutes, valid_from, valid_to, min_persons, max_persons,
         price_mode, price_variant_id, included_persons, extra_person_price, deadline_minutes, active, sort_order, notes, label_en, kind, single_room_max,
         training_segment_only, closure_exempt)
    values (r.product_id, r.label, r.mode, r.space_id, r.weekdays, r.start_time, r.duration_minutes, p_until + 1, r.valid_to, r.min_persons, r.max_persons,
         r.price_mode, r.price_variant_id, r.included_persons, r.extra_person_price, r.deadline_minutes, true, r.sort_order,
         concat_ws(E'\n', r.notes, format('Jatkoa vuorolle %s (palautus alkaen %s)', r.id, to_char(p_until + 1, 'DD.MM.YYYY'))), r.label_en, 'regular', r.single_room_max, false, r.closure_exempt)
    returning id into v_tail_id;
    insert into booking.schedule_rule_pools(rule_id, pool_id) select v_tail_id, rp.pool_id from booking.schedule_rule_pools rp where rp.rule_id = r.id;
  end if;

  -- Siirrot: varaukset, jonot, jonon tila ja poikkeukset (sama aika; muut jäävät vanhaan sääntöön)
  update booking.reservations res set rule_id = case when v_tail and (res.starts_at at time zone booking._tz())::date > p_until then v_tail_id else v_mid end
   where res.id in (select (e ->> 'id')::bigint from jsonb_array_elements(v_res) e where e ->> 'action' = 'move');
  get diagnostics v_moved = row_count;
  update booking.waitlist_entries w set rule_id = case when v_tail and w.session_date > p_until then v_tail_id else v_mid end
   where w.rule_id = r.id and w.session_date >= p_from
     and ((v_tail and w.session_date > p_until) or (v_same_time and extract(isodow from w.session_date)::smallint = any (n.weekdays)));
  update booking.waitlist_session_state s set rule_id = case when v_tail and s.session_date > p_until then v_tail_id else v_mid end
   where s.rule_id = r.id and s.session_date >= p_from
     and ((v_tail and s.session_date > p_until) or (v_same_time and extract(isodow from s.session_date)::smallint = any (n.weekdays)));
  update booking.session_overrides o set rule_id = case when v_tail and o.session_date > p_until then v_tail_id else v_mid end
   where o.rule_id = r.id and o.session_date >= p_from
     and ((v_tail and o.session_date > p_until) or extract(isodow from o.session_date)::smallint = any (n.weekdays));
  perform set_config('booking.rule_split', '', true);
  v_kept := (select count(*) from jsonb_array_elements(v_res) e where e ->> 'action' = 'keep');
  return jsonb_build_object('ok', true, 'preview', false, 'old_rule_id', r.id, 'new_rule_id', v_mid, 'tail_rule_id', v_tail_id,
                            'moved', v_moved, 'kept', v_kept, 'reservations', v_res);
end $$;
comment on function booking.admin_schedule_rule_split(bigint, date, date, jsonb, boolean) is 'booking_367: vuoron muutos voimassa alkaen p_from (vanha päättyy, uusi alkaa, p_until jälkeen vanhan kopio). Liittää hintavariantin jaksolle. Saman aikaiset varaukset siirtyvät uuteen sääntöön ennallaan, muut jäävät varattuun aikaansa. p_preview = true ei tallenna.';
revoke all on function booking.admin_schedule_rule_split(bigint, date, date, jsonb, boolean) from public, anon;
grant execute on function booking.admin_schedule_rule_split(bigint, date, date, jsonb, boolean) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4) Aukiolot-näkymän luku
-- ---------------------------------------------------------------------------
create function booking.admin_opening_hours_overview(p_from date default null, p_days integer default 60) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_from date := coalesce(p_from, booking._oh_today()); v_to date;
begin
  perform booking._require_staff();
  if p_days is null or p_days < 1 or p_days > 400 then perform booking._err('invalid_param', 'Jakso 1–400 päivää'); end if;
  v_to := v_from + p_days - 1;
  return jsonb_build_object(
    'from', v_from, 'to', v_to, 'today', booking._oh_today(),
    'can_edit', coalesce(booking.has_permission('rules.edit'), false),
    'rules', coalesce((select jsonb_agg(booking._oh_rule_json(r) order by r.sort_order, r.start_time, r.id)
                         from booking.schedule_rules r
                        where r.kind = 'regular' and r.active and (r.valid_to is null or r.valid_to >= v_from)), '[]'::jsonb),
    'extras', coalesce((select jsonb_agg(booking._oh_rule_json(r) || jsonb_build_object('reservations', booking._oh_session_reservations(r.id, r.valid_from)) order by r.valid_from, r.start_time, r.id)
                         from booking.schedule_rules r
                        where r.kind = 'extra' and r.active and r.valid_from between v_from and v_to), '[]'::jsonb),
    'overrides', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'rule_id', o.rule_id, 'session_date', o.session_date, 'closed', o.closed,
                              'capacity', o.capacity, 'note', o.note, 'label', r.label, 'start_time', to_char(r.start_time, 'HH24:MI'), 'mode', r.mode,
                              'reserved_persons', (select coalesce(sum((e ->> 'persons')::int), 0) from jsonb_array_elements(booking._oh_session_reservations(r.id, o.session_date)) e))
                              order by o.session_date, r.start_time, r.id)
                         from booking.session_overrides o join booking.schedule_rules r on r.id = o.rule_id
                        where o.session_date between v_from and v_to), '[]'::jsonb),
    'variants', coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'product_id', v.product_id, 'label', v.label, 'price', v.price,
                              'valid_from', v.valid_from, 'valid_to', v.valid_to) order by v.product_id, v.id)
                         from kb.product_price_variants v where v.active
                          and v.product_id in (select r.product_id from booking.schedule_rules r where r.kind = 'regular' and r.active)), '[]'::jsonb),
    'site_hours', coalesce((select jsonb_agg(jsonb_build_object('id', h.id, 'session_name', h.session_name, 'session_name_en', h.session_name_en,
                              'swimsuit_rule', h.swimsuit_rule, 'language', h.language) order by h.id)
                         from kb.opening_hours h where h.active), '[]'::jsonb));
end $$;
comment on function booking.admin_opening_hours_overview(date, integer) is 'booking_367: Aukiolot-näkymä: viikkopohja (schedule_rules sellaisenaan), kertavuorot, poikkeukset, varianttivaihtoehdot ja sivuston aukiolotekstit. Vain luku.';
revoke all on function booking.admin_opening_hours_overview(date, integer) from public, anon;
grant execute on function booking.admin_opening_hours_overview(date, integer) to authenticated, service_role;
