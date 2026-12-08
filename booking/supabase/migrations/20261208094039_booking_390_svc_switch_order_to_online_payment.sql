-- booking_390: svc_switch_order_to_online_payment
-- Vaihtaa yritysasiakkaan (customer_kind = 'company') laskutettavan tilauksen verkkomaksuun, jotta maksulinkki toimii.
-- Syy: booking._order_pays_by_invoice(customer_kind, billing) on true, kun customer_kind='company' ja billing.invoice_method <> 'online'
-- -> public_payment_link_info palauttaa not_payable / order_not_payable, eikä mikään muu svc-funktio muuta laskutustapaa
-- (svc_cancel_payment ei peru invoice-riviä: unsupported_method).
-- Funktio (kirjoitus p_preview = false):
--   1) orders.billing: invoice_method = 'online', einvoice_address / einvoice_operator = null (sama muoto kuin verkossa maksaneilla
--      yritystilauksilla ja booking._stamp_order_billing:n online-haara); muut billing-kentät ennallaan, vanhat arvot auditiin,
--   2) peruu avoimet (pending) invoice-maksurivit (booking._cancel_open_payment, tila 'cancelled'),
--   3) mitätöi lähettämättömän numeroimattoman luonnoslaskun (status draft -> voided, kuten admin_void_invoice),
--   4) päivittää tilauksen maksutilan (booking._refresh_order_payment); tilaus, varaus, rivit ja muut maksurivit ennallaan,
--   5) ei lähetä sähköpostia (email_outbox-jonon määrä tarkistetaan; ylitys keskeyttää ajon),
--   6) tarkistaa lopuksi, että booking._order_pays_by_invoice on false ja tilaus ei ole tilassa 'invoiced'.
-- Estää (virhe, ei muutoksia): Johku-/tuontitilaus (external_order), tilaus ei pending/confirmed/completed (invalid_order_state),
--   ei yritystilaus (not_company_order), jo online (already_online), tilaus maksettu / osittain maksettu / hyvitetty (order_paid),
--   lasku lähetetty, numeroitu, lukittu, jonossa tai viety Procountoriin (order_invoiced), invoice-rivi ei ole perutavissa (payment_not_cancellable).
-- Jälkeenpäin maksulinkki luodaan normaalisti: booking.svc_create_payment_link (tai olemassa oleva avoin Montonio-rivi käy sellaisenaan).
-- Parametri on p_order_no (tilausnumero), kuten muissa svc-funktioissa. p_preview oletus true: ei kirjoita mitään.
-- Idempotenssi: avain tallennetaan orders.external_meta.switch_online_keys. Audit: booking.audit_log SVC_SWITCH_TO_ONLINE. Vain service_role.

