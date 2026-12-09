-- booking_396_perf_load_reduction
-- Joonas 9.12.2026 (t2076u): tuotantokannan kuorman kevennys (selvitys + toteutus). Ei liiketoimintalogiikan muutoksia.
-- 1) orders: osittainen indeksi pending-tilauksille (expire_counter_orders teki joka minuutti seq scanin koko orders-tauluun).
-- 2) public.ops_health(): valvonta kutsuu ~424 krt/vrk, 3-5 s/kutsu (suurin yksittäinen kuormittaja). cron.job_run_details-taulua
--    ei voi indeksoida (omistaja supabase_admin), joten töiden viimeisin ajo pidetään pienessä välimuistitaulussa, jota päivitetään
--    inkrementaalisesti (vain uudet ajot + 1000 rivin päällekkäisyys tilapäivityksiä varten). Vastauksen rakenne ja kentät ennallaan.
-- 3) booking.expire_holds(): pitojen vapautus edelleen joka minuutti; maksamattomien verkkotilausten arkistointi (kosmeettinen,
--    piilottaa listoilta) ja rate_limit_hits-siivous ajetaan joka 5. minuutti.
-- 4) ANALYZE vanhentuneille tilastoille.

create index if not exists orders_pending_created_396_idx on booking.orders (created_at) where status = 'pending';

create table if not exists booking.ops_cron_last_run (
  jobid bigint primary key,
  last_runid bigint not null,
  last_start timestamptz,
  last_status text,
  last_ok_runid bigint,
  last_ok timestamptz,
  updated_at timestamptz not null default now()
);
create table if not exists booking.ops_cron_scan_state (
  id integer primary key check (id = 1),
  scanned_runid bigint not null,
  updated_at timestamptz not null default now()
);
alter table booking.ops_cron_last_run enable row level security;
alter table booking.ops_cron_scan_state enable row level security;
revoke all on booking.ops_cron_last_run from public, anon, authenticated;
revoke all on booking.ops_cron_scan_state from public, anon, authenticated;
comment on table booking.ops_cron_last_run is 'booking_396: ops_health-välimuisti, cron-töiden viimeisin ajo ja viimeisin onnistunut ajo';
comment on table booking.ops_cron_scan_state is 'booking_396: ops_health-välimuistin käsitelty runid-raja';

CREATE OR REPLACE FUNCTION public.ops_health()
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE SECURITY DEFINER
 SET search_path TO ''
 SET statement_timeout TO '10s'
AS $function$
declare
  v_max bigint; v_hwm bigint; v_from bigint; v_ro boolean := current_setting('transaction_read_only', true) = 'on';
  v_cron jsonb; v_latest timestamptz;
