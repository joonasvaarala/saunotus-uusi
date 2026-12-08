-- Ajettu: DEV 20261208110425, PROD 20261208110446 (Bottiavustus 8.12.2026). Lähde: /workspace/b392-counter-pricing/booking_392.sql (md5 ab90aa36d669e90fad99ecac44a5285d).
-- Rollback: rollbacks/20261208110446_booking_392_ROLLBACK.sql
-- booking_392_counter_pricing_all_products
-- Pikakassan hinnoittelu kaikille hinnoittelutavoille (Joonas 8.12.2026: "Kassantuotehaussa pitää tietenkin löytyä kaikki tuotteet").
-- 1) uusi booking._counter_price: palvelinpuolen hinta tuotteelle (per_unit, fixed, per_person, per_hour,
--    base_plus_extra_person, from, deposit) + hintavaihtoehto + päivämäärävariantti.
-- 2) booking._counter_lines: pikakassan tuote- ja unbooked-riveille valinnaiset persons, hours, price_variant_id;
--    paluutauluun uusi sarake pricing (null vanhoille kutsuille). Kylmälaite ennallaan (vain product_id, quantity).
-- 3) booking._counter_checkout: pricing tallennetaan order_items.price_breakdown-kenttään ja palautetaan riveillä.
-- 4) booking.admin_list_products: lisäkentät included_persons, extra_person_price, deposit_amount sekä
--    varianteille persons_min, persons_max (vain lisäyksiä).

create or replace function booking._counter_price(
  p_product_id bigint, p_variant_id bigint, p_persons integer, p_hours numeric, p_on date)
returns jsonb
language plpgsql
stable security definer
set search_path = ''
as $function$
declare
  p kb.products; v kb.product_price_variants; v_found boolean := false;
  v_type text; v_base numeric; v_inc integer; v_extra numeric; v_extra_n integer := 0;
  v_persons integer; v_hours numeric; v_total numeric; v_n integer; v_dep numeric;
  v_dow integer := extract(isodow from p_on)::integer;
