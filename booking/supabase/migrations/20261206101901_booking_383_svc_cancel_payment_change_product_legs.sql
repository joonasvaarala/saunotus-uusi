-- booking_383: Asiakaspalvelun pyyntö 5.12.2026 (tilaukset 15457 ja 15575). Ajetaan ensin DEViin; tuotantoon vasta Joonaksen luvalla.
--   1) booking.svc_change_product (apufunktioiden _change_product_quote / _change_product_apply kautta) ei enää palauta unsupported,
--      kun varauksella on resurssilegejä (hoito/rituaali): legit vapautetaan vaihdettaessa yleiseen tai yksityiseen saunavuoroon.
--      Mekanismi on sama kuin svc_move_reservationissa: legit poistetaan (delete from booking.reservation_legs) ennen varauksen päivitystä,
--      jotta reservations_sync_legs ei siirrä niitä uudelle ajalle. Kohdetuotteen tarkistus (ei legejä / ei vaadittua taitoa) säilyy ennallaan.
--      Hallinnan admin_change_product käyttää samoja apufunktioita, joten sama toimii myös hallinnasta.
--   2) uusi booking.svc_cancel_payment(p_payment_id, p_note, p_actor, p_preview default true, p_idempotency_key):
--      perii vain avoimen (pending) maksulinkin tai pay_later-rivin. Sama tapa kuin _close_cancelled_order_links / _create_link_payment:
--      status cancelled + huomautus + raw.booking_383, ei ulkoisia kutsuja eikä sähköposteja. Maksettuun, hyvitettyyn, laskutettuun
--      (booking_185-lukko), kesken olevaan verkkomaksuun, lahjakortti-/kumppani-/lasku-/ulkoiseen riviin ei kosketa.
--   3) svc_change_product: jos vaihdon jälkeen ei jää maksettavaa, tarpeettomat avoimet maksulinkit ja pay_later-rivit perutaan
--      open_payment_link-virheen sijaan (_change_product_apply). Esikatselu (quote) näyttää legs_to_release / cancel_open_payment_ids.
-- Vain funktiot (ei tauluja, asetuksia, kytkimiä, hintoja eikä dataa). svc_change_product-kääre ja admin_change_product ennallaan.
-- Numero 383 varattu PR:ää tehdessä; ajettu: DEV 20261205201901, PROD 20261206101901.
-- Rollback: rollbacks/20261206101901_booking_383_ROLLBACK.sql

-- 0) Esitarkistus: muutettavat ja käytetyt funktiot ovat tuotannon versiota (def-md5); uudet funktiot eivät ole vielä olemassa
do $pre$
declare v_bad text;
begin
  select string_agg(f || '=' || coalesce(m, 'puuttuu'), ', ') into v_bad from (
    select f, (select md5(pg_get_functiondef(to_regprocedure(f)))) m, e from (values
      ('booking._change_product_quote(bigint,bigint,date)', '0fa3224c8829725a9caf1a978c2cf277'),
      ('booking._change_product_apply(bigint,bigint,date,boolean,boolean,text,boolean,text,text)', '62c4c50ae40c6f949beda7391d471ca7'),
      ('booking.svc_change_product(bigint,bigint,bigint,date,text,text,boolean,boolean,text,boolean,boolean)', '5a00f84e9c70e508e9bf47ec38d3e7d1'),
      ('booking.admin_change_product(bigint,bigint,date,text,boolean,boolean,text,boolean)', 'f5ac47987dc97f89c8987bed6f510e3d'),
      ('booking.admin_change_product_preview(bigint,bigint,date)', '19d2323b54db56724dddfd65a5aed76c'),
      ('booking._create_link_payment(bigint,integer,text)', 'adc14e6983e60d80498508c9b969f60d'),
      ('booking._order_balance(bigint)', 'a6b31f93559de53d75a52d8a285f1170'),
      ('booking._order_invoice_locked(bigint)', '96713008e2d1fce8c81aeda3a2b6b025'),
      ('booking._order_mp_inflight(bigint)', '1814ee30bc2bef4366197d1e5ae21ef8'),
      ('booking._refresh_order_payment(bigint)', '0b2be467ff5b2ef4fb0bc15793206413'),
      ('booking._svc_bot_args(text,text)', '8125ca0fc6e10fcfbfcd7d1dadc6be7c'),
      ('booking._svc_bot_audit(text,text,text,jsonb,jsonb)', 'f980c6ebd89f8bdaa8e2f794a283e7a4'),
      ('booking._svc_bot_note(bigint,text,text)', '3df309a1181dc26c9e61c6bb6cb28452'),
      ('booking._svc_ctx_begin()', 'a390a6f351136a7494d8df40b7e65183'),
      ('booking._svc_ctx_end()', 'f56c3165b18f69c2c15c9ad45ed89e3d')) v(f, e)) x
   where m is distinct from e;
  if v_bad is not null then raise exception 'booking_383: funktio ei ole odotettu versio (%). Ei muutoksia.', v_bad; end if;
  if to_regprocedure('booking.svc_cancel_payment(bigint,text,text,boolean,text)') is not null
     or to_regprocedure('booking._payment_cancel_block(booking.payments)') is not null
     or to_regprocedure('booking._cancel_open_payment(bigint,text,text,text)') is not null then
    raise exception 'booking_383: uusi funktio on jo olemassa. Ei muutoksia.';
  end if;
