-- booking_419: SumUp Solo -korttipäätemaksu toimimaan kaikissa hallinnan maksuikkunoissa (KOO-52).
-- 1. booking.sumup_pos_prepare sallii kaikki avoimet maksettavat hallinnan ja kassan tilaukset (ei enää source_channel = 'pikakassa' -rajoitusta)
--    sekä valinnaisen osamaksusumman (p_amount).
-- 2. booking.admin_get_sumup_status sallii pos.use-, payments.manage- ja settings.edit-oikeudet.
-- 3. booking.admin_create_gift_card(p_payment_method = 'sumup') luo pending/unpaid-tilauksen (ALV 0 % monikäyttöinen arvoseteli)
--    ja pending_payment-lahjakortin, joka aktivoituu ja lähetetään vasta SumUp-maksun vahvistuttua (orders_gc_paid -> _gc_activate_order).

create or replace function booking._sumup_pos_prepare(
  p_order_id bigint,
  p_reader_id text,
  p_actor uuid default null,
  p_amount numeric default null
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  o booking.orders;
  v_unpaid numeric;
  v_amount numeric;
  v_id bigint;
  v_mode text := booking._sumup_mode();
  v_old jsonb;
begin
  if v_mode not in ('test', 'live') then perform booking._err('sumup_off', 'Korttipääte ei ole käytössä'); end if;
  if not exists (select 1 from booking.sumup_readers r where r.reader_id = p_reader_id and r.active and r.env = v_mode) then
    perform booking._err('reader_not_paired', 'Lukijaa ei ole paritettu');
  end if;
  select * into o from booking.orders where id = p_order_id for update;
  if not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  if booking._order_invoice_locked(o.id) then
    perform booking._err('order_invoiced', 'Tilaus on laskutettu: rivejä ja maksuja ei voi muuttaa. Tee korjaus hyvityslaskulla.');
  end if;
  if o.external_source is not null
     or o.status not in ('pending', 'confirmed', 'completed')
     or o.payment_status not in ('unpaid', 'pending', 'partially_paid') then
    perform booking._err('order_not_payable', 'Tilausta ei voi enää maksaa');
  end if;
  if exists (select 1 from booking.payments p where p.order_id = o.id and p.status = 'pending' and p.provider not in ('manual', 'sumup')
               and (p.link_expires_at is null or p.link_expires_at > now())) then
    perform booking._err('payment_in_progress', 'Tilauksella on jo avoin maksu toisella maksutavalla');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('reader_id', p.raw ->> 'reader_id', 'client_transaction_id', p.provider_ref)), '[]'::jsonb) into v_old
    from booking.payments p where p.order_id = o.id and p.status = 'pending' and p.provider = 'sumup' and p.provider_ref is not null;
  update booking.payments set status = 'cancelled', provider_status = coalesce(provider_status, 'superseded'),
         note = concat_ws(' | ', note, 'korvattu uudella SumUp-yrityksellä')
   where order_id = o.id and status = 'pending' and provider = 'sumup';
  v_unpaid := round(case when o.status = 'pending'
    then greatest(o.total_gross - (booking._order_balance(o.id) ->> 'net_paid')::numeric, 0)
    else (booking._order_balance(o.id) ->> 'unpaid')::numeric end, 2);
  if v_unpaid is null or v_unpaid <= 0.004 then perform booking._err('nothing_to_pay', 'Ei maksettavaa'); end if;
  if p_amount is not null then
    if p_amount <= 0 or p_amount <> round(p_amount, 2) then perform booking._err('invalid_amount', 'Virheellinen summa'); end if;
    if p_amount > v_unpaid + 0.004 then perform booking._err('amount_exceeds_unpaid', format('Summa ylittää maksamattoman osuuden (%s €)', v_unpaid)); end if;
    v_amount := p_amount;
  else
    v_amount := v_unpaid;
  end if;
  insert into booking.payments(order_id, method, provider, status, amount, currency, link_expires_at, raw, note, created_by)
  values (o.id, 'sumup', 'sumup', 'pending', v_amount, o.currency, now() + interval '15 minutes',
          jsonb_build_object('reader_id', p_reader_id, 'env', v_mode),
          case when o.source_channel = 'pikakassa' then 'pikakassa' else 'hallinta' end,
          p_actor)
  returning id into v_id;
  perform booking._refresh_order_payment(o.id);
  return jsonb_build_object('ok', true, 'payment_id', v_id, 'order_id', o.id, 'order_no', o.order_no,
    'source_channel', o.source_channel, 'amount', v_amount, 'currency', o.currency,
    'reader_id', p_reader_id, 'mode', v_mode, 'superseded', v_old);
