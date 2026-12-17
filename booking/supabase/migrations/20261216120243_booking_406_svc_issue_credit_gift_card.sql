-- booking_406_svc_issue_credit_gift_card (BOT-65)
-- Hyvitys asiakkaalle uutena maksuttomana lahjakorttina (ei maksulinkkiä, ei uutta tilausta).
-- Kortti luodaan samalla tavalla kuin hallinnan maksuton myöntö (admin_create_gift_card ilman maksutapaa):
--   booking._gc_create_card(..., p_ledger_reason => 'manual_issue')
--   => complimentary = true, sale_vat_rate = 0, kirjanpitotapahtuma gift_card_ledger.reason = 'manual_issue'.
--   Raportit (admin_report_gift_cards, _gc_period_activity/_balance, _gc_stock_report) näyttävät kortin
--   ryhmässä native_complimentary ("oma_maksuton"); _report_tx ja _accrual_json ohittavat complimentary-kortit.
-- Kortin purchase_order_id jätetään tyhjäksi, jotta alkuperäisen tilauksen peruutus/hyvitys/poisto ei
--   mitätöi hyvityskorttia (_gc_cancel_order_cards ym.). Yhteys tilaukseen: ledger.order_id,
--   external_meta.credit_issue ja kortin note (ledger on append-only).
-- Lisäyslaukaisin gift_cards_issue_email lähettäisi kortin heti, jos ostajan sähköposti on asetettu.
--   Siksi kortti luodaan ilman sähköpostiosoitteita ja ne päivitetään heti perään; lähetys vain
--   p_notify_customer = true (gift_card_buyer, sama mekanismi kuin svc_resend_gift_card).

