-- t421_orders_list_item_kind.sql: testaa booking.admin_list_orders items_preview.kind (training, gift_card, reservation, product) (booking_421)
BEGIN;

SET LOCAL ROLE postgres;

DO $$
DECLARE
  v_staff_uid uuid := gen_random_uuid();
  v_cust_id bigint;
  v_prod_train bigint;
  v_prod_sauna bigint;
  v_space_id bigint;
  v_o_train_cat bigint;
  v_o_train_tp bigint;
  v_o_prod bigint;
  v_oi_id bigint;
  v_res_id bigint;
  v_res jsonb;
  v_item jsonb;
BEGIN
  INSERT INTO auth.users (id, email) VALUES (v_staff_uid, 't421_staff@example.com');
  INSERT INTO booking.staff (user_id, email, name, role, active)
  VALUES (v_staff_uid, 't421_staff@example.com', 'T421 Staff', 'admin', true)
  ON CONFLICT DO NOTHING;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_staff_uid::text, 'role', 'authenticated')::text, true);

  INSERT INTO booking.customers (name, email) VALUES ('T421 Asiakas', 't421@example.com') RETURNING id INTO v_cust_id;

  SELECT id INTO v_prod_train FROM kb.products WHERE category = 'training' LIMIT 1;
  IF v_prod_train IS NULL THEN
    INSERT INTO kb.products (code, name, category, active)
    VALUES ('t421_training', 'T421 Perinnesaunottajakoulutus', 'training', true)
    RETURNING id INTO v_prod_train;
  END IF;

  SELECT id INTO v_prod_sauna FROM kb.products WHERE coalesce(category, '') NOT IN ('training', 'gift_card') LIMIT 1;
  SELECT id INTO v_space_id FROM booking.resources WHERE kind = 'space' LIMIT 1;

  -- Tilaus 1: Koulutus (kb.products.category = 'training', oi.kind = 'reservation')
  INSERT INTO booking.orders (order_no, customer_id, status, payment_status, total_gross, source_channel)
  VALUES (994211, v_cust_id, 'confirmed', 'paid', 390.00, 'web') RETURNING id INTO v_o_train_cat;
  INSERT INTO booking.order_items (order_id, kind, product_id, product_name, quantity, unit_price_gross, line_total_gross, vat_rate)
  VALUES (v_o_train_cat, 'reservation', v_prod_train, 'Perinnesaunottajakoulutus', 1, 390.00, 390.00, 25.5);

  -- Tilaus 2: Koulutus (ilman product_id:tä, tunnistus booking.training_participants kautta)
  INSERT INTO booking.orders (order_no, customer_id, status, payment_status, total_gross, source_channel)
  VALUES (994212, v_cust_id, 'confirmed', 'paid', 290.00, 'web') RETURNING id INTO v_o_train_tp;
  INSERT INTO booking.order_items (order_id, kind, product_name, quantity, unit_price_gross, line_total_gross, vat_rate)
  VALUES (v_o_train_tp, 'product', 'Saunottajakurssi', 1, 290.00, 290.00, 25.5) RETURNING id INTO v_oi_id;
  INSERT INTO booking.reservations (order_id, order_item_id, product_id, space_id, mode, starts_at, ends_at, persons, status, override_reason)
  VALUES (v_o_train_tp, v_oi_id, v_prod_train, v_space_id, 'shared', '2027-01-16 10:00+02', '2027-01-16 16:00+02', 1, 'confirmed', 't421')
  RETURNING id INTO v_res_id;
  INSERT INTO booking.training_participants (reservation_id, order_id, name, email, privacy_consent_at, deposit_paid)
  VALUES (v_res_id, v_o_train_tp, 'T421 Asiakas', 't421@example.com', now(), 290.00);

  -- Tilaus 3: Pelkkä tuotteen osto
  INSERT INTO booking.orders (order_no, customer_id, status, payment_status, total_gross, source_channel)
  VALUES (994213, v_cust_id, 'confirmed', 'paid', 58.00, 'web') RETURNING id INTO v_o_prod;
  INSERT INTO booking.order_items (order_id, kind, product_id, product_name, quantity, unit_price_gross, line_total_gross, vat_rate)
  VALUES (v_o_prod, 'product', v_prod_sauna, 'Pellavapyyhe', 2, 29.00, 58.00, 25.5);

  -- Testi A: category = 'training' -> kind = 'training'
  v_res := booking.admin_list_orders(p_search := '994211', p_payment_filter := 'all');
  v_item := v_res->'rows'->0->'items_preview'->0;
  IF v_item->>'kind' <> 'training' OR v_item->>'name' <> 'Perinnesaunottajakoulutus' THEN
    RAISE EXCEPTION 'T421-A: expected kind=training, got %', v_item;
  END IF;

  -- Testi B: training_participants -> kind = 'training'
  v_res := booking.admin_list_orders(p_search := '994212', p_payment_filter := 'all');
  v_item := v_res->'rows'->0->'items_preview'->0;
  IF v_item->>'kind' <> 'training' THEN
    RAISE EXCEPTION 'T421-B: expected kind=training via training_participants, got %', v_item;
  END IF;

  -- Testi C: pelkkä tuote -> kind = 'product'
  v_res := booking.admin_list_orders(p_search := '994213', p_payment_filter := 'all');
  v_item := v_res->'rows'->0->'items_preview'->0;
  IF v_item->>'kind' <> 'product' OR (v_item->>'qty')::int <> 2 THEN
    RAISE EXCEPTION 'T421-C: expected kind=product qty=2, got %', v_item;
  END IF;

  RAISE NOTICE 't421_orders_list_item_kind: ALL 3 TESTS PASSED';
END $$;

ROLLBACK;
