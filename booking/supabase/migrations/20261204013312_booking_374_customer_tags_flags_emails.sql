-- booking_374 (UX-vaihe 3 / osa 14, HALL-ASIAKKAAT-03): asiakkaan tagit, asiakasliput (tagit + no-show) ja lähetettyjen viestien lista.
--   * booking.customers.tags text[] (oletus {}), CHECK: vain rajattu lista (vip, allergy, pays_on_site, no_show_risk). Ei triggeriä asiakastauluun.
--   * admin_update_customer(p_id, p_patch): uusi sallittu avain 'tags' (JSON-taulukko, validoidaan, järjestetään, duplikaatit pois). Muut kentät kulkevat
--     ennallaan _update_customer_core:n kautta (ydintä EI muuteta, joten svc_update_customer ei voi asettaa tageja).
--   * admin_customer_flags(p_customer_ids bigint[]): henkilökunnalle; vain asiakkaat joilla on tageja tai no-show-merkintöjä (päivänäkymä, tilausnäkymä, uusi varaus).
--   * admin_customer_emails(p_customer_id, p_limit): lähetetyt/jonossa olevat sähköpostit (tyyppi, tila, aika, tilausnumero). EI sisältöä, EI vastaanottajaa, EI virheteksti.
--   * Yhdistäminen: tagit yhdistyvät (unioni) säilytettävälle asiakkaalle, esikatselu näyttää lisättävät tagit (tags_added); hautakiven tagit tyhjennetään.
--     Anonymisointi tyhjentää tagit. Muutokset: _customer_merge_plan, admin_merge_customers, admin_anonymize_customer (vain nämä rivit, muu sama kuin booking_285).
--   * Hygienia: REVOKE ALL ... FROM PUBLIC triggerifunktioilta, joilla on oletus-ACL (EXECUTE tarkistetaan vain CREATE TRIGGERissä, ei laukaisussa).
--   * Ei muutoksia hintoihin, maksuihin, kytkimiin eikä viestien lähetykseen. Rollback: rollbacks/20261204013312_booking_374_ROLLBACK.sql (tagit-sarake poistuu tietoineen).
-- Numero 374 varattu PR:ää tehdessä; ajettu: DEV 20261204013248, PROD 20261204013312.

-- 1) Sarake ja rajoite
alter table booking.customers add column tags text[] not null default '{}'::text[];
alter table booking.customers add constraint customers_tags_allowed check (tags <@ array['vip', 'allergy', 'pays_on_site', 'no_show_risk']::text[]);
comment on column booking.customers.tags is 'booking_374: rajattu tagilista (vip, allergy, pays_on_site, no_show_risk); muokkaus admin_update_customer p_patch.tags (customers.manage).';

