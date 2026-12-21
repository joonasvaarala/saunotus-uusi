-- t420_orders_list_item_summary.sql: testaa booking.admin_list_orders items_preview ja item_count (booking_420)
BEGIN;

SET LOCAL ROLE postgres;

DO $$
DECLARE
  v_staff_uid uuid := gen_random_uuid();
  v_cust_id bigint;
  v_prod_sauna bigint;
  v_space_id bigint;
  v_o_gc_prod bigint;
  v_o_gc_open bigint;
  v_o_gc_multi bigint;
  v_o_res bigint;
  v_o_multi_item bigint;
  v_o_empty bigint;
  v_oi_id bigint;
  v_gc_id bigint;
  v_res jsonb;
  v_row jsonb;
  v_item jsonb;
BEGIN
  -- 1. Luo testikäyttäjä (staff)
  INSERT INTO auth.users (id, email) VALUES (v_staff_uid, 't420_staff@example.com');
  INSERT INTO booking.staff (user_id, email, name, role, active)
  VALUES (v_staff_uid, 't420_staff@example.com', 'T420 Staff', 'admin', true)
  ON CONFLICT DO NOTHING;

  -- Aseta JWT-claims staff-käyttäjälle
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_staff_uid::text, 'role', 'authenticated')::text, true);

  -- Asiakas + tuote
  INSERT INTO booking.customers (name, email) VALUES ('T420 Asiakas', 't420@example.com') RETURNING id INTO v_cust_id;
  SELECT id INTO v_prod_sauna FROM kb.products LIMIT 1;
  SELECT id INTO v_space_id FROM booking.resources WHERE kind = 'space' LIMIT 1;

  -- Käytetään kannan valmiita lahjakorttipaketteja (entry_2 = Savusaunavuoro, open = Avoin lahjakortti)

  -- Tilaus 1: Tuotelahjakortti (Savusaunavuoro, 2 hlö)
  INSERT INTO booking.orders (order_no, customer_id, status, payment_status, total_gross, source_channel)
  VALUES (994201, v_cust_id, 'confirmed', 'paid', 58.00, 'web') RETURNING id INTO v_o_gc_prod;
  INSERT INTO booking.order_items (order_id, kind, product_name, quantity, unit_price_gross, line_total_gross, vat_rate)
  VALUES (v_o_gc_prod, 'gift_card', 'Lahjakortti (monikäyttöinen arvoseteli, ei ALV)', 1, 58.00, 58.00, 0) RETURNING id INTO v_oi_id;
  INSERT INTO booking.gift_cards (code, issuer, kind, package_code, initial_amount, balance, status, purchase_order_id, purchase_order_item_id, persons)
  VALUES ('HHT420000001', 'own', 'product', 'entry_2', 58.00, 58.00, 'active', v_o_gc_prod, v_oi_id, 2) RETURNING id INTO v_gc_id;
  UPDATE booking.order_items SET gift_card_id = v_gc_id WHERE id = v_oi_id;

  -- Tilaus 2: Arvolahjakortti (Avoin lahjakortti 50 €) + alennusrivi (alennusrivi EI saa tulla mukaan)
  INSERT INTO booking.orders (order_no, customer_id, status, payment_status, total_gross, source_channel)
  VALUES (994202, v_cust_id, 'confirmed', 'paid', 45.00, 'web') RETURNING id INTO v_o_gc_open;
  INSERT INTO booking.order_items (order_id, kind, product_name, quantity, unit_price_gross, line_total_gross, vat_rate)
  VALUES (v_o_gc_open, 'gift_card', 'Lahjakortti (monikäyttöinen arvoseteli, ei ALV)', 1, 50.00, 50.00, 0) RETURNING id INTO v_oi_id;
  INSERT INTO booking.gift_cards (code, issuer, kind, package_code, initial_amount, balance, status, purchase_order_id, purchase_order_item_id)
  VALUES ('HHT420000002', 'own', 'value', 'open', 50.00, 50.00, 'active', v_o_gc_open, v_oi_id);
  INSERT INTO booking.order_items (order_id, kind, product_name, quantity, unit_price_gross, line_total_gross, vat_rate)
  VALUES (v_o_gc_open, 'discount', 'Alennus (TEST10)', 1, -5.00, -5.00, 0);

  -- Tilaus 3: Usean lahjakortin tilaus (qty = 3)
  INSERT INTO booking.orders (order_no, customer_id, status, payment_status, total_gross, source_channel)
  VALUES (994203, v_cust_id, 'confirmed', 'paid', 174.00, 'web') RETURNING id INTO v_o_gc_multi;
  INSERT INTO booking.order_items (order_id, kind, product_name, quantity, unit_price_gross, line_total_gross, vat_rate)
  VALUES (v_o_gc_multi, 'gift_card', 'Lahjakortti (monikäyttöinen arvoseteli, ei ALV)', 3, 58.00, 174.00, 0) RETURNING id INTO v_oi_id;
  INSERT INTO booking.gift_cards (code, issuer, kind, package_code, initial_amount, balance, status, purchase_order_id, purchase_order_item_id, persons)
  VALUES
    ('HHT42000003A', 'own', 'product', 'entry_2', 58.00, 58.00, 'active', v_o_gc_multi, v_oi_id, 2),
    ('HHT42000003B', 'own', 'product', 'entry_2', 58.00, 58.00, 'active', v_o_gc_multi, v_oi_id, 2),
    ('HHT42000003C', 'own', 'product', 'entry_2', 58.00, 58.00, 'active', v_o_gc_multi, v_oi_id, 2);

  -- Tilaus 4: Saunavuorovaraus (2 hlö)
  INSERT INTO booking.orders (order_no, customer_id, status, payment_status, total_gross, source_channel)
  VALUES (994204, v_cust_id, 'confirmed', 'paid', 58.00, 'web') RETURNING id INTO v_o_res;
  INSERT INTO booking.order_items (order_id, kind, product_id, product_name, quantity, unit_price_gross, line_total_gross, vat_rate)
  VALUES (v_o_res, 'reservation', v_prod_sauna, 'Yleinen vuoro', 1, 58.00, 58.00, 13.5) RETURNING id INTO v_oi_id;
  INSERT INTO booking.reservations (order_id, order_item_id, product_id, space_id, mode, starts_at, ends_at, persons, status, override_reason)
  VALUES (v_o_res, v_oi_id, v_prod_sauna, v_space_id, 'shared', '2026-12-22 18:00+02', '2026-12-22 20:00+02', 2, 'confirmed', 't420');

  -- Tilaus 5: Monirivitilaus (varaus + lisäpalvelu)
  INSERT INTO booking.orders (order_no, customer_id, status, payment_status, total_gross, source_channel)
  VALUES (994205, v_cust_id, 'confirmed', 'paid', 145.00, 'admin') RETURNING id INTO v_o_multi_item;
  INSERT INTO booking.order_items (order_id, kind, product_id, product_name, quantity, unit_price_gross, line_total_gross, vat_rate)
  VALUES (v_o_multi_item, 'reservation', v_prod_sauna, 'Hoito + sauna', 1, 115.00, 115.00, 25.5) RETURNING id INTO v_oi_id;
  INSERT INTO booking.order_items (order_id, kind, product_name, quantity, unit_price_gross, line_total_gross, vat_rate, parent_item_id)
  VALUES (v_o_multi_item, 'addon', 'Turvenaamio', 1, 30.00, 30.00, 25.5, v_oi_id);

  -- Tilaus 6: Tyhjä / legacy-tilaus ilman rivejä
  INSERT INTO booking.orders (order_no, customer_id, status, payment_status, total_gross, source_channel)
  VALUES (994206, v_cust_id, 'confirmed', 'paid', 20.00, 'web') RETURNING id INTO v_o_empty;

  -- Testi A: Tuotelahjakortti (#994201)
  v_res := booking.admin_list_orders(p_search := '994201', p_payment_filter := 'all');
  v_row := v_res->'rows'->0;
  IF (v_row->>'item_count')::int <> 1 THEN
    RAISE EXCEPTION 'T420-A: expected item_count=1, got %', v_row->>'item_count';
  END IF;
  v_item := v_row->'items_preview'->0;
  IF v_item->>'name' <> 'Savusaunavuoro' OR v_item->>'kind' <> 'gift_card' OR v_item->>'gc_kind' <> 'product' OR (v_item->>'persons')::int <> 2 THEN
    RAISE EXCEPTION 'T420-A: unexpected product gift card preview: %', v_item;
  END IF;

  -- Testi B: Arvolahjakortti + discount-suodatus (#994202)
  v_res := booking.admin_list_orders(p_search := '994202', p_payment_filter := 'all');
  v_row := v_res->'rows'->0;
  IF (v_row->>'item_count')::int <> 1 THEN
    RAISE EXCEPTION 'T420-B: discount row should be excluded, expected item_count=1, got %', v_row->>'item_count';
  END IF;
  v_item := v_row->'items_preview'->0;
  IF v_item->>'name' <> 'Avoin lahjakortti' OR v_item->>'gc_kind' <> 'value' OR (v_item->>'amount')::numeric <> 50.00 THEN
    RAISE EXCEPTION 'T420-B: unexpected open gift card preview: %', v_item;
  END IF;

  -- Testi C: Usean lahjakortin tilaus (#994203)
  v_res := booking.admin_list_orders(p_search := '994203', p_payment_filter := 'all');
  v_row := v_res->'rows'->0;
  v_item := v_row->'items_preview'->0;
  IF (v_item->>'qty')::int <> 3 OR v_item->>'name' <> 'Savusaunavuoro' THEN
    RAISE EXCEPTION 'T420-C: expected qty=3 Savusaunavuoro, got %', v_item;
  END IF;

  -- Testi D: Saunavuorovaraus (#994204)
  v_res := booking.admin_list_orders(p_search := '994204', p_payment_filter := 'all');
  v_row := v_res->'rows'->0;
  v_item := v_row->'items_preview'->0;
  IF v_item->>'name' <> 'Yleinen vuoro' OR v_item->>'kind' <> 'reservation' OR (v_item->>'persons')::int <> 2 OR v_row->>'first_start' IS NULL THEN
    RAISE EXCEPTION 'T420-D: unexpected reservation preview: % (first_start=%)', v_item, v_row->>'first_start';
  END IF;

  -- Testi E: Monirivitilaus (#994205)
  v_res := booking.admin_list_orders(p_search := '994205', p_payment_filter := 'all');
  v_row := v_res->'rows'->0;
  IF (v_row->>'item_count')::int <> 2 OR jsonb_array_length(v_row->'items_preview') <> 2 THEN
    RAISE EXCEPTION 'T420-E: expected item_count=2, got % / %', v_row->>'item_count', v_row->'items_preview';
  END IF;
  IF (v_row->'items_preview'->0->>'name') <> 'Hoito + sauna' OR (v_row->'items_preview'->1->>'name') <> 'Turvenaamio' THEN
    RAISE EXCEPTION 'T420-E: unexpected multi-item preview: %', v_row->'items_preview';
  END IF;

  -- Testi F: Tyhjä / legacy-tilaus (#994206)
  v_res := booking.admin_list_orders(p_search := '994206', p_payment_filter := 'all');
  v_row := v_res->'rows'->0;
  IF (v_row->>'item_count')::int <> 0 OR v_row->'items_preview' <> '[]'::jsonb THEN
    RAISE EXCEPTION 'T420-F: expected empty items_preview, got % / %', v_row->>'item_count', v_row->'items_preview';
  END IF;

  -- Testi G: Sivutus (p_limit=2, p_offset=1) palauttaa oikein items_preview
  v_res := booking.admin_list_orders(p_search := 'T420 Asiakas', p_payment_filter := 'all', p_sort := 'order_no_desc', p_limit := 2, p_offset := 1);
  IF (v_res->>'total')::int <> 6 OR jsonb_array_length(v_res->'rows') <> 2 THEN
    RAISE EXCEPTION 'T420-G: pagination failed: total=%, rows=%', v_res->>'total', jsonb_array_length(v_res->'rows');
  END IF;
  IF (v_res->'rows'->0->>'order_no')::bigint <> 994205 OR (v_res->'rows'->0->>'item_count')::int <> 2 THEN
    RAISE EXCEPTION 'T420-G: unexpected paged row: %', v_res->'rows'->0;
  END IF;

  RAISE NOTICE 't420_orders_list_item_summary: ALL 7 TESTS PASSED';
END $$;

ROLLBACK;
