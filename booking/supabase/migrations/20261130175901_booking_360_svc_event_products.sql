-- booking_360: Asiakaspalvelun tapahtumatoiminnot (svc_*), Joonas 30.11.2026 klo 18.39 Asiakaspalvelun chatissa:
-- tapahtumien luominen varausjärjestelmään on jatkossa Asiakaspalvelun tehtävä.
--
-- Malli booking_158 (booking/docs/tapahtumat-158.md) + hallinnan tapahtumat (admin_product_create,
-- admin_event_rule_upsert, admin_event_rule_delete, admin_set_product_image):
--   * tuote = kb.products (category 'event', per_person) + booking.product_config (bookable, resourced,
--     cancellation_tier private_event). Myyntikanavat synkkaa trigger zz_sales_channels_sync:
--     shop_visible=true -> 'shop' (julkaistu), admin aina kun bookable.
--   * kerta = booking.schedule_rules kind='event', mode='shared', tila ei_resurssia, valid_from = valid_to,
--     oma kapasiteettipooli event_rule_<id> (_event_rule_pool_sync).
--   * kuva = product_config.image_path ('products/<id>-<tunnus>.jpg|jpeg|png|webp', bucket product-images) + image_alt.
-- Savusaunan tai muiden tilojen sulut (event_resource_blocks / exclusive) EIVÄT kuulu näihin funktioihin.
-- EN-tekstit: Kääntäjä (svc_set_product_text_en). name_en = FI-nimi tilapäisesti kuten admin_product_create.
--
-- Kaikki: SECURITY DEFINER, search_path '', EXECUTE vain service_role, p_note pakollinen (_svc_daily_actor),
-- audit_log (_svc_daily_audit), vain category = 'event' -tuotteet.

set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Apufunktiot
-- ---------------------------------------------------------------------------
create or replace function booking._svc_event_product(p_product_id bigint, p_lock boolean default false)
returns kb.products
language plpgsql
security definer
set search_path = ''
as $$
declare p kb.products;
begin
  if p_product_id is null then perform booking._err('invalid_param', 'product_id vaaditaan'); end if;
  if p_lock then
    select * into p from kb.products where id = p_product_id for update;
  else
    select * into p from kb.products where id = p_product_id;
  end if;
  if not found then perform booking._err('not_found', 'Tuotetta ei löydy'); end if;
  if p.category is distinct from 'event' then
    perform booking._err('not_event', 'Tuote ei ole tapahtuma (category event); näillä toiminnoilla muokataan vain tapahtumia');
  end if;
  if not exists (select 1 from booking.product_config pc where pc.product_id = p.id) then
    perform booking._err('not_found', 'Tuotteen varausasetukset puuttuvat');
  end if;
  return p;
end $$;

create or replace function booking._svc_event_duration_text(p_minutes integer, p_lang text default 'fi')
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_minutes is null then null
    when p_minutes % 60 = 0 then (p_minutes / 60)::text || ' h'
    when p_minutes % 60 = 30 then (p_minutes / 60)::text || case when p_lang = 'en' then '.5 h' else ',5 h' end
    else p_minutes::text || ' min'
  end
$$;

create or replace function booking._svc_event_price_text(p_price numeric)
returns text
language sql
immutable
set search_path = ''
as $$
  select replace(to_char(p_price, 'FM999990.00'), '.', ',') || ' € / hlö'
$$;

-- Tuotteen tiivis JSON (luku ja paluuarvot).
create or replace function booking._svc_event_json(p_product_id bigint, p_include_past boolean default false)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'product_id', p.id, 'slug', p.slug, 'name', p.name, 'name_en', p.name_en,
    'short_description', p.short_description, 'description', p.description,
    'short_description_en', p.short_description_en, 'description_en', p.description_en,
    'price', p.price, 'price_text', p.price_text, 'vat_rate', p.vat_rate,
    'duration_minutes', coalesce(pc.duration_minutes, p.duration_minutes), 'duration_text', p.duration_text,
    'min_persons', pc.min_persons, 'max_persons', pc.max_persons,
    'location_id', p.location_id, 'required_skill', pc.required_skill,
    'active', p.active, 'bookable', pc.bookable, 'shop_visible', pc.shop_visible,
    'published', (p.active and pc.bookable and pc.lifecycle = 'current'
                  and exists (select 1 from booking.product_sales_channels c where c.product_id = p.id and c.channel_code = 'shop')),
    'channels', coalesce((select jsonb_agg(c.channel_code order by c.channel_code) from booking.product_sales_channels c where c.product_id = p.id), '[]'::jsonb),
    'image_path', pc.image_path, 'image_alt', pc.image_alt,
    'url_fi', 'https://saunotus.fi/varaa/#/tuote/' || p.slug,
    'url_en', 'https://saunotus.fi/en/book/#/tuote/' || p.slug,
    'occurrences', coalesce((
      select jsonb_agg(jsonb_build_object(
               'rule_id', r.id,
               'starts_at', (r.valid_from + r.start_time) at time zone booking._tz(),
               'ends_at', ((r.valid_from + r.start_time) at time zone booking._tz()) + make_interval(mins => r.duration_minutes),
               'local_date', r.valid_from, 'local_start', to_char(r.start_time, 'HH24:MI'),
               'duration_minutes', r.duration_minutes, 'label', r.label, 'label_en', r.label_en,
               'min_persons', r.min_persons, 'max_persons', r.max_persons, 'deadline_minutes', r.deadline_minutes,
               'active', r.active, 'cancelled_at', r.cancelled_at,
               'sold_persons', coalesce((select sum(x.persons) from booking._event_rule_res_ids(r.id) i
                                           join booking.reservations x on x.id = i.id
                                          where booking._res_active(x.status, x.hold_expires_at)), 0),
               'waitlist_count', (select count(*) from booking.waitlist_entries w where w.rule_id = r.id and w.status in ('waiting', 'notified'))
             ) order by r.valid_from, r.start_time, r.id)
        from booking.schedule_rules r
       where r.product_id = p.id and r.kind = 'event'
         and (p_include_past or r.valid_from >= (now() at time zone booking._tz())::date)
    ), '[]'::jsonb)
  )
  from kb.products p
  join booking.product_config pc on pc.product_id = p.id
  where p.id = p_product_id