-- 2) Tagien normalisointi (sisäinen): JSON-taulukko -> järjestetty, uniikki text[]; muu kuin sallittu arvo -> invalid_tags
create function booking._customer_tags_norm(p_tags jsonb) returns text[]
language plpgsql stable security definer set search_path = '' as $$
declare v_out text[];
begin
  if p_tags is null or jsonb_typeof(p_tags) <> 'array' then perform booking._err('invalid_tags', 'Tagit annetaan taulukkona'); end if;
  if jsonb_array_length(p_tags) > 20 then perform booking._err('invalid_tags', 'Liikaa tageja'); end if;
  if exists (select 1 from jsonb_array_elements(p_tags) e where jsonb_typeof(e) <> 'string' or (e #>> '{}') <> all (array['vip', 'allergy', 'pays_on_site', 'no_show_risk']::text[])) then
    perform booking._err('invalid_tags', 'Tagi ei ole sallittu');
  end if;
  select coalesce(array_agg(distinct (e #>> '{}') order by (e #>> '{}')), '{}'::text[]) into v_out from jsonb_array_elements(p_tags) e;
  return v_out;
end $$;
revoke all on function booking._customer_tags_norm(jsonb) from public, anon, authenticated;

-- 3) admin_update_customer: tags-avain (oikeus customers.manage kuten ennenkin); loput kentät ennallaan ytimeen
create or replace function booking.admin_update_customer(p_id bigint, p_patch jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_tags text[]; v_rest jsonb := coalesce(p_patch, '{}'::jsonb); c booking.customers;
begin
  perform booking._require_permission('customers.manage');
  if v_rest ? 'tags' then
    v_tags := booking._customer_tags_norm(v_rest -> 'tags');
    v_rest := v_rest - 'tags';
    select * into c from booking.customers where id = p_id for update;
    if not found then perform booking._err('not_found', 'Asiakasta ei löydy'); end if;
    if c.anonymized_at is not null or c.merged_into is not null then perform booking._err('customer_inactive', 'Anonymisoidun tai yhdistetyn asiakkaan tageja ei voi muuttaa'); end if;
  end if;
  if v_rest <> '{}'::jsonb or v_tags is null then perform booking._update_customer_core(p_id, v_rest); end if;
  if v_tags is not null then update booking.customers set tags = v_tags where id = p_id and tags is distinct from v_tags; end if;
  return jsonb_build_object('ok', true);
end $$;

-- 4) Asiakasliput: tagit + no-show-määrä (vain asiakkaat, joilla jompikumpi on)
create function booking.admin_customer_flags(p_customer_ids bigint[]) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_out jsonb;
begin
  perform booking._require_staff();
  if p_customer_ids is null or cardinality(p_customer_ids) = 0 then return jsonb_build_object('ok', true, 'flags', '{}'::jsonb); end if;
  if cardinality(p_customer_ids) > 500 then perform booking._err('too_many', 'Liikaa asiakkaita (enintään 500)'); end if;
  select coalesce(jsonb_object_agg(x.id::text, jsonb_build_object('tags', to_jsonb(x.tags), 'no_show', x.ns, 'last_no_show', x.last_ns)), '{}'::jsonb) into v_out
    from (select c.id, c.tags,
                 (select count(*) from booking.reservations r join booking.orders o on o.id = r.order_id
                   where o.customer_id = c.id and r.status = 'no_show' and r.hidden_at is null)::int as ns,
                 (select max(r.starts_at) from booking.reservations r join booking.orders o on o.id = r.order_id
                   where o.customer_id = c.id and r.status = 'no_show' and r.hidden_at is null) as last_ns
            from booking.customers c where c.id = any (p_customer_ids) and c.anonymized_at is null) x
   where cardinality(x.tags) > 0 or x.ns > 0;
  return jsonb_build_object('ok', true, 'flags', v_out);
end $$;
revoke all on function booking.admin_customer_flags(bigint[]) from public, anon;
grant execute on function booking.admin_customer_flags(bigint[]) to authenticated, service_role;

-- 5) Lähetetyt viestit (sähköpostijono): asiakkaan tilausten kautta tai osoitteen mukaan. Vain tyyppi, tila ja ajat.
create function booking.admin_customer_emails(p_customer_id bigint, p_limit integer default 50) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c booking.customers; v_lim int := least(greatest(coalesce(p_limit, 50), 1), 100); v_items jsonb; v_total int; v_mail text;
begin
  perform booking._require_staff();
  select * into c from booking.customers where id = p_customer_id;
  if not found then perform booking._err('not_found', 'Asiakasta ei löydy'); end if;
  v_mail := nullif(lower(btrim(coalesce(c.email, ''))), '');
  with mine as (
    select eo.id, eo.kind, eo.status, eo.created_at, eo.sent_at, eo.attempts, o.order_no
      from booking.email_outbox eo
      left join booking.payments pa on pa.id = eo.payment_id
      left join booking.receipts rc on rc.id = eo.receipt_id
      left join booking.orders o on o.id = coalesce(eo.order_id, pa.order_id, rc.order_id)
     where o.customer_id = c.id
        or (v_mail is not null and lower(btrim(coalesce(eo.payload ->> 'to_email', ''))) = v_mail)
  ), top as (select * from mine order by created_at desc, id desc limit v_lim)
  select (select count(*) from mine), coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'kind', t.kind, 'status', t.status, 'created_at', t.created_at,
           'sent_at', t.sent_at, 'attempts', t.attempts, 'order_no', t.order_no) order by t.created_at desc, t.id desc), '[]'::jsonb)
    into v_total, v_items from top t;
  return jsonb_build_object('ok', true, 'customer_id', c.id, 'total', v_total, 'limit', v_lim, 'items', v_items);
