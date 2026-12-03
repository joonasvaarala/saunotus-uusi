-- ============================================================
-- booking_366_product_duration_buffer_variants: tuotteen kesto, puskuri ja hintavariantit hallintaan (UX-vaihe 3, osa 4; HALL-TUOTTEET-04).
--  1) Tuotteen puskuri (booking.product_config.buffer_after_min, booking_362) muokattavaksi: admin_update_product_config hyväksyy avaimen
--     buffer_after_min (kokonaisluku 0–240) ja tarkistaa duration_minutes-arvon (kokonaisluku 5–1440). Toteutus: nykyinen funktio nimetään
--     admin_update_product_config_base_366:ksi (runko ennallaan, ei kopioida), ja uusi admin_update_product_config käsittelee nämä kaksi
--     kenttää ja välittää loput perusfunktiolle samassa transaktiossa. Oikeus catalog.edit kuten ennenkin.
--  2) Hintavariantin kaikki kentät muokattaviksi: admin_update_price_variant hyväksyy label, price, notes, active, included_persons,
--     extra_person_price (kuten ennen) sekä duration_minutes, weekdays, time_start, time_end, persons_min, persons_max, valid_from, valid_to.
--     Vuoroon (schedule_rules.price_variant_id) liitetyn variantin viikonpäiviä, kellonaikoja, kestoa ja henkilörajoja ei voi muuttaa täältä
--     (vuorosääntö määrää ne; muutos tehdään vuorosäännössä), ja voimassaolon muutos käytössä olevalle variantille vaatii confirm_in_use = true.
--  3) admin_create_price_variant(p_product_id, p_data): uusi hintavariantti (voimassaolo, viikonpäivät, kellonajat, kesto, henkilömäärät).
--     Variantti vaikuttaa myyntiin vasta, kun vuorosääntö liitetään siihen; tämä funktio ei luo eikä muuta vuorosääntöjä, hintoja eikä saatavuutta.
--  4) admin_price_variants_list(p_product_id): luku, tuotteen variantit täysin kentin + niiden käyttö vuorosäännöissä + tuotteen vuorosäännöt.
--  Saatavuus-, hinnanlasku- ja varausfunktioihin (_sessions, _resolve_session, _rule_price, _plan_legs, _treatment_availability_core,
--  public_*) ei kosketa: variantin voimassaolo (valid_from/valid_to/active) huomioidaan jo nykyisin _sessions- ja _resolve_session-funktioissa,
--  joten hinta vaihtuu kauden mukaan vuorosäännön ja variantin kautta ilman muutoksia hinnanlaskentaan.
--  Ei muuta yhtään nykyistä hintaa, ALV-arvoa, kestoa, puskuria, varianttia eikä vuorosääntöä.
-- Rollback: rollbacks/20261203141144_booking_366_ROLLBACK.sql
-- ============================================================
set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- 0) Syötteen tarkistusapurit (vain tämän migraation funktioille)
-- ---------------------------------------------------------------------------
create function booking._pv_int(p jsonb, p_what text, p_min integer, p_max integer) returns integer
language plpgsql set search_path = '' as $$
declare v numeric;
begin
  if p is null or jsonb_typeof(p) = 'null' then return null; end if;
  if jsonb_typeof(p) <> 'number' then perform booking._err('invalid_value', p_what || ': anna kokonaisluku'); end if;
  v := (p #>> '{}')::numeric;
  if v <> trunc(v) or v < p_min or v > p_max then
    perform booking._err('invalid_value', format('%s: arvon on oltava kokonaisluku %s–%s', p_what, p_min, p_max));
  end if;
  return v::integer;
end $$;

create function booking._pv_money(p jsonb, p_what text, p_max numeric) returns numeric
language plpgsql set search_path = '' as $$
declare v numeric;
begin
  if p is null or jsonb_typeof(p) = 'null' then return null; end if;
  if jsonb_typeof(p) <> 'number' then perform booking._err('invalid_value', p_what || ': anna luku'); end if;
  v := (p #>> '{}')::numeric;
  if v < 0 or v > p_max or v <> round(v, 2) then
    perform booking._err('invalid_value', format('%s: arvon on oltava 0–%s ja enintään kaksi desimaalia', p_what, p_max));
  end if;
  return v;
end $$;

create function booking._pv_date(p jsonb, p_what text) returns date
language plpgsql set search_path = '' as $$
begin
  if p is null or jsonb_typeof(p) = 'null' then return null; end if;
  if jsonb_typeof(p) <> 'string' or (p #>> '{}') !~ '^\d{4}-\d{2}-\d{2}$' then perform booking._err('invalid_value', p_what || ': päivämäärä muodossa VVVV-KK-PP'); end if;
  begin
    return (p #>> '{}')::date;
  exception when others then
    perform booking._err('invalid_value', p_what || ': virheellinen päivämäärä');
  end;
  return null;
end $$;

create function booking._pv_time(p jsonb, p_what text) returns time
language plpgsql set search_path = '' as $$
begin
  if p is null or jsonb_typeof(p) = 'null' then return null; end if;
  if jsonb_typeof(p) <> 'string' or (p #>> '{}') !~ '^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$' then perform booking._err('invalid_value', p_what || ': kellonaika muodossa TT:MM'); end if;
  return (p #>> '{}')::time;
end $$;

create function booking._pv_weekdays(p jsonb) returns smallint[]
language plpgsql set search_path = '' as $$
declare v smallint[];
begin
  if p is null or jsonb_typeof(p) = 'null' then return null; end if;
  if jsonb_typeof(p) <> 'array' or jsonb_array_length(p) = 0 or jsonb_array_length(p) > 7
     or exists (select 1 from jsonb_array_elements(p) e where jsonb_typeof(e) <> 'number' or (e #>> '{}') !~ '^[1-7]$') then
    perform booking._err('invalid_value', 'Viikonpäivät: valitse 1–7 päivää (1 = maanantai, 7 = sunnuntai) tai jätä kaikki päivät');
  end if;
  select array_agg(distinct (e #>> '{}')::smallint order by (e #>> '{}')::smallint) into v from jsonb_array_elements(p) e;
  return v;
end $$;

create function booking._pv_text(p jsonb, p_what text, p_max integer) returns text
language plpgsql set search_path = '' as $$
declare v text;
begin
  if p is null or jsonb_typeof(p) = 'null' then return null; end if;
  if jsonb_typeof(p) <> 'string' then perform booking._err('invalid_value', p_what || ': anna teksti'); end if;
  v := nullif(btrim(p #>> '{}'), '');
  if v is not null and char_length(v) > p_max then perform booking._err('invalid_value', format('%s: enintään %s merkkiä', p_what, p_max)); end if;
  return v;
end $$;

revoke all on function booking._pv_int(jsonb, text, integer, integer), booking._pv_money(jsonb, text, numeric), booking._pv_date(jsonb, text),
  booking._pv_time(jsonb, text), booking._pv_weekdays(jsonb), booking._pv_text(jsonb, text, integer) from public, anon, authenticated;
comment on function booking._pv_int(jsonb, text, integer, integer) is 'booking_366: kokonaisluvun tarkistus (null sallittu). Vain hintavariantti- ja tuotekonfiguraatio-RPC:t käyttävät.';

-- ---------------------------------------------------------------------------
-- 1) admin_update_product_config: buffer_after_min + keston tarkistus
-- ---------------------------------------------------------------------------
alter function booking.admin_update_product_config(bigint, jsonb) rename to admin_update_product_config_base_366;
revoke all on function booking.admin_update_product_config_base_366(bigint, jsonb) from public, anon, authenticated;
grant execute on function booking.admin_update_product_config_base_366(bigint, jsonb) to service_role;
comment on function booking.admin_update_product_config_base_366(bigint, jsonb) is 'booking_366: entinen admin_update_product_config sellaisenaan. Kutsutaan vain admin_update_product_config-kääreestä.';

create function booking.admin_update_product_config(p_product_id bigint, p_patch jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_buf integer; v_dur integer; v_cur_dur integer; v_rest jsonb; v_res jsonb;
begin
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' or not (p_patch ?| array['buffer_after_min', 'duration_minutes']) then
    return booking.admin_update_product_config_base_366(p_product_id, p_patch);
  end if;
  perform booking._require_permission('catalog.edit');
  select pc.duration_minutes into v_cur_dur from booking.product_config pc where pc.product_id = p_product_id;
  if not found then perform booking._err('not_found', 'Tuotteella ei ole varauskonfiguraatiota'); end if;
  if p_patch ? 'duration_minutes' then
    v_dur := booking._pv_int(p_patch -> 'duration_minutes', 'Kesto minuutteina', 5, 1440);
    if v_dur is null and v_cur_dur is not null then perform booking._err('invalid_value', 'Kesto minuutteina: arvoa ei voi tyhjentää'); end if;
  end if;
  if p_patch ? 'buffer_after_min' then
    v_buf := booking._pv_int(p_patch -> 'buffer_after_min', 'Puskuri minuutteina', 0, 240);
    if v_buf is null then perform booking._err('invalid_value', 'Puskuri minuutteina: anna kokonaisluku 0–240'); end if;
  end if;
  v_rest := p_patch - 'buffer_after_min';
  if v_rest = '{}'::jsonb then
    v_res := jsonb_build_object('ok', true);
  else
    v_res := booking.admin_update_product_config_base_366(p_product_id, v_rest);
  end if;
  if p_patch ? 'buffer_after_min' then
    update booking.product_config set buffer_after_min = v_buf where product_id = p_product_id and buffer_after_min is distinct from v_buf;
  end if;
  return v_res;
end $$;
comment on function booking.admin_update_product_config(bigint, jsonb) is 'booking_366: kuten ennen, lisäksi buffer_after_min (0–240) ja keston (5–1440 min) tarkistus. Muut kentät välitetään admin_update_product_config_base_366:lle.';
revoke all on function booking.admin_update_product_config(bigint, jsonb) from public, anon;
grant execute on function booking.admin_update_product_config(bigint, jsonb) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2) admin_update_price_variant: kaikki kentät
-- ---------------------------------------------------------------------------
create or replace function booking.admin_update_price_variant(p_variant_id bigint, p_patch jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  allowed text[] := array['label','price','notes','active','included_persons','extra_person_price',
                          'duration_minutes','weekdays','time_start','time_end','persons_min','persons_max','valid_from','valid_to','confirm_in_use'];
  k text; o kb.product_price_variants; n kb.product_price_variants;
  v_label text; v_price numeric; v_notes text; v_active boolean; v_inc integer; v_extra numeric;
  v_dur integer; v_wd smallint[]; v_ts time; v_te time; v_pmin integer; v_pmax integer; v_vf date; v_vt date;
  v_rules_all integer; v_rules_active integer; v_shape boolean; v_valid boolean;
begin
  perform booking._require_permission('catalog.edit');
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then perform booking._err('invalid_param', 'p_patch'); end if;
  select * into o from kb.product_price_variants where id = p_variant_id for update;
  if not found then perform booking._err('not_found', 'Hintavarianttia ei löydy'); end if;
  for k in select jsonb_object_keys(p_patch) loop
    if not (k = any (allowed)) then perform booking._err('unknown_field', 'Kenttää ei saa muokata: ' || k); end if;
  end loop;
  v_label := o.label; v_price := o.price; v_notes := o.notes; v_active := o.active; v_inc := o.included_persons; v_extra := o.extra_person_price;
  v_dur := o.duration_minutes; v_wd := o.weekdays; v_ts := o.time_start; v_te := o.time_end; v_pmin := o.persons_min; v_pmax := o.persons_max;
  v_vf := o.valid_from; v_vt := o.valid_to;
  if p_patch ? 'label' then
    v_label := booking._pv_text(p_patch -> 'label', 'Nimi', 200);
    if v_label is null then perform booking._err('invalid_label', 'Hintavariantin nimi ei voi olla tyhjä'); end if;
  end if;
  if p_patch ? 'price' then
    begin
      v_price := (p_patch ->> 'price')::numeric;
    exception when others then v_price := null;
    end;
    if v_price is null or v_price < 0 or v_price > 100000 then perform booking._err('invalid_price', 'Virheellinen hinta'); end if;
  end if;
  if p_patch ? 'notes' then v_notes := booking._pv_text(p_patch -> 'notes', 'Huomautus', 1000); end if;
  if p_patch ? 'active' then
    if jsonb_typeof(p_patch -> 'active') <> 'boolean' then perform booking._err('invalid_value', 'Käytössä: tosi tai epätosi'); end if;
    v_active := (p_patch ->> 'active')::boolean;
  end if;
  if p_patch ? 'included_persons' then v_inc := booking._pv_int(p_patch -> 'included_persons', 'Hintaan sisältyvät henkilöt', 0, 100); end if;
  if p_patch ? 'extra_person_price' then v_extra := booking._pv_money(p_patch -> 'extra_person_price', 'Lisähenkilön hinta', 100000); end if;
  if p_patch ? 'duration_minutes' then v_dur := booking._pv_int(p_patch -> 'duration_minutes', 'Kesto minuutteina', 5, 1440); end if;
  if p_patch ? 'weekdays' then v_wd := booking._pv_weekdays(p_patch -> 'weekdays'); end if;
  if p_patch ? 'time_start' then v_ts := booking._pv_time(p_patch -> 'time_start', 'Alkaa'); end if;
  if p_patch ? 'time_end' then v_te := booking._pv_time(p_patch -> 'time_end', 'Päättyy'); end if;
  if p_patch ? 'persons_min' then v_pmin := booking._pv_int(p_patch -> 'persons_min', 'Henkilöitä vähintään', 1, 100); end if;
  if p_patch ? 'persons_max' then v_pmax := booking._pv_int(p_patch -> 'persons_max', 'Henkilöitä enintään', 1, 100); end if;
  if p_patch ? 'valid_from' then v_vf := booking._pv_date(p_patch -> 'valid_from', 'Voimassa alkaen'); end if;
  if p_patch ? 'valid_to' then v_vt := booking._pv_date(p_patch -> 'valid_to', 'Voimassa asti'); end if;
  if (p_patch ? 'valid_from' or p_patch ? 'valid_to') and v_vf is not null and v_vt is not null and v_vt < v_vf then
    perform booking._err('invalid_range', 'Voimassaolo päättyy ennen alkamista');
  end if;
  if (p_patch ? 'time_start' or p_patch ? 'time_end') and v_ts is not null and v_te is not null and v_te <= v_ts then
    perform booking._err('invalid_range', 'Päättymisaika on oltava alkamisajan jälkeen');
  end if;
  if (p_patch ? 'persons_min' or p_patch ? 'persons_max') and v_pmin is not null and v_pmax is not null and v_pmax < v_pmin then
    perform booking._err('invalid_range', 'Enimmäishenkilömäärä on pienempi kuin vähimmäismäärä');
  end if;
  select count(*), count(*) filter (where r.active) into v_rules_all, v_rules_active from booking.schedule_rules r where r.price_variant_id = p_variant_id;
  v_shape := (p_patch ? 'weekdays' and v_wd is distinct from o.weekdays) or (p_patch ? 'time_start' and v_ts is distinct from o.time_start)
          or (p_patch ? 'time_end' and v_te is distinct from o.time_end) or (p_patch ? 'duration_minutes' and v_dur is distinct from o.duration_minutes)
          or (p_patch ? 'persons_min' and v_pmin is distinct from o.persons_min) or (p_patch ? 'persons_max' and v_pmax is distinct from o.persons_max);
  if v_shape and v_rules_all > 0 then
    perform booking._err('variant_in_use', 'Vuoroon liitetyn hintavariantin viikonpäiviä, kellonaikoja, kestoa ja henkilömääriä ei voi muuttaa täältä. Muutos tehdään vuorosäännössä.');
  end if;
  v_valid := (p_patch ? 'valid_from' and v_vf is distinct from o.valid_from) or (p_patch ? 'valid_to' and v_vt is distinct from o.valid_to);
  if v_valid and v_rules_active > 0 and p_patch -> 'confirm_in_use' is distinct from 'true'::jsonb then
    perform booking._err('confirm_required', 'Hintavariantti on käytössä vuoroissa: vahvista voimassaolon muutos');
  end if;
  update kb.product_price_variants set
    label = v_label, price = v_price, notes = v_notes, active = v_active, included_persons = v_inc, extra_person_price = v_extra,
    duration_minutes = v_dur, weekdays = v_wd, time_start = v_ts, time_end = v_te, persons_min = v_pmin, persons_max = v_pmax,
    valid_from = v_vf, valid_to = v_vt, updated_at = now()
   where id = p_variant_id returning * into n;
  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
  values (auth.uid(), booking._jwt_role(), 'kb.product_price_variants', p_variant_id::text, 'ADMIN_UPDATE', to_jsonb(o), to_jsonb(n));
  insert into kb.change_log(table_name, row_id, action, actor, old_data, new_data)
  values ('product_price_variants', p_variant_id, 'update', 'booking-admin:' || coalesce(auth.uid()::text, 'unknown'), to_jsonb(o), to_jsonb(n));
  return jsonb_build_object('ok', true, 'id', n.id);
end $$;
comment on function booking.admin_update_price_variant(bigint, jsonb) is 'booking_366: hintavariantin kaikki kentät. Vuoroon liitetyn variantin muoto (viikonpäivät, ajat, kesto, henkilömäärät) lukittu; voimassaolon muutos käytössä olevalle vaatii confirm_in_use.';
revoke all on function booking.admin_update_price_variant(bigint, jsonb) from public, anon;
grant execute on function booking.admin_update_price_variant(bigint, jsonb) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3) admin_create_price_variant
-- ---------------------------------------------------------------------------
create function booking.admin_create_price_variant(p_product_id bigint, p_data jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  allowed text[] := array['label','price','notes','active','included_persons','extra_person_price',
                          'duration_minutes','weekdays','time_start','time_end','persons_min','persons_max','valid_from','valid_to'];
  k text; n kb.product_price_variants;
  v_label text; v_price numeric; v_notes text; v_active boolean := true; v_inc integer; v_extra numeric;
  v_dur integer; v_wd smallint[]; v_ts time; v_te time; v_pmin integer; v_pmax integer; v_vf date; v_vt date;
begin
  perform booking._require_permission('catalog.edit');
  if p_data is null or jsonb_typeof(p_data) <> 'object' then perform booking._err('invalid_param', 'p_data'); end if;
  if not exists (select 1 from kb.products p where p.id = p_product_id) then perform booking._err('not_found', 'Tuotetta ei löydy'); end if;
  for k in select jsonb_object_keys(p_data) loop
    if not (k = any (allowed)) then perform booking._err('unknown_field', 'Kenttää ei saa antaa: ' || k); end if;
  end loop;
  v_label := booking._pv_text(p_data -> 'label', 'Nimi', 200);
  if v_label is null then perform booking._err('invalid_label', 'Hintavariantin nimi ei voi olla tyhjä'); end if;
  if not (p_data ? 'price') then perform booking._err('invalid_price', 'Hinta puuttuu'); end if;
  begin
    v_price := (p_data ->> 'price')::numeric;
  exception when others then v_price := null;
  end;
  if v_price is null or v_price < 0 or v_price > 100000 or v_price <> round(v_price, 2) then perform booking._err('invalid_price', 'Virheellinen hinta'); end if;
  v_notes := booking._pv_text(p_data -> 'notes', 'Huomautus', 1000);
  if p_data ? 'active' then
    if jsonb_typeof(p_data -> 'active') <> 'boolean' then perform booking._err('invalid_value', 'Käytössä: tosi tai epätosi'); end if;
    v_active := (p_data ->> 'active')::boolean;
  end if;
  v_inc := booking._pv_int(p_data -> 'included_persons', 'Hintaan sisältyvät henkilöt', 0, 100);
  v_extra := booking._pv_money(p_data -> 'extra_person_price', 'Lisähenkilön hinta', 100000);
  v_dur := booking._pv_int(p_data -> 'duration_minutes', 'Kesto minuutteina', 5, 1440);
  v_wd := booking._pv_weekdays(p_data -> 'weekdays');
  v_ts := booking._pv_time(p_data -> 'time_start', 'Alkaa');
  v_te := booking._pv_time(p_data -> 'time_end', 'Päättyy');
  v_pmin := booking._pv_int(p_data -> 'persons_min', 'Henkilöitä vähintään', 1, 100);
  v_pmax := booking._pv_int(p_data -> 'persons_max', 'Henkilöitä enintään', 1, 100);
  v_vf := booking._pv_date(p_data -> 'valid_from', 'Voimassa alkaen');
  v_vt := booking._pv_date(p_data -> 'valid_to', 'Voimassa asti');
  if v_vf is not null and v_vt is not null and v_vt < v_vf then perform booking._err('invalid_range', 'Voimassaolo päättyy ennen alkamista'); end if;
  if v_ts is not null and v_te is not null and v_te <= v_ts then perform booking._err('invalid_range', 'Päättymisaika on oltava alkamisajan jälkeen'); end if;
  if v_pmin is not null and v_pmax is not null and v_pmax < v_pmin then perform booking._err('invalid_range', 'Enimmäishenkilömäärä on pienempi kuin vähimmäismäärä'); end if;
  if exists (select 1 from kb.product_price_variants x where x.product_id = p_product_id and lower(x.label) = lower(v_label)
                and x.valid_from is not distinct from v_vf and x.valid_to is not distinct from v_vt) then
    perform booking._err('duplicate_variant', 'Samanniminen hintavariantti samalla voimassaololla on jo olemassa');
  end if;
  insert into kb.product_price_variants(product_id, label, price, notes, active, included_persons, extra_person_price,
                                        duration_minutes, weekdays, time_start, time_end, persons_min, persons_max, valid_from, valid_to)
  values (p_product_id, v_label, v_price, v_notes, v_active, v_inc, v_extra, v_dur, v_wd, v_ts, v_te, v_pmin, v_pmax, v_vf, v_vt)
  returning * into n;
  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
  values (auth.uid(), booking._jwt_role(), 'kb.product_price_variants', n.id::text, 'ADMIN_CREATE', null, to_jsonb(n));
  insert into kb.change_log(table_name, row_id, action, actor, old_data, new_data)
  values ('product_price_variants', n.id, 'insert', 'booking-admin:' || coalesce(auth.uid()::text, 'unknown'), null, to_jsonb(n));
  return jsonb_build_object('ok', true, 'id', n.id);
end $$;
comment on function booking.admin_create_price_variant(bigint, jsonb) is 'booking_366: uusi hintavariantti tuotteelle. Ei luo vuorosääntöä: variantti vaikuttaa myyntiin vasta, kun vuorosääntö liitetään siihen.';
revoke all on function booking.admin_create_price_variant(bigint, jsonb) from public, anon;
grant execute on function booking.admin_create_price_variant(bigint, jsonb) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4) admin_price_variants_list: luku
-- ---------------------------------------------------------------------------
create function booking.admin_price_variants_list(p_product_id bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform booking._require_staff();
  return jsonb_build_object(
    'variants', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', v.id, 'label', v.label, 'price', v.price, 'duration_minutes', v.duration_minutes, 'weekdays', v.weekdays,
        'time_start', v.time_start, 'time_end', v.time_end, 'included_persons', v.included_persons, 'extra_person_price', v.extra_person_price,
        'persons_min', v.persons_min, 'persons_max', v.persons_max, 'valid_from', v.valid_from, 'valid_to', v.valid_to,
        'notes', v.notes, 'active', v.active,
        'rules_active', (select count(*) from booking.schedule_rules r where r.price_variant_id = v.id and r.active),
        'rules_all', (select count(*) from booking.schedule_rules r where r.price_variant_id = v.id)) order by v.id)
      from kb.product_price_variants v where v.product_id = p_product_id), '[]'::jsonb),
    'rules', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', r.id, 'label', r.label, 'kind', r.kind, 'weekdays', r.weekdays, 'start_time', r.start_time, 'duration_minutes', r.duration_minutes,
        'valid_from', r.valid_from, 'valid_to', r.valid_to, 'price_variant_id', r.price_variant_id, 'active', r.active) order by r.id)
      from booking.schedule_rules r where r.product_id = p_product_id and r.active), '[]'::jsonb));
end $$;
comment on function booking.admin_price_variants_list(bigint) is 'booking_366: tuotteen hintavariantit kaikkine kenttineen, niiden käyttö vuorosäännöissä ja tuotteen aktiiviset vuorosäännöt. Vain luku.';
revoke all on function booking.admin_price_variants_list(bigint) from public, anon;
grant execute on function booking.admin_price_variants_list(bigint) to authenticated, service_role;
