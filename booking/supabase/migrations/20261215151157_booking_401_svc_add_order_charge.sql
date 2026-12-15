-- booking_401: svc_add_order_charge — lisärivi (tuote tai vapaa rivi) jo menneelle/maksetulle tilaukselle + erotuksen Montonio-maksulinkki (BOT-60)
-- Taustaa: svc_add_person_to_booking estää menneen vuoron ja svc_add_order_items vaatii vapaalle riville bookings.override-oikeuden.
-- Tämä toiminto ei tee vuoromuutoksia: se lisää tilaukselle vain laskutusrivin ja luo maksulinkin vain uuden rivin summalle
-- (sama _create_link_payment-mekanismi kuin svc_create_payment_link / svc_add_person_to_booking).
-- p_preview = true (oletus) ei kirjoita mitään (alitapahtuma perutaan). Sähköposti lähtee vain p_notify_customer = true (oletus false).
-- Joonaksen hyväksyntä: Asiakaspalvelun chat 15.12.2026 klo 17.07 ("Kolmonen pyydä toiminto ja lähetä maksulinkki tuosta yhdestä henkilöstä").

CREATE OR REPLACE FUNCTION booking.svc_add_order_charge(
  p_order_no bigint,
  p_note text,
  p_actor text,
  p_description text DEFAULT NULL,
  p_amount numeric DEFAULT NULL,
  p_quantity integer DEFAULT 1,
  p_product_id bigint DEFAULT NULL,
  p_vat_rate numeric DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL,
  p_preview boolean DEFAULT true,
  p_expires_days integer DEFAULT NULL,
  p_notify_customer boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
declare
  v_actor text; v_note text; v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_preview boolean := coalesce(p_preview, true); v_notify boolean := coalesce(p_notify_customer, false);
  v_qty integer := coalesce(p_quantity, 1);
  o booking.orders; pr kb.products; v_prev jsonb;
  v_desc text; v_unit numeric; v_vat numeric; v_line numeric; v_kind text; v_prod_id bigint; v_item bigint;
  v_total0 numeric; v_total1 numeric; v_pay jsonb; v_pid bigint; v_link jsonb; v_url text; v_base text;
  v_mail0 bigint; v_mail1 bigint; v_mailq boolean := false; v_has_email boolean;
  v_out jsonb; v_dry boolean := false; v_msg text;
begin
  v_actor := booking._svc_bot_args(p_note, p_actor);
  v_note := btrim(p_note);
  if p_order_no is null then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  if v_key is not null and char_length(v_key) > 100 then perform booking._err('invalid_param', 'Idempotenssiavain enintään 100 merkkiä'); end if;
  if not v_preview and v_key is null then perform booking._err('key_required', 'Anna idempotenssiavain (p_idempotency_key), kun p_preview = false'); end if;
  if p_expires_days is not null and (p_expires_days < 1 or p_expires_days > 60) then perform booking._err('invalid_param', 'Linkin voimassaolo 1–60 päivää'); end if;
  if v_qty not between 1 and 99 then perform booking._err('invalid_items', 'Määrä 1–99'); end if;
  if p_product_id is null and nullif(btrim(coalesce(p_description, '')), '') is null then
    perform booking._err('invalid_items', 'Anna tuote (p_product_id) tai vapaan rivin kuvaus (p_description)');
  end if;

  select * into o from booking.orders where order_no = p_order_no for update;
  if not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;

  -- Rivi: tuote tai vapaa rivi (hinta ja ALV)
  v_prod_id := null; v_kind := 'fee';
  if p_product_id is not null then
    select * into pr from kb.products where id = p_product_id and active;
    if not found then perform booking._err('item_not_found', 'Tuotetta ei löydy tai se ei ole aktiivinen'); end if;
    if pr.category in ('gift_card', 'season_card', 'training') then perform booking._err('product_out_of_scope', 'Lahjakortti-, kausikortti- ja koulutustuotteita ei lisätä tällä toiminnolla'); end if;
    if pr.vat_rate is null then perform booking._err('vat_missing', 'Tuotteelta puuttuu ALV-kanta'); end if;
    if p_vat_rate is not null and p_vat_rate is distinct from pr.vat_rate then perform booking._err('invalid_vat', 'ALV-kanta ei vastaa tuotteen ALV-kantaa (' || pr.vat_rate || ')'); end if;
    v_vat := pr.vat_rate;
    v_unit := coalesce(p_amount, pr.price);
    v_desc := coalesce(nullif(btrim(coalesce(p_description, '')), ''), pr.name);
    if pr.category = 'product_rental' then v_kind := 'product'; v_prod_id := pr.id; end if;
  else
    v_unit := p_amount;
    v_desc := btrim(p_description);
    v_vat := p_vat_rate;
    if v_vat is null then
      -- oletus: tilauksen suurimman rivin ALV
      select i.vat_rate into v_vat from booking.order_items i
       where i.order_id = o.id and i.line_total_gross > 0 order by i.line_total_gross desc, i.id limit 1;
    end if;
  end if;
  if v_unit is null then perform booking._err('invalid_amount', 'Anna rivin hinta (p_amount)'); end if;
  if v_unit <= 0 or v_unit > 99999.99 or v_unit <> round(v_unit, 2) then perform booking._err('invalid_amount', 'Summa pitää olla positiivinen, enintään 2 desimaalia'); end if;
  if char_length(v_desc) not between 3 and 120 then perform booking._err('invalid_items', 'Kuvaus 3–120 merkkiä'); end if;
  if v_vat is null then perform booking._err('invalid_vat', 'ALV-kanta puuttuu: anna p_vat_rate'); end if;
  if not booking._vat_active(v_vat) then perform booking._err('invalid_vat', 'ALV-kanta ei ole sallittu: ' || v_vat); end if;
  v_line := v_unit * v_qty;

  -- Idempotenssi: sama avain + samat parametrit palauttaa saman tuloksen
  if v_key is not null then v_prev := o.external_meta -> 'add_charge_keys' -> v_key; end if;
  if v_prev is not null then
    if (v_prev -> 'item' ->> 'name') = v_desc and (v_prev -> 'item' ->> 'line_total')::numeric = v_line and (v_prev -> 'item' ->> 'quantity')::int = v_qty then
      v_pid := nullif(v_prev ->> 'payment_id', '')::bigint;
      if v_pid is not null then
        v_link := booking._link_json(v_pid);
        v_base := rtrim(booking._setting('site_base_url', to_jsonb('https://saunotus.fi'::text)) #>> '{}', '/');
        v_url := v_base || (v_link ->> 'link_path');
      end if;
      return v_prev || jsonb_build_object('ok', true, 'idempotent', true, 'preview', false, 'link_url', v_url,
               'link_status', (select p.status from booking.payments p where p.id = v_pid),
               'expires_at', v_link -> 'expires_at', 'email_queued', false, 'balance', booking._order_balance(o.id));
    end if;
    perform booking._err('idempotency_conflict', 'Idempotenssiavain on jo käytetty eri parametreilla');
  end if;

  -- Tilauksen ehdot: täysin maksettu, ei avointa linkkiä, ei laskutuslukkoa (menneisyys sallitaan)
  if o.external_source is not null then perform booking._err('unsupported', 'Tilaus on tuotu muusta lähteestä: hoida hallinnan kautta'); end if;
  if o.status not in ('confirmed', 'completed') then perform booking._err('not_changeable', 'Vain vahvistettuun tai suoritettuun tilaukseen voi lisätä rivin (tila ' || o.status || ')'); end if;
  if booking._order_invoice_locked(o.id) then perform booking._err('order_invoiced', 'Tilaus on laskutettu: rivejä ja maksuja ei voi muuttaa. Tee korjaus hyvityslaskulla.'); end if;
  if exists (select 1 from booking.payments p where p.order_id = o.id and p.status = 'pending' and p.provider <> 'manual' and (p.link_expires_at is null or p.link_expires_at > now())) then
    perform booking._err('open_link_exists', 'Tilauksella on jo avoin maksulinkki: hoida hallinnan kautta');
  end if;
  if o.payment_status <> 'paid' or coalesce((booking._order_balance(o.id) ->> 'unpaid')::numeric, 0) > 0.004 then
    perform booking._err('not_paid', 'Tilaus ei ole täysin maksettu (payment_status ' || o.payment_status || '): hoida hallinnan kautta');
  end if;

  v_total0 := o.total_gross;
  select count(*) into v_mail0 from booking.email_outbox;
  select (c.email is not null and booking._valid_email(c.email)) into v_has_email from booking.customers c where c.id = o.customer_id;

  begin
    insert into booking.order_items(order_id, product_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate, price_breakdown)
    values (o.id, v_prod_id, v_desc, v_kind, v_qty, v_unit, v_line, v_vat,
            jsonb_build_object('model', 'svc_add_order_charge', 'source', 'svc_add_order_charge', 'catalog_product_id', p_product_id, 'by', v_actor))
    returning id into v_item;
    update booking.orders set total_gross = total_gross + v_line where id = o.id returning total_gross into v_total1;
    perform booking._sync_placeholder(o.id);
    perform booking._refresh_order_payment(o.id);

    v_pay := booking._create_link_payment(o.id, p_expires_days, 'Lisärivi: ' || v_desc || ' (' || v_actor || ')');
    v_pid := (v_pay ->> 'payment_id')::bigint;

    if v_notify and not v_preview then
      v_mailq := booking._enqueue_email('payment_link', o.id, null, v_pid, 'payment_link:' || v_pid || ':' || to_char(now(), 'YYYYMMDDHH24MI'));
    end if;

    v_out := jsonb_build_object('ok', true, 'order_no', o.order_no, 'order_id', o.id,
      'item', jsonb_build_object('item_id', v_item, 'name', v_desc, 'kind', v_kind, 'product_id', p_product_id, 'quantity', v_qty,
                                 'unit_price', v_unit, 'line_total', v_line, 'vat_rate', v_vat),
      'total_before', v_total0, 'total_after', v_total1,
      'payment_id', v_pid, 'amount', (v_pay ->> 'amount')::numeric, 'reused_link', coalesce((v_pay ->> 'reused')::boolean, false),
      'online_payment_enabled', booking._montonio_online(),
      'notify_customer', v_notify, 'customer_has_email', coalesce(v_has_email, false), 'email_queued', v_mailq);

    if not v_preview then
      if v_key is not null then
        update booking.orders
           set external_meta = coalesce(external_meta, '{}'::jsonb)
                 || jsonb_build_object('add_charge_keys', coalesce(external_meta -> 'add_charge_keys', '{}'::jsonb)
                      || jsonb_build_object(v_key, v_out || jsonb_build_object('at', now(), 'by', v_actor)))
         where id = o.id;
      end if;
      perform booking._svc_bot_note(o.id, v_actor, 'lisätty rivi "' || v_desc || '" ' || v_line || ' € (ALV ' || v_vat || ' %), maksulinkki '
        || (v_pay ->> 'amount') || ' €' || case when v_mailq then ' (sähköposti jonossa)' else ' (ei lähetetty)' end || '. Syy: ' || v_note);
      perform booking._svc_bot_audit('SVC_ADD_ORDER_CHARGE', 'orders', o.id::text,
        jsonb_build_object('order_no', o.order_no, 'total', v_total0),
        jsonb_build_object('order_no', o.order_no, 'by', v_actor, 'note', v_note, 'result', v_out, 'idempotency_key', v_key, 'preview', false));
    end if;

    if not v_notify or v_preview then
      select count(*) into v_mail1 from booking.email_outbox;
      if v_mail1 <> v_mail0 then perform booking._err('email_guard', 'Toiminto ei saa jonottaa sähköpostia ilman p_notify_customer = true'); end if;
    end if;

    if v_preview then raise exception using errcode = 'BKDRY', message = v_out::text; end if;
  exception when sqlstate 'BKDRY' then
    get stacked diagnostics v_msg = message_text;
    v_out := v_msg::jsonb; v_dry := true;
  end;

  if v_dry then
    return v_out || jsonb_build_object('preview', true, 'idempotent', false, 'payment_id', null, 'link_url', null, 'email_queued', false,
                                       'amount_would_be', v_out -> 'amount', 'balance', booking._order_balance(o.id));
  end if;

  v_link := booking._link_json(v_pid);
  v_base := rtrim(booking._setting('site_base_url', to_jsonb('https://saunotus.fi'::text)) #>> '{}', '/');
  v_url := v_base || (v_link ->> 'link_path');
  return v_out || jsonb_build_object('preview', false, 'idempotent', false, 'link_url', v_url, 'expires_at', v_link -> 'expires_at',
    'link_status', (select p.status from booking.payments p where p.id = v_pid), 'balance', booking._order_balance(o.id));
end
$function$;

REVOKE ALL ON FUNCTION booking.svc_add_order_charge(bigint, text, text, text, numeric, integer, bigint, numeric, text, boolean, integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION booking.svc_add_order_charge(bigint, text, text, text, numeric, integer, bigint, numeric, text, boolean, integer, boolean) TO service_role;
COMMENT ON FUNCTION booking.svc_add_order_charge(bigint, text, text, text, numeric, integer, bigint, numeric, text, boolean, integer, boolean) IS
  'booking_401 (BOT-60): lisää täysin maksetulle (myös menneelle) tilaukselle rivin (tuote p_product_id tai vapaa rivi p_description + p_amount, ALV tuotteen/p_vat_rate/tilauksen suurimman rivin mukaan), päivittää summan ja luo vain uuden rivin summalle Montonio-maksulinkin (_create_link_payment). p_preview=true (oletus) ei kirjoita mitään. Sähköposti vain p_notify_customer=true. Idempotenssi p_idempotency_key (orders.external_meta.add_charge_keys). Loki: audit_log SVC_ADD_ORDER_CHARGE + tilauksen sisäinen muistiinpano.';
