-- booking_379: Asiakaspalvelun pysyvät luvat 2–5 (Joonas 4.12.2026 klo 23.27: «Laitetaan toteutukseen 1-5»)
-- Neljä service_role-funktiota. Ajetaan ensin DEViin; tuotantoon vasta Joonaksen luvalla.
--   svc_resend_order_email(p_order_no, p_kind confirmation|receipt, ...)        luvan kohta 2: vahvistuksen / kuitin uusinta
--   svc_update_order_contact(p_order_no, ... p_name, p_email, p_phone ...)       luvan kohta 3: yhteystietojen korjaus
--   svc_resend_gift_card(p_gift_card_id | p_code, ...)                           luvan kohta 4: lahjakortin uudelleenlähetys ostajalle
--   svc_move_to_pricier_slot(p_order_no, p_reservation_id, p_rule_id, p_date ...) luvan kohta 5: siirto kalliimpaan vuoroon + erotuslinkki
-- (Kohta 1, uusi maksulinkki vanhentuneen tilalle, hoituu olemassa olevalla svc_create_payment_link-funktiolla.)
--
-- Yhteiset periaatteet: SECURITY DEFINER, search_path '', vain service_role; p_note ja p_actor pakollisia (_svc_bot_args);
--   p_preview oletus true (ei kirjoituksia: koko polku ajetaan alitransaktiossa tai vain luetaan ja perutaan);
--   p_idempotency_key pakollinen kirjoituksessa; sähköposteja jonotetaan vain tarkoitukseen (email_outbox-delta tarkistetaan: email_guard);
--   viesti lähtee vain tilauksen asiakkaan / kortin ostajan jo tallennettuun osoitteeseen (item 3: korjattuun osoitteeseen, vain p_resend_confirmation).

-- ============================================================
-- 1) svc_resend_order_email
-- ============================================================
-- Numero 379 varattu PR:ää tehdessä; ajettu: DEV 20261204213901, PROD 20261204225512.
-- Rollback: rollbacks/20261204225512_booking_379_ROLLBACK.sql

create or replace function booking.svc_resend_order_email(
  p_order_no bigint,
  p_kind text,
  p_note text,
  p_actor text,
  p_preview boolean default true,
  p_idempotency_key text default null,
  p_receipt_id bigint default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor text; v_note text; v_kind text := lower(btrim(coalesce(p_kind, '')));
  v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), ''); v_preview boolean := coalesce(p_preview, true);
  o booking.orders; c booking.customers; rc booking.receipts; v_n int; v_ids text;
  v_dedupe text; v_row booking.email_outbox; v_mode text; v_mail0 bigint; v_mail1 bigint; v_mail_kind text; v_out jsonb;
