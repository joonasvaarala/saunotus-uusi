-- booking_403_botgw_svc_generic (BOT-63)
-- Joonas 15.12.2026 klo 17.31 (Bottiavustus-chat t2110u): Oton botti saa hoitaa kaiken kuten Joonas
-- (varaukset, tapahtumat, asiakkaat, palautukset, poistot, siirrot, tuotteet ym.), poikkeuksena toimintojen ja
-- kriittisten järjestelmien poisto ja muokkaus. Korvaa 25.10.2026 rajauksen.
--
-- Malli: bot-gatewayhin kolme uutta toimintoa, jotka public.botgw_call ohjaa botgw.svc_call-funktioon:
--   svc_list {q}            (scope svc.read)  sallitut booking/public.svc_*-toiminnot parametreineen
--   svc_describe {fn}       (scope svc.read)  yhden toiminnon kuvaus, parametrit ja oletusarvot
--   svc {fn, params, request_id} (scope svc.call)  kutsuu sallittua svc_*-toimintoa
-- Oletuksena KAIKKI booking/public.svc_*-toiminnot ovat sallittuja (myös tulevat), ellei nimi osu
-- botgw.svc_denylist-tauluun (LIKE-malli). Taulua muokkaa vain Bottiavustus migraatiolla; botilla ei ole siihen toimintoa.
-- Ei raakaa SQL:ää: toiminnon nimi ja parametrien tyypit tulevat pg_catalogista, arvot välitetään EXECUTE ... USING.
-- p_actor pakotetaan aina 'bot:<client>'. Jos toiminnolla on p_preview eikä sitä anneta, käytetään p_preview=true.
-- Muutoskutsut (ei esikatselu, ei list/get-toiminto) vaativat request_id:n (idempotenssi), rajat 20/min ja 300/vrk,
-- ja kirjataan public.audit_logiin (actor_name bot:<client>) sekä botgw.call_logiin. Vanha botgw.call ennallaan.

create table if not exists botgw.svc_denylist (
  fn_pattern text primary key check (fn_pattern ~ '^svc'),
  reason     text not null,
  added_by   text not null default 'Bottiavustus',
  added_at   timestamptz not null default now()
);
comment on table botgw.svc_denylist is
  'booking_403: bot-gatewayn svc-toiminnon estolista (LIKE-malli proname vastaan). Kaikki muut booking/public.svc_* sallittuja. Muokkaa vain Bottiavustus migraatiolla.';
alter table botgw.svc_denylist enable row level security;
revoke all on table botgw.svc_denylist from public, anon, authenticated;

insert into botgw.svc_denylist (fn_pattern, reason) values
  ('svc\_call\_button\_%',             'Soittonapin laiterajapinta (järjestelmä)'),
  ('svc\_find\_auth\_user',            'Kirjautumistunnukset (auth)'),
  ('svc\_staff\_upsert',               'Hallinnan käyttäjätunnukset ja roolit'),
  ('svc\_staff\_set\_active',          'Hallinnan käyttäjätunnukset ja roolit'),
  ('svc\_johku\_sync\_%',              'Johku-synkan infrastruktuuri'),
  ('svc\_gift\_cards\_johku\_upsert',  'Johku-synkan infrastruktuuri'),
  ('svc\_import\_settlement\_csv',     'Tilitysten tuonti (kirjanpitorutiini)'),
  ('svc\_voucher\_claim\_reminders',   'Ajastettu rutiini'),
  ('svc\_notify\_voucher\_claim\_problems', 'Ajastettu rutiini'),
  ('svc\_%permission%',  'Oikeusrakenteet'),
  ('svc\_%role%',        'Rooli- ja oikeusrakenteet'),
  ('svc\_%grant%',       'Oikeusrakenteet'),
  ('svc\_%auth%',        'Kirjautuminen ja tunnukset'),
  ('svc\_%user%',        'Käyttäjätunnukset'),
  ('svc\_%bot\_%',       'Bottien avaimet ja asetukset'),
  ('svc\_%key%',         'Avaimet'),
  ('svc\_%secret%',      'Salaisuudet'),
  ('svc\_%vault%',       'Salaisuudet'),
  ('svc\_%token%',       'Tunnisteet'),
  ('svc\_%password%',    'Salasanat'),
  ('svc\_%cron%',        'Ajastukset'),
  ('svc\_%migration%',   'Migraatiot'),
  ('svc\_%schema%',      'Tietokannan rakenne'),
  ('svc\_%function%',    'Toiminnot / edge-funktiot'),
  ('svc\_%setting%',     'Järjestelmäasetukset ja kytkimet'),
  ('svc\_%config%',      'Järjestelmäasetukset')