begin
  if p_on is null then perform booking._err('invalid_param', 'Myyntipäivä puuttuu'); end if;
  select * into p from kb.products where id = p_product_id;
  if not found or not coalesce(p.active, false) then
    perform booking._err('not_counter_product', 'Tuotetta ei voi myydä kassalla');
  end if;
  if p.category in ('gift_card', 'season_card') then
    perform booking._err('not_counter_product', 'Lahjakortti ja kausikortti myydään omasta toiminnosta, ei tuotepainikkeena');
  end if;
  v_type := coalesce(p.price_type, 'per_unit');
  if v_type = 'variable' then
    perform booking._err('not_counter_product', 'Tuotteen hinta sovitaan erikseen, käytä vapaata riviä');
  end if;
  if p_persons is not null and (p_persons < 1 or p_persons > 200) then
    perform booking._err('invalid_items', 'Henkilömäärän pitää olla 1–200');
  end if;
  if p_hours is not null and (p_hours <= 0 or p_hours > 24 or p_hours <> round(p_hours, 2)) then
    perform booking._err('invalid_items', 'Tuntimäärä ei ole kelvollinen');
  end if;

  if p_variant_id is not null then
    select * into v from kb.product_price_variants pv where pv.id = p_variant_id and pv.product_id = p.id;
    if not found or not coalesce(v.active, false) then
      perform booking._err('invalid_variant', 'Hintavaihtoehto ei kuulu tuotteelle tai ei ole käytössä');
    end if;
    if v.valid_to is not null and v.valid_to < p_on then
      perform booking._err('invalid_variant', 'Hintavaihtoehto ei ole enää voimassa');
    end if;
    v_found := true;
  elsif v_type = 'from' then
    select count(*) into v_n from kb.product_price_variants pv
     where pv.product_id = p.id and pv.active and (pv.valid_to is null or pv.valid_to >= p_on);
    if v_n > 1 then
      perform booking._err('variant_required', 'Valitse hintavaihtoehto (tuotteella on useita hintoja)');
    elsif v_n = 1 then
      select * into v from kb.product_price_variants pv
       where pv.product_id = p.id and pv.active and (pv.valid_to is null or pv.valid_to >= p_on);
      v_found := true;
    end if;
  else
    -- Päivämäärään sidottu hinta (esim. joulun ja välipäivien hinta) myyntipäivälle.
    select * into v from kb.product_price_variants pv
     where pv.product_id = p.id and pv.active
       and (pv.valid_from is not null or pv.valid_to is not null)
       and (pv.valid_from is null or pv.valid_from <= p_on)
       and (pv.valid_to is null or pv.valid_to >= p_on)
       and (pv.weekdays is null or cardinality(pv.weekdays) = 0 or v_dow = any (pv.weekdays))
     order by pv.valid_from desc nulls last, pv.id
     limit 1;
    v_found := found;
  end if;

  if v_found and p_persons is not null
     and ((v.persons_min is not null and p_persons < v.persons_min) or (v.persons_max is not null and p_persons > v.persons_max)) then
    perform booking._err('invalid_variant', 'Henkilömäärä ei sovi valittuun hintavaihtoehtoon');
  end if;

  if v_type = 'deposit' then
    select c.deposit_amount into v_dep from booking.product_config c where c.product_id = p.id;
    v_base := coalesce(v_dep, case when v_found then v.price end, p.price);
  elsif v_found then
    v_base := coalesce(v.price, p.price);
  else
    v_base := p.price;
  end if;
  if v_base is null then perform booking._err('not_counter_product', 'Tuotetta ei voi myydä kassalla'); end if;
  if v_base < 0 or v_base <> round(v_base, 2) then perform booking._err('invalid_items', 'Tuotteen hinta ei ole kelvollinen'); end if;

  if v_type = 'per_person' then
    v_persons := coalesce(p_persons, 1);
    v_total := v_base * v_persons;
  elsif v_type = 'per_hour' then
    v_hours := coalesce(p_hours, 1);
    v_persons := p_persons;
    v_total := round(v_base * v_hours, 2);
  elsif v_type = 'base_plus_extra_person' then
    -- Sama sääntö kuin booking._treatment_price: included_persons null => ei lisähenkilöitä.
    v_inc := case when v_found then coalesce(v.included_persons, p.included_persons) else p.included_persons end;
    v_extra := case when v_found then coalesce(v.extra_person_price, p.extra_person_price, 0) else coalesce(p.extra_person_price, 0) end;
    v_persons := coalesce(p_persons, v_inc, 1);
    v_extra_n := greatest(v_persons - coalesce(v_inc, v_persons), 0);
    v_total := v_base + v_extra * v_extra_n;
  elsif v_type = 'from' then
    -- Järjestys kuten booking._rule_price (sääntö, variantti, tuote); kassalla ei ole vuoromallia.
    v_inc := case when v_found then coalesce(v.included_persons, p.included_persons) else p.included_persons end;
    v_extra := case when v_found then coalesce(v.extra_person_price, p.extra_person_price, 0) else coalesce(p.extra_person_price, 0) end;
    v_persons := coalesce(p_persons, v_inc);
    v_extra_n := case when v_inc is null or v_persons is null then 0 else greatest(v_persons - v_inc, 0) end;
    v_total := v_base + v_extra * v_extra_n;
  else
    -- per_unit, fixed, deposit ja muut kappalehintaiset
    v_persons := p_persons;
    v_total := v_base;
  end if;

  return jsonb_strip_nulls(jsonb_build_object(
    'price_mode', v_type,
    'base_price', v_base,
    'package_price', round(v_total, 2),
    'persons', v_persons,
    'hours', v_hours,
    'included_persons', case when v_type in ('base_plus_extra_person', 'from') then v_inc end,
    'extra_persons', case when v_type in ('base_plus_extra_person', 'from') then v_extra_n end,
    'extra_person_price', case when v_type in ('base_plus_extra_person', 'from') then v_extra end,
    'price_variant_id', case when v_found then v.id end,
    'variant_label', case when v_found then v.label end,
    'variant_auto', case when v_found then (p_variant_id is null) end,
    'sale_date', p_on));
