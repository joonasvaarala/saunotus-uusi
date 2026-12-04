-- booking_376: svc_add_partner_claims
-- Lisää olemassa olevaan tilaukseen uusia kumppanilahjakortti-claimeja (Elämyslahjat / Offerilla / Kokemuskauppa),
-- merkitsee ne lunastetuiksi samalla kirjaustavalla kuin portaalissa lunastettu claim (voucher_claims + _vc_mark_redeemed
-- -> _vc_resolve -> _vc_pay: partner_voucher_*-maksu, kuitti kirjanpitoon, ei kuittisähköpostia),
-- perii avoimen erotuslinkin (ilman asiakasviestiä) ja asettaa tilauksen hinnan (svc_adjust_redeemed_voucher_order_price).
-- Ei luo uutta erotuslinkkiä, ei jonota sähköpostia. Kaikki yhdessä transaktiossa; virhe peruu kaiken.
-- Vain service_role. Hyväksyntä: Joonas 4.12.2026 Asiakaspalvelun chatissa.

-- Numero 376 varattu PR:ää tehdessä; ajettu: DEV 20261204114757, PROD 20261204114858.
-- Rollback: rollbacks/20261204114858_booking_376_ROLLBACK.sql

create or replace function booking.svc_add_partner_claims(
  p_order_no bigint,
  p_claims jsonb,
  p_new_total numeric,
  p_note text,
  p_requested_by text,
  p_cancel_payment_id bigint default null,
  p_item_id bigint default null,
  p_actor text default 'Asiakaspalvelu')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor text := coalesce(nullif(btrim(p_actor), ''), 'Asiakaspalvelu');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_req text := nullif(btrim(coalesce(p_requested_by, '')), '');
  v_ts text := to_char(now() at time zone booking._tz(), 'YYYY-MM-DD HH24:MI');
  o booking.orders;
  cu booking.customers;
  pc booking.payments;
  e jsonb;
  x booking.voucher_claims;
  v_codes text[] := '{}';
  v_amts numeric[] := '{}';
  v_srcs text[] := '{}';
  v_code text;
  v_src text;
  v_amt_txt text;
  v_amt numeric;
  v_sum numeric := 0;
  v_i int;
  v_n int;
  v_res bigint;
  v_cid bigint;
  v_cids bigint[] := '{}';
  v_pids bigint[] := '{}';
  v_old_total numeric;
  v_paid_now numeric;
  v_unpaid numeric;
  v_other bigint[];
  v_mail_n int;
  v_diff_n int;
  v_links_n int;
  v_adj jsonb;
  v_paid_after numeric;
