-- booking_407_svc_split_gift_card_topup (BOT-66)
-- Maksetun lahjakortin arvonkorotuksen siirto omaksi uudeksi tuotelahjakortiksi ILMAN rahanpalautusta.
-- Tapaus: kortin arvonkorotus (booking_402, svc_add_gift_card_value_with_payment) on maksettu ja kirjattu kortille,
-- mutta asiakas haluaa korotuksen erilliseksi kortiksi.
--
-- Kirjanpito:
--   Korotuksen maksettu osuus on jo kirjattu kortin tapahtumaksi reason 'purchase' (+charge) ja bonus reason 'adjust' (+bonus).
--   Lahjakorttiraportit laskevat "sold" = positiiviset purchase/manual_issue-rivit; muut rivit (adjust, refund) menevät "other"-sarakkeeseen.
--   Tapahtumaloki on append-only, joten alkuperäistä myyntiriviä ei voi siirtää.
--   - Lähdekortti: -charge ja -bonus kirjataan reason 'adjust' (meta.source='gc_topup_split', money_refunded=false),
--     initial_amount ja balance pienenevät korotuksen verran. "sold" ei muutu.
--   - Uusi kortti: complimentary=false, sale_vat_rate 25,5 (maksettu, oma_maksettu). Avausrivi +charge reason 'adjust'
--     ja bonus +bonus reason 'adjust'. "sold" ei kasva, joten korotuksen myynti lasketaan vain kerran (alkuperäinen purchase-rivi).
--   Kuitit ja myyntiraportit (_report_tx, _accrual_json) eivät muutu: korotustilauksen kuitti jää ennalleen, uutta maksua,
--   hyvitystä tai kuittia ei synny. Lahjakorttivelka yhteensä ei muutu.
--   Uuden kortin purchase_order_id jätetään tyhjäksi, jotta korotustilauksen peruutus ei mitätöi uutta korttia
--   (_gc_cancel_order_cards). Yhteys tilaukseen ja maksuun: external_meta.paid_split_issue ja kortin note.
--   Korotustilauksen gc_topup.state muutetaan 'applied' -> 'split_to_new_card', jotta maksun mahdollinen myöhempi
--   hyvitys ei pura korotusta lähdekortilta automaattisesti (_gc_topup_paid_trg toimii vain tilassa 'applied').
-- Lisäyslaukaisin gift_cards_issue_email lähettäisi kortin heti, jos ostajan sähköposti on asetettu ja purchase_order_id tyhjä.
--   Siksi kortti luodaan ilman sähköpostiosoitteita ja ne päivitetään perään; lähetys vain p_notify_customer = true.

create or replace function booking.svc_split_gift_card_topup(
  p_note text,
  p_actor text,
  p_gift_card_id bigint,
  p_topup_order_no bigint,
  p_recipient_name text default null,
  p_greeting text default null,
  p_persons integer default 1,
  p_package_code text default null,
  p_valid_to date default null,
  p_buyer_name text default null,
  p_buyer_email text default null,
  p_idempotency_key text default null,
  p_preview boolean default true,
  p_notify_customer boolean default false
) returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_actor text; v_note text; v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_preview boolean := coalesce(p_preview, true); v_notify boolean := coalesce(p_notify_customer, false);
  g booking.gift_cards; g2 booking.gift_cards; o booking.orders; pkg booking.gift_card_packages;
  t jsonb; v_state text; v_add numeric; v_chg numeric; v_bonus numeric; v_pid bigint; pay booking.payments;
  v_today date := booking._gc_today();
  v_rname text; v_greet text; v_bname text; v_bemail text; v_pkgcode text; v_valid_to date; v_persons int;
  v_req jsonb; v_prev jsonb; v_mode text; v_mail0 bigint; v_mail1 bigint; v_row booking.email_outbox; v_dedupe text; v_queued boolean := false;
  v_out jsonb; v_bal numeric; v_has_email boolean; v_meta jsonb;