end $function$;

revoke all on function booking._counter_price(bigint, bigint, integer, numeric, date) from public, anon, authenticated;
grant execute on function booking._counter_price(bigint, bigint, integer, numeric, date) to service_role;

drop function booking._counter_lines(jsonb, text);

create function booking._counter_lines(p_items jsonb, p_channel text)
 returns table(product_id bigint, quantity integer, product_name text, unit_price numeric, vat_rate numeric, line_total numeric, unbooked boolean, note text, pricing jsonb)
 language plpgsql
 stable security definer
 set search_path = ''
as $function$
declare
  e jsonb; k text; v_id bigint; v_qty int; v_acc jsonb := '{}'::jsonb; v_key text; v_sum int;
  r record; pr record; v_name text; v_line numeric;
  v_custom jsonb := '[]'::jsonb; v_cust_n int := 0;
  v_unbooked jsonb := '[]'::jsonb; v_unb_n int := 0;
  v_desc text; v_price numeric; v_vat numeric; v_is_custom boolean; v_is_unbooked boolean; v_keys text[];
  v_note text;
  -- booking_392
  v_opts jsonb := '{}'::jsonb; v_persons int; v_hours numeric; v_variant bigint; v_has_opts boolean;
  v_on date := (now() at time zone 'Europe/Helsinki')::date;
  v_pc jsonb; v_pkg numeric; v_base numeric; v_out_qty int; v_unit numeric;
