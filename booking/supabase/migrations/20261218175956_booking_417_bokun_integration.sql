-- booking_417_bokun_integration
-- Bókun / OTA integration: private smoke sauna product, product mappings,
-- closeout sync state, and service_role svc_* RPCs for webhook & sync.

-- 1. Create hidden Bókun private smoke sauna product (3 h + transfers)
WITH ins_prod AS (
  INSERT INTO kb.products (
    business_id, external_system, external_id, slug, name, name_en, category,
    description, description_en, short_description, short_description_en,
    language, price, price_type, price_text, currency, vat_rate, price_includes_vat,
    included_persons, extra_person_price, duration_minutes, duration_text, duration_text_en,
    capacity_min, capacity_max, location_id, includes_smoke_sauna, confidence, active
  )
  SELECT
    1, 'bokun', '1290817', 'bokun-private-smoke-sauna-3h',
    'Yksityinen savusaunavuoro (jälkilöylyt + kuljetukset, Bókun)',
    'Private Smoke Sauna Session (3 h + Transfers, Bókun)',
    'private_sauna',
    'Yksityinen 3 tunnin savusaunavuoro (jälkilöylyvuoro) enintään 7 hengelle sisältäen hotellikuljetukset Helsingistä. Myydään Bókunin ja OTA-kanavien (esim. GetYourGuide, Helsinki Originals) kautta; todellinen myyntihinta tallentuu tilaukselle kanavahinnaston mukaan.',
    'Private 3-hour underground smoke sauna session for up to 7 guests including round-trip hotel transfers from Helsinki. Sold via Bókun and OTA channels.',
    'Yksityinen 3 h savusaunavuoro (max 7 hlö) sis. kuljetukset, Bókun/OTA-myynti.',
    'Private 3 h smoke sauna (max 7 guests) incl. transfers, Bókun/OTA sales.',
    'fi', 490.00, 'fixed', '490 € (Bókun perushinta; GYG-hinnasto erikseen)',
    'EUR', 25.50, true, 7, 0.00, 180, '3 h', '3 hours', 1, 7, 2, true, 'high', true
  WHERE NOT EXISTS (SELECT 1 FROM kb.products WHERE slug = 'bokun-private-smoke-sauna-3h')
  RETURNING id
),
prod AS (
  SELECT id FROM ins_prod
  UNION ALL
  SELECT id FROM kb.products WHERE slug = 'bokun-private-smoke-sauna-3h'
  LIMIT 1
),
ins_cfg AS (
  INSERT INTO booking.product_config (
    product_id,
    sale_kind,
    bookable,
    shop_visible,
    sort_order,
    min_persons,
    max_persons,
    notes,
    lifecycle,
    resource_class,
    duration_minutes,
    required_skill,
    therapists_needed,
    therapist_offset_min,
    public_slots,
    audience,
    pos_enabled,
    cancellation_tier,
    buffer_after_min
  )
  SELECT
    p.id,
    'private_shift',
    true,
    false,
    910,
    1,
    7,
    'Bókun / OTA -yksityisvuoro (jälkilöylyt 3 h + kuljetukset). Piilotettu julkisesta kaupasta; käyttää samaa Savusauna-resurssia (#1, exclusive) kuin jälkilöylyt.',
    'current',
    'resourced',
    180,
    NULL,
    1,
    0,
    false,
    'consumer',
    false,
    'private_event',
    0
  FROM prod p
  ON CONFLICT (product_id) DO UPDATE
    SET bookable = EXCLUDED.bookable,
        shop_visible = false,
        resource_class = 'resourced',
        duration_minutes = 180,
        min_persons = 1,
        max_persons = 7,
        updated_at = now()
  RETURNING product_id
),
ins_space AS (
  INSERT INTO booking.product_space_rules (
    product_id,
    leg_no,
    priority,
    role,
    space_id,
    mode,
    min_persons,
    max_persons,
    selection,
    offset_min,
    active,
    notes
  )
  SELECT
    p.id,
    1,
    1,
    'space',
    1,
    'exclusive',
    1,
    20,
    'auto',
    0,
    true,
    'Bókun-yksityisvuoro varaa Savusaunan (#1) yksinoikeudella estäen päällekkäisyydet'
  FROM prod p
  WHERE NOT EXISTS (
    SELECT 1 FROM booking.product_space_rules sr
    WHERE sr.product_id = p.id AND sr.leg_no = 1 AND sr.space_id = 1 AND sr.active
  )
  RETURNING id
)
INSERT INTO booking.product_sales_channels (product_id, channel_code)
SELECT p.id, 'admin'
FROM prod p
ON CONFLICT (product_id, channel_code) DO NOTHING;

