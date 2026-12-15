-- booking_402: svc_add_gift_card_value_with_payment — olemassa olevan lahjakortin arvonkorotus maksulinkillä (BOT-61)
-- Malli: korotus on OMA tilaus (uusi tilaus, yksi lahjakorttirivi, ei ALV, maksulinkki = Montonio) -- alkuperäinen ostotilaus, sen kuitti ja kortin ostorivi pysyvät koskemattomina.
--   * tilaus: orders.external_meta.gc_topup = {gift_card_id, add_value, charge_amount, bonus, state: pending|applied|reversed|needs_review|expired}
--   * kortin arvo (saldo + initial_amount) nousee VASTA kun maksu on maksettu: trigger payments (status -> paid) kutsuu _gc_topup_paid_trg()
--     - kaikki maksupolut (Montonio-webhook payment_mark_paid, käsin kirjattu maksu jne.) kulkevat payments.status-muutoksen kautta
--     - idempotentti: tila pending -> applied + ledger-tarkistus (payment_id); kortti lukitaan FOR UPDATE
--     - kirjanpito: ledger 'purchase' = maksettu osuus (täsmää kuittiin, lahjakortin myynti), 'adjust' = lisäarvo ilman rahaa (charge < add)
--   * maksu peruuntuu/vanhenee: kortti ei muutu; vanhentuneen linkin tilaus perutaan (state expired)
--   * täysi hyvitys (payments.status = refunded): korotus puretaan kortilta (ledger 'refund'), jos saldo riittää; muuten state needs_review + muistiinpano
--   * orders_confirmed_mail_trg ei lähetä tilausvahvistusta korotustilaukselle (kuitti lähtee normaalisti)
-- Preview (p_preview = true, oletus) ei kirjoita mitään (ei kuluta tilausnumeroa). Sähköposti (maksulinkki) vain p_notify_customer = true.
-- Joonaksen hyväksyntä: Asiakaspalvelun chat 15.12.2026 klo 17.25 ("Joo teet toiminto ja tee kuten suosittelet", t573u).

CREATE INDEX IF NOT EXISTS orders_gc_topup_idx ON booking.orders (((external_meta -> 'gc_topup' ->> 'gift_card_id')::bigint)) WHERE external_meta ? 'gc_topup';

-- 1) Tilausvahvistus ei kuulu arvonkorotukselle
CREATE OR REPLACE FUNCTION booking.orders_confirmed_mail_trg()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare pid bigint;
begin
  if new.external_source is not null then return null; end if;
  if not booking._vc_partner_order(new.id) and not (coalesce(new.external_meta, '{}'::jsonb) ? 'gc_topup') then
    if booking._enqueue_email('order_confirmation', new.id, null, null, 'order_confirmation:' || new.id) then
      update booking.email_outbox set next_attempt_at = now() + interval '45 seconds' where dedupe_key = 'order_confirmation:' || new.id;
    end if;
  end if;
  for pid in select p.id from booking.payments p
              where p.order_id = new.id and p.status in ('paid', 'partially_refunded')
                and not exists (select 1 from booking.receipts rc where rc.payment_id = p.id and rc.kind = 'receipt')
                and not booking._acct_excluded(new.id, p.id)
                and p.method is distinct from 'invoice'
              order by p.id loop
    perform booking._on_payment_paid(pid);
  end loop;
  return null;
end $function$;

-- 2) Korotuksen kytkentä maksun tilamuutoksiin
CREATE OR REPLACE FUNCTION booking._gc_topup_paid_trg()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  o booking.orders; g booking.gift_cards; t jsonb; v_state text; v_add numeric; v_chg numeric; v_bonus numeric;
  v_paid numeric; v_bal0 numeric; v_bal1 numeric; v_meta jsonb; v_why text; v_today date := booking._gc_today();
