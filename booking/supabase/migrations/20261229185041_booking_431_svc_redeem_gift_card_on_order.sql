-- booking_431: Asiakaspalvelun svc-toiminto pakettikortin jäljellä olevan saldon lunastukseen olemassa olevalle tilaukselle
-- ja paketin puuttuvien lisäpalveluiden lisäämiseen vahvistettuun varaukseen.
--
-- Tausta: booking_430 korjasi pakettilahjakorttien lunastuksen kassalla (pending-tilaus). Vanhat vahvistetut tilaukset,
-- joista paketin lisäpalvelut puuttuvat, tarvitsevat Asiakaspalvelulle toiminnon, joka
--  1) lisää puuttuvat paketin per_person-lisäpalvelut (booking_430:n _gc_auto_attach_addons-säännöt, mutta myös vahvistetulle varaukselle;
--     kortin jäljellä oleva saldo riittää, koska osa kortista on jo käytetty tähän tilaukseen),
--  2) lunastaa kortin jäljellä olevan saldon hallinnan polulla booking.admin_redeem_gift_card -> booking._gc_redeem
--     (paketin kattavuus _gc_redeem_rules, maksun kohdistus, kuitti/tiedoksi-kuitti ja kirjanpito kuten hallinnassa),
--  3) tekee oletuksena vain esikatselun (p_dry_run = true): muutokset tehdään alitransaktiossa ja perutaan,
--  4) on idempotentti: toinen ajo ei lisää rivejä eikä lunasta uudelleen.
-- Hallinnan oikeus saadaan svc-kontekstilla (booking._svc_ctx_begin), kuten booking.svc_set_reservation_addons tekee.
-- booking.skip_cron asetetaan päälle kutsun ajaksi, jotta kalenterin täsmäytystä ei käynnistetä heti (pg_net-kutsu ei perudy esikatselussa).

create or replace function booking.svc_redeem_gift_card_on_order(
  p_order_no bigint,
  p_code text,
  p_note text,
  p_actor text,
  p_dry_run boolean default true,
  p_add_package_addons boolean default false
) returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_actor text;
  v_dry boolean := coalesce(p_dry_run, true);
  v_add boolean := coalesce(p_add_package_addons, false);
  v_norm text := booking.gift_code_norm(p_code);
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
  v_existing_qty int;
  v_mode text;
  v_lim int;
  v_used_here boolean;
  v_added jsonb := '[]'::jsonb;
  v_skipped jsonb := '[]'::jsonb;
  v_missing_before jsonb := '[]'::jsonb;
  v_before jsonb;
  v_after jsonb;
  v_redeem jsonb;
  v_redeem_amount numeric := 0;
  v_discount numeric := 0;
  v_total_before numeric;
  v_changed boolean := false;
  v_out jsonb;
  v_code text;
  v_msg text;
  v_skip_cron text := current_setting('booking.skip_cron', true);