-- 2. Integration tables (RLS enabled, service_role only)
CREATE TABLE IF NOT EXISTS booking.bokun_product_mappings (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  experience_id bigint NOT NULL,
  start_time_id bigint NOT NULL,
  rate_id bigint,
  product_id bigint NOT NULL REFERENCES kb.products(id) ON DELETE RESTRICT,
  slot_label text NOT NULL,
  start_time_local time NOT NULL,
  duration_minutes integer NOT NULL CHECK (duration_minutes > 0 AND duration_minutes <= 1440),
  weekdays smallint[] NOT NULL DEFAULT '{1,2,3,4,5,6,7}'::smallint[],
  active boolean NOT NULL DEFAULT true,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bokun_product_mappings_exp_st_uniq UNIQUE (experience_id, start_time_id),
  CONSTRAINT bokun_product_mappings_weekdays_chk CHECK (cardinality(weekdays) > 0 AND weekdays <@ '{1,2,3,4,5,6,7}'::smallint[])
);

CREATE INDEX IF NOT EXISTS bokun_product_mappings_product_id_idx
  ON booking.bokun_product_mappings (product_id);

DROP TRIGGER IF EXISTS bokun_product_mappings_updated ON booking.bokun_product_mappings;
CREATE TRIGGER bokun_product_mappings_updated
  BEFORE UPDATE ON booking.bokun_product_mappings
  FOR EACH ROW EXECUTE FUNCTION booking.set_updated_at();

ALTER TABLE booking.bokun_product_mappings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE booking.bokun_product_mappings FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE booking.bokun_product_mappings TO service_role;

CREATE TABLE IF NOT EXISTS booking.bokun_closeout_sync (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  experience_id bigint NOT NULL,
  start_time_id bigint NOT NULL,
  slot_date date NOT NULL,
  is_closed boolean NOT NULL DEFAULT false,
  reason text,
  synced_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bokun_closeout_sync_uniq UNIQUE (experience_id, start_time_id, slot_date)
);

CREATE INDEX IF NOT EXISTS bokun_closeout_sync_date_closed_idx
  ON booking.bokun_closeout_sync (slot_date, is_closed);

DROP TRIGGER IF EXISTS bokun_closeout_sync_updated ON booking.bokun_closeout_sync;
CREATE TRIGGER bokun_closeout_sync_updated
  BEFORE UPDATE ON booking.bokun_closeout_sync
  FOR EACH ROW EXECUTE FUNCTION booking.set_updated_at();

ALTER TABLE booking.bokun_closeout_sync ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE booking.bokun_closeout_sync FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE booking.bokun_closeout_sync TO service_role;

-- Seed current two active Bókun experiences (1267356 afternoon, 1290817 evening)
INSERT INTO booking.bokun_product_mappings (
  experience_id, start_time_id, rate_id, product_id,
  slot_label, start_time_local, duration_minutes, weekdays, active, notes
)
SELECT
  v.experience_id, v.start_time_id, v.rate_id, p.id,
  v.slot_label, v.start_time_local, v.duration_minutes, v.weekdays, true, v.notes