begin
  v_actor := booking._svc_bot_args(p_note, p_actor);
  v_note := btrim(p_note);
  if v_kind not in ('confirmation', 'receipt') then perform booking._err('invalid_kind', 'p_kind on confirmation tai receipt'); end if;
  if p_order_no is null then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  if v_key is not null and (char_length(v_key) > 100 or v_key !~ '^[A-Za-z0-9_.:-]+$') then
    perform booking._err('invalid_param', 'Idempotenssiavain: enintään 100 merkkiä (A-Z, a-z, 0-9, _ . : -)');
  end if;
  if not v_preview and v_key is null then perform booking._err('key_required', 'Anna idempotenssiavain (p_idempotency_key), kun p_preview = false'); end if;

  select * into o from booking.orders where order_no = p_order_no for update;
  if not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  if o.external_source is not null then perform booking._err('external_order', 'Ulkoisen (Johku) tilauksen viestiä ei lähetetä täältä: hoida hallinnan kautta'); end if;
  if o.status not in ('confirmed', 'completed') then perform booking._err('order_not_confirmed', 'Vain vahvistetun tilauksen viestin voi lähettää uudelleen (tila ' || o.status || ')'); end if;
  if booking._vc_partner_order(o.id) then perform booking._err('partner_order', 'Kumppanikoodin tilaukselle lähtee oma vastaanottoviesti: hoida hallinnan kautta'); end if;
  if exists (select 1 from booking.gift_cards g where g.purchase_order_id = o.id) then
    perform booking._err('gift_card_order', 'Lahjakorttitilauksen kortit lähetetään svc_resend_gift_card-funktiolla');
  end if;
  select * into c from booking.customers where id = o.customer_id;
  if not found or c.anonymized_at is not null or c.email is null or not booking._valid_email(c.email) then
    perform booking._err('no_email', 'Tilauksen asiakkaalla ei ole kelvollista sähköpostiosoitetta');
  end if;
  select ic.mode into v_mode from booking.integration_config ic where ic.key = 'resend';

  if v_kind = 'confirmation' then
    v_mail_kind := 'order_confirmation';
    v_dedupe := 'order_confirmation:' || o.id || ':resend:' || coalesce(v_key, 'dry');
  else
    if p_receipt_id is not null then
      select * into rc from booking.receipts where id = p_receipt_id;
      if not found or rc.order_id is distinct from o.id then perform booking._err('receipt_not_in_order', 'Kuitti ei kuulu tälle tilaukselle'); end if;
    else
      select count(*), string_agg(r.id::text, ',' order by r.id) into v_n, v_ids from booking.receipts r where r.order_id = o.id and r.kind = 'receipt';
      if v_n = 0 then perform booking._err('no_receipt', 'Tilaukselle ei ole maksukuittia'); end if;
      if v_n > 1 then perform booking._err('receipt_id_required', 'Tilauksella on useita kuitteja (' || v_ids || '): anna p_receipt_id'); end if;
      select * into rc from booking.receipts r where r.order_id = o.id and r.kind = 'receipt';
    end if;
    if rc.kind <> 'receipt' then perform booking._err('receipt_kind_unsupported', 'Vain maksukuitin voi lähettää uudelleen (ei hyvityskuittia)'); end if;
    v_mail_kind := 'receipt';
    v_dedupe := 'receipt:' || rc.id || ':resend:' || coalesce(v_key, 'dry');
  end if;

  -- Idempotenssi: sama avain palauttaa saman jonotetun viestin
  if not v_preview then
    select * into v_row from booking.email_outbox e where e.dedupe_key = v_dedupe;
    if found then
      return jsonb_build_object('ok', true, 'idempotent', true, 'preview', false, 'kind', v_kind, 'order_no', o.order_no,
               'outbox_id', v_row.id, 'status', v_row.status, 'to_email', c.email, 'to_name', c.name, 'receipt_no', rc.receipt_no,
               'email_queued', v_row.status in ('pending', 'sending', 'sent'), 'resend_mode', coalesce(v_mode, 'off'));
    end if;
  end if;

  -- Liian tiheä toisto (sama väli kuin hallinnan vahvistuksen uusinnassa)
  if v_kind = 'confirmation' then
    if exists (select 1 from booking.email_outbox e where e.order_id = o.id and e.kind = 'order_confirmation'
                 and e.dedupe_key like 'order_confirmation:%:resend:%' and e.created_at > now() - interval '2 minutes') then
      perform booking._err('resend_too_soon', 'Vahvistus lähetettiin juuri. Odota pari minuuttia.');
    end if;
  else
    if exists (select 1 from booking.email_outbox e where e.receipt_id = rc.id and e.kind = 'receipt'
                 and e.dedupe_key like 'receipt:%:resend:%' and e.created_at > now() - interval '2 minutes') then
      perform booking._err('resend_too_soon', 'Kuitti lähetettiin juuri. Odota pari minuuttia.');
    end if;
  end if;

  v_out := jsonb_build_object('ok', true, 'kind', v_kind, 'order_no', o.order_no, 'to_email', c.email, 'to_name', c.name,
             'receipt_no', rc.receipt_no, 'receipt_id', rc.id, 'payment_status', o.payment_status,
             'resend_mode', coalesce(v_mode, 'off'), 'will_be_sent', coalesce(v_mode, 'off') <> 'off');

  if v_preview then
    return v_out || jsonb_build_object('preview', true, 'idempotent', false, 'outbox_id', null, 'email_queued', false);
  end if;

  select count(*) into v_mail0 from booking.email_outbox;
  perform booking._enqueue_email(v_mail_kind, o.id, rc.id, rc.payment_id, v_dedupe);
  select * into v_row from booking.email_outbox e where e.dedupe_key = v_dedupe;
  if not found then perform booking._err('not_queued', 'Viestiä ei jonotettu (ei kelvollista osoitetta?)'); end if;
  select count(*) into v_mail1 from booking.email_outbox;
  if v_mail1 <> v_mail0 + 1 or v_row.order_id is distinct from o.id then perform booking._err('email_guard', 'Odottamaton sähköpostijono: toiminto peruttu'); end if;

  perform booking._svc_bot_note(o.id, v_actor, case when v_kind = 'confirmation' then 'vahvistus' else 'kuitti ' || rc.receipt_no end
    || ' lähetetty uudelleen asiakkaan sähköpostiin (' || coalesce(v_row.status, '?') || '). Syy: ' || v_note);
  perform booking._svc_bot_audit('SVC_RESEND_ORDER_EMAIL', 'orders', o.id::text, null,
    jsonb_build_object('order_no', o.order_no, 'kind', v_kind, 'outbox_id', v_row.id, 'status', v_row.status, 'receipt_id', rc.id,
                       'by', v_actor, 'note', v_note, 'idempotency_key', v_key));

  return v_out || jsonb_build_object('preview', false, 'idempotent', false, 'outbox_id', v_row.id, 'status', v_row.status,
           'email_queued', v_row.status in ('pending', 'sending', 'sent'));
end
$function$;

