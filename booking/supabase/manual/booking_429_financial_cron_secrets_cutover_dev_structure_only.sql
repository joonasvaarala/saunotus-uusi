-- booking_429 DEV-variantti (SEC-07 vaihe 2): vain rakenneosa.
-- Pois jätetty alkuperäisestä tiedostosta:
--   1) Vault-salaisuuksien luonti (ensimmäinen do-lohko), koska DEViin ei luoda Vault-salaisuuksia.
--   2) pg_cron-komentojen päivitys (viimeinen do-lohko). DEVissä cron.job-taulu on olemassa mutta tyhjä,
--      ja migraatioroolilla ei ole UPDATE-oikeutta tauluun cron.job (42501), joten koko transaktio peruuntui.
--      Lohko ei olisi muuttanut DEVissä mitään, koska ajastettuja ajoja ei ole.
-- booking_429 (SEC-07, vaihe 2 / zero-downtime cutover):
-- Ajetaan VASTA kun vaihe 1 (booking_428) on ajettu JA päivitetty Edge-koodi (refund-dispatch, procountor-sync, invoice-dispatch, monthly-report-dispatch) on julkaistu.
-- Luo 4 erillistä satunnaista Vault-salaisuutta (ei tulosta arvoja) ja päivittää SQL-kutsujat + pg_cron-ajot samassa transaktiossa.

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
   where s.name = 'procountor_sync_cron_secret';
  if v_secret is null or v_secret = '' then
    raise notice 'procountor: procountor_sync_cron_secret puuttuu, ajo ohitetaan';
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
   where s.name = 'monthly_report_cron_secret';
  if v_secret is null or v_secret = '' then
    raise notice 'monthly_report: monthly_report_cron_secret puuttuu, ajo ohitetaan';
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