FROM kb.products p
CROSS JOIN (
  VALUES
    (1267356::bigint, 5658568::bigint, 2523128::bigint, 'Private smoke sauna (afternoon) 13:00–16:00', '13:00:00'::time, 180, '{1,2,3,4,5}'::smallint[], 'Bókun #1267356 (450 € perushinta), pickup 12:15 (#5658569), sauna 13:00 (#5658568), return 16:00 (#5658570)'),
    (1290817::bigint, 5800506::bigint, 2587704::bigint, 'Private smoke sauna (evening) 19:00–22:00', '19:00:00'::time, 180, '{1,2,3,4}'::smallint[], 'Bókun #1290817 (490 € perushinta), pickup 18:15 (#5800633), sauna 19:00 (#5800506), return 22:00 (#5800634)')
) AS v(experience_id, start_time_id, rate_id, slot_label, start_time_local, duration_minutes, weekdays, notes)
WHERE p.slug = 'bokun-private-smoke-sauna-3h'
ON CONFLICT (experience_id, start_time_id) DO UPDATE
  SET rate_id = EXCLUDED.rate_id,
      product_id = EXCLUDED.product_id,
      slot_label = EXCLUDED.slot_label,
      start_time_local = EXCLUDED.start_time_local,
      duration_minutes = EXCLUDED.duration_minutes,
      weekdays = EXCLUDED.weekdays,
      notes = EXCLUDED.notes,
      updated_at = now();