begin
  v_actor := booking._svc_bot_args(p_note, p_actor);
  v_note := btrim(p_note);
  if char_length(v_note) < 3 then perform booking._err('invalid_note', 'Anna siirron syy (p_note, vähintään 3 merkkiä)'); end if;
  if char_length(v_note) > 500 then perform booking._err('note_too_long', 'Syy saa olla enintään 500 merkkiä'); end if;
  if char_length(v_actor) > 100 then perform booking._err('invalid_actor', 'p_actor enintään 100 merkkiä'); end if;
  if v_key is not null and (char_length(v_key) > 100 or v_key !~ '^[A-Za-z0-9_.:-]+$') then
    perform booking._err('invalid_param', 'Idempotenssiavain: enintään 100 merkkiä (A-Z, a-z, 0-9, _ . : -)');
  end if;
  if not v_preview and v_key is null then perform booking._err('key_required', 'Anna idempotenssiavain (p_idempotency_key), kun p_preview = false'); end if;
  if p_gift_card_id is null then perform booking._err('card_required', 'Anna lähdekortti (p_gift_card_id)'); end if;
  if p_topup_order_no is null then perform booking._err('order_not_found', 'Anna arvonkorotuksen tilausnumero (p_topup_order_no)'); end if;
  v_persons := coalesce(p_persons, 1);
  if v_persons < 1 or v_persons > 20 then perform booking._err('invalid_param', 'Henkilömäärä (p_persons) 1–20'); end if;

  select * into g from booking.gift_cards where id = p_gift_card_id for update;
  if not found then perform booking._err('gift_card_not_found', 'Lähdekorttia ei löydy'); end if;

  v_rname := nullif(btrim(coalesce(p_recipient_name, '')), '');
  v_greet := nullif(btrim(regexp_replace(coalesce(p_greeting, ''), '[\x00-\x09\x0b\x0c\x0e-\x1f\x7f]', '', 'g')), '');
  v_bname := coalesce(nullif(btrim(coalesce(p_buyer_name, '')), ''), g.buyer_name);
  v_bemail := coalesce(nullif(lower(btrim(coalesce(p_buyer_email, ''))), ''), nullif(lower(btrim(coalesce(g.buyer_email, ''))), ''));
  v_pkgcode := coalesce(nullif(btrim(coalesce(p_package_code, '')), ''), g.package_code);
  v_valid_to := coalesce(p_valid_to, g.valid_to);
  if v_rname is not null and char_length(v_rname) > 120 then perform booking._err('invalid_name', 'Saajan nimi on liian pitkä'); end if;
  if v_greet is not null and char_length(v_greet) > 300 then perform booking._err('invalid_greeting', 'Tervehdys on liian pitkä (max 300 merkkiä)'); end if;
  if v_bemail is not null and not booking._valid_email(v_bemail) then perform booking._err('invalid_email', 'Tarkista ostajan sähköpostiosoite'); end if;
  v_has_email := v_bemail is not null;

  -- idempotenssi ennen tilatarkistuksia
  v_req := jsonb_build_object('topup_order_no', p_topup_order_no, 'recipient_name', v_rname, 'greeting', v_greet, 'persons', v_persons,
                              'package_code', v_pkgcode, 'valid_to', v_valid_to, 'buyer_name', v_bname, 'buyer_email', v_bemail);
  if v_key is not null then v_prev := g.external_meta -> 'split_keys' -> v_key; end if;
  if v_prev is not null then
    if (v_prev -> 'req') is not distinct from v_req then
      return (v_prev - 'req') || jsonb_build_object('ok', true, 'idempotent', true, 'preview', false, 'email_queued', false,
               'source_card_now', jsonb_build_object('value', g.initial_amount, 'balance', g.balance));
    end if;
    perform booking._err('idempotency_conflict', 'Idempotenssiavain on jo käytetty eri parametreilla');
  end if;

  -- korotustilaus
  select * into o from booking.orders where order_no = p_topup_order_no for update;
  if not found then perform booking._err('order_not_found', 'Arvonkorotuksen tilausta ' || p_topup_order_no || ' ei löydy'); end if;
  if o.order_no in (15097, 15099) then perform booking._err('order_out_of_scope', 'Tätä tilausta ei käsitellä tällä toiminnolla'); end if;
  t := o.external_meta -> 'gc_topup';
  if t is null then perform booking._err('not_topup_order', 'Tilaus ' || o.order_no || ' ei ole lahjakortin arvonkorotus'); end if;
  if (t ->> 'gift_card_id')::bigint is distinct from g.id then perform booking._err('topup_card_mismatch', 'Tilauksen ' || o.order_no || ' arvonkorotus ei kohdistu korttiin ' || g.id); end if;
  v_state := t ->> 'state';
  if v_state = 'split_to_new_card' or (t ? 'split') then perform booking._err('already_split', 'Tämän arvonkorotuksen siirto on jo tehty'); end if;
  if v_state is distinct from 'applied' then perform booking._err('topup_not_applied', 'Arvonkorotus ei ole kirjattu kortille (tila ' || coalesce(v_state, '-') || ')'); end if;
  v_add := (t ->> 'add_value')::numeric; v_chg := (t ->> 'charge_amount')::numeric; v_bonus := round(v_add - v_chg, 2);
  v_pid := nullif(t ->> 'payment_id', '')::bigint;
  if v_add is null or v_chg is null or v_add <= 0 or v_chg <= 0 or v_bonus < 0 then perform booking._err('invalid_topup', 'Arvonkorotuksen summat ovat virheelliset'); end if;
  if v_add > 500 then perform booking._err('amount_too_large', 'Siirrettävä arvo on yli 500 €: hoida hallinnan kautta'); end if;
  select * into pay from booking.payments where id = v_pid;
  if not found or pay.order_id <> o.id or pay.status <> 'paid' or coalesce(pay.refunded_amount, 0) > 0 then
    perform booking._err('payment_not_paid', 'Arvonkorotuksen maksu ei ole maksettu tai se on hyvitetty');
  end if;
  if o.status not in ('confirmed', 'completed') or o.payment_status <> 'paid' then perform booking._err('order_not_paid', 'Arvonkorotuksen tilaus ei ole maksettu ja vahvistettu'); end if;
  if not exists (select 1 from booking.gift_card_ledger l where l.gift_card_id = g.id and l.order_id = o.id and l.payment_id = pay.id
                   and l.reason = 'purchase' and l.delta = v_chg and l.meta ->> 'source' = 'gc_topup') then
    perform booking._err('topup_ledger_missing', 'Korotuksen maksutapahtumaa ei löydy kortin tapahtumista');
  end if;
  if v_bonus > 0 and not exists (select 1 from booking.gift_card_ledger l where l.gift_card_id = g.id and l.order_id = o.id and l.payment_id = pay.id
                   and l.reason = 'adjust' and l.delta = v_bonus and l.meta ->> 'source' = 'gc_topup') then
    perform booking._err('topup_ledger_missing', 'Korotuksen bonustapahtumaa ei löydy kortin tapahtumista');
  end if;

  -- lähdekortin ehdot
  if g.source <> 'native' or g.accounting_origin <> 'native' or g.issuer <> 'own' then perform booking._err('unsupported', 'Vain oman järjestelmän lahjakortti (ei Johku- eikä kumppanikortti)'); end if;
  if g.complimentary then perform booking._err('unsupported', 'Maksutonta korttia ei siirretä tällä toiminnolla'); end if;
  if g.status <> 'active' then perform booking._err('card_not_active', 'Kortti ei ole aktiivinen (tila ' || g.status || ')'); end if;
  if g.valid_to is not null and g.valid_to < v_today then perform booking._err('card_expired', 'Kortti on vanhentunut ' || g.valid_to); end if;
  if g.balance + 0.004 < v_add or g.initial_amount + 0.004 < v_add then
    perform booking._err('balance_too_low', 'Kortin saldo (' || g.balance || ' €) tai arvo (' || g.initial_amount || ' €) ei riitä korotuksen ' || v_add || ' € siirtoon');
  end if;
  if g.balance < g.initial_amount - 0.004 then
    perform booking._err('card_partly_used', 'Korttia on jo käytetty (saldo ' || g.balance || ' €, arvo ' || g.initial_amount || ' €): tarkista käsin');
  end if;

  select * into pkg from booking.gift_card_packages where code = v_pkgcode;
  if not found then perform booking._err('invalid_package', 'Tuntematon lahjakorttipaketti ' || coalesce(v_pkgcode, '-')); end if;
  if pkg.kind <> 'product' then perform booking._err('invalid_package', 'Uusi kortti on tuotelahjakortti: anna tuotepaketti (p_package_code)'); end if;
  if v_valid_to is null or v_valid_to < v_today then perform booking._err('invalid_param', 'Uuden kortin voimassaolo (p_valid_to) puuttuu tai on mennyt'); end if;
  if v_notify and not v_has_email then perform booking._err('no_email', 'Ostajalla ei ole kelvollista sähköpostiosoitetta'); end if;

  select mode into v_mode from booking.integration_config where key = 'resend';

  v_out := jsonb_build_object('ok', true,
    'source_card', jsonb_build_object('gift_card_id', g.id, 'code', booking.gift_code_fmt(g.code), 'package_code', g.package_code, 'persons', g.persons,
                     'recipient_name', g.recipient_name, 'valid_to', g.valid_to,
                     'value_before', g.initial_amount, 'balance_before', g.balance,
                     'value_after', g.initial_amount - v_add, 'balance_after', g.balance - v_add,
                     'ledger', jsonb_build_array(jsonb_build_object('delta', -v_chg, 'reason', 'adjust', 'note', 'maksetun osuuden siirto uudelle kortille, ei rahanpalautusta'))
                       || case when v_bonus > 0 then jsonb_build_array(jsonb_build_object('delta', -v_bonus, 'reason', 'adjust', 'note', 'bonuksen siirto uudelle kortille')) else '[]'::jsonb end),
    'topup', jsonb_build_object('order_no', o.order_no, 'order_id', o.id, 'payment_id', pay.id, 'paid_amount', pay.amount,
                     'add_value', v_add, 'charge_amount', v_chg, 'bonus', v_bonus, 'state_before', v_state, 'state_after', 'split_to_new_card'),
    'new_card', jsonb_build_object('package_code', pkg.code, 'kind', pkg.kind, 'persons', v_persons, 'value', v_add, 'balance', v_add,
                     'paid_part', v_chg, 'bonus', v_bonus, 'complimentary', false, 'sale_vat_rate', 25.5, 'accounting', 'oma_maksettu (maksettu tuotelahjakortti)',
                     'recipient_name', v_rname, 'greeting', v_greet, 'buyer_name', v_bname, 'buyer_email', v_bemail,
                     'valid_from', v_today, 'valid_to', v_valid_to, 'linked_order_no', o.order_no, 'linked_payment_id', pay.id,
                     'ledger', jsonb_build_array(jsonb_build_object('delta', v_chg, 'reason', 'adjust', 'note', 'maksettu osuus'))
                       || case when v_bonus > 0 then jsonb_build_array(jsonb_build_object('delta', v_bonus, 'reason', 'adjust', 'note', 'bonus')) else '[]'::jsonb end),
    'money_refund', false, 'notify_customer', v_notify, 'resend_mode', coalesce(v_mode, 'off'),
    'will_send', v_notify and v_has_email and coalesce(v_mode, 'off') <> 'off',
    'creates', jsonb_build_object('gift_card', true, 'order', false, 'payment', false, 'refund', false, 'receipt', false));

  if v_preview then
    return v_out || jsonb_build_object('preview', true, 'idempotent', false, 'new_gift_card_id', null, 'email_queued', false);
  end if;

  select count(*) into v_mail0 from booking.email_outbox;
  v_meta := jsonb_build_object('source', 'gc_topup_split', 'topup_order_no', o.order_no, 'topup_order_id', o.id, 'payment_id', pay.id,
                               'add_value', v_add, 'charge_amount', v_chg, 'bonus', v_bonus, 'from_gift_card_id', g.id, 'money_refunded', false, 'by', v_actor);

  -- 1) lähdekortti: korotus pois, kirjaus tapahtumiin (append-only, vain lisäyksiä)
  v_bal := booking._gc_apply(g.id, -v_chg, 'adjust', o.id, pay.id,
             'Arvonkorotuksen siirto (tilaus ' || o.order_no || '): maksettu osuus siirretty uudelle kortille, ei rahanpalautusta. ' || v_note, v_meta);
  if v_bonus > 0 then
    v_bal := booking._gc_apply(g.id, -v_bonus, 'adjust', o.id, pay.id,
               'Arvonkorotuksen siirto (tilaus ' || o.order_no || '): lisäarvo ilman maksua siirretty uudelle kortille', v_meta);
  end if;
  update booking.gift_cards set initial_amount = initial_amount - v_add where id = g.id;

  -- 2) uusi kortti ilman sähköpostiosoitteita (lisäyslaukaisin ei lähetä); avausrivi reason 'adjust' = ei uutta myyntiä raporttiin
  g2 := booking._gc_create_card(pkg, v_chg, 'active', null, null, g.buyer_customer_id, null, null, null, null, null,
             case when g.locale in ('fi', 'en', 'sv') then g.locale else 'fi' end, coalesce(pkg.valid_months, 6), 'at_sale',
             'Maksettu tuotelahjakortti: arvonkorotus tilauksesta ' || o.order_no || ' (maksu ' || pay.id || ') siirretty kortilta ****' || right(g.code, 4) || '. ' || v_note,
             'adjust');
  if v_bonus > 0 then
    v_bal := booking._gc_apply(g2.id, v_bonus, 'adjust', null, null,
               'Arvonkorotuksen siirto (tilaus ' || o.order_no || '): lisäarvo ilman maksua (bonus)', v_meta || jsonb_build_object('to_gift_card_id', g2.id));
  end if;
  update booking.gift_cards
     set buyer_name = v_bname, buyer_email = v_bemail, recipient_name = v_rname, greeting = v_greet,
         persons = v_persons, valid_to = v_valid_to, delivery_to = 'buyer',
         external_meta = coalesce(external_meta, '{}'::jsonb) || jsonb_build_object('paid_split_issue', v_meta || jsonb_build_object(
             'to_gift_card_id', g2.id, 'note', v_note, 'at', now(), 'idempotency_key', v_key))
   where id = g2.id
   returning * into g2;
  if g2.complimentary or g2.sale_vat_rate is distinct from 25.5 or g2.balance <> v_add or g2.initial_amount <> v_chg then
    perform booking._err('accounting_guard', 'Uusi kortti ei merkkiytynyt maksetuksi oikein: toiminto peruttu');
  end if;
  if v_bonus > 0 then
    update booking.gift_cards set initial_amount = initial_amount + v_bonus where id = g2.id returning * into g2;
  end if;

  -- 3) korotustilauksen tila: myöhempi hyvitys ei pura korotusta lähdekortilta automaattisesti
  update booking.orders
     set external_meta = external_meta || jsonb_build_object('gc_topup', t || jsonb_build_object('state', 'split_to_new_card',
           'split', jsonb_build_object('at', now(), 'by', v_actor, 'note', v_note, 'from_gift_card_id', g.id, 'new_gift_card_id', g2.id, 'idempotency_key', v_key)))
   where id = o.id;

  if v_notify then
    v_dedupe := 'gcbuyer:card:' || g2.id || ':split';
    perform booking._gc_enqueue_email('gift_card_buyer', null, array[g2.id], v_bemail, v_bname, g2.locale, v_dedupe);
    select * into v_row from booking.email_outbox e where e.dedupe_key = v_dedupe;
    if not found then perform booking._err('not_queued', 'Viestiä ei jonotettu'); end if;
    v_queued := v_row.status in ('pending', 'sending', 'sent');
  end if;
  select count(*) into v_mail1 from booking.email_outbox;
  if v_mail1 <> v_mail0 + (case when v_notify then 1 else 0 end) then
    perform booking._err('email_guard', 'Odottamaton sähköpostijono: toiminto peruttu');
  end if;

  select * into g from booking.gift_cards where id = g.id;
  v_out := v_out || jsonb_build_object('preview', false, 'idempotent', false,
             'new_gift_card_id', g2.id, 'new_code', booking.gift_code_fmt(g2.code), 'new_code_last4', right(g2.code, 4),
             'new_card', (v_out -> 'new_card') || jsonb_build_object('gift_card_id', g2.id, 'status', g2.status, 'value', g2.initial_amount, 'balance', g2.balance,
                                          'valid_to', g2.valid_to, 'persons', g2.persons),
             'source_card', (v_out -> 'source_card') || jsonb_build_object('value_now', g.initial_amount, 'balance_now', g.balance, 'status', g.status),
             'email_queued', v_queued, 'outbox_id', v_row.id, 'email_status', v_row.status,
             'resend_hint', 'Lähdekortin PDF näyttää vanhan arvon, kunnes se luodaan uudelleen (svc_resend_gift_card).');

  update booking.gift_cards
     set external_meta = coalesce(external_meta, '{}'::jsonb)
           || jsonb_build_object('split_keys', coalesce(external_meta -> 'split_keys', '{}'::jsonb)
                || jsonb_build_object(v_key, v_out || jsonb_build_object('req', v_req, 'at', now(), 'by', v_actor)),
              'topup_splits', coalesce(external_meta -> 'topup_splits', '[]'::jsonb)
                || jsonb_build_array(jsonb_build_object('topup_order_no', o.order_no, 'new_gift_card_id', g2.id, 'add_value', v_add, 'at', now(), 'by', v_actor)))
   where id = g.id;

  if g.purchase_order_id is not null then
    perform booking._svc_bot_note(g.purchase_order_id, v_actor, 'arvonkorotus (tilaus ' || o.order_no || ', ' || v_add || ' €) siirretty kortilta ****' || right(g.code, 4)
      || ' uudelle kortille ****' || right(g2.code, 4) || ' ilman rahanpalautusta. Syy: ' || v_note);
  end if;
  perform booking._svc_bot_note(o.id, v_actor, 'arvonkorotus ' || v_add || ' € siirretty kortilta ****' || right(g.code, 4) || ' uudelle kortille ****' || right(g2.code, 4)
    || ' ilman rahanpalautusta' || case when v_notify then ' (uuden kortin lähetys ostajalle: ' || coalesce(v_row.status, '?') || ')' else ' (ei lähetetty)' end || '. Syy: ' || v_note);
  perform booking._svc_bot_audit('SVC_SPLIT_GIFT_CARD_TOPUP', 'gift_cards', g.id::text,
    jsonb_build_object('value', (v_out -> 'source_card' -> 'value_before'), 'balance', (v_out -> 'source_card' -> 'balance_before')),
    jsonb_build_object('source_gift_card_id', g.id, 'source_value', g.initial_amount, 'source_balance', g.balance,
                       'new_gift_card_id', g2.id, 'new_code_last4', right(g2.code, 4), 'new_value', g2.initial_amount, 'persons', g2.persons,
                       'topup_order_no', o.order_no, 'payment_id', pay.id, 'add_value', v_add, 'charge_amount', v_chg, 'bonus', v_bonus,
                       'money_refund', false, 'notify_customer', v_notify, 'outbox_id', v_row.id, 'email_status', v_row.status,
                       'by', v_actor, 'note', v_note, 'idempotency_key', v_key, 'preview', false));
  return v_out;
