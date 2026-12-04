-- booking_378: svc_add_person_to_booking
-- Henkilön (henkilöiden) lisäys olemassa olevaan, maksettuun yleisen vuoron varaukseen, kun vuorolla on tilaa.
-- Lupa: kb.bot_permissions (Asiakaspalvelu) "Henkilön lisääminen olemassa olevaan varaukseen" (Joonas 4.12.2026 klo 22.33,
-- Asiakaspalvelun chat pos 2144). Ajetaan ensin DEViin; tuotantoon vasta Joonaksen hyväksynnän jälkeen.
--
-- Rajaus (muu -> virhekoodi, ihminen hoitaa):
--   * vain public_sauna-tuotteen säännöllinen (kind regular), jaettu (mode shared), per_person-hintainen vuoro; ei yksityis-/kiinteähintaisia
--     (fixed, fixed_plus_extra), tapahtumia, hoitoja, koulutuksia, rituaaleja eikä vuosikorttivarauksia
--   * tilaus vahvistettu ja täysin maksettu (payment_status paid), ei laskutettu/lukittu, ei hyvityksiä, ei kumppanikoodimaksuja,
--     rivillä ei alennuskoodia; varaus vahvistettu, ei alkanut, ei sisäänkirjattu, ei lisäpalvelu-/lapsivarauksia eikä legejä
--   * natiivi tilaus: ei avointa maksulinkkiä; Johku-tuotu tilaus (external_source johku): malli B kuten booking_375
-- Hinta: lisähenkilön hinta = varausrivin tehollinen henkilöhinta (line_total_gross / persons, rivialennukset mukana, lisäpalvelut ei);
--   pitää jakautua tasan (muuten price_not_uniform).
-- Kapasiteetti: _resolve_session (min/max) + reservations_validate -> _check_claim (pooli-/tilakapasiteetti); ei ylibuukkausta ikinä.
-- Maksulinkki: _create_link_payment (kuten svc_create_payment_link); ei sähköpostia koskaan (email_outbox tarkistetaan).
--   Eräpäivä: least(p_expires_days tai 60, vuoron päivä - 1 vrk, vähintään 1) -> normaali muistutuslogiikka (booking_215) toimii.
-- Esikatselu (p_preview oletus true): ajaa koko polun alitransaktiossa ja perutaan (sama kapasiteetti- ja hintatarkistus), ei kirjoituksia.
-- Idempotenssi: p_idempotency_key pakollinen kirjoituksessa; avain tallentuu alkuperäisen tilauksen external_meta.add_person_keys.
-- Vain service_role.

-- Numero 378 varattu PR:ää tehdessä; ajettu: DEV 20261204204835, PROD 20261204212204.
-- Rollback: rollbacks/20261204212204_booking_378_ROLLBACK.sql

create or replace function booking.svc_add_person_to_booking(
  p_order_no bigint,
  p_add_count integer,
  p_note text,
  p_actor text,
  p_idempotency_key text default null,
  p_reservation_id bigint default null,
  p_preview boolean default true,
  p_expires_days integer default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor text; v_note text; v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), ''); v_preview boolean := coalesce(p_preview, true);
  o booking.orders; res booking.reservations; it booking.order_items; rl booking.schedule_rules; rs record;
  v_n int; v_cat text; v_prev jsonb; v_old_persons int; v_new_persons int;
  v_unit numeric; v_full numeric; v_disc numeric; v_add numeric; v_vat numeric; v_prod_name text;
  v_is_johku boolean; v_days int; v_exp int;
  v_code text; v_msg text; v_mail0 bigint; v_mail1 bigint;
  v_dorder booking.orders; v_ditem bigint; v_pay jsonb; v_pid bigint; v_link jsonb; v_url text; v_base text;
  v_out jsonb; v_dry boolean := false; v_target bigint;
