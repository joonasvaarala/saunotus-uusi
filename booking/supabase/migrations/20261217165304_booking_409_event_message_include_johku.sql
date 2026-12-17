-- booking_409_event_message_include_johku (KOO-43)
-- Tapahtumaviesti osallistujille (booking.admin_event_message_send: esikatselu p_confirm=false ja lähetys p_confirm=true)
-- jätti Johkusta tuodut osallistujat pois kahdesta syystä:
--   1) varaukset liitettiin tapahtumakertaan sisäliitoksella rule_id:n kautta, ja Johku-tapahtumavarauksilla rule_id on tyhjä;
--   2) ehto o.external_source is null rajasi pois Johku-tilaukset, myös ne, joiden varauksella on rule_id
--      (esim. koulutuksiin/retriitteihin tuodut tilaukset).
-- Esimerkki: Naisten jouluinen saunailta 18.12.2026 klo 16 lähti 17.12.2026 vain tilauksille 15100 ja 15169;
--   Johku-tilaukset 13679, 13746 ja 13761 (5 hlö) jäivät ilman.
--
-- Korjaus: vastaanottajat haetaan samalla kerran kohdistuksella kuin osallistujalista ja kapasiteetti
--   (booking._event_rule_res_ids, booking_213): kerran rule_id-varaukset + saman tuotteen Johku-varaukset, joiden
--   rule_id on tyhjä, joita ei ole piilotettu ja joiden alku on ±30 min kerran alusta. external_source-rajausta ei ole.
--   Muut ehdot ennallaan: varaus aktiivinen (confirmed tai voimassa oleva pending-pito) tai completed,
--   yksi viesti / tilaus, kelvollinen sähköposti.
-- Johku-varausten rule_id:tä EI täydennetä: rule_id null on Johku-tuonnin tunnus muualla
--   (esim. _event_rule_res_ids:n Johku-haara, svc_move_reservation: "Johku-tuonti (rule_id NULL)" -hintasääntö),
--   ja rule_id:n päivitys laukaisisi varauksen triggerit (session override, vuosikorttialennus, kalenteri).
-- Ei datamuutoksia, ei hintoja, ei kytkimiä. Migraatio ei lähetä mitään.
set local lock_timeout = '5s';

-- Apufunktio: tapahtuman (tai yhden kerran) vastaanottajatilaukset ja henkilömäärät. Sama joukko esikatselulle ja lähetykselle.
create or replace function booking._event_message_recipient_orders(p_product_id bigint, p_rule_id bigint)
returns table(order_id bigint, persons integer)
language sql stable security definer set search_path = '' as $$
  select x.order_id, sum(x.persons)::int
    from (
      select distinct i.id
        from booking.schedule_rules sr
        cross join lateral booking._event_rule_res_ids(sr.id) i
       where sr.kind = 'event' and sr.product_id = p_product_id
         and (p_rule_id is null or sr.id = p_rule_id)
    ) d
    join booking.reservations x on x.id = d.id
   where booking._res_active(x.status, x.hold_expires_at) or x.status = 'completed'
   group by x.order_id
$$;
revoke all on function booking._event_message_recipient_orders(bigint, bigint) from public, anon, authenticated;
grant execute on function booking._event_message_recipient_orders(bigint, bigint) to service_role;
comment on function booking._event_message_recipient_orders(bigint, bigint) is
  'booking_409 (KOO-43): tapahtumaviestin vastaanottajatilaukset (order_id, persons): kaikki kerran aktiiviset/completed-varaukset lähteestä riippumatta, Johku-varaukset kohdistettuna booking._event_rule_res_ids-funktiolla. p_rule_id null = kaikki kerrat.';