$$;

-- ---------------------------------------------------------------------------
-- 1) Tapahtumatuotteen luonti
-- ---------------------------------------------------------------------------
create or replace function booking.svc_create_event_product(
  p_name text,
  p_price numeric,
  p_max_persons integer,
  p_note text,
  p_short_description text default null,
  p_description text default null,
  p_slug text default null,
  p_vat_rate numeric default 25.5,
  p_min_persons integer default 1,
  p_duration_minutes integer default null,
  p_duration_text text default null,
  p_location_id bigint default 2,
  p_includes_smoke_sauna boolean default true,
  p_required_skill text default null,
  p_published boolean default false,
  p_actor text default 'Asiakaspalvelu'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text;
  v_name text := btrim(coalesce(p_name, ''));
  v_short text := nullif(btrim(coalesce(p_short_description, '')), '');
  v_desc text := nullif(btrim(coalesce(p_description, '')), '');
  v_slug text;
  v_base text;
  v_n integer;
  v_biz bigint;
  v_sort integer;
  v_dur_text text;
  v_id bigint;
begin
  v_actor := booking._svc_daily_actor(p_note, p_actor);

  if v_name = '' or char_length(v_name) > 200 then perform booking._err('invalid_name', 'Nimi puuttuu tai on yli 200 merkkiä'); end if;
  if p_price is null or p_price < 0 or p_price > 100000 or p_price <> round(p_price, 2) then
    perform booking._err('invalid_price', 'Hinta pitää olla 0–100000 €, enintään 2 desimaalia');
  end if;
  if p_vat_rate is null or not booking._vat_active(p_vat_rate) then
    perform booking._err('invalid_vat', 'ALV-kanta ei ole sallittu (aktiiviset: booking.vat_rates)');
  end if;
  if p_min_persons is null or p_min_persons < 1 or p_max_persons is null or p_max_persons < 1 or p_max_persons > 1000 then
    perform booking._err('invalid_capacity', 'min_persons >= 1 ja max_persons 1–1000 vaaditaan');
  end if;
  if p_max_persons < p_min_persons then
    perform booking._err('invalid_capacity', 'max_persons ei voi olla pienempi kuin min_persons');
  end if;
  if p_duration_minutes is not null and (p_duration_minutes < 1 or p_duration_minutes > 1440) then
    perform booking._err('invalid_param', 'Kesto 1–1440 minuuttia (monipäiväinen vain koulutuksille)');
  end if;
  if v_desc is not null and char_length(v_desc) > 4000 then perform booking._err('too_long', 'Kuvaus on liian pitkä (enintään 4000 merkkiä)'); end if;
  if v_desc is not null and position('<' in v_desc) > 0 then perform booking._rich_text_check(v_desc); end if;
  perform booking._short_description_check(v_short);
  if p_location_id is not null and not exists (select 1 from kb.locations l where l.id = p_location_id) then
    perform booking._err('invalid_param', 'Tuntematon location_id');
  end if;
  if p_required_skill is not null and not exists (select 1 from booking.skills s where s.code = p_required_skill) then
    perform booking._err('invalid_param', 'Tuntematon required_skill');
  end if;

  if exists (select 1 from kb.products p where p.active and lower(btrim(p.name)) = lower(v_name)) then
    perform booking._err('duplicate_name', 'Samanniminen aktiivinen tuote on jo olemassa');
  end if;

  if nullif(btrim(coalesce(p_slug, '')), '') is not null then
    v_slug := lower(btrim(p_slug));
    if v_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or char_length(v_slug) > 80 then
      perform booking._err('invalid_slug', 'Slug: pienet a–z, 0–9 ja väliviivat, enintään 80 merkkiä');
    end if;
    if exists (select 1 from kb.products p where p.slug = v_slug) then
      perform booking._err('slug_taken', 'Slug on jo käytössä: ' || v_slug);
    end if;
  else
    v_base := trim(both '-' from regexp_replace(lower(translate(v_name, 'ÄÖÅäöåÉé', 'AOAaoaEe')), '[^a-z0-9]+', '-', 'g'));
    if v_base = '' then v_base := 'tapahtuma'; end if;
    v_base := trim(both '-' from left(v_base, 80));
    v_slug := v_base;
    v_n := 2;
    while exists (select 1 from kb.products p where p.slug = v_slug) loop
      v_slug := v_base || '-' || v_n;
      v_n := v_n + 1;
      if v_n > 200 then perform booking._err('invalid_slug', 'Vapaata osoitetta ei löydy'); end if;
    end loop;
  end if;

  select b.id into v_biz from kb.businesses b order by b.id limit 1;
  if v_biz is null then perform booking._err('no_business', 'Yritystä ei löydy'); end if;
  select coalesce(max(pc.sort_order), 100) + 10 into v_sort from booking.product_config pc;
  v_dur_text := coalesce(nullif(btrim(coalesce(p_duration_text, '')), ''), booking._svc_event_duration_text(p_duration_minutes, 'fi'));

  insert into kb.products (
    business_id, slug, name, name_en, category, description, short_description, language,
    price, price_type, price_text, currency, vat_rate, price_includes_vat,
    duration_minutes, duration_text, duration_text_en, capacity_min, capacity_max,
    location_id, includes_smoke_sauna, active, confidence, needs_review, external_system, external_id
  ) values (
    v_biz, v_slug, v_name, v_name, 'event', v_desc, v_short, 'fi',
    p_price, 'per_person', booking._svc_event_price_text(p_price), 'EUR', p_vat_rate, true,
    p_duration_minutes, v_dur_text, booking._svc_event_duration_text(p_duration_minutes, 'en'), p_min_persons, p_max_persons,
    p_location_id, coalesce(p_includes_smoke_sauna, true), true, 'high', false, null, null
  ) returning id into v_id;

  -- Trigger zz_sales_channels_sync lisää 'admin' ja (jos julkaistu) 'shop'.
  insert into booking.product_config (
    product_id, sale_kind, bookable, shop_visible, sort_order, min_persons, max_persons,
    lifecycle, resource_class, duration_minutes, required_skill, therapists_needed,
    audience, cancellation_tier, pos_enabled, fridge_sale, age_restricted, public_slots
  ) values (
    v_id, 'other', true, coalesce(p_published, false), v_sort, p_min_persons, p_max_persons,
    'current', 'resourced', p_duration_minutes, p_required_skill, 1,
    'consumer', 'private_event', false, false, false, false
  );

  perform booking._texts_register_sources();

  perform booking._svc_daily_audit(
    'SVC_CREATE_EVENT_PRODUCT', 'kb.products', v_id::text, null,
    jsonb_build_object('actor', v_actor, 'note', p_note, 'product_id', v_id, 'slug', v_slug, 'name', v_name,
                       'price', p_price, 'vat_rate', p_vat_rate, 'min_persons', p_min_persons, 'max_persons', p_max_persons,
                       'published', coalesce(p_published, false))
  );

  return jsonb_build_object('ok', true, 'product_id', v_id, 'slug', v_slug, 'actor', v_actor,
                            'product', booking._svc_event_json(v_id, false),
                            'next', 'Lisää kerrat: svc_add_event_occurrence. Kuva: svc_set_event_image. Julkaisu: svc_set_event_published.');
end $$;

-- ---------------------------------------------------------------------------
-- 2) Tapahtumatuotteen muokkaus (null = ei muutosta)
-- ---------------------------------------------------------------------------
create or replace function booking.svc_update_event_product(
  p_product_id bigint,
  p_note text,
  p_name text default null,
  p_short_description text default null,
  p_description text default null,
  p_price numeric default null,
  p_vat_rate numeric default null,
  p_min_persons integer default null,
  p_max_persons integer default null,
  p_duration_minutes integer default null,
  p_duration_text text default null,
  p_slug text default null,
  p_required_skill text default null,
  p_clear_required_skill boolean default false,
  p_actor text default 'Asiakaspalvelu'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text;
  p kb.products;
  pc booking.product_config;
  v_name text;
  v_short text;
  v_desc text;
  v_slug text;
  v_min integer;
  v_max integer;
  v_published boolean;
  v_has_res boolean;
  v_changed text[] := '{}';
  v_old jsonb;
begin
  v_actor := booking._svc_daily_actor(p_note, p_actor);
  p := booking._svc_event_product(p_product_id, true);
  select * into pc from booking.product_config where product_id = p.id for update;
  v_old := booking._svc_event_json(p.id, false) - 'occurrences';

  v_published := exists (select 1 from booking.product_sales_channels c where c.product_id = p.id and c.channel_code = 'shop');
  select exists (
    select 1 from booking.schedule_rules r
      cross join lateral booking._event_rule_res_ids(r.id) i
      join booking.reservations x on x.id = i.id
     where r.product_id = p.id and r.kind = 'event'
       and booking._res_active(x.status, x.hold_expires_at)
  ) into v_has_res;

  if p_name is not null then
    v_name := btrim(p_name);
    if v_name = '' or char_length(v_name) > 200 then perform booking._err('invalid_name', 'Nimi puuttuu tai on yli 200 merkkiä'); end if;
    if exists (select 1 from kb.products o where o.id <> p.id and o.active and lower(btrim(o.name)) = lower(v_name)) then
      perform booking._err('duplicate_name', 'Samanniminen aktiivinen tuote on jo olemassa');
    end if;
  end if;
  if p_short_description is not null then
    v_short := nullif(btrim(p_short_description), '');
    perform booking._short_description_check(v_short);
  end if;
  if p_description is not null then
    v_desc := nullif(btrim(p_description), '');
    if v_desc is not null and char_length(v_desc) > 4000 then perform booking._err('too_long', 'Kuvaus on liian pitkä (enintään 4000 merkkiä)'); end if;
    if v_desc is not null and position('<' in v_desc) > 0 then perform booking._rich_text_check(v_desc); end if;
  end if;
  if p_price is not null then
    if p_price < 0 or p_price > 100000 or p_price <> round(p_price, 2) then
      perform booking._err('invalid_price', 'Hinta pitää olla 0–100000 €, enintään 2 desimaalia');
    end if;
    if v_has_res and p_price is distinct from p.price then
      perform booking._err('has_reservations', 'Tapahtumalla on voimassa olevia varauksia: hintaa ei muuteta tällä toiminnolla (kysy Joonakselta)');
    end if;
  end if;
  if p_vat_rate is not null then
    if not booking._vat_active(p_vat_rate) then perform booking._err('invalid_vat', 'ALV-kanta ei ole sallittu'); end if;
    if v_has_res and p_vat_rate is distinct from p.vat_rate then
      perform booking._err('has_reservations', 'Tapahtumalla on voimassa olevia varauksia: ALV:tä ei muuteta tällä toiminnolla (kysy Joonakselta)');
    end if;
  end if;
  v_min := coalesce(p_min_persons, pc.min_persons);
  v_max := coalesce(p_max_persons, pc.max_persons);
  if v_min < 1 or (v_max is not null and (v_max < 1 or v_max > 1000)) then
    perform booking._err('invalid_capacity', 'min_persons >= 1 ja max_persons 1–1000');
  end if;
  if v_max is not null and v_max < v_min then
    perform booking._err('invalid_capacity', 'max_persons ei voi olla pienempi kuin min_persons');
  end if;
  if p_duration_minutes is not null and (p_duration_minutes < 1 or p_duration_minutes > 1440) then
    perform booking._err('invalid_param', 'Kesto 1–1440 minuuttia');
  end if;
  if p_slug is not null then
    v_slug := lower(btrim(p_slug));
    if v_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or char_length(v_slug) > 80 then
      perform booking._err('invalid_slug', 'Slug: pienet a–z, 0–9 ja väliviivat, enintään 80 merkkiä');
    end if;
    if v_slug is distinct from p.slug then
      if v_published or v_has_res then
        perform booking._err('slug_locked', 'Julkaistun tai varauksia sisältävän tapahtuman osoitetta ei vaihdeta (linkit rikkoutuisivat)');
      end if;
      if exists (select 1 from kb.products o where o.slug = v_slug and o.id <> p.id) then
        perform booking._err('slug_taken', 'Slug on jo käytössä: ' || v_slug);
      end if;
    end if;
  end if;
  if p_required_skill is not null and not exists (select 1 from booking.skills s where s.code = p_required_skill) then
    perform booking._err('invalid_param', 'Tuntematon required_skill');
  end if;

  update kb.products set
    name = coalesce(v_name, name),
    -- name_en on FI-kopio kunnes Kääntäjä kääntää; ei ylikirjoiteta käännöstä
    name_en = case when v_name is not null and (name_en is null or name_en = '' or name_en = name) then v_name else name_en end,
    short_description = case when p_short_description is not null then v_short else short_description end,
    description = case when p_description is not null then v_desc else description end,
    price = coalesce(p_price, price),
    price_text = case when p_price is not null then booking._svc_event_price_text(p_price) else price_text end,
    vat_rate = coalesce(p_vat_rate, vat_rate),
    capacity_min = v_min,
    capacity_max = v_max,
    duration_minutes = coalesce(p_duration_minutes, duration_minutes),
    duration_text = coalesce(nullif(btrim(coalesce(p_duration_text, '')), ''),
                             case when p_duration_minutes is not null then booking._svc_event_duration_text(p_duration_minutes, 'fi') end,
                             duration_text),
    duration_text_en = case when p_duration_minutes is not null then booking._svc_event_duration_text(p_duration_minutes, 'en') else duration_text_en end,
    slug = coalesce(v_slug, slug)
  where id = p.id;

  update booking.product_config set
    min_persons = v_min,
    max_persons = v_max,
    duration_minutes = coalesce(p_duration_minutes, duration_minutes),
    required_skill = case when coalesce(p_clear_required_skill, false) then null else coalesce(p_required_skill, required_skill) end
  where product_id = p.id;

  if v_name is not null then v_changed := array_append(v_changed, 'name'); end if;
  if p_short_description is not null then v_changed := array_append(v_changed, 'short_description'); end if;
  if p_description is not null then v_changed := array_append(v_changed, 'description'); end if;
  if p_price is not null then v_changed := array_append(v_changed, 'price'); end if;
  if p_vat_rate is not null then v_changed := array_append(v_changed, 'vat_rate'); end if;
  if p_min_persons is not null then v_changed := array_append(v_changed, 'min_persons'); end if;
  if p_max_persons is not null then v_changed := array_append(v_changed, 'max_persons'); end if;
  if p_duration_minutes is not null or p_duration_text is not null then v_changed := array_append(v_changed, 'duration'); end if;
  if v_slug is not null then v_changed := array_append(v_changed, 'slug'); end if;
  if p_required_skill is not null or coalesce(p_clear_required_skill, false) then v_changed := array_append(v_changed, 'required_skill'); end if;
  if cardinality(v_changed) = 0 then perform booking._err('invalid_param', 'Ei muutettavia kenttiä'); end if;

  perform booking._texts_register_sources();

  perform booking._svc_daily_audit(
    'SVC_UPDATE_EVENT_PRODUCT', 'kb.products', p.id::text, v_old,
    (booking._svc_event_json(p.id, false) - 'occurrences') || jsonb_build_object('actor', v_actor, 'note', p_note, 'changed', to_jsonb(v_changed))
  );

  return jsonb_build_object(
    'ok', true, 'product_id', p.id, 'changed', to_jsonb(v_changed), 'actor', v_actor,
    'product', booking._svc_event_json(p.id, false),
    'warning', case when p_min_persons is not null or p_max_persons is not null
                    then 'Henkilömäärä muuttui uusille kerroille. Olemassa olevan kerran enimmäismäärä: svc_set_rule_capacity.' end
  );
end $$;

-- ---------------------------------------------------------------------------
-- 3) Kerran lisäys
-- ---------------------------------------------------------------------------
create or replace function booking.svc_add_event_occurrence(
  p_product_id bigint,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_note text,
  p_max_persons integer default null,
  p_min_persons integer default null,
  p_deadline_minutes integer default 0,
  p_label text default null,
  p_label_en text default null,
  p_actor text default 'Asiakaspalvelu'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text;
  p kb.products;
  pc booking.product_config;
  v_local timestamp;
  v_date date;
  v_start time;
  v_dur integer;
  v_max integer;
  v_min integer;
  v_space bigint;
  v_label text;
  v_label_en text;
  v_id bigint;
begin
  v_actor := booking._svc_daily_actor(p_note, p_actor);
  p := booking._svc_event_product(p_product_id, false);
  select * into pc from booking.product_config where product_id = p.id;

  if p_starts_at is null or p_ends_at is null then perform booking._err('invalid_param', 'starts_at ja ends_at vaaditaan'); end if;
  if p_ends_at <= p_starts_at then perform booking._err('bad_range', 'Loppuajan pitää olla alkuajan jälkeen'); end if;
  if p_starts_at <= now() then perform booking._err('invalid_date', 'Alkuajan pitää olla tulevaisuudessa'); end if;
  if p_starts_at > now() + interval '400 days' then perform booking._err('invalid_date', 'Alkuaika enintään 400 päivän päähän'); end if;
  v_dur := (extract(epoch from (p_ends_at - p_starts_at)) / 60)::integer;
  if v_dur < 1 or v_dur > 1440 then perform booking._err('multi_day_training_only', 'Kesto 1–1440 minuuttia (monipäiväinen vain koulutuksille)'); end if;
  if p_deadline_minutes is null or p_deadline_minutes < 0 or p_deadline_minutes > 43200 then
    perform booking._err('invalid_param', 'deadline_minutes 0–43200');
  end if;

  v_max := coalesce(p_max_persons, pc.max_persons);
  v_min := coalesce(p_min_persons, pc.min_persons, 1);
  if v_max is null then perform booking._err('max_persons_required', 'Anna kerralle enimmäishenkilömäärä'); end if;
  if v_min < 1 or v_max < 1 or v_max > 1000 then perform booking._err('invalid_capacity', 'min_persons >= 1, max_persons 1–1000'); end if;
  if v_max < v_min then perform booking._err('invalid_capacity', 'max_persons ei voi olla pienempi kuin min_persons'); end if;

  v_local := p_starts_at at time zone booking._tz();
  v_date := v_local::date;
  v_start := v_local::time;

  if exists (select 1 from booking.schedule_rules r
              where r.product_id = p.id and r.kind = 'event' and r.active
                and r.valid_from = v_date and r.start_time = v_start) then
    perform booking._err('duplicate_date', 'Tälle tapahtumalle on jo aktiivinen kerta samana päivänä ja kellonaikana');
  end if;

  select id into v_space from booking.resources where code = 'ei_resurssia';
  if v_space is null then perform booking._err('not_found', 'Resurssia ei_resurssia ei löydy'); end if;

  v_label := coalesce(nullif(btrim(coalesce(p_label, '')), ''), to_char(v_date, 'DD.MM.YYYY') || ' klo ' || to_char(v_start, 'HH24.MI'));
  v_label_en := coalesce(nullif(btrim(coalesce(p_label_en, '')), ''), to_char(v_date, 'DD.MM.YYYY') || ' at ' || to_char(v_start, 'HH24:MI'));
  if char_length(v_label) > 200 or char_length(v_label_en) > 200 then perform booking._err('invalid_param', 'Nimi on liian pitkä'); end if;

  insert into booking.schedule_rules(
    product_id, label, label_en, mode, space_id, weekdays, start_time, duration_minutes, valid_from, valid_to,
    min_persons, max_persons, price_mode, deadline_minutes, active, sort_order, kind, notes)
  values (
    p.id, v_label, v_label_en, 'shared', v_space, array[extract(isodow from v_date)::smallint], v_start, v_dur, v_date, v_date,
    v_min, v_max, 'per_person', p_deadline_minutes, true, 100, 'event',
    left('booking_360 svc ' || v_actor || ': ' || btrim(p_note), 500))
  returning id into v_id;

  perform booking._event_rule_pool_sync(v_id);
  perform booking._event_sync_blocks(v_id);
  perform booking._event_raise_conflicts(v_id);
  perform booking._texts_register_sources();

  perform booking._svc_daily_audit(
    'SVC_ADD_EVENT_OCCURRENCE', 'schedule_rules', v_id::text, null,
    jsonb_build_object('actor', v_actor, 'note', p_note, 'product_id', p.id, 'rule_id', v_id,
                       'starts_at', p_starts_at, 'ends_at', p_ends_at, 'max_persons', v_max, 'min_persons', v_min)
  );

  return jsonb_build_object(
    'ok', true, 'rule_id', v_id, 'product_id', p.id, 'date', v_date, 'start_time', to_char(v_start, 'HH24:MI'),
    'starts_at', p_starts_at, 'ends_at', p_ends_at, 'duration_minutes', v_dur,
    'min_persons', v_min, 'max_persons', v_max, 'label', v_label, 'label_en', v_label_en, 'actor', v_actor,
    'warning', case when not exists (select 1 from booking.product_sales_channels c where c.product_id = p.id and c.channel_code = 'shop')
                    then 'Tapahtuma ei ole julkaistu: kerta näkyy kaupassa vasta svc_set_event_published(true) jälkeen.' end
  );
end $$;

-- ---------------------------------------------------------------------------
-- 4) Kerran poisto (vain jos kerralla ei ole koskaan ollut varauksia eikä jonottajia)
-- ---------------------------------------------------------------------------
create or replace function booking.svc_remove_event_occurrence(
  p_rule_id bigint,
  p_note text,
  p_actor text default 'Asiakaspalvelu'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text;
  r booking.schedule_rules;
  v_pool bigint;
  v_prev text := coalesce(current_setting('booking.event_sync', true), '');
  v_n integer;
begin
  v_actor := booking._svc_daily_actor(p_note, p_actor);
  if p_rule_id is null then perform booking._err('invalid_param', 'rule_id vaaditaan'); end if;
  select * into r from booking.schedule_rules where id = p_rule_id for update;
  if not found or r.kind <> 'event' then perform booking._err('not_found', 'Tapahtumakertaa ei löydy'); end if;
  perform booking._svc_event_product(r.product_id, false);
  if r.valid_from < (now() at time zone booking._tz())::date then
    perform booking._err('past_date', 'Mennyttä kertaa ei poisteta');
  end if;

  select count(*) into v_n from (
    select x.id from booking.reservations x where x.rule_id = r.id
    union
    select i.id from booking._event_rule_res_ids(r.id) i
  ) s;
  if v_n > 0 then
    return jsonb_build_object('ok', false, 'error', 'has_reservations', 'reservation_count', v_n,
      'message', format('Kerralla on %s varausta (myös peruttuja lasketaan). Kertaa ei poisteta. Ota yhteys Joonakseen / peruutus hallinnassa.', v_n));
  end if;
  if exists (select 1 from booking.waitlist_entries w where w.rule_id = r.id) then
    return jsonb_build_object('ok', false, 'error', 'has_waitlist', 'message', 'Kerralla on jonotuksia. Kertaa ei poisteta.');
  end if;

  perform set_config('booking.event_sync', 'on', true);
  delete from booking.space_blocks b using booking.event_resource_blocks e where b.event_block_id = e.id and e.rule_id = r.id;
  delete from booking.site_texts where source_table = 'booking.schedule_rules' and source_pk = r.id::text;
  delete from booking.schedule_rules where id = r.id;  -- event_resource_blocks ja poolilinkit cascade
  select id into v_pool from booking.resources where code = 'event_rule_' || r.id::text;
  if v_pool is not null and not exists (select 1 from booking.schedule_rule_pools rp where rp.pool_id = v_pool)
     and not exists (select 1 from booking.reservations x where v_pool = any (x.pool_ids)) then
    delete from booking.resources where id = v_pool;
  end if;
  perform set_config('booking.event_sync', v_prev, true);

  perform booking._svc_daily_audit(
    'SVC_REMOVE_EVENT_OCCURRENCE', 'schedule_rules', r.id::text, to_jsonb(r),
    jsonb_build_object('actor', v_actor, 'note', p_note, 'product_id', r.product_id, 'rule_id', r.id, 'date', r.valid_from, 'deleted', true)
  );

  return jsonb_build_object('ok', true, 'rule_id', r.id, 'product_id', r.product_id, 'date', r.valid_from, 'deleted', true, 'actor', v_actor);
end $$;

-- ---------------------------------------------------------------------------
-- 5) Julkaisu / piilotus (verkkokauppa-kanava shop)
-- ---------------------------------------------------------------------------
create or replace function booking.svc_set_event_published(
  p_product_id bigint,
  p_published boolean,
  p_note text,
  p_actor text default 'Asiakaspalvelu'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text;
  p kb.products;
  v_old jsonb;
  v_occ integer;
  v_warn text[] := '{}';
begin
  v_actor := booking._svc_daily_actor(p_note, p_actor);
  if p_published is null then perform booking._err('invalid_param', 'p_published vaaditaan (true/false)'); end if;
  p := booking._svc_event_product(p_product_id, true);
  v_old := booking._svc_event_json(p.id, false) - 'occurrences';

  if p_published then
    if nullif(btrim(coalesce(p.description, '')), '') is null and nullif(btrim(coalesce(p.short_description, '')), '') is null then
      perform booking._err('missing_text', 'Tapahtumalla ei ole kuvausta: lisää ensin kuvaus (svc_update_event_product)');
    end if;
    update kb.products set active = true where id = p.id and not active;
    -- Trigger zz_sales_channels_sync lisää 'shop'-kanavan (bookable + shop_visible).
    update booking.product_config set bookable = true, shop_visible = true, lifecycle = 'current' where product_id = p.id;
    insert into booking.product_sales_channels (product_id, channel_code) values (p.id, 'admin') on conflict do nothing;
  else
    -- Piilotus: pois verkkokaupasta, hallinnan varaus ('admin') säilyy, olemassa olevat varaukset ennallaan.
    update booking.product_config set shop_visible = false where product_id = p.id;
    delete from booking.product_sales_channels where product_id = p.id and channel_code in ('shop', 'widget', 'link');
  end if;

  select count(*) into v_occ from booking.schedule_rules r
   where r.product_id = p.id and r.kind = 'event' and r.active
     and ((r.valid_from + r.start_time) at time zone booking._tz()) > now();
  if p_published and v_occ = 0 then v_warn := array_append(v_warn, 'Ei tulevia aktiivisia kertoja: tapahtuma ei näy kaupassa ennen kuin kerta lisätään.'::text); end if;
  if p_published and (select pc.image_path from booking.product_config pc where pc.product_id = p.id) is null then
    v_warn := array_append(v_warn, 'Ei kuvaa (svc_set_event_image).'::text);
  end if;
  if p_published and not booking._events_sale_enabled() then v_warn := array_append(v_warn, 'events.sale_enabled = false: myynti on yleisesti pois päältä.'::text); end if;

  perform booking._svc_daily_audit(
    case when p_published then 'SVC_PUBLISH_EVENT' else 'SVC_HIDE_EVENT' end, 'kb.products', p.id::text, v_old,
    (booking._svc_event_json(p.id, false) - 'occurrences') || jsonb_build_object('actor', v_actor, 'note', p_note)
  );

  return jsonb_build_object('ok', true, 'product_id', p.id, 'published', p_published, 'future_occurrences', v_occ,
                            'warnings', to_jsonb(v_warn), 'actor', v_actor,
                            'url_fi', 'https://saunotus.fi/varaa/#/tuote/' || p.slug);
end $$;

-- ---------------------------------------------------------------------------
-- 6) Kuva (tiedosto ladataan ensin bucketiin product-images; ks. svc-product-image -spesifikaatio)
-- ---------------------------------------------------------------------------
create or replace function booking.svc_set_event_image(
  p_product_id bigint,
  p_image_path text,
  p_image_alt text,
  p_note text,
  p_actor text default 'Asiakaspalvelu'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text;
  p kb.products;
  o booking.product_config;
  v_path text := nullif(btrim(coalesce(p_image_path, '')), '');
  v_alt text := nullif(btrim(coalesce(p_image_alt, '')), '');
begin
  v_actor := booking._svc_daily_actor(p_note, p_actor);
  p := booking._svc_event_product(p_product_id, false);
  select * into o from booking.product_config where product_id = p.id for update;

  if v_path is not null then
    if v_path !~ '^products/[0-9]{1,18}-[a-z0-9]{6,32}\.(jpg|jpeg|png|webp)$' then
      perform booking._err('invalid_image', 'Kuvan polku ei kelpaa (products/<tuote-id>-<6–32 merkkiä a-z0-9>.jpg|jpeg|png|webp)');
    end if;
    if split_part(split_part(v_path, '/', 2), '-', 1) <> p.id::text then
      perform booking._err('invalid_image', 'Kuvan polun pitää alkaa tuotteen tunnuksella');
    end if;
    if not exists (select 1 from storage.objects so where so.bucket_id = 'product-images' and so.name = v_path) then
      perform booking._err('image_not_found', 'Tiedostoa ei löydy bucketista product-images: ' || v_path);
    end if;
    v_alt := coalesce(v_alt, p.name);
    if char_length(v_alt) > 200 then perform booking._err('invalid_alt', 'Alt-teksti on enintään 200 merkkiä'); end if;
  else
    v_alt := null;
  end if;

  update booking.product_config set image_path = v_path, image_alt = v_alt where product_id = p.id;

  perform booking._svc_daily_audit(
    'SVC_SET_EVENT_IMAGE', 'booking.product_config', p.id::text,
    jsonb_build_object('image_path', o.image_path, 'image_alt', o.image_alt),
    jsonb_build_object('image_path', v_path, 'image_alt', v_alt, 'actor', v_actor, 'note', p_note)
  );

  return jsonb_build_object('ok', true, 'product_id', p.id, 'image_path', v_path, 'image_alt', v_alt,
                            'previous_path', o.image_path, 'actor', v_actor,
                            'public_url_path', case when v_path is not null then '/storage/v1/object/public/product-images/' || v_path end);
end $$;

-- ---------------------------------------------------------------------------
-- 7) Luku
-- ---------------------------------------------------------------------------
create or replace function booking.svc_list_event_products(
  p_product_id bigint default null,
  p_include_past boolean default false,
  p_include_inactive boolean default false
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(booking._svc_event_json(p.id, coalesce(p_include_past, false)) order by p.id desc), '[]'::jsonb)
    from kb.products p
    join booking.product_config pc on pc.product_id = p.id
   where p.category = 'event'
     and (p_product_id is null or p.id = p_product_id)
     and (coalesce(p_include_inactive, false) or p_product_id is not null
          or (p.active and pc.lifecycle = 'current'
              and (exists (select 1 from booking.product_sales_channels c where c.product_id = p.id and c.channel_code = 'shop')
                   or exists (select 1 from booking.schedule_rules r where r.product_id = p.id and r.kind = 'event'
                                and r.valid_from >= (now() at time zone booking._tz())::date))))