begin
  v_actor := booking._svc_bot_args(p_note, p_actor);
  v_note := btrim(p_note);
  if p_order_no is null then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  if p_add_count is null or p_add_count < 1 or p_add_count > 20 then perform booking._err('invalid_persons', 'Lisättävien henkilöiden määrä on 1–20'); end if;
  if p_expires_days is not null and (p_expires_days < 1 or p_expires_days > 60) then perform booking._err('invalid_param', 'Linkin voimassaolo 1–60 päivää'); end if;
  if v_key is not null and char_length(v_key) > 100 then perform booking._err('invalid_param', 'Idempotenssiavain enintään 100 merkkiä'); end if;
  if not v_preview and v_key is null then perform booking._err('key_required', 'Anna idempotenssiavain (p_idempotency_key), kun p_preview = false'); end if;

  select * into o from booking.orders where order_no = p_order_no for update;
  if not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;

  -- Idempotenssi: sama avain + samat parametrit palauttaa saman tuloksen
  if v_key is not null then v_prev := o.external_meta -> 'add_person_keys' -> v_key; end if;
  if v_prev is not null then
    if (v_prev ->> 'add_count')::int = p_add_count and (p_reservation_id is null or (v_prev ->> 'reservation_id')::bigint = p_reservation_id) then
      v_pid := nullif(v_prev ->> 'payment_id', '')::bigint;
      if v_pid is not null then
        v_link := booking._link_json(v_pid);
        v_base := rtrim(booking._setting('site_base_url', to_jsonb('https://saunotus.fi'::text)) #>> '{}', '/');
        v_url := v_base || (v_link ->> 'link_path');
      end if;
      return v_prev || jsonb_build_object('ok', true, 'idempotent', true, 'preview', false, 'link_url', v_url,
               'link_status', (select p.status from booking.payments p where p.id = v_pid),
               'expires_at', v_link -> 'expires_at', 'email_queued', false,
               'balance', booking._order_balance(coalesce(nullif(v_prev ->> 'difference_order_id', '')::bigint, o.id)));
    end if;
    perform booking._err('idempotency_conflict', 'Idempotenssiavain on jo käytetty eri parametreilla');
  end if;

  -- Tilaus
  if o.external_source is not null and o.external_source is distinct from 'johku' then perform booking._err('unsupported', 'Tilaus on tuotu muusta lähteestä: hoida hallinnan kautta'); end if;
  v_is_johku := coalesce(o.external_source = 'johku', false);
  if o.status <> 'confirmed' then perform booking._err('not_changeable', 'Vain vahvistettuun tilaukseen voi lisätä henkilön (tila ' || o.status || ')'); end if;
  -- avoin maksulinkki ensin, jotta virhekoodi on täsmällinen (avoin linkki jättää tilauksen myös tilaan partially_paid)
  if not v_is_johku and exists (select 1 from booking.payments p where p.order_id = o.id and p.status = 'pending' and p.provider <> 'manual' and (p.link_expires_at is null or p.link_expires_at > now())) then
    perform booking._err('open_link_exists', 'Tilauksella on jo avoin maksulinkki: hoida hallinnan kautta');
  end if;
  if o.payment_status <> 'paid' then perform booking._err('not_paid', 'Tilaus ei ole täysin maksettu (payment_status ' || o.payment_status || '): hoida hallinnan kautta'); end if;
  if booking._order_invoice_locked(o.id) then perform booking._err('order_invoiced', 'Tilaus on laskutettu: rivejä ja maksuja ei voi muuttaa'); end if;

  if v_is_johku then
    if coalesce(o.external_meta #>> '{johku,paid}', '') <> 'true' then perform booking._err('not_paid', 'Johku-tiedoissa tilaus ei ole maksettu'); end if;
    if exists (select 1 from booking.orders d
                where d.external_meta #>> '{related_order,order_id}' = o.id::text and d.external_meta #>> '{related_order,kind}' = 'add_person_difference'
                  and d.status = 'pending' and d.payment_status <> 'paid') then
      perform booking._err('open_difference_order', 'Edellinen lisähenkilön erotustilaus on vielä maksamatta');
    end if;
  else
    if exists (select 1 from booking.payments p where p.order_id = o.id and p.status in ('paid', 'partially_refunded', 'refunded') and p.method like 'partner\_voucher%') then
      perform booking._err('partner_voucher_order', 'Kumppanikoodilla maksettu tilaus: hoida hallinnan kautta');
    end if;
    if exists (select 1 from booking.payments p where p.order_id = o.id and coalesce(p.refunded_amount, 0) > 0) then perform booking._err('has_refunds', 'Tilauksella on hyvityksiä: hoida hallinnan kautta'); end if;
    if coalesce((booking._order_balance(o.id) ->> 'unpaid')::numeric, 0) > 0.004 then perform booking._err('not_paid', 'Tilauksella on maksamatonta saldoa'); end if;
  end if;

  -- Varaus
  if p_reservation_id is null then
    select count(*), min(r.id) into v_n, v_target from booking.reservations r
     where r.order_id = o.id and booking._res_active(r.status, r.hold_expires_at) and r.parent_reservation_id is null;
    if v_n <> 1 then perform booking._err('no_reservation', 'Anna varauksen id (p_reservation_id)'); end if;
  else
    v_target := p_reservation_id;
  end if;
  select * into res from booking.reservations x where x.id = v_target for update;
  if not found or res.order_id is distinct from o.id then perform booking._err('reservation_not_in_order', 'Varaus ei kuulu tälle tilaukselle'); end if;
  if res.status <> 'confirmed' or res.hidden_at is not null then perform booking._err('not_changeable', 'Vain vahvistettu (näkyvä) varaus'); end if;
  if res.starts_at <= now() then perform booking._err('session_started', 'Vuoro on jo alkanut tai mennyt'); end if;
  if res.checkin_at is not null then perform booking._err('already_checked_in', 'Varaus on jo sisäänkirjattu'); end if;
  if res.annual_card_id is not null then perform booking._err('annual_card', 'Vuosikorttivarausta ei käsitellä tällä toiminnolla'); end if;
  if res.parent_reservation_id is not null or res.product_option_id is not null or res.rule_id is null then
    perform booking._err('unsupported', 'Lisäpalvelu-, tuotevalinta- tai sääntöön sitomaton varaus: hoida hallinnan kautta');
  end if;
  if exists (select 1 from booking.reservation_legs l where l.reservation_id = res.id)
     or exists (select 1 from booking.reservations c where c.parent_reservation_id = res.id and c.status in ('pending', 'confirmed')) then
    perform booking._err('unsupported', 'Varauksella on legejä tai lisäpalveluvarauksia: hoida hallinnan kautta');
  end if;
  select * into rl from booking.schedule_rules where id = res.rule_id;
  if not found then perform booking._err('unsupported', 'Vuoromallia ei löydy'); end if;
  select p.category, p.vat_rate, p.name into v_cat, v_vat, v_prod_name from kb.products p where p.id = res.product_id;
  if v_cat is distinct from 'public_sauna' or rl.kind <> 'regular' or rl.mode <> 'shared' then
    perform booking._err('product_out_of_scope', 'Vain yleisen saunavuoron varaukseen (ei yksityis-, tapahtuma-, hoito-, koulutus- eikä rituaalivarauksia)');
  end if;
  if rl.price_mode <> 'per_person' then perform booking._err('price_mode_unsupported', 'Vuoron hinta ei ole henkilökohtainen (' || rl.price_mode || '): hoida hallinnan kautta'); end if;

  -- Hinta: tehollinen henkilöhinta alkuperäiseltä riviltä
  select * into it from booking.order_items where id = res.order_item_id and order_id = o.id;
  if not found or it.kind <> 'reservation' or it.quantity <> 1 then perform booking._err('unsupported', 'Varauksella ei ole yksinkertaista varausriviä'); end if;
  if it.discount_code_id is not null then perform booking._err('discount_code', 'Rivillä on alennuskoodi: hoida hallinnan kautta'); end if;
  if res.persons < 1 or it.line_total_gross <= 0 then perform booking._err('price_not_uniform', 'Rivin hinta on 0 € tai henkilömäärä virheellinen: hoida hallinnan kautta'); end if;
  v_unit := round(it.line_total_gross / res.persons, 2);
  v_full := round(it.unit_price_gross / res.persons, 2);
  v_disc := round(coalesce(it.discount_amount, 0) / res.persons, 2);
  if v_unit * res.persons <> it.line_total_gross or v_full * res.persons <> it.unit_price_gross or v_disc * res.persons <> coalesce(it.discount_amount, 0)
     or it.unit_price_gross - coalesce(it.discount_amount, 0) <> it.line_total_gross or v_full - v_disc <> v_unit then
    perform booking._err('price_not_uniform', 'Rivin summa ei jakaudu tasan henkilöille: hoida hallinnan kautta');
  end if;
  v_add := v_unit * p_add_count;
  if v_is_johku and (v_vat is null or not booking._vat_active(v_vat)) then perform booking._err('invalid_vat', 'Tuotteen ALV-kanta puuttuu tai ei ole sallittu'); end if;

  -- Kapasiteetti: ei koskaan ylibuukkausta
  v_old_persons := res.persons; v_new_persons := res.persons + p_add_count;
  perform booking._clear_staff_overrides();
  perform set_config('booking.svc_overbook', 'off', true);
  begin
    select * into rs from booking._resolve_session(rl.id, null, v_new_persons, false, res.starts_at, res.ends_at, true);
  exception when sqlstate 'BK001' then
    get stacked diagnostics v_code = pg_exception_detail, v_msg = message_text;
    if v_code in ('persons_max', 'persons_min') then perform booking._err('no_capacity', v_msg); end if;
    raise;
  end;

  v_days := (res.starts_at at time zone booking._tz())::date - (now() at time zone booking._tz())::date;
  v_exp := least(coalesce(p_expires_days, 60), greatest(v_days - 1, 1));
  select count(*) into v_mail0 from booking.email_outbox;

  -- Kirjoitus (esikatselussa perutaan alitransaktiossa)
  begin
    perform booking._svc_ctx_begin();
    begin
      update booking.reservations set persons = v_new_persons where id = res.id returning * into res;
    exception when sqlstate 'BK001' then
      get stacked diagnostics v_code = pg_exception_detail, v_msg = message_text;
      perform booking._svc_ctx_end();
      if v_code in ('private_booked', 'public_shift_booked', 'space_busy', 'capacity_exceeded', 'capacity_full', 'session_closed', 'space_closed', 'persons_max', 'pool_full', 'pool_capacity') then
        perform booking._err('no_capacity', v_msg);
      end if;
      raise;
    end;
    perform booking._svc_ctx_end();

    if not v_is_johku then
      update booking.order_items
         set unit_price_gross = unit_price_gross + v_full * p_add_count,
             discount_amount = coalesce(discount_amount, 0) + v_disc * p_add_count,
             line_total_gross = line_total_gross + v_add,
             price_breakdown = coalesce(price_breakdown, '{}'::jsonb) || jsonb_build_object('persons', v_new_persons,
               'add_person', coalesce(price_breakdown -> 'add_person', '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
                 'n', p_add_count, 'unit', v_unit, 'amount', v_add, 'by', v_actor, 'at', now())))
       where id = it.id;
      update booking.orders set total_gross = coalesce((select sum(line_total_gross) from booking.order_items where order_id = o.id), 0)
       where id = o.id returning * into o;
      perform booking._refresh_order_payment(o.id);
      v_pay := booking._create_link_payment(o.id, v_exp, 'Lisähenkilö: varaus ' || res.id || ' (' || v_old_persons || '→' || v_new_persons || ' hlö)');
      v_pid := (v_pay ->> 'payment_id')::bigint;
    else
      insert into booking.orders(customer_id, status, payment_status, total_gross, currency, source_channel, locale, customer_kind, external_meta, internal_note)
      values (o.customer_id, 'pending', 'unpaid', 0, o.currency, 'admin', o.locale, o.customer_kind,
              jsonb_build_object('related_order', jsonb_build_object('order_id', o.id, 'order_no', o.order_no, 'reservation_id', res.id, 'kind', 'add_person_difference')),
              to_char(now() at time zone booking._tz(), 'YYYY-MM-DD HH24:MI') || ' ' || v_actor || ': lisähenkilö tilauksen ' || o.order_no
                || ' (Johku) varaukseen ' || res.id || ' (' || v_old_persons || '→' || v_new_persons || ' hlö). Syy: ' || v_note)
      returning * into v_dorder;
      insert into booking.order_items(order_id, product_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate, price_breakdown)
      values (v_dorder.id, null,
              left(coalesce(v_prod_name, 'Vuoro') || ' – lisähenkilö (' || p_add_count || ' hlö, ' || to_char(res.starts_at at time zone booking._tz(), 'DD.MM.YYYY HH24:MI')
                   || ', tilaus ' || o.order_no || ')', 200),
              'custom', 1, v_add, v_add, v_vat,
              jsonb_build_object('custom', true, 'source', 'svc_add_person_to_booking', 'related_order_no', o.order_no, 'reservation_id', res.id,
                                 'add_count', p_add_count, 'unit', v_unit, 'product_id', res.product_id))
      returning id into v_ditem;
      update booking.orders set total_gross = v_add where id = v_dorder.id returning * into v_dorder;
      v_pay := booking._create_link_payment(v_dorder.id, v_exp, 'Lisähenkilö: tilauksen ' || o.order_no || ' varaus ' || res.id);
      v_pid := (v_pay ->> 'payment_id')::bigint;
    end if;

    v_out := jsonb_build_object('ok', true, 'order_no', o.order_no, 'reservation_id', res.id, 'path', case when v_is_johku then 'difference_order' else 'same_order' end,
      'persons_old', v_old_persons, 'persons_new', v_new_persons, 'add_count', p_add_count, 'unit_price', v_unit, 'add_amount', v_add,
      'starts_at', res.starts_at, 'ends_at', res.ends_at, 'expires_days', v_exp,
      'payment_id', v_pid, 'amount', (v_pay ->> 'amount')::numeric,
      'difference_order_no', v_dorder.order_no, 'difference_order_id', v_dorder.id, 'email_queued', false);

    if v_key is not null then
      update booking.orders
         set external_meta = coalesce(external_meta, '{}'::jsonb)
               || jsonb_build_object('add_person_keys', coalesce(external_meta -> 'add_person_keys', '{}'::jsonb) || jsonb_build_object(v_key, v_out || jsonb_build_object('at', now(), 'by', v_actor)))
       where id = o.id;
    end if;
    perform booking._svc_bot_note(o.id, v_actor, 'varaukseen ' || res.id || ' lisätty ' || p_add_count || ' hlö (' || v_old_persons || '→' || v_new_persons || '), '
      || v_add || ' € maksulinkillä' || case when v_is_johku then ' erillisellä tilauksella ' || v_dorder.order_no else '' end || ' (ei lähetetty). Syy: ' || v_note);
    perform booking._svc_bot_audit('SVC_ADD_PERSON_TO_BOOKING', 'reservations', res.id::text,
      jsonb_build_object('order_no', o.order_no, 'persons', v_old_persons),
      jsonb_build_object('order_no', o.order_no, 'by', v_actor, 'note', v_note, 'result', v_out, 'idempotency_key', v_key, 'preview', false));

    select count(*) into v_mail1 from booking.email_outbox;
    if v_mail1 <> v_mail0 then perform booking._err('email_guard', 'Toiminto ei saa jonottaa sähköpostia'); end if;

    if v_preview then raise exception using errcode = 'BKDRY', message = v_out::text; end if;
  exception when sqlstate 'BKDRY' then
    get stacked diagnostics v_msg = message_text;
    v_out := v_msg::jsonb; v_dry := true;
  end;

  if v_dry then
    return v_out || jsonb_build_object('preview', true, 'idempotent', false, 'payment_id', null, 'difference_order_no', null, 'difference_order_id', null, 'link_url', null);
  end if;

  v_link := booking._link_json(v_pid);
  v_base := rtrim(booking._setting('site_base_url', to_jsonb('https://saunotus.fi'::text)) #>> '{}', '/');
  v_url := v_base || (v_link ->> 'link_path');
  return v_out || jsonb_build_object('preview', false, 'idempotent', false, 'link_url', v_url, 'expires_at', v_link -> 'expires_at',
    'link_status', (select p.status from booking.payments p where p.id = v_pid),
    'balance', booking._order_balance(coalesce(v_dorder.id, o.id)));
end
$function$;

revoke all on function booking.svc_add_person_to_booking(bigint, integer, text, text, text, bigint, boolean, integer) from public, anon, authenticated;
grant execute on function booking.svc_add_person_to_booking(bigint, integer, text, text, text, bigint, boolean, integer) to service_role;
comment on function booking.svc_add_person_to_booking(bigint, integer, text, text, text, bigint, boolean, integer) is
  'booking_378: lisää henkilöitä maksettuun yleisen vuoron varaukseen samaan tehollisen henkilöhintaan + maksulinkki (ei sähköpostia). Natiivi: sama tilaus; Johku: erotustilaus (malli B). p_preview oletus true, idempotenssiavain pakollinen kirjoituksessa. Vain service_role.';