end $pre$;

-- ============================================================
-- 1) apufunktiot
-- ============================================================
-- 1a) Voiko maksurivin perua? Palauttaa null = voi, muuten syykoodi. Käytetään svc_cancel_paymentissa ja tuotteen vaihdossa.
create function booking._payment_cancel_block(p_pay booking.payments) returns text
language plpgsql stable security definer set search_path = ''
as $function$
begin
  if p_pay.status is distinct from 'pending' or p_pay.paid_at is not null then return 'not_open'; end if;
  if coalesce(p_pay.refunded_amount, 0) > 0 then return 'has_refunds'; end if;
  if p_pay.gift_card_id is not null or p_pay.method = 'gift_card' then return 'gift_card_payment'; end if;
  if p_pay.external_source is not null then return 'external_payment'; end if;
  -- vain maksulinkit (montonio / visma_pay / mobilepay) ja pay_later-rivit; lasku-, kumppanikortti- ym. rivit kuuluvat muille toiminnoille
  if not ((p_pay.method = 'pay_later' and p_pay.provider = 'manual')
          or (p_pay.method in ('montonio', 'visma_pay', 'mobilepay') and p_pay.provider = p_pay.method)) then
    return 'unsupported_method';
  end if;
  -- kesken oleva verkkomaksu (sama sääntö kuin _close_cancelled_order_links: provider_ref + _order_mp_inflight); Visma Pay: viimeisen tunnin aikana päivitetty yritys
  if p_pay.provider_ref is not null and p_pay.provider in ('mobilepay', 'montonio') and booking._order_mp_inflight(p_pay.order_id) then
    return 'payment_in_flight';
  end if;
  if p_pay.provider_ref is not null and p_pay.provider = 'visma_pay' and coalesce(p_pay.updated_at, p_pay.created_at) > now() - interval '60 minutes' then
    return 'payment_in_flight';
  end if;
  return null;
end $function$;

-- 1b) Perumisen toteutus (ei tarkistuksia; kutsujan on kutsuttava _payment_cancel_block). Ei ulkoisia kutsuja. Kutsuja päivittää tilauksen maksutilan (_refresh_order_payment).
create function booking._cancel_open_payment(p_payment_id bigint, p_reason text, p_source text, p_actor text) returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare r booking.payments; v_kind text;
begin
  update booking.payments p
     set status = 'cancelled',
         note = concat_ws(' | ', p.note, 'peruttu (' || coalesce(p_source, 'svc') || '): ' || left(coalesce(p_reason, ''), 300)),
         raw = coalesce(case when jsonb_typeof(p.raw) = 'object' then p.raw end, '{}'::jsonb)
               || jsonb_build_object('booking_383', jsonb_build_object('prev_status', p.status, 'at', now(), 'source', p_source, 'by', p_actor))
   where p.id = p_payment_id and p.status = 'pending'
  returning * into r;
  if not found then perform booking._err('not_open', 'Maksu ei ole avoin'); end if;
  v_kind := case when r.method = 'pay_later' then 'pay_later' else 'payment_link' end;
  return jsonb_build_object('payment_id', r.id, 'method', r.method, 'provider', r.provider, 'kind', v_kind, 'amount', r.amount, 'prev_status', 'pending');
end $function$;

