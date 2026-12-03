-- booking_373: Päivän tilitys ja johdon raportit (HALL-TALOUS-02, UX-vaihe 3 / osa 13), 4.12.2026.
-- Uusi taulu day_closings, kuusi uutta funktiota, kaksi uutta asetusriviä (molemmat POIS PÄÄLTÄ). Ei muutoksia olemassa oleviin funktioihin,
-- tauluihin, rooleihin, maksuihin, kuitteihin tai Procountor-asetuksiin. EI lähetä mitään (ei email_outbox, ei _enqueue_email, ei ulkoisia kutsuja).
--   * booking.day_closings: yksi aktiivinen sulkeminen per päivä (osittainen yksilöivä indeksi). Rivi on muuttumaton: vain "avaa uudelleen" -kentät
--     (reopened_*) voi täyttää kerran, poisto estetty. Sulkeminen tallentaa päivän luvut kuvana (snapshot); myöhemmät kuitit näkyvät "muuttunut sulkemisen jälkeen" -merkintänä.
--   * booking._day_closing_live(date): päivän luvut SAMASTA _report_json-laskennasta kuin Talous › Raportit (maksutavat, brutto, hyvitykset, ALV), korttimyynti (sumup + card_terminal)
--     ja SumUp-tilityksen ehdotus (settlement_items, provider = 'sumup', kohdistettu päivän maksuihin/hyvityksiin).
--   * booking.admin_day_closing_get(date) (reports.daily tai reports.view): päivän luvut + sulkemisen tila.
--   * booking.admin_day_closing_close(date, sumup_batch, explanation) (reports.daily/view + payments.manage): sulkee päivän. Erotus = SumUp-erä − korttimyynti järjestelmässä.
--       Selitys vaaditaan, kun erotus ≠ 0 tai erä puuttuu ja korttimyyntiä on. Ei kirjaa maksuja eikä muuta raportteja. Audit: DAY_CLOSED.
--   * booking.admin_day_closing_reopen(date, reason) (reports.view): avaa päivän uudelleen (sulkemisrivi säilyy historiana). Audit: DAY_REOPENED.
--   * booking.admin_day_closing_list(from, to) (reports.daily/view): suljetut päivät + päivät, joilla on kuitteja mutta ei sulkemista (enintään 93 pv).
--   * booking._mgmt_block(from, to) + booking._mgmt_report(from, to) + booking.admin_management_report(from, to) (reports.view, enintään 92 pv):
--       täyttöaste (_capacity_range_core), myynti tuotteittain ja lisämyynnin osuus (_report_json by_product / by_category), uudet ja palaavat asiakkaat,
--       vertailu edellisen vuoden samaan jaksoon. Johku-myynti omana rivinään (ei kirjanpitoon), kuten raporteissa.
--   * booking.svc_weekly_report_digest(week_start) (vain service_role): viikkoraportin sisältö. Kytkin reports.weekly_email_enabled on false → palauttaa vain {enabled:false}.
--       Tämä funktio EI lähetä sähköpostia eikä kirjoita mihinkään; lähettäjää (Edge Function / ajastus) ei ole rakennettu.
-- Rollback: rollbacks/20261203234500_booking_373_ROLLBACK.sql

-- 0) Asetukset (pois päältä). Vastaanottajia ei ole annettu.
insert into booking.settings(key, value, description) values
  ('reports.weekly_email_enabled', 'false'::jsonb, 'booking_373: viikkoraportin sähköposti. Pois päältä; lähettäjää ei ole rakennettu.'),
  ('reports.weekly_email_recipients', '[]'::jsonb, 'booking_373: viikkoraportin vastaanottajat (sähköpostiosoitteet). Tyhjä, kunnes omistaja päättää.')
on conflict (key) do nothing;

-- 1) Taulu
create table booking.day_closings (
  id bigint generated always as identity primary key,
  closing_date date not null,
  net_total numeric(12,2) not null,
  card_system numeric(12,2) not null,
  sumup_batch numeric(12,2),
  difference numeric(12,2),
  explanation text check (explanation is null or char_length(explanation) <= 1000),
  snapshot jsonb not null,
  closed_by uuid,
  closed_by_name text,
  closed_at timestamptz not null default now(),
  reopened_at timestamptz,
  reopened_by uuid,
  reopened_by_name text,
  reopen_reason text check (reopen_reason is null or char_length(reopen_reason) <= 500),
  constraint day_closings_reopen_chk check ((reopened_at is null) = (reopen_reason is null))
);
create unique index day_closings_active_day_key on booking.day_closings (closing_date) where reopened_at is null;
create index day_closings_date_idx on booking.day_closings (closing_date);
alter table booking.day_closings enable row level security;
revoke all on booking.day_closings from public, anon, authenticated;
comment on table booking.day_closings is 'booking_373: päivän tilitys. Yksi aktiivinen rivi per päivä; muuttumaton paitsi uudelleenavaus (reopened_*). Luku ja kirjoitus vain admin_day_closing_*-funktioilla.';