begin
  v_actor := booking._svc_bot_args(p_note, p_actor);
  if p_order_no is null then perform booking._err('invalid_param', 'Anna tilausnumero (p_order_no)'); end if;
  if v_norm is null or v_norm !~ '^[A-Z0-9]{12}$' then perform booking._err('gift_card_not_found', 'Koodia ei löydy (12 merkkiä, viivat valinnaisia)'); end if;

  select * into o from booking.orders where order_no = p_order_no for update;
  if not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  select * into g from booking.gift_cards where code = v_norm for update;
  if not found then perform booking._err('gift_card_not_found', 'Korttia ei löydy'); end if;
  if g.source is distinct from 'native' or g.issuer is distinct from 'own' then
    perform booking._err('card_out_of_scope', 'Vain oman järjestelmän myymät lahjakortit');
  end if;
  if g.package_code is null then perform booking._err('not_package_card', 'Kortti ei ole pakettilahjakortti'); end if;
  select * into pk from booking.gift_card_packages where code = g.package_code;

  -- Kortin pitää olla jo käytetty tähän tilaukseen (korjattava vanha lunastus).
  select exists (select 1 from booking.payments p where p.order_id = o.id and p.gift_card_id = g.id and p.status in ('paid', 'partially_refunded'))
    into v_used_here;
  if not v_used_here then
    perform booking._err('card_not_used_on_order', 'Korttia ei ole käytetty tähän tilaukseen');
  end if;

  perform set_config('booking.skip_cron', 'on', true);
  perform booking._svc_ctx_begin();

  begin
    v_total_before := o.total_gross;
    v_before := jsonb_build_object(
      'order_status', o.status, 'payment_status', o.payment_status, 'total', o.total_gross,
      'balance', booking._order_balance(o.id),
      'card_balance', g.balance, 'card_status', g.status,
      'items', (select coalesce(jsonb_agg(jsonb_build_object('kind', oi.kind, 'name', oi.product_name, 'quantity', oi.quantity,
                                                            'line_total', oi.line_total_gross, 'discount', oi.discount_amount) order by oi.id), '[]'::jsonb)
                  from booking.order_items oi where oi.order_id = o.id));

    -- Puuttuvat paketin lisäpalvelut ennen muutosta (tiedoksi myös kun p_add_package_addons = false)
    if pk.code is not null and pk.kind = 'product' and not pk.is_open and not pk.redeem_covers_base
       and pk.redeem_product_ids is null and pk.redeem_weekdays is null and jsonb_typeof(pk.items) = 'array' then
      v_pkg_persons := greatest(coalesce(g.persons, pk.persons, 1), 1);
      select (x ->> 'kb_product_id')::bigint into v_res_kb_pid
        from jsonb_array_elements(pk.items) x
       where jsonb_typeof(x) = 'object' and x ? 'kb_product_id'
       limit 1;
      if v_res_kb_pid = 1 then
        select coalesce(array_agg(id order by id), array[1]::bigint[]) into v_pub_ids
          from kb.products
         where slug in ('yleinensauna', 'miestensauna-2', 'naistensauna', 'hiljainen-sauna', 'turvetorstai');
      end if;

      for el in
        select x from jsonb_array_elements(pk.items) x
         where jsonb_typeof(x) = 'object' and x ? 'addon_code' and x ->> 'price_type' = 'per_person'
      loop
        select * into a from booking.addons where code = el ->> 'addon_code' and active;
        continue when not found;
        for r in
          select res.id, res.order_item_id, res.product_id, res.persons, res.mode, res.status
            from booking.reservations res
           where res.order_id = o.id
             and res.status in ('pending', 'confirmed')
             and (v_res_kb_pid is null or res.product_id = v_res_kb_pid or (v_res_kb_pid = 1 and res.product_id = any (v_pub_ids)))
           order by res.id
        loop
          select coalesce(sum(oi.quantity), 0) into v_existing_qty
            from booking.order_items oi
           where oi.order_id = o.id and oi.kind = 'addon' and oi.parent_item_id = r.order_item_id and oi.addon_id = a.id;
          if v_existing_qty = 0 then
            v_missing_before := v_missing_before || jsonb_build_array(jsonb_build_object(
              'code', a.code, 'name', a.name, 'reservation_persons', r.persons, 'package_persons', v_pkg_persons));
          end if;
        end loop;
      end loop;
    end if;

    -- 1) Lisää puuttuvat paketin lisäpalvelut (booking_430:n säännöt, vahvistettu varaus sallittu)
    if v_add and jsonb_array_length(v_missing_before) > 0 then
      if o.status not in ('pending', 'confirmed') then
        v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('reason', 'order_status', 'order_status', o.status));
      elsif g.balance <= 0 then
        v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('reason', 'card_empty'));
      else
        -- Kortin aiemmat käytöt muissa tilauksissa (gift_covers), kuten _gc_auto_attach_addons
        select coalesce(sum((x ->> 'uses')::int), 0) into v_prev_uses
          from booking.order_items oi
          join booking.orders ord on ord.id = oi.order_id
          cross join lateral jsonb_array_elements(coalesce(oi.price_breakdown -> 'gift_covers', '[]'::jsonb)) x
         where (x ->> 'gift_card_id')::bigint = g.id
           and ord.id <> o.id
           and oi.kind = 'reservation'
           and ord.status in ('pending', 'confirmed', 'completed')
           and exists (select 1 from booking.payments p where p.order_id = ord.id and p.gift_card_id = g.id and p.status in ('paid', 'partially_refunded'));
        v_left_uses := greatest(v_pkg_persons - v_prev_uses, 0);

        for el in
          select x from jsonb_array_elements(pk.items) x
           where jsonb_typeof(x) = 'object' and x ? 'addon_code' and x ->> 'price_type' = 'per_person'
        loop
          select * into a from booking.addons where code = el ->> 'addon_code' and active;
          continue when not found;
          for r in
            select res.id, res.order_item_id, res.product_id, res.persons, res.mode, res.status
              from booking.reservations res
             where res.order_id = o.id
               and res.status in ('pending', 'confirmed')
               and (v_res_kb_pid is null or res.product_id = v_res_kb_pid or (v_res_kb_pid = 1 and res.product_id = any (v_pub_ids)))
             order by res.id
          loop
            select coalesce(sum(oi.quantity), 0) into v_existing_qty
              from booking.order_items oi
             where oi.order_id = o.id and oi.kind = 'addon' and oi.parent_item_id = r.order_item_id and oi.addon_id = a.id;
            continue when v_existing_qty > 0;
            if coalesce(r.persons, 0) < 1 or r.persons > v_left_uses then
              v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('reason', 'persons_exceed_package', 'code', a.code,
                             'reservation_persons', r.persons, 'package_persons_left', v_left_uses));
              continue;
            end if;
            select case when pc.sale_kind = 'other' and pc.resource_class = 'resourced'
                        then case when p.category = 'event' then 'event' else 'resource' end
                        else r.mode end
              into v_mode
              from booking.product_config pc
              join kb.products p on p.id = pc.product_id
             where pc.product_id = r.product_id;
            v_mode := coalesce(v_mode, r.mode);
            if not (v_mode = any (a.applies_modes)) then
              v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('reason', 'addon_not_allowed', 'code', a.code));
              continue;
            end if;
            v_lim := booking._addon_limit(a.max_per_person, r.persons);
            if r.persons > v_lim then
              v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('reason', 'addon_limit', 'code', a.code));
              continue;
            end if;

            perform booking._attach_addons(r.id, jsonb_build_array(jsonb_build_object('code', a.code, 'quantity', r.persons)));
            v_added := v_added || jsonb_build_array(jsonb_build_object('code', a.code, 'name', a.name, 'quantity', r.persons));
            insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
            values (auth.uid(), 'bot', 'booking.orders', o.id::text, 'GIFT_CARD_AUTO_ADDON', null,
                    jsonb_build_object('order_id', o.id, 'order_no', o.order_no, 'reservation_id', r.id, 'gift_card_id', g.id,
                                       'package', pk.code, 'addon_code', a.code, 'quantity', r.persons, 'via', 'svc_redeem_gift_card_on_order', 'by', v_actor));
            exit;
          end loop;
        end loop;
      end if;
    end if;

    perform booking._refresh_order_payment(o.id);
    select * into o from booking.orders where id = o.id;
    select * into g from booking.gift_cards where id = g.id;

    -- 2) Lunasta kortin jäljellä oleva saldo hallinnan polulla, jos tilauksella on maksettavaa
    if g.balance > 0 and (booking._order_balance(o.id) ->> 'unpaid')::numeric > 0.004 then
      v_redeem := booking.admin_redeem_gift_card(o.id, g.code, null, left('Asiakaspalvelu: ' || btrim(p_note), 400));
      v_redeem_amount := coalesce((v_redeem ->> 'amount')::numeric, 0);
    end if;

    select * into o from booking.orders where id = o.id;
    select * into g from booking.gift_cards where id = g.id;
    select coalesce(sum(oi.discount_amount), 0) into v_discount from booking.order_items oi where oi.order_id = o.id;
    v_after := jsonb_build_object(
      'order_status', o.status, 'payment_status', o.payment_status, 'total', o.total_gross,
      'balance', booking._order_balance(o.id),
      'card_balance', g.balance, 'card_status', g.status,
      'items', (select coalesce(jsonb_agg(jsonb_build_object('kind', oi.kind, 'name', oi.product_name, 'quantity', oi.quantity,
                                                            'line_total', oi.line_total_gross, 'discount', oi.discount_amount) order by oi.id), '[]'::jsonb)
                  from booking.order_items oi where oi.order_id = o.id));
    v_changed := jsonb_array_length(v_added) > 0 or v_redeem_amount > 0;

    v_out := jsonb_build_object(
      'ok', true,
      'order_no', o.order_no,
      'card_code_last4', right(g.code, 4),
      'package', pk.code,
      'added_addons', v_added,
      'missing_package_addons_before', v_missing_before,
      'skipped', v_skipped,
      'package_discount', round(greatest(v_total_before + coalesce((select sum((x ->> 'quantity')::int * a2.price_gross)
                                                                   from jsonb_array_elements(v_added) x
                                                                   join booking.addons a2 on a2.code = x ->> 'code'), 0) - o.total_gross, 0), 2),
      'card_covered_amount', v_redeem_amount,
      'customer_extra', (booking._order_balance(o.id) ->> 'unpaid')::numeric,
      'card_balance_after', g.balance,
      'changed', v_changed,
      'receipt_no', v_redeem ->> 'receipt_no',
      'before', v_before,
      'after', v_after);

    if v_dry then
      raise exception using errcode = 'BKDRY', message = 'dry run';
    end if;
  exception
    when sqlstate 'BKDRY' then
      null; -- alitransaktio peruttu: mikään muutos ei jää voimaan
    when sqlstate 'BK001' then
      get stacked diagnostics v_code = pg_exception_detail, v_msg = message_text;
      perform booking._svc_ctx_end();
      perform set_config('booking.skip_cron', coalesce(v_skip_cron, ''), true);
      return jsonb_build_object('ok', false, 'dry_run', v_dry, 'order_no', p_order_no, 'error_code', v_code, 'message', v_msg);
  end;

  perform booking._svc_ctx_end();
  perform set_config('booking.skip_cron', coalesce(v_skip_cron, ''), true);

  if not v_dry and v_changed then
    perform booking._svc_bot_note(o.id, v_actor, 'pakettikortin ' || right(g.code, 4) || ' korjaus: lisätty '
      || coalesce((select string_agg((x ->> 'quantity') || ' × ' || (x ->> 'name'), ', ') from jsonb_array_elements(v_added) x), 'ei lisäpalveluita')
      || ', kortista lunastettu ' || v_redeem_amount || ' €, asiakkaan lisämaksu ' || (v_out ->> 'customer_extra') || ' €, kortin saldo '
      || g.balance || ' €. Syy: ' || btrim(p_note));
    perform booking._svc_bot_audit('SVC_REDEEM_GIFT_CARD_ON_ORDER', 'orders', o.id::text, v_before,
      v_out || jsonb_build_object('by', v_actor, 'note', btrim(p_note)));
  end if;

  return v_out || jsonb_build_object('dry_run', v_dry, 'idempotent', not v_changed);
end
$function$;

revoke all on function booking.svc_redeem_gift_card_on_order(bigint, text, text, text, boolean, boolean) from public, anon, authenticated;
grant execute on function booking.svc_redeem_gift_card_on_order(bigint, text, text, text, boolean, boolean) to service_role;

comment on function booking.svc_redeem_gift_card_on_order(bigint, text, text, text, boolean, boolean) is
'booking_431: Asiakaspalvelu. Lisää tarvittaessa pakettikortin puuttuvat per_person-lisäpalvelut tilaukseen ja lunastaa kortin jäljellä olevan saldon hallinnan polulla (admin_redeem_gift_card). Oletus esikatselu (p_dry_run = true). Idempotentti. Vain service_role.';
