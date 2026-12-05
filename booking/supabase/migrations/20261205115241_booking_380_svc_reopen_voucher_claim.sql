-- booking_380: problem-tilaisen lunastuspyynnön avaus uudelleen (open), jotta svc_mark_voucher_claim_redeemed
-- voi kirjata osittaisen lunastuksen ja erotuslinkin tavallista _vc_redeem-polkua pitkin.
-- Ajetaan ensin DEViin; tuotantoon vasta Joonaksen luvalla.
--
-- Valinta: uusi svc_reopen_voucher_claim, ei muutosta _vc_resolveen.
-- Perustelu: _vc_redeem hyväksyy jo problem-tilan arvotarkistuksessa, mutta _vc_resolve estää
-- botilta (p_by='bot') kaiken muun kuin open/processing. problem→redeemed _vc_resolvessa olisi
-- kapea ydinmuutos, mutta ei korjaisi koodia. Avoimeen tilaan paluu ilman suojausta olisi vaarallinen:
--   1) voucher_claims_webhook laukeaa UPDATE-tilanteessa, kun new.status='open' ja old.status<>'open'
--      (ellei booking.skip_cron='on'), ja herättäisi lunastusrutiinin;
--   2) svc_list_open_voucher_claims poimii kaikki open-rivit (last_checked_at ei suojaa open-tilaa);
--   3) claim 217:n attempts=7 (≥ max 6), ja portaaliin on jo lunastettu oikea koodi, joten botti
--      merkitsisi pyynnön todennäköisesti again already_used/problem.
-- Funktio siksi: vain problem→open, valinnainen koodin korjaus, skip_cron (ei webhookia),
-- needs_review=true (list_open ei nappaa), attempts ennallaan, last_checked_at=now(),
-- ei sähköpostia eikä maksuja. Lunastus nollaa needs_review-lipun tavalliseen tapaan.
--
-- Yhteiset periaatteet kuten booking_379: SECURITY DEFINER, search_path '', vain service_role;
--   p_note ja p_actor pakollisia (_svc_bot_args); p_preview oletus true; p_idempotency_key
--   pakollinen kirjoituksessa.

-- Numero 380 varattu PR:ää tehdessä; ajettu: DEV 20261205114500, PROD 20261205115241.
-- Rollback: rollbacks/20261205115241_booking_380_ROLLBACK.sql

