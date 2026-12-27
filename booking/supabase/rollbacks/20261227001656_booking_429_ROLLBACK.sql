-- Rollback booking_429 (SEC-07, vaihe 2): palauttaa calendar_sync_cron_secretin ja poistaa erilliset Vault-salaisuudet
do $$
declare
  r record;
begin
  if to_regclass('cron.job') is not null then
    for r in
      select jobid, replace(command, '''refund_dispatch_cron_secret''', '''calendar_sync_cron_secret''') as new_command
        from cron.job
       where jobname = 'booking_refund_dispatch'
    loop
      perform cron.alter_job(r.jobid, command := r.new_command);
    end loop;
    for r in
      select jobid, replace(command, '''invoice_dispatch_cron_secret''', '''calendar_sync_cron_secret''') as new_command
        from cron.job
       where jobname in ('booking_invoice_dispatch', 'booking_invoice_payment_sync')
    loop
      perform cron.alter_job(r.jobid, command := r.new_command);
    end loop;
  end if;
end $$;

create or replace function booking.procountor_daily_dispatch()
 returns void
 language plpgsql
 security definer
 set search_path = ''
as $function$
declare
  v_mode text;
  v_enabled boolean;
  v_secret text;
  v_url text;
begin
  select c.mode, coalesce(c.settings ->> 'daily_enabled', 'false') = 'true'
    into v_mode, v_enabled
    from booking.integration_config c
   where c.key = 'procountor';
  if coalesce(v_mode, 'off') = 'off' or not coalesce(v_enabled, false) then
    return;
  end if;
  select s.decrypted_secret into v_secret
    from vault.decrypted_secrets s
   where s.name = 'calendar_sync_cron_secret';
  if v_secret is null or v_secret = '' then
    raise notice 'procountor: calendar_sync_cron_secret puuttuu, ajo ohitetaan';
    return;
  end if;
  v_url := rtrim(coalesce(booking._setting('functions_base_url') #>> '{}', ''), '/') || '/procountor-sync';
  if v_url = '/procountor-sync' then
    raise notice 'procountor: functions_base_url puuttuu, ajo ohitetaan';
    return;
  end if;
  perform net.http_post(
    url := v_url,
    body := '{"action":"daily"}'::jsonb,
    headers := jsonb_build_object('content-type', 'application/json', 'x-sync-secret', v_secret),
    timeout_milliseconds := 50000);
end $function$;

create or replace function booking.monthly_report_dispatch()
 returns void
 language plpgsql
 security definer
 set search_path = ''
as $function$
declare
  v_secret text;
  v_url text;
  v_month text := to_char((date_trunc('month', (now() at time zone 'Europe/Helsinki')) - interval '1 month'), 'YYYY-MM');
begin
  if exists (select 1 from booking.report_deliveries d where d.kind = 'monthly' and d.month = v_month and d.status = 'sent') then
    return;
  end if;
  select s.decrypted_secret into v_secret
    from vault.decrypted_secrets s
   where s.name = 'calendar_sync_cron_secret';
  if v_secret is null or v_secret = '' then
    raise notice 'monthly_report: calendar_sync_cron_secret puuttuu, ajo ohitetaan';
    return;
  end if;
  v_url := rtrim(coalesce(booking._setting('functions_base_url') #>> '{}', ''), '/') || '/monthly-report-dispatch';
  if v_url = '/monthly-report-dispatch' then
    raise notice 'monthly_report: functions_base_url puuttuu, ajo ohitetaan';
    return;
  end if;
  perform net.http_post(
    url := v_url,
    body := jsonb_build_object('source', 'cron'),
    headers := jsonb_build_object('content-type', 'application/json', 'x-sync-secret', v_secret),
    timeout_milliseconds := 120000);
end $function$;

delete from vault.secrets
 where name in (
   'refund_dispatch_cron_secret',
   'procountor_sync_cron_secret',
   'invoice_dispatch_cron_secret',
   'monthly_report_cron_secret'
 );