end $$;
revoke all on function booking.admin_customer_emails(bigint, integer) from public, anon;
grant execute on function booking.admin_customer_emails(bigint, integer) to authenticated, service_role;

-- 6) Yhdistäminen ja anonymisointi: tagit mukaan (muu kuin merkityt rivit identtinen booking_285:n kanssa)
create or replace function booking._customer_merge_plan(p_keep bigint, p_merge bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  k booking.customers; m booking.customers;
  v_block jsonb := '[]'::jsonb; v_warn jsonb := '[]'::jsonb; v_counts jsonb := '{}'::jsonb;
  v_already boolean := false; v_n bigint; r record; v_trg text;
  v_same_email boolean; v_m_unsub boolean; v_consent jsonb; v_johku text := 'none'; v_fill text[] := '{}'; f text;
begin
  if p_keep is null or p_merge is null then perform booking._err('invalid_argument', 'Asiakkaan tunniste puuttuu'); end if;
  if p_keep = p_merge then perform booking._err('same_customer', 'Asiakasta ei voi yhdistää itseensä'); end if;
  select * into k from booking.customers where id = p_keep;
  if not found then perform booking._err('not_found', 'Säilytettävää asiakasta ei löydy'); end if;
  select * into m from booking.customers where id = p_merge;
  if not found then perform booking._err('not_found', 'Yhdistettävää asiakasta ei löydy'); end if;

  if m.merged_into = k.id then v_already := true;
  elsif m.merged_into is not null then v_block := v_block || '["merged_into_other"]'::jsonb;
  elsif m.anonymized_at is not null then v_block := v_block || '["merge_anonymized"]'::jsonb; end if;
  if k.anonymized_at is not null or k.merged_into is not null then v_block := v_block || '["keep_anonymized"]'::jsonb; end if;
  if not v_already then
    if k.customer_kind is distinct from m.customer_kind then v_block := v_block || '["kind_mismatch"]'::jsonb; end if;
    if k.auth_user_id is not null and m.auth_user_id is not null then v_block := v_block || '["both_have_login"]'::jsonb; end if;
    if exists (select 1 from booking.annual_cards a join booking.annual_cards b
                 on a.customer_id = k.id and b.customer_id = m.id and a.active and b.active
                and daterange(a.valid_from, a.valid_to, '[]') && daterange(b.valid_from, b.valid_to, '[]')) then
      v_block := v_block || '["annual_card_overlap"]'::jsonb;
    end if;
  end if;

  for r in select * from booking._customer_ref_tables() loop
    execute format('select count(*) from %s where %I = $1', r.tbl, r.col) into v_n using m.id;
    if v_n > 0 then v_counts := v_counts || jsonb_build_object(split_part(r.tbl, '.', 2), v_n); end if;
  end loop;

  -- suostumus: peruutus voittaa; suostumus periytyy vain samalle osoitteelle
  v_same_email := nullif(btrim(coalesce(k.email, '')), '') is not null and lower(btrim(k.email)) = lower(btrim(coalesce(m.email, '')));
  v_m_unsub := m.marketing_unsubscribed_at is not null and not m.marketing_consent;
  if v_m_unsub then
    v_consent := jsonb_build_object('action', 'unsubscribe_wins', 'result_consent', false,
      'result_unsubscribed_at', greatest(k.marketing_unsubscribed_at, m.marketing_unsubscribed_at));
    if k.marketing_consent then v_warn := v_warn || '["consent_removed_unsubscribed"]'::jsonb; end if;
  elsif not k.marketing_consent and m.marketing_consent and v_same_email and k.marketing_unsubscribed_at is null then
    v_consent := jsonb_build_object('action', 'inherit_consent', 'result_consent', true, 'result_unsubscribed_at', null);
  else
    v_consent := jsonb_build_object('action', 'unchanged', 'result_consent', k.marketing_consent, 'result_unsubscribed_at', k.marketing_unsubscribed_at);
    if m.marketing_consent and not k.marketing_consent and not v_same_email then v_warn := v_warn || '["consent_not_inherited_other_email"]'::jsonb; end if;
  end if;

  -- Johku-tunnisteet
  if m.external_source is not null then
    if k.external_source is null then v_johku := 'move_to_keep';
    else v_johku := 'both_keep_alias_on_merged'; v_warn := v_warn || '["johku_ids_both"]'::jsonb; end if;
  end if;
  if m.auth_user_id is not null and k.auth_user_id is null then v_warn := v_warn || '["login_moves_to_keep"]'::jsonb; end if;
  if nullif(btrim(coalesce(k.email, '')), '') is not null and nullif(btrim(coalesce(m.email, '')), '') is not null and not v_same_email then
    v_warn := v_warn || '["different_email"]'::jsonb;
  end if;

  -- tyhjät kentät täytetään yhdistetyltä (ei ylikirjoiteta)
  if nullif(btrim(coalesce(k.email, '')), '') is null and nullif(btrim(coalesce(m.email, '')), '') is not null then v_fill := array_append(v_fill, 'email'::text); end if;
  foreach f in array array['phone', 'address', 'zip', 'city', 'company', 'business_id', 'einvoice_address', 'einvoice_operator', 'invoice_reference'] loop
    if nullif(btrim(coalesce(to_jsonb(k) ->> f, '')), '') is null and nullif(btrim(coalesce(to_jsonb(m) ->> f, '')), '') is not null then v_fill := array_append(v_fill, f); end if;
  end loop;
  if nullif(btrim(coalesce(m.notes, '')), '') is not null then v_fill := array_append(v_fill, 'notes_append'::text); end if;

  -- tuntemattomat asiakastaulun triggerit (esim. PRODin booking_259/262 capture-hook) → varoitus, jotta ne tarkistetaan ennen käyttöönottoa
  select string_agg(tgname, ',' order by tgname) into v_trg from pg_trigger
   where tgrelid = 'booking.customers'::regclass and not tgisinternal
     and tgname not in ('audit_trg', 'customers_consent', 'customers_drop_event_notes', 'customers_updated', 'training_details_anonymize');
  if v_trg is not null then v_warn := v_warn || jsonb_build_array('unknown_customer_triggers:' || v_trg); end if;

  return jsonb_build_object(
    'ok', jsonb_array_length(v_block) = 0, 'already_merged', v_already, 'blockers', v_block, 'warnings', v_warn,
    'keep', jsonb_build_object('id', k.id, 'name', k.name, 'email', k.email, 'phone', k.phone, 'kind', k.customer_kind, 'company', k.company,
      'created_at', k.created_at, 'consent', k.marketing_consent, 'external_source', k.external_source, 'external_id', k.external_id,
      'orders', (select count(*) from booking.orders o where o.customer_id = k.id)),
    'merge', jsonb_build_object('id', m.id, 'name', m.name, 'email', m.email, 'phone', m.phone, 'kind', m.customer_kind, 'company', m.company,
      'created_at', m.created_at, 'consent', m.marketing_consent, 'unsubscribed_at', m.marketing_unsubscribed_at,
      'external_source', m.external_source, 'external_id', m.external_id,
      'orders', (select count(*) from booking.orders o where o.customer_id = m.id)),
    'counts', v_counts, 'tags_added', to_jsonb(array(select t from unnest(m.tags) t where not (t = any (k.tags)) order by t)),
    'consent', v_consent, 'johku', v_johku, 'fill', to_jsonb(v_fill));
end $function$;

create or replace function booking.admin_merge_customers(p_keep bigint, p_merge bigint, p_confirm boolean DEFAULT false, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  k booking.customers; m booking.customers; v_plan jsonb; v_block text; v_moved jsonb; v_log bigint; v_cons text; v_johku text;
  v_ext_src text; v_ext_id text; v_auth uuid; v_swept jsonb; v_reason text := nullif(left(btrim(coalesce(p_reason, '')), 500), '');
  v_same_email boolean; v_m_unsub boolean; v_keep_email text;
begin
  perform booking._require_permission('customers.admin');
  if not booking._customer_flag('customer_merge_enabled') then perform booking._err('merge_disabled', 'Asiakkaiden yhdistäminen ei ole käytössä'); end if;
  if p_keep is null or p_merge is null then perform booking._err('invalid_argument', 'Asiakkaan tunniste puuttuu'); end if;
  if p_keep = p_merge then perform booking._err('same_customer', 'Asiakasta ei voi yhdistää itseensä'); end if;
  if not coalesce(p_confirm, false) then
    return booking._customer_merge_plan(p_keep, p_merge) || jsonb_build_object('applied', false);
  end if;

  -- lukitus aina id-järjestyksessä (ei lukkiutumaa kahden samanaikaisen yhdistämisen välillä). FOR UPDATE estää myös uusien
  -- tilausten liittämisen näihin asiakkaisiin (FK-tarkistus odottaa) kesken siirron.
  perform 1 from booking.customers where id in (p_keep, p_merge) order by id for update;
  v_plan := booking._customer_merge_plan(p_keep, p_merge);

  if (v_plan ->> 'already_merged')::boolean then
    v_swept := booking._customer_move_refs(p_merge, p_keep);
    return v_plan || jsonb_build_object('applied', false, 'already_merged', true, 'swept', v_swept);
  end if;
  if not (v_plan ->> 'ok')::boolean then
    v_block := v_plan -> 'blockers' ->> 0;
    perform booking._err('merge_blocked', 'Yhdistäminen estetty: ' || (select string_agg(x, ', ') from jsonb_array_elements_text(v_plan -> 'blockers') x));
  end if;

  select * into k from booking.customers where id = p_keep;
  select * into m from booking.customers where id = p_merge;
  v_cons := v_plan -> 'consent' ->> 'action';
  v_johku := v_plan ->> 'johku';
  v_same_email := nullif(btrim(coalesce(k.email, '')), '') is not null and lower(btrim(k.email)) = lower(btrim(coalesce(m.email, '')));
  v_m_unsub := m.marketing_unsubscribed_at is not null and not m.marketing_consent;
  v_keep_email := coalesce(nullif(btrim(coalesce(k.email, '')), ''), m.email);
  v_ext_src := m.external_source; v_ext_id := m.external_id; v_auth := m.auth_user_id;

  -- 1) suppression ensin: yhdistetyn osoite, jolta markkinointi on peruttu, ei saa palata listalle, vaikka osoite poistuu riviltä
  if v_m_unsub and nullif(btrim(coalesce(m.email, '')), '') is not null and lower(btrim(m.email)) is distinct from lower(btrim(coalesce(v_keep_email, ''))) then
    insert into booking.marketing_suppressions(email_hash, reason, source, customer_id, created_by)
    values (booking._email_hash(m.email), 'merged_unsubscribed', 'booking_285_merge', m.id, auth.uid()) on conflict (email_hash) do nothing;
  end if;

  -- 2) viittaukset (tilaukset, lahjakortit, vuosikortit, suostumushistoria, segmentit, kampanjat, laskuasiakkaat ...)
  --    Tunnisteet, joilla on uniikkirajoite, vapautetaan ennen siirtoa.
  if v_johku = 'move_to_keep' then update booking.customers set external_source = null, external_id = null where id = m.id; end if;
  if v_auth is not null and k.auth_user_id is null then update booking.customers set auth_user_id = null where id = m.id; end if;
  v_moved := booking._customer_move_refs(m.id, k.id);

  -- 3) säilytettävä asiakas: täydennetään tyhjät kentät, suostumus, Johku-tunniste, kirjautuminen
  update booking.customers c set
    email = case when nullif(btrim(coalesce(c.email, '')), '') is null then m.email else c.email end,
    phone = case when nullif(btrim(coalesce(c.phone, '')), '') is null then m.phone else c.phone end,
    address = case when nullif(btrim(coalesce(c.address, '')), '') is null then m.address else c.address end,
    zip = case when nullif(btrim(coalesce(c.zip, '')), '') is null then m.zip else c.zip end,
    city = case when nullif(btrim(coalesce(c.city, '')), '') is null then m.city else c.city end,
    company = case when nullif(btrim(coalesce(c.company, '')), '') is null then m.company else c.company end,
    business_id = case when nullif(btrim(coalesce(c.business_id, '')), '') is null then m.business_id else c.business_id end,
    einvoice_address = case when nullif(btrim(coalesce(c.einvoice_address, '')), '') is null then m.einvoice_address else c.einvoice_address end,
    einvoice_operator = case when nullif(btrim(coalesce(c.einvoice_operator, '')), '') is null then m.einvoice_operator else c.einvoice_operator end,
    invoice_reference = case when nullif(btrim(coalesce(c.invoice_reference, '')), '') is null then m.invoice_reference else c.invoice_reference end,
    notes = case when nullif(btrim(coalesce(m.notes, '')), '') is null then c.notes
                 else coalesce(nullif(btrim(c.notes), '') || E'\n\n', '') || '[Yhdistetty asiakas #' || m.id || '] ' || m.notes end,
    tags = (select coalesce(array_agg(distinct t order by t), '{}'::text[]) from unnest(c.tags || m.tags) t),
    external_source = case when v_johku = 'move_to_keep' then v_ext_src else c.external_source end,
    external_id = case when v_johku = 'move_to_keep' then v_ext_id else c.external_id end,
    auth_user_id = case when c.auth_user_id is null then v_auth else c.auth_user_id end,
    marketing_consent = case v_cons when 'unsubscribe_wins' then false when 'inherit_consent' then true else c.marketing_consent end,
    marketing_consent_at = case when v_cons = 'inherit_consent' then m.marketing_consent_at else c.marketing_consent_at end,
    marketing_consent_source = case when v_cons = 'inherit_consent' then m.marketing_consent_source else c.marketing_consent_source end,
    marketing_consent_text_version = case when v_cons = 'inherit_consent' then m.marketing_consent_text_version else c.marketing_consent_text_version end,
    marketing_unsubscribed_at = case v_cons when 'unsubscribe_wins' then greatest(c.marketing_unsubscribed_at, m.marketing_unsubscribed_at)
                                            when 'inherit_consent' then null else c.marketing_unsubscribed_at end
   where c.id = k.id;

  -- 4) yhdistetty rivi hautakiveksi. Ensin vain osoite pois (consent-/capture-triggerit eivät näe osoitetta, kun suostumus perutaan),
  --    sitten loput. anonymized_at → rivi pois kaikista sähköpostihauista (ne suodattavat anonymized_at is null).
  update booking.customers set email = null, phone = null where id = m.id;
  update booking.customers set
    name = 'Yhdistetty asiakas #' || m.id, company = null, address = null, zip = null, city = null, notes = null, tags = '{}'::text[],
    customer_kind = 'private', business_id = null, einvoice_address = null, einvoice_operator = null, invoice_reference = null,
    auth_user_id = null, customer_type = 'customer', marketing_consent = false, unsubscribe_token = gen_random_uuid(),
    merged_into = k.id, merged_at = now(), anonymized_at = now()
   where id = m.id;

  insert into booking.customer_merge_log(keep_id, merge_id, actor, actor_role, reason, merge_snapshot, moved, counts, warnings)
  values (k.id, m.id, auth.uid(), booking._jwt_role(), v_reason, to_jsonb(m) - 'unsubscribe_token', v_moved, v_plan -> 'counts', v_plan -> 'warnings')
  returning id into v_log;
  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data) values
    (auth.uid(), booking._jwt_role(), 'customers', k.id::text, 'MERGE', null,
       jsonb_build_object('merged_customer_id', m.id, 'merge_log_id', v_log, 'consent', v_cons, 'johku', v_johku, 'counts', v_plan -> 'counts', 'reason', v_reason)),
    (auth.uid(), booking._jwt_role(), 'customers', m.id::text, 'MERGED_INTO', null,
       jsonb_build_object('kept_customer_id', k.id, 'merge_log_id', v_log, 'reason', v_reason));

  return v_plan || jsonb_build_object('applied', true, 'already_merged', false, 'merge_log_id', v_log,
    'moved', (select coalesce(jsonb_object_agg(key, jsonb_build_object('moved', value -> 'moved', 'left', value -> 'left')), '{}'::jsonb) from jsonb_each(v_moved)));
