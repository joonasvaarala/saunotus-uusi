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