CREATE OR REPLACE FUNCTION booking.admin_event_message_send(p_product_id bigint, p_rule_id bigint, p_subject text, p_body text, p_confirm boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_subject text := regexp_replace(btrim(coalesce(p_subject, '')), '\s+', ' ', 'g');
  v_body text := btrim(coalesce(p_body, ''));
  v_name text; v_name_en text; v_cat text;
  v_start timestamptz; v_end timestamptz;
  v_log bigint; v_queued int := 0; v_skipped int := 0; v_n int := 0; v_bad int := 0;
  rec record; v_loc text; v_when text; v_dedupe text; v_ok boolean; v_status text;
begin
  perform booking._require_permission('messages.edit');
  select p.name, p.name_en, p.category into v_name, v_name_en, v_cat from kb.products p where p.id = p_product_id;
  if v_cat is null or v_cat not in ('event', 'training') then perform booking._err('not_event', 'Tuote ei ole tapahtuma tai koulutus'); end if;
  if char_length(v_subject) < 1 then perform booking._err('no_subject', 'Aihe puuttuu'); end if;
  if char_length(v_subject) > 200 then perform booking._err('subject_long', 'Aihe on liian pitkä'); end if;
  if char_length(v_body) < 1 then perform booking._err('no_body', 'Viesti puuttuu'); end if;
  if char_length(v_body) > 4000 then perform booking._err('body_long', 'Viesti on liian pitkä'); end if;
  if booking._event_message_blocked(v_subject) or booking._event_message_blocked(v_body) then
    perform booking._err('provider_name', 'Viestissä ei saa olla maksuvälittäjän nimeä');
  end if;
  if p_rule_id is not null then
    select (sr.valid_from + sr.start_time) at time zone booking._tz(),
           ((sr.valid_from + sr.start_time) + make_interval(mins => sr.duration_minutes)) at time zone booking._tz()
      into v_start, v_end
      from booking.schedule_rules sr
     where sr.id = p_rule_id and sr.product_id = p_product_id and sr.kind = 'event';
    if v_start is null then perform booking._err('not_found', 'Tapahtumakertaa ei löydy'); end if;
  end if;

  -- booking_409 (KOO-43): vastaanottajat lähteestä riippumatta, Johku-varaukset mukaan
  select count(*) filter (where c.email is not null and booking._valid_email(c.email)),
         count(*) filter (where c.email is null or not booking._valid_email(c.email))
    into v_n, v_bad
    from booking._event_message_recipient_orders(p_product_id, p_rule_id) t
    join booking.orders o on o.id = t.order_id
    left join booking.customers c on c.id = o.customer_id;
  if v_n + v_bad > 500 then perform booking._err('too_many', 'Liian monta vastaanottajaa'); end if;
  if coalesce(p_confirm, false) is not true then
    return jsonb_build_object(
      'ok', true, 'sent', false, 'recipient_count', v_n, 'skipped_count', v_bad,
      'signature', null, 'subject', v_subject,
      'recipients', coalesce((
        select jsonb_agg(jsonb_build_object('name', c.name, 'order_no', o.order_no, 'persons', t.persons) order by c.name, o.id)
          from booking._event_message_recipient_orders(p_product_id, p_rule_id) t
          join booking.orders o on o.id = t.order_id
          left join booking.customers c on c.id = o.customer_id
         where c.email is not null and booking._valid_email(c.email)
      ), '[]'::jsonb));
  end if;
  if v_n < 1 then perform booking._err('no_recipients', 'Ei vastaanottajia'); end if;
  v_skipped := v_bad;

  insert into booking.event_messages(product_id, rule_id, subject, body, recipient_count, queued_count, skipped_count, created_by)
  values (p_product_id, p_rule_id, v_subject, v_body, v_n, 0, v_skipped, auth.uid())
  returning id into v_log;

  for rec in
    select o.id as order_id, coalesce(o.locale, 'fi') as locale, t.persons
      from booking._event_message_recipient_orders(p_product_id, p_rule_id) t
      join booking.orders o on o.id = t.order_id
      left join booking.customers c on c.id = o.customer_id
     where c.email is not null and booking._valid_email(c.email)
  loop
    v_loc := case when rec.locale = 'en' then 'en' else 'fi' end;
    if p_rule_id is null then
      v_when := case when v_loc = 'en' then 'all occurrences' else 'kaikki kerrat' end;
    else
      v_when := to_char(v_start at time zone 'Europe/Helsinki', 'DD.MM.YYYY HH24:MI');
    end if;
    v_dedupe := 'event_message:' || v_log::text || ':' || rec.order_id::text;
    v_ok := booking._enqueue_email('event_message', rec.order_id, null, null, v_dedupe, jsonb_strip_nulls(jsonb_build_object(
      'message_id', v_log, 'subject', v_subject, 'body', v_body,
      'event_name', v_name, 'event_name_en', v_name_en, 'when_text', v_when,
      'starts_at', v_start, 'ends_at', v_end)));
    if coalesce(v_ok, false) then
      select e.status into v_status from booking.email_outbox e where e.dedupe_key = v_dedupe;
      if v_status = 'pending' then v_queued := v_queued + 1; else v_skipped := v_skipped + 1; end if;
    else
      v_skipped := v_skipped + 1;
    end if;
  end loop;
  update booking.event_messages set queued_count = v_queued, skipped_count = v_skipped where id = v_log;
  return jsonb_build_object('ok', true, 'sent', true, 'id', v_log, 'recipient_count', v_n, 'queued_count', v_queued, 'skipped_count', v_skipped, 'signature', null);
end $function$;

comment on function booking.admin_event_message_send(bigint, bigint, text, text, boolean) is
  'Tapahtumaviesti osallistujille. booking_409 (KOO-43): vastaanottajat = kerran kaikki aktiiviset/completed-varaukset lähteestä riippumatta (myös Johku), ks. booking._event_message_recipient_orders.';

-- ============================================================================
-- KOO-43 laajennus (Joonas 17.12.2026 klo 18.53: "johkun varauksille pitää pystyä lähettämään
-- tapahtumaan tai varaukseen liittyviä viestejä"): myös muut hallinnan tapahtuma- ja varausviestit.
-- ============================================================================

-- 2) Koulutusten/retriittien osallistujaviesti (admin_training_message_preview + admin_training_message_send).
--    Kohdistus käytti jo _event_rule_res_ids-funktiota (Johku-varaukset mukana), mutta o.external_source is null
--    rajasi Johku-tilaukset pois. Poistetaan vain tämä rajaus.
CREATE OR REPLACE FUNCTION booking._training_message_recipients(p_rule_id bigint)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(jsonb_agg(to_jsonb(x) order by x.order_id),'[]'::jsonb) from (
    select distinct on (o.id) o.id order_id,o.customer_id,c.name,c.email,
      case when coalesce(d.language,tp.language,o.locale)='en' then 'en' else 'fi' end language
    from booking._event_rule_res_ids(p_rule_id) ids join booking.reservations r on r.id=ids.id
    join booking.orders o on o.id=r.order_id join booking.customers c on c.id=o.customer_id
    left join booking.training_participants tp on tp.order_id=o.id
    left join booking.training_participant_details d on d.reservation_id=r.id
    where (booking._res_active(r.status,r.hold_expires_at) or r.status='completed') and c.anonymized_at is null and booking._valid_email(c.email)
    order by o.id,r.id
  ) x
$function$;
comment on function booking._training_message_recipients(bigint) is
  'Koulutusviestin vastaanottajat. booking_409 (KOO-43): myös Johku-tuodut tilaukset.';

-- 3) Asiakasviesti päivän/aikavälin ja tuotteen perusteella (admin_customer_message_send, esikatselu ja lähetys,
--    sekä admin_customer_message_products). Varauksiin perustuva haara ottaa nyt mukaan Johku-tuodut varaukset
--    (ei piilotettuja). Osto-/maksupäivähaara (lahjakortit ym.) ennallaan: se ei ole varaukseen liittyvä viesti.
CREATE OR REPLACE FUNCTION booking._customer_message_hits(p_from date, p_to date, p_product_ids bigint[])
 RETURNS TABLE(uniq text, order_id bigint, customer_id bigint, email text, cust_name text, locale text, public_token uuid, order_no bigint, hit_kind text, product_id bigint, starts_at timestamp with time zone, ends_at timestamp with time zone, paid_at timestamp with time zone, persons integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce('c:' || o.customer_id::text,
                  nullif('e:' || lower(btrim(coalesce(c.email, ''))), 'e:'),
                  'o:' || o.id::text),
         o.id, o.customer_id, c.email, c.name, coalesce(o.locale, 'fi'), o.public_token, o.order_no,
         'reservation'::text, r.product_id, r.starts_at, r.ends_at, null::timestamptz, r.persons
    from booking.reservations r
    join booking.orders o on o.id = r.order_id
    left join booking.customers c on c.id = o.customer_id
   where (p_product_ids is null or r.product_id = any (p_product_ids))
     and (r.starts_at at time zone 'Europe/Helsinki')::date between p_from and p_to
     and (booking._res_active(r.status, r.hold_expires_at) or r.status = 'completed')
     and (o.external_source is null or r.hidden_at is null)  -- booking_409 (KOO-43): Johku-varaukset mukaan
     and (c.id is null or c.anonymized_at is null)
  union all
  select coalesce('c:' || o.customer_id::text,
                  nullif('e:' || lower(btrim(coalesce(c.email, ''))), 'e:'),
                  'o:' || o.id::text),
         o.id, o.customer_id, c.email, c.name, coalesce(o.locale, 'fi'), o.public_token, o.order_no,
         'purchase'::text, oi.product_id, null::timestamptz, null::timestamptz, pay.paid_at, null::integer
    from booking.order_items oi
    join booking.orders o on o.id = oi.order_id
    join booking.payments pay on pay.order_id = o.id
     and pay.status in ('paid', 'partially_refunded')
     and pay.paid_at is not null
     and pay.external_source is null
     and (pay.paid_at at time zone 'Europe/Helsinki')::date between p_from and p_to
    left join booking.customers c on c.id = o.customer_id
   where (p_product_ids is null or oi.product_id = any (p_product_ids))
     and o.external_source is null
     and o.cancelled_at is null
     and (c.id is null or c.anonymized_at is null)
$function$;

-- 4) Yksittäisen tilauksen vahvistuksen uudelleenlähetys hallinnasta (admin_resend_confirmation).
--    Poistetaan esto "Ulkoisen tilauksen vahvistusta ei lähetetä täältä". Muut ehdot ennallaan.
--    Hallinnan käyttöliittymä piilottaa toiminnon Johku-tilauksilta (order-resend-logic.js) – korjataan samassa PR:ssä.
CREATE OR REPLACE FUNCTION booking.admin_resend_confirmation(p_order_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  o booking.orders; v_email text; v_last timestamptz; v_dedupe text; v_id bigint; v_status text; v_mode text;
begin
  perform booking._require_permission('bookings.manage');
  select * into o from booking.orders where id = p_order_id for update;
  if not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  -- booking_409 (KOO-43): myös Johku-tuodun tilauksen vahvistuksen voi lähettää uudelleen.
  if o.status not in ('confirmed', 'completed') then perform booking._err('order_not_confirmed', 'Vahvistuksen voi lähettää vain vahvistetulle tilaukselle'); end if;
  if booking._vc_partner_order(o.id) then perform booking._err('partner_order', 'Kumppanikoodin tilaukselle lähtee oma vastaanottoviesti'); end if;
  select c.email into v_email from booking.customers c where c.id = o.customer_id;
  if v_email is null or not booking._valid_email(v_email) then
    return jsonb_build_object('ok', true, 'email_queued', false, 'reason', 'no_email');
  end if;
  select max(e.created_at) into v_last from booking.email_outbox e
   where e.order_id = o.id and e.kind = 'order_confirmation' and e.dedupe_key like 'order_confirmation:%:resend:%';
  if v_last is not null and v_last > now() - interval '2 minutes' then
    perform booking._err('resend_too_soon', 'Vahvistus lähetettiin juuri. Odota pari minuuttia.');
  end if;
  v_dedupe := 'order_confirmation:' || o.id || ':resend:' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISSUS');
  perform booking._enqueue_email('order_confirmation', o.id, null, null, v_dedupe);
  select e.id, e.status into v_id, v_status from booking.email_outbox e where e.dedupe_key = v_dedupe;
  if v_id is null then
    return jsonb_build_object('ok', true, 'email_queued', false, 'reason', 'not_queued');
  end if;
  select ic.mode into v_mode from booking.integration_config ic where ic.key = 'resend';
  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, new_data)
  values (auth.uid(), booking._jwt_role(), 'orders', o.id::text, 'RESEND_CONFIRMATION',
          jsonb_build_object('outbox_id', v_id, 'kind', 'order_confirmation', 'status', v_status));
  return jsonb_build_object('ok', true, 'email_queued', v_status in ('pending', 'sending', 'sent'), 'status', v_status, 'mode', coalesce(v_mode, 'off'), 'outbox_id', v_id);