end $$;

create or replace function booking.sumup_pos_prepare(p_order_id bigint, p_reader_id text, p_actor uuid default null)
returns jsonb language sql volatile security definer set search_path = '' as $$
  select booking._sumup_pos_prepare(p_order_id, p_reader_id, p_actor, null);
$$;

create or replace function booking.sumup_pos_prepare(p_order_id bigint, p_reader_id text, p_actor uuid, p_amount numeric)
returns jsonb language sql volatile security definer set search_path = '' as $$
  select booking._sumup_pos_prepare(p_order_id, p_reader_id, p_actor, p_amount);
$$;

revoke all on function booking._sumup_pos_prepare(bigint,text,uuid,numeric) from public, anon, authenticated;
grant execute on function booking._sumup_pos_prepare(bigint,text,uuid,numeric) to service_role;
revoke all on function booking.sumup_pos_prepare(bigint,text,uuid) from public, anon, authenticated;
grant execute on function booking.sumup_pos_prepare(bigint,text,uuid) to service_role;
revoke all on function booking.sumup_pos_prepare(bigint,text,uuid,numeric) from public, anon, authenticated;
grant execute on function booking.sumup_pos_prepare(bigint,text,uuid,numeric) to service_role;

create or replace function booking.admin_get_sumup_status()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare r booking.integration_config; v_mode text; v_readers jsonb;
begin
  if not booking.is_staff() then perform booking._err('forbidden', 'Ei oikeuksia'); end if;
  if not (booking.has_permission('pos.use')
          or booking.has_permission('payments.manage')
          or booking.has_permission('settings.edit')) then
    perform booking._err('forbidden', 'Ei oikeutta tähän toimintoon (pos.use / payments.manage)');
  end if;
  select * into r from booking.integration_config where key = 'sumup';
  v_mode := coalesce(r.mode, 'off');
  select coalesce(jsonb_agg(jsonb_build_object('reader_id', x.reader_id, 'name', x.name, 'is_default', x.is_default, 'created_at', x.created_at)
                            order by x.is_default desc, x.name, x.reader_id), '[]'::jsonb)
    into v_readers from booking.sumup_readers x where x.active and x.env = v_mode;
  return jsonb_build_object('ok', true, 'provider', 'SumUp Solo', 'mode', v_mode,
    'approved_by', nullif(btrim(coalesce(r.settings ->> 'approved_by', '')), ''),
    'enabled', v_mode in ('test', 'live'),
    'partial_refund', coalesce((r.settings ->> 'partial_refund')::boolean, false),
    'readers', v_readers,
    'secrets', jsonb_build_array('SUMUP_API_KEY', 'SUMUP_AFFILIATE_KEY', 'SUMUP_AFFILIATE_APP_ID', 'SUMUP_MERCHANT_CODE', 'SUMUP_WEBHOOK_SECRET', 'SUMUP_ENV'));
end $$;