create function booking._day_closing_guard() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then raise exception 'day_closings: rivejä ei poisteta' using errcode = 'BK001', detail = 'day_closing_immutable'; end if;
  if old.reopened_at is not null
     or (to_jsonb(new) - 'reopened_at' - 'reopened_by' - 'reopened_by_name' - 'reopen_reason')
        is distinct from (to_jsonb(old) - 'reopened_at' - 'reopened_by' - 'reopened_by_name' - 'reopen_reason') then
    raise exception 'day_closings: sulkemisrivi on muuttumaton' using errcode = 'BK001', detail = 'day_closing_immutable';
  end if;
  return new;
end $$;
create trigger day_closings_guard before update or delete on booking.day_closings for each row execute function booking._day_closing_guard();

-- 2) Päivän luvut (sama laskenta kuin raporteissa)
create function booking._day_closing_live(p_date date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v jsonb; v_methods jsonb; v_card numeric; v_sug jsonb; v_pending int;
begin
  v := booking._report_json(p_date, p_date, false, false);
  select coalesce(jsonb_agg(jsonb_build_object(
           'method', m ->> 'method', 'label', m ->> 'label', 'payments', coalesce((m ->> 'payments')::int, 0),
           'gross', round(coalesce((m ->> 'gross')::numeric, 0), 2), 'refunds', round(coalesce((m ->> 'refunds')::numeric, 0), 2),
           'net', round(coalesce((m ->> 'gross')::numeric, 0) + coalesce((m ->> 'refunds')::numeric, 0), 2),
           'is_card', (m ->> 'method') in ('sumup', 'card_terminal'), 'is_money', (m ->> 'method') is distinct from 'gift_card')
           order by m ->> 'method'), '[]'::jsonb)
    into v_methods from jsonb_array_elements(coalesce(v -> 'by_method', '[]'::jsonb)) m;
  select coalesce(sum((x ->> 'net')::numeric) filter (where (x ->> 'is_card')::boolean), 0) into v_card from jsonb_array_elements(v_methods) x;
  -- SumUp-tilityksen ehdotus: tuodut tilityserät (provider sumup), rivit kohdistettu tämän päivän maksuihin ja hyvityksiin
  select jsonb_build_object('gross', coalesce(round(sum(x.gross), 2), 0), 'items', count(*)::int,
           'batches', coalesce(jsonb_agg(distinct x.batch_ref), '[]'::jsonb))
    into v_sug
    from (select si.gross, s.batch_ref
            from booking.settlement_items si
            join booking.settlements s on s.id = si.settlement_id and s.provider = 'sumup'
            left join booking.payments p on p.id = si.payment_id
            left join booking.refunds r on r.id = si.refund_id
           where si.match_status = 'matched'
             and ((si.kind = 'payment' and (p.paid_at at time zone 'Europe/Helsinki')::date = p_date)
               or (si.kind = 'refund' and (coalesce(r.done_at, r.created_at) at time zone 'Europe/Helsinki')::date = p_date))) x;
  select count(*)::int into v_pending
    from booking.payments p
   where p.status in ('paid', 'partially_refunded', 'refunded') and p.amount > 0
     and (p.paid_at at time zone 'Europe/Helsinki')::date = p_date
     and (p.provider = 'sumup' or p.method in ('sumup', 'card_terminal'))
     and not booking._acct_excluded(p.order_id, p.id)
     and not exists (select 1 from booking.settlement_items si join booking.settlements s on s.id = si.settlement_id and s.provider = 'sumup' where si.payment_id = p.id);
  return jsonb_build_object(
    'date', p_date,
    'by_method', v_methods,
    'totals', jsonb_build_object(
      'receipts', coalesce((v #>> '{totals,receipts}')::int, 0), 'refund_receipts', coalesce((v #>> '{totals,refund_receipts}')::int, 0),
      'gross', coalesce((v #>> '{totals,gross}')::numeric, 0), 'refunds', coalesce((v #>> '{totals,refunds_gross}')::numeric, 0),
      'net', coalesce((v #>> '{totals,net_after_refunds}')::numeric, 0), 'vat', coalesce((v #>> '{totals,vat_after_refunds}')::numeric, 0)),
    'money_received', coalesce((v #>> '{reconciliation,money_received}')::numeric, 0),
    'gift_card_redemptions', coalesce((v #>> '{reconciliation,gift_card_redemptions}')::numeric, 0),
    'gift_card_sales', coalesce((v #>> '{reconciliation,gift_card_sales}')::numeric, 0),
    'invoiced', coalesce((v #>> '{reconciliation,invoiced}')::numeric, 0),
    'methods_difference', coalesce((v #>> '{reconciliation,methods_difference}')::numeric, 0),
    'card_system', round(v_card, 2),
    'sumup_suggestion', v_sug || jsonb_build_object('payments_without_settlement', v_pending));
end $$;
revoke all on function booking._day_closing_live(date) from public, anon, authenticated;

create function booking._day_closing_row_json(r booking.day_closings) returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object('id', r.id, 'date', r.closing_date, 'closed_at', r.closed_at, 'closed_by_name', r.closed_by_name,
    'net_total', r.net_total, 'card_system', r.card_system, 'sumup_batch', r.sumup_batch, 'difference', r.difference, 'explanation', r.explanation,
    'reopened_at', r.reopened_at, 'reopened_by_name', r.reopened_by_name, 'reopen_reason', r.reopen_reason)
$$;
revoke all on function booking._day_closing_row_json(booking.day_closings) from public, anon, authenticated;

-- 3) Päivän tilitys: luku
create function booking.admin_day_closing_get(p_date date default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_today date := (now() at time zone 'Europe/Helsinki')::date; v_d date := coalesce(p_date, v_today);
  v_live jsonb; r booking.day_closings; v_hist jsonb; v_closing jsonb := null; v_changed boolean := false; v_snap jsonb;
begin
  perform booking._report_check(false);
  if v_d > v_today or v_d < date '2020-01-01' then perform booking._err('invalid_date', 'Päivä ei kelpaa'); end if;
  v_live := booking._day_closing_live(v_d);
  select * into r from booking.day_closings where closing_date = v_d and reopened_at is null;
  if found then
    v_snap := r.snapshot;
    v_changed := (v_snap #>> '{totals,net}')::numeric is distinct from (v_live #>> '{totals,net}')::numeric
              or (v_snap #>> '{totals,receipts}')::int is distinct from (v_live #>> '{totals,receipts}')::int
              or (v_snap #>> '{totals,refund_receipts}')::int is distinct from (v_live #>> '{totals,refund_receipts}')::int
              or (v_snap ->> 'card_system')::numeric is distinct from (v_live ->> 'card_system')::numeric;
    v_closing := booking._day_closing_row_json(r) || jsonb_build_object('snapshot', v_snap, 'changed_since_close', v_changed);
  end if;
  select coalesce(jsonb_agg(booking._day_closing_row_json(h) order by h.closed_at desc), '[]'::jsonb) into v_hist
    from booking.day_closings h where h.closing_date = v_d and h.reopened_at is not null;
  return jsonb_build_object('ok', true, 'date', v_d, 'today', v_today, 'closed', v_closing is not null, 'live', v_live, 'closing', v_closing, 'history', v_hist,
    'can_close', coalesce(booking.has_permission('payments.manage'), false) and v_closing is null,
    'can_reopen', coalesce(booking.has_permission('reports.view'), false) and v_closing is not null);
end $$;
revoke all on function booking.admin_day_closing_get(date) from public, anon;
grant execute on function booking.admin_day_closing_get(date) to authenticated, service_role;
comment on function booking.admin_day_closing_get(date) is 'booking_373: Päivän tilitys. Päivän luvut raporttien laskennasta + sulkemisen tila. Vain luku.';

-- 4) Päivän tilitys: sulje
create function booking.admin_day_closing_close(p_date date, p_sumup_batch numeric default null, p_explanation text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_today date := (now() at time zone 'Europe/Helsinki')::date; v_live jsonb; v_card numeric; v_diff numeric; v_expl text := nullif(btrim(coalesce(p_explanation, '')), '');
  v_name text; v_id bigint; v_batch numeric := case when p_sumup_batch is null then null else round(p_sumup_batch, 2) end;
begin
  perform booking._report_check(false);
  perform booking._require_permission('payments.manage');
  if p_date is null or p_date > v_today or p_date < date '2020-01-01' then perform booking._err('invalid_date', 'Päivä ei kelpaa'); end if;
  if v_batch is not null and abs(v_batch) > 1000000 then perform booking._err('invalid_amount', 'SumUp-erän summa ei kelpaa'); end if;
  if v_expl is not null and char_length(v_expl) > 1000 then perform booking._err('explanation_too_long', 'Selitys on liian pitkä (enintään 1000 merkkiä)'); end if;
  perform pg_advisory_xact_lock(hashtext('booking.day_closing'), (p_date - date '2000-01-01'));
  if exists (select 1 from booking.day_closings where closing_date = p_date and reopened_at is null) then
    perform booking._err('day_already_closed', 'Päivä on jo suljettu');
  end if;
  v_live := booking._day_closing_live(p_date);
  v_card := (v_live ->> 'card_system')::numeric;
  v_diff := case when v_batch is null then null else round(v_batch - v_card, 2) end;
  if v_batch is null and abs(v_card) >= 0.005 and v_expl is null then
    perform booking._err('explanation_required', 'SumUp-erä puuttuu: kirjoita selitys tai syötä erän summa');
  end if;
  if v_diff is not null and abs(v_diff) >= 0.005 and v_expl is null then
    perform booking._err('explanation_required', 'Erotus ei ole nolla: kirjoita selitys');
  end if;
  select s.name into v_name from booking.staff s where s.user_id = auth.uid();
  insert into booking.day_closings(closing_date, net_total, card_system, sumup_batch, difference, explanation, snapshot, closed_by, closed_by_name)
  values (p_date, (v_live #>> '{totals,net}')::numeric, v_card, v_batch, v_diff, v_expl, v_live, auth.uid(), v_name)
  returning id into v_id;
  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, new_data)
  values (auth.uid(), booking._jwt_role(), 'day_closings', v_id::text, 'DAY_CLOSED',
          jsonb_build_object('date', p_date, 'net_total', (v_live #>> '{totals,net}')::numeric, 'card_system', v_card, 'sumup_batch', v_batch, 'difference', v_diff));
  return booking.admin_day_closing_get(p_date);
end $$;
revoke all on function booking.admin_day_closing_close(date, numeric, text) from public, anon;
grant execute on function booking.admin_day_closing_close(date, numeric, text) to authenticated, service_role;
comment on function booking.admin_day_closing_close(date, numeric, text) is 'booking_373: sulkee päivän (kuva luvuista, SumUp-erä, erotus, selitys). Ei kirjaa maksuja, ei muuta raportteja.';

-- 5) Päivän tilitys: avaa uudelleen
create function booking.admin_day_closing_reopen(p_date date, p_reason text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_reason text := nullif(btrim(coalesce(p_reason, '')), ''); v_name text; r booking.day_closings;
begin
  perform booking._require_permission('reports.view');
  if p_date is null then perform booking._err('invalid_date', 'Päivä ei kelpaa'); end if;
  if v_reason is null or char_length(v_reason) < 3 then perform booking._err('reason_required', 'Kirjoita syy uudelleenavaamiselle'); end if;
  if char_length(v_reason) > 500 then perform booking._err('reason_too_long', 'Syy on liian pitkä (enintään 500 merkkiä)'); end if;
  perform pg_advisory_xact_lock(hashtext('booking.day_closing'), (p_date - date '2000-01-01'));
  select * into r from booking.day_closings where closing_date = p_date and reopened_at is null for update;
  if not found then perform booking._err('not_closed', 'Päivää ei ole suljettu'); end if;
  select s.name into v_name from booking.staff s where s.user_id = auth.uid();
  update booking.day_closings set reopened_at = now(), reopened_by = auth.uid(), reopened_by_name = v_name, reopen_reason = v_reason where id = r.id;
  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, new_data)
  values (auth.uid(), booking._jwt_role(), 'day_closings', r.id::text, 'DAY_REOPENED', jsonb_build_object('date', p_date, 'reason', v_reason));
  return booking.admin_day_closing_get(p_date);
end $$;
revoke all on function booking.admin_day_closing_reopen(date, text) from public, anon;
grant execute on function booking.admin_day_closing_reopen(date, text) to authenticated, service_role;
comment on function booking.admin_day_closing_reopen(date, text) is 'booking_373: avaa suljetun päivän uudelleen (reports.view). Sulkemisrivi säilyy historiana.';

-- 6) Päivän tilitys: lista
create function booking.admin_day_closing_list(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform booking._report_check(false);
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 92 then perform booking._err('invalid_date', 'Aikaväli ei kelpaa (enintään 93 päivää)'); end if;
  return jsonb_build_object('ok', true, 'from', p_from, 'to', p_to,
    'closed', coalesce((select jsonb_agg(booking._day_closing_row_json(c) order by c.closing_date desc) from booking.day_closings c
                         where c.closing_date between p_from and p_to and c.reopened_at is null), '[]'::jsonb),
    'open_days', coalesce((select jsonb_agg(jsonb_build_object('date', d.day, 'receipts', d.n) order by d.day desc)
                             from (select (r.issued_at at time zone 'Europe/Helsinki')::date as day, count(*)::int as n
                                     from booking.receipts r
                                    where (r.issued_at at time zone 'Europe/Helsinki')::date between p_from and p_to
                                      and not booking._acct_excluded(r.order_id, r.payment_id)
                                      and coalesce(r.snapshot -> 'payment' ->> 'method', '') is distinct from 'invoice'
                                      and coalesce((r.snapshot ->> 'informational')::boolean, false) = false
                                    group by 1) d
                            where not exists (select 1 from booking.day_closings c where c.closing_date = d.day and c.reopened_at is null)), '[]'::jsonb));
end $$;
revoke all on function booking.admin_day_closing_list(date, date) from public, anon;
grant execute on function booking.admin_day_closing_list(date, date) to authenticated, service_role;
comment on function booking.admin_day_closing_list(date, date) is 'booking_373: suljetut päivät ja päivät, joilla on kuitteja mutta ei sulkemista. Vain luku.';

-- 7) Johdon raportti: yksi jakso
create function booking._mgmt_block(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v jsonb; v_core jsonb; v_cap int; v_booked int; v_sess int; v_addon numeric; v_addon_qty numeric; v_prod numeric; v_products jsonb; v_cust jsonb; v_johku jsonb; v_net numeric;
begin
  v := booking._report_json(p_from, p_to, false, false);
  v_net := coalesce((v #>> '{totals,net_after_refunds}')::numeric, 0);
  v_johku := coalesce(v #> '{statistics,johku}', '{}'::jsonb);
  -- täyttöaste: sama laskenta kuin kalenterin kapasiteettinäkymässä
  v_core := booking._capacity_range_core(p_from, p_to);
  select coalesce(sum((d ->> 'capacity')::int), 0), coalesce(sum((d ->> 'booked')::int), 0), coalesce(sum((d ->> 'sessions')::int), 0)
    into v_cap, v_booked, v_sess from jsonb_array_elements(v_core) d;
  -- myynti tuotteittain (kuitit − hyvityskuitit; lahjakortit eivät ole tuotemyyntiä)
  select coalesce(sum(x.g), 0), coalesce(jsonb_agg(jsonb_build_object('product', x.product, 'quantity', x.q, 'gross', round(x.g, 2), 'net', round(x.n, 2)) order by x.g desc, x.product), '[]'::jsonb)
    into v_prod, v_products
    from (select u.product, sum(u.q) q, sum(u.g) g, sum(u.n) n
            from (select p ->> 'product' product, (p ->> 'quantity')::numeric q, (p ->> 'gross')::numeric g, (p ->> 'net')::numeric n from jsonb_array_elements(coalesce(v -> 'by_product', '[]'::jsonb)) p
                  union all
                  select r ->> 'product', -abs((r ->> 'quantity')::numeric), -abs((r ->> 'gross')::numeric), -abs((r ->> 'net')::numeric) from jsonb_array_elements(coalesce(v -> 'refunds_by_product', '[]'::jsonb)) r) u
           group by u.product having abs(sum(u.g)) >= 0.005 or sum(u.q) <> 0) x;
  -- lisämyynti: kuittirivit, joiden luokka on addon (kuittien lisäpalvelurivit)
  select coalesce(sum((c ->> 'gross')::numeric), 0), coalesce(sum((c ->> 'quantity')::numeric), 0)
    into v_addon, v_addon_qty from jsonb_array_elements(coalesce(v -> 'by_category', '[]'::jsonb)) c where c ->> 'category' = 'addon';
  -- asiakkaat: asiakas on "uusi", jos hänen ensimmäinen maksunsa (kauppa tai Johku) osuu jaksoon, muuten palaava. Yhdistetyt asiakkaat (merged_into) lasketaan yhtenä.
  with ev as (
    select coalesce(c.merged_into, c.id) cid, p.paid_at ts
      from booking.payments p join booking.orders o on o.id = p.order_id join booking.customers c on c.id = o.customer_id
     where p.status in ('paid', 'partially_refunded', 'refunded') and p.amount > 0 and p.paid_at is not null
    union all
    select coalesce(c.merged_into, c.id), booking._try_ts(o.external_meta -> 'johku' ->> 'paid_at')
      from booking.orders o join booking.customers c on c.id = o.customer_id
     where (o.external_source = 'johku' or o.johku_order_no is not null or o.source_channel = 'johku_import')
       and o.payment_status in ('paid', 'partially_refunded', 'refunded') and booking._try_ts(o.external_meta -> 'johku' ->> 'paid_at') is not null
  ), first_ev as (select cid, min(ts) first_ts from ev group by cid),
  inp as (select distinct cid from ev where (ts at time zone 'Europe/Helsinki')::date between p_from and p_to)
  select jsonb_build_object('total', count(*)::int,
           'new', count(*) filter (where (f.first_ts at time zone 'Europe/Helsinki')::date >= p_from)::int,
           'returning', count(*) filter (where (f.first_ts at time zone 'Europe/Helsinki')::date < p_from)::int)
    into v_cust from inp join first_ev f on f.cid = inp.cid;
  v_cust := v_cust || jsonb_build_object('orders_without_customer', (
    select count(distinct p.order_id)::int from booking.payments p join booking.orders o on o.id = p.order_id
     where o.customer_id is null and p.status in ('paid', 'partially_refunded', 'refunded') and p.amount > 0
       and (p.paid_at at time zone 'Europe/Helsinki')::date between p_from and p_to));
  return jsonb_build_object(
    'period', jsonb_build_object('from', p_from, 'to', p_to),
    'shop', jsonb_build_object('receipts', coalesce((v #>> '{totals,receipts}')::int, 0), 'refund_receipts', coalesce((v #>> '{totals,refund_receipts}')::int, 0),
              'gross', coalesce((v #>> '{totals,gross}')::numeric, 0), 'refunds', coalesce((v #>> '{totals,refunds_gross}')::numeric, 0), 'net', v_net,
              'vat', coalesce((v #>> '{totals,vat_after_refunds}')::numeric, 0), 'net_ex_vat', coalesce((v #>> '{totals,net_ex_vat_after_refunds}')::numeric, 0)),
    'johku', jsonb_build_object('orders', coalesce((v_johku ->> 'orders')::int, 0), 'gross', coalesce((v_johku ->> 'gross')::numeric, 0)),
    'combined_gross', round(v_net + coalesce((v_johku ->> 'gross')::numeric, 0), 2),
    'occupancy', jsonb_build_object('sessions', v_sess, 'capacity', v_cap, 'booked', v_booked,
                   'fill_pct', case when v_cap > 0 then least(100, round(100.0 * v_booked / v_cap))::int end),
    'upsell', jsonb_build_object('addon_gross', round(v_addon, 2), 'addon_quantity', v_addon_qty, 'product_gross', round(v_prod, 2),
                'share_pct', case when v_prod > 0 then round(100.0 * v_addon / v_prod, 1) end),
    'customers', v_cust,
    'products_total_gross', round(v_prod, 2),
    'products', v_products);
end $$;
revoke all on function booking._mgmt_block(date, date) from public, anon, authenticated;

create function booking._mgmt_report(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_cur jsonb := booking._mgmt_block(p_from, p_to);
  v_pf date := (p_from - interval '1 year')::date; v_pt date := (p_to - interval '1 year')::date;
  v_prev jsonb := booking._mgmt_block((p_from - interval '1 year')::date, (p_to - interval '1 year')::date);
  v_cmp jsonb := '{}'::jsonb; k record;
begin
  for k in
    select * from (values
      ('shop_net', '{shop,net}'::text[]), ('johku_gross', '{johku,gross}'), ('combined_gross', '{combined_gross}'), ('receipts', '{shop,receipts}'),
      ('fill_pct', '{occupancy,fill_pct}'), ('booked', '{occupancy,booked}'), ('upsell_share_pct', '{upsell,share_pct}'), ('upsell_gross', '{upsell,addon_gross}'),
      ('customers_total', '{customers,total}'), ('customers_new', '{customers,new}'), ('customers_returning', '{customers,returning}')) as t(name, path)
  loop
    v_cmp := v_cmp || jsonb_build_object(k.name, jsonb_build_object(
      'current', nullif(v_cur #>> k.path, '')::numeric, 'previous', nullif(v_prev #>> k.path, '')::numeric,
      'delta', case when nullif(v_cur #>> k.path, '') is not null and nullif(v_prev #>> k.path, '') is not null then round((v_cur #>> k.path)::numeric - (v_prev #>> k.path)::numeric, 2) end,
      'delta_pct', case when coalesce(nullif(v_prev #>> k.path, '')::numeric, 0) <> 0 and nullif(v_cur #>> k.path, '') is not null
                        then round(100.0 * ((v_cur #>> k.path)::numeric - (v_prev #>> k.path)::numeric) / abs((v_prev #>> k.path)::numeric), 1) end));
  end loop;
  return jsonb_build_object('current', v_cur, 'previous', v_prev, 'comparison', v_cmp, 'previous_period', jsonb_build_object('from', v_pf, 'to', v_pt));
end $$;
revoke all on function booking._mgmt_report(date, date) from public, anon, authenticated;

create function booking.admin_management_report(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform booking._report_check(true);
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 91 then perform booking._err('invalid_date', 'Aikaväli ei kelpaa (enintään 92 päivää)'); end if;
  return jsonb_build_object('ok', true, 'generated_at', now()) || booking._mgmt_report(p_from, p_to)
    || jsonb_build_object('weekly_email', jsonb_build_object('enabled', booking._flag_on('reports.weekly_email_enabled'),
         'recipients', case when jsonb_typeof(booking._setting('reports.weekly_email_recipients', '[]'::jsonb)) = 'array' then jsonb_array_length(booking._setting('reports.weekly_email_recipients', '[]'::jsonb)) else 0 end));
end $$;
revoke all on function booking.admin_management_report(date, date) from public, anon;
grant execute on function booking.admin_management_report(date, date) to authenticated, service_role;
comment on function booking.admin_management_report(date, date) is 'booking_373: johdon raportti (täyttöaste, myynti tuotteittain, lisämyynti, uudet/palaavat asiakkaat, vertailu edelliseen vuoteen). reports.view. Vain luku.';

-- 8) Viikkoraportin sisältö (ei lähetä). Kytkin pois päältä → vain {enabled:false}.
create function booking.svc_weekly_report_digest(p_week_start date default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_today date := (now() at time zone 'Europe/Helsinki')::date; v_ws date; v_rec jsonb := booking._setting('reports.weekly_email_recipients', '[]'::jsonb);
begin
  if booking._jwt_role() is distinct from 'service_role' then perform booking._err('forbidden', 'Vain palvelurooli'); end if;
  if not booking._flag_on('reports.weekly_email_enabled') then
    return jsonb_build_object('ok', true, 'enabled', false, 'reason', 'disabled');
  end if;
  v_ws := coalesce(p_week_start, (date_trunc('week', v_today::timestamp) - interval '7 days')::date);
  if extract(isodow from v_ws) <> 1 or v_ws + 6 >= v_today then perform booking._err('invalid_date', 'Viikon alun pitää olla maanantai ja viikon päättynyt'); end if;
  return jsonb_build_object('ok', true, 'enabled', true, 'week', jsonb_build_object('from', v_ws, 'to', v_ws + 6),
    'recipients', case when jsonb_typeof(v_rec) = 'array' then v_rec else '[]'::jsonb end,
    'report', booking._mgmt_report(v_ws, v_ws + 6));
end $$;
revoke all on function booking.svc_weekly_report_digest(date) from public, anon, authenticated;
grant execute on function booking.svc_weekly_report_digest(date) to service_role;
comment on function booking.svc_weekly_report_digest(date) is 'booking_373: viikkoraportin sisältö. EI lähetä. Kytkin reports.weekly_email_enabled (pois päältä).';

notify pgrst, 'reload schema';
