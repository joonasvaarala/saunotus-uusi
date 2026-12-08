-- booking_388: svc_close_voucher_claim_paid_otherwise
-- Sulkee problem/open/processing-tilaisen kumppanikoodikirjauksen, kun tilaus on jo
-- maksettu muulla tavalla. Ei maksukirjausta, ei asiakasviestiä, ei email-jonoa.
--
-- Lopputila: cancelled (taulussa ei ole resolved-tilaa). Hallinnan avoimet listat
-- (admin_list p_status=active, admin_unredeemed, admin_voucher_claim_summary)
-- näyttävät vain open/processing/problem, joten cancelled ei jää avoimeksi.
-- Ilmoitus (notifications_outbox, topic voucher_claim_problem, dedupe vcp:<id>)
-- ratkeaa automaattisesti triggerillä _vc_problem_alert_trg (problem → muu tila)
-- sekä varmuuden vuoksi funktion omalla päivityksellä.
-- svc_resolve_voucher_claim ei voi tehdä tätä: _vc_resolve estää botilta
-- problem-tilan (invalid_state) ja cancelled-tilan ("Botti ei peruuta pyyntöjä").
-- p_preview oletus true. Idempotenssi: jo cancelled → already_closed ok.
-- Vain service_role.

-- Numero 388 varattu PR:ää tehdessä; ajettu: DEV 20261207132009, PROD 20261207132025.
-- Rollback: rollbacks/20261207132025_booking_388_ROLLBACK.sql
CREATE OR REPLACE FUNCTION booking.svc_close_voucher_claim_paid_otherwise(
  p_claim_id bigint,
  p_note text,
  p_actor text,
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
  v_preview boolean := coalesce(p_preview, true);
  c booking.voucher_claims;
  o booking.orders;
  v_open_ids jsonb;
  v_open_n int;
  v_resolved_n int := 0;
  v_mail0 bigint;
  v_mail1 bigint;
  v_pay0 bigint;
  v_pay1 bigint;
  v_out jsonb;
BEGIN
  v_actor := booking._svc_bot_args(p_note, p_actor);
  v_note := btrim(p_note);
  IF p_claim_id IS NULL THEN
    PERFORM booking._err('not_found', 'Lunastuspyyntöä ei löydy');
  END IF;

  SELECT * INTO c FROM booking.voucher_claims WHERE id = p_claim_id FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM booking._err('not_found', 'Lunastuspyyntöä ei löydy');
  END IF;
  SELECT * INTO o FROM booking.orders WHERE id = c.order_id FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM booking._err('not_found', 'Tilausta ei löydy');
  END IF;

  SELECT coalesce(jsonb_agg(n.id ORDER BY n.id), '[]'::jsonb), count(*)::int
    INTO v_open_ids, v_open_n
    FROM booking.notifications_outbox n
   WHERE n.ref_table = 'voucher_claims'
     AND n.ref_id = c.id
     AND n.status <> 'resolved';

  -- Idempotenssi: jo cancelled (myös aiemmin henkilökunnan peruma) on already_closed.
  IF c.status = 'cancelled' THEN
    v_out := jsonb_build_object(
      'ok', true,
      'already_closed', true,
      'claim_id', c.id,
      'order_id', o.id,
      'order_no', o.order_no,
      'from_status', c.status,
      'to_status', 'cancelled',
      'status', c.status,
      'problem_code', c.problem_code,
      'source', c.source,
      'code_masked', booking._vc_mask(c.code),
      'payment_status', o.payment_status,
      'payment_written', false,
      'email_queued', false,
      'notification_ids', v_open_ids,
      'notifications_resolved', 0
    );
    IF v_preview THEN
      RETURN v_out || jsonb_build_object('preview', true);
    END IF;
    IF v_open_n > 0 THEN
      UPDATE booking.notifications_outbox
         SET status = 'resolved',
             resolved_at = coalesce(resolved_at, now()),
             resolved_reason = coalesce(nullif(resolved_reason, ''), 'claim_cancelled'),
             acked_at = coalesce(acked_at, now()),
             acked_by = coalesce(acked_by, left(v_actor, 60))
       WHERE ref_table = 'voucher_claims'
         AND ref_id = c.id
         AND status <> 'resolved';
      GET DIAGNOSTICS v_resolved_n = ROW_COUNT;
    END IF;
    RETURN v_out || jsonb_build_object(
      'preview', false,
      'notifications_resolved', v_resolved_n,
      'notification_ids', CASE WHEN v_resolved_n > 0 THEN v_open_ids ELSE '[]'::jsonb END
    );
  END IF;

  IF c.status NOT IN ('problem', 'open', 'processing') THEN
    PERFORM booking._err('invalid_state', 'Pyyntöä ei voi sulkea (tila ' || c.status || ')');
  END IF;

  IF o.payment_status IS DISTINCT FROM 'paid' THEN
    PERFORM booking._err('order_not_paid', 'Tilaus ei ole maksettu (payment_status ' || o.payment_status || ')');
  END IF;

  v_out := jsonb_build_object(
    'ok', true,
    'already_closed', false,
    'claim_id', c.id,
    'order_id', o.id,
    'order_no', o.order_no,
    'from_status', c.status,
    'to_status', 'cancelled',
    'problem_code', c.problem_code,
    'source', c.source,
    'code_masked', booking._vc_mask(c.code),
    'payment_status', o.payment_status,
    'needs_review', c.needs_review,
    'payment_written', false,
    'email_queued', false,
    'notification_ids', v_open_ids,
    'notifications_open', v_open_n
  );

  IF v_preview THEN
    RETURN v_out || jsonb_build_object('preview', true);
  END IF;

  SELECT count(*) INTO v_mail0 FROM booking.email_outbox;
  SELECT count(*) INTO v_pay0 FROM booking.payments WHERE order_id = o.id;

  UPDATE booking.voucher_claims
     SET status = 'cancelled',
         resolved_at = now(),
         resolved_by = 'bot',
         last_checked_at = now(),
         needs_review = false,
         hold_until = null,
         notes = concat_ws(E'\n', notes,
           to_char(now() AT TIME ZONE 'Europe/Helsinki', 'YYYY-MM-DD HH24:MI') || ' ' || v_actor
           || ': suljettu, tilaus maksettu muulla tavalla. Syy: ' || v_note)
   WHERE id = c.id
   RETURNING * INTO c;

  -- Trigger ratkaisee vcp:<id> -ilmoituksen, kun tila lähtee problemista.
  -- Varmistus kattaa myös open/processing-lähtötilan ja muut avoimet ilmoitukset.
  UPDATE booking.notifications_outbox
     SET status = 'resolved',
         resolved_at = coalesce(resolved_at, now()),
         resolved_reason = coalesce(nullif(resolved_reason, ''), 'claim_cancelled'),
         acked_at = coalesce(acked_at, now()),
         acked_by = coalesce(acked_by, left(v_actor, 60))
   WHERE ref_table = 'voucher_claims'
     AND ref_id = c.id
     AND status <> 'resolved';
  GET DIAGNOSTICS v_resolved_n = ROW_COUNT;
  -- Jos trigger ehti ensin, ROW_COUNT on 0 vaikka ilmoituksia ratkesi.
  IF v_resolved_n = 0 THEN
    v_resolved_n := v_open_n;
  END IF;

  SELECT count(*) INTO v_mail1 FROM booking.email_outbox;
  SELECT count(*) INTO v_pay1 FROM booking.payments WHERE order_id = o.id;
  IF v_mail1 IS DISTINCT FROM v_mail0 THEN
    PERFORM booking._err('email_guard', 'Odottamaton sähköpostijono: toiminto peruttu');
  END IF;
  IF v_pay1 IS DISTINCT FROM v_pay0 THEN
    PERFORM booking._err('payment_guard', 'Odottamaton maksukirjaus: toiminto peruttu');
  END IF;

  PERFORM booking._svc_bot_note(o.id, v_actor,
    'lunastuspyyntö #' || c.id || ' suljettu (tila ' || (v_out ->> 'from_status') || ' → cancelled), tilaus maksettu muulla tavalla. Syy: ' || v_note);
  PERFORM booking._svc_bot_audit(
    'SVC_VOUCHER_CLAIM_CLOSE_PAID_OTHERWISE', 'voucher_claims', c.id::text,
    jsonb_build_object(
      'status', v_out ->> 'from_status',
      'problem_code', c.problem_code,
      'code_masked', booking._vc_mask(c.code),
      'needs_review', (v_out -> 'needs_review')
    ),
    jsonb_build_object(
      'status', 'cancelled',
      'by', v_actor,
      'note', v_note,
      'order_no', o.order_no,
      'payment_status', o.payment_status,
      'notifications_resolved', v_resolved_n,
      'payment_written', false,
      'email_queued', false
    )
  );

  RETURN v_out || jsonb_build_object(
    'preview', false,
    'status', c.status,
    'resolved_at', c.resolved_at,
    'resolved_by', c.resolved_by,
    'notifications_resolved', v_resolved_n
  );
END
$function$;

ALTER FUNCTION booking.svc_close_voucher_claim_paid_otherwise(bigint, text, text, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION booking.svc_close_voucher_claim_paid_otherwise(bigint, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION booking.svc_close_voucher_claim_paid_otherwise(bigint, text, text, boolean) TO service_role;
COMMENT ON FUNCTION booking.svc_close_voucher_claim_paid_otherwise(bigint, text, text, boolean) IS
  'booking_388: sulkee problem/open/processing-tilaisen kumppanikoodikirjauksen cancelled-tilaan, kun tilaus on jo maksettu muulla tavalla. Ei maksukirjausta eikä asiakasviestiä. Ratkaisee avoimen voucher_claim_problem-ilmoituksen. p_preview oletus true; jo cancelled palauttaa already_closed. Vain service_role.';
