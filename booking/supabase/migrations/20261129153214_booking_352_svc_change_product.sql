-- booking_352: tuotteen vaihto hintaerolla (Joonas 29.11.2026 t1973u). Bottipolku: booking.svc_change_product.
-- Hinnoittelu: booking._rule_price (sama kuin uudessa varauksessa), ALV uudesta tuotteesta, _clamp_addons, _refresh_order_payment.
-- Lisämaksu: _create_link_payment (sama kuin admin_add_to_order / svc_create_payment_link). Ylimaksu: _order_refund_info + _refund_allocate + _do_refunds
-- (sama ketju kuin _change_booking_apply, vaatii partial_refunds_enabled). Hallinnan admin_*-funktiot ennallaan.
-- Estot: maksettu tilaus + ALV-kanta vaihtuisi (vat_change_paid), alennuskoodi (discount_code_present), laskutettu, Johku, vuosikortti,
-- tuotevalinta, legit, lisäpalveluvaraukset, koulutus, kohdetuote vaatii lisäresursseja, avoin maksulinkki ilman p_create_link.

create or replace function booking._change_product_quote(p_reservation_id bigint, p_rule_id bigint, p_date date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  res booking.reservations; o booking.orders; it booking.order_items; rs record; p kb.products; pr record;
  v_code text; v_msg text; v_other numeric; v_addons numeric; v_new numeric; v_bal jsonb; v_net numeric; v_paid_any boolean;
  v_open_link boolean; v_old_prod text; v_old_rule text; v_new_rule text; v_horizon int; v_today date;
begin
  select * into res from booking.reservations where id = p_reservation_id;
  if not found then perform booking._err('not_found', 'Varausta ei löydy'); end if;
  select * into o from booking.orders where id = res.order_id;
  select * into it from booking.order_items where id = res.order_item_id;
  if p_rule_id is null or p_date is null then perform booking._err('invalid_change', 'Anna uusi vuoromalli (p_rule_id) ja päivä (p_date)'); end if;
  if o.status <> 'confirmed' or res.status <> 'confirmed' or res.hidden_at is not null then
    perform booking._err('not_changeable', 'Vain vahvistetun tilauksen vahvistetun (näkyvän) varauksen tuotteen voi vaihtaa');
  end if;
  if o.external_source is not null or res.external_source is not null then perform booking._err('unsupported', 'Tuodun (Johku) tilauksen tuotetta ei vaihdeta'); end if;
  if booking._order_invoice_locked(o.id) then perform booking._err('order_invoiced', 'Tilaus on laskutettu: rivejä ja maksuja ei voi muuttaa. Tee korjaus hyvityslaskulla.'); end if;
  if it.id is null or it.kind <> 'reservation' then perform booking._err('unsupported', 'Varauksella ei ole omaa varausriviä'); end if;
  if res.parent_reservation_id is not null then perform booking._err('unsupported', 'Lisäpalveluvarauksen tuotetta ei vaihdeta tällä toiminnolla'); end if;
  if res.checkin_at is not null then perform booking._err('already_checked_in', 'Sisäänkirjatun varauksen tuotetta ei voi vaihtaa'); end if;
  if res.annual_card_id is not null then perform booking._err('unsupported', 'Vuosikorttivarauksen tuotetta ei vaihdeta tällä toiminnolla'); end if;
  if res.product_option_id is not null then perform booking._err('unsupported', 'Varauksella on tuotevalinta; vaihda hallinnan kautta'); end if;
  if exists (select 1 from booking.reservation_legs l where l.reservation_id = res.id) then
    perform booking._err('unsupported', 'Varauksella on resurssilegejä (hoito/rituaali); vaihda hallinnan kautta');
  end if;
  if exists (select 1 from booking.reservations c where c.parent_reservation_id = res.id and c.status in ('pending', 'confirmed') and c.hidden_at is null) then
    perform booking._err('unsupported', 'Varaukseen liittyy lisäpalveluvarauksia; vaihda hallinnan kautta');
  end if;
  if exists (select 1 from booking.training_segments s where s.option_rule_id in (p_rule_id, res.rule_id)) then
    perform booking._err('unsupported', 'Koulutusvarauksen tuotetta ei vaihdeta tällä toiminnolla');
  end if;
  if it.discount_code_id is not null or o.discount_code_id is not null then
    perform booking._err('discount_code_present', 'Tilauksella on alennuskoodi: tuotteen vaihto ei laske koodia uudelleen (koodi voi olla tuotekohtainen). Vaihda hallinnan kautta.');
  end if;
  v_today := (now() at time zone booking._tz())::date;
  v_horizon := coalesce((booking._setting('booking_horizon_days', '120'::jsonb) #>> '{}')::int, 120);
  if p_date > v_today + v_horizon then perform booking._err('beyond_horizon', format('Uuden vuoron pitää olla enintään %s päivän päässä', v_horizon)); end if;

  begin
    select * into rs from booking._resolve_session(p_rule_id, p_date, res.persons, false);
  exception when sqlstate 'BK001' then
    get stacked diagnostics v_code = pg_exception_detail, v_msg = message_text;
    if v_code in ('no_session', 'not_bookable', 'product_inactive', 'rule_not_found', 'sale_closed') then perform booking._err('slot_invalid', v_msg); end if;
    raise;
  end;
  if rs.o_starts_at <= now() then perform booking._err('not_in_future', 'Uuden vuoron pitää alkaa tulevaisuudessa'); end if;
  if rs.o_product_id = res.product_id then
    perform booking._err('same_product', 'Kohdevuoro on samaa tuotetta: käytä svc_change_booking-funktiota');
  end if;
  if exists (select 1 from booking.product_space_rules psr where psr.product_id = rs.o_product_id and psr.active and psr.leg_no > 1)
     or exists (select 1 from booking.product_config pc where pc.product_id = rs.o_product_id and pc.required_skill is not null) then
    perform booking._err('unsupported', 'Kohdetuote vaatii lisäresursseja (legit/saunottaja); vaihda hallinnan kautta');
  end if;
  select * into p from kb.products where id = rs.o_product_id;
  if p.vat_rate is null then perform booking._err('vat_missing', 'Tuotteelta puuttuu ALV-kanta'); end if;
  if not booking._vat_active(p.vat_rate) then perform booking._err('invalid_vat', 'ALV-kanta ei ole sallittu: ' || p.vat_rate::text); end if;

  select * into pr from booking._rule_price(rs.o_rule_id, res.persons);
  select coalesce(sum(i.line_total_gross), 0) into v_other from booking.order_items i
   where i.order_id = o.id and i.id <> it.id and i.parent_item_id is distinct from it.id;
  v_addons := booking._addon_total_after(it.id, res.persons);
  v_new := v_other + pr.total + v_addons;
  v_bal := booking._order_balance(o.id);
  v_net := (v_bal ->> 'net_paid')::numeric;
  v_paid_any := exists (select 1 from booking.payments x where x.order_id = o.id and x.status in ('paid', 'partially_refunded', 'refunded'))
                or exists (select 1 from booking.receipts rc where rc.order_id = o.id);
  if v_paid_any and p.vat_rate is distinct from it.vat_rate then
    perform booking._err('vat_change_paid', format('Maksetun tilauksen ALV-kanta vaihtuisi (%s %% → %s %%): korjauskuittia ei tehdä automaattisesti. Vaihda hallinnan kautta.',
                                                  it.vat_rate, p.vat_rate));
  end if;
  v_open_link := exists (select 1 from booking.payments x where x.order_id = o.id and x.status = 'pending'
                           and (x.provider = 'montonio' or x.provider = 'visma_pay' or (x.provider = 'mobilepay' and x.provider_ref is null))
                           and (x.link_expires_at is null or x.link_expires_at > now()));
  select name into v_old_prod from kb.products where id = res.product_id;
  select label into v_old_rule from booking.schedule_rules where id = res.rule_id;
  select label into v_new_rule from booking.schedule_rules where id = rs.o_rule_id;

  return jsonb_build_object(
    'order_id', o.id, 'order_no', o.order_no, 'reservation_id', res.id, 'order_item_id', it.id, 'persons', res.persons,
    'old', jsonb_build_object('product_id', res.product_id, 'product_name', v_old_prod, 'rule_id', res.rule_id, 'rule_label', v_old_rule,
                              'starts_at', res.starts_at, 'ends_at', res.ends_at, 'item_total', it.line_total_gross, 'vat_rate', it.vat_rate),
    'new', jsonb_build_object('product_id', p.id, 'product_name', p.name, 'rule_id', rs.o_rule_id, 'rule_label', v_new_rule,
                              'starts_at', rs.o_starts_at, 'ends_at', rs.o_ends_at, 'space_id', rs.o_space_id, 'mode', rs.o_mode,
                              'item_total', pr.total, 'vat_rate', p.vat_rate, 'price_breakdown', pr.breakdown),
    'addons_total_after', v_addons, 'old_total', o.total_gross, 'new_total', v_new, 'diff', v_new - o.total_gross,
    'net_paid', v_net, 'to_pay_after', greatest(v_new - v_net, 0), 'overpaid_after', greatest(v_net - v_new, 0),
    'refundable_after', (booking._order_refund_info(o.id, v_new) ->> 'refundable_max')::numeric,
    'vat_changes', p.vat_rate is distinct from it.vat_rate, 'paid_any', v_paid_any, 'open_payment_link', v_open_link,
    'quiet_discount_reset', coalesce(it.price_breakdown ? 'quiet', false), 'old_item_discount_amount', it.discount_amount,
    'partial_refunds_enabled', booking._flag_on('partial_refunds_enabled'));
end $function$;

create or replace function booking._change_product_apply(p_reservation_id bigint, p_rule_id bigint, p_date date, p_create_link boolean,
  p_refund_overpaid boolean, p_refund_reason text, p_notify boolean, p_actor text, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  res booking.reservations; v_old booking.reservations; o booking.orders; q jsonb; v_code text; v_msg text; v_total numeric;
  pr record; p kb.products; v_rule bigint; v_order_total numeric; v_info jsonb; v_plan jsonb; v_items bigint[]; v_reason text; v_skip text;
  v_done jsonb := '{"refunds":[],"total":0}'::jsonb; v_pay jsonb; v_pid bigint; v_link jsonb; v_mail boolean := false; v_notified boolean := false;
  v_ids jsonb; v_gp_share boolean;
begin
  select * into res from booking.reservations where id = p_reservation_id;
  if not found then perform booking._err('not_found', 'Varausta ei löydy'); end if;
  -- Lukitus: tilaus ensin (hyvitysreitit serialisoituvat tähän), sitten varaus
  perform 1 from booking.orders where id = res.order_id for update;
  select * into res from booking.reservations where id = p_reservation_id for update;
  v_old := res;
  q := booking._change_product_quote(res.id, p_rule_id, p_date);
  if coalesce(p_refund_overpaid, false) and not booking._flag_on('partial_refunds_enabled') then
    perform booking._err('partial_refunds_disabled', 'Osahyvitys ei ole käytössä');
  end if;
  if (q ->> 'open_payment_link')::boolean and not coalesce(p_create_link, false) then
    perform booking._err('open_payment_link', 'Tilauksella on avoin maksulinkki, jonka summa vanhenisi: anna p_create_link = true (vanha linkki korvataan uudella)');
  end if;

  perform booking._clear_staff_overrides();
  perform set_config('booking.svc_overbook', 'off', true);
  v_rule := (q #>> '{new,rule_id}')::bigint;
  select * into p from kb.products where id = (q #>> '{new,product_id}')::bigint;
  begin
    update booking.reservations set
      product_id = p.id, rule_id = v_rule, space_id = (q #>> '{new,space_id}')::bigint, mode = q #>> '{new,mode}',
      starts_at = (q #>> '{new,starts_at}')::timestamptz, ends_at = (q #>> '{new,ends_at}')::timestamptz,
      pool_ids = (select x.o_pool_ids from booking._resolve_session(v_rule, p_date, res.persons, false) x),
      claim_offset_min = 0, claim_minutes = null, off_schedule = false, off_schedule_by = null
     where id = res.id returning * into res;
  exception when sqlstate 'BK001' then
    get stacked diagnostics v_code = pg_exception_detail, v_msg = message_text;
    if v_code in ('private_booked', 'public_shift_booked', 'space_busy', 'capacity_exceeded') then perform booking._err('slot_taken', v_msg); end if;
    raise;
  end;

  -- Hinta samalla logiikalla kuin uudessa varauksessa (_create_booking_core) ja ALV uudesta tuotteesta
  select * into pr from booking._rule_price(v_rule, res.persons);
  v_total := pr.total;
  update booking.order_items set product_id = p.id, product_name = p.name, vat_rate = p.vat_rate,
         unit_price_gross = v_total, line_total_gross = v_total,
         price_breakdown = pr.breakdown || jsonb_build_object('rule_id', v_rule, 'rule_label', (select label from booking.schedule_rules where id = v_rule),
                                                          'product_changed_from', v_old.product_id)
   where id = res.order_item_id;
  perform booking._clamp_addons(res.order_item_id, res.persons);
  update booking.orders set total_gross = coalesce((select sum(line_total_gross) from booking.order_items where order_id = res.order_id), 0)
   where id = res.order_id returning total_gross into v_order_total;
  update booking.payments set amount = v_order_total where order_id = res.order_id and status = 'pending' and provider = 'manual';
  perform booking._refresh_order_payment(res.order_id);
  select * into o from booking.orders where id = res.order_id;

  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
  values (null, 'bot', 'reservations', res.id::text, 'SVC_CHANGE_PRODUCT', to_jsonb(v_old),
          to_jsonb(res) || jsonb_build_object('by', p_actor, 'note', p_note, 'old_total', q -> 'old_total', 'total', v_order_total,
                                              'vat_rate', p.vat_rate, 'old_vat_rate', q #> '{old,vat_rate}'));

  -- Ylimaksu → hyvitys samalla ketjulla kuin _change_booking_apply
  if coalesce(p_refund_overpaid, false) then
    v_info := booking._order_refund_info(o.id);
    v_gp_share := exists (select 1 from jsonb_array_elements(coalesce(v_info -> 'payments', '[]'::jsonb)) e where e ->> 'kind' in ('gift_card', 'partner_voucher'));
    if (v_info ->> 'refundable_max')::numeric < 0.05 then
      if not v_gp_share and (v_info ->> 'overpaid')::numeric < 0.05 then
        perform booking._err('nothing_to_refund', 'Muutoksesta ei synny hyvitettävää ylisuoritusta');
      end if;
      v_skip := case when v_gp_share then 'no_money_share' else 'not_refundable' end;
    end if;
    select array_agg(i.id) into v_items from booking.order_items i where i.order_id = o.id and (i.id = res.order_item_id or i.parent_item_id = res.order_item_id);
    v_plan := case when v_skip is null then booking._refund_allocate(o.id, (v_info ->> 'refundable_max')::numeric, null, v_items) else '[]'::jsonb end;
    v_reason := coalesce(nullif(btrim(p_refund_reason), ''), 'Tuotteen vaihto (varaus #' || res.id || ')');
    v_done := booking._do_refunds(v_plan, v_reason, coalesce(p_notify, false));
    insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
    values (null, 'bot', 'reservations', res.id::text, 'SVC_CHANGE_PRODUCT_REFUND', null,
            jsonb_build_object('refund_total', v_done -> 'total', 'refunds', v_done -> 'refunds', 'reason', v_reason, 'refund_skipped', v_skip,
                               'by', p_actor, 'note', p_note));
  end if;

  -- Lisämaksu → maksulinkki samalla funktiolla kuin admin_add_to_order / svc_create_payment_link
  if coalesce(p_create_link, false) then
    begin
      v_pay := booking._create_link_payment(o.id, null::integer, p_note);
      v_pid := (v_pay ->> 'payment_id')::bigint;
      v_link := booking._link_json(v_pid);
      if coalesce(p_notify, false) then
        v_mail := booking._enqueue_email('payment_link', o.id, null, v_pid, 'payment_link:' || v_pid || ':' || to_char(now(), 'YYYYMMDDHH24MI'));
      end if;
    exception when sqlstate 'BK001' then
      get stacked diagnostics v_code = pg_exception_detail, v_msg = message_text;
      if v_code is distinct from 'nothing_to_pay' then raise; end if;
      if (q ->> 'open_payment_link')::boolean then
        perform booking._err('open_payment_link', 'Tilauksella on avoin maksulinkki, mutta vaihdon jälkeen ei ole maksettavaa: vanhaa linkkiä ei voi korvata. Vaihda hallinnan kautta.');
      end if;
    end;
  end if;

  if coalesce(p_notify, false) then
    select coalesce(jsonb_agg(e -> 'refund_id'), '[]'::jsonb) into v_ids from jsonb_array_elements(v_done -> 'refunds') e;
    v_notified := coalesce(booking._enqueue_email('order_change', o.id, null, null,
      'order_change:' || o.id || ':' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISSMS'),
      jsonb_build_object('source', 'svc_change_product', 'reservation_id', res.id, 'refund_ids', v_ids)), false);
  end if;

  return jsonb_build_object('ok', true, 'quote', q, 'reservation_id', res.id, 'order_id', o.id, 'order_no', o.order_no,
           'product_id', res.product_id, 'rule_id', res.rule_id, 'starts_at', res.starts_at, 'ends_at', res.ends_at, 'persons', res.persons,
           'old_total', q -> 'old_total', 'total', v_order_total, 'payment_status', o.payment_status,
           'refunds', v_done -> 'refunds', 'refunded_total', v_done -> 'total', 'refund_skipped', v_skip,
           'payment', case when v_link is null then null else v_link - 'lines' end, 'payment_link_email_queued', v_mail,
           'notified', v_notified, 'balance', booking._order_balance(o.id));
end $function$;

create or replace function booking.svc_change_product(
  p_order_no bigint,
  p_reservation_id bigint,
  p_rule_id bigint,
  p_date date,
  p_note text,
  p_actor text,
  p_create_link boolean default false,
  p_refund_overpaid boolean default false,
  p_refund_reason text default null,
  p_preview boolean default false,
  p_notify_customer boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor text; v_note text; o booking.orders; r booking.reservations; v_req jsonb; v_q jsonb; v_out jsonb; v_code text; v_msg text; v_base text;
begin
  v_actor := booking._svc_bot_args(p_note, p_actor);
  v_note := btrim(p_note);
  if p_order_no is null then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  if p_reservation_id is null then perform booking._err('no_reservation', 'Anna varauksen id (p_reservation_id)'); end if;
  select * into o from booking.orders where order_no = p_order_no;
  if not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  select * into r from booking.reservations x where x.id = p_reservation_id;
  if not found or r.order_id is distinct from o.id then perform booking._err('reservation_not_in_order', 'Varaus ei kuulu tälle tilaukselle'); end if;
  v_req := jsonb_build_object('rule_id', p_rule_id, 'date', p_date, 'create_link', coalesce(p_create_link, false),
                              'refund_overpaid', coalesce(p_refund_overpaid, false), 'refund_reason', p_refund_reason,
                              'notify_customer', coalesce(p_notify_customer, false));

  if coalesce(p_preview, false) then
    begin
      v_q := booking._change_product_quote(r.id, p_rule_id, p_date);
    exception when sqlstate 'BK001' then
      get stacked diagnostics v_code = pg_exception_detail, v_msg = message_text;
      return jsonb_build_object('ok', false, 'preview', true, 'error_code', v_code, 'message', v_msg, 'order_no', o.order_no, 'request', v_req);
    end;
    if current_setting('transaction_read_only') = 'on' then
      return jsonb_build_object('ok', true, 'preview', true, 'dry_run', false, 'note', 'lukutila: kapasiteettia, linkkiä ja hyvitystä ei koeajettu',
                                'quote', v_q, 'order_no', o.order_no, 'request', v_req);
    end if;
    -- Koeajo alitransaktiossa: kaikki (kapasiteetti, linkki, hyvitys, viestit) perutaan BKDRY-poikkeuksella
    begin
      perform booking._svc_ctx_begin();
      v_out := booking._change_product_apply(r.id, p_rule_id, p_date, p_create_link, p_refund_overpaid, p_refund_reason, false, v_actor, v_note);
      raise exception using errcode = 'BKDRY', message = v_out::text;
    exception
      when sqlstate 'BKDRY' then
        get stacked diagnostics v_msg = message_text;
        perform booking._svc_ctx_end();
        return jsonb_build_object('ok', true, 'preview', true, 'dry_run', true, 'quote', v_q, 'would', v_msg::jsonb - 'quote',
                                  'order_no', o.order_no, 'request', v_req);
      when sqlstate 'BK001' then
        get stacked diagnostics v_code = pg_exception_detail, v_msg = message_text;
        perform booking._svc_ctx_end();
        return jsonb_build_object('ok', false, 'preview', true, 'dry_run', true, 'error_code', v_code, 'message', v_msg, 'quote', v_q,
                                  'order_no', o.order_no, 'request', v_req);
    end;
  end if;

  perform booking._svc_ctx_begin();
  v_out := booking._change_product_apply(r.id, p_rule_id, p_date, p_create_link, p_refund_overpaid, p_refund_reason,
                                         coalesce(p_notify_customer, false), v_actor, v_note);
  perform booking._svc_ctx_end();

  if v_out -> 'payment' is not null and v_out ->> 'payment' is not null then
    v_base := rtrim(booking._setting('site_base_url', to_jsonb('https://saunotus.fi'::text)) #>> '{}', '/');
    v_out := v_out || jsonb_build_object('payment_url', v_base || (v_out #>> '{payment,link_path}'));
  end if;

  perform booking._svc_bot_note(o.id, v_actor, 'varaus ' || r.id || ' tuote vaihdettu ' || coalesce(v_out #>> '{quote,old,product_name}', '?')
    || ' → ' || coalesce(v_out #>> '{quote,new,product_name}', '?') || ' (sääntö ' || p_rule_id || ', '
    || to_char((v_out ->> 'starts_at')::timestamptz at time zone booking._tz(), 'DD.MM.YYYY HH24:MI') || '), summa '
    || coalesce(v_out ->> 'old_total', '?') || ' → ' || coalesce(v_out ->> 'total', '?') || ' €'
    || case when (v_out ->> 'refunded_total')::numeric > 0 then ', hyvitys ' || (v_out ->> 'refunded_total') || ' €' else '' end
    || case when v_out ->> 'payment' is not null then ', maksulinkki ' || coalesce(v_out #>> '{payment,amount}', '?') || ' €' else '' end
    || '. Syy: ' || v_note);
  perform booking._svc_bot_audit('SVC_CHANGE_PRODUCT_REQUEST', 'reservations', r.id::text,
    jsonb_build_object('order_no', o.order_no, 'product_id', r.product_id, 'rule_id', r.rule_id, 'starts_at', r.starts_at, 'total', o.total_gross),
    jsonb_build_object('order_no', o.order_no, 'by', v_actor, 'note', v_note, 'request', v_req, 'result', v_out - 'quote'));

  return v_out || jsonb_build_object('preview', false, 'request', v_req);
end $function$;

revoke all on function booking._change_product_quote(bigint, bigint, date) from public, anon, authenticated, service_role;
revoke all on function booking._change_product_apply(bigint, bigint, date, boolean, boolean, text, boolean, text, text) from public, anon, authenticated, service_role;
revoke all on function booking.svc_change_product(bigint, bigint, bigint, date, text, text, boolean, boolean, text, boolean, boolean) from public, anon, authenticated;
grant execute on function booking.svc_change_product(bigint, bigint, bigint, date, text, text, boolean, boolean, text, boolean, boolean) to service_role;
