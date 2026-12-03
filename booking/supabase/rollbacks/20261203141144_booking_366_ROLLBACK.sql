-- Rollback booking_366_product_duration_buffer_variants. Palauttaa admin_update_product_config- ja admin_update_price_variant-funktiot
-- booking_366:ta edeltäneeseen sisältöön (sama kuin DEV/PROD ennen 366:ta) ja poistaa uudet RPC:t sekä apufunktiot.
-- Jo tallennetut puskurit (product_config.buffer_after_min), kestot ja hintavariantit (myös uudet rivit) jäävät ennalleen.
set local lock_timeout = '5s';
drop function if exists booking.admin_price_variants_list(bigint);
drop function if exists booking.admin_create_price_variant(bigint, jsonb);
CREATE OR REPLACE FUNCTION booking.admin_update_price_variant(p_variant_id bigint, p_patch jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  allowed text[] := array['label','price','notes','active','included_persons','extra_person_price'];
  k text; o kb.product_price_variants; n kb.product_price_variants; v_price numeric;
begin
  perform booking._require_permission('catalog.edit');
  select * into o from kb.product_price_variants where id = p_variant_id;
  if not found then perform booking._err('not_found', 'Hintavarianttia ei löydy'); end if;
  for k in select jsonb_object_keys(p_patch) loop
    if not (k = any (allowed)) then perform booking._err('unknown_field', 'Kenttää ei saa muokata: ' || k); end if;
  end loop;
  if p_patch ? 'price' then
    v_price := (p_patch ->> 'price')::numeric;
    if v_price is null or v_price < 0 or v_price > 100000 then perform booking._err('invalid_price', 'Virheellinen hinta'); end if;
  end if;
  update kb.product_price_variants set
    label = case when p_patch ? 'label' then btrim(p_patch ->> 'label') else label end,
    price = case when p_patch ? 'price' then v_price else price end,
    notes = case when p_patch ? 'notes' then nullif(p_patch ->> 'notes', '') else notes end,
    active = case when p_patch ? 'active' then (p_patch ->> 'active')::boolean else active end,
    included_persons = case when p_patch ? 'included_persons' then (p_patch ->> 'included_persons')::int else included_persons end,
    extra_person_price = case when p_patch ? 'extra_person_price' then (p_patch ->> 'extra_person_price')::numeric else extra_person_price end,
    updated_at = now()
   where id = p_variant_id returning * into n;
  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
  values (auth.uid(), booking._jwt_role(), 'kb.product_price_variants', p_variant_id::text, 'ADMIN_UPDATE', to_jsonb(o), to_jsonb(n));
  insert into kb.change_log(table_name, row_id, action, actor, old_data, new_data)
  values ('product_price_variants', p_variant_id, 'update', 'booking-admin:' || coalesce(auth.uid()::text, 'unknown'), to_jsonb(o), to_jsonb(n));
  return jsonb_build_object('ok', true, 'id', n.id);
end $function$;
revoke all on function booking.admin_update_price_variant(bigint, jsonb) from public, anon;
grant execute on function booking.admin_update_price_variant(bigint, jsonb) to authenticated, service_role;
drop function if exists booking.admin_update_product_config(bigint, jsonb);
alter function booking.admin_update_product_config_base_366(bigint, jsonb) rename to admin_update_product_config;
comment on function booking.admin_update_product_config(bigint, jsonb) is null;
revoke all on function booking.admin_update_product_config(bigint, jsonb) from public, anon;
grant execute on function booking.admin_update_product_config(bigint, jsonb) to authenticated, service_role;
drop function if exists booking._pv_int(jsonb, text, integer, integer);
drop function if exists booking._pv_money(jsonb, text, numeric);
drop function if exists booking._pv_date(jsonb, text);
drop function if exists booking._pv_time(jsonb, text);
drop function if exists booking._pv_weekdays(jsonb);
drop function if exists booking._pv_text(jsonb, text, integer);