revoke all on function booking._payment_cancel_block(booking.payments) from public, anon, authenticated;
revoke all on function booking._cancel_open_payment(bigint, text, text, text) from public, anon, authenticated;

-- ============================================================
-- 2) svc_cancel_payment
-- ============================================================
create function booking.svc_cancel_payment(
  p_payment_id bigint,
  p_note text,
  p_actor text,
  p_preview boolean default true,
  p_idempotency_key text default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor text;
  v_note text;
  v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_preview boolean := coalesce(p_preview, true);
  pay booking.payments;
  o booking.orders;
  v_block text;
  v_bal jsonb;
  v_kind text;
  v_prev jsonb;
  v_req jsonb;
  v_out jsonb;
  v_res jsonb;
  v_mail0 bigint;
  v_mail1 bigint;
  v_status_after text;
begin
  v_actor := booking._svc_bot_args(p_note, p_actor);
  v_note := btrim(p_note);
  if char_length(v_note) > 500 then perform booking._err('note_too_long', 'Syy saa olla enintään 500 merkkiä'); end if;
  if p_payment_id is null then perform booking._err('payment_not_found', 'Maksua ei löydy'); end if;
  if v_key is not null and (char_length(v_key) > 100 or v_key !~ '^[A-Za-z0-9_.:-]+$') then
    perform booking._err('invalid_param', 'Idempotenssiavain: enintään 100 merkkiä (A-Z, a-z, 0-9, _ . : -)');
  end if;
  if not v_preview and v_key is null then
    perform booking._err('key_required', 'Anna idempotenssiavain (p_idempotency_key), kun p_preview = false');
  end if;

  select * into pay from booking.payments where id = p_payment_id;
  if not found then perform booking._err('payment_not_found', 'Maksua ei löydy'); end if;
  -- Lukitus: tilaus ensin, sitten maksu (kuten _change_product_apply)
  select * into o from booking.orders where id = pay.order_id for update;
  if not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  select * into pay from booking.payments where id = p_payment_id for update;

  v_req := jsonb_build_object('payment_id', p_payment_id);
  if v_key is not null and not v_preview then
    v_prev := o.external_meta -> 'pay_cancel_keys' -> v_key;
    if v_prev is not null then
      if v_prev -> 'req' is not distinct from v_req then
        return v_prev - 'req' || jsonb_build_object('ok', true, 'idempotent', true, 'preview', false, 'email_queued', false);
      end if;
      perform booking._err('idempotency_conflict', 'Idempotenssiavain on jo käytetty eri parametreilla');
    end if;
  end if;

  if o.external_source is not null then perform booking._err('order_not_editable', 'Tuodun (Johku) tilauksen maksuja ei peruta täältä'); end if;
  if booking._order_invoice_locked(o.id) or o.payment_status = 'invoiced' then
    perform booking._err('order_invoiced', 'Tilaus on laskutettu: rivejä ja maksuja ei voi muuttaa. Tee korjaus hyvityslaskulla.');
  end if;
  if o.status not in ('pending', 'confirmed', 'completed') then
    perform booking._err('order_not_editable', 'Perutun tai vanhentuneen tilauksen maksuja ei peruta täältä (tila ' || o.status || ')');
  end if;

  v_block := booking._payment_cancel_block(pay);
  if v_block is not null then
    perform booking._err(v_block, case v_block
      when 'not_open' then 'Vain avoimen (pending) maksun voi perua (maksun tila ' || pay.status || ')'
      when 'has_refunds' then 'Maksulla on hyvityksiä: ei peruta'
      when 'gift_card_payment' then 'Lahjakorttimaksua ei peruta tällä toiminnolla'
      when 'external_payment' then 'Ulkoisen maksun riviä ei peruta tällä toiminnolla'
      when 'unsupported_method' then 'Vain maksulinkin (Montonio / Visma Pay / MobilePay) tai pay_later-rivin voi perua (maksutapa ' || pay.method || ')'
      when 'payment_in_flight' then 'Verkkomaksu on kesken: odota maksun valmistumista tai tarkista tilanne ennen perumista'
      else 'Maksua ei voi perua' end);
  end if;

  v_kind := case when pay.method = 'pay_later' then 'pay_later' else 'payment_link' end;
  v_bal := booking._order_balance(o.id);
  v_out := jsonb_build_object(
    'ok', true,
    'payment_id', pay.id,
    'order_id', o.id,
    'order_no', o.order_no,
    'method', pay.method,
    'provider', pay.provider,
    'kind', v_kind,
    'amount', pay.amount,
    'link_expires_at', pay.link_expires_at,
    'from_status', pay.status,
    'to_status', 'cancelled',
    'order_status', o.status,
    'order_payment_status', o.payment_status,
    'order_total', o.total_gross,
    'net_paid', v_bal -> 'net_paid',
    'unpaid', v_bal -> 'unpaid',
    'balance_remains', (v_bal ->> 'unpaid')::numeric > 0.004,
    'email_queued', false);

  if v_preview then
    return v_out || jsonb_build_object('preview', true, 'idempotent', false);
  end if;

  select count(*) into v_mail0 from booking.email_outbox;
  v_res := booking._cancel_open_payment(pay.id, v_note, 'svc_cancel_payment', v_actor);
  perform booking._refresh_order_payment(o.id);
  select count(*) into v_mail1 from booking.email_outbox;
  if v_mail1 is distinct from v_mail0 then
    perform booking._err('email_guard', 'Odottamaton sähköpostijono: toiminto peruttu');
  end if;
  select payment_status into v_status_after from booking.orders where id = o.id;

  perform booking._svc_bot_note(o.id, v_actor,
    'maksu #' || pay.id || ' (' || pay.method || ', ' || pay.amount || ' €) peruttu. Syy: ' || v_note);
  perform booking._svc_bot_audit(
    'SVC_CANCEL_PAYMENT', 'payments', pay.id::text,
    jsonb_build_object('status', pay.status, 'method', pay.method, 'provider', pay.provider, 'amount', pay.amount,
                       'order_payment_status', o.payment_status),
    jsonb_build_object('status', 'cancelled', 'kind', v_kind, 'order_payment_status', v_status_after, 'by', v_actor, 'note', v_note,
                       'idempotency_key', v_key, 'order_no', o.order_no));

  v_out := v_out || jsonb_build_object('preview', false, 'idempotent', false, 'status', 'cancelled', 'order_payment_status_after', v_status_after);

  if v_key is not null then
    update booking.orders
       set external_meta = coalesce(external_meta, '{}'::jsonb)
             || jsonb_build_object('pay_cancel_keys', coalesce(external_meta -> 'pay_cancel_keys', '{}'::jsonb)
                  || jsonb_build_object(v_key, v_out || jsonb_build_object('req', v_req, 'at', now(), 'by', v_actor)))
     where id = o.id;
  end if;

  return v_out;
end
$function$;

revoke all on function booking.svc_cancel_payment(bigint, text, text, boolean, text) from public, anon, authenticated;
grant execute on function booking.svc_cancel_payment(bigint, text, text, boolean, text) to service_role;
comment on function booking.svc_cancel_payment(bigint, text, text, boolean, text) is
  'booking_383: peruu vain avoimen (pending) maksulinkin (Montonio/Visma Pay/MobilePay) tai pay_later-rivin. Ei maksettuun, hyvitettyyn, laskutettuun, kesken olevaan tai muuhun riviin; ei ulkoisia kutsuja eikä sähköposteja. p_preview oletus true; idempotenssiavain pakollinen kirjoituksessa. Vain service_role.';

-- ============================================================
-- 3) _change_product_quote (resurssilegit sallitaan; vapautettavat legit ja tarpeettomat avoimet maksut esikatseluun)
-- ============================================================
CREATE OR REPLACE FUNCTION booking._change_product_quote(p_reservation_id bigint, p_rule_id bigint, p_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  res booking.reservations; o booking.orders; it booking.order_items; rs record; p kb.products; pr record;
  v_code text; v_msg text; v_other numeric; v_addons numeric; v_new numeric; v_bal jsonb; v_net numeric; v_paid_any boolean;
  v_open_link boolean; v_old_prod text; v_old_rule text; v_new_rule text; v_horizon int; v_today date;
  v_cancel_ids bigint[] := '{}'; v_inflight boolean := false; v_legs jsonb; v_block text; pq booking.payments;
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
  -- booking_383: resurssilegit (hoito/rituaali) eivät enää estä vaihtoa: _change_product_apply vapauttaa ne, koska kohdetuote ei vaadi legejä (tarkistus alla)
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
  -- booking_383: vapautettavat resurssilegit ja avoimet maksurivit, jotka vaihto tekisi tarpeettomiksi (ei maksettavaa vaihdon jälkeen)
  select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'role', l.role, 'resource_id', l.resource_id, 'skill', l.skill, 'rule_id', l.rule_id) order by l.id), '[]'::jsonb)
    into v_legs from booking.reservation_legs l where l.reservation_id = res.id;
  if v_new - v_net <= 0.004 then
    for pq in select * from booking.payments y where y.order_id = o.id and y.status = 'pending' order by y.id loop
      v_block := booking._payment_cancel_block(pq);
      if v_block is null then v_cancel_ids := v_cancel_ids || pq.id;
      elsif v_block = 'payment_in_flight' then v_inflight := true; end if;
    end loop;
  end if;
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
    'partial_refunds_enabled', booking._flag_on('partial_refunds_enabled'),
    'legs_to_release', v_legs, 'cancel_open_payment_ids', to_jsonb(v_cancel_ids), 'open_payment_in_flight', v_inflight);