begin
  select * into o from booking.orders where id = new.order_id and external_meta ? 'gc_topup' for update;
  if not found then return null; end if;
  t := o.external_meta -> 'gc_topup';
  v_state := t ->> 'state';
  v_add := (t ->> 'add_value')::numeric; v_chg := (t ->> 'charge_amount')::numeric; v_bonus := round(v_add - v_chg, 2);

  if new.status = 'paid' then
    if v_state <> 'pending' then return null; end if;   -- idempotentti: jo käsitelty (applied/reversed/needs_review/expired)
    if exists (select 1 from booking.gift_card_ledger l where l.payment_id = new.id and l.order_id = o.id) then return null; end if;
    select coalesce(sum(p.amount) filter (where p.status in ('paid', 'partially_refunded', 'refunded')), 0) into v_paid from booking.payments p where p.order_id = o.id;
    if v_paid + 0.004 < o.total_gross then return null; end if;   -- osamaksu: odotetaan loppu
    select * into g from booking.gift_cards where id = (t ->> 'gift_card_id')::bigint for update;
    v_why := case
      when not found then 'kortti puuttuu'
      when new.method in ('gift_card', 'invoice') or booking._is_partner_method(new.method) then 'maksutapa ' || new.method || ' ei ole rahamaksu'
      when o.status not in ('pending', 'confirmed', 'completed') then 'tilaus on ' || o.status
      when g.status <> 'active' then 'kortin tila on ' || g.status
      when g.valid_to is not null and g.valid_to < v_today then 'kortti on vanhentunut ' || g.valid_to
      else null end;
    if v_why is not null then
      update booking.orders set external_meta = external_meta || jsonb_build_object('gc_topup', t || jsonb_build_object('state', 'needs_review', 'review_reason', v_why, 'payment_id', new.id, 'at', now())),
             internal_note = concat_ws(E'\n', internal_note, to_char(now() at time zone booking._tz(), 'YYYY-MM-DD HH24:MI') || ' järjestelmä: ARVONKOROTUSTA EI KIRJATTU KORTILLE (' || v_why || ') – tarkista käsin / palauta maksu')
       where id = o.id;
      insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, new_data)
      values (null, 'bot', 'orders', o.id::text, 'GC_TOPUP_NEEDS_REVIEW', jsonb_build_object('order_no', o.order_no, 'payment_id', new.id, 'reason', v_why, 'gift_card_id', t -> 'gift_card_id'));
      return null;
    end if;
    v_bal0 := g.balance;
    v_meta := jsonb_build_object('source', 'gc_topup', 'topup_order_no', o.order_no, 'add_value', v_add, 'charge_amount', v_chg, 'bonus', v_bonus);
    v_bal1 := booking._gc_apply(g.id, v_chg, 'purchase', o.id, new.id, 'Arvonkorotus (tilaus ' || o.order_no || '): maksettu osuus', v_meta);
    if v_bonus > 0 then
      v_bal1 := booking._gc_apply(g.id, v_bonus, 'adjust', o.id, new.id, 'Arvonkorotus (tilaus ' || o.order_no || '): lisäarvo ilman maksua (joulun hinta)', v_meta);
    end if;
    update booking.gift_cards set initial_amount = initial_amount + v_add where id = g.id;
    update booking.orders set external_meta = external_meta || jsonb_build_object('gc_topup', t || jsonb_build_object('state', 'applied', 'payment_id', new.id, 'applied_at', now(), 'balance_before', v_bal0, 'balance_after', v_bal1))
     where id = o.id;
    insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, new_data)
    values (null, 'bot', 'gift_cards', g.id::text, 'GC_TOPUP_APPLIED', jsonb_build_object('order_no', o.order_no, 'payment_id', new.id, 'add_value', v_add, 'charge_amount', v_chg, 'balance_before', v_bal0, 'balance_after', v_bal1));
    return null;
  end if;

  if new.status = 'refunded' then
    if v_state <> 'applied' then return null; end if;
    select * into g from booking.gift_cards where id = (t ->> 'gift_card_id')::bigint for update;
    if not found or g.status not in ('active', 'used', 'expired') or g.balance + 0.004 < v_add then
      update booking.orders set external_meta = external_meta || jsonb_build_object('gc_topup', t || jsonb_build_object('state', 'needs_review', 'review_reason', 'hyvitys: kortin saldo ei riitä korotuksen purkuun', 'at', now())),
             internal_note = concat_ws(E'\n', internal_note, to_char(now() at time zone booking._tz(), 'YYYY-MM-DD HH24:MI') || ' järjestelmä: ARVONKOROTUS HYVITETTY MUTTA KORTTI KÄYTETTY – pura korotus käsin')
       where id = o.id;
      insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, new_data)
      values (null, 'bot', 'orders', o.id::text, 'GC_TOPUP_NEEDS_REVIEW', jsonb_build_object('order_no', o.order_no, 'payment_id', new.id, 'reason', 'refund_balance_low'));
      return null;
    end if;
    v_bal1 := booking._gc_apply(g.id, -v_add, 'refund', o.id, new.id, 'Arvonkorotus (tilaus ' || o.order_no || ') hyvitetty: korotus purettu',
                                jsonb_build_object('source', 'gc_topup', 'topup_order_no', o.order_no, 'add_value', v_add));
    update booking.gift_cards set initial_amount = greatest(initial_amount - v_add, 0) where id = g.id;
    update booking.orders set external_meta = external_meta || jsonb_build_object('gc_topup', t || jsonb_build_object('state', 'reversed', 'reversed_at', now(), 'balance_after_reversal', v_bal1)) where id = o.id;
    insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, new_data)
    values (null, 'bot', 'gift_cards', g.id::text, 'GC_TOPUP_REVERSED', jsonb_build_object('order_no', o.order_no, 'payment_id', new.id, 'add_value', v_add, 'balance_after', v_bal1));
    return null;
  end if;

  -- maksulinkki vanheni (expire_payment_links): ei muutosta korttiin; tilaus perutaan, kun muuta avointa maksua ei ole
  if new.status in ('cancelled', 'failed') and v_state = 'pending' and old.status = 'pending' and coalesce(new.note, '') like '%maksulinkki vanheni%'
     and not exists (select 1 from booking.payments p where p.order_id = o.id and p.id <> new.id and p.status in ('pending', 'paid')) then
    update booking.orders set status = 'cancelled', cancelled_at = coalesce(cancelled_at, now()),
           external_meta = external_meta || jsonb_build_object('gc_topup', t || jsonb_build_object('state', 'expired', 'at', now()))
     where id = o.id and status = 'pending';
    insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, new_data)
    values (null, 'bot', 'orders', o.id::text, 'GC_TOPUP_EXPIRED', jsonb_build_object('order_no', o.order_no, 'payment_id', new.id, 'gift_card_id', t -> 'gift_card_id'));
  end if;
  return null;