-- ============================================================
-- 2) svc_update_order_contact
-- ============================================================
create or replace function booking.svc_update_order_contact(
  p_order_no bigint,
  p_note text,
  p_actor text,
  p_name text default null,
  p_email text default null,
  p_phone text default null,
  p_preview boolean default true,
  p_idempotency_key text default null,
  p_resend_confirmation boolean default false
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor text; v_note text; v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), ''); v_preview boolean := coalesce(p_preview, true);
  o booking.orders; c booking.customers; v_patch jsonb := '{}'::jsonb; v_changed text[] := '{}';
  v_name text; v_email text; v_phone text; v_other int; v_prev jsonb; v_out jsonb; v_dry boolean := false; v_msg text;
  v_mail0 bigint; v_mail1 bigint; v_resend jsonb; v_expected int; v_req jsonb;
begin
  v_actor := booking._svc_bot_args(p_note, p_actor);
  v_note := btrim(p_note);
  if p_order_no is null then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  if p_name is null and p_email is null and p_phone is null then perform booking._err('invalid_data', 'Anna vähintään yksi: p_name, p_email tai p_phone'); end if;
  if v_key is not null and (char_length(v_key) > 100 or v_key !~ '^[A-Za-z0-9_.:-]+$') then
    perform booking._err('invalid_param', 'Idempotenssiavain: enintään 100 merkkiä (A-Z, a-z, 0-9, _ . : -)');
  end if;
  if not v_preview and v_key is null then perform booking._err('key_required', 'Anna idempotenssiavain (p_idempotency_key), kun p_preview = false'); end if;

  select * into o from booking.orders where order_no = p_order_no for update;
  if not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  if o.customer_id is null then perform booking._err('no_customer', 'Tilauksella ei ole asiakasta'); end if;
  select * into c from booking.customers where id = o.customer_id for update;
  if not found then perform booking._err('no_customer', 'Asiakasta ei löydy'); end if;
  if o.external_source is not null or c.external_source is not null then perform booking._err('external_customer', 'Ulkoisen (Johku) asiakkaan tietoja ei muuteta täällä: hoida hallinnan kautta'); end if;
  if c.anonymized_at is not null then perform booking._err('anonymized', 'Asiakas on anonymisoitu'); end if;
  if c.merged_into is not null or c.archived_at is not null then perform booking._err('customer_archived', 'Asiakas on yhdistetty tai arkistoitu: hoida hallinnan kautta'); end if;
  if c.customer_kind is distinct from 'private' then perform booking._err('company_customer', 'Yritysasiakkaan tiedot hoidetaan hallinnan kautta'); end if;

  -- Idempotenssi: pyyntö tallennetaan normalisoituna (req); sama avain + sama pyyntö palauttaa saman tuloksen
  v_req := jsonb_strip_nulls(jsonb_build_object('name', btrim(p_name), 'email', lower(btrim(p_email)), 'phone', btrim(p_phone),
             'resend', coalesce(p_resend_confirmation, false)));
  if v_key is not null and not v_preview then
    v_prev := o.external_meta -> 'contact_keys' -> v_key;
    if v_prev is not null then
      if v_prev -> 'req' = v_req then
        return v_prev - 'patch' - 'req' || jsonb_build_object('ok', true, 'idempotent', true, 'preview', false,
                 'email_queued', coalesce((v_prev ->> 'confirmation_queued')::boolean, false));
      end if;
      perform booking._err('idempotency_conflict', 'Idempotenssiavain on jo käytetty eri parametreilla');
    end if;
  end if;

  -- Muutettavat kentät (vain ne, jotka oikeasti eroavat)
  if p_name is not null then
    v_name := btrim(p_name);
    if v_name = '' then perform booking._err('invalid_name', 'Nimi ei voi olla tyhjä'); end if;
    if v_name is distinct from c.name then v_patch := v_patch || jsonb_build_object('name', v_name); v_changed := array_append(v_changed, 'name'); end if;
  end if;
  if p_email is not null then
    v_email := lower(btrim(p_email));
    if v_email = '' or not booking._valid_email(v_email) then perform booking._err('invalid_email', 'Tarkista sähköpostiosoite'); end if;
    if v_email is distinct from lower(btrim(coalesce(c.email, ''))) then v_patch := v_patch || jsonb_build_object('email', v_email); v_changed := array_append(v_changed, 'email'); end if;
  end if;
  if p_phone is not null then
    v_phone := btrim(p_phone);
    if v_phone = '' then perform booking._err('invalid_phone', 'Puhelinnumeroa ei voi tyhjentää tällä toiminnolla'); end if;
    if v_phone is distinct from coalesce(c.phone, '') then v_patch := v_patch || jsonb_build_object('phone', v_phone); v_changed := array_append(v_changed, 'phone'); end if;
  end if;

  if v_patch = '{}'::jsonb then perform booking._err('no_change', 'Yhteystiedot ovat jo samat: ei muutettavaa'); end if;
  if p_email is not null and v_patch ? 'email' and exists (
       select 1 from booking.customers x where x.id <> c.id and lower(btrim(coalesce(x.email, ''))) = v_email
          and x.merged_into is null and x.archived_at is null and x.anonymized_at is null) then
    perform booking._err('email_in_use', 'Sähköposti kuuluu jo toiselle asiakkaalle: yhdistäminen hoidetaan hallinnan kautta');
  end if;
  select count(*) into v_other from booking.orders x where x.customer_id = c.id and x.id <> o.id and x.status <> 'cancelled';
  v_expected := case when coalesce(p_resend_confirmation, false) then 1 else 0 end;

  begin
    select count(*) into v_mail0 from booking.email_outbox;
    perform booking.svc_update_customer(c.id, v_patch, v_note, v_actor);
    if coalesce(p_resend_confirmation, false) then
      v_resend := booking.svc_resend_order_email(o.order_no, 'confirmation', v_note, v_actor, false, 'contact-' || coalesce(v_key, 'dry'), null);
    end if;
    select count(*) into v_mail1 from booking.email_outbox;
    if v_mail1 - v_mail0 <> v_expected then perform booking._err('email_guard', 'Odottamaton sähköpostijono: toiminto peruttu'); end if;

    v_out := jsonb_build_object('ok', true, 'order_no', o.order_no, 'customer_id', c.id, 'updated_fields', to_jsonb(v_changed),
      'old', jsonb_build_object('name', c.name, 'email', c.email, 'phone', c.phone),
      'new', jsonb_build_object('name', coalesce(v_patch ->> 'name', c.name), 'email', coalesce(v_patch ->> 'email', c.email), 'phone', coalesce(v_patch ->> 'phone', c.phone)),
      'other_orders_of_customer', v_other, 'confirmation_queued', coalesce((v_resend ->> 'email_queued')::boolean, false),
      'confirmation_to', case when coalesce(p_resend_confirmation, false) then coalesce(v_patch ->> 'email', c.email) end);

    if v_key is not null and not v_preview then
      update booking.orders
         set external_meta = coalesce(external_meta, '{}'::jsonb)
               || jsonb_build_object('contact_keys', coalesce(external_meta -> 'contact_keys', '{}'::jsonb)
                    || jsonb_build_object(v_key, v_out || jsonb_build_object('patch', v_patch, 'req', v_req, 'at', now(), 'by', v_actor)))
       where id = o.id;
    end if;
    perform booking._svc_bot_note(o.id, v_actor, 'asiakkaan yhteystiedot korjattu (' || array_to_string(v_changed, ', ') || ')'
      || case when v_patch ? 'name' then ' nimi ' || c.name || ' → ' || (v_patch ->> 'name') else '' end
      || case when v_patch ? 'email' then ' sähköposti ' || coalesce(c.email, '-') || ' → ' || (v_patch ->> 'email') else '' end
      || case when v_patch ? 'phone' then ' puhelin ' || coalesce(c.phone, '-') || ' → ' || (v_patch ->> 'phone') else '' end
      || case when coalesce(p_resend_confirmation, false) then '; vahvistus lähetetty uuteen osoitteeseen' else '' end
      || '. Syy: ' || v_note);
    perform booking._svc_bot_audit('SVC_UPDATE_ORDER_CONTACT', 'customers', c.id::text,
      jsonb_build_object('name', c.name, 'email', c.email, 'phone', c.phone),
      jsonb_build_object('order_no', o.order_no, 'fields', to_jsonb(v_changed), 'by', v_actor, 'note', v_note,
                         'idempotency_key', v_key, 'resend_confirmation', coalesce(p_resend_confirmation, false)));

    if v_preview then raise exception using errcode = 'BKDRY', message = v_out::text; end if;
  exception when sqlstate 'BKDRY' then
    get stacked diagnostics v_msg = message_text;
    v_out := v_msg::jsonb; v_dry := true;
  end;

  if v_dry then return v_out || jsonb_build_object('preview', true, 'idempotent', false, 'confirmation_queued', false, 'email_queued', false); end if;
  return v_out || jsonb_build_object('preview', false, 'idempotent', false, 'email_queued', coalesce((v_out ->> 'confirmation_queued')::boolean, false));