begin
  -- syötteet
  if v_note is null then perform booking._err('note_required', 'Anna syy (p_note)'); end if;
  if v_req is null then perform booking._err('requested_by_required', 'Anna pyytäjä ja viite (p_requested_by), esim. Joonas 4.12.2026 Asiakaspalvelun chatissa'); end if;
  if char_length(v_note) > 900 or char_length(v_req) > 200 then perform booking._err('invalid_note', 'Muistiinpano enintään 900 ja pyytäjä 200 merkkiä'); end if;
  if p_order_no is null then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  if p_new_total is null or p_new_total < 0 or p_new_total > 10000 or p_new_total <> round(p_new_total, 2) then
    perform booking._err('invalid_amount', 'Uuden hinnan pitää olla 0–10000 € (enintään 2 desimaalia)');
  end if;
  if p_claims is null or jsonb_typeof(p_claims) <> 'array' or jsonb_array_length(p_claims) < 1 or jsonb_array_length(p_claims) > 10 then
    perform booking._err('invalid_claims', 'p_claims on lista 1–10 alkiosta: [{"source":"elamyslahjat","code":"...","amount":23.20}]');
  end if;

  for e in select value from jsonb_array_elements(p_claims) loop
    if jsonb_typeof(e) <> 'object' then perform booking._err('invalid_claims', 'Jokaisen p_claims-alkion pitää olla objekti {source, code, amount}'); end if;
    v_code := booking.gift_code_norm(e ->> 'code');
    if v_code !~ '^[A-Z0-9]{6,24}$' then perform booking._err('invalid_code', 'Koodin muoto ei kelpaa'); end if;
    v_src := lower(btrim(coalesce(e ->> 'source', e ->> 'partner', '')));
    if v_src not in ('elamyslahjat', 'kokemuskauppa', 'offerilla') then
      perform booking._err('invalid_source', 'source on elamyslahjat, kokemuskauppa tai offerilla');
    end if;
    v_amt_txt := btrim(coalesce(e ->> 'amount', ''));
    if v_amt_txt !~ '^[0-9]{1,5}(\.[0-9]{1,2})?$' then perform booking._err('invalid_amount', 'Claimin summan pitää olla yli 0 € (enintään 2 desimaalia)'); end if;
    v_amt := v_amt_txt::numeric;
    if v_amt <= 0 then perform booking._err('invalid_amount', 'Claimin summan pitää olla yli 0 € (enintään 2 desimaalia)'); end if;
    if v_code = any (v_codes) then perform booking._err('duplicate_code', 'Sama koodi on annettu kahdesti (' || booking._vc_mask(v_code) || ')'); end if;
    v_codes := v_codes || v_code;
    v_srcs := v_srcs || v_src;
    v_amts := v_amts || v_amt;
    v_sum := v_sum + v_amt;
  end loop;

  -- tilaus
  select * into o from booking.orders where order_no = p_order_no for update;
  if not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  if o.status <> 'confirmed' then
    perform booking._err('order_not_changeable', 'Vain vahvistetulle tilaukselle voi lisätä kumppanikortteja (tila ' || o.status || ')');
  end if;
  if o.external_source is not null then perform booking._err('external_order', 'Tuontitilausta ei muuteta'); end if;
  if booking._order_invoice_locked(o.id) then perform booking._err('order_invoiced', 'Tilaus on laskutettu: rivejä ja maksuja ei voi muuttaa. Tee korjaus hyvityslaskulla.'); end if;
  -- koodit: ei jo käytössä missään claimissa, ei oma lahjakortti
  for v_i in 1 .. cardinality(v_codes) loop
    select * into x from booking.voucher_claims c
     where (c.code = v_codes[v_i] or upper(coalesce(c.partner_ref, '')) = v_codes[v_i]) and c.status in ('open', 'processing', 'redeemed') limit 1;
    if found then
      perform booking._err('code_already_claimed', format('Koodi %s on jo käytössä (pyyntö #%s, %s)%s', booking._vc_mask(v_codes[v_i]), x.id, x.status,
                           case when x.order_id = o.id then ' tällä tilauksella' else ' toisella tilauksella' end));
    end if;
    if exists (select 1 from booking.gift_cards g where g.code = v_codes[v_i] and g.status not in ('cancelled', 'pending_payment')) then
      perform booking._err('use_own_card', 'Koodi ' || booking._vc_mask(v_codes[v_i]) || ' on oma lahjakortti: käytä lahjakortin lunastusta');
    end if;
  end loop;

  if o.payment_status not in ('unpaid', 'pending', 'partially_paid') then
    perform booking._err('payment_status_not_allowed', 'Tilauksen maksutila ' || o.payment_status || ' ei salli kortin lisäystä');
  end if;
  v_old_total := o.total_gross;
  if p_new_total >= v_old_total then
    perform booking._err('not_a_decrease', format('Uusi hinta %s € ei ole pienempi kuin nykyinen %s €', p_new_total, v_old_total));
  end if;
  if exists (select 1 from booking.voucher_claims c where c.order_id = o.id and c.status in ('open', 'processing', 'problem')) then
    perform booking._err('open_voucher_claims', 'Tilauksella on käsittelemätön lahjakorttipyyntö; henkilökunnan tarkistettava');
  end if;

  -- hyvitykset / maksut
  if exists (select 1 from booking.payments p where p.order_id = o.id
              and (p.status in ('partially_refunded', 'refunded') or coalesce(p.refunded_amount, 0) > 0)) then
    perform booking._err('refunded', 'Tilauksella on hyvitys; hintaa ei muuteta tällä toiminnolla');
  end if;
  select coalesce(sum(p.amount), 0) into v_paid_now from booking.payments p where p.order_id = o.id and p.status = 'paid';
  v_unpaid := (booking._order_balance(o.id) ->> 'unpaid')::numeric;
  if v_sum > v_unpaid + 0.004 then
    perform booking._err('voucher_exceeds_total', format('Korttien yhteisarvo %s € ylittää maksettavan summan %s €', v_sum, v_unpaid));
  end if;
  if v_paid_now + v_sum > p_new_total + 0.004 then
    perform booking._err('overpaid', format('Maksettu %s € olisi suurempi kuin uusi hinta %s €; ylimenevä osa pitää hyvittää erikseen', v_paid_now + v_sum, p_new_total));
  end if;
  if v_paid_now + v_sum < p_new_total - 0.004 then
    perform booking._err('not_covered', format('Maksettu %s € ei kata uutta hintaa %s €', v_paid_now + v_sum, p_new_total));
  end if;

  -- peruttava avoin linkki (samat tarkistukset kuin svc_adjust_redeemed_voucher_order_price)
  if p_cancel_payment_id is not null then
    select * into pc from booking.payments where id = p_cancel_payment_id and order_id = o.id for update;
    if not found then perform booking._err('payment_not_found', 'Maksua ' || p_cancel_payment_id || ' ei löydy tältä tilaukselta'); end if;
    if pc.status <> 'pending' then perform booking._err('payment_not_open', 'Maksu ' || pc.id || ' ei ole avoin (tila ' || pc.status || ')'); end if;
    if not (pc.provider in ('montonio', 'visma_pay') or (pc.provider = 'mobilepay' and pc.provider_ref is null)) or pc.external_source is not null then
      perform booking._err('payment_not_link', 'Maksu ' || pc.id || ' ei ole peruttavissa oleva maksulinkki');
    end if;
    if pc.provider_ref is not null and (pc.provider = 'mobilepay'
         or (coalesce(pc.provider_status, '') not in ('failed', 'cancelled') and pc.updated_at > now() - interval '2 hours')) then
      perform booking._err('payment_in_progress', 'Asiakkaan verkkomaksu on kesken; yritä myöhemmin uudelleen');
    end if;
  end if;
  select array_agg(p.id order by p.id) into v_other
    from booking.payments p
   where p.order_id = o.id and p.status = 'pending' and p.id is distinct from p_cancel_payment_id
     and not (p.provider = 'manual' and p.external_source is null and not exists (select 1 from booking.payment_lines pl where pl.payment_id = p.id));
  if v_other is not null then
    perform booking._err('other_pending_payments', 'Tilauksella on muita avoimia maksuja (' || array_to_string(v_other, ', ') || '); anna linkki p_cancel_payment_id:llä tai selvitä ensin');
  end if;

  -- asiakas ja varaus (kuten public_submit_voucher_claim)
  select * into cu from booking.customers where id = o.customer_id;
  select r.id into v_res from booking.reservations r where r.order_id = o.id and r.status in ('pending', 'confirmed') and r.hidden_at is null order by r.starts_at limit 1;

  select count(*) into v_mail_n from booking.email_outbox where order_id = o.id;
  select count(*) into v_diff_n from booking.vc_difference_payments where order_id = o.id;
  select count(*) into v_links_n from booking.payments where order_id = o.id and provider <> 'manual';

  -- 1) avoin linkki pois ilman asiakasviestiä (ennen maksukirjauksia)
  if pc.id is not null then
    update booking.payments
       set status = 'cancelled',
           note = concat_ws(' | ', note, 'korvattu lisätyillä kumppanikorteilla (svc_add_partner_claims), linkki peruttu'),
           raw = coalesce(case when jsonb_typeof(raw) = 'object' then raw end, '{}'::jsonb)
                 || jsonb_build_object('booking_376', jsonb_build_object('prev_status', 'pending', 'at', now(), 'by', v_actor, 'requested_by', v_req))
     where id = pc.id and status = 'pending';
    update booking.email_outbox
       set status = 'skipped', last_error = 'payment_cancelled', locked_at = null
     where payment_id = pc.id and kind in ('payment_link', 'payment_link_reminder') and status in ('pending', 'failed');
  end if;

  -- 2) claimit: käsittelyssä -> lunastettu olemassa olevalla polulla (_vc_mark_redeemed -> _vc_resolve -> _vc_pay)
  for v_i in 1 .. cardinality(v_codes) loop
    insert into booking.voucher_claims(order_id, reservation_id, order_item_id, code, source, source_suggested, status, customer_name, customer_email, customer_phone, locale, notes)
    values (o.id, v_res, null, v_codes[v_i], v_srcs[v_i], booking._vc_guess(v_codes[v_i]) ->> 'source', 'processing', cu.name, cu.email, cu.phone,
            case when o.locale in ('fi', 'en', 'sv') then o.locale else 'fi' end,
            v_ts || ' bot: ' || v_actor || ' lisäsi kumppanikortin tilaukselle (svc_add_partner_claims, pyytäjä ' || v_req || '): ' || v_note)
    returning id into v_cid;
    perform booking._vc_mark_redeemed(v_cid, v_amts[v_i], v_codes[v_i],
              left('lunastettu portaalissa ' || v_amts[v_i] || ' € (svc_add_partner_claims, pyytäjä ' || v_req || '): ' || v_note, 1000), 'bot');
    select * into x from booking.voucher_claims where id = v_cid;
    if x.status <> 'redeemed' or x.payment_id is null or x.amount is distinct from v_amts[v_i] or x.partner_ref is distinct from v_codes[v_i] then
      perform booking._err('redeem_failed', format('Claimin %s lunastus ei onnistunut (tila %s, maksu %s, summa %s)', v_cid, x.status, coalesce(x.payment_id::text, '-'), coalesce(x.amount::text, '-')));
    end if;
    v_cids := v_cids || v_cid;
    v_pids := v_pids || x.payment_id;
  end loop;

  -- 3) hinta uuteen summaan (olemassa oleva polku: rivi + tilaus + maksutila; vaatii maksettu = uusi hinta)
  v_adj := booking.svc_adjust_redeemed_voucher_order_price(p_order_no, p_new_total, v_note, v_req, null, p_item_id, v_actor);
  if coalesce((v_adj ->> 'ok')::boolean, false) is not true then
    perform booking._err('reprice_failed', 'Hinnan asetus ei onnistunut');
  end if;

  select * into o from booking.orders where id = o.id;
  select coalesce(sum(p.amount), 0) into v_paid_after from booking.payments p where p.order_id = o.id and p.status = 'paid';
  if o.payment_status is distinct from 'paid' or o.total_gross is distinct from p_new_total or v_paid_after is distinct from p_new_total then
    perform booking._err('not_paid_after_change', format('Tilaus ei päätynyt tilaan paid / hinta %s € (tila %s, hinta %s, maksettu %s); muutos peruttu', p_new_total, o.payment_status, o.total_gross, v_paid_after));
  end if;
  if exists (select 1 from booking.payments p where p.order_id = o.id and p.status = 'pending') then
    perform booking._err('pending_payment_left', 'Tilaukselle jäi avoin maksu; muutos peruttu');
  end if;
  if (select count(*) from booking.email_outbox where order_id = o.id) is distinct from v_mail_n then
    perform booking._err('email_queued', 'Toiminto ei saa jonottaa sähköpostia');
  end if;
  if (select count(*) from booking.vc_difference_payments where order_id = o.id) is distinct from v_diff_n
     or (select count(*) from booking.payments where order_id = o.id and provider <> 'manual') is distinct from v_links_n then
    perform booking._err('link_created', 'Toiminto ei saa luoda uutta maksulinkkiä');
  end if;

  update booking.orders
     set internal_note = concat_ws(E'\n', internal_note,
           v_ts || ' ' || v_actor || ': lisätty ' || cardinality(v_codes) || ' kumppanikorttia (claim ' || array_to_string(v_cids, ', ') || '), yhteensä ' || v_sum
           || ' €, avoin linkki ' || coalesce(pc.id::text, '-') || ' peruttu, hinta ' || v_old_total || ' € -> ' || p_new_total || ' € (pyytäjä ' || v_req || '): ' || v_note)
   where id = o.id;

  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
  values (auth.uid(), coalesce(booking._jwt_role(), 'service_role'), 'orders', o.id::text, 'SVC_ADD_PARTNER_CLAIMS',
          jsonb_build_object('order_no', o.order_no, 'total', v_old_total, 'payment_status', 'partially_paid', 'paid', v_paid_now),
          jsonb_build_object('order_no', o.order_no, 'total', o.total_gross, 'payment_status', o.payment_status, 'paid', v_paid_after,
                             'claim_ids', to_jsonb(v_cids), 'payment_ids', to_jsonb(v_pids),
                             'codes_masked', (select jsonb_agg(booking._vc_mask(cc)) from unnest(v_codes) cc), 'claims_total', v_sum,
                             'cancelled_payment_id', pc.id, 'requested_by', v_req, 'note', v_note, 'actor', v_actor));

  return jsonb_build_object('ok', true, 'already', false, 'order_no', o.order_no,
                            'claim_ids', to_jsonb(v_cids), 'payment_ids', to_jsonb(v_pids), 'claims_total', v_sum,
                            'previous_total', v_old_total, 'total', o.total_gross, 'paid', v_paid_after,
                            'payment_status', o.payment_status, 'cancelled_payment_id', pc.id,
                            'difference_link', false, 'email_queued', false,
                            'balance', booking._order_balance(o.id));
end
$function$;

revoke all on function booking.svc_add_partner_claims(bigint, jsonb, numeric, text, text, bigint, bigint, text) from public, anon, authenticated;
grant execute on function booking.svc_add_partner_claims(bigint, jsonb, numeric, text, text, bigint, bigint, text) to service_role;