end $function$;

DROP TRIGGER IF EXISTS zz_gc_topup_paid_ins ON booking.payments;
CREATE TRIGGER zz_gc_topup_paid_ins AFTER INSERT ON booking.payments FOR EACH ROW WHEN (new.status = 'paid') EXECUTE FUNCTION booking._gc_topup_paid_trg();
DROP TRIGGER IF EXISTS zz_gc_topup_paid_upd ON booking.payments;
CREATE TRIGGER zz_gc_topup_paid_upd AFTER UPDATE OF status ON booking.payments FOR EACH ROW WHEN (new.status = 'paid' AND old.status IS DISTINCT FROM 'paid') EXECUTE FUNCTION booking._gc_topup_paid_trg();
DROP TRIGGER IF EXISTS zz_gc_topup_unpaid_upd ON booking.payments;
CREATE TRIGGER zz_gc_topup_unpaid_upd AFTER UPDATE OF status ON booking.payments FOR EACH ROW WHEN (new.status IN ('cancelled', 'failed', 'refunded') AND old.status IS DISTINCT FROM new.status) EXECUTE FUNCTION booking._gc_topup_paid_trg();
REVOKE ALL ON FUNCTION booking._gc_topup_paid_trg() FROM PUBLIC, anon, authenticated;

-- 3) Palvelutoiminto
CREATE OR REPLACE FUNCTION booking.svc_add_gift_card_value_with_payment(
  p_note text,
  p_actor text,
  p_gift_card_id bigint DEFAULT NULL,
  p_code text DEFAULT NULL,
  p_add_value numeric DEFAULT NULL,
  p_charge_amount numeric DEFAULT NULL,
  p_description text DEFAULT NULL,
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
  v_code text; g booking.gift_cards; cu booking.customers; o booking.orders; ob record;
  v_desc text; v_bonus numeric; v_req jsonb; v_prev jsonb; v_today date := booking._gc_today();
  v_has_email boolean; v_item bigint; v_pay jsonb; v_pid bigint; v_link jsonb; v_url text; v_base text;
  v_mail0 bigint; v_mail1 bigint; v_mailq boolean := false; v_out jsonb; v_card jsonb; v_pay_status text; v_state text;
  v_locale text; v_pk_open record;
begin
  v_actor := booking._svc_bot_args(p_note, p_actor);
  v_note := btrim(p_note);
  if char_length(v_note) > 700 then perform booking._err('invalid_note', 'Muistiinpano enintään 700 merkkiä'); end if;
  if v_key is not null and (char_length(v_key) > 100 or v_key !~ '^[A-Za-z0-9_.:-]+$') then
    perform booking._err('invalid_param', 'Idempotenssiavain: enintään 100 merkkiä (A-Z, a-z, 0-9, _ . : -)');
  end if;
  if not v_preview and v_key is null then perform booking._err('key_required', 'Anna idempotenssiavain (p_idempotency_key), kun p_preview = false'); end if;
  if p_expires_days is not null and (p_expires_days < 1 or p_expires_days > 60) then perform booking._err('invalid_param', 'Linkin voimassaolo 1–60 päivää'); end if;
  if p_gift_card_id is null and nullif(btrim(coalesce(p_code, '')), '') is null then perform booking._err('card_required', 'Anna kortti: p_gift_card_id tai p_code'); end if;
  if p_add_value is null or p_add_value <= 0 or p_add_value > 10000 or p_add_value <> round(p_add_value, 2) then
    perform booking._err('invalid_amount', 'Lisättävä arvo (p_add_value) pitää olla positiivinen, enintään 10000 € ja enintään 2 desimaalia');
  end if;
  if p_charge_amount is null or p_charge_amount <= 0 or p_charge_amount > 10000 or p_charge_amount <> round(p_charge_amount, 2) then
    perform booking._err('invalid_amount', 'Maksettava summa (p_charge_amount) pitää olla positiivinen, enintään 10000 € ja enintään 2 desimaalia');
  end if;
  if p_charge_amount > p_add_value then perform booking._err('invalid_amount', 'Maksettava summa ei voi olla suurempi kuin kortille lisättävä arvo'); end if;
  v_bonus := round(p_add_value - p_charge_amount, 2);
  v_desc := coalesce(nullif(btrim(coalesce(p_description, '')), ''), 'Lahjakortin arvonkorotus (monikäyttöinen arvoseteli, ei ALV)');
  if char_length(v_desc) not between 3 and 120 then perform booking._err('invalid_items', 'Kuvaus 3–120 merkkiä'); end if;

  -- kortti (lukitaan: sama kortti ei voi edetä kahdessa istunnossa yhtä aikaa)
  if p_gift_card_id is not null then
    select * into g from booking.gift_cards where id = p_gift_card_id for update;
  else
    v_code := booking.gift_code_norm(p_code);
    select * into g from booking.gift_cards where code = v_code for update;
  end if;
  if not found then perform booking._err('gift_card_not_found', 'Korttia ei löydy'); end if;
  if p_gift_card_id is not null and nullif(btrim(coalesce(p_code, '')), '') is not null and booking.gift_code_norm(p_code) is distinct from g.code then
    perform booking._err('card_mismatch', 'p_gift_card_id ja p_code eivät viittaa samaan korttiin');
  end if;

  -- idempotenssi (ennen tilatarkistuksia: ensimmäisen ajon jälkeen kortin arvo on voinut jo muuttua)
  v_req := jsonb_build_object('add_value', p_add_value, 'charge_amount', p_charge_amount);
  if v_key is not null then v_prev := g.external_meta -> 'topup_keys' -> v_key; end if;
  if v_prev is not null then
    if (v_prev -> 'req') is not distinct from v_req then
      select * into o from booking.orders where id = (v_prev ->> 'order_id')::bigint;
      v_pid := nullif(v_prev ->> 'payment_id', '')::bigint;
      if v_pid is not null then
        v_link := booking._link_json(v_pid);
        v_base := rtrim(booking._setting('site_base_url', to_jsonb('https://saunotus.fi'::text)) #>> '{}', '/');
        v_url := v_base || (v_link ->> 'link_path');
      end if;
      return (v_prev - 'req') || jsonb_build_object('ok', true, 'idempotent', true, 'preview', false, 'link_url', v_url,
               'link_status', (select p.status from booking.payments p where p.id = v_pid),
               'topup_state', o.external_meta -> 'gc_topup' ->> 'state', 'order_status', o.status,
               'card_now', jsonb_build_object('value', g.initial_amount, 'balance', g.balance), 'email_queued', false);
    end if;
    perform booking._err('idempotency_conflict', 'Idempotenssiavain on jo käytetty eri parametreilla');
  end if;

  -- kortin ehdot
  if g.source <> 'native' or g.accounting_origin <> 'native' or g.issuer <> 'own' then perform booking._err('unsupported', 'Vain oman järjestelmän lahjakortin arvoa voi korottaa (ei Johku- eikä kumppanikortti)'); end if;
  if g.complimentary then perform booking._err('unsupported', 'Veloituksettoman kortin arvoa ei koroteta tällä toiminnolla'); end if;
  if g.single_order then perform booking._err('unsupported', 'Kertakäyttökortin arvoa ei koroteta tällä toiminnolla'); end if;
  if g.status <> 'active' then perform booking._err('card_not_active', 'Kortti ei ole aktiivinen (tila ' || g.status || ')'); end if;
  if g.valid_to is not null and g.valid_to < v_today then perform booking._err('card_expired', 'Kortti on vanhentunut ' || g.valid_to); end if;
  if g.initial_amount + p_add_value > 10000 then perform booking._err('invalid_amount', 'Kortin arvo ei voi ylittää 10000 €'); end if;
  select * into cu from booking.customers where id = coalesce(g.buyer_customer_id, (select oo.customer_id from booking.orders oo where oo.id = g.purchase_order_id));
  if not found or cu.anonymized_at is not null then perform booking._err('customer_not_found', 'Kortin ostajaa ei löydy asiakkaana'); end if;
  v_has_email := cu.email is not null and booking._valid_email(cu.email);
  if v_notify and not v_has_email then perform booking._err('no_email', 'Asiakkaalla ei ole kelvollista sähköpostiosoitetta'); end if;

  -- avoin vastaava linkki / vanhentuneet korotustilaukset
  for ob in select oo.id, oo.order_no, oo.status,
                   (select p.id from booking.payments p where p.order_id = oo.id and p.status = 'pending' and p.provider <> 'manual' and (p.link_expires_at is null or p.link_expires_at > now()) order by p.id desc limit 1) as open_pid
              from booking.orders oo
             where (oo.external_meta -> 'gc_topup' ->> 'gift_card_id')::bigint = g.id and oo.external_meta -> 'gc_topup' ->> 'state' = 'pending' loop
    if ob.status = 'pending' and ob.open_pid is not null then
      perform booking._err('open_link_exists', 'Kortille on jo avoin arvonkorotuksen maksulinkki (tilaus ' || ob.order_no || '): odota maksua tai peru se hallinnasta');
    end if;
    if not v_preview then
      update booking.payments set status = 'cancelled', note = concat_ws(' | ', note, 'korvattu: vanhentunut arvonkorotus') where order_id = ob.id and status = 'pending';
      update booking.orders set status = case when status = 'pending' then 'cancelled' else status end, cancelled_at = case when status = 'pending' then coalesce(cancelled_at, now()) else cancelled_at end,
             external_meta = external_meta || jsonb_build_object('gc_topup', (external_meta -> 'gc_topup') || jsonb_build_object('state', 'expired', 'at', now()))
       where id = ob.id;
    end if;
  end loop;

  v_card := jsonb_build_object('gift_card_id', g.id, 'code', booking.gift_code_fmt(g.code), 'package_code', g.package_code, 'persons', g.persons, 'valid_to', g.valid_to, 'status', g.status,
            'purchase_order_no', (select oo.order_no from booking.orders oo where oo.id = g.purchase_order_id),
            'value_before', g.initial_amount, 'value_after_payment', g.initial_amount + p_add_value,
            'balance_before', g.balance, 'balance_after_payment', g.balance + p_add_value);

  if v_preview then
    return jsonb_build_object('ok', true, 'preview', true, 'idempotent', false, 'card', v_card,
      'charge_amount', p_charge_amount, 'add_value', p_add_value, 'bonus_without_payment', v_bonus, 'vat_rate', 0, 'line_description', v_desc,
      'customer', jsonb_build_object('id', cu.id, 'name', cu.name, 'has_email', v_has_email),
      'online_payment_enabled', booking._montonio_online(), 'notify_customer', v_notify,
      'creates', jsonb_build_object('new_order', true, 'payment_link_amount', p_charge_amount, 'card_credited', 'vasta kun maksu on maksettu', 'valid_to_changes', false, 'pdf_changes', 'PDF näyttää uuden arvon/saldon, kun se luodaan uudelleen (svc_resend_gift_card)'),
      'payment_id', null, 'link_url', null, 'email_queued', false);
  end if;

  select count(*) into v_mail0 from booking.email_outbox;
  perform set_config('booking.addition_hold_minutes', '0', true);
  v_locale := case when g.locale in ('fi', 'en', 'sv') then g.locale else 'fi' end;

  insert into booking.orders(customer_id, status, payment_status, total_gross, source_channel, locale, created_by, external_meta)
  values (cu.id, 'pending', 'unpaid', p_charge_amount, 'email', v_locale, auth.uid(),
          jsonb_build_object('gc_topup', jsonb_build_object('gift_card_id', g.id, 'add_value', p_add_value, 'charge_amount', p_charge_amount, 'bonus', v_bonus,
                                                           'state', 'pending', 'by', v_actor, 'at', now(), 'idempotency_key', v_key)))
  returning * into o;
  perform booking._stamp_order_billing(o.id, cu.id, null);
  insert into booking.order_items(order_id, product_id, product_name, kind, quantity, unit_price_gross, line_total_gross, vat_rate, price_breakdown)
  values (o.id, null, v_desc, 'gift_card', 1, p_charge_amount, p_charge_amount, 0,
          jsonb_build_object('model', 'svc_add_gift_card_value_with_payment', 'source', 'gc_topup', 'vat_treatment', 'at_sale', 'topup_gift_card_id', g.id,
                             'add_value', p_add_value, 'by', v_actor))
  returning id into v_item;
  update booking.order_items set hold_expires_at = null where id = v_item and hold_expires_at is not null;
  perform booking._refresh_order_payment(o.id);

  v_pay := booking._create_link_payment(o.id, p_expires_days, 'Lahjakortin arvonkorotus ' || right(g.code, 4) || ' (' || v_actor || ')');
  v_pid := (v_pay ->> 'payment_id')::bigint;

  if v_notify then
    v_mailq := booking._enqueue_email('payment_link', o.id, null, v_pid, 'payment_link:' || v_pid || ':' || to_char(now(), 'YYYYMMDDHH24MI'));
  else
    select count(*) into v_mail1 from booking.email_outbox;
    if v_mail1 <> v_mail0 then perform booking._err('email_guard', 'Toiminto ei saa jonottaa sähköpostia ilman p_notify_customer = true'); end if;
  end if;

  v_link := booking._link_json(v_pid);
  v_base := rtrim(booking._setting('site_base_url', to_jsonb('https://saunotus.fi'::text)) #>> '{}', '/');
  v_url := v_base || (v_link ->> 'link_path');
  select p.status into v_pay_status from booking.payments p where p.id = v_pid;

  v_out := jsonb_build_object('ok', true, 'order_no', o.order_no, 'order_id', o.id, 'card', v_card,
    'charge_amount', p_charge_amount, 'add_value', p_add_value, 'bonus_without_payment', v_bonus, 'vat_rate', 0, 'line_description', v_desc,
    'item_id', v_item, 'payment_id', v_pid, 'amount', (v_pay ->> 'amount')::numeric, 'online_payment_enabled', booking._montonio_online(),
    'notify_customer', v_notify, 'customer_has_email', v_has_email, 'email_queued', v_mailq);

  update booking.gift_cards
     set external_meta = coalesce(external_meta, '{}'::jsonb)
           || jsonb_build_object('topup_keys', coalesce(external_meta -> 'topup_keys', '{}'::jsonb)
                || jsonb_build_object(v_key, v_out || jsonb_build_object('req', v_req, 'at', now(), 'by', v_actor)))
   where id = g.id;
  perform booking._svc_bot_note(o.id, v_actor, 'arvonkorotus kortille ****' || right(g.code, 4) || ' (alkuperäinen tilaus ' || coalesce((v_card ->> 'purchase_order_no'), '-') || '): maksu ' || p_charge_amount
    || ' €, kortin arvo +' || p_add_value || ' € vasta maksun jälkeen' || case when v_mailq then ' (sähköposti jonossa)' else ' (ei lähetetty)' end || '. Syy: ' || v_note);
  perform booking._svc_bot_audit('SVC_ADD_GIFT_CARD_VALUE', 'orders', o.id::text,
    jsonb_build_object('gift_card_id', g.id, 'value', g.initial_amount, 'balance', g.balance),
    jsonb_build_object('order_no', o.order_no, 'by', v_actor, 'note', v_note, 'result', v_out, 'idempotency_key', v_key, 'preview', false));

  return v_out || jsonb_build_object('preview', false, 'idempotent', false, 'link_url', v_url, 'expires_at', v_link -> 'expires_at', 'link_status', v_pay_status);
end
$function$;

REVOKE ALL ON FUNCTION booking.svc_add_gift_card_value_with_payment(text, text, bigint, text, numeric, numeric, text, text, boolean, integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION booking.svc_add_gift_card_value_with_payment(text, text, bigint, text, numeric, numeric, text, text, boolean, integer, boolean) TO service_role;
COMMENT ON FUNCTION booking.svc_add_gift_card_value_with_payment(text, text, bigint, text, numeric, numeric, text, text, boolean, integer, boolean) IS
  'booking_402 (BOT-61): korottaa oman lahjakortin arvoa maksua vastaan. Luo uuden tilauksen (yksi lahjakorttirivi p_charge_amount €, ALV 0) + Montonio-maksulinkin; kortin saldo ja arvo nousevat p_add_value verran vasta kun maksu on maksettu (trigger _gc_topup_paid_trg). p_preview=true (oletus) ei kirjoita mitään. Sähköposti vain p_notify_customer=true. Idempotenssi p_idempotency_key (gift_cards.external_meta.topup_keys). Loki: audit_log SVC_ADD_GIFT_CARD_VALUE, GC_TOPUP_APPLIED/REVERSED/EXPIRED/NEEDS_REVIEW.';