create or replace function booking.svc_reopen_voucher_claim(
  p_id bigint,
  p_note text,
  p_code text default null,
  p_actor text default 'Asiakaspalvelu',
  p_preview boolean default true,
  p_idempotency_key text default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor text;
  v_note text;
  v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  v_preview boolean := coalesce(p_preview, true);
  c booking.voucher_claims;
  o booking.orders;
  v_norm text;
  v_old_masked text;
  v_code_changed boolean := false;
  v_guess jsonb;
  v_prev jsonb;
  v_req jsonb;
  v_out jsonb;
  v_problem text;
  v_mail0 bigint;
  v_mail1 bigint;
begin
  v_actor := booking._svc_bot_args(p_note, p_actor);
  v_note := btrim(p_note);
  if p_id is null then perform booking._err('not_found', 'Lunastuspyyntöä ei löydy'); end if;
  if v_key is not null and (char_length(v_key) > 100 or v_key !~ '^[A-Za-z0-9_.:-]+$') then
    perform booking._err('invalid_param', 'Idempotenssiavain: enintään 100 merkkiä (A-Z, a-z, 0-9, _ . : -)');
  end if;
  if not v_preview and v_key is null then
    perform booking._err('key_required', 'Anna idempotenssiavain (p_idempotency_key), kun p_preview = false');
  end if;

  select * into c from booking.voucher_claims where id = p_id for update;
  if not found then perform booking._err('not_found', 'Lunastuspyyntöä ei löydy'); end if;
  select * into o from booking.orders where id = c.order_id for update;
  if not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;

  v_norm := case when p_code is null then null else nullif(booking.gift_code_norm(p_code), '') end;
  v_req := jsonb_strip_nulls(jsonb_build_object('code', v_norm));
  if v_key is not null and not v_preview then
    v_prev := o.external_meta -> 'vc_reopen_keys' -> v_key;
    if v_prev is not null then
      if v_prev -> 'req' is not distinct from v_req then
        return v_prev - 'req' || jsonb_build_object('ok', true, 'idempotent', true, 'preview', false, 'email_queued', false);
      end if;
      perform booking._err('idempotency_conflict', 'Idempotenssiavain on jo käytetty eri parametreilla');
    end if;
  end if;

  if c.status is distinct from 'problem' then
    perform booking._err('invalid_state', 'Vain problem-tilaisen pyynnön voi avata uudelleen (tila ' || c.status || ')');
  end if;

  if p_code is not null and v_norm is null then
    perform booking._err('invalid_code', 'Tarkista koodi');
  end if;
  if v_norm is not null then
    if v_norm !~ '^[A-Z0-9]{6,24}$' then perform booking._err('invalid_code', 'Tarkista koodi'); end if;
    if v_norm is distinct from c.code then
      v_code_changed := true;
      if exists (select 1 from booking.gift_cards g where g.code = v_norm and g.status not in ('cancelled', 'pending_payment')) then
        perform booking._err('use_own_card', 'Koodi on oma lahjakortti: käytä lahjakortin lunastusta');
      end if;
      if exists (select 1 from booking.voucher_claims x where x.code = v_norm and x.id <> c.id and x.status in ('open', 'processing', 'redeemed')) then
        perform booking._err('code_already_claimed', 'Tämä koodi on jo käytössä toisella varauksella');
      end if;
    end if;
  end if;

  v_problem := c.problem_code;
  v_old_masked := booking._vc_mask(c.code);
  v_out := jsonb_build_object(
    'ok', true,
    'claim_id', c.id,
    'order_no', o.order_no,
    'order_id', o.id,
    'from_status', c.status,
    'to_status', 'open',
    'problem_code', v_problem,
    'code_masked_old', v_old_masked,
    'code_masked_new', booking._vc_mask(coalesce(v_norm, c.code)),
    'code_changed', v_code_changed,
    'source', c.source,
    'attempts', c.attempts,
    'needs_review', true,
    'webhook_suppressed', true,
    'email_queued', false,
    'unpaid', (booking._order_balance(o.id) ->> 'unpaid')::numeric,
    'order_total', o.total_gross
  );

  if v_preview then
    return v_out || jsonb_build_object('preview', true, 'idempotent', false);
  end if;

  select count(*) into v_mail0 from booking.email_outbox;
  -- Estää voucher_claims_webhookin (problem → open muuten herättäisi lunastusrutiinin).
  perform set_config('booking.skip_cron', 'on', true);
  if v_code_changed then v_guess := booking._vc_guess(v_norm); end if;

  begin
    update booking.voucher_claims
       set status = 'open',
           problem_code = null,
           code = coalesce(v_norm, code),
           source_suggested = case when v_code_changed then v_guess ->> 'source' else source_suggested end,
           hold_until = null,
           problem_notified_at = null,
           resolved_at = null,
           resolved_by = null,
           needs_review = true,
           last_checked_at = now(),
           notes = concat_ws(E'\n', notes,
             to_char(now() at time zone 'Europe/Helsinki', 'YYYY-MM-DD HH24:MI') || ' ' || v_actor
             || ': avattu uudelleen (problem → open)'
             || case when v_code_changed then ', koodi korjattu (' || v_old_masked || ' → ' || booking._vc_mask(v_norm) || ')' else '' end
             || '. Syy: ' || v_note)
     where id = c.id
     returning * into c;
  exception
    when unique_violation then
      perform booking._err('code_already_claimed', 'Tämä koodi on jo käytössä toisella varauksella');
  end;

  select count(*) into v_mail1 from booking.email_outbox;
  if v_mail1 is distinct from v_mail0 then
    perform booking._err('email_guard', 'Odottamaton sähköpostijono: toiminto peruttu');
  end if;

  perform booking._svc_bot_note(o.id, v_actor,
    'lunastuspyyntö #' || c.id || ' avattu uudelleen (problem → open)'
    || case when v_code_changed then ', koodi korjattu (' || v_old_masked || ' → ' || booking._vc_mask(c.code) || ')' else '' end
    || '. Syy: ' || v_note);
  perform booking._svc_bot_audit(
    'SVC_REOPEN_VOUCHER_CLAIM', 'voucher_claims', c.id::text,
    jsonb_build_object('status', 'problem', 'problem_code', v_problem, 'code_masked', v_old_masked, 'attempts', v_out -> 'attempts'),
    jsonb_build_object('status', 'open', 'code_changed', v_code_changed, 'code_masked', booking._vc_mask(c.code),
                       'needs_review', true, 'webhook_suppressed', true, 'by', v_actor, 'note', v_note,
                       'idempotency_key', v_key, 'order_no', o.order_no));

  v_out := v_out || jsonb_build_object('preview', false, 'idempotent', false, 'status', c.status,
             'needs_review', c.needs_review, 'last_checked_at', c.last_checked_at);

  if v_key is not null then
    update booking.orders
       set external_meta = coalesce(external_meta, '{}'::jsonb)
             || jsonb_build_object('vc_reopen_keys', coalesce(external_meta -> 'vc_reopen_keys', '{}'::jsonb)
                  || jsonb_build_object(v_key, v_out || jsonb_build_object('req', v_req, 'at', now(), 'by', v_actor)))
     where id = o.id;
  end if;

  return v_out;
end
$function$;

revoke all on function booking.svc_reopen_voucher_claim(bigint, text, text, text, boolean, text) from public, anon, authenticated;
grant execute on function booking.svc_reopen_voucher_claim(bigint, text, text, text, boolean, text) to service_role;
comment on function booking.svc_reopen_voucher_claim(bigint, text, text, text, boolean, text) is
  'booking_380: avaa problem-tilaisen lunastuspyynnön takaisin open-tilaan (valinnainen koodin korjaus). Ei webhookia (skip_cron), needs_review=true jotta list_open ei nappaa riviä, ei sähköpostia eikä maksuja. p_preview oletus true; idempotenssiavain pakollinen kirjoituksessa. Vain service_role.';