end
$function$;

-- ============================================================
-- 3) svc_resend_gift_card
-- ============================================================
create or replace function booking.svc_resend_gift_card(
  p_note text,
  p_actor text,
  p_gift_card_id bigint default null,
  p_code text default null,
  p_preview boolean default true,
  p_idempotency_key text default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor text; v_note text; v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), ''); v_preview boolean := coalesce(p_preview, true);
  v_code text := upper(nullif(btrim(coalesce(p_code, '')), ''));
  g booking.gift_cards; v_dedupe text; v_row booking.email_outbox; v_mode text; v_mail0 bigint; v_mail1 bigint; v_out jsonb; v_sib jsonb;
begin
  v_actor := booking._svc_bot_args(p_note, p_actor);
  v_note := btrim(p_note);
  if (p_gift_card_id is null) = (v_code is null) then perform booking._err('invalid_param', 'Anna joko p_gift_card_id tai p_code (vain toinen)'); end if;
  if v_key is not null and (char_length(v_key) > 100 or v_key !~ '^[A-Za-z0-9_.:-]+$') then
    perform booking._err('invalid_param', 'Idempotenssiavain: enintään 100 merkkiä (A-Z, a-z, 0-9, _ . : -)');
  end if;
  if not v_preview and v_key is null then perform booking._err('key_required', 'Anna idempotenssiavain (p_idempotency_key), kun p_preview = false'); end if;

  if p_gift_card_id is not null then select * into g from booking.gift_cards x where x.id = p_gift_card_id;
  else select * into g from booking.gift_cards x where upper(x.code) = v_code; end if;
  if not found then perform booking._err('not_found', 'Lahjakorttia ei löydy'); end if;
  if g.source is distinct from 'native' or g.issuer is distinct from 'own' or g.external_source is not null then
    perform booking._err('card_out_of_scope', 'Vain oman järjestelmän lahjakortit (ei kumppani- eikä Johku-kortteja)');
  end if;
  if g.status <> 'active' then perform booking._err('card_not_active', 'Kortti ei ole aktiivinen (tila ' || g.status || ')'); end if;
  if g.valid_to is not null and g.valid_to < (now() at time zone booking._tz())::date then
    perform booking._err('card_expired', 'Kortti on vanhentunut: pidennys hoidetaan omalla luvallaan');
  end if;
  if g.buyer_email is null or not booking._valid_email(lower(btrim(g.buyer_email))) then
    perform booking._err('no_buyer_email', 'Kortilla ei ole kelvollista ostajan sähköpostia: hoida hallinnan kautta');
  end if;
  select ic.mode into v_mode from booking.integration_config ic where ic.key = 'resend';
  v_dedupe := 'gcbuyer:card:' || g.id || ':resend:' || coalesce(v_key, 'dry');

  if not v_preview then
    select * into v_row from booking.email_outbox e where e.dedupe_key = v_dedupe;
    if found then
      return jsonb_build_object('ok', true, 'idempotent', true, 'preview', false, 'gift_card_id', g.id, 'outbox_id', v_row.id, 'status', v_row.status,
               'to_email', lower(btrim(g.buyer_email)), 'email_queued', v_row.status in ('pending', 'sending', 'sent'), 'resend_mode', coalesce(v_mode, 'off'));
    end if;
  end if;
  if exists (select 1 from booking.email_outbox e where e.dedupe_key like 'gcbuyer:card:' || g.id || ':resend:%' and e.created_at > now() - interval '2 minutes') then
    perform booking._err('resend_too_soon', 'Kortti lähetettiin juuri. Odota pari minuuttia.');
  end if;

  select coalesce(jsonb_agg(x.id order by x.id), '[]'::jsonb) into v_sib from booking.gift_cards x
   where x.purchase_order_id is not distinct from g.purchase_order_id and g.purchase_order_id is not null and x.id <> g.id;
  v_out := jsonb_build_object('ok', true, 'gift_card_id', g.id, 'code_last4', right(g.code, 4), 'balance', g.balance, 'valid_to', g.valid_to,
             'to_email', lower(btrim(g.buyer_email)), 'to_name', g.buyer_name, 'purchase_order_id', g.purchase_order_id,
             'other_cards_in_order', v_sib, 'resend_mode', coalesce(v_mode, 'off'), 'will_be_sent', coalesce(v_mode, 'off') <> 'off');
  if v_preview then
    return v_out || jsonb_build_object('preview', true, 'idempotent', false, 'outbox_id', null, 'email_queued', false);
  end if;

  select count(*) into v_mail0 from booking.email_outbox;
  perform booking._gc_enqueue_email('gift_card_buyer', null, array[g.id], g.buyer_email, g.buyer_name, g.locale, v_dedupe);
  select * into v_row from booking.email_outbox e where e.dedupe_key = v_dedupe;
  if not found then perform booking._err('not_queued', 'Viestiä ei jonotettu'); end if;
  select count(*) into v_mail1 from booking.email_outbox;
  if v_mail1 <> v_mail0 + 1 or v_row.kind <> 'gift_card_buyer' or (v_row.payload ->> 'to_email') is distinct from lower(btrim(g.buyer_email)) then
    perform booking._err('email_guard', 'Odottamaton sähköpostijono: toiminto peruttu');
  end if;
  if g.purchase_order_id is not null then
    perform booking._svc_bot_note(g.purchase_order_id, v_actor, 'lahjakortti ' || g.id || ' lähetetty uudelleen ostajan sähköpostiin (' || coalesce(v_row.status, '?') || '). Syy: ' || v_note);
  end if;
  perform booking._svc_bot_audit('SVC_RESEND_GIFT_CARD', 'gift_cards', g.id::text, null,
    jsonb_build_object('gift_card_id', g.id, 'outbox_id', v_row.id, 'status', v_row.status, 'to_email', lower(btrim(g.buyer_email)),
                       'by', v_actor, 'note', v_note, 'idempotency_key', v_key));
  return v_out || jsonb_build_object('preview', false, 'idempotent', false, 'outbox_id', v_row.id, 'status', v_row.status,
           'email_queued', v_row.status in ('pending', 'sending', 'sent'));
