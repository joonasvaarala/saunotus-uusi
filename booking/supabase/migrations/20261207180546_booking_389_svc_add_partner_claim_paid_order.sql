-- booking_389: svc_add_partner_claim_paid_order
-- Kirjaa kumppanilahjakortin (Elämyslahjat / Kokemuskauppa / Offerilla) JO MAKSETULLE tilaukselle:
--   1) voucher_claims-rivi suoraan tilaan redeemed (kuten normaalissa lunastuksessa: resolved_by 'bot'),
--   2) maksu samalla maksutavalla kuin normaalissa lunastuksessa (_vc_method -> partner_voucher_<lähde>), provider manual,
--      maksurivit (payment_lines) tilauksen riveille -> kuitti syntyy samalla polulla (payments_paid_trg -> _on_payment_paid,
--      partner_voucher_accounted=true: kuitti kirjanpitoon, ei kuittisähköpostia),
--   3) ylimaksu (maksetut - palautetut - tilauksen summa) palautetaan p_refund_payment_id-maksusta samalla mekanismilla kuin
--      svc_refund_payment: _refund_allocate -> _do_refunds(notify=false) -> admin_refund. Verkkomaksu (Montonio live) jää
--      refunds-riville status 'requested'; booking_refund_dispatch-cron (*/5) kutsuu refund-dispatch-funktiota, joka noutaa rivin
--      montonio_refund_claim():lla ja lähettää hyvityksen Montonioon.
-- Syy hyvitykselle: 'Kumppanikortti kirjattu jälkikäteen: ylimaksun palautus'.
-- Ei asiakasviestiä (refunds.notify_customer=false, kuittisähköposti ohitetaan; funktio varmistaa email_outbox-jonon ennallaan).
-- Tilauksen payment_status pysyy 'paid' (Montonio-hyvityksen valmistuttua järjestelmä päivittää sen normaalisti).
-- Parametri on p_order_no (tilausnumero, esim. 15218), kuten muissa svc-funktioissa — EI sisäinen orders.id.
-- p_preview oletus true: ei kirjoita mitään. Idempotenssi: avain tallennetaan orders.external_meta.pc_paid_keys.
-- Vain service_role.