end $function$;
comment on function booking.admin_resend_confirmation(bigint) is
  'booking_365: henkilökunta jonottaa tilausvahvistuksen uudelleen (email_outbox, order_confirmation). Lähetys noudattaa integration_config.resend.mode. Audit RESEND_CONFIRMATION. booking_409 (KOO-43): myös Johku-tuodut tilaukset.';

-- Ei muuteta: messages_dispatch (automaattiset ajastetut tuoteviestit; ajastetut viestit ovat nyt pois päältä),
-- svc_resend_order_email (bottien svc-toiminto, ei hallinnan), kuitit, laskut, maksumuistutukset.

-- 5) Koulutukset-yhteenveto (admin_training_overview): "ilman sähköpostia" -laskuri ohitti Johku-tilaukset, koska ne eivät
--    aiemmin olleet vastaanottajia. Nyt Johku-tilaukset ovat vastaanottajia, joten laskuri sisältää myös ne. Muuten ennallaan.
CREATE OR REPLACE FUNCTION booking.admin_training_overview(p_include_past boolean DEFAULT false, p_rule_id bigint DEFAULT NULL::bigint, p_group text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_today date := (now() at time zone booking._tz())::date;
  v_rows jsonb := '[]'::jsonb; v_orders jsonb := '[]'::jsonb; v_t jsonb;
  rr record; v_people jsonb; v_rec jsonb; v_json jsonb; v_end timestamptz; v_ag record; v_noemail int; v_sold int; v_fill int;
begin
  perform booking._require_staff();
  if p_rule_id is not null then perform booking._training_work_rule(p_rule_id); end if;
  if p_group is not null and p_group not in ('training', 'trip') then perform booking._err('invalid_param', 'Tuntematon ryhmä'); end if;
  for rr in
    select r.id, r.product_id, r.max_persons, (r.valid_from + r.start_time) at time zone booking._tz() starts_at, coalesce(g.group_kind, 'training') group_kind
      from booking.schedule_rules r
      join kb.products p on p.id = r.product_id and p.category = 'training'
      left join booking.training_product_groups g on g.product_id = p.id
     where r.kind = 'event'
       and (p_rule_id is null or r.id = p_rule_id)
       and (p_group is null or coalesce(g.group_kind, 'training') = p_group)
       and (p_rule_id is not null or (r.training_segment_only is not true and r.cancelled_at is null))
     order by (r.valid_from + r.start_time), r.id
  loop
    v_end := greatest(upper(booking._training_rule_range(rr.id)),
      (select max(upper(booking._training_rule_range(s.rule_id))) from booking._training_segments_of(rr.id) s));
    if p_rule_id is null and not coalesce(p_include_past, false)
       and coalesce((v_end at time zone booking._tz())::date, v_today) < v_today then
      continue;
    end if;
    v_people := booking.admin_training_people(rr.id);
    v_rec := booking._training_message_recipients(rr.id);
    v_json := booking._event_rule_json(rr.id);
    v_sold := (v_json->>'sold_persons')::int;
    select count(*)::int participants, coalesce(sum(u.persons), 0)::int persons,
           coalesce(sum(u.paid_actual), 0) paid_total, coalesce(sum(u.due_actual), 0) due_total,
           (count(*) filter (where u.due_actual > 0.004))::int open_orders,
           (count(*) filter (where u.ext))::int external_orders,
           coalesce(sum(u.due_actual) filter (where u.ext), 0) due_external,
           (count(*) filter (where u.order_id not in (select e.order_id from jsonb_to_recordset(v_rec) as e(order_id bigint))))::int no_email  -- booking_409 (KOO-43): myös Johku-tilaukset
      into v_ag
      from (select distinct on (d.order_id) d.order_id, d.persons, d.paid_actual, d.due_actual, (oo.external_source is not null) ext
              from jsonb_to_recordset(v_people) as d(order_id bigint, persons int, paid_actual numeric, due_actual numeric)
              join booking.orders oo on oo.id = d.order_id
             order by d.order_id) u;
    v_noemail := v_ag.no_email;
    v_fill := case when coalesce(rr.max_persons, 0) > 0 then least(round(100.0 * v_sold / rr.max_persons)::int, 999) end;
    v_rows := v_rows || jsonb_build_array(jsonb_build_object(
      'rule_id', rr.id, 'product_id', rr.product_id, 'group_kind', rr.group_kind,
      'starts_at', rr.starts_at, 'session_ends_at', v_end,
      'max_persons', rr.max_persons, 'sold_persons', v_sold, 'seats_remaining', booking._training_option_seats_left(rr.id),
      'fill_percent', v_fill, 'participants', v_ag.participants, 'persons', v_ag.persons,
      'paid_total', v_ag.paid_total, 'due_total', v_ag.due_total, 'open_orders', v_ag.open_orders,
      'external_orders', v_ag.external_orders, 'due_external', v_ag.due_external,
      'email_recipients', jsonb_array_length(v_rec), 'no_email_orders', v_noemail,
      'waitlist_count', (v_json->>'waitlist_count')::int));
    v_orders := v_orders || coalesce((select jsonb_agg(jsonb_build_object('o', d.order_id, 'p', d.paid_actual, 'd', d.due_actual, 'x', oo.external_source is not null,
        'e', d.order_id in (select e.order_id from jsonb_to_recordset(v_rec) as e(order_id bigint))))
      from jsonb_to_recordset(v_people) as d(order_id bigint, paid_actual numeric, due_actual numeric)
      join booking.orders oo on oo.id = d.order_id), '[]'::jsonb);
  end loop;
  -- Yhteenveto: jokainen tilaus kerran koko listan yli
  select jsonb_build_object(
    'participants', count(*), 'paid_total', coalesce(sum((q.x->>'p')::numeric), 0), 'due_total', coalesce(sum((q.x->>'d')::numeric), 0),
    'open_orders', count(*) filter (where (q.x->>'d')::numeric > 0.004),
    'external_orders', count(*) filter (where (q.x->>'x')::boolean),
    'due_external', coalesce(sum((q.x->>'d')::numeric) filter (where (q.x->>'x')::boolean), 0),
    'no_email_orders', count(*) filter (where not (q.x->>'e')::boolean))  -- booking_409 (KOO-43)
    into v_t
    from (select distinct on (x->>'o') x from jsonb_array_elements(v_orders) x order by x->>'o') q;
  select v_t || jsonb_build_object(
    'rules', jsonb_array_length(v_rows),
    'sold_persons', coalesce(sum((x->>'sold_persons')::int), 0),
    'capped_sold', coalesce(sum((x->>'sold_persons')::int) filter (where coalesce((x->>'max_persons')::int, 0) > 0), 0),
    'capped_max', coalesce(sum((x->>'max_persons')::int) filter (where coalesce((x->>'max_persons')::int, 0) > 0), 0))
    into v_t from jsonb_array_elements(v_rows) x;
  return jsonb_build_object('ok', true, 'today', v_today, 'include_past', coalesce(p_include_past, false),
    'rows', v_rows, 'totals', v_t || jsonb_build_object('fill_percent',
      case when (v_t->>'capped_max')::int > 0 then least(round(100.0 * (v_t->>'capped_sold')::int / (v_t->>'capped_max')::int)::int, 999) end));
end $function$
;

