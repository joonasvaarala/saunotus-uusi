-- booking_424_ops_monitor_token_and_staff_policies (tuotanto; sama sisältö kuin DEVin booking_426)
-- SEC-01 jatko: Varmistaja-valvonnalle oma satunnainen valvontatunniste.
--   * Tauluun booking.ops_monitor_tokens tallennetaan vain tunnisteen SHA-256-tiiviste.
--   * public.ops_health_monitor() lukee tunnisteen otsakkeesta x-ops-monitor-token,
--     vertaa tiivistettä ja palauttaa public.ops_health()-tiedot vain oikealla tunnisteella.
--   * Tunnisteen arvo EI ole tässä tiedostossa. Tiiviste lisätään erikseen.
-- SEC-05 jatko: henkilökunta näkee taas aktiiviset sisäiset kb.policies-rivit.
-- anon-oikeutta public.ops_health()-funktioon EI poisteta tässä (tehdään vasta kun valvonta on siirretty).
-- Ei vault-salaisuuksia, ei cronia.

begin;

create table if not exists booking.ops_monitor_tokens (
  id smallint primary key default 1 check (id = 1),
  token_sha256 text not null check (token_sha256 ~ '^[0-9a-f]{64}$'),
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table booking.ops_monitor_tokens enable row level security;
revoke all on table booking.ops_monitor_tokens from public, anon, authenticated, service_role;

create or replace function public.ops_health_monitor()
returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '10s'
as $$
declare
  v_token text;
  v_hash text;
begin
  begin
    v_token := nullif(current_setting('request.headers', true)::json ->> 'x-ops-monitor-token', '');
  exception when others then
    v_token := null;
  end;
  if v_token is null or length(v_token) < 32 or length(v_token) > 256 then
    raise insufficient_privilege using message = 'monitoring token required';
  end if;
  v_hash := encode(extensions.digest(v_token, 'sha256'), 'hex');
  if not exists (select 1 from booking.ops_monitor_tokens t where t.token_sha256 = v_hash) then
    raise insufficient_privilege using message = 'monitoring token invalid';
  end if;
  return public.ops_health();
end;
$$;
revoke all on function public.ops_health_monitor() from public, anon, authenticated;
grant execute on function public.ops_health_monitor() to anon, service_role;
comment on function public.ops_health_monitor() is
  'Varmistaja-valvonta: palauttaa ops_health()-tiedot vain, kun otsake x-ops-monitor-token täsmää booking.ops_monitor_tokens-tiivisteeseen. booking_426/424.';

-- SEC-05: henkilökunnan lukuoikeus aktiivisiin kb.policies-riveihin, myös sisäisiin.
drop policy if exists "kb staff read policies" on kb.policies;
create policy "kb staff read policies" on kb.policies
  for select to authenticated
  using (status = 'active' and (select booking.is_staff()));

commit;