end
$function$;

revoke all on function booking.svc_split_gift_card_topup(text, text, bigint, bigint, text, text, integer, text, date, text, text, text, boolean, boolean) from public, anon, authenticated;
grant execute on function booking.svc_split_gift_card_topup(text, text, bigint, bigint, text, text, integer, text, date, text, text, text, boolean, boolean) to service_role;

comment on function booking.svc_split_gift_card_topup(text, text, bigint, bigint, text, text, integer, text, date, text, text, text, boolean, boolean) is
'booking_407 (BOT-66): siirtää maksetun lahjakortin arvonkorotuksen (gc_topup, tila applied) lähdekortilta omaksi uudeksi maksetuksi tuotelahjakortiksi ilman rahanpalautusta. p_topup_order_no = korotustilauksen tilausnumero. Siirrettävä arvo = korotuksen add_value (maksettu osuus + bonus), enintään 500 €. Lähdekortin arvo ja saldo pienenevät, kirjaukset kortin tapahtumiin reason adjust (ei rahanpalautusta). Uusi kortti: complimentary=false, sale_vat_rate 25,5, avausrivit reason adjust, jotta korotuksen myynti ei laske kahteen kertaan. p_persons oletus 1, p_package_code oletus lähdekortin paketti, p_valid_to oletus lähdekortin voimassaolo, ostaja oletus lähdekortin ostaja. p_preview=true (oletus) ei kirjoita mitään. Oikea ajo vaatii p_idempotency_key; sama avain samoilla arvoilla palauttaa saman tuloksen. Uusi kortti lähetetään ostajalle (gift_card_buyer, PDF) vain p_notify_customer=true; muuten svc_resend_gift_card. Loki: audit_log SVC_SPLIT_GIFT_CARD_TOPUP + tilausten sisäiset muistiinpanot. Vain service_role.';