-- Numero 390 varattu PR:ää tehdessä; ajettu: DEV 20261208093846, PROD 20261208094039.
-- Rollback: rollbacks/20261208094039_booking_390_ROLLBACK.sql
CREATE OR REPLACE FUNCTION booking.svc_switch_order_to_online_payment(
  p_order_no bigint,
  p_note text,
  p_actor text,
  p_idempotency_key text DEFAULT NULL,
  p_preview boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_actor text;
  v_note text;
  v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_preview boolean := coalesce(p_preview, true);
  o booking.orders;
  o2 booking.orders;
  v_req jsonb;
  v_prev jsonb;
  v_method_before text;
  v_pay_cancel jsonb := '[]'::jsonb;
  v_inv_void jsonb := '[]'::jsonb;
  v_links jsonb;
  v_out jsonb;
  v_mail0 bigint;
  v_mail1 bigint;
  v_bad record;
  r record;
BEGIN
  v_actor := booking._svc_bot_args(p_note, p_actor);
  v_note := btrim(p_note);
  IF char_length(v_note) > 500 THEN perform booking._err('note_too_long', 'Syy saa olla enintään 500 merkkiä'); END IF;
  IF p_order_no IS NULL THEN perform booking._err('not_found', 'Tilausta ei löydy'); END IF;
  IF v_key IS NOT NULL AND (char_length(v_key) > 100 OR v_key !~ '^[A-Za-z0-9_.:-]+$') THEN
    perform booking._err('invalid_param', 'Idempotenssiavain: enintään 100 merkkiä (A-Z, a-z, 0-9, _ . : -)');
  END IF;
  IF NOT v_preview AND v_key IS NULL THEN
    perform booking._err('key_required', 'Anna idempotenssiavain (p_idempotency_key), kun p_preview = false');
  END IF;

  -- tilaus lukkoon (sama lukitusjärjestys kuin svc_cancel_payment: tilaus ensin)
  SELECT * INTO o FROM booking.orders WHERE order_no = p_order_no FOR UPDATE;
  IF NOT found THEN perform booking._err('not_found', 'Tilausta ei löydy'); END IF;

  -- idempotenssi (ennen tilatarkistuksia: ensimmäisen ajon jälkeen tilaus on jo online)
  v_req := jsonb_build_object('order_no', p_order_no);
  IF v_key IS NOT NULL AND NOT v_preview THEN
    v_prev := o.external_meta -> 'switch_online_keys' -> v_key;
    IF v_prev IS NOT NULL THEN
      IF v_prev -> 'req' IS NOT DISTINCT FROM v_req THEN
        RETURN (v_prev - 'req') || jsonb_build_object('ok', true, 'idempotent', true, 'preview', false, 'email_queued', false);
      END IF;
      perform booking._err('idempotency_conflict', 'Idempotenssiavain on jo käytetty eri parametreilla');
    END IF;
  END IF;

  -- estot
  IF o.external_source IS NOT NULL THEN perform booking._err('external_order', 'Tuontitilausta ei muuteta'); END IF;
  IF o.status NOT IN ('pending', 'confirmed', 'completed') THEN
    perform booking._err('invalid_order_state', format('Tilauksen tila on %s: laskutustapaa ei vaihdeta', o.status));
  END IF;
  IF o.customer_kind IS DISTINCT FROM 'company' THEN
    perform booking._err('not_company_order', 'Tilaus ei ole yritystilaus: sillä ei ole laskutustapaa vaihdettavana');
  END IF;
  v_method_before := coalesce(o.billing ->> 'invoice_method', '');
  IF v_method_before = 'online' THEN
    perform booking._err('already_online', 'Tilaus maksetaan jo verkossa (invoice_method = online)');
  END IF;
  IF o.payment_status IN ('paid', 'partially_paid', 'refunded', 'partially_refunded')
     OR EXISTS (SELECT 1 FROM booking.payments p WHERE p.order_id = o.id AND p.status IN ('paid', 'partially_refunded', 'refunded') AND p.amount > 0) THEN
    perform booking._err('order_paid', format('Tilaus on maksettu tai sillä on maksuja (maksutila %s): laskutustapaa ei vaihdeta', o.payment_status));
  END IF;

  -- laskut: vain lähettämätön, numeroimaton luonnos saa olla
  SELECT i.id, i.status, i.invoice_no, i.dispatch_status INTO v_bad FROM booking.invoices i
   WHERE i.order_id = o.id AND i.status <> 'voided'
     AND (i.kind <> 'debit' OR i.status <> 'draft' OR i.invoice_no IS NOT NULL OR i.seq IS NOT NULL OR i.locked_at IS NOT NULL OR i.sent_at IS NOT NULL
          OR i.dispatch_status <> 'none' OR coalesce(i.dispatch_attempts, 0) > 0 OR i.procountor_invoice_id IS NOT NULL OR i.paid_at IS NOT NULL)
   ORDER BY i.id LIMIT 1;
  IF found OR booking._order_invoice_locked(o.id) THEN
    perform booking._err('order_invoiced', 'Lasku on jo lähetetty, numeroitu, jonossa tai viety kirjanpitoon: laskutustapaa ei vaihdeta. Tee korjaus hyvityslaskulla.');
  END IF;

  -- avoimet invoice-maksurivit: kaikkien on oltava perutavissa
  FOR r IN SELECT * FROM booking.payments p WHERE p.order_id = o.id AND p.method = 'invoice' AND p.status = 'pending' ORDER BY p.id FOR UPDATE LOOP
    IF r.paid_at IS NOT NULL OR coalesce(r.refunded_amount, 0) > 0 OR r.gift_card_id IS NOT NULL OR r.external_source IS NOT NULL THEN
      perform booking._err('payment_not_cancellable', format('Laskumaksurivi #%s ei ole perutavissa', r.id));
    END IF;
    v_pay_cancel := v_pay_cancel || jsonb_build_array(jsonb_build_object('payment_id', r.id, 'method', r.method, 'provider', r.provider, 'amount', r.amount, 'from_status', r.status));
  END LOOP;
  FOR r IN SELECT i.id, i.total_gross FROM booking.invoices i
            WHERE i.order_id = o.id AND i.kind = 'debit' AND i.status = 'draft' AND i.invoice_no IS NULL ORDER BY i.id FOR UPDATE LOOP
    v_inv_void := v_inv_void || jsonb_build_array(jsonb_build_object('invoice_id', r.id, 'total_gross', r.total_gross, 'from_status', 'draft'));
  END LOOP;

  v_out := jsonb_build_object(
    'ok', true,
    'order_no', o.order_no,
    'order_id', o.id,
    'order_status', o.status,
    'customer_kind', o.customer_kind,
    'invoice_method_from', nullif(v_method_before, ''),
    'invoice_method_to', 'online',
    'pays_by_invoice_before', booking._order_pays_by_invoice(o.customer_kind, o.billing),
    'order_payment_status_before', o.payment_status,
    'order_total', o.total_gross,
    'cancel_payments', v_pay_cancel,
    'void_invoices', v_inv_void,
    'email_queued', false);

  IF v_preview THEN
    RETURN v_out || jsonb_build_object('preview', true, 'idempotent', false);
  END IF;

  -- kirjoitus
  SELECT count(*) INTO v_mail0 FROM booking.email_outbox;

  UPDATE booking.orders
     SET billing = coalesce(billing, '{}'::jsonb)
                   || jsonb_build_object('invoice_method', 'online', 'einvoice_address', null, 'einvoice_operator', null)
   WHERE id = o.id;

  FOR r IN SELECT x ->> 'payment_id' AS pid FROM jsonb_array_elements(v_pay_cancel) x LOOP
    perform booking._cancel_open_payment(r.pid::bigint, v_note, 'svc_switch_order_to_online_payment', v_actor);
  END LOOP;

  FOR r IN SELECT x ->> 'invoice_id' AS iid FROM jsonb_array_elements(v_inv_void) x LOOP
    UPDATE booking.invoices SET status = 'voided', voided_at = now()
     WHERE id = r.iid::bigint AND status = 'draft' AND invoice_no IS NULL;
    IF NOT found THEN perform booking._err('invalid_status', 'Luonnoslaskun mitätöinti epäonnistui'); END IF;
  END LOOP;

  perform booking._refresh_order_payment(o.id);

  SELECT * INTO o2 FROM booking.orders WHERE id = o.id;
  IF booking._order_pays_by_invoice(o2.customer_kind, o2.billing) OR o2.payment_status = 'invoiced' THEN
    perform booking._err('switch_failed', 'Laskutustavan vaihto ei onnistunut: toiminto peruttu');
  END IF;
  SELECT count(*) INTO v_mail1 FROM booking.email_outbox;
  IF v_mail1 IS DISTINCT FROM v_mail0 THEN
    perform booking._err('email_guard', 'Odottamaton sähköpostijono: toiminto peruttu');
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object('payment_id', p.id, 'amount', p.amount, 'method', p.method) ORDER BY p.id), '[]'::jsonb) INTO v_links
    FROM booking.payments p
   WHERE p.order_id = o.id AND p.status = 'pending' AND p.provider = 'montonio' AND (p.link_expires_at IS NULL OR p.link_expires_at > now());

  perform booking._svc_bot_note(o.id, v_actor,
    'laskutustapa vaihdettu verkkomaksuun (oli ' || coalesce(nullif(v_method_before, ''), 'tyhjä') || '), '
    || jsonb_array_length(v_pay_cancel) || ' laskumaksurivi(ä) peruttu, ' || jsonb_array_length(v_inv_void) || ' luonnoslasku(a) mitätöity. Syy: ' || v_note);
  perform booking._svc_bot_audit(
    'SVC_SWITCH_TO_ONLINE', 'orders', o.id::text,
    jsonb_build_object('invoice_method', nullif(v_method_before, ''), 'einvoice_address', o.billing -> 'einvoice_address',
                       'einvoice_operator', o.billing -> 'einvoice_operator', 'order_payment_status', o.payment_status,
                       'cancel_payments', v_pay_cancel, 'void_invoices', v_inv_void),
    jsonb_build_object('invoice_method', 'online', 'order_payment_status', o2.payment_status, 'by', v_actor, 'note', v_note,
                       'idempotency_key', v_key, 'order_no', o.order_no));

  v_out := v_out || jsonb_build_object(
    'preview', false, 'idempotent', false,
    'pays_by_invoice_after', booking._order_pays_by_invoice(o2.customer_kind, o2.billing),
    'order_payment_status_after', o2.payment_status,
    'open_link_payments', v_links);

  UPDATE booking.orders
     SET external_meta = coalesce(external_meta, '{}'::jsonb)
           || jsonb_build_object('switch_online_keys', coalesce(external_meta -> 'switch_online_keys', '{}'::jsonb)
                || jsonb_build_object(v_key, v_out || jsonb_build_object('req', v_req, 'at', now(), 'by', v_actor)))
   WHERE id = o.id;

  RETURN v_out;
END
$function$;

ALTER FUNCTION booking.svc_switch_order_to_online_payment(bigint, text, text, text, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION booking.svc_switch_order_to_online_payment(bigint, text, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION booking.svc_switch_order_to_online_payment(bigint, text, text, text, boolean) TO service_role;
COMMENT ON FUNCTION booking.svc_switch_order_to_online_payment(bigint, text, text, text, boolean) IS
  'booking_390: vaihtaa yritystilauksen laskutuksesta verkkomaksuun (billing.invoice_method=online, avoimet invoice-maksurivit cancelled, lähettämätön numeroimaton luonnoslasku voided), jotta maksulinkki toimii. Estää: lähetetty/numeroitu lasku, maksettu tilaus, peruttu tilaus, ei-yritystilaus, jo online. Ei sähköpostia. p_order_no = tilausnumero. p_preview oletus true; p_idempotency_key pakollinen kirjoitettaessa. Vain service_role.';
