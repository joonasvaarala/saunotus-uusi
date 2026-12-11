-- booking_399_svc_apply_discount_close_claim
-- Uusi svc-toiminto: olemassa olevalle maksamattomalle tilaukselle yhdellä atomisella kutsulla
--   1) suljetaan virheellinen kumppanilahjakorttipyyntö (voucher_claims -> cancelled) ja sen hälytys (notifications_outbox -> resolved),
--      ILMAN kumppanimaksukirjausta,
--   2) asetetaan uusi hinta (valinnainen, sama logiikka kuin svc_set_order_price),
--   3) liitetään ja kulutetaan alennuskoodi (sama ydin kuin verkkokaupassa: _apply_discount_core; used_count + 1),
--   4) tilaus merkitään maksetuksi, jos loppusumma on 0 € (booking_217: 100 % alennus ei kirjaa 0 €:n maksua).
-- p_preview = true (oletus): ajaa koko toiminnon aliliiketoimessa ja perääntyy, joten esikatselu on täsmälleen sama laskenta kuin oikea ajo.
-- Ei asiakasviestiä, ei maksukirjausta.
CREATE OR REPLACE FUNCTION booking.svc_apply_discount_close_claim(
  p_order_no bigint,
  p_note text,
  p_actor text,
  p_discount_code text DEFAULT NULL,
  p_new_price numeric DEFAULT NULL,
  p_claim_id bigint DEFAULT NULL,
  p_requested_by text DEFAULT NULL,
  p_item_id bigint DEFAULT NULL,
  p_preview boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor text;
  v_note text;
  v_req text;
  v_preview boolean := coalesce(p_preview, true);
  v_code text := nullif(booking._norm_code(p_discount_code), '');
  o booking.orders;
  c booking.voucher_claims;
  d booking.discount_codes;
  v_claim_ids bigint[];
  v_claim_from text;
  v_open_ids jsonb := '[]'::jsonb;
  v_open_n int := 0;
  v_resolved_n int := 0;
  v_claim_found boolean := false;
  v_total0 numeric;
  v_ps0 text;
  v_used0 int;
  v_price jsonb;
  v_disc jsonb;
  v_disc_amount numeric := 0;
  v_cancelled bigint[];
  v_mail0 bigint;
  v_mail1 bigint;
  v_pay0 bigint;
  v_pay1 bigint;
  v_out jsonb;
begin
  v_actor := booking._svc_bot_args(p_note, p_actor);
  v_note := btrim(p_note);
  v_req := coalesce(nullif(btrim(coalesce(p_requested_by, '')), ''), v_actor);
  if char_length(v_note) > 900 or char_length(v_req) > 200 then
    perform booking._err('invalid_note', 'Muistiinpano enintään 900 ja pyytäjä 200 merkkiä');
  end if;
  if p_order_no is null then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  if p_new_price is not null and (p_new_price < 0 or p_new_price > 10000 or p_new_price <> round(p_new_price, 2)) then
    perform booking._err('invalid_amount', 'Uuden hinnan pitää olla 0–10000 € (enintään 2 desimaalia)');
  end if;
  if v_code is not null and char_length(v_code) > 40 then
    perform booking._err('invalid_code', booking._code_msg('invalid_code'));
  end if;

  begin  -- aliliiketoimi: esikatselu perääntyy tähän (BK002), virheet (BK001) etenevät kutsujalle
    -- 1. lukitukset: tilaus ensin, sitten pyynnöt, sitten alennuskoodi
    select * into o from booking.orders where order_no = p_order_no for update;
    if not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;

    if v_code is not null then
      select * into d from booking.discount_codes where code = v_code for update;
      if not found then perform booking._err('invalid_code', booking._code_msg('invalid_code')); end if;
      if coalesce(d.is_annual_card_code, false) or exists (select 1 from booking.annual_cards a where a.code = v_code) then
        perform booking._err('annual_code_not_supported', 'Vuosikorttikoodia ei liitetä tällä toiminnolla');
      end if;
    end if;

    perform 1 from booking.voucher_claims vc where vc.order_id = o.id order by vc.id for update;

    if p_claim_id is not null then
      select * into c from booking.voucher_claims where id = p_claim_id;
      if not found or c.order_id <> o.id then
        perform booking._err('not_found', 'Lunastuspyyntöä ei löydy tältä tilaukselta');
      end if;
      if c.status not in ('open', 'processing', 'problem', 'cancelled') then
        perform booking._err('invalid_state', 'Pyyntöä ei voi sulkea (tila ' || c.status || ')');
      end if;
      v_claim_found := true;
    end if;
    select array_agg(vc.id order by vc.id) into v_claim_ids
      from booking.voucher_claims vc
     where vc.order_id = o.id and vc.status in ('open', 'processing', 'problem') and vc.id is distinct from p_claim_id;
    if p_claim_id is not null and v_claim_ids is not null then
      perform booking._err('other_claims_open', 'Tilauksella on muita avoimia kumppanilahjakorttipyyntöjä (' || array_to_string(v_claim_ids, ', ') || '); sulje ne ensin tai jätä p_claim_id pois');
    end if;
    if p_claim_id is null and v_claim_ids is not null then
      if array_length(v_claim_ids, 1) > 1 then
        perform booking._err('claim_required', 'Tilauksella on useita avoimia kumppanilahjakorttipyyntöjä (' || array_to_string(v_claim_ids, ', ') || '); anna p_claim_id');
      end if;
      select * into c from booking.voucher_claims where id = v_claim_ids[1];
      v_claim_found := true;
    end if;
    if exists (select 1 from booking.voucher_claims vc where vc.order_id = o.id and vc.status = 'redeemed')
       or exists (select 1 from booking.vc_difference_payments x where x.order_id = o.id) then
      perform booking._err('voucher_order', 'Tilauksella on lunastettu kumppanilahjakortti; toimintoa ei voi käyttää');
    end if;

    -- idempotenssi: sama koodi on jo liitetty eikä avoimia pyyntöjä ole
    if v_code is not null and o.discount_code_id = d.id and not (v_claim_found and c.status <> 'cancelled') then
      return jsonb_build_object('ok', true, 'already', true, 'preview', v_preview, 'order_no', o.order_no, 'order_id', o.id,
                                'discount_code', d.code, 'total', o.total_gross, 'payment_status', o.payment_status,
                                'payment_written', false, 'email_queued', false);
    end if;

    if v_code is null and p_new_price is null and not v_claim_found then
      perform booking._err('nothing_to_do', 'Anna alennuskoodi, uusi hinta tai suljettava kumppanilahjakorttipyyntö');
    end if;

    -- 2. tilauksen tila (sama kuin svc_set_order_price, ilman kumppanipyyntöjen estoa)
    if o.status not in ('pending', 'confirmed') then
      perform booking._err('order_not_changeable', 'Tilausta voi muuttaa vain vahvistettuna tai odottavana (tila ' || o.status || ')');
    end if;
    if o.external_source is not null then perform booking._err('external_order', 'Tuontitilausta ei muuteta'); end if;
    if o.payment_status not in ('unpaid', 'pending') then
      perform booking._err('already_paid', 'Tilaus on maksettu, osittain maksettu, hyvitetty tai laskutettu (' || o.payment_status || ')');
    end if;
    if exists (select 1 from booking.payments p where p.order_id = o.id
                and (p.status in ('paid', 'partially_refunded', 'refunded') or coalesce(p.refunded_amount, 0) > 0)) then
      perform booking._err('already_paid', 'Tilauksella on maksu tai hyvitys; toimintoa ei voi käyttää');
    end if;
    if exists (select 1 from booking.invoices i where i.order_id = o.id and i.voided_at is null) or booking._order_invoice_locked(o.id)
       or exists (select 1 from booking.payments p where p.order_id = o.id and p.status = 'pending' and p.method = 'invoice') then
      perform booking._err('order_invoiced', 'Tilauksella on lasku; toimintoa ei voi käyttää');
    end if;
    if exists (select 1 from booking.payments p where p.order_id = o.id and p.status = 'pending'
                and (p.external_source is not null or (p.provider = 'manual' and exists (select 1 from booking.payment_lines pl where pl.payment_id = p.id)))) then
      perform booking._err('pending_payment_conflict', 'Tilauksella on odottava maksu, jota ei voi automaattisesti perua');
    end if;
    if exists (select 1 from booking.payments p where p.order_id = o.id and p.status = 'pending' and p.provider <> 'manual' and p.provider_ref is not null
                and (p.provider = 'mobilepay'
                     or (coalesce(p.provider_status, '') not in ('failed', 'cancelled') and p.updated_at > now() - interval '2 hours'))) then
      perform booking._err('payment_in_progress', 'Asiakkaan verkkomaksu on kesken; yritä myöhemmin uudelleen');
    end if;
    if exists (select 1 from booking.order_items oi where oi.order_id = o.id and (oi.kind = 'gift_card' or oi.gift_card_id is not null))
       or exists (select 1 from booking.gift_cards g where g.purchase_order_id = o.id)
       or exists (select 1 from booking.order_items oi join kb.products kp on kp.id = oi.product_id where oi.order_id = o.id and kp.category = 'season_card')
       or exists (select 1 from booking.reservations r where r.order_id = o.id and r.annual_card_id is not null)
       or exists (select 1 from booking.training_participants t where t.order_id = o.id) then
      perform booking._err('order_type_not_supported', 'Lahjakortti-, vuosikortti- ja kurssitilauksia ei muuteta tällä toiminnolla');
    end if;
    if v_code is not null then
      if o.discount_code_id is not null
         or exists (select 1 from booking.order_items oi where oi.order_id = o.id and oi.discount_code_id is not null) then
        perform booking._err('order_has_discount', 'Tilauksella on jo alennuskoodi');
      end if;
      if booking._discount_state(d) is not null then
        perform booking._err(booking._discount_state(d), booking._code_msg(booking._discount_state(d)));
      end if;
    end if;

    v_total0 := o.total_gross;
    v_ps0 := o.payment_status;
    v_used0 := d.used_count;
    select count(*) into v_mail0 from booking.email_outbox;
    select count(*) into v_pay0 from booking.payments where order_id = o.id;

    -- 3. kumppanilahjakorttipyyntö kiinni + hälytys ratkaistu (ei maksukirjausta)
    if v_claim_found then
      v_claim_from := c.status;
      select coalesce(jsonb_agg(n.id order by n.id), '[]'::jsonb), count(*)::int
        into v_open_ids, v_open_n
        from booking.notifications_outbox n
       where n.ref_table = 'voucher_claims' and n.ref_id = c.id and n.status <> 'resolved';
      if c.status <> 'cancelled' then
        update booking.voucher_claims
           set status = 'cancelled',
               resolved_at = now(),
               resolved_by = 'bot',
               last_checked_at = now(),
               needs_review = false,
               hold_until = null,
               notes = concat_ws(E'\n', notes,
                 to_char(now() at time zone booking._tz(), 'YYYY-MM-DD HH24:MI') || ' ' || v_actor
                 || ': suljettu, virheellinen kumppanilahjakorttipyyntö; tilaus selvitetty hinnalla/alennuskoodilla. Syy: ' || v_note)
         where id = c.id
         returning * into c;
      end if;
      update booking.notifications_outbox
         set status = 'resolved',
             resolved_at = coalesce(resolved_at, now()),
             resolved_reason = coalesce(nullif(resolved_reason, ''), 'claim_cancelled'),
             acked_at = coalesce(acked_at, now()),
             acked_by = coalesce(acked_by, left(v_actor, 60))
       where ref_table = 'voucher_claims' and ref_id = c.id and status <> 'resolved';
      get diagnostics v_resolved_n = row_count;
      if v_resolved_n = 0 then v_resolved_n := v_open_n; end if;
    end if;

    -- 4. uusi hinta (sama toiminto kuin muuallakin; kumppanipyyntö on nyt suljettu)
    if p_new_price is not null then
      v_price := booking.svc_set_order_price(o.order_no, p_new_price, v_note, v_req, p_item_id, v_actor);
    end if;

    -- 5. alennuskoodi (sama ydin kuin verkkokaupassa: used_count + 1, rivien alennus, 100 % -> paid ilman 0 €:n maksua)
    if v_code is not null then
      v_disc := booking._apply_discount_core(o.id, v_code);
      v_disc_amount := coalesce((v_disc ->> 'discount')::numeric, 0);
      if (select total_gross from booking.orders where id = o.id) > 0 then
        -- jäljelle jää maksettavaa: vanhentuneet verkkomaksulinkit pois (kuten svc_set_order_price)
        with x as (
          update booking.payments set status = 'cancelled', note = concat_ws(' | ', note, 'alennuskoodi liitetty (svc_apply_discount_close_claim), linkki peruttu')
           where order_id = o.id and status = 'pending'
             and (provider = 'montonio' or provider = 'visma_pay' or (provider = 'mobilepay' and provider_ref is null))
          returning id)
        select array_agg(id order by id) into v_cancelled from x;
      end if;
    end if;
    perform booking._sync_placeholder(o.id);
    perform booking._refresh_order_payment(o.id);
    select * into o from booking.orders where id = o.id;
    if v_code is not null then
      select * into d from booking.discount_codes where id = d.id;
      if o.discount_code_id is distinct from d.id or d.used_count <> v_used0 + 1 then
        perform booking._err('discount_failed', 'Alennuskoodin liittäminen ei onnistunut: toiminto peruttu');
      end if;
    end if;

    -- 6. vartijat: ei sähköpostia, ei uutta maksukirjausta
    select count(*) into v_mail1 from booking.email_outbox;
    select count(*) into v_pay1 from booking.payments where order_id = o.id;
    if v_mail1 is distinct from v_mail0 then
      perform booking._err('email_guard', 'Odottamaton sähköpostijono: toiminto peruttu');
    end if;
    if v_pay1 is distinct from v_pay0 then
      perform booking._err('payment_guard', 'Odottamaton maksukirjaus: toiminto peruttu');
    end if;

    -- 7. kirjaukset
    perform booking._svc_bot_note(o.id, v_actor,
      'svc_apply_discount_close_claim (pyytäjä ' || v_req || '): '
      || case when v_claim_found then 'lunastuspyyntö #' || c.id || ' suljettu (' || v_claim_from || ' → cancelled), hälytykset ratkaistu; ' else '' end
      || case when p_new_price is not null then 'hinta ' || v_total0 || ' € → ' || p_new_price || ' €; ' else '' end
      || case when v_code is not null then 'alennuskoodi ' || d.code || ' -' || v_disc_amount || ' €; ' else '' end
      || 'loppusumma ' || o.total_gross || ' €, ' || o.payment_status || '. Syy: ' || v_note);
    perform booking._svc_bot_audit(
      'SVC_APPLY_DISCOUNT_CLOSE_CLAIM', 'orders', o.id::text,
      jsonb_build_object('order_no', o.order_no, 'total', v_total0, 'payment_status', v_ps0,
                         'claim_id', c.id, 'claim_status', v_claim_from, 'discount_used_count', v_used0),
      jsonb_build_object('order_no', o.order_no, 'total', o.total_gross, 'payment_status', o.payment_status,
                         'claim_id', c.id, 'claim_status', c.status, 'notifications_resolved', v_resolved_n,
                         'new_price', p_new_price, 'discount_code_id', d.id, 'discount_amount', v_disc_amount,
                         'discount_used_count', d.used_count, 'requested_by', v_req, 'note', v_note, 'actor', v_actor,
                         'payment_written', false, 'email_queued', false));

    v_out := jsonb_build_object(
      'ok', true,
      'already', false,
      'order_no', o.order_no,
      'order_id', o.id,
      'claim', case when v_claim_found then jsonb_build_object(
          'id', c.id, 'from_status', v_claim_from, 'to_status', c.status, 'source', c.source, 'problem_code', c.problem_code,
          'code_masked', booking._vc_mask(c.code), 'notification_ids', v_open_ids, 'notifications_resolved', v_resolved_n) else null end,
      'price', case when p_new_price is not null then jsonb_build_object(
          'previous_total', v_total0, 'new_price', p_new_price, 'already', coalesce((v_price ->> 'already')::boolean, false)) else null end,
      'discount', case when v_code is not null then jsonb_build_object(
          'code_id', d.id, 'code', d.code, 'kind', d.kind, 'value', d.value, 'amount', v_disc_amount,
          'used_count_before', v_used0, 'used_count_after', d.used_count) else null end,
      'total_before', v_total0,
      'total_after', o.total_gross,
      'payment_status_before', v_ps0,
      'payment_status_after', o.payment_status,
      'marked_paid', (o.payment_status = 'paid' and v_ps0 <> 'paid'),
      'needs_payment', (o.total_gross > 0 and o.payment_status <> 'paid'),
      'cancelled_payment_links', coalesce(to_jsonb(v_cancelled), '[]'::jsonb) || coalesce(v_price -> 'cancelled_payment_links', '[]'::jsonb),
      'payment_written', false,
      'email_queued', false,
      'balance', booking._order_balance(o.id));

    if v_preview then
      raise exception '%', v_out::text using errcode = 'BK002';
    end if;
    return v_out || jsonb_build_object('preview', false);
  exception when sqlstate 'BK002' then
    return sqlerrm::jsonb || jsonb_build_object('preview', true);
  end;
end
$function$;

REVOKE ALL ON FUNCTION booking.svc_apply_discount_close_claim(bigint, text, text, text, numeric, bigint, text, bigint, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION booking.svc_apply_discount_close_claim(bigint, text, text, text, numeric, bigint, text, bigint, boolean) TO service_role;
COMMENT ON FUNCTION booking.svc_apply_discount_close_claim(bigint, text, text, text, numeric, bigint, text, bigint, boolean) IS
  'booking_399: sulkee virheellisen kumppanilahjakorttipyynnön + hälytyksen, asettaa valinnaisen uuden hinnan, liittää ja kuluttaa alennuskoodin ja merkitsee tilauksen maksetuksi jos loppusumma 0 €. p_preview=true (oletus) ei muuta mitään.';
