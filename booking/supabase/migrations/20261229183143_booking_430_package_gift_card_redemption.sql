-- booking_430: Pakettilahjakorttien lunastus ilman erotusta (esim. xmas26_peat_mask_2) + puuttuvien paketin lisäpalveluiden automaattinen lisäys kassassa.
--
-- Juurisyy: kind='product'-pakettilahjakortit ilman redeem_product_ids / redeem_weekdays -rajauksia
-- ohittivat booking._gc_redeem_rules -funktion ja vähennettiin pelkkänä rahasaldona. Alennetuissa paketeissa
-- (xmas26_peat_mask_2: 24,50 €/hlö vs. 29 €/hlö; xmas26_saunarituaali_2: 44 €/hlö vs. 49 €/hlö) asiakas
-- joutui maksamaan alennuksen suuruisen erotuksen (9 € / 10 €), vaikka kortin piti kattaa paketin sisältö
-- normaalihintaan asti (erikoisvuorossa, esim. joulun 35 € vuorossa, maksetaan vain hinnanero 35 − 29 = 6 €/hlö).
--
-- Muutokset:
--  1) booking._gc_auto_attach_addons(p_order_id, p_card_id): jos pending-tilauksella on paketin päävaraus
--     mutta paketin items-listan per_person-lisäpalvelu puuttuu kokonaan (qty = 0), lisäpalvelu liitetään
--     automaattisesti varauksen henkilömäärän mukaan, kun henkilömäärä <= kortin käyttämättömät yksiköt
--     ja kortin saldo kattaa kyseisen henkilömäärän pakettihinnan.
--  2) booking._gc_redeem_rules(p_order_id, p_card_id): laajennettu kattamaan rajoittamattomat kind='product'-paketit
--     items-rivien perusteella normaalihintaan (kb.products.price / booking.addons.price_gross) asti,
--     enintään kortin elinkaaren alennuksen (normal_total - initial_amount) ja kortin henkilömäärän verran.
--     Rajoitetut kortit (bf_jalkiloylyt_mato, mv_yleiset_mato, xmas26_arkivuoro_2) toimivat täysin ennallaan.
--  3) booking._gc_redeem + booking.public_apply_gift_card: kutsuu _gc_auto_attach_addons ennen _gc_redeem_rulesia,
--     päivittää tilausrivin o aina ennen v_unpaid-laskentaa ja palauttaa added_addons-taulukon.
--
-- Rollback: rollbacks/20261229201500_booking_430_ROLLBACK.sql

set local lock_timeout = '5s';
set local statement_timeout = '60s';

create or replace function booking._gc_auto_attach_addons(p_order_id bigint, p_card_id bigint)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  o booking.orders;
  g booking.gift_cards;
  pk booking.gift_card_packages;
  el jsonb;
  a booking.addons;
  r record;
  v_pkg_persons int;
  v_res_kb_pid bigint;
  v_pub_ids bigint[];
  v_prev_uses int;
  v_left_uses int;
  v_pkg_unit_price numeric;
  v_existing_qty int;
  v_mode text;
  v_lim int;
  v_added jsonb := '[]'::jsonb;