$$;

-- ---------------------------------------------------------------------------
-- Oikeudet: vain service_role
-- ---------------------------------------------------------------------------
do $g$
declare f text;
begin
  foreach f in array array[
    'booking._svc_event_product(bigint, boolean)',
    'booking._svc_event_duration_text(integer, text)',
    'booking._svc_event_price_text(numeric)',
    'booking._svc_event_json(bigint, boolean)',
    'booking.svc_create_event_product(text, numeric, integer, text, text, text, text, numeric, integer, integer, text, bigint, boolean, text, boolean, text)',
    'booking.svc_update_event_product(bigint, text, text, text, text, numeric, numeric, integer, integer, integer, text, text, text, boolean, text)',
    'booking.svc_add_event_occurrence(bigint, timestamptz, timestamptz, text, integer, integer, integer, text, text, text)',
    'booking.svc_remove_event_occurrence(bigint, text, text)',
    'booking.svc_set_event_published(bigint, boolean, text, text)',
    'booking.svc_set_event_image(bigint, text, text, text, text)',
    'booking.svc_list_event_products(bigint, boolean, boolean)'
  ] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $g$;

comment on function booking.svc_create_event_product(text, numeric, integer, text, text, text, text, numeric, integer, integer, text, bigint, boolean, text, boolean, text)
  is 'booking_360: Asiakaspalvelu luo tapahtumatuotteen (category event). Oletuksena piilotettu (p_published false).';