create or replace function booking.svc_issue_credit_gift_card(
  p_note text,
  p_actor text,
  p_order_id bigint,
  p_value numeric,
  p_expires_days integer default null,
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
  o booking.orders; cu booking.customers; pkg booking.gift_card_packages; g booking.gift_cards;
  v_email text; v_has_email boolean; v_name text; v_locale text; v_today date := booking._gc_today();
  v_months int; v_valid_to date; v_req jsonb; v_prev jsonb; v_existing jsonb; v_dup boolean;
  v_mode text; v_mail0 bigint; v_mail1 bigint; v_row booking.email_outbox; v_dedupe text; v_queued boolean := false;
  v_out jsonb; v_card jsonb;
begin
  v_actor := booking._svc_bot_args(p_note, p_actor);
  v_note := btrim(p_note);
  if char_length(v_note) < 3 then perform booking._err('invalid_note', 'Anna hyvityksen syy (p_note, vähintään 3 merkkiä)'); end if;
  if char_length(v_note) > 500 then perform booking._err('note_too_long', 'Syy saa olla enintään 500 merkkiä'); end if;
  if char_length(v_actor) > 100 then perform booking._err('invalid_actor', 'p_actor enintään 100 merkkiä'); end if;
  if v_key is not null and (char_length(v_key) > 100 or v_key !~ '^[A-Za-z0-9_.:-]+$') then
    perform booking._err('invalid_param', 'Idempotenssiavain: enintään 100 merkkiä (A-Z, a-z, 0-9, _ . : -)');
  end if;
  if not v_preview and v_key is null then perform booking._err('key_required', 'Anna idempotenssiavain (p_idempotency_key), kun p_preview = false'); end if;
  if p_value is null or p_value <= 0 or p_value > 500 or p_value <> round(p_value, 2) then
    perform booking._err('invalid_amount', 'Hyvityksen arvo (p_value) pitää olla yli 0, enintään 500 € ja enintään 2 desimaalia');
  end if;
  if p_expires_days is not null and (p_expires_days < 1 or p_expires_days > 1095) then
    perform booking._err('invalid_param', 'Voimassaolo päivinä (p_expires_days) 1–1095, tai tyhjä = tavallinen lahjakortin voimassaolo');
  end if;
  if p_order_id is null then perform booking._err('order_not_found', 'Anna tilausnumero (p_order_id)'); end if;

  -- p_order_id = tilausnumero (order_no), sama kuin muissa svc-toiminnoissa (p_order_no).
  -- Vain jos tilausnumeroa ei löydy, tulkitaan arvo tilauksen sisäiseksi id:ksi.
  select * into o from booking.orders where order_no = p_order_id;
  if not found then select * into o from booking.orders where id = p_order_id; end if;
  if not found then perform booking._err('order_not_found', 'Tilausta ei löydy: ' || p_order_id); end if;

  -- idempotenssi: lukitaan tilaus, jotta sama avain ei voi edetä kahdessa istunnossa yhtä aikaa
  if not v_preview then select * into o from booking.orders where id = o.id for update; end if;
  v_req := jsonb_build_object('value', p_value, 'expires_days', p_expires_days, 'notify_customer', v_notify);
  if v_key is not null and not v_preview then
    v_prev := o.external_meta -> 'credit_gc_keys' -> v_key;
    if v_prev is not null then
      if (v_prev -> 'req') is not distinct from v_req then
        select * into g from booking.gift_cards where id = (v_prev ->> 'gift_card_id')::bigint;
        return (v_prev - 'req') || jsonb_build_object('ok', true, 'idempotent', true, 'preview', false,
                 'card_now', jsonb_build_object('status', g.status, 'balance', g.balance, 'valid_to', g.valid_to),
                 'email_queued', false);
      end if;
      perform booking._err('idempotency_conflict', 'Idempotenssiavain on jo käytetty eri parametreilla');
    end if;
  end if;

  -- vastaanottaja tilauksesta
  select * into cu from booking.customers where id = o.customer_id;
  if not found then perform booking._err('customer_not_found', 'Tilauksen asiakasta ei löydy'); end if;
  if cu.anonymized_at is not null then perform booking._err('customer_anonymized', 'Asiakkaan tiedot on anonymisoitu'); end if;
  v_name := nullif(btrim(coalesce(cu.name, '')), '');
  v_email := nullif(lower(btrim(coalesce(cu.email, ''))), '');
  if v_email is null or not booking._valid_email(v_email) then
    v_email := nullif(lower(btrim(coalesce(o.receipt_email, ''))), '');
    if v_email is not null and not booking._valid_email(v_email) then v_email := null; end if;
  end if;
  v_has_email := v_email is not null;
  if v_notify and not v_has_email then perform booking._err('no_email', 'Asiakkaalla ei ole kelvollista sähköpostiosoitetta: anna kortti ilman lähetystä (p_notify_customer = false)'); end if;
  v_locale := case when o.locale in ('fi', 'en', 'sv') then o.locale when cu.language in ('fi', 'en', 'sv') then cu.language else 'fi' end;

  select * into pkg from booking.gift_card_packages where code = 'open';
  if not found then perform booking._err('invalid_package', 'Avoin lahjakorttipaketti puuttuu'); end if;
  v_months := coalesce(pkg.valid_months, 6);
  v_valid_to := case when p_expires_days is not null then v_today + p_expires_days else (v_today + make_interval(months => v_months))::date end;

  select coalesce(jsonb_agg(jsonb_build_object('gift_card_id', x.id, 'code_last4', right(x.code, 4), 'value', x.initial_amount,
                                               'status', x.status, 'created_at', x.created_at) order by x.id), '[]'::jsonb),
         coalesce(bool_or(x.initial_amount = p_value and x.status <> 'cancelled'), false)
    into v_existing, v_dup
    from booking.gift_cards x
   where x.complimentary and x.external_meta -> 'credit_issue' ->> 'order_id' = o.id::text;
  select mode into v_mode from booking.integration_config where key = 'resend';

  v_card := jsonb_build_object('package_code', 'open', 'kind', pkg.kind, 'value', p_value, 'complimentary', true,
              'ledger_reason', 'manual_issue', 'sale_vat_rate', 0, 'accounting', 'hyvitys / maksuton lahjakortti (ei myyntiä)',
              'valid_from', v_today, 'valid_to', v_valid_to,
              'validity', case when p_expires_days is not null then p_expires_days || ' päivää' else v_months || ' kk (tavallinen lahjakortti)' end,
              'buyer_name', v_name, 'buyer_email', v_email, 'recipient_name', v_name, 'recipient_email', v_email, 'locale', v_locale);

  v_out := jsonb_build_object('ok', true, 'order_no', o.order_no, 'order_id', o.id, 'order_status', o.status, 'payment_status', o.payment_status,
             'customer', jsonb_build_object('id', cu.id, 'name', v_name, 'email', v_email, 'has_email', v_has_email),
             'card', v_card, 'notify_customer', v_notify, 'resend_mode', coalesce(v_mode, 'off'),
             'will_send', v_notify and v_has_email and coalesce(v_mode, 'off') <> 'off',
             'existing_credit_cards_for_order', v_existing,
             'warning', case when v_dup then 'Tilaukselle on jo annettu samansuuruinen hyvityslahjakortti: tarkista ennen uutta korttia' end,
             'creates', jsonb_build_object('gift_card', true, 'order', false, 'payment_link', false, 'payment', false));

  if v_preview then
    return v_out || jsonb_build_object('preview', true, 'idempotent', false, 'gift_card_id', null, 'email_queued', false);
  end if;

  select count(*) into v_mail0 from booking.email_outbox;

  -- kortti ilman sähköpostiosoitteita (lisäyslaukaisin ei lähetä), tiedot perään
  g := booking._gc_create_card(pkg, p_value, 'active', null, null, cu.id, null, null, null, null, null, v_locale, v_months, 'at_sale',
                               'Hyvitys tilauksesta ' || o.order_no || ': ' || v_note, 'manual_issue');
  -- gift_card_ledger on append-only: order_id-yhteyttä ei päivitetä jälkikäteen.
  -- Yhteys tilaukseen tallennetaan kortin external_meta.credit_issue-kenttään ja note-kenttään.
  update booking.gift_cards
     set buyer_name = v_name, buyer_email = v_email, recipient_name = v_name, recipient_email = v_email,
         valid_to = v_valid_to,
         external_meta = coalesce(external_meta, '{}'::jsonb) || jsonb_build_object('credit_issue', jsonb_build_object(
             'order_id', o.id, 'order_no', o.order_no, 'value', p_value, 'by', v_actor, 'note', v_note, 'at', now(), 'idempotency_key', v_key))
   where id = g.id
   returning * into g;
  if not g.complimentary or g.sale_vat_rate <> 0 then perform booking._err('accounting_guard', 'Kortti ei merkkiytynyt maksuttomaksi: toiminto peruttu'); end if;

  if v_notify then
    v_dedupe := 'gcbuyer:card:' || g.id || ':credit';
    perform booking._gc_enqueue_email('gift_card_buyer', null, array[g.id], v_email, v_name, v_locale, v_dedupe);
    select * into v_row from booking.email_outbox e where e.dedupe_key = v_dedupe;
    if not found then perform booking._err('not_queued', 'Viestiä ei jonotettu'); end if;
    v_queued := v_row.status in ('pending', 'sending', 'sent');
  end if;
  select count(*) into v_mail1 from booking.email_outbox;
  if v_mail1 <> v_mail0 + (case when v_notify then 1 else 0 end) then
    perform booking._err('email_guard', 'Odottamaton sähköpostijono: toiminto peruttu');
  end if;

  v_out := v_out || jsonb_build_object('preview', false, 'idempotent', false, 'gift_card_id', g.id,
             'code', booking.gift_code_fmt(g.code), 'code_last4', right(g.code, 4), 'public_token', g.public_token,
             'card', v_card || jsonb_build_object('status', g.status, 'balance', g.balance, 'valid_to', g.valid_to),
             'email_queued', v_queued, 'outbox_id', v_row.id, 'email_status', v_row.status);

  update booking.orders
     set external_meta = coalesce(external_meta, '{}'::jsonb)
           || jsonb_build_object('credit_gc_keys', coalesce(external_meta -> 'credit_gc_keys', '{}'::jsonb)
                || jsonb_build_object(v_key, (v_out - 'public_token') || jsonb_build_object('req', v_req, 'at', now(), 'by', v_actor)))
   where id = o.id;

  perform booking._svc_bot_note(o.id, v_actor, 'hyvitys lahjakorttina ' || p_value || ' € (kortti ****' || right(g.code, 4)
    || ', voimassa ' || g.valid_to || ')' || case when v_notify then ' (lähetys asiakkaalle: ' || coalesce(v_row.status, '?') || ')' else ' (ei lähetetty)' end
    || '. Syy: ' || v_note);
  perform booking._svc_bot_audit('SVC_ISSUE_CREDIT_GIFT_CARD', 'gift_cards', g.id::text, null,
    jsonb_build_object('gift_card_id', g.id, 'code_last4', right(g.code, 4), 'value', p_value, 'order_id', o.id, 'order_no', o.order_no,
                       'valid_to', g.valid_to, 'complimentary', g.complimentary, 'notify_customer', v_notify,
                       'outbox_id', v_row.id, 'email_status', v_row.status,
                       'by', v_actor, 'note', v_note, 'idempotency_key', v_key, 'preview', false));

  return v_out;
end
$function$;

revoke all on function booking.svc_issue_credit_gift_card(text, text, bigint, numeric, integer, text, boolean, boolean) from public, anon, authenticated;
grant execute on function booking.svc_issue_credit_gift_card(text, text, bigint, numeric, integer, text, boolean, boolean) to service_role;

comment on function booking.svc_issue_credit_gift_card(text, text, bigint, numeric, integer, text, boolean, boolean) is
'booking_406 (BOT-65): hyvitys asiakkaalle uutena maksuttomana lahjakorttina (avoin lahjakortti, complimentary, ledger manual_issue, ALV 0 = ei myyntiä). Ei tilausta eikä maksulinkkiä. p_order_id = tilausnumero (order_no; jos ei löydy, sisäinen id). Vastaanottaja ja sähköposti tilauksen asiakkaalta. p_value > 0 ja enintään 500 €. p_expires_days tyhjä = tavallinen voimassaolo (6 kk). p_preview=true (oletus) ei kirjoita mitään. Oikea ajo vaatii p_idempotency_key; sama avain samoilla arvoilla palauttaa saman kortin. Kortti lähetetään asiakkaalle (gift_card_buyer, PDF) vain p_notify_customer=true. Loki: audit_log SVC_ISSUE_CREDIT_GIFT_CARD + tilauksen sisäinen muistiinpano. Vain service_role.';