-- Numero 389 varattu PR:ää tehdessä; ajettu: DEV 20261207180522, PROD 20261207180546.
-- Rollback: rollbacks/20261207180546_booking_389_ROLLBACK.sql
CREATE OR REPLACE FUNCTION booking.svc_add_partner_claim_paid_order(
  p_order_no bigint,
  p_code text,
  p_source text,
  p_value numeric,
  p_value_card boolean DEFAULT false,
  p_partner_ref text DEFAULT NULL,
  p_note text DEFAULT NULL,
  p_actor text DEFAULT NULL,
  p_refund_payment_id bigint DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL,
  p_preview boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_reason constant text := 'Kumppanikortti kirjattu jälkikäteen: ylimaksun palautus';
  v_actor text;
  v_note text;
  v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_preview boolean := coalesce(p_preview, true);
  v_code text;
  v_src text;
  v_ref text;
  v_card boolean := coalesce(p_value_card, false);
  v_method text;
  o booking.orders;
  cu booking.customers;
  x booking.voucher_claims;
  pay booking.payments;
  v_pay_id bigint;
  v_pay_provider text;
  v_pay_method text;
  v_req jsonb;
  v_prev jsonb;
  v_paid_net numeric;
  v_open_ref numeric;
  v_over_before numeric;
  v_over_after numeric;
  v_cap numeric := 0;
  v_refund numeric := 0;
  v_mode text;
  v_online boolean := false;
  v_plan jsonb;
  v_plan_sum numeric;
  v_done jsonb;
  v_res bigint;
  v_cid bigint;
  v_pid bigint;
  v_left numeric;
  v_use numeric;
  it record;
  v_big record;
  v_ts text := to_char(now() at time zone booking._tz(), 'YYYY-MM-DD HH24:MI');
  v_label text;
  v_mail0 bigint;
  v_mail1 bigint;
  v_links0 bigint;
  v_links1 bigint;
  v_paid_after numeric;
  v_open_after numeric;
  v_rc record;
  v_refund_ids jsonb := '[]'::jsonb;
  v_ref_info jsonb;
  v_pay_json jsonb;
  v_out jsonb;
  v_mech text;
BEGIN
  -- syötteet
  v_actor := booking._svc_bot_args(p_note, p_actor);
  v_note := btrim(p_note);
  IF char_length(v_note) > 700 THEN perform booking._err('invalid_note', 'Muistiinpano enintään 700 merkkiä'); END IF;
  IF p_order_no IS NULL THEN perform booking._err('not_found', 'Tilausta ei löydy'); END IF;
  IF v_key IS NOT NULL AND (char_length(v_key) > 100 OR v_key !~ '^[A-Za-z0-9_.:-]+$') THEN
    perform booking._err('invalid_param', 'Idempotenssiavain: enintään 100 merkkiä (A-Z, a-z, 0-9, _ . : -)');
  END IF;
  IF NOT v_preview AND v_key IS NULL THEN
    perform booking._err('key_required', 'Anna idempotenssiavain (p_idempotency_key), kun p_preview = false');
  END IF;
  v_code := booking.gift_code_norm(p_code);
  IF v_code !~ '^[A-Z0-9]{6,24}$' THEN perform booking._err('invalid_code', 'Koodin muoto ei kelpaa'); END IF;
  v_src := lower(btrim(coalesce(p_source, '')));
  IF v_src NOT IN ('elamyslahjat', 'kokemuskauppa', 'offerilla') THEN
    perform booking._err('invalid_source', 'source on elamyslahjat, kokemuskauppa tai offerilla');
  END IF;
  IF p_value IS NULL OR p_value <= 0 OR p_value > 10000 OR p_value <> round(p_value, 2) THEN
    perform booking._err('invalid_amount', 'Kortin arvon pitää olla yli 0 € (enintään 10000 €, enintään 2 desimaalia)');
  END IF;
  v_ref := left(coalesce(nullif(btrim(coalesce(p_partner_ref, '')), ''), v_code), 200);
  v_method := booking._vc_method(v_src);

  -- tilaus
  SELECT * INTO o FROM booking.orders WHERE order_no = p_order_no FOR UPDATE;
  IF NOT found THEN perform booking._err('not_found', 'Tilausta ei löydy'); END IF;

  -- idempotenssi (ennen tilatarkistusta: ensimmäisen ajon jälkeen maksutila voi olla jo muuttunut)
  v_req := jsonb_build_object('code', v_code, 'source', v_src, 'value', p_value, 'value_card', v_card,
                              'partner_ref', v_ref, 'refund_payment_id', p_refund_payment_id);
  IF v_key IS NOT NULL AND NOT v_preview THEN
    v_prev := o.external_meta -> 'pc_paid_keys' -> v_key;
    IF v_prev IS NOT NULL THEN
      IF v_prev -> 'req' IS NOT DISTINCT FROM v_req THEN
        RETURN (v_prev - 'req') || jsonb_build_object('ok', true, 'idempotent', true, 'preview', false, 'email_queued', false);
      END IF;
      perform booking._err('idempotency_conflict', 'Idempotenssiavain on jo käytetty eri parametreilla');
    END IF;
  END IF;

  IF o.status NOT IN ('confirmed', 'completed') OR o.payment_status IS DISTINCT FROM 'paid' THEN
    perform booking._err('invalid_order_state',
      format('Tilaus ei ole maksettu (tila %s, maksutila %s). Maksamattomalle tilaukselle käytä svc_add_partner_claims', o.status, o.payment_status));
  END IF;
  IF o.external_source IS NOT NULL THEN perform booking._err('external_order', 'Tuontitilausta ei muuteta'); END IF;
  IF booking._order_invoice_locked(o.id) THEN
    perform booking._err('order_invoiced', 'Tilaus on laskutettu: rivejä ja maksuja ei voi muuttaa. Tee korjaus hyvityslaskulla.');
  END IF;

  -- koodi: ei jo käytössä missään claimissa, ei oma lahjakortti
  SELECT * INTO x FROM booking.voucher_claims c
   WHERE (c.code = v_code OR upper(coalesce(c.partner_ref, '')) = v_code) AND c.status IN ('open', 'processing', 'redeemed', 'problem')
   ORDER BY c.id LIMIT 1;
  IF found THEN
    perform booking._err('duplicate_code', format('Koodi %s on jo käytössä (pyyntö #%s, %s)%s', booking._vc_mask(v_code), x.id, x.status,
                         CASE WHEN x.order_id = o.id THEN ' tällä tilauksella' ELSE ' toisella tilauksella' END));
  END IF;
  IF EXISTS (SELECT 1 FROM booking.gift_cards g WHERE g.code = v_code AND g.status NOT IN ('cancelled', 'pending_payment')) THEN
    perform booking._err('use_own_card', 'Koodi ' || booking._vc_mask(v_code) || ' on oma lahjakortti: käytä lahjakortin lunastusta');
  END IF;
  IF EXISTS (SELECT 1 FROM booking.voucher_claims c WHERE c.order_id = o.id AND c.status IN ('open', 'processing', 'problem')) THEN
    perform booking._err('open_voucher_claims', 'Tilauksella on käsittelemätön lahjakorttipyyntö; selvitä se ensin');
  END IF;

  -- ylimaksu: maksetut - palautetut (myös kesken olevat) - tilauksen summa
  SELECT coalesce(sum(p.amount - p.refunded_amount), 0) INTO v_paid_net
    FROM booking.payments p WHERE p.order_id = o.id AND p.status IN ('paid', 'partially_refunded');
  SELECT coalesce(sum(f.amount), 0) INTO v_open_ref
    FROM booking.refunds f WHERE f.order_id = o.id AND f.status IN ('requested', 'processing');
  v_over_before := round(v_paid_net - v_open_ref - o.total_gross, 2);
  v_over_after := round(v_over_before + p_value, 2);

  -- palautus-maksu
  IF p_refund_payment_id IS NOT NULL THEN
    SELECT * INTO pay FROM booking.payments WHERE id = p_refund_payment_id AND order_id = o.id FOR UPDATE;
    IF NOT found THEN perform booking._err('payment_not_found', 'Maksua ' || p_refund_payment_id || ' ei löydy tältä tilaukselta'); END IF;
    v_pay_id := pay.id; v_pay_provider := pay.provider; v_pay_method := pay.method;
    IF pay.status NOT IN ('paid', 'partially_refunded') THEN
      perform booking._err('refund_not_allowed', 'Maksu ' || pay.id || ' ei ole maksettu (tila ' || pay.status || '): ei hyvitettävissä');
    END IF;
    IF pay.external_source IS NOT NULL THEN perform booking._err('refund_not_allowed', 'Tuontimaksua ei hyvitetä tällä toiminnolla'); END IF;
    IF pay.gift_card_id IS NOT NULL OR pay.method = 'gift_card' OR booking._is_partner_method(pay.method) OR pay.method = 'invoice' THEN
      perform booking._err('payment_not_refundable', 'Maksu ' || pay.id || ' (' || pay.method || ') ei ole rahamaksu: lahjakortti-, kumppani- ja laskumaksua ei hyvitetä rahana');
    END IF;
    v_online := pay.provider <> 'manual';
    SELECT c.mode INTO v_mode FROM booking.integration_config c WHERE c.key = replace(pay.provider, '_', '');
    IF v_online AND coalesce(v_mode, 'off') = 'off' THEN
      perform booking._err('refund_provider_off', 'Verkkomaksun hyvitys ei ole käytössä (' || pay.provider || '): hyvitä käsin hallinnasta');
    END IF;
    v_cap := round(pay.amount - pay.refunded_amount
              - coalesce((SELECT sum(f.amount) FROM booking.refunds f WHERE f.payment_id = pay.id AND f.status IN ('requested', 'processing')), 0), 2);
    v_refund := round(least(greatest(v_over_after, 0), greatest(v_cap, 0)), 2);
    IF v_refund < 0.05 THEN v_refund := 0; END IF;
  END IF;

  v_mech := CASE
    WHEN v_refund = 0 THEN NULL
    WHEN v_online THEN 'refunds-rivi status requested; booking_refund_dispatch-cron (*/5 min) -> refund-dispatch -> montonio_refund_claim() -> ' || v_pay_provider || '-hyvitys; valmistuttua montonio_refund_complete päivittää maksun ja tilauksen'
    ELSE 'käsin kirjattu hyvitys (provider manual): kirjautuu heti tehdyksi' END;

  -- hyvityksen jako previewssä: kortin vaikutus simuloidaan pienentämällä tilauksen summaa kortin arvolla (sama ylimaksu ja katto kuin kirjauksen jälkeen)
  IF v_refund > 0 AND v_preview THEN
    v_plan := booking._refund_allocate(o.id, v_refund, v_pay_id, NULL::bigint[], round(o.total_gross - p_value, 2));
    SELECT coalesce(sum((e ->> 'amount')::numeric), 0) INTO v_plan_sum FROM jsonb_array_elements(v_plan) e;
    IF abs(v_plan_sum - v_refund) > 0.004 THEN
      perform booking._err('refund_allocation_mismatch', format('Hyvitystä %s € ei voitu jakaa kokonaan (jaettu %s €)', v_refund, v_plan_sum));
    END IF;
  END IF;

  SELECT * INTO cu FROM booking.customers WHERE id = o.customer_id;
  v_label := coalesce((SELECT pm.label FROM booking.payment_methods pm WHERE pm.code = v_method), 'Kumppanin lahjakortti (' || booking._vc_source_label(v_src) || ')');

  v_ref_info := jsonb_build_object(
    'payment_id', v_pay_id, 'provider', v_pay_provider, 'method', v_pay_method, 'payment_cap', v_cap,
    'amount', v_refund, 'reason', CASE WHEN v_refund > 0 THEN v_reason END,
    'mechanism', v_mech, 'customer_notified', false);

  IF v_preview THEN
    RETURN jsonb_build_object(
      'ok', true, 'preview', true, 'idempotent', false, 'order_no', o.order_no, 'order_id', o.id,
      'claim', jsonb_build_object('source', v_src, 'code_masked', booking._vc_mask(v_code), 'partner_ref', v_ref, 'amount', p_value, 'voucher_value', p_value,
                                  'value_card', v_card, 'status', 'redeemed', 'resolved_by', 'bot'),
      'payment', jsonb_build_object('method', v_method, 'label', v_label, 'provider', 'manual', 'amount', p_value, 'status', 'paid'),
      'overpayment', jsonb_build_object('total', o.total_gross, 'paid_net_before', v_paid_net, 'open_refunds', v_open_ref,
                                        'overpaid_before', v_over_before, 'paid_net_after', v_paid_net + p_value, 'overpaid_after', v_over_after,
                                        'refund_amount', v_refund, 'overpaid_left_after_refund', round(v_over_after - v_refund, 2)),
      'refund', CASE WHEN p_refund_payment_id IS NULL THEN NULL ELSE v_ref_info END,
      'payment_status_before', o.payment_status, 'payment_status_after', 'paid',
      'email_queued', false, 'customer_message', false);
  END IF;

  -- ===== kirjoitus =====
  SELECT count(*) INTO v_mail0 FROM booking.email_outbox e WHERE e.order_id = o.id AND e.status <> 'skipped';
  SELECT count(*) INTO v_links0 FROM booking.payments p WHERE p.order_id = o.id AND p.provider <> 'manual';
  SELECT r.id INTO v_res FROM booking.reservations r WHERE r.order_id = o.id AND r.status IN ('pending', 'confirmed') AND r.hidden_at IS NULL ORDER BY r.starts_at LIMIT 1;

  -- 1) claim suoraan lunastettuna
  BEGIN
    INSERT INTO booking.voucher_claims(order_id, reservation_id, order_item_id, code, source, source_suggested, status, customer_name, customer_email, customer_phone, locale,
                                       voucher_value, amount, partner_ref, value_card, needs_review, resolved_at, resolved_by, last_checked_at, notes)
    VALUES (o.id, v_res, NULL, v_code, v_src, booking._vc_guess(v_code) ->> 'source', 'redeemed', cu.name, cu.email, cu.phone,
            CASE WHEN o.locale IN ('fi', 'en', 'sv') THEN o.locale ELSE 'fi' END,
            p_value, p_value, v_ref, v_card, false, now(), 'bot', now(),
            v_ts || ' bot: ' || v_actor || ' kirjasi kumppanikortin jo maksetulle tilaukselle (svc_add_partner_claim_paid_order): ' || v_note)
    RETURNING id INTO v_cid;
  EXCEPTION WHEN unique_violation THEN
    perform booking._err('duplicate_code', 'Koodi ' || booking._vc_mask(v_code) || ' on jo käytössä');
  END;

  -- 2) maksu samalla tavalla kuin _vc_pay: pending -> rivit -> paid (kuitti payments_paid_trg:n kautta)
  INSERT INTO booking.payments(order_id, method, provider, status, amount, note, created_by)
  VALUES (o.id, v_method, 'manual', 'pending', p_value,
          concat_ws(' | ', v_label || ' ' || booking._vc_mask(v_code), 'pyyntö #' || v_cid, v_ref, 'kirjattu jälkikäteen maksetulle tilaukselle'), auth.uid())
  RETURNING id INTO v_pid;

  v_left := p_value;
  FOR it IN SELECT i.id, i.product_name, i.kind, i.quantity, i.line_total_gross, i.vat_rate
              FROM booking.order_items i WHERE i.order_id = o.id AND i.line_total_gross > 0 ORDER BY i.id LOOP
    EXIT WHEN v_left <= 0.004;
    v_use := least(it.line_total_gross, v_left);
    INSERT INTO booking.payment_lines(payment_id, order_item_id, description, kind, quantity, amount_gross, vat_rate)
    VALUES (v_pid, it.id, it.product_name, it.kind, CASE WHEN v_use = it.line_total_gross THEN it.quantity ELSE 1 END, v_use, it.vat_rate);
    v_left := v_left - v_use;
  END LOOP;
  IF v_left > 0.004 THEN   -- kortti ylittää rivien summan: ylimenevä osuus suurimman rivin verokannalla (kuten _alloc_payment_lines)
    SELECT i.vat_rate INTO v_big FROM booking.order_items i WHERE i.order_id = o.id ORDER BY i.line_total_gross DESC, i.id LIMIT 1;
    INSERT INTO booking.payment_lines(payment_id, order_item_id, description, kind, quantity, amount_gross, vat_rate)
    VALUES (v_pid, NULL, 'Maksu', 'other', 1, v_left, coalesce(v_big.vat_rate, 25.5));
  END IF;

  UPDATE booking.payments SET status = 'paid', paid_at = now() WHERE id = v_pid;   -- kuitti vain kirjanpitoon (partner_voucher_accounted)
  PERFORM booking._sync_placeholder(o.id);
  PERFORM booking._refresh_order_payment(o.id);
  UPDATE booking.voucher_claims SET payment_id = v_pid WHERE id = v_cid;

  -- 3) ylimaksun palautus samalla mekanismilla kuin svc_refund_payment
  IF v_refund > 0 THEN
    v_plan := booking._refund_allocate(o.id, v_refund, v_pay_id, NULL::bigint[]);
    SELECT coalesce(sum((e ->> 'amount')::numeric), 0) INTO v_plan_sum FROM jsonb_array_elements(v_plan) e;
    IF abs(v_plan_sum - v_refund) > 0.004 THEN
      perform booking._err('refund_allocation_mismatch', format('Hyvitystä %s € ei voitu jakaa kokonaan (jaettu %s €)', v_refund, v_plan_sum));
    END IF;
    PERFORM booking._svc_ctx_begin();
    v_done := booking._do_refunds(v_plan, v_reason, false);
    PERFORM booking._svc_ctx_end();
    v_refund_ids := coalesce((SELECT jsonb_agg(e -> 'refund_id') FROM jsonb_array_elements(v_done -> 'refunds') e), '[]'::jsonb);
    v_ref_info := v_ref_info || jsonb_build_object('refund_ids', v_refund_ids, 'refunds', v_done -> 'refunds',
                    'status', (SELECT f.status FROM booking.refunds f WHERE f.id = (v_refund_ids ->> 0)::bigint),
                    'notify_customer', (SELECT f.notify_customer FROM booking.refunds f WHERE f.id = (v_refund_ids ->> 0)::bigint));
  END IF;

  -- varmistukset
  SELECT * INTO o FROM booking.orders WHERE id = o.id;
  SELECT coalesce(sum(p.amount - p.refunded_amount), 0) INTO v_paid_after FROM booking.payments p WHERE p.order_id = o.id AND p.status IN ('paid', 'partially_refunded');
  SELECT coalesce(sum(f.amount), 0) INTO v_open_after FROM booking.refunds f WHERE f.order_id = o.id AND f.status IN ('requested', 'processing');
  IF v_paid_after - v_open_after < o.total_gross - 0.004 THEN
    perform booking._err('underpaid_after_change', format('Tilaus jäisi alimaksetuksi (maksettu %s, kesken olevat hyvitykset %s, hinta %s); muutos peruttu', v_paid_after, v_open_after, o.total_gross));
  END IF;
  IF o.payment_status NOT IN ('paid', 'partially_refunded') OR (o.payment_status = 'partially_refunded' AND v_refund = 0) THEN
    perform booking._err('payment_status_changed', 'Tilauksen maksutila olisi ' || o.payment_status || '; muutos peruttu');
  END IF;
  IF EXISTS (SELECT 1 FROM booking.payments p WHERE p.order_id = o.id AND p.status = 'pending' AND p.id = v_pid) THEN
    perform booking._err('payment_not_paid', 'Kumppanimaksu ei päätynyt tilaan paid; muutos peruttu');
  END IF;
  SELECT count(*) INTO v_mail1 FROM booking.email_outbox e WHERE e.order_id = o.id AND e.status <> 'skipped';
  SELECT count(*) INTO v_links1 FROM booking.payments p WHERE p.order_id = o.id AND p.provider <> 'manual';
  IF v_mail1 IS DISTINCT FROM v_mail0 THEN perform booking._err('email_queued', 'Toiminto ei saa jonottaa sähköpostia; muutos peruttu'); END IF;
  IF v_links1 IS DISTINCT FROM v_links0 THEN perform booking._err('link_created', 'Toiminto ei saa luoda maksulinkkiä; muutos peruttu'); END IF;

  SELECT * INTO x FROM booking.voucher_claims WHERE id = v_cid;
  SELECT r.id, r.receipt_no INTO v_rc FROM booking.receipts r WHERE r.payment_id = v_pid ORDER BY r.id LIMIT 1;

  PERFORM booking._svc_bot_note(o.id, v_actor,
    'kumppanikortti ' || booking._vc_mask(v_code) || ' (' || v_src || ') ' || p_value || ' € kirjattu jo maksetulle tilaukselle: claim #' || v_cid || ', maksu #' || v_pid
    || CASE WHEN v_refund > 0 THEN '; ylimaksu ' || v_refund || ' € palautetaan maksusta #' || v_pay_id || ' (' || v_pay_provider || '), hyvitys ' || v_refund_ids::text
            WHEN v_over_after > 0.004 THEN '; ylimaksu ' || v_over_after || ' € jäi palauttamatta (ei p_refund_payment_id:tä)' ELSE '' END
    || '. Syy: ' || v_note);
  PERFORM booking._svc_bot_audit('SVC_PARTNER_CLAIM_PAID_ORDER', 'orders', o.id::text,
    jsonb_build_object('order_no', o.order_no, 'payment_status', 'paid', 'paid_net', v_paid_net, 'total', o.total_gross),
    jsonb_build_object('order_no', o.order_no, 'by', v_actor, 'note', v_note, 'claim_id', v_cid, 'payment_id', v_pid, 'receipt_id', v_rc.id,
                       'source', v_src, 'code_masked', booking._vc_mask(v_code), 'value', p_value, 'value_card', v_card,
                       'overpaid_after', v_over_after, 'refund_payment_id', p_refund_payment_id, 'refund_amount', v_refund, 'refund_ids', v_refund_ids,
                       'idempotency_key', v_key, 'payment_status', o.payment_status));

  v_out := jsonb_build_object(
    'ok', true, 'preview', false, 'idempotent', false, 'order_no', o.order_no, 'order_id', o.id,
    'claim', jsonb_build_object('id', x.id, 'status', x.status, 'source', x.source, 'code_masked', booking._vc_mask(x.code), 'partner_ref', x.partner_ref,
                                'amount', x.amount, 'voucher_value', x.voucher_value, 'value_card', x.value_card, 'payment_id', x.payment_id, 'resolved_by', x.resolved_by),
    'payment', jsonb_build_object('id', v_pid, 'method', v_method, 'amount', p_value, 'status', 'paid', 'receipt_id', v_rc.id, 'receipt_no', v_rc.receipt_no),
    'overpayment', jsonb_build_object('total', o.total_gross, 'paid_net_before', v_paid_net, 'overpaid_before', v_over_before, 'overpaid_after', v_over_after,
                                      'refund_amount', v_refund, 'overpaid_left_after_refund', round(v_over_after - v_refund, 2)),
    'refund', CASE WHEN p_refund_payment_id IS NULL THEN NULL ELSE v_ref_info END,
    'payment_status', o.payment_status, 'balance', booking._order_balance(o.id),
    'email_queued', false, 'customer_message', false);

  UPDATE booking.orders
     SET external_meta = coalesce(external_meta, '{}'::jsonb)
           || jsonb_build_object('pc_paid_keys', coalesce(external_meta -> 'pc_paid_keys', '{}'::jsonb)
                || jsonb_build_object(v_key, v_out || jsonb_build_object('req', v_req, 'at', now(), 'by', v_actor)))
   WHERE id = o.id;

  RETURN v_out;
END
$function$;

ALTER FUNCTION booking.svc_add_partner_claim_paid_order(bigint, text, text, numeric, boolean, text, text, text, bigint, text, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION booking.svc_add_partner_claim_paid_order(bigint, text, text, numeric, boolean, text, text, text, bigint, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION booking.svc_add_partner_claim_paid_order(bigint, text, text, numeric, boolean, text, text, text, bigint, text, boolean) TO service_role;
COMMENT ON FUNCTION booking.svc_add_partner_claim_paid_order(bigint, text, text, numeric, boolean, text, text, text, bigint, text, boolean) IS
  'booking_389: kirjaa kumppanilahjakortin (elamyslahjat/kokemuskauppa/offerilla) jo maksetulle tilaukselle: claim redeemed + partner_voucher_*-maksu + kuitti (vain kirjanpitoon) ja ylimaksun palautus valitusta rahamaksusta (Montonio: refunds requested -> refund-dispatch). Ei asiakasviestiä. p_order_no = tilausnumero. p_preview oletus true; p_idempotency_key pakollinen kirjoitettaessa. Vain service_role.';