-- 3. svc_bokun_compute_availability(p_from, p_to)
CREATE OR REPLACE FUNCTION booking.svc_bokun_compute_availability(
  p_from date,
  p_to date
)
RETURNS TABLE (
  experience_id bigint,
  start_time_id bigint,
  rate_id bigint,
  product_id bigint,
  slot_label text,
  slot_date date,
  starts_at timestamptz,
  ends_at timestamptz,
  is_available boolean,
  block_reason text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_tz text := booking._tz();
  m record;
  d date;
  v_start timestamptz;
  v_end timestamptz;
  v_range tstzrange;
  v_reason text;
  v_pc booking.product_config;
  v_t_start timestamptz;
  v_t_end timestamptz;
  v_th_res bigint;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR (p_to - p_from) > 366 THEN
    PERFORM booking._err('bad_range', 'Virheellinen päiväväli (enintään 366 päivää)');
  END IF;

  FOR m IN
    SELECT bm.*
      FROM booking.bokun_product_mappings bm
     WHERE bm.active
     ORDER BY bm.experience_id, bm.start_time_id
  LOOP
    SELECT * INTO v_pc FROM booking.product_config pc WHERE pc.product_id = m.product_id;

    d := p_from;
    WHILE d <= p_to LOOP
      IF extract(isodow FROM d)::smallint = ANY (m.weekdays) THEN
        v_start := (d + m.start_time_local) AT TIME ZONE v_tz;
        v_end   := v_start + make_interval(mins => m.duration_minutes);
        v_range := tstzrange(v_start, v_end, '[)');
        v_reason := NULL;

        -- 1. Check active space_blocks on any required space for this product
        SELECT 'space_block: ' || coalesce(b.reason, 'tila suljettu')
          INTO v_reason
          FROM booking.product_space_rules psr
          JOIN booking.space_blocks b
            ON b.space_id = psr.space_id
           AND b.active
           AND b.during && v_range
         WHERE psr.product_id = m.product_id
           AND psr.active
           AND psr.role = 'space'
         ORDER BY b.starts_at
         LIMIT 1;

        -- 2. Check overlapping active reservations / space claims (exclusive OR shared)
        IF v_reason IS NULL THEN
          SELECT 'reservation_conflict: ' || coalesce(p2.name, 'varaus #' || c.reservation_id::text)
            INTO v_reason
            FROM booking.product_space_rules psr
            JOIN booking.resources res ON res.id = psr.space_id
            JOIN booking.v_claims c
              ON c.resource_id = psr.space_id
             AND c.role = 'space'
             AND booking._res_active(c.status, c.hold_expires_at)
             AND c.claim_start < v_end + make_interval(mins => greatest(res.buffer_after_min, coalesce(v_pc.buffer_after_min, 0)))
             AND c.claim_end + make_interval(mins => greatest(res.buffer_after_min, booking._product_buffer_after_min(c.product_id))) > v_start
            LEFT JOIN kb.products p2 ON p2.id = c.product_id
           WHERE psr.product_id = m.product_id
             AND psr.active
             AND psr.role = 'space'
             AND (psr.mode = 'exclusive' OR c.mode = 'exclusive')
           ORDER BY c.claim_start
           LIMIT 1;
        END IF;

        -- 3. Check scheduled public/shared shifts on an exclusive space (prevent selling private Bókun slot on top of scheduled public sauna)
        IF v_reason IS NULL THEN
          SELECT 'scheduled_public_shift: ' || coalesce(sr.label, 'yleinen vuoro')
            INTO v_reason
            FROM booking.product_space_rules psr
            JOIN booking.schedule_rules sr
              ON sr.space_id = psr.space_id
             AND sr.active
             AND sr.cancelled_at IS NULL
             AND sr.mode = 'shared'
             AND extract(isodow FROM d)::smallint = ANY (sr.weekdays)
             AND (sr.valid_from IS NULL OR d >= sr.valid_from)
             AND (sr.valid_to IS NULL OR d <= sr.valid_to)
             AND tstzrange(
                   (d + sr.start_time) AT TIME ZONE v_tz,
                   ((d + sr.start_time) AT TIME ZONE v_tz) + make_interval(mins => sr.duration_minutes),
                   '[)'
                 ) && v_range
           WHERE psr.product_id = m.product_id
             AND psr.active
             AND psr.role = 'space'
             AND psr.mode = 'exclusive'
           ORDER BY sr.start_time
           LIMIT 1;
        END IF;

        -- 4. Check therapist availability if product requires a therapist skill
        IF v_reason IS NULL AND v_pc.required_skill IS NOT NULL THEN
          v_t_start := v_start + make_interval(mins => coalesce(v_pc.therapist_offset_min, 0));
          v_t_end := least(
            v_end,
            CASE
              WHEN v_pc.therapist_minutes IS NULL THEN v_end
              ELSE v_t_start + make_interval(mins => v_pc.therapist_minutes)
            END
          );
          v_th_res := booking._skill_block_resource(v_pc.required_skill);

          IF EXISTS (
            SELECT 1 FROM booking.space_blocks b
             WHERE b.active AND b.space_id = v_th_res AND b.during && tstzrange(v_t_start, v_t_end, '[)')
          ) THEN
            v_reason := 'therapist_closed';
          ELSIF booking._therapist_slack(v_pc.required_skill, v_t_start, v_t_end, coalesce(v_pc.therapists_needed, 1)) < 0 THEN
            v_reason := 'no_therapist_on_duty';
          END IF;
        END IF;

        experience_id    := m.experience_id;
        start_time_id    := m.start_time_id;
        rate_id          := m.rate_id;
        product_id       := m.product_id;
        slot_label       := m.slot_label;
        slot_date        := d;
        starts_at        := v_start;
        ends_at          := v_end;
        is_available     := (v_reason IS NULL);
        block_reason     := v_reason;
        RETURN NEXT;
      END IF;
      d := d + 1;
    END LOOP;
  END LOOP;
END;
$function$;

REVOKE ALL ON FUNCTION booking.svc_bokun_compute_availability(date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION booking.svc_bokun_compute_availability(date, date) TO service_role;

-- 4. svc_bokun_upsert_booking(...)
CREATE OR REPLACE FUNCTION booking.svc_bokun_upsert_booking(
  p_external_id text,
  p_experience_id bigint,
  p_start_time_id bigint,
  p_slot_date date,
  p_persons integer,
  p_customer_name text,
  p_customer_email text DEFAULT NULL,
  p_customer_phone text DEFAULT NULL,
  p_total_gross numeric DEFAULT NULL,
  p_currency text DEFAULT 'EUR',
  p_paid boolean DEFAULT true,
  p_channel_label text DEFAULT 'Bókun',
  p_note text DEFAULT NULL,
  p_meta jsonb DEFAULT '{}'::jsonb,
  p_actor text DEFAULT 'bokun-webhook'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_ext_id text := nullif(btrim(coalesce(p_external_id, '')), '');
  v_actor text := coalesce(nullif(btrim(coalesce(p_actor, '')), ''), 'bokun-webhook');
  v_tz text := booking._tz();
  v_map booking.bokun_product_mappings;
  v_prod kb.products;
  v_existing booking.orders;
  v_res booking.reservations;
  v_cust_id bigint;
  v_email text := lower(nullif(btrim(coalesce(p_customer_email, '')), ''));
  v_name text := coalesce(nullif(btrim(coalesce(p_customer_name, '')), ''), 'Bókun guest');
  v_start timestamptz;
  v_end timestamptz;
  v_total numeric(10,2);
  v_vat numeric(5,2);
  v_order booking.orders;
  v_item_id bigint;
  v_plan booking.leg_plan[] := '{}';
  lp booking.leg_plan;
  v_prim booking.leg_plan;
  v_pools bigint[];
  v_off integer;
  v_cmin integer;
  v_missing boolean := false;
  v_ecode text;
  v_internal_note text;
BEGIN
  IF v_ext_id IS NULL THEN
    PERFORM booking._err('invalid_external_id', 'p_external_id vaaditaan');
  END IF;
  IF p_slot_date IS NULL OR p_persons IS NULL OR p_persons < 1 THEN
    PERFORM booking._err('invalid_input', 'p_slot_date ja p_persons >= 1 vaaditaan');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('bokun:ext:' || v_ext_id, 0));

  -- Locate product mapping (exact start_time_id first, then fallback by experience_id)
  SELECT * INTO v_map
    FROM booking.bokun_product_mappings
   WHERE experience_id = p_experience_id
     AND (p_start_time_id IS NULL OR start_time_id = p_start_time_id)
     AND active
   ORDER BY (start_time_id = p_start_time_id) DESC, id
   LIMIT 1;
  IF NOT FOUND THEN
    PERFORM booking._err('mapping_not_found', format('Bókun-mappausta ei löydy (experience_id=%s, start_time_id=%s)', p_experience_id, coalesce(p_start_time_id::text, 'null')));
  END IF;

  SELECT * INTO v_prod FROM kb.products WHERE id = v_map.product_id;
  IF NOT FOUND THEN
    PERFORM booking._err('product_not_found', 'Mappauksen tuotetta ei löydy');
  END IF;

  v_start := (p_slot_date + v_map.start_time_local) AT TIME ZONE v_tz;
  v_end   := v_start + make_interval(mins => v_map.duration_minutes);
  v_total := round(coalesce(p_total_gross, v_prod.price, 0)::numeric, 2);
  v_vat   := coalesce(v_prod.vat_rate, 25.50);
  v_internal_note := format('%s %s: %s (%s) %s',
    to_char(now() AT TIME ZONE v_tz, 'YYYY-MM-DD HH24:MI'),
    v_actor,
    coalesce(nullif(btrim(p_channel_label), ''), 'Bókun'),
    v_ext_id,
    coalesce(nullif(btrim(p_note), ''), v_map.slot_label)
  );

  -- Idempotency check: existing order with same external_source + external_id
  SELECT * INTO v_existing
    FROM booking.orders
   WHERE external_source = 'bokun' AND external_id = v_ext_id
   FOR UPDATE;

  IF FOUND THEN
    SELECT * INTO v_res
      FROM booking.reservations
     WHERE order_id = v_existing.id
     ORDER BY id
     LIMIT 1
     FOR UPDATE;

    UPDATE booking.orders
       SET total_gross = v_total,
           payment_status = CASE WHEN p_paid THEN 'paid' ELSE payment_status END,
           external_meta = coalesce(external_meta, '{}'::jsonb) || coalesce(p_meta, '{}'::jsonb),
           internal_note = concat_ws(E'
', internal_note, v_internal_note)
     WHERE id = v_existing.id;

    IF v_res.id IS NOT NULL AND v_res.status IN ('pending', 'confirmed') THEN
      UPDATE booking.reservations
         SET persons = p_persons,
             starts_at = v_start,
             ends_at = v_end,
             external_meta = coalesce(external_meta, '{}'::jsonb) || coalesce(p_meta, '{}'::jsonb)
       WHERE id = v_res.id;
    END IF;

    INSERT INTO booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
    VALUES (auth.uid(), 'service_role', 'orders', v_existing.id::text, 'SVC_BOKUN_UPSERT_BOOKING',
            jsonb_build_object('order_no', v_existing.order_no, 'status', v_existing.status),
            jsonb_build_object('action', 'updated', 'external_id', v_ext_id, 'persons', p_persons, 'total_gross', v_total, 'actor', v_actor));

    RETURN jsonb_build_object(
      'ok', true,
      'action', 'updated',
      'order_id', v_existing.id,
      'order_no', v_existing.order_no,
      'reservation_id', v_res.id,
      'starts_at', v_start,
      'ends_at', v_end,
      'total_gross', v_total
    );
  END IF;

  -- Find or create customer
  IF v_email IS NOT NULL THEN
    SELECT id INTO v_cust_id
      FROM booking.customers
     WHERE lower(email) = v_email AND merged_into IS NULL AND archived_at IS NULL
     ORDER BY id
     LIMIT 1;
  END IF;
  IF v_cust_id IS NULL THEN
    INSERT INTO booking.customers(name, email, phone, language, external_source, external_id)
    VALUES (v_name, v_email, nullif(btrim(coalesce(p_customer_phone, '')), ''), 'en', 'bokun', v_ext_id)
    RETURNING id INTO v_cust_id;
  END IF;

  -- Plan space & therapist legs using core booking planner
  BEGIN
    FOR lp IN SELECT * FROM booking._plan_legs(v_prod.id, v_start, v_end, p_persons, NULL, false) LOOP
      v_plan := array_append(v_plan, lp);
    END LOOP;
  EXCEPTION WHEN sqlstate 'BK001' THEN
    GET STACKED DIAGNOSTICS v_ecode = pg_exception_detail;
    IF v_ecode IS DISTINCT FROM 'no_therapist' THEN RAISE; END IF;
    v_plan := '{}';
    v_missing := true;
    FOR lp IN SELECT * FROM booking._plan_legs(v_prod.id, v_start, v_end, p_persons, NULL, false, NULL, true) LOOP
      v_plan := array_append(v_plan, lp);
    END LOOP;
  END;

  SELECT * INTO v_prim FROM unnest(v_plan) u WHERE u.leg_no = 1 AND u.role = 'space';
  IF v_prim.resource_id IS NULL THEN
    PERFORM booking._err('no_primary_leg', 'Tuotteelta puuttuu ensisijainen tila');
  END IF;
  v_off  := (extract(epoch FROM (v_prim.claim_start - v_start)) / 60)::int;
  v_cmin := CASE WHEN v_prim.claim_end >= v_end THEN NULL ELSE (extract(epoch FROM (v_prim.claim_end - v_prim.claim_start)) / 60)::int END;
  v_pools := CASE WHEN v_prim.pool_id IS NULL THEN '{}'::bigint[] ELSE array[v_prim.pool_id] END;

  -- Create order (external_source='bokun' prevents automatic Finnish store confirmation email)
  INSERT INTO booking.orders(
    customer_id, status, payment_status, total_gross, currency,
    source_channel, locale, customer_note, internal_note,
    confirmed_at, external_source, external_id, external_meta
  )
  VALUES (
    v_cust_id, 'confirmed', CASE WHEN p_paid THEN 'paid' ELSE 'unpaid' END,
    v_total, coalesce(nullif(btrim(p_currency), ''), 'EUR'),
    'bokun', 'en', nullif(btrim(coalesce(p_note, '')), ''), v_internal_note,
    now(), 'bokun', v_ext_id,
    jsonb_build_object('experience_id', p_experience_id, 'start_time_id', v_map.start_time_id, 'channel_label', p_channel_label) || coalesce(p_meta, '{}'::jsonb)
  )
  RETURNING * INTO v_order;

  INSERT INTO booking.order_items(
    order_id, product_id, product_name, kind, quantity,
    unit_price_gross, line_total_gross, vat_rate,
    price_breakdown, external_source, external_id, external_product_id
  )
  VALUES (
    v_order.id, v_prod.id, v_prod.name, 'reservation', 1,
    v_total, v_total, v_vat,
    jsonb_build_object('model', 'bokun', 'persons', p_persons, 'experience_id', p_experience_id, 'start_time_id', v_map.start_time_id),
    'bokun', v_ext_id, p_experience_id::text
  )
  RETURNING id INTO v_item_id;

  INSERT INTO booking.reservations(
    order_id, order_item_id, product_id, space_id, mode,
    starts_at, ends_at, persons, pool_ids, status,
    claim_offset_min, claim_minutes, therapist_missing,
    external_source, external_id, external_meta
  )
  VALUES (
    v_order.id, v_item_id, v_prod.id, v_prim.resource_id, v_prim.mode,
    v_start, v_end, p_persons, v_pools, 'confirmed',
    v_off, v_cmin, v_missing,
    'bokun', v_ext_id, coalesce(p_meta, '{}'::jsonb)
  )
  RETURNING * INTO v_res;

  FOR lp IN SELECT * FROM unnest(v_plan) u WHERE NOT (u.leg_no = 1 AND u.role = 'space') ORDER BY u.leg_no LOOP
    INSERT INTO booking.reservation_legs(
      reservation_id, resource_id, role, mode, starts_at, ends_at,
      offset_min, minutes, persons, pool_ids, skill, session_key, quota_exempt, rule_id
    )
    VALUES (
      v_res.id, lp.resource_id, lp.role, lp.mode, lp.claim_start, lp.claim_end,
      lp.offset_min, lp.minutes, lp.persons,
      CASE WHEN lp.pool_id IS NULL THEN '{}'::bigint[] ELSE array[lp.pool_id] END,
      lp.skill, lp.session_key, false, lp.rule_id
    );
  END LOOP;

  IF p_paid AND v_total > 0 THEN
    INSERT INTO booking.payments(
      order_id, method, provider, provider_ref, status, amount, currency,
      paid_at, note, external_source, external_id
    )
    VALUES (
      v_order.id, 'other', 'bokun', v_ext_id, 'paid', v_total, coalesce(nullif(btrim(p_currency), ''), 'EUR'),
      now(), format('Maksettu ulkoisesti (%s, %s)', coalesce(p_channel_label, 'Bókun'), v_ext_id),
      'bokun', v_ext_id
    );
  END IF;

  INSERT INTO booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
  VALUES (auth.uid(), 'service_role', 'orders', v_order.id::text, 'SVC_BOKUN_UPSERT_BOOKING', NULL,
          jsonb_build_object('action', 'created', 'order_no', v_order.order_no, 'reservation_id', v_res.id,
                             'external_id', v_ext_id, 'experience_id', p_experience_id, 'slot_date', p_slot_date,
                             'persons', p_persons, 'total_gross', v_total, 'therapist_missing', v_missing, 'actor', v_actor));

  RETURN jsonb_build_object(
    'ok', true,
    'action', 'created',
    'order_id', v_order.id,
    'order_no', v_order.order_no,
    'reservation_id', v_res.id,
    'starts_at', v_start,
    'ends_at', v_end,
    'total_gross', v_total,
    'therapist_missing', v_missing
  );
END;
$function$;

REVOKE ALL ON FUNCTION booking.svc_bokun_upsert_booking(text, bigint, bigint, date, integer, text, text, text, numeric, text, boolean, text, text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION booking.svc_bokun_upsert_booking(text, bigint, bigint, date, integer, text, text, text, numeric, text, boolean, text, text, jsonb, text) TO service_role;

-- 5. svc_bokun_cancel_booking(p_external_id, p_reason, p_actor)
CREATE OR REPLACE FUNCTION booking.svc_bokun_cancel_booking(
  p_external_id text,
  p_reason text DEFAULT 'Cancelled in Bókun',
  p_actor text DEFAULT 'bokun-webhook'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_ext_id text := nullif(btrim(coalesce(p_external_id, '')), '');
  v_actor text := coalesce(nullif(btrim(coalesce(p_actor, '')), ''), 'bokun-webhook');
  v_reason text := coalesce(nullif(btrim(coalesce(p_reason, '')), ''), 'Cancelled in Bókun');
  o booking.orders;
  r booking.reservations;
  v_ids bigint[] := '{}';
BEGIN
  IF v_ext_id IS NULL THEN
    PERFORM booking._err('invalid_external_id', 'p_external_id vaaditaan');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('bokun:ext:' || v_ext_id, 0));

  SELECT * INTO o
    FROM booking.orders
   WHERE external_source = 'bokun' AND external_id = v_ext_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', true, 'action', 'not_found', 'external_id', v_ext_id);
  END IF;

  IF o.status IN ('cancelled', 'expired') THEN
    RETURN jsonb_build_object('ok', true, 'action', 'already_cancelled', 'order_id', o.id, 'order_no', o.order_no, 'external_id', v_ext_id);
  END IF;

  FOR r IN
    SELECT * FROM booking.reservations
     WHERE order_id = o.id AND status IN ('pending', 'confirmed')
     ORDER BY id
     FOR UPDATE
  LOOP
    UPDATE booking.reservations
       SET status = 'cancelled',
           cancelled_at = now(),
           cancel_reason = v_reason
     WHERE id = r.id;
    v_ids := v_ids || r.id;
  END LOOP;

  UPDATE booking.orders
     SET status = 'cancelled',
         cancelled_at = now(),
         internal_note = concat_ws(E'
', internal_note,
           to_char(now() AT TIME ZONE booking._tz(), 'YYYY-MM-DD HH24:MI') || ' ' || v_actor || ': peruttu (Bókun): ' || v_reason)
   WHERE id = o.id;

  INSERT INTO booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
  VALUES (auth.uid(), 'service_role', 'orders', o.id::text, 'SVC_BOKUN_CANCEL_BOOKING',
          jsonb_build_object('order_no', o.order_no, 'status', o.status),
          jsonb_build_object('order_no', o.order_no, 'status', 'cancelled', 'reservation_ids', to_jsonb(v_ids),
                             'external_id', v_ext_id, 'reason', v_reason, 'actor', v_actor));

  RETURN jsonb_build_object(
    'ok', true,
    'action', 'cancelled',
    'order_id', o.id,
    'order_no', o.order_no,
    'external_id', v_ext_id,
    'cancelled_reservation_ids', to_jsonb(v_ids)
  );
END;
$function$;

REVOKE ALL ON FUNCTION booking.svc_bokun_cancel_booking(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION booking.svc_bokun_cancel_booking(text, text, text) TO service_role;