end $function$
;

-- ============================================================
-- 4) _change_product_apply (legien vapautus; tarpeettomien avointen maksujen peruminen)
-- ============================================================
CREATE OR REPLACE FUNCTION booking._change_product_apply(p_reservation_id bigint, p_rule_id bigint, p_date date, p_create_link boolean, p_refund_overpaid boolean, p_refund_reason text, p_notify boolean, p_actor text, p_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  res booking.reservations; v_old booking.reservations; o booking.orders; q jsonb; v_code text; v_msg text; v_total numeric;
  pr record; p kb.products; v_rule bigint; v_order_total numeric; v_info jsonb; v_plan jsonb; v_items bigint[]; v_reason text; v_skip text;
  v_done jsonb := '{"refunds":[],"total":0}'::jsonb; v_pay jsonb; v_pid bigint; v_link jsonb; v_mail boolean := false; v_notified boolean := false;
  v_ids jsonb; v_gp_share boolean;
  v_legs_rel jsonb := '[]'::jsonb; v_cancelled jsonb := '[]'::jsonb; v_block text; pq booking.payments; v_unpaid numeric;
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
  -- booking_383: jos vaihdon jälkeen ei jää maksettavaa, avoin maksulinkki tai pay_later-rivi perutaan (ks. alla); virhe vain kun maksettavaa jää
  if (q ->> 'open_payment_link')::boolean and (q ->> 'to_pay_after')::numeric > 0.004 and not coalesce(p_create_link, false) then
    perform booking._err('open_payment_link', 'Tilauksella on avoin maksulinkki, jonka summa vanhenisi: anna p_create_link = true (vanha linkki korvataan uudella)');
  end if;
  if (q ->> 'open_payment_in_flight')::boolean then
    perform booking._err('open_payment_in_flight', 'Tilauksella on kesken oleva verkkomaksu: odota maksun valmistumista tai tarkista tilanne ennen vaihtoa');
  end if;

  perform booking._clear_staff_overrides();
  perform set_config('booking.svc_overbook', 'off', true);
  v_rule := (q #>> '{new,rule_id}')::bigint;
  select * into p from kb.products where id = (q #>> '{new,product_id}')::bigint;
  -- booking_383: hoito-/rituaalijalat (saunottaja, ryhmä) vapautetaan samalla tavalla kuin svc_move_reservation: legit poistetaan ennen varauksen päivitystä,
  -- jolloin reservations_sync_legs ei siirrä niitä uudelle ajalle. Saunottaja-puute-merkintä (therapist_missing) nollataan.
  select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'role', l.role, 'resource_id', l.resource_id, 'skill', l.skill, 'rule_id', l.rule_id, 'staff_id', l.staff_id) order by l.id), '[]'::jsonb)
    into v_legs_rel from booking.reservation_legs l where l.reservation_id = res.id;
  if jsonb_array_length(v_legs_rel) > 0 then
    delete from booking.reservation_legs where reservation_id = res.id;
    perform booking._svc_bot_note(res.order_id, p_actor, 'varaus ' || res.id || ': hoito-/rituaalijalat vapautettu (' || jsonb_array_length(v_legs_rel) || ' kpl) tuotteen vaihdon yhteydessä');
  end if;
  begin
    update booking.reservations set
      product_id = p.id, rule_id = v_rule, space_id = (q #>> '{new,space_id}')::bigint, mode = q #>> '{new,mode}',
      starts_at = (q #>> '{new,starts_at}')::timestamptz, ends_at = (q #>> '{new,ends_at}')::timestamptz,
      pool_ids = (select x.o_pool_ids from booking._resolve_session(v_rule, p_date, res.persons, false) x),
      claim_offset_min = 0, claim_minutes = null, off_schedule = false, off_schedule_by = null,
      therapist_missing = case when jsonb_array_length(v_legs_rel) > 0 then false else therapist_missing end,
      therapist_exception_at = case when jsonb_array_length(v_legs_rel) > 0 then null else therapist_exception_at end,
      therapist_exception_by = case when jsonb_array_length(v_legs_rel) > 0 then null else therapist_exception_by end,
      therapist_exception_note = case when jsonb_array_length(v_legs_rel) > 0 then null else therapist_exception_note end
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
                                              'vat_rate', p.vat_rate, 'old_vat_rate', q #> '{old,vat_rate}', 'legs_released', v_legs_rel));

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
      if (q ->> 'open_payment_link')::boolean and (q ->> 'to_pay_after')::numeric > 0.004 then
        perform booking._err('open_payment_link', 'Tilauksella on avoin maksulinkki, mutta vaihdon jälkeen ei ole maksettavaa: vanhaa linkkiä ei voi korvata. Vaihda hallinnan kautta.');
      end if;
    end;
  end if;

  -- booking_383: ei maksettavaa vaihdon jälkeen → tarpeettomat avoimet maksulinkit ja pay_later-rivit perutaan (sama tapa kuin _close_cancelled_order_links /
  -- _create_link_payment: status cancelled + huomautus, ei ulkoisia kutsuja, ei sähköposteja). Maksettuihin, hyvitettyihin, kesken oleviin ja muihin riveihin ei kosketa.
  v_unpaid := (booking._order_balance(o.id) ->> 'unpaid')::numeric;
  if v_unpaid <= 0.004 then
    for pq in select * from booking.payments y where y.order_id = o.id and y.status = 'pending' order by y.id loop
      v_block := booking._payment_cancel_block(pq);
      if v_block is null then
        v_cancelled := v_cancelled || booking._cancel_open_payment(pq.id, 'tuotteen vaihto: ei maksettavaa vaihdon jälkeen. ' || coalesce(p_note, ''), 'svc_change_product', p_actor);
      elsif v_block = 'payment_in_flight' then
        perform booking._err('open_payment_in_flight', 'Tilauksella on kesken oleva verkkomaksu: odota maksun valmistumista tai tarkista tilanne ennen vaihtoa');
      end if;
    end loop;
    if jsonb_array_length(v_cancelled) > 0 then
      perform booking._refresh_order_payment(o.id);
      select * into o from booking.orders where id = res.order_id;
      insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
      values (null, 'bot', 'orders', o.id::text, 'SVC_CHANGE_PRODUCT_CANCEL_PAYMENTS', null,
              jsonb_build_object('cancelled', v_cancelled, 'reservation_id', res.id, 'by', p_actor, 'note', p_note));
      perform booking._svc_bot_note(o.id, p_actor, 'tuotteen vaihto: ' || jsonb_array_length(v_cancelled) || ' tarpeetonta avointa maksua peruttu (maksu '
        || (select string_agg('#' || (e ->> 'payment_id') || ' ' || (e ->> 'amount') || ' €', ', ') from jsonb_array_elements(v_cancelled) e) || ')');
    end if;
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
           'notified', v_notified, 'legs_released', v_legs_rel, 'cancelled_payments', v_cancelled, 'balance', booking._order_balance(o.id));
end $function$
;

comment on function booking._payment_cancel_block(booking.payments) is 'booking_383: null = maksurivin voi perua, muuten syykoodi (not_open, has_refunds, gift_card_payment, external_payment, unsupported_method, payment_in_flight).';
comment on function booking._cancel_open_payment(bigint, text, text, text) is 'booking_383: asettaa avoimen maksurivin cancelled-tilaan (ei tarkistuksia, ei ulkoisia kutsuja); kutsuja tarkistaa _payment_cancel_block ja päivittää tilauksen maksutilan.';