begin
  select * into o from booking.orders where id = p_order_id;
  if not found or o.status <> 'pending' then return v_added; end if;

  select * into g from booking.gift_cards where id = p_card_id;
  if not found or g.package_code is null then return v_added; end if;

  select * into pk from booking.gift_card_packages where code = g.package_code;
  if pk.code is null
     or pk.kind <> 'product'
     or pk.is_open
     or pk.redeem_covers_base
     or pk.redeem_product_ids is not null
     or pk.redeem_weekdays is not null
     or jsonb_typeof(pk.items) <> 'array'
     or jsonb_array_length(pk.items) = 0 then
    return v_added;
  end if;

  if not exists (
    select 1 from jsonb_array_elements(pk.items) x
     where jsonb_typeof(x) = 'object' and x ? 'addon_code' and x ->> 'price_type' = 'per_person'
  ) then
    return v_added;
  end if;

  v_pkg_persons := greatest(coalesce(g.persons, pk.persons, 1), 1);
  v_pkg_unit_price := round(g.initial_amount / v_pkg_persons, 2);

  select (x ->> 'kb_product_id')::bigint into v_res_kb_pid
    from jsonb_array_elements(pk.items) x
   where jsonb_typeof(x) = 'object' and x ? 'kb_product_id'
   limit 1;

  if v_res_kb_pid = 1 then
    select coalesce(array_agg(id order by id), array[1]::bigint[]) into v_pub_ids
      from kb.products
     where slug in ('yleinensauna', 'miestensauna-2', 'naistensauna', 'hiljainen-sauna', 'turvetorstai');
  end if;

  select coalesce(sum((x ->> 'uses')::int), 0) into v_prev_uses
    from booking.order_items oi
    join booking.orders ord on ord.id = oi.order_id
    cross join lateral jsonb_array_elements(coalesce(oi.price_breakdown -> 'gift_covers', '[]'::jsonb)) x
   where (x ->> 'gift_card_id')::bigint = g.id
     and oi.kind = 'reservation'
     and ord.status in ('pending', 'confirmed', 'completed')
     and exists (
       select 1 from booking.payments p
        where p.order_id = ord.id and p.gift_card_id = g.id and p.status in ('paid', 'partially_refunded')
     );

  v_left_uses := greatest(v_pkg_persons - v_prev_uses, 0);
  if v_left_uses < 1 then return v_added; end if;

  for el in
    select x from jsonb_array_elements(pk.items) x
     where jsonb_typeof(x) = 'object' and x ? 'addon_code' and x ->> 'price_type' = 'per_person'
  loop
    select * into a from booking.addons where code = el ->> 'addon_code' and active;
    continue when not found;

    for r in
      select res.id, res.order_item_id, res.product_id, res.persons, res.mode
        from booking.reservations res
       where res.order_id = p_order_id
         and res.status = 'pending'
         and (
           v_res_kb_pid is null
           or res.product_id = v_res_kb_pid
           or (v_res_kb_pid = 1 and res.product_id = any (v_pub_ids))
         )
       order by res.id
    loop
      continue when coalesce(r.persons, 0) < 1 or r.persons > v_left_uses;
      continue when g.balance + 0.004 < round(r.persons * v_pkg_unit_price, 2);

      select coalesce(sum(oi.quantity), 0) into v_existing_qty
        from booking.order_items oi
       where oi.order_id = p_order_id
         and oi.kind = 'addon'
         and oi.parent_item_id = r.order_item_id
         and oi.addon_id = a.id;
      continue when v_existing_qty > 0;

      select case when pc.sale_kind = 'other' and pc.resource_class = 'resourced'
                  then case when p.category = 'event' then 'event' else 'resource' end
                  else r.mode end
        into v_mode
        from booking.product_config pc
        join kb.products p on p.id = pc.product_id
       where pc.product_id = r.product_id;
      v_mode := coalesce(v_mode, r.mode);

      continue when not (v_mode = any (a.applies_modes));
      v_lim := booking._addon_limit(a.max_per_person, r.persons);
      continue when r.persons > v_lim;

      perform booking._attach_addons(r.id, jsonb_build_array(jsonb_build_object('code', a.code, 'quantity', r.persons)));
      v_added := v_added || jsonb_build_array(jsonb_build_object(
        'code', a.code, 'name', a.name, 'name_en', a.name_en, 'quantity', r.persons
      ));
      insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
      values (auth.uid(), booking._jwt_role(), 'booking.orders', p_order_id::text, 'GIFT_CARD_AUTO_ADDON',
              null,
              jsonb_build_object('order_id', p_order_id, 'reservation_id', r.id, 'gift_card_id', g.id,
                                 'package', pk.code, 'addon_code', a.code, 'quantity', r.persons));
      exit;
    end loop;
  end loop;

  return v_added;
end $function$;

revoke all on function booking._gc_auto_attach_addons(bigint, bigint) from public, anon, authenticated;
grant execute on function booking._gc_auto_attach_addons(bigint, bigint) to service_role;

create or replace function booking._gc_redeem_rules(p_order_id bigint, p_card_id bigint)
 returns numeric
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  g booking.gift_cards;
  pk booking.gift_card_packages;
  it booking.order_items;
  v_pb jsonb;
  v_base numeric;
  v_amt numeric;
  v_iid bigint;
  v_persons int;
  v_used int;
  v_left_uses int;
  v_n int;
  v_unit numeric;
  v_cov numeric;
  v_card_amt numeric;
  -- booking_430: rajoittamattomat kind='product'-paketit (items-pohjainen kattavuus)
  v_pkg_persons int;
  v_normal_total numeric := 0;
  v_max_card_disc numeric;
  v_prev_disc numeric;
  v_rem_disc numeric;
  v_total_disc numeric := 0;
  v_prev_item_uses int;
  v_kb_pid bigint;
  v_pub_ids bigint[];
  v_cover_max numeric;
  v_unit_val numeric;
  v_prod_price numeric;
  v_prod_extra numeric;
  v_prod_inc int;
  v_addon_id bigint;
  v_addon_price numeric;
  el jsonb;
  rec record;