on conflict (fn_pattern) do nothing;

create or replace function botgw._svc_denied(p_fn text)
 returns text language sql stable security definer set search_path to ''
as $$
  select d.reason from botgw.svc_denylist d where p_fn like d.fn_pattern
   order by length(d.fn_pattern) desc limit 1
$$;

create or replace function botgw._svc_is_write(p_fn text)
 returns boolean language sql immutable set search_path to ''
as $$
  select not (p_fn ~ '^svc_(list|get)_' or p_fn in ('svc_texts_stale_en', 'svc_weekly_report_digest'))
$$;

create or replace function botgw._svc_catalog(p_fn text default null)
 returns table (fn_oid oid, nsp text, fn text, nargs int, argnames text[], argtypes text[], nreq int, retset boolean, descr text)
 language sql stable security definer set search_path to ''
as $$
  select p.oid, n.nspname::text, p.proname::text, p.pronargs::int,
         coalesce((p.proargnames)[1:p.pronargs]::text[], '{}'::text[]),
         array(select pg_catalog.format_type(u.t, null) from unnest(p.proargtypes::oid[]) with ordinality u(t, i) order by u.i),
         (p.pronargs - p.pronargdefaults)::int, p.proretset,
         coalesce(pg_catalog.obj_description(p.oid, 'pg_proc'), '')
    from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('booking', 'public') and p.prokind = 'f'
     and p.proname ~ '^svc_[a-z0-9_]+$'
     and (p.proargmodes is null or not ('o' = any (p.proargmodes) or 'b' = any (p.proargmodes)
                                        or 'v' = any (p.proargmodes) or 't' = any (p.proargmodes)))
     and (p_fn is null or p.proname = p_fn)
$$;

create or replace function botgw.svc_call(p_key_hash text, p_action text, p_args jsonb default '{}'::jsonb)
 returns jsonb language plpgsql security definer set search_path to ''
as $function$
declare
  c botgw.bot_clients;
  a jsonb := coalesce(p_args, '{}'::jsonb);
  v_fn text; v_params jsonb; v_norm jsonb; v_best_norm jsonb; v_req uuid; v_actor text; v_q text;
  r record; v_best record; v_found boolean := false; v_ambig boolean := false; v_ok boolean;
  k text; val jsonb; v_nm text; v_err text; v_exprs text[] := '{}'::text[]; i int; v_ty text; v_sql text;
  v_res jsonb; v_write boolean; v_preview boolean; v_forced boolean; v_n int; v_reason text;
  v_state text; v_msg text; v_list jsonb; v_small jsonb; v_reqj jsonb;