end
$function$;

-- ============================================================
-- 4) svc_move_to_pricier_slot
-- ============================================================
create or replace function booking.svc_move_to_pricier_slot(
  p_order_no bigint,
  p_reservation_id bigint,
  p_rule_id bigint,
  p_date date,
  p_note text,
  p_actor text,
  p_preview boolean default true,
  p_idempotency_key text default null,
  p_expires_days integer default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor text; v_note text; v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), ''); v_preview boolean := coalesce(p_preview, true);
  o booking.orders; r booking.reservations; r2 booking.reservations; it booking.order_items; trg booking.schedule_rules;
  v_src_cat text; v_tgt_cat text; v_same boolean; v_q jsonb; v_diff numeric; v_old_total numeric; v_new_total numeric;
  v_prev jsonb; v_out jsonb; v_dry boolean := false; v_msg text; v_days int; v_exp int;
  v_mail0 bigint; v_mail1 bigint; v_res jsonb; v_pay jsonb; v_pid bigint; v_link jsonb; v_url text; v_base text;
begin
  v_actor := booking._svc_bot_args(p_note, p_actor);
  v_note := btrim(p_note);
  if p_order_no is null then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  if p_reservation_id is null then perform booking._err('no_reservation', 'Anna varauksen id (p_reservation_id)'); end if;
  if p_rule_id is null or p_date is null then perform booking._err('invalid_change', 'Anna uusi vuoromalli (p_rule_id) ja päivä (p_date)'); end if;
  if p_expires_days is not null and (p_expires_days < 1 or p_expires_days > 60) then perform booking._err('invalid_param', 'Linkin voimassaolo 1–60 päivää'); end if;
  if v_key is not null and (char_length(v_key) > 100 or v_key !~ '^[A-Za-z0-9_.:-]+$') then
    perform booking._err('invalid_param', 'Idempotenssiavain: enintään 100 merkkiä (A-Z, a-z, 0-9, _ . : -)');
  end if;
  if not v_preview and v_key is null then perform booking._err('key_required', 'Anna idempotenssiavain (p_idempotency_key), kun p_preview = false'); end if;

  select * into o from booking.orders where order_no = p_order_no for update;
  if not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  select * into r from booking.reservations x where x.id = p_reservation_id;
  if not found or r.order_id is distinct from o.id then perform booking._err('reservation_not_in_order', 'Varaus ei kuulu tälle tilaukselle'); end if;

  -- Idempotenssi
  if v_key is not null and not v_preview then
    v_prev := o.external_meta -> 'move_pricier_keys' -> v_key;
    if v_prev is not null then
      if (v_prev ->> 'rule_id')::bigint = p_rule_id and (v_prev ->> 'date')::date = p_date and (v_prev ->> 'reservation_id')::bigint = p_reservation_id then
        v_pid := nullif(v_prev ->> 'payment_id', '')::bigint;
        v_link := booking._link_json(v_pid);
        v_base := rtrim(booking._setting('site_base_url', to_jsonb('https://saunotus.fi'::text)) #>> '{}', '/');
        return v_prev - 'at' - 'by' || jsonb_build_object('ok', true, 'idempotent', true, 'preview', false, 'link_url', v_base || (v_link ->> 'link_path'),
                 'link_status', (select p.status from booking.payments p where p.id = v_pid), 'expires_at', v_link -> 'expires_at',
                 'email_queued', false, 'balance', booking._order_balance(o.id));
      end if;
      perform booking._err('idempotency_conflict', 'Idempotenssiavain on jo käytetty eri parametreilla');
    end if;
  end if;

  -- Rajaus
  if o.external_source is not null or r.external_source is not null then perform booking._err('unsupported', 'Tuodun (Johku) tilauksen siirto hoidetaan hallinnan kautta'); end if;
  if o.status <> 'confirmed' then perform booking._err('not_changeable', 'Vain vahvistetun tilauksen varauksen voi siirtää (tila ' || o.status || ')'); end if;
  if exists (select 1 from booking.payments p where p.order_id = o.id and p.status = 'pending' and p.provider <> 'manual'
               and (p.link_expires_at is null or p.link_expires_at > now())) then
    perform booking._err('open_link_exists', 'Tilauksella on jo avoin maksulinkki: hoida hallinnan kautta');
  end if;
  if o.payment_status <> 'paid' then perform booking._err('not_paid', 'Tilaus ei ole täysin maksettu (payment_status ' || o.payment_status || '): hoida hallinnan kautta'); end if;
  if booking._order_invoice_locked(o.id) then perform booking._err('order_invoiced', 'Tilaus on laskutettu: rivejä ja maksuja ei voi muuttaa'); end if;
  if exists (select 1 from booking.payments p where p.order_id = o.id and coalesce(p.refunded_amount, 0) > 0) then perform booking._err('has_refunds', 'Tilauksella on hyvityksiä: hoida hallinnan kautta'); end if;
  if exists (select 1 from booking.payments p where p.order_id = o.id and p.status in ('paid', 'partially_refunded', 'refunded') and p.method like 'partner\_voucher%') then
    perform booking._err('partner_voucher_order', 'Kumppanikoodilla maksettu tilaus: hoida hallinnan kautta');
  end if;
  if o.discount_code_id is not null then perform booking._err('discount_code', 'Tilauksella on alennuskoodi: hoida hallinnan kautta'); end if;
  if r.status <> 'confirmed' or r.hidden_at is not null then perform booking._err('not_changeable', 'Vain vahvistettu (näkyvä) varaus'); end if;
  if r.starts_at <= now() then perform booking._err('session_started', 'Vuoro on jo alkanut tai mennyt'); end if;
  if r.checkin_at is not null then perform booking._err('already_checked_in', 'Varaus on jo sisäänkirjattu'); end if;
  if r.annual_card_id is not null then perform booking._err('annual_card', 'Vuosikorttivarausta ei käsitellä tällä toiminnolla'); end if;
  if r.parent_reservation_id is not null or r.product_option_id is not null or r.rule_id is null
     or exists (select 1 from booking.reservation_legs l where l.reservation_id = r.id)
     or exists (select 1 from booking.reservations c where c.parent_reservation_id = r.id and c.status in ('pending', 'confirmed')) then
    perform booking._err('unsupported', 'Lisäpalvelu-, tuotevalinta- tai resurssilegeillä varustettu varaus: hoida hallinnan kautta');
  end if;
  select * into it from booking.order_items where id = r.order_item_id and order_id = o.id;
  if not found or it.kind <> 'reservation' or it.discount_code_id is not null then perform booking._err('unsupported', 'Varauksella ei ole yksinkertaista, alennuskooditonta varausriviä'); end if;
  select p.category into v_src_cat from kb.products p where p.id = r.product_id;
  select * into trg from booking.schedule_rules where id = p_rule_id;
  if not found or not trg.active or trg.cancelled_at is not null then perform booking._err('slot_invalid', 'Kohdevuoroa ei löydy tai se ei ole käytössä'); end if;
  select p.category into v_tgt_cat from kb.products p where p.id = trg.product_id;
  if v_src_cat not in ('public_sauna', 'private_sauna') or v_tgt_cat not in ('public_sauna', 'private_sauna') then
    perform booking._err('product_out_of_scope', 'Vain saunavuorojen (yleinen ja yksityinen) välinen siirto: hoida hallinnan kautta');
  end if;
  v_same := trg.product_id = r.product_id;

  -- Hinnan vertailu: siirto sallitaan vain kalliimpaan
  if v_same then v_q := booking._change_booking_preview_data(r.id, p_rule_id, p_date, null, true);
  else v_q := booking._change_product_quote(r.id, p_rule_id, p_date); end if;
  v_old_total := (v_q ->> 'old_total')::numeric; v_new_total := (v_q ->> 'new_total')::numeric; v_diff := v_new_total - v_old_total;
  if v_diff <= 0.004 then
    perform booking._err('not_pricier', 'Siirto ei ole kalliimpaan vuoroon (' || v_old_total || ' € → ' || v_new_total || ' €): samanhintainen ja halvempi siirto hoidetaan Joonaksen kautta');
  end if;

  begin
    select count(*) into v_mail0 from booking.email_outbox;
    if v_same then
      v_res := booking.svc_change_booking(p_order_no => o.order_no, p_reservation_id => r.id, p_note => v_note, p_actor => v_actor,
                 p_rule_id => p_rule_id, p_date => p_date, p_preview => false, p_notify_customer => false);
    else
      v_res := booking.svc_change_product(p_order_no => o.order_no, p_reservation_id => r.id, p_rule_id => p_rule_id, p_date => p_date,
                 p_note => v_note, p_actor => v_actor, p_create_link => false, p_refund_overpaid => false, p_preview => false, p_notify_customer => false);
    end if;
    select * into r2 from booking.reservations x where x.id = r.id;
    v_days := (r2.starts_at at time zone booking._tz())::date - (now() at time zone booking._tz())::date;
    v_exp := least(coalesce(p_expires_days, 60), greatest(v_days - 1, 1));
    v_pay := booking._create_link_payment(o.id, v_exp, 'Siirto kalliimpaan vuoroon: varaus ' || r.id || ' (' || v_old_total || ' → ' || v_new_total || ' €)');
    v_pid := (v_pay ->> 'payment_id')::bigint;
    if abs((v_pay ->> 'amount')::numeric - v_diff) > 0.004 then
      perform booking._err('amount_mismatch', 'Maksulinkin summa (' || (v_pay ->> 'amount') || ' €) ei vastaa hintaeroa (' || v_diff || ' €): toiminto peruttu');
    end if;
    select count(*) into v_mail1 from booking.email_outbox;
    if v_mail1 <> v_mail0 then perform booking._err('email_guard', 'Toiminto ei saa jonottaa sähköpostia'); end if;

    v_out := jsonb_build_object('ok', true, 'order_no', o.order_no, 'reservation_id', r.id, 'path', case when v_same then 'same_product' else 'other_product' end,
      'rule_id', p_rule_id, 'date', p_date, 'old_total', v_old_total, 'new_total', v_new_total, 'diff', v_diff,
      'old_starts_at', r.starts_at, 'old_ends_at', r.ends_at, 'starts_at', r2.starts_at, 'ends_at', r2.ends_at,
      'persons', r2.persons, 'payment_id', v_pid, 'amount', (v_pay ->> 'amount')::numeric, 'expires_days', v_exp, 'email_queued', false);

    if v_key is not null and not v_preview then
      update booking.orders
         set external_meta = coalesce(external_meta, '{}'::jsonb)
               || jsonb_build_object('move_pricier_keys', coalesce(external_meta -> 'move_pricier_keys', '{}'::jsonb)
                    || jsonb_build_object(v_key, v_out || jsonb_build_object('at', now(), 'by', v_actor)))
       where id = o.id;
    end if;
    perform booking._svc_bot_note(o.id, v_actor, 'varaus ' || r.id || ' siirretty kalliimpaan vuoroon (sääntö ' || p_rule_id || ', '
      || to_char(r2.starts_at at time zone booking._tz(), 'DD.MM.YYYY HH24:MI') || '), summa ' || v_old_total || ' → ' || v_new_total
      || ' €, erotuksesta maksulinkki ' || v_diff || ' € (ei lähetetty). Syy: ' || v_note);
    perform booking._svc_bot_audit('SVC_MOVE_TO_PRICIER_SLOT', 'reservations', r.id::text,
      jsonb_build_object('order_no', o.order_no, 'rule_id', r.rule_id, 'starts_at', r.starts_at, 'total', v_old_total),
      jsonb_build_object('order_no', o.order_no, 'by', v_actor, 'note', v_note, 'result', v_out, 'idempotency_key', v_key));

    if v_preview then raise exception using errcode = 'BKDRY', message = v_out::text; end if;
  exception when sqlstate 'BKDRY' then
    get stacked diagnostics v_msg = message_text;
    v_out := v_msg::jsonb; v_dry := true;
  end;

  if v_dry then
    return v_out || jsonb_build_object('preview', true, 'idempotent', false, 'payment_id', null, 'link_url', null);
  end if;

  v_link := booking._link_json(v_pid);
  v_base := rtrim(booking._setting('site_base_url', to_jsonb('https://saunotus.fi'::text)) #>> '{}', '/');
  return v_out || jsonb_build_object('preview', false, 'idempotent', false, 'link_url', v_base || (v_link ->> 'link_path'),
    'expires_at', v_link -> 'expires_at', 'link_status', (select p.status from booking.payments p where p.id = v_pid),
    'balance', booking._order_balance(o.id));
end
$function$;

-- ============================================================
-- Oikeudet ja kommentit
-- ============================================================
revoke all on function booking.svc_resend_order_email(bigint, text, text, text, boolean, text, bigint) from public, anon, authenticated;
grant execute on function booking.svc_resend_order_email(bigint, text, text, text, boolean, text, bigint) to service_role;
comment on function booking.svc_resend_order_email(bigint, text, text, text, boolean, text, bigint) is
  'booking_379: vahvistuksen (confirmation) tai maksukuitin (receipt) uudelleenlähetys tilauksen asiakkaan olemassa olevaan sähköpostiin. p_preview oletus true; idempotenssiavain pakollinen kirjoituksessa. Vain service_role.';

revoke all on function booking.svc_update_order_contact(bigint, text, text, text, text, text, boolean, text, boolean) from public, anon, authenticated;
grant execute on function booking.svc_update_order_contact(bigint, text, text, text, text, text, boolean, text, boolean) to service_role;
comment on function booking.svc_update_order_contact(bigint, text, text, text, text, text, boolean, text, boolean) is
  'booking_379: tilauksen asiakkaan nimen, sähköpostin ja puhelimen korjaus (svc_update_customer-ytimellä). Vain yksityisasiakkaat; vahvistus uuteen osoitteeseen vain p_resend_confirmation = true. p_preview oletus true. Vain service_role.';

revoke all on function booking.svc_resend_gift_card(text, text, bigint, text, boolean, text) from public, anon, authenticated;
grant execute on function booking.svc_resend_gift_card(text, text, bigint, text, boolean, text) to service_role;
comment on function booking.svc_resend_gift_card(text, text, bigint, text, boolean, text) is
  'booking_379: oman aktiivisen lahjakortin uudelleenlähetys vain kortin tallennettuun ostajan sähköpostiin (gift_card_buyer). p_preview oletus true. Vain service_role.';

revoke all on function booking.svc_move_to_pricier_slot(bigint, bigint, bigint, date, text, text, boolean, text, integer) from public, anon, authenticated;
grant execute on function booking.svc_move_to_pricier_slot(bigint, bigint, bigint, date, text, text, boolean, text, integer) to service_role;
comment on function booking.svc_move_to_pricier_slot(bigint, bigint, bigint, date, text, text, boolean, text, integer) is
  'booking_379: maksetun saunavuorovarauksen siirto kalliimpaan vapaaseen vuoroon + erotuksen maksulinkki (ei hyvityksiä, ei sähköpostia). Halvempi tai samanhintainen siirto hylätään (not_pricier). p_preview oletus true. Vain service_role.';