create or replace function booking.admin_create_gift_card(
  p_package text,
  p_amount numeric default null::numeric,
  p_quantity integer default 1,
  p_buyer jsonb default null::jsonb,
  p_recipient_name text default null::text,
  p_recipient_email text default null::text,
  p_greeting text default null::text,
  p_payment_method text default null::text,
  p_vat_treatment text default null::text,
  p_valid_months integer default null::integer,
  p_locale text default 'fi'::text,
  p_note text default null::text,
  p_channel text default 'admin'::text,
  p_delivery_to text default null::text,
  p_cover_message text default null::text,
  p_deliver_on text default null::text,
  p_deliver_time text default null::text
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_cust bigint; v_bname text; v_bemail text; v_res jsonb; v_rec jsonb; v_oid bigint; v_ids bigint[]; pkg booking.gift_card_packages; v_i int; g booking.gift_cards;
  v_rn text; v_re text; v_gr text; v_vat text; v_months int; v_cards jsonb := '[]'::jsonb; v_max int := (booking._setting('gift_cards.max_cards_per_order', '10'::jsonb) #>> '{}')::int; v_amt numeric; v_dl jsonb;
begin
  perform booking._require_permission('giftcards.manage');
  if p_payment_method is not null then perform booking._require_permission('payments.manage'); end if;
  if p_channel not in ('admin', 'phone', 'email', 'walk_in', 'other') then perform booking._err('invalid_param', 'Virheellinen kanava'); end if;
  if p_valid_months is not null and (p_valid_months < 1 or p_valid_months > 36) then perform booking._err('invalid_param', 'Voimassaolo 1–36 kk'); end if;
  if p_quantity is null or p_quantity < 1 or p_quantity > v_max then perform booking._err('invalid_quantity', format('Määrä 1–%s', v_max)); end if;
  if p_buyer is not null then
    if p_buyer ? 'customer_id' and coalesce(p_buyer ->> 'customer_id', '') ~ '^\d{1,18}$' then
      select id, name, email into v_cust, v_bname, v_bemail from booking.customers where id = (p_buyer ->> 'customer_id')::bigint;
      if v_cust is null then perform booking._err('not_found', 'Asiakasta ei löydy'); end if;
    elsif nullif(btrim(coalesce(p_buyer ->> 'name', '')), '') is not null then
      v_bname := btrim(p_buyer ->> 'name'); v_bemail := nullif(lower(btrim(coalesce(p_buyer ->> 'email', ''))), '');
      if char_length(v_bname) > 120 then perform booking._err('invalid_name', 'Nimi on liian pitkä'); end if;
      if v_bemail is not null then
        if not booking._valid_email(v_bemail) then perform booking._err('invalid_email', 'Tarkista sähköpostiosoite'); end if;
        v_cust := booking._upsert_customer(v_bname, v_bemail, nullif(btrim(coalesce(p_buyer ->> 'phone', '')), ''), false, 'admin_gift_card', p_locale);
      end if;
    end if;
  end if;
  if p_payment_method is not null then
    if p_vat_treatment is not null and p_vat_treatment <> 'at_sale' then perform booking._err('gift_card_vat_rate', 'Lahjakortilla voi maksaa vain tuotteita, joiden arvonlisävero on 25,5 %'); end if;
    if p_payment_method = 'sumup' then
      if booking._sumup_mode() not in ('test', 'live') then perform booking._err('sumup_off', 'Korttipääte ei ole käytössä'); end if;
      v_res := booking._gc_sell(jsonb_build_array(jsonb_build_object('package', p_package, 'amount', p_amount, 'quantity', p_quantity)), v_cust, p_channel, p_locale, v_bname, v_bemail,
                                'pending', 'at_sale', p_valid_months, p_recipient_name, p_recipient_email, p_greeting, p_delivery_to, p_cover_message, p_deliver_on, p_deliver_time);
      v_oid := (v_res ->> 'order_id')::bigint;
      if nullif(btrim(coalesce(p_note, '')), '') is not null then
        update booking.orders set internal_note = concat_ws(E'\n', internal_note, btrim(p_note)) where id = v_oid;
      end if;
      select array_agg((c ->> 'id')::bigint order by (c ->> 'id')::bigint) into v_ids from jsonb_array_elements(v_res -> 'cards') c;
      select coalesce(jsonb_agg(booking._gc_card_json(x, true) order by x.id), '[]'::jsonb) into v_cards from booking.gift_cards x where x.id = any (v_ids);
      return jsonb_build_object('ok', true, 'order_id', v_oid, 'order_no', v_res -> 'order_no', 'total', v_res -> 'total', 'cards', v_cards,
                                'payment', null, 'paid', false, 'awaiting_sumup', true);
    end if;
    v_res := booking._gc_sell(jsonb_build_array(jsonb_build_object('package', p_package, 'amount', p_amount, 'quantity', p_quantity)), v_cust, p_channel, p_locale, v_bname, v_bemail,
                              'confirmed', 'at_sale', p_valid_months, p_recipient_name, p_recipient_email, p_greeting, p_delivery_to, p_cover_message, p_deliver_on, p_deliver_time);
    v_oid := (v_res ->> 'order_id')::bigint;
    if p_payment_method in ('pay_later', 'invoice') then
      insert into booking.payments(order_id, method, provider, status, amount, note, created_by) values (v_oid, p_payment_method, 'manual', 'pending', (v_res ->> 'total')::numeric, p_note, auth.uid());
    else
      v_rec := booking.admin_record_payment(v_oid, p_payment_method, (v_res ->> 'total')::numeric, p_note);
    end if;
    select array_agg((c ->> 'id')::bigint order by (c ->> 'id')::bigint) into v_ids from jsonb_array_elements(v_res -> 'cards') c;
    select coalesce(jsonb_agg(booking._gc_card_json(x, true) order by x.id), '[]'::jsonb) into v_cards from booking.gift_cards x where x.id = any (v_ids);
    return jsonb_build_object('ok', true, 'order_id', v_oid, 'order_no', v_res -> 'order_no', 'total', v_res -> 'total', 'cards', v_cards,
                              'payment', v_rec, 'paid', v_rec is not null);
  end if;
  -- Maksuton myöntö: ei tilausta, ei arvonlisäveroa myönnössä eikä lunastuksessa.
  if nullif(btrim(coalesce(p_note, '')), '') is null or char_length(btrim(p_note)) < 3 then perform booking._err('invalid_param', 'Anna maksuttoman kortin syy (p_note)'); end if;
  if p_vat_treatment is not null and p_vat_treatment <> 'at_sale' then perform booking._err('gift_card_vat_rate', 'Lahjakortilla voi maksaa vain tuotteita, joiden arvonlisävero on 25,5 %'); end if;
  select * into pkg from booking.gift_card_packages where code = p_package;
  if not found then perform booking._err('invalid_package', 'Tuntematon lahjakorttipaketti'); end if;
  if pkg.is_open then
    if p_amount is null or p_amount <> round(p_amount, 2) or p_amount < pkg.min_amount or p_amount > pkg.max_amount then perform booking._err('invalid_amount', format('Summa %s–%s €', pkg.min_amount, pkg.max_amount)); end if;
    v_amt := p_amount;
  else
    if p_amount is not null and p_amount <> pkg.price then perform booking._err('invalid_amount', 'Paketin hinta on kiinteä'); end if;
    v_amt := pkg.price;
  end if;
  v_vat := 'at_sale';
  v_rn := nullif(btrim(coalesce(p_recipient_name, '')), ''); v_re := nullif(lower(btrim(coalesce(p_recipient_email, ''))), '');
  v_gr := nullif(btrim(regexp_replace(coalesce(p_greeting, ''), '[\x00-\x09\x0b\x0c\x0e-\x1f\x7f]', '', 'g')), '');
  if v_rn is not null and char_length(v_rn) > 120 then perform booking._err('invalid_name', 'Saajan nimi on liian pitkä'); end if;
  if v_re is not null and not booking._valid_email(v_re) then perform booking._err('invalid_email', 'Tarkista saajan sähköpostiosoite'); end if;
  if v_gr is not null and char_length(v_gr) > 300 then perform booking._err('invalid_greeting', 'Tervehdys on liian pitkä (max 300 merkkiä)'); end if;
  v_months := coalesce(p_valid_months, pkg.valid_months);
  v_dl := booking._gc_delivery_resolve(p_delivery_to, v_re, p_cover_message, p_deliver_on, p_deliver_time, v_months);
  for v_i in 1..p_quantity loop
    g := booking._gc_create_card(pkg, v_amt, 'active', null, null, v_cust, v_bname, v_bemail, v_rn, v_re, v_gr, p_locale, v_months, v_vat, btrim(p_note), 'manual_issue',
                                   p_delivery_to := v_dl ->> 'delivery_to', p_cover := v_dl ->> 'cover_message', p_deliver_on := (v_dl ->> 'deliver_on')::date, p_deliver_time := (v_dl ->> 'deliver_time')::time);
    v_cards := v_cards || booking._gc_card_json(g, true);
  end loop;
  return jsonb_build_object('ok', true, 'order_id', null, 'total', 0, 'cards', v_cards, 'paid', false, 'complimentary', true);
end $$;