begin
  select * into g from booking.gift_cards where id = p_card_id;
  if g.package_code is null then return 0; end if;
  select * into pk from booking.gift_card_packages where code = g.package_code;
  if pk.code is null then return 0; end if;

  -- booking_430: rajoittamaton kind='product'-pakettilahjakortti (esim. xmas26_peat_mask_2, xmas26_saunarituaali_2).
  -- Kattaa paketin tuotteet ja lisäpalvelut henkilömäärän mukaan normaalihintaan asti (erikoisvuorossa
  -- asiakas maksaa vain normaalihinnan ylittävän erotuksen).
  if pk.redeem_product_ids is null and pk.redeem_weekdays is null then
    if pk.kind <> 'product' or pk.is_open or pk.redeem_covers_base
       or jsonb_typeof(pk.items) <> 'array' or jsonb_array_length(pk.items) = 0 then
      return 0;
    end if;

    v_pkg_persons := greatest(coalesce(g.persons, pk.persons, 1), 1);

    for el in select x from jsonb_array_elements(pk.items) x where jsonb_typeof(x) = 'object' loop
      if el ? 'kb_product_id' then
        select price, extra_person_price, included_persons
          into v_prod_price, v_prod_extra, v_prod_inc
          from kb.products where id = (el ->> 'kb_product_id')::bigint;
        if found and v_prod_price is not null then
          if el ->> 'price_type' = 'per_person' then
            v_normal_total := v_normal_total + v_pkg_persons * v_prod_price;
          elsif el ->> 'price_type' = 'base_plus_extra' then
            v_normal_total := v_normal_total + v_prod_price
              + greatest(v_pkg_persons - coalesce(v_prod_inc, nullif(el ->> 'included', '')::int, 1), 0)
              * coalesce(v_prod_extra, nullif(el ->> 'extra_price', '')::numeric, 0);
          else
            v_normal_total := v_normal_total + v_prod_price;
          end if;
        end if;
      elsif el ? 'addon_code' then
        select price_gross into v_addon_price from booking.addons where code = el ->> 'addon_code';
        if found and v_addon_price is not null then
          if el ->> 'price_type' = 'per_person' then
            v_normal_total := v_normal_total + v_pkg_persons * v_addon_price;
          else
            v_normal_total := v_normal_total + v_addon_price;
          end if;
        end if;
      end if;
    end loop;

    v_max_card_disc := round(greatest(v_normal_total - g.initial_amount, 0), 2);
    if v_max_card_disc <= 0.004 then return 0; end if;

    select coalesce(sum((x ->> 'amount')::numeric), 0) into v_prev_disc
      from booking.order_items oi
      join booking.orders ord on ord.id = oi.order_id
      cross join lateral jsonb_array_elements(coalesce(oi.price_breakdown -> 'gift_covers', '[]'::jsonb)) x
     where (x ->> 'gift_card_id')::bigint = g.id
       and ord.status in ('pending', 'confirmed', 'completed')
       and exists (
         select 1 from booking.payments p
          where p.order_id = ord.id and p.gift_card_id = g.id and p.status in ('paid', 'partially_refunded')
       );

    v_rem_disc := round(greatest(v_max_card_disc - v_prev_disc, 0), 2);
    if v_rem_disc <= 0.004 then return 0; end if;

    select coalesce(array_agg(id order by id), array[1]::bigint[]) into v_pub_ids
      from kb.products
     where slug in ('yleinensauna', 'miestensauna-2', 'naistensauna', 'hiljainen-sauna', 'turvetorstai');

    for el in select x from jsonb_array_elements(pk.items) x where jsonb_typeof(x) = 'object' loop
      exit when v_rem_disc <= 0.004;

      if el ? 'kb_product_id' and el ->> 'price_type' = 'per_person' then
        v_kb_pid := (el ->> 'kb_product_id')::bigint;
        v_unit_val := nullif(el ->> 'unit_price', '')::numeric;
        select price into v_cover_max from kb.products where id = v_kb_pid;
        continue when v_cover_max is null or v_unit_val is null or v_cover_max <= v_unit_val;

        select coalesce(sum((x ->> 'uses')::int), 0) into v_prev_item_uses
          from booking.order_items oi
          join booking.orders ord on ord.id = oi.order_id
          cross join lateral jsonb_array_elements(coalesce(oi.price_breakdown -> 'gift_covers', '[]'::jsonb)) x
         where (x ->> 'gift_card_id')::bigint = g.id
           and oi.kind = 'reservation'
           and (oi.product_id = v_kb_pid or (v_kb_pid = 1 and oi.product_id = any (v_pub_ids)))
           and ord.status in ('pending', 'confirmed', 'completed')
           and exists (
             select 1 from booking.payments p
              where p.order_id = ord.id and p.gift_card_id = g.id and p.status in ('paid', 'partially_refunded')
           );

        v_left_uses := greatest(v_pkg_persons - v_prev_item_uses, 0);
        continue when v_left_uses < 1;

        for rec in
          select oi.id, r.persons as res_persons
            from booking.order_items oi
            join booking.reservations r on r.order_item_id = oi.id and r.order_id = oi.order_id
           where oi.order_id = p_order_id
             and oi.kind = 'reservation'
             and oi.discount_code_id is null
             and r.status in ('pending', 'confirmed', 'completed')
             and (oi.product_id = v_kb_pid or (v_kb_pid = 1 and oi.product_id = any (v_pub_ids)))
           order by oi.id
           for update of oi
        loop
          exit when v_left_uses < 1 or v_rem_disc <= 0.004;
          select * into it from booking.order_items where id = rec.id;
          v_pb := coalesce(it.price_breakdown, '{}'::jsonb);
          v_persons := greatest(coalesce(rec.res_persons, nullif(v_pb ->> 'persons', '')::int, it.quantity, 1), 1);
          v_used := coalesce((select sum((x ->> 'uses')::int) from jsonb_array_elements(coalesce(v_pb -> 'gift_covers', '[]'::jsonb)) x), 0);
          v_n := least(greatest(v_persons - v_used, 0), v_left_uses);
          continue when v_n < 1;

          v_unit := case when coalesce(v_pb ->> 'unit_price', '') ~ '^\d+(\.\d+)?$' then (v_pb ->> 'unit_price')::numeric else it.line_total_gross / v_persons end;
          v_unit := least(v_unit, it.line_total_gross / v_persons);
          v_cov := least(v_unit, v_cover_max);
          v_amt := least(round(v_n * greatest(v_cov - v_unit_val, 0), 2), v_rem_disc);
          v_card_amt := round(v_n * least(v_cov, v_unit_val), 2);
          continue when v_amt <= 0;

          update booking.order_items
             set line_total_gross = line_total_gross - v_amt,
                 discount_amount = coalesce(discount_amount, 0) + v_amt,
                 price_breakdown = v_pb || jsonb_build_object('gift_covers',
                   coalesce(v_pb -> 'gift_covers', '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
                     'gift_card_id', g.id, 'package', pk.code, 'uses', v_n, 'unit', v_unit,
                     'cover_max', v_cover_max, 'unit_value', v_unit_val,
                     'amount', v_amt, 'card_amount', v_card_amt, 'at', now())))
           where id = it.id;

          update booking.orders set total_gross = total_gross - v_amt where id = p_order_id;

          insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
          values (auth.uid(), booking._jwt_role(), 'booking.order_items', it.id::text, 'GIFT_CARD_COVER',
                  jsonb_build_object('line_total_gross', it.line_total_gross, 'discount_amount', it.discount_amount),
                  jsonb_build_object('order_id', p_order_id, 'gift_card_id', g.id, 'package', pk.code, 'uses', v_n,
                                     'unit', v_unit, 'cover_max', v_cover_max, 'unit_value', v_unit_val,
                                     'amount', v_amt, 'card_amount', v_card_amt));

          v_total_disc := v_total_disc + v_amt;
          v_rem_disc := v_rem_disc - v_amt;
          v_left_uses := v_left_uses - v_n;
        end loop;

      elsif el ? 'addon_code' and el ->> 'price_type' = 'per_person' then
        select id, price_gross into v_addon_id, v_cover_max from booking.addons where code = el ->> 'addon_code';
        v_unit_val := nullif(el ->> 'unit_price', '')::numeric;
        continue when v_addon_id is null or v_cover_max is null or v_unit_val is null or v_cover_max <= v_unit_val;

        select coalesce(sum((x ->> 'uses')::int), 0) into v_prev_item_uses
          from booking.order_items oi
          join booking.orders ord on ord.id = oi.order_id
          cross join lateral jsonb_array_elements(coalesce(oi.price_breakdown -> 'gift_covers', '[]'::jsonb)) x
         where (x ->> 'gift_card_id')::bigint = g.id
           and oi.kind = 'addon'
           and oi.addon_id = v_addon_id
           and ord.status in ('pending', 'confirmed', 'completed')
           and exists (
             select 1 from booking.payments p
              where p.order_id = ord.id and p.gift_card_id = g.id and p.status in ('paid', 'partially_refunded')
           );

        v_left_uses := greatest(v_pkg_persons - v_prev_item_uses, 0);
        continue when v_left_uses < 1;

        for rec in
          select oi.id
            from booking.order_items oi
           where oi.order_id = p_order_id
             and oi.kind = 'addon'
             and oi.addon_id = v_addon_id
             and oi.discount_code_id is null
           order by oi.id
           for update of oi
        loop
          exit when v_left_uses < 1 or v_rem_disc <= 0.004;
          select * into it from booking.order_items where id = rec.id;
          v_pb := coalesce(it.price_breakdown, '{}'::jsonb);
          v_persons := greatest(coalesce(it.quantity, 1), 1);
          v_used := coalesce((select sum((x ->> 'uses')::int) from jsonb_array_elements(coalesce(v_pb -> 'gift_covers', '[]'::jsonb)) x), 0);
          v_n := least(greatest(v_persons - v_used, 0), v_left_uses);
          continue when v_n < 1;

          v_unit := least(coalesce(it.unit_price_gross, it.line_total_gross / v_persons), it.line_total_gross / v_persons);
          v_cov := least(v_unit, v_cover_max);
          v_amt := least(round(v_n * greatest(v_cov - v_unit_val, 0), 2), v_rem_disc);
          v_card_amt := round(v_n * least(v_cov, v_unit_val), 2);
          continue when v_amt <= 0;

          update booking.order_items
             set line_total_gross = line_total_gross - v_amt,
                 discount_amount = coalesce(discount_amount, 0) + v_amt,
                 price_breakdown = v_pb || jsonb_build_object('gift_covers',
                   coalesce(v_pb -> 'gift_covers', '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
                     'gift_card_id', g.id, 'package', pk.code, 'uses', v_n, 'unit', v_unit,
                     'cover_max', v_cover_max, 'unit_value', v_unit_val,
                     'amount', v_amt, 'card_amount', v_card_amt, 'at', now())))
           where id = it.id;

          update booking.orders set total_gross = total_gross - v_amt where id = p_order_id;

          insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
          values (auth.uid(), booking._jwt_role(), 'booking.order_items', it.id::text, 'GIFT_CARD_COVER',
                  jsonb_build_object('line_total_gross', it.line_total_gross, 'discount_amount', it.discount_amount),
                  jsonb_build_object('order_id', p_order_id, 'gift_card_id', g.id, 'package', pk.code, 'uses', v_n,
                                     'unit', v_unit, 'cover_max', v_cover_max, 'unit_value', v_unit_val,
                                     'amount', v_amt, 'card_amount', v_card_amt));

          v_total_disc := v_total_disc + v_amt;
          v_rem_disc := v_rem_disc - v_amt;
          v_left_uses := v_left_uses - v_n;
        end loop;
      end if;
    end loop;

    return v_total_disc;
  end if;

  -- Alkuperäinen booking_330–333 -logiikka rajatuille paketeille (bf_jalkiloylyt_mato, mv_yleiset_mato, xmas26_arkivuoro_2)
  select oi.id, r.persons into v_iid, v_persons
    from booking.order_items oi
    join booking.reservations r on r.order_item_id = oi.id and r.order_id = oi.order_id
   where oi.order_id = p_order_id and oi.kind = 'reservation'
     and r.status in ('pending', 'confirmed', 'completed')
     and (pk.redeem_product_ids is null or oi.product_id = any (pk.redeem_product_ids))
     and (pk.redeem_weekdays is null or extract(isodow from (r.starts_at at time zone booking._tz()))::int = any (pk.redeem_weekdays))
     and not booking._gc_date_excluded(pk.redeem_excluded_ranges, (r.starts_at at time zone booking._tz())::date)
   order by (coalesce(oi.price_breakdown, '{}'::jsonb) ? 'gift_cover'),
            (coalesce((select sum((x ->> 'uses')::int) from jsonb_array_elements(coalesce(oi.price_breakdown -> 'gift_covers', '[]'::jsonb)) x), 0) >= coalesce(r.persons, 0)),
            oi.id
   limit 1
   for update of oi;
  if v_iid is not null then select * into it from booking.order_items where id = v_iid; end if;
  if it.id is null then
    perform booking._err('gift_card_not_applicable', coalesce(nullif(btrim(pk.redeem_note), ''), 'Lahjakortti ei käy tähän varaukseen'));
  end if;
  if pk.redeem_unit_value is not null and pk.redeem_covers_base then
    if it.discount_code_id is not null then
      perform booking._err('gift_card_not_applicable', 'Tätä lahjakorttia ei voi käyttää yhdessä alennuskoodin kanssa');
    end if;
    v_pb := coalesce(it.price_breakdown, '{}'::jsonb);
    v_persons := greatest(coalesce(v_persons, nullif(v_pb ->> 'persons', '')::int, it.quantity, 1), 1);
    v_used := coalesce((select sum((x ->> 'uses')::int) from jsonb_array_elements(coalesce(v_pb -> 'gift_covers', '[]'::jsonb)) x), 0);
    v_left_uses := floor((g.balance + 0.004) / pk.redeem_unit_value)::int;
    if v_left_uses < 1 then perform booking._err('gift_card_empty', 'Kortin pääsyt on jo käytetty'); end if;
    v_n := least(greatest(v_persons - v_used, 0), v_left_uses);
    if v_n < 1 then perform booking._err('gift_card_not_applicable', 'Varauksen kaikki henkilöt on jo katettu lahjakortilla'); end if;
    v_unit := case when coalesce(v_pb ->> 'unit_price', '') ~ '^\d+(\.\d+)?$' then (v_pb ->> 'unit_price')::numeric else it.line_total_gross / v_persons end;
    v_unit := least(v_unit, it.line_total_gross / v_persons);
    v_cov := least(v_unit, coalesce(pk.redeem_cover_max, v_unit));
    v_card_amt := round(v_n * least(v_cov, pk.redeem_unit_value), 2);
    v_amt := round(v_n * greatest(v_cov - pk.redeem_unit_value, 0), 2);
    update booking.order_items
       set line_total_gross = line_total_gross - v_amt, discount_amount = coalesce(discount_amount, 0) + v_amt,
           price_breakdown = v_pb || jsonb_build_object('gift_covers', coalesce(v_pb -> 'gift_covers', '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
             'gift_card_id', g.id, 'package', pk.code, 'uses', v_n, 'unit', v_unit, 'cover_max', pk.redeem_cover_max, 'unit_value', pk.redeem_unit_value,
             'amount', v_amt, 'card_amount', v_card_amt, 'at', now())))
     where id = it.id;
    if v_amt > 0 then update booking.orders set total_gross = total_gross - v_amt where id = p_order_id; end if;
    insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
    values (auth.uid(), booking._jwt_role(), 'booking.order_items', it.id::text, 'GIFT_CARD_COVER',
            jsonb_build_object('line_total_gross', it.line_total_gross, 'discount_amount', it.discount_amount),
            jsonb_build_object('order_id', p_order_id, 'gift_card_id', g.id, 'package', pk.code, 'uses', v_n, 'unit', v_unit,
                               'cover_max', pk.redeem_cover_max, 'unit_value', pk.redeem_unit_value, 'amount', v_amt, 'card_amount', v_card_amt));
    return v_amt;
  end if;
  if not pk.redeem_covers_base or coalesce(it.price_breakdown, '{}'::jsonb) ? 'gift_cover' then return 0; end if;
  if it.discount_code_id is not null then
    perform booking._err('gift_card_not_applicable', 'Tätä lahjakorttia ei voi käyttää yhdessä alennuskoodin kanssa');
  end if;
  v_pb := coalesce(it.price_breakdown, '{}'::jsonb);
  v_base := case when v_pb ->> 'mode' = 'fixed_plus_extra' and coalesce(v_pb ->> 'base', '') ~ '^\d+(\.\d+)?$'
                 then (v_pb ->> 'base')::numeric - coalesce(nullif(v_pb #>> '{quiet,amount}', '')::numeric, 0)
                 else it.line_total_gross end;
  v_base := least(greatest(v_base, 0), coalesce(it.line_total_gross, 0));
  v_amt := round(greatest(least(v_base, coalesce(pk.redeem_cover_max, v_base)) - g.initial_amount, 0), 2);
  if v_amt <= 0 then return 0; end if;
  update booking.order_items
     set line_total_gross = line_total_gross - v_amt, discount_amount = coalesce(discount_amount, 0) + v_amt,
         price_breakdown = v_pb || jsonb_build_object('gift_cover', jsonb_build_object('gift_card_id', g.id, 'package', pk.code,
           'base', v_base, 'cover_max', pk.redeem_cover_max, 'card_value', g.initial_amount, 'amount', v_amt, 'at', now()))
   where id = it.id;
  update booking.orders set total_gross = total_gross - v_amt where id = p_order_id;
  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
  values (auth.uid(), booking._jwt_role(), 'booking.order_items', it.id::text, 'GIFT_CARD_COVER',
          jsonb_build_object('line_total_gross', it.line_total_gross, 'discount_amount', it.discount_amount),
          jsonb_build_object('order_id', p_order_id, 'gift_card_id', g.id, 'package', pk.code, 'base', v_base, 'cover_max', pk.redeem_cover_max, 'card_value', g.initial_amount, 'amount', v_amt));
  return v_amt;
end $function$;

create or replace function booking._gc_redeem(p_order_id bigint, p_card_id bigint, p_amount numeric, p_note text, p_public boolean default false)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare o booking.orders; g booking.gift_cards; v_unpaid numeric; v_amt numeric; v_id bigint; rc record; v_excl boolean; v_card booking.gift_cards; v_rest numeric; v_confirmed boolean := false;
        v_own boolean; v_ok numeric; v_left numeric; v_use numeric; ur record; v_cap numeric; v_added_addons jsonb := '[]'::jsonb;
begin
  if not booking._gc_flag('gift_cards.redeem_enabled') then perform booking._err('redeem_disabled', 'Lahjakorttien lunastus ei ole vielä käytössä'); end if;
  select * into o from booking.orders where id = p_order_id for update;
  if not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  if booking._order_invoice_locked(o.id) then perform booking._err('order_invoiced', 'Tilaus on laskutettu: rivejä ja maksuja ei voi muuttaa. Tee korjaus hyvityslaskulla.'); end if;
  if p_public and o.status = 'expired' then perform booking._err('order_expired', 'Varaus on vanhentunut – tee uusi varaus'); end if;
  if p_public and o.status = 'pending' and o.hold_kind = 'preliminary' then perform booking._err('order_preliminary', 'Alustava varaus: maksu pyydetään vahvistuksen jälkeen'); end if;
  if p_public and o.status = 'pending' and not exists (select 1 from booking.reservations x where x.order_id = o.id and x.status = 'pending' and x.hold_expires_at > now())
     and not booking._order_mp_inflight(o.id) then
    perform booking._err('order_expired', 'Varaus on vanhentunut – tee uusi varaus');
  end if;
  if o.external_source is not null or o.status not in ('pending', 'confirmed', 'completed') or (p_public and o.status = 'completed') then
    perform booking._err('order_not_editable', 'Tilaukselle ei voi kirjata maksua');
  end if;
  if exists (select 1 from booking.order_items oi where oi.order_id = o.id and oi.kind = 'gift_card') then
    perform booking._err('gift_card_not_allowed', 'Lahjakortilla ei voi ostaa lahjakorttia');
  end if;
  select * into g from booking.gift_cards where id = p_card_id for update;
  if not found then perform booking._err('gift_card_not_found', 'Korttia ei löydy'); end if;
  if g.source = 'johku' and not booking._gc_flag('gift_cards.johku_cards_redeemable') then
    perform booking._err('johku_cards_closed', 'Johku-lähtöisten korttien lunastus ei ole vielä käytössä (kortit lunastetaan toistaiseksi Johkussa)');
  end if;
  if g.status in ('cancelled', 'pending_payment', 'pending_verification', 'suspended') then perform booking._err('gift_card_inactive', 'Kortti ei ole käytettävissä'); end if;
  if g.status = 'expired' or (g.valid_to is not null and g.valid_to < booking._gc_today()) then perform booking._err('gift_card_expired', 'Kortin voimassaolo on päättynyt'); end if;
  if g.status = 'used' or g.balance <= 0 then perform booking._err('gift_card_empty', 'Kortin saldo on käytetty'); end if;
  if not g.balance_verified then perform booking._err('gift_card_inactive', 'Kortin saldoa ei ole vahvistettu'); end if;
  -- booking_430: liitetään puuttuva paketin lisäpalvelu (pending-tilaus) ja lasketaan paketin/rajausten kattavuus
  if g.package_code is not null then
    v_added_addons := booking._gc_auto_attach_addons(o.id, g.id);
    perform booking._gc_redeem_rules(o.id, g.id);
    select * into o from booking.orders where id = o.id;
  end if;
  v_unpaid := case when o.status = 'pending' then greatest(o.total_gross - (booking._order_balance(o.id) ->> 'net_paid')::numeric, 0) else (booking._order_balance(o.id) ->> 'unpaid')::numeric end;
  if v_unpaid <= 0 then perform booking._err('nothing_to_pay', 'Tilauksella ei ole maksettavaa'); end if;
  v_cap := case when g.package_code is not null then booking._gc_redeem_cap(o.id, g.id) end;
  v_amt := coalesce(p_amount, least(g.balance, v_unpaid, coalesce(v_cap, g.balance)));
  if v_cap is not null and v_amt > v_cap + 0.004 then
    perform booking._err('amount_exceeds_unpaid', format('Kortilla voi maksaa tästä varauksesta enintään %s €', v_cap));
  end if;
  if v_amt is null or v_amt <= 0 or v_amt <> round(v_amt, 2) then perform booking._err('invalid_amount', 'Virheellinen summa'); end if;
  if v_amt > g.balance + 0.004 then perform booking._err('insufficient_balance', format('Kortin saldo on %s €', g.balance)); end if;
  if v_amt > v_unpaid + 0.004 then perform booking._err('amount_exceeds_unpaid', format('Summa ylittää maksamattoman osuuden (%s €)', v_unpaid)); end if;
  v_own := g.source is distinct from 'johku' and g.accounting_origin is distinct from 'johku';
  if v_own and not g.complimentary then
    select coalesce(sum(u.remaining) filter (where u.remaining > 0.004), 0)
      into v_ok from booking._order_uncovered(o.id, false) u;
    if v_amt > v_ok + 0.004 then
      perform booking._err('amount_exceeds_unpaid', 'Summa ylittää tuotteiden maksamattoman osuuden');
    end if;
  end if;
  update booking.payments set status = 'cancelled', note = concat_ws(' | ', note, 'korvattu lahjakorttimaksulla')
   where order_id = o.id and status = 'pending' and external_source is null
     and ((provider = 'manual' and not exists (select 1 from booking.payment_lines pl where pl.payment_id = payments.id)) or provider <> 'manual');
  insert into booking.payments(order_id, method, provider, status, amount, gift_card_id, note, created_by)
  values (o.id, 'gift_card', 'manual', 'pending', v_amt, g.id, nullif(concat_ws(' | ', 'Lahjakortti …' || right(g.code, 4), p_note), ''), auth.uid()) returning id into v_id;
  if v_own then
    v_left := v_amt;
    if abs(v_ok - v_amt) < 0.005 then
      insert into booking.payment_lines(payment_id, order_item_id, description, kind, quantity, amount_gross, vat_rate)
      select v_id, u.item_id, u.description, u.kind, u.quantity, u.remaining, u.vat_rate
        from booking._order_uncovered(o.id, false) u
       where u.remaining > 0.004;
    else
      for ur in select * from booking._order_uncovered(o.id, false) u where u.remaining > 0.004 loop
        exit when v_left <= 0.004;
        v_use := least(ur.remaining, v_left);
        insert into booking.payment_lines(payment_id, order_item_id, description, kind, quantity, amount_gross, vat_rate)
        values (v_id, ur.item_id, ur.description, ur.kind, case when v_use = ur.remaining then ur.quantity else 1 end, v_use, ur.vat_rate);
        v_left := v_left - v_use;
      end loop;
    end if;
  else
    perform booking._alloc_payment_lines(v_id);
  end if;
  update booking.payments set status = 'paid', paid_at = now() where id = v_id;
  perform booking._gc_apply(g.id, -v_amt, 'redemption', o.id, v_id, p_note);
  select * into v_card from booking.gift_cards where id = g.id;
  if v_card.single_order and v_card.balance > 0 then
    perform booking._gc_apply(g.id, -v_card.balance, 'single_order_forfeit', o.id, v_id, 'Kertakäyttökortti: jäännös ei käytettävissä');
    select * into v_card from booking.gift_cards where id = g.id;
  end if;
  perform booking._sync_placeholder(o.id);
  perform booking._refresh_order_payment(o.id);
  v_rest := greatest(o.total_gross - (booking._order_balance(o.id) ->> 'net_paid')::numeric, 0);
  if o.status = 'pending' and v_rest <= 0.004 then
    update booking.reservations set status = 'confirmed', hold_expires_at = null where order_id = o.id and status = 'pending';
    update booking.orders set status = 'confirmed', confirmed_at = coalesce(confirmed_at, now()) where id = o.id and status = 'pending';
    v_confirmed := true;
  end if;
  v_excl := booking._acct_excluded(o.id, v_id);
  select receipt_no, id into rc from booking.receipts where payment_id = v_id and kind = 'receipt';
  return jsonb_build_object('ok', true, 'payment_id', v_id, 'amount', v_amt, 'order_id', o.id, 'balance', booking._order_balance(o.id),
    'gift_card', jsonb_build_object('id', v_card.id, 'code_last4', right(v_card.code, 4), 'balance', v_card.balance, 'status', v_card.status, 'valid_to', v_card.valid_to),
    'receipt_id', rc.id, 'receipt_no', rc.receipt_no, 'accounted', not v_excl,
    'confirmed', v_confirmed, 'remaining', v_rest, 'order_status', (select status from booking.orders where id = o.id),
    'added_addons', v_added_addons);
end $function$;

create or replace function booking.public_apply_gift_card(p_token uuid, p_code text, p_amount numeric default null::numeric)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare o booking.orders; g booking.gift_cards; v_norm text := booking.gift_code_norm(p_code); v_res jsonb; v_detail text; v_msg text; v_pc bigint;
begin
  if booking._gc_rl_blocked() then
    return jsonb_build_object('ok', false, 'code', 'rate_limited', 'message', 'Liian monta yritystä, yritä hetken kuluttua uudelleen');
  end if;
  select * into o from booking.orders where public_token = p_token;
  if not found then
    perform booking._gc_log('invalid');
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Tilausta ei löydy');
  end if;
  if not exists (select 1 from booking.gift_cards x where x.code = v_norm) and booking._pvc_enabled() then
    select pc.id into v_pc from booking.partner_voucher_credits pc where pc.code = v_norm and pc.status <> 'cancelled';
    if v_pc is not null then
      begin
        v_res := booking._pvc_redeem(o.id, v_pc, p_amount, 'Verkkokauppa', true, 'customer');
      exception when sqlstate 'BK001' then
        get stacked diagnostics v_detail = pg_exception_detail, v_msg = message_text;
        perform booking._gc_log('ok');
        return jsonb_build_object('ok', false, 'code', coalesce(v_detail, 'error'), 'message', v_msg);
      end;
      perform booking._gc_log('ok');
      return jsonb_build_object('ok', true, 'amount', v_res -> 'amount', 'balance', v_res -> 'balance', 'gift_card', v_res -> 'gift_card', 'payment_id', v_res -> 'payment_id',
        'order_confirmed', v_res -> 'confirmed', 'remaining', v_res -> 'remaining', 'partner_credit', true) || booking._checkout_state_json(o.id);
    end if;
  end if;
  select * into g from booking.gift_cards where code = v_norm and v_norm ~ '^[A-Z0-9]{12}$';
  if not found or g.status in ('cancelled', 'pending_payment') then
    perform booking._gc_log('invalid');
    return jsonb_build_object('ok', false, 'code', 'invalid_code', 'message', 'Koodia ei löydy tai se ei ole käytettävissä');
  end if;
  begin
    v_res := booking._gc_redeem(o.id, g.id, p_amount, 'Verkkokauppa', true);
  exception when sqlstate 'BK001' then
    get stacked diagnostics v_detail = pg_exception_detail, v_msg = message_text;
    perform booking._gc_log('ok');
    return jsonb_build_object('ok', false, 'code', coalesce(v_detail, 'error'), 'message', v_msg);
  end;
  perform booking._gc_log('ok');
  return jsonb_build_object('ok', true, 'amount', v_res -> 'amount', 'balance', v_res -> 'balance', 'gift_card', (v_res -> 'gift_card') - 'id', 'payment_id', v_res -> 'payment_id',
    'order_confirmed', v_res -> 'confirmed', 'remaining', v_res -> 'remaining',
    'added_addons', coalesce(v_res -> 'added_addons', '[]'::jsonb)) || booking._checkout_state_json(o.id);
end $function$;
