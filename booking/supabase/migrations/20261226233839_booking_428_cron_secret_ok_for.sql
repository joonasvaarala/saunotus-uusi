-- booking_428 (SEC-07, vaihe 1 / zero-downtime): funktiokohtainen cron-salaisuuden tarkistus.
-- Kun erillinen Vault-salaisuus (p_secret_name) on luotu, hyväksytään VAIN se (vanha calendar_sync_cron_secret palauttaa false -> 401).
-- Ennen vaiheen 2 (booking_429) ajoa, kun erillistä Vault-salaisuutta ei vielä ole, sallitaan nykyinen calendar_sync_cron_secret -> ei katkoa.

create or replace function booking._cron_secret_ok_for(p_secret text, p_secret_name text)
 returns boolean
 language sql
 stable
 security definer
 set search_path = ''
as $$
  select p_secret is not null
    and p_secret <> ''
    and p_secret_name in (
      'refund_dispatch_cron_secret',
      'procountor_sync_cron_secret',
      'invoice_dispatch_cron_secret',
      'monthly_report_cron_secret'
    )
    and (
      case
        when exists (select 1 from vault.decrypted_secrets where name = p_secret_name)
          then exists (
            select 1
              from vault.decrypted_secrets
             where name = p_secret_name
               and decrypted_secret = p_secret
          )
        else exists (
          select 1
            from vault.decrypted_secrets
           where name = 'calendar_sync_cron_secret'
             and decrypted_secret = p_secret
        )
      end
    );
$$;

revoke all on function booking._cron_secret_ok_for(text, text) from public, anon, authenticated;
grant execute on function booking._cron_secret_ok_for(text, text) to service_role;

comment on function booking._cron_secret_ok_for(text, text) is
  'SEC-07: tarkistaa talous-cron-funktion oman Vault-salaisuuden (fallback calendar_sync_cron_secret vain ennen salaisuuden luontia).';