begin
  if p_action in ('svc_list', 'svc_describe') then
    c := botgw._client(p_key_hash, 'svc.read');
  elsif p_action = 'svc' then
    c := botgw._client(p_key_hash, 'svc.call');
  else
    raise exception 'unknown_action' using errcode = '22023';
  end if;
  v_actor := 'bot:' || c.name;

  select count(*) into v_n from botgw.call_log l where l.client_id = c.id and l.at > now() - interval '1 minute';
  if v_n >= 120 then raise exception 'rate_limited' using errcode = 'BG429'; end if;

  -- ---------- svc_list ----------
  if p_action = 'svc_list' then
    if exists (select 1 from jsonb_object_keys(a) x where x not in ('q', 'request_id')) then
      raise exception 'unknown_arg' using errcode = '22023';
    end if;
    v_q := nullif(btrim(a->>'q'), '');
    select coalesce(jsonb_agg(jsonb_build_object(
             'fn', x.fn,
             'write', botgw._svc_is_write(x.fn),
             'preview', 'p_preview' = any (x.argnames),
             'args', (select coalesce(jsonb_agg(jsonb_build_object(
                                 'name', regexp_replace(u.nm, '^p_', ''), 'type', x.argtypes[u.i], 'required', u.i <= x.nreq)
                               order by u.i), '[]'::jsonb)
                        from unnest(x.argnames) with ordinality u(nm, i) where u.nm <> 'p_actor'),
             'description', left(x.descr, 300)) order by x.fn, x.nargs), '[]'::jsonb)
      into v_list
      from botgw._svc_catalog(null) x
     where botgw._svc_denied(x.fn) is null
       and (v_q is null or strpos(x.fn, lower(v_q)) > 0 or strpos(lower(x.descr), lower(v_q)) > 0);
    insert into botgw.call_log (client_id, action, ok, target_type, detail)
    values (c.id, p_action, true, 'svc', jsonb_build_object('q', v_q, 'count', jsonb_array_length(v_list)));
    return jsonb_build_object('ok', true, 'data', jsonb_build_object('count', jsonb_array_length(v_list), 'functions', v_list,
      'how', 'Kutsu: action svc, args {fn, params:{nimi ilman p_-etuliitettä: arvo}, request_id}. actor asetetaan automaattisesti. Jos preview=true tuettu ja sitä ei anneta, ajetaan esikatselu.'));
  end if;

  v_fn := a->>'fn';
  if v_fn is null or v_fn !~ '^svc_[a-z0-9_]{1,60}$' then raise exception 'missing_arg:fn' using errcode = '22023'; end if;
  v_reason := botgw._svc_denied(v_fn);
  if v_reason is not null then
    raise exception 'forbidden: % ei ole botin käytössä (%)', v_fn, v_reason using errcode = '42501';
  end if;
  if not exists (select 1 from botgw._svc_catalog(v_fn)) then
    raise exception 'not_found: toimintoa % ei ole', v_fn using errcode = 'P0002';
  end if;

  -- ---------- svc_describe ----------
  if p_action = 'svc_describe' then
    if exists (select 1 from jsonb_object_keys(a) x where x not in ('fn', 'request_id')) then
      raise exception 'unknown_arg' using errcode = '22023';
    end if;
    select jsonb_agg(jsonb_build_object(
             'fn', x.fn, 'schema', x.nsp, 'write', botgw._svc_is_write(x.fn), 'preview', 'p_preview' = any (x.argnames),
             'description', x.descr,
             'args', (select coalesce(jsonb_agg(jsonb_build_object(
                                 'name', regexp_replace(u.nm, '^p_', ''), 'type', x.argtypes[u.i], 'required', u.i <= x.nreq,
                                 'default', case when u.i > x.nreq then pg_catalog.pg_get_function_arg_default(x.fn_oid, u.i::int) end)
                               order by u.i), '[]'::jsonb)
                        from unnest(x.argnames) with ordinality u(nm, i) where u.nm <> 'p_actor')) order by x.nargs)
      into v_list from botgw._svc_catalog(v_fn) x;
    insert into botgw.call_log (client_id, action, ok, target_type, target_id) values (c.id, p_action, true, 'svc', v_fn);
    return jsonb_build_object('ok', true, 'data', jsonb_build_object('variants', v_list));
  end if;

  -- ---------- svc ----------
  if exists (select 1 from jsonb_object_keys(a) x where x not in ('fn', 'params', 'request_id')) then
    raise exception 'unknown_arg: sallitut fn, params, request_id' using errcode = '22023';
  end if;
  v_params := coalesce(a->'params', '{}'::jsonb);
  if jsonb_typeof(v_params) <> 'object' then raise exception 'bad_arg:params' using errcode = '22023'; end if;

  for r in select * from botgw._svc_catalog(v_fn) loop
    v_ok := true; v_norm := '{}'::jsonb;
    for k, val in select e.key, e.value from jsonb_each(v_params) e loop
      if k = any (r.argnames) then v_nm := k;
      elsif ('p_' || k) = any (r.argnames) then v_nm := 'p_' || k;
      else v_ok := false; v_err := 'unknown_arg:' || left(k, 40); exit;
      end if;
      if v_norm ? v_nm then v_ok := false; v_err := 'duplicate_arg:' || left(k, 40); exit; end if;
      v_norm := v_norm || jsonb_build_object(v_nm, val);
    end loop;
    continue when not v_ok;
    if 'p_actor' = any (r.argnames) then v_norm := v_norm || jsonb_build_object('p_actor', v_actor); end if;
    if 'p_preview' = any (r.argnames) and not (v_norm ? 'p_preview') then
      v_norm := v_norm || jsonb_build_object('p_preview', true);
    end if;
    select 'missing_arg:' || regexp_replace(m.nm, '^p_', '') into v_err
      from unnest(r.argnames[1:r.nreq]) m(nm) where not (v_norm ? m.nm) limit 1;
    continue when found;
    if not v_found then
      v_best := r; v_best_norm := v_norm; v_found := true; v_ambig := false;
    elsif r.nargs < v_best.nargs then
      v_best := r; v_best_norm := v_norm; v_ambig := false;
    elsif r.nargs = v_best.nargs then
      v_ambig := true;
    end if;
  end loop;
  if not v_found then raise exception '%', coalesce(v_err, 'bad_args') || ' (katso svc_describe)' using errcode = '22023'; end if;
  if v_ambig then raise exception 'ambiguous_args: tarkenna parametreja (katso svc_describe)' using errcode = '22023'; end if;
  v_norm := v_best_norm;

  v_forced := 'p_preview' = any (v_best.argnames) and not (v_params ? 'preview' or v_params ? 'p_preview');
  v_preview := coalesce((v_norm->>'p_preview')::boolean, false);
  v_write := botgw._svc_is_write(v_fn) and not v_preview;
  v_req := botgw._uuid(a->>'request_id');

  if v_write then
    if v_req is null then
      raise exception 'missing_arg:request_id (pakollinen muutoksissa, uusi UUID)' using errcode = '22023';
    end if;
    select l.detail into v_small from botgw.call_log l
     where l.client_id = c.id and l.request_id = v_req and l.ok order by l.at desc limit 1;
    if found then
      return jsonb_build_object('ok', true, 'duplicate', true, 'request_id', v_req, 'fn', v_fn, 'data', v_small->'result');
    end if;
    select count(*) into v_n from botgw.call_log l where l.client_id = c.id and l.action = 'svc'
       and l.at > now() - interval '1 minute' and l.detail->>'write' = 'true';
    if v_n >= 20 then raise exception 'rate_limited' using errcode = 'BG429'; end if;
    select count(*) into v_n from botgw.call_log l where l.client_id = c.id and l.action = 'svc'
       and l.at > now() - interval '1 day' and l.detail->>'write' = 'true';
    if v_n >= 300 then raise exception 'rate_limited' using errcode = 'BG429'; end if;
  end if;
  v_reqj := case when v_req is not null then jsonb_build_object('request_id', v_req) else '{}'::jsonb end;

  for i in 1 .. v_best.nargs loop
    v_nm := v_best.argnames[i]; v_ty := v_best.argtypes[i];
    if v_norm ? v_nm then
      if v_ty = 'jsonb' then
        v_exprs := v_exprs || format('($1->%L)', v_nm);
      elsif v_ty = 'json' then
        v_exprs := v_exprs || format('($1->%L)::json', v_nm);
      elsif right(v_ty, 2) = '[]' then
        v_exprs := v_exprs || format(
          '(case when jsonb_typeof($1->%L) = ''null'' then null else coalesce((select array_agg(e) from jsonb_array_elements_text($1->%L) e), ''{}'') end)::%s',
          v_nm, v_nm, v_ty);
      else
        v_exprs := v_exprs || format('($1->>%L)::%s', v_nm, v_ty);
      end if;
    else
      v_exprs := v_exprs || format('(%s)::%s', pg_catalog.pg_get_function_arg_default(v_best.fn_oid, i), v_ty);
    end if;
  end loop;

  if v_best.retset then
    v_sql := format('select coalesce(jsonb_agg(to_jsonb(r)), ''[]''::jsonb) from %I.%I(%s) r', v_best.nsp, v_best.fn, array_to_string(v_exprs, ', '));
  else
    v_sql := format('select to_jsonb(%I.%I(%s))', v_best.nsp, v_best.fn, array_to_string(v_exprs, ', '));
  end if;

  begin
    execute v_sql into v_res using v_norm;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    insert into botgw.call_log (client_id, action, ok, error, request_id, target_type, target_id, detail)
    values (c.id, 'svc', false, left(v_state || ': ' || v_msg, 200), v_req, 'svc', v_fn,
            jsonb_build_object('write', v_write, 'preview', v_preview));
    return jsonb_build_object('ok', false, 'error', 'svc_error', 'fn', v_fn, 'sqlstate', v_state, 'message', left(v_msg, 500)) || v_reqj;
  end;

  v_small := case when octet_length(coalesce(v_res::text, '')) <= 8000 then v_res else to_jsonb('(truncated)'::text) end;
  if jsonb_typeof(v_res) = 'object' and v_res->>'ok' = 'false' then
    insert into botgw.call_log (client_id, action, ok, error, request_id, target_type, target_id, detail)
    values (c.id, 'svc', false, 'svc_rejected', v_req, 'svc', v_fn,
            jsonb_build_object('write', v_write, 'preview', v_preview, 'result', v_small));
    return jsonb_build_object('ok', false, 'error', 'svc_rejected', 'fn', v_fn, 'preview', v_preview, 'data', v_res) || v_reqj;
  end if;

  insert into botgw.call_log (client_id, action, ok, request_id, target_type, target_id, detail)
  values (c.id, 'svc', true, v_req, 'svc', v_fn,
          jsonb_build_object('write', v_write, 'preview', v_preview, 'preview_forced', v_forced, 'result', v_small));
  if v_write then
    perform botgw._audit(c, 'svc:' || v_fn, 'svc', v_fn, null,
                         jsonb_build_object('params', v_norm, 'result', v_small, 'request_id', v_req));
  end if;
  return jsonb_build_object('ok', true, 'fn', v_fn, 'preview', v_preview, 'preview_forced', v_forced, 'data', v_res) || v_reqj;
end $function$;

revoke all on function botgw._svc_denied(text) from public, anon, authenticated;
revoke all on function botgw._svc_is_write(text) from public, anon, authenticated;
revoke all on function botgw._svc_catalog(text) from public, anon, authenticated;
revoke all on function botgw.svc_call(text, text, jsonb) from public, anon, authenticated;
grant execute on function botgw.svc_call(text, text, jsonb) to service_role;

-- Reititys: svc-toiminnot uuteen funktioon, muut ennallaan botgw.call-funktioon. Oikeudet säilyvät (service_role).
create or replace function public.botgw_call(p_key_hash text, p_action text, p_args jsonb default '{}'::jsonb)
 returns jsonb language sql security definer set search_path to ''
as $function$
  select case when p_action in ('svc', 'svc_list', 'svc_describe')
              then botgw.svc_call(p_key_hash, p_action, p_args)
              else botgw.call(p_key_hash, p_action, p_args) end
$function$;
-- Huom: DEVissä tämän tiedoston ensimmäinen ajo sisälsi myös scope-päivityksen (0 riviä); se on siirretty booking_404:ään.