comment on function booking.svc_update_event_product(bigint, text, text, text, text, numeric, numeric, integer, integer, integer, text, text, text, boolean, text)
  is 'booking_360: tapahtumatuotteen muokkaus; null = ei muutosta. Hinta/ALV lukittu, jos voimassa olevia varauksia; slug lukittu julkaistulta.';
comment on function booking.svc_add_event_occurrence(bigint, timestamptz, timestamptz, text, integer, integer, integer, text, text, text)
  is 'booking_360: tapahtumakerta (schedule_rules kind event, ei_resurssia, oma pooli). Ei tilasulkuja.';
comment on function booking.svc_remove_event_occurrence(bigint, text, text)
  is 'booking_360: poistaa tulevan kerran vain, jos sillä ei ole koskaan ollut varauksia eikä jonottajia.';
comment on function booking.svc_set_event_published(bigint, boolean, text, text)
  is 'booking_360: julkaisu (shop_visible -> shop-kanava) tai piilotus (shop pois, admin säilyy).';
comment on function booking.svc_set_event_image(bigint, text, text, text, text)
  is 'booking_360: asettaa image_path/image_alt; tiedoston pitää olla jo bucketissa product-images.';
comment on function booking.svc_list_event_products(bigint, boolean, boolean)
  is 'booking_360: tapahtumatuotteet ja kerrat (luku).';