end $function$;

create or replace function booking.admin_anonymize_customer(p_id bigint, p_reason text DEFAULT NULL::text, p_confirm boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  c booking.customers; v_plan jsonb; v_reason text := nullif(left(btrim(coalesce(p_reason, '')), 500), '');
  v_old_email text; v_orders bigint[]; v_res bigint[]; v_gc bigint[]; v_vc bigint[]; v_cs bigint[]; v_wl bigint[]; v_n int; k record; v_ids bigint[]; v_counts jsonb := '{}'::jsonb;
begin
  perform booking._require_permission('customers.admin');
  -- kytkin ensin: pois päältä → virhe, eikä mitään muuteta eikä edes lueta asiakasta
  if not booking._customer_flag('customer_anonymize_enabled') then perform booking._err('anonymize_disabled', 'Anonymisointi ei ole käytössä'); end if;
  if p_id is null then perform booking._err('invalid_argument', 'Asiakkaan tunniste puuttuu'); end if;
  if not coalesce(p_confirm, false) then return booking._customer_anonymize_plan(p_id) || jsonb_build_object('applied', false); end if;
  if v_reason is null or char_length(v_reason) < 3 then perform booking._err('reason_required', 'Anonymisoinnin syy vaaditaan (vähintään 3 merkkiä)'); end if;

  select * into c from booking.customers where id = p_id for update;
  if not found then perform booking._err('not_found', 'Asiakasta ei löydy'); end if;
  v_plan := booking._customer_anonymize_plan(p_id);
  if (v_plan ->> 'already_anonymized')::boolean then return v_plan || jsonb_build_object('applied', false); end if;
  if not (v_plan ->> 'ok')::boolean then
    perform booking._err('anonymize_blocked', 'Anonymisointi estetty: ' || (select string_agg(x, ', ') from jsonb_array_elements_text(v_plan -> 'blockers') x));
  end if;

  v_old_email := c.email;
  select coalesce(array_agg(o.id), '{}') into v_orders from booking.orders o where o.customer_id = c.id;
  select coalesce(array_agg(r.id), '{}') into v_res from booking.reservations r where r.order_id = any (v_orders);
  select coalesce(array_agg(g.id), '{}') into v_gc from booking.gift_cards g where g.buyer_customer_id = c.id;
  select coalesce(array_agg(v.id), '{}') into v_vc from booking.voucher_claims v where v.order_id = any (v_orders) and v.status not in ('open', 'processing');
  select coalesce(array_agg(s.id), '{}') into v_cs from booking.campaign_sends s where s.customer_id = c.id;
  select coalesce(array_agg(w.id), '{}') into v_wl from booking.waitlist_entries w
   where v_old_email is not null and lower(w.customer_email) = lower(v_old_email) and w.status not in ('waiting', 'notified');

  -- suppression: osoite ei saa palata markkinointilistalle (vain tiiviste)
  if v_old_email is not null and (c.marketing_consent or c.marketing_unsubscribed_at is not null) then
    insert into booking.marketing_suppressions(email_hash, reason, source, customer_id, created_by)
    values (booking._email_hash(v_old_email), case when c.marketing_unsubscribed_at is not null and not c.marketing_consent then 'unsubscribed' else 'anonymized' end,
            'booking_285_anonymize', c.id, auth.uid())
    on conflict (email_hash) do nothing;
  end if;

  -- varausten ja tilausten vapaat tekstit (summat, maksut, kuitit, laskut ja lahjakorttikirjanpito säilyvät)
  update booking.orders o set customer_note = null, internal_note = null,
         billing = case when jsonb_typeof(o.billing) = 'object' then o.billing - array['email', 'phone', 'contact_name', 'contact_email', 'contact_phone'] else o.billing end
   where o.id = any (v_orders);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('orders', v_n);
  update booking.reservations r set notes = null, therapist_exception_note = null where r.id = any (v_res);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('reservations', v_n);
  update booking.voucher_claims v set customer_name = null, customer_email = null, customer_phone = null, notes = null where v.id = any (v_vc);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('voucher_claims', v_n);
  update booking.gift_cards g set buyer_name = null, buyer_email = null where g.id = any (v_gc);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('gift_cards', v_n);
  update booking.campaign_sends s set status = case when s.status = 'queued' then 'skipped_no_consent' else s.status end,
         email = 'poistettu@anonymisoitu.invalid', error = null where s.id = any (v_cs);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('campaign_sends', v_n);
  update booking.waitlist_entries w set customer_name = 'Anonymisoitu', customer_email = 'poistettu@anonymisoitu.invalid', customer_phone = null, whatsapp_opt_in = false
   where w.id = any (v_wl);
  get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('waitlist_entries', v_n);

  -- kirjautumistili jonoon samalla tavalla kuin säilytysajon anonymisointi (henkilökunta ym. suojatut ohitetaan käsittelyssä)
  if c.auth_user_id is not null then
    insert into booking.privacy_auth_deletions(auth_user_id, customer_id) values (c.auth_user_id, c.id)
    on conflict (auth_user_id) do update set customer_id = excluded.customer_id, skipped_reason = null, queued_at = now()
     where booking.privacy_auth_deletions.deleted_at is null;
  end if;

  -- itse asiakasrivi: kuten säilytysajo (booking_160); yrityksen nimi ja Y-tunnus ovat yritystietoa ja säilyvät.
  -- marketing_unsubscribed_at säilyy (todiste peruutuksesta), suostumushistoria (marketing_consent_events) säilyy ilman henkilötietoja.
  update booking.customers x set name = 'Anonymisoitu asiakas', email = null, phone = null, address = null, zip = null, city = null, notes = null, tags = '{}'::text[],
         company = case when x.customer_kind = 'company' then x.company end, business_id = case when x.customer_kind = 'company' then x.business_id end,
         einvoice_address = null, einvoice_operator = null, invoice_reference = null, auth_user_id = null,
         marketing_consent = false, unsubscribe_token = gen_random_uuid(), anonymized_at = now()
   where x.id = c.id;

  -- yhdistämislokin snapshotit, joissa tämä asiakas on säilytettävä
  update booking.customer_merge_log l set merge_snapshot = null where l.keep_id = c.id and l.merge_snapshot is not null;

  -- audit_log: henkilökentät pois tämän asiakkaan ja hänen rivien muutoshistoriasta (sama avainlista kuin säilytysajossa)
  for k in select * from booking._privacy_pii_keys() where tbl in ('customers', 'orders', 'reservations', 'voucher_claims', 'gift_cards', 'campaign_sends', 'waitlist_entries') loop
    v_ids := case k.tbl when 'customers' then array[c.id] when 'orders' then v_orders when 'reservations' then v_res when 'voucher_claims' then v_vc
                        when 'gift_cards' then v_gc when 'campaign_sends' then v_cs else v_wl end;
    update booking.audit_log a
       set old_data = case when a.old_data ?| k.keys then (a.old_data - k.keys) || '{"_pii_removed": true}'::jsonb else a.old_data end,
           new_data = case when a.new_data ?| k.keys then (a.new_data - k.keys) || '{"_pii_removed": true}'::jsonb else a.new_data end
     where a.table_name in (k.tbl, 'booking.' || k.tbl) and a.row_pk = any (select x::text from unnest(v_ids) x)
       and (coalesce(a.old_data ?| k.keys, false) or coalesce(a.new_data ?| k.keys, false));
  end loop;
  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
  values (auth.uid(), booking._jwt_role(), 'customers', c.id::text, 'ANONYMIZE', null, jsonb_build_object('reason', v_reason, 'counts', v_counts));

  return v_plan || jsonb_build_object('applied', true, 'already_anonymized', false, 'scrubbed', v_counts);
end $function$;

-- 7) Hygienia: triggerifunktiot eivät tarvitse PUBLIC EXECUTEa
REVOKE ALL ON FUNCTION booking._day_closing_guard() FROM PUBLIC;
REVOKE ALL ON FUNCTION booking._gc_suspended_guard_trg() FROM PUBLIC;
REVOKE ALL ON FUNCTION booking._refunds_gc_guard_trg() FROM PUBLIC;
REVOKE ALL ON FUNCTION booking._refunds_gc_hold_trg() FROM PUBLIC;
REVOKE ALL ON FUNCTION booking._space_blocks_waitlist_trg() FROM PUBLIC;
REVOKE ALL ON FUNCTION booking._vc_partner_ref_guard_trg() FROM PUBLIC;
REVOKE ALL ON FUNCTION booking.payments_no_zero_paid_trg() FROM PUBLIC;

notify pgrst, 'reload schema';