begin
  -- booking_396: töiden viimeisin ajo inkrementaalisesti välimuistiin (job_run_details-taulua ei voi indeksoida).
  select max(d.runid) into v_max from cron.job_run_details d;
  if not v_ro and v_max is not null then
    select s.scanned_runid into v_hwm from booking.ops_cron_scan_state s where s.id = 1 for update;
    if v_hwm is null or v_hwm > v_max or v_hwm < v_max - 20000 then
      -- ensiajo / historia tyhjennetty / pitkä tauko: täysi uudelleenrakennus 8 vrk ajalta
      delete from booking.ops_cron_last_run where true;
      v_from := 0;
    else
      -- 1000 rivin päällekkäisyys: käynnissä olleiden ajojen lopullinen tila päivittyy
      v_from := greatest(v_hwm - 1000, 0);
    end if;
    with d as (
      select d.jobid, d.runid, d.start_time, d.status
        from cron.job_run_details d
       where d.runid > v_from and d.runid <= v_max and d.start_time > now() - interval '8 days'
    ), l as (
      select distinct on (d.jobid) d.jobid, d.runid, d.start_time, d.status from d order by d.jobid, d.runid desc
    ), ok as (
      select distinct on (d.jobid) d.jobid, d.runid, d.start_time from d where d.status = 'succeeded' order by d.jobid, d.runid desc
    )
    insert into booking.ops_cron_last_run as t (jobid, last_runid, last_start, last_status, last_ok_runid, last_ok, updated_at)
    select l.jobid, l.runid, l.start_time, l.status, ok.runid, ok.start_time, now()
      from l left join ok on ok.jobid = l.jobid
    on conflict (jobid) do update set
      last_runid  = case when excluded.last_runid >= t.last_runid then excluded.last_runid  else t.last_runid  end,
      last_start  = case when excluded.last_runid >= t.last_runid then excluded.last_start  else t.last_start  end,
      last_status = case when excluded.last_runid >= t.last_runid then excluded.last_status else t.last_status end,
      last_ok_runid = case when excluded.last_ok_runid is not null and excluded.last_ok_runid >= coalesce(t.last_ok_runid, 0)
                           then excluded.last_ok_runid else t.last_ok_runid end,
      last_ok     = case when excluded.last_ok_runid is not null and excluded.last_ok_runid >= coalesce(t.last_ok_runid, 0)
                           then excluded.last_ok else t.last_ok end,
      updated_at  = now();
    insert into booking.ops_cron_scan_state as s (id, scanned_runid, updated_at) values (1, v_max, now())
    on conflict (id) do update set scanned_runid = greatest(s.scanned_runid, excluded.scanned_runid), updated_at = now();
  end if;

  with recent_fails as (
    -- epäonnistumiset viim. 1 h: vain viimeiset 3000 ajoa (runid-pkey-väli, nyt ~6 h);
    -- oikein niin kauan kuin ajoja on < 3000/h (nyt ~460/h)
    select d.jobid, count(*) as n
      from cron.job_run_details d
     where d.runid > v_max - 3000
       and d.status = 'failed'
       and d.start_time > now() - interval '1 hour'
     group by d.jobid
  ), r as (
    select j.jobname, j.active, j.schedule,
           c.last_start,
           c.last_status,
           case when c.last_status = 'succeeded' then c.last_start
                when c.last_ok > now() - interval '8 days' then c.last_ok end as last_ok,
           coalesce(f.n, 0) as fails_1h
      from cron.job j
      left join booking.ops_cron_last_run c0 on c0.jobid = j.jobid
      left join lateral (
        select c0.last_start, c0.last_status, c0.last_ok
         where c0.jobid is not null and c0.last_start > now() - interval '8 days'
      ) c on true
      left join recent_fails f on f.jobid = j.jobid
  )
  select (select max(r.last_start) from r),
         coalesce((
           select jsonb_agg(jsonb_build_object(
             'job', r.jobname,
             'active', r.active,
             'schedule', r.schedule,
             'last_start', r.last_start,
             'last_status', r.last_status,
             'last_ok', r.last_ok,
             'fails_1h', r.fails_1h
           ) order by r.jobname)
           from r
         ), '[]'::jsonb)
    into v_latest, v_cron;

  return jsonb_build_object(
    'generated_at', now(),
    'cron_latest_start', v_latest,
    'cron', v_cron,
    'closure_sync', coalesce((
      select jsonb_agg(jsonb_build_object(
        'calendar', c.calendar_code,
        'last_run', c.last_run,
        'last_outcome', c.last_outcome,
        'last_ok', c.last_ok
      ) order by c.calendar_code)
      from (
        select s.calendar_code,
               max(s.started_at) as last_run,
               (array_agg(s.outcome order by s.started_at desc))[1] as last_outcome,
               max(s.started_at) filter (where s.outcome = 'ok') as last_ok
          from booking.closure_sync_runs s
         where s.started_at > now() - interval '7 days'
         group by s.calendar_code
      ) c
    ), '[]'::jsonb),
    'shift_sync', coalesce((
      select jsonb_agg(jsonb_build_object(
        'n', x.n,
        'last_success_at', x.last_success_at,
        'last_attempt_at', x.last_attempt_at,
        'consecutive_failures', coalesce(x.consecutive_failures, 0),
        'has_error', coalesce(x.last_error, '') <> '',
        'full_sync_required', coalesce(x.full_sync_required, false)
      ) order by x.n)
      from (select row_number() over (order by s.calendar_source_id) as n, s.*
              from public.sync_state s) x
    ), '[]'::jsonb),
    'shift_outbox_stuck', (select count(*) from public.shift_outbox o
       where (o.status in ('pending', 'blocked') and o.next_attempt_at < now() - interval '30 minutes')
          or o.status in ('failed', 'dead', 'error')),
    'closure_outbox_stuck', (select count(*) from booking.closure_outbox o
       where o.status not in ('done', 'skipped', 'cancelled')
         and o.next_attempt_at < now() - interval '30 minutes'),
    'email_outbox_stuck', (select count(*) from booking.email_outbox o
       where (o.status in ('pending', 'failed') and o.next_attempt_at < now() - interval '30 minutes')
          or (o.status = 'sending' and o.locked_at < now() - interval '30 minutes')),
    'net_errors_1h', (select count(*) from net._http_response h
       where h.created > now() - interval '1 hour'
         and (h.timed_out or h.status_code is null or h.status_code >= 400)),
    'net_ok_1h', (select count(*) from net._http_response h
       where h.created > now() - interval '1 hour' and h.status_code between 200 and 399),
    'johku_last_import', (select max(o.created_at) from booking.orders o where o.external_source = 'johku')
  );
end
$function$;

CREATE OR REPLACE FUNCTION booking.expire_holds()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare n integer; v_sw jsonb;
begin
  n := booking._expire_holds(null);
  -- booking_396: arkistointi ja rate limit -siivous joka 5. minuutti (pitojen vapautus yllä edelleen joka ajolla).
  if extract(minute from now())::int % 5 = 0 then
    -- booking_309: verkkokaupan maksamatta vanhentuneet tilaukset poistetaan näkyvistä (arkistointi). Virhe ei saa estää pitojen vapautusta.
    begin
      v_sw := booking.expired_web_orders_archive_sweep(200);
    exception when others then
      raise warning 'booking_309: expired_web_orders_archive_sweep epäonnistui: % %', sqlstate, sqlerrm;
    end;
    delete from booking.rate_limit_hits where at < now() - interval '2 days';
  end if;
  return n;
end $function$;

analyze booking.orders;
analyze booking.reservations;
analyze booking.customers;
analyze booking.order_items;
analyze booking.schedule_rules;
analyze booking.schedule_rule_pools;
analyze booking.product_space_rules;
analyze booking.waitlist_entries;
analyze booking.space_blocks;
analyze booking.reservation_legs;