begin
  if p_channel not in ('pos', 'fridge') then perform booking._err('invalid_param', 'Kanava'); end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then perform booking._err('invalid_items', 'Ostoskori puuttuu'); end if;
  if jsonb_array_length(p_items) < 1 then perform booking._err('nothing_to_pay', 'Ostoskori on tyhjä'); end if;
  if jsonb_array_length(p_items) > 12 then perform booking._err('invalid_items', 'Enintään 12 riviä'); end if;

  for e in select value from jsonb_array_elements(p_items) loop
    if jsonb_typeof(e) <> 'object' then perform booking._err('invalid_items', 'Rivi ei ole kelvollinen'); end if;
    v_is_custom := coalesce(e ->> 'kind', '') = 'custom';
    v_is_unbooked := (e -> 'unbooked') = 'true'::jsonb
                     or lower(coalesce(e ->> 'unbooked', '')) in ('true', 't', '1');

    -- booking_392: valinnaiset hinnoittelukentät (vain pikakassan tuote- ja unbooked-riveillä)
    v_persons := null; v_hours := null; v_variant := null;
    if not v_is_custom and p_channel = 'pos' then
      if nullif(e ->> 'persons', '') is not null then
        if (e ->> 'persons') !~ '^[0-9]{1,3}$' then perform booking._err('invalid_items', 'Henkilömäärä ei ole kelvollinen'); end if;
        v_persons := (e ->> 'persons')::int;
        if v_persons < 1 or v_persons > 200 then perform booking._err('invalid_items', 'Henkilömäärän pitää olla 1–200'); end if;
      end if;
      if nullif(e ->> 'hours', '') is not null then
        if (e ->> 'hours') !~ '^[0-9]{1,2}([.][0-9]{1,2})?$' then perform booking._err('invalid_items', 'Tuntimäärä ei ole kelvollinen'); end if;
        v_hours := (e ->> 'hours')::numeric;
        if v_hours <= 0 or v_hours > 24 then perform booking._err('invalid_items', 'Tuntimäärän pitää olla 0,01–24'); end if;
      end if;
      if nullif(e ->> 'price_variant_id', '') is not null then
        if (e ->> 'price_variant_id') !~ '^[0-9]{1,18}$' then perform booking._err('invalid_variant', 'Hintavaihtoehto ei ole kelvollinen'); end if;
        v_variant := (e ->> 'price_variant_id')::bigint;
      end if;
    end if;
    v_has_opts := v_persons is not null or v_hours is not null or v_variant is not null;

    if v_is_custom then
      if v_is_unbooked then
        perform booking._err('invalid_items', 'Vapaata riviä ei merkitä unbooked-riviksi');
      end if;
      if p_channel <> 'pos' then
        perform booking._err('invalid_items', 'Vapaa rivi vain pikakassassa');
      end if;
      select array_agg(x order by x) into v_keys from jsonb_object_keys(e) x;
      if exists (
        select 1 from unnest(v_keys) x
         where x not in ('kind', 'description', 'quantity', 'unit_price', 'unit_price_cents', 'vat_rate')
      ) then
        perform booking._err('invalid_items', 'Vapaan rivin kentät eivät ole kelvolliset');
      end if;

      v_desc := btrim(coalesce(e ->> 'description', ''));
      if v_desc = '' then perform booking._err('invalid_items', 'Vapaan rivin kuvaus puuttuu'); end if;
      if char_length(v_desc) > 200 then perform booking._err('invalid_items', 'Vapaan rivin kuvaus on liian pitkä'); end if;
      if position('<' in v_desc) > 0 then perform booking._err('invalid_items', 'Vapaan rivin kuvaus ei ole kelvollinen'); end if;

      if coalesce(e ->> 'quantity', '') !~ '^[0-9]{1,6}$' then
        perform booking._err('invalid_items', 'Määrä ei ole kelvollinen');
      end if;
      v_qty := (e ->> 'quantity')::int;
      if v_qty < 1 or v_qty > 20 then
        perform booking._err('invalid_items', 'Määrän pitää olla 1–20');
      end if;

      v_price := null;
      if e ? 'unit_price_cents' then
        if jsonb_typeof(e -> 'unit_price_cents') = 'number' then
          if (e ->> 'unit_price_cents') ~ '^-?[0-9]+$' then
            v_price := ((e ->> 'unit_price_cents')::bigint)::numeric / 100.0;
          end if;
        elsif coalesce(e ->> 'unit_price_cents', '') ~ '^[0-9]{1,9}$' then
          v_price := ((e ->> 'unit_price_cents')::bigint)::numeric / 100.0;
        end if;
      end if;
      if v_price is null and e ? 'unit_price' then
        if coalesce(e ->> 'unit_price', '') ~ '^[0-9]+([.][0-9]{1,2})?$' then
          v_price := (e ->> 'unit_price')::numeric;
        end if;
      end if;
      if v_price is null then perform booking._err('invalid_items', 'Vapaan rivin hinta ei ole kelvollinen'); end if;
      if v_price < 0 or v_price > 100000 or v_price <> round(v_price, 2) then
        perform booking._err('invalid_items', 'Vapaan rivin hinta ei ole kelvollinen');
      end if;

      if coalesce(e ->> 'vat_rate', '') !~ '^[0-9]+([.][0-9]+)?$' then
        perform booking._err('invalid_vat', 'ALV-kanta ei ole sallittu');
      end if;
      v_vat := (e ->> 'vat_rate')::numeric;
      if not booking._vat_active(v_vat) then
        perform booking._err('invalid_vat', 'ALV-kanta ei ole sallittu: ' || v_vat::text);
      end if;

      v_cust_n := v_cust_n + 1;
      v_custom := v_custom || jsonb_build_array(jsonb_build_object(
        'description', v_desc, 'quantity', v_qty, 'unit_price', v_price, 'vat_rate', v_vat,
        'line_total', round(v_price * v_qty, 2)));

    elsif v_is_unbooked then
      -- booking_322: laskutus ilman varausta. Hinta ja ALV kannasta, ei saatavuustarkistusta.
      if p_channel <> 'pos' then
        perform booking._err('invalid_items', 'Ilman varausta voi laskuttaa vain pikakassassa');
      end if;
      for k in select jsonb_object_keys(e) loop
        if k not in ('product_id', 'quantity', 'unbooked', 'note', 'persons', 'hours', 'price_variant_id') then
          perform booking._err('price_locked', 'Hintaa tai verokantaa ei voi antaa ostoskorissa');
        end if;
      end loop;
      if coalesce(e ->> 'product_id', '') !~ '^[0-9]{1,18}$' or coalesce(e ->> 'quantity', '') !~ '^[0-9]{1,6}$' then
        perform booking._err('invalid_items', 'Tuote tai määrä ei ole kelvollinen');
      end if;
      v_id := (e ->> 'product_id')::bigint;
      v_qty := (e ->> 'quantity')::int;
      if v_qty < 1 or v_qty > 20 then
        perform booking._err('invalid_items', 'Määrän pitää olla 1–20');
      end if;
      v_note := nullif(btrim(coalesce(e ->> 'note', '')), '');
      if v_note is not null then
        if char_length(v_note) > 200 then perform booking._err('invalid_items', 'Rivihuomautus on liian pitkä'); end if;
        if position('<' in v_note) > 0 then perform booking._err('invalid_items', 'Rivihuomautus ei ole kelvollinen'); end if;
      end if;
      v_unb_n := v_unb_n + 1;
      v_unbooked := v_unbooked || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
        'product_id', v_id, 'quantity', v_qty, 'note', v_note,
        'persons', v_persons, 'hours', v_hours, 'price_variant_id', v_variant)));

    else
      for k in select jsonb_object_keys(e) loop
        if k not in ('product_id', 'quantity')
           and not (p_channel = 'pos' and k in ('persons', 'hours', 'price_variant_id')) then
          perform booking._err('price_locked', 'Hintaa tai verokantaa ei voi antaa ostoskorissa');
        end if;
      end loop;
      if coalesce(e ->> 'product_id', '') !~ '^[0-9]{1,18}$' or coalesce(e ->> 'quantity', '') !~ '^[0-9]{1,6}$' then
        perform booking._err('invalid_items', 'Tuote tai määrä ei ole kelvollinen');
      end if;
      v_id := (e ->> 'product_id')::bigint;
      v_qty := (e ->> 'quantity')::int;
      if v_qty < 1 then perform booking._err('invalid_items', 'Määrän pitää olla vähintään yksi'); end if;
      if v_has_opts then
        v_key := v_id::text || '|' || coalesce(v_variant::text, '') || '|' || coalesce(v_persons::text, '') || '|' || coalesce(v_hours::text, '');
        v_opts := jsonb_set(v_opts, array[v_key], jsonb_strip_nulls(jsonb_build_object(
          'product_id', v_id, 'persons', v_persons, 'hours', v_hours, 'price_variant_id', v_variant)), true);
      else
        v_key := v_id::text;
      end if;
      v_sum := coalesce((v_acc ->> v_key)::int, 0) + v_qty;
      if v_sum > 20 then perform booking._err('invalid_items', 'Yhtä tuotetta enintään 20 kappaletta'); end if;
      v_acc := jsonb_set(v_acc, array[v_key], to_jsonb(v_sum), true);
    end if;
  end loop;

  if (select count(*) from jsonb_object_keys(v_acc)) + v_cust_n + v_unb_n > 12 then
    perform booking._err('invalid_items', 'Enintään 12 riviä');
  end if;
  if (select count(*) from jsonb_object_keys(v_acc)) + v_cust_n + v_unb_n < 1 then
    perform booking._err('nothing_to_pay', 'Ostoskori on tyhjä');
  end if;

  for r in select key, value from jsonb_each(v_acc) loop
    v_qty := (r.value #>> '{}')::int;
    if v_opts ? r.key then
      v_id := (v_opts -> r.key ->> 'product_id')::bigint;
      v_persons := (v_opts -> r.key ->> 'persons')::int;
      v_hours := (v_opts -> r.key ->> 'hours')::numeric;
      v_variant := (v_opts -> r.key ->> 'price_variant_id')::bigint;
      v_has_opts := true;
    else
      v_id := r.key::bigint;
      v_persons := null; v_hours := null; v_variant := null;
      v_has_opts := false;
    end if;
    select kp.id, kp.name, kp.name_en, kp.price, kp.vat_rate, kp.category, kp.active,
           c.pos_enabled, c.fridge_sale, c.age_restricted
      into pr
      from kb.products kp
      left join booking.product_config c on c.product_id = kp.id
     where kp.id = v_id;
    if not found or not coalesce(pr.active, false) then
      perform booking._err('not_counter_product', 'Tuotetta ei voi myydä kassalla');
    end if;
    if pr.category in ('gift_card', 'season_card') then
      perform booking._err('not_counter_product', 'Lahjakortti ja kausikortti myydään omasta toiminnosta, ei tuotepainikkeena');
    end if;
    if p_channel = 'pos' then
      if not booking._in_channel(v_id, 'pos') then perform booking._err('not_counter_product', 'Tuote ei ole pikakassassa'); end if;  -- booking_316
    else
      if not booking._in_channel(v_id, 'qr') or coalesce(pr.age_restricted, false) then  -- booking_316
        perform booking._err('not_counter_product', 'Tuote ei ole myynnissä kylmälaitteessa');
      end if;
      perform booking._assert_fridge_product(v_id);
    end if;
    v_pc := booking._counter_price(v_id, v_variant, v_persons, v_hours, v_on);
    v_base := (v_pc ->> 'base_price')::numeric;
    v_pkg := (v_pc ->> 'package_price')::numeric;
    v_line := round(v_pkg * v_qty, 2);
    if v_base > 0 and mod(v_line, v_base) = 0 then
      v_out_qty := (v_line / v_base)::int; v_unit := v_base;
    elsif v_base = 0 then
      v_out_qty := v_qty; v_unit := 0;
    else
      v_out_qty := 1; v_unit := v_line;
    end if;
    product_id := v_id; quantity := v_out_qty; product_name := pr.name; unit_price := v_unit; vat_rate := pr.vat_rate; line_total := v_line;
    unbooked := false; note := null;
    pricing := case when v_has_opts or (v_pc ? 'price_variant_id') or v_out_qty <> v_qty
                    then v_pc || jsonb_build_object('quantity_requested', v_qty) end;
    return next;
  end loop;

  for r in select value from jsonb_array_elements(v_unbooked) loop
    v_id := (r.value ->> 'product_id')::bigint;
    v_qty := (r.value ->> 'quantity')::int;
    v_note := nullif(r.value ->> 'note', '');
    v_persons := (r.value ->> 'persons')::int;
    v_hours := (r.value ->> 'hours')::numeric;
    v_variant := (r.value ->> 'price_variant_id')::bigint;
    v_has_opts := v_persons is not null or v_hours is not null or v_variant is not null;
    select kp.id, kp.name, kp.name_en, kp.price, kp.vat_rate, kp.category, kp.active
      into pr
      from kb.products kp
     where kp.id = v_id;
    if not found or not coalesce(pr.active, false) then
      perform booking._err('not_counter_product', 'Tuotetta ei voi myydä kassalla');
    end if;
    if pr.category in ('gift_card', 'season_card') then
      perform booking._err('not_counter_product', 'Lahjakortti ja kausikortti myydään omasta toiminnosta, ei tuotepainikkeena');
    end if;
    v_pc := booking._counter_price(v_id, v_variant, v_persons, v_hours, v_on);
    v_base := (v_pc ->> 'base_price')::numeric;
    v_pkg := (v_pc ->> 'package_price')::numeric;
    v_line := round(v_pkg * v_qty, 2);
    if v_base > 0 and mod(v_line, v_base) = 0 then
      v_out_qty := (v_line / v_base)::int; v_unit := v_base;
    elsif v_base = 0 then
      v_out_qty := v_qty; v_unit := 0;
    else
      v_out_qty := 1; v_unit := v_line;
    end if;
    product_id := v_id; quantity := v_out_qty; product_name := pr.name; unit_price := v_unit; vat_rate := pr.vat_rate; line_total := v_line;
    unbooked := true; note := v_note;
    pricing := case when v_has_opts or (v_pc ? 'price_variant_id') or v_out_qty <> v_qty
                    then v_pc || jsonb_build_object('quantity_requested', v_qty) end;
    return next;
  end loop;

  for r in select value from jsonb_array_elements(v_custom) loop
    product_id := null;
    quantity := (r.value ->> 'quantity')::int;
    product_name := r.value ->> 'description';
    unit_price := (r.value ->> 'unit_price')::numeric;
    vat_rate := (r.value ->> 'vat_rate')::numeric;
    line_total := (r.value ->> 'line_total')::numeric;
    unbooked := false; note := null; pricing := null;
    return next;
  end loop;
end $function$;

revoke all on function booking._counter_lines(jsonb, text) from public, anon, authenticated;
grant execute on function booking._counter_lines(jsonb, text) to service_role;

create or replace function booking._counter_checkout(p_channel text, p_items jsonb, p_locale text, p_email text, p_sale_ref text)
 returns jsonb
 language plpgsql
 security definer
 set search_path = ''
as $function$
declare
  v_locale text := case when p_locale = 'en' then 'en' else 'fi' end;
  v_email text := nullif(lower(btrim(coalesce(p_email, ''))), '');
  v_cust bigint; v_order bigint; v_no bigint; v_token uuid; v_total numeric := 0; v_lines jsonb := '[]'::jsonb; r record;
  v_kind text; v_name text; v_break jsonb; v_note text; v_line jsonb;
begin
  if p_channel not in ('pikakassa', 'kylmalaite') then perform booking._err('invalid_param', 'Kanava'); end if;
  if v_email is not null and not booking._valid_email(v_email) then perform booking._err('invalid_email', 'Sähköposti ei ole kelvollinen'); end if;
  if v_email is not null then
    select c.id into v_cust from booking.customers c
     where lower(c.email) = v_email and c.anonymized_at is null
     order by c.id desc limit 1;
    if v_cust is null then
      insert into booking.customers(name, email, language, marketing_consent, marketing_consent_source)
      values (v_email, v_email, v_locale, false, p_channel) returning id into v_cust;
    end if;
  end if;
  insert into booking.orders(customer_id, status, payment_status, total_gross, currency, source_channel, locale, created_by, sale_ref, customer_kind)
  values (v_cust, 'pending', 'unpaid', 0, 'EUR', p_channel, v_locale, auth.uid(), nullif(btrim(coalesce(p_sale_ref, '')), ''), 'private')
  returning id, order_no, public_token into v_order, v_no, v_token;
  for r in select * from booking._counter_lines(p_items, case when p_channel = 'pikakassa' then 'pos' else 'fridge' end) loop
    v_kind := case when r.product_id is null then 'custom' else 'product' end;
    if v_kind = 'custom' then
      v_name := r.product_name;
    elsif v_locale = 'en' then
      v_name := coalesce((select nullif(btrim(name_en), '') from kb.products where id = r.product_id), r.product_name);
    else
      v_name := r.product_name;
    end if;
    v_note := nullif(btrim(coalesce(r.note, '')), '');
    -- Huomautus kuitissa: kuitti käyttää product_name-kenttää nimenä.
    if v_note is not null then
      v_name := left(v_name || ' — ' || v_note, 200);
    end if;
    v_break := jsonb_build_object('source', p_channel, 'unit_price', r.unit_price, 'quantity', r.quantity,
              'custom', (v_kind = 'custom'));
    if coalesce(r.unbooked, false) then
      v_break := v_break || jsonb_build_object('unbooked', true);
    end if;
    if v_note is not null then
      v_break := v_break || jsonb_build_object('note', v_note);
    end if;
    -- booking_392: henkilöt, tunnit, hintavaihtoehto ja laskentatapa
    if r.pricing is not null then
      v_break := v_break || jsonb_build_object('pricing', r.pricing);
    end if;
    insert into booking.order_items(order_id, product_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate, price_breakdown)
    values (v_order, r.product_id, v_name, v_kind, r.quantity, r.unit_price, r.line_total, r.vat_rate, v_break);
    v_total := v_total + r.line_total;
    v_line := jsonb_build_object(
      'product_id', r.product_id, 'kind', v_kind, 'name', v_name,
      'quantity', r.quantity, 'unit_price', r.unit_price, 'vat_rate', r.vat_rate, 'line_total', r.line_total,
      'unbooked', coalesce(r.unbooked, false), 'note', v_note);
    if r.pricing is not null then
      v_line := v_line || jsonb_build_object('pricing', r.pricing);
    end if;
    v_lines := v_lines || jsonb_build_array(v_line);
  end loop;
  if v_total <= 0 then perform booking._err('nothing_to_pay', 'Ei maksettavaa'); end if;
  update booking.orders set total_gross = v_total where id = v_order;
  return jsonb_build_object('ok', true, 'order_id', v_order, 'order_no', v_no, 'public_token', v_token, 'total', v_total, 'currency', 'EUR',
    'source_channel', p_channel, 'sale_ref', nullif(btrim(coalesce(p_sale_ref, '')), ''), 'locale', v_locale, 'lines', v_lines);
end $function$;

create or replace function booking.admin_list_products()
 returns jsonb
 language plpgsql
 stable security definer
 set search_path = ''
as $function$
begin
  perform booking._require_staff();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', p.id, 'external_id', p.external_id, 'slug', p.slug, 'name', p.name, 'name_en', p.name_en,
      'description', p.description, 'description_en', p.description_en, 'category', p.category,
      'short_description', p.short_description, 'short_description_en', p.short_description_en,
      'price', p.price, 'price_type', p.price_type, 'price_text', p.price_text, 'vat_rate', p.vat_rate,
      'duration_minutes', p.duration_minutes, 'duration_text', p.duration_text, 'duration_text_en', p.duration_text_en,
      'active', p.active, 'updated_at', p.updated_at,
      'included_persons', p.included_persons, 'extra_person_price', p.extra_person_price,
      'deposit_amount', pc2.deposit_amount,
      'config', (select to_jsonb(pc) - 'updated_at' from booking.product_config pc where pc.product_id = p.id),
      'variants', coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'label', v.label, 'price', v.price,
                   'duration_minutes', v.duration_minutes, 'weekdays', v.weekdays, 'time_start', v.time_start, 'time_end', v.time_end,
                   'included_persons', v.included_persons, 'extra_person_price', v.extra_person_price,
                   'persons_min', v.persons_min, 'persons_max', v.persons_max,
                   'valid_from', v.valid_from, 'valid_to', v.valid_to, 'notes', v.notes, 'active', v.active) order by v.id)
                   from kb.product_price_variants v where v.product_id = p.id), '[]'::jsonb)
    ) order by (pc2.product_id is null), pc2.sort_order, p.id)
    from kb.products p left join booking.product_config pc2 on pc2.product_id = p.id), '[]'::jsonb);
end $function$;
