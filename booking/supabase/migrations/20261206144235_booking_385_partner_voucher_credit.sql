-- booking_385: kumppanilahjakortin (Elämyslahjat / Kokemuskauppa / Offerilla) käyttämätön arvo jää asiakkaan saldoksi.
-- Joonaksen pyyntö 6.12.2026 klo 15.10 (Asiakaspalvelun kautta): kumppanikortteja ei hyvitetä rahana. Lunastettu mutta käyttämättä
-- jäänyt arvo jää järjestelmään saldoksi, ja kun asiakas syöttää saman koodin uudelleen, se hyväksytään suoraan maksutavaksi
-- ilman uutta portaalilunastusta (ei uutta lunastuspyyntöä eikä invalid_code-ongelmaa).
-- Ajetaan ensin DEViin; tuotantoon vasta Joonaksen luvalla.
--
-- Rakenne:
--   * booking.partner_voucher_credits (yksi rivi / koodi) + booking.partner_voucher_credit_ledger (append-only kirjanpito saldosta).
--   * Vapautus (release): kumppanimaksun käyttämätön osuus hyvitetään alkuperäiseltä tilaukselta hyvitysrivillä
--     (refunds: provider manual, provider_status 'partner_credit_keep', status done, notify_customer false) → hyvityskuitti kirjanpitoon,
--     ei asiakasviestiä; sama arvo saldoon. Sama malli kuin oman lahjakortin "koodi jää voimaan" (_gc_return_to_card, booking_280).
--   * Käyttö (redeem): uusi maksurivi maksutavalla partner_voucher_<myyjä> (myyjä säilyy Procountor-tilejä varten),
--     payments.raw.partner_credit_id = saldon id. Kuitti / kirjanpito kuten tavallinen kumppanikortti.
--     Kassassa (pending-tilaus) kuitti odottaa vahvistusta ja pidon vanhetessa osuus palautuu saldoon (kuten oma lahjakortti).
--   * Automaattinen vapautus: varaus perutaan vahvistetulta tilaukselta → varauksen kumppaniosuus saldoksi (asetus partner_credit.auto_release_on_cancel).
--   * Julkinen koodintarkistus (public_check_gift_card / public_resolve_gift_code) näyttää saldon kuin arvokortin (kind 'own', partner_credit true)
--     ja public_apply_gift_card käyttää saldon: ostoskori toimii ilman muutoksia. public_submit_voucher_claim ei luo uutta pyyntöä saldokoodille.
--   * svc_release_partner_credit (jälkikäteinen siirto saldoksi, esim. tilaus 15174), svc_apply_partner_credit, svc_get_partner_credit,
--     admin_list_partner_credits / admin_get_partner_credit / admin_partner_credit_release / admin_partner_credit_apply hallintaan.
--   * Merkitty käynti (reservations.checkin_at; henkilökunta merkitsee sen aina completed-tilaan) estää jälkikäteisen siirron,
--     ellei kutsussa ole p_allow_checked_in => true (esim. 15174, jossa käynti on merkitty mutta Joonas haluaa arvon saldoksi).
--   * booking_386b (asiakkaan automaattiperuutus) nojaa reservations_pvc_release-triggeriin ja partner_credit_keep-hyvitysriveihin;
--     tämä migraatio ei riipu 386:sta eikä 386b:stä (ajojärjestys vapaa).
--   * Asetukset: partner_credit.enabled (true), partner_credit.valid_months (12), partner_credit.auto_release_on_cancel (true),
--     partner_credit.partial_use (true). Joonas päättää voimassaolon ja osakäytön.
-- Muutettavat olemassa olevat funktiot: public_check_gift_card, public_apply_gift_card, public_submit_voucher_claim,
--   payments_paid_trg, _expire_holds, _cancel_unpaid_expired_orders. Ei muutoksia hintoihin, kytkimiin eikä olemassa olevaan dataan.
-- Numero 385 varattu PR:ää tehdessä; ajettu: DEV 20261206133419, PROD 20261206144235.
-- Rollback: rollbacks/20261206144235_booking_385_ROLLBACK.sql

-- 0) Esitarkistus: muutettavat ja käytetyt funktiot ovat tuotannon versiota (def-md5); uudet oliot eivät ole vielä olemassa
do $pre$
declare v_bad text;
begin
  select string_agg(f || '=' || coalesce(m, 'puuttuu'), ', ') into v_bad from (
    select f, (select md5(pg_get_functiondef(to_regprocedure(f)))) m, e from (values
      ('booking._cancel_unpaid_expired_orders()', '786c1cfff97bade7fdedc44001182214'),
      ('booking._checkout_state_json(bigint)', '813e1de676c032c41766c5d5a18b49a3'),
      ('booking._err(text,text)', '3d8a45461add7ac038e5df2379a54416'),
      ('booking._expire_holds(bigint,bigint)', '716a9f0236789788b7a6c517d7b5a521'),
      ('booking._gc_flag(text)', 'd76995aea7434da29cc4987fa6aa43c3'),
      ('booking._gc_log(text)', '1e645802d80b9d708821b16a9ce74d80'),
      ('booking._gc_redeem(bigint,bigint,numeric,text,boolean)', '51dde9755d807dc0120f8536e37b8b77'),
      ('booking._gc_rl_blocked()', 'cbf9b3f4b79d1b3f883edf093d9a92c4'),
      ('booking._gc_today()', '0deffa591fb40b38345466e20188621e'),
      ('booking._is_partner_method(text)', '4796edc6ebadaf599fd78287a75d29e8'),
      ('booking._issue_refund_receipt(bigint)', '377a130937038eb6f91638552c22e16b'),
      ('booking._jwt_role()', '59fdbddd66a0c529f0a0530f6710f837'),
      ('booking._on_refund_done(bigint)', '38b48bcd53ae5afe77ba51c6273752a8'),
      ('booking._order_balance(bigint)', 'a6b31f93559de53d75a52d8a285f1170'),
      ('booking._order_invoice_locked(bigint)', '96713008e2d1fce8c81aeda3a2b6b025'),
      ('booking._order_mp_inflight(bigint)', '1814ee30bc2bef4366197d1e5ae21ef8'),
      ('booking._order_uncovered(bigint,boolean)', 'c3dd10fe675fb3f1a67cec07cf02c24c'),
      ('booking._payment_free_lines(bigint)', '4c7cd6c3eaf488462345219540c42ce8'),
      ('booking._pl_cap(bigint)', 'a2ec8c272f8fd974073b0bc2f60d54d9'),
      ('booking._refresh_order_payment(bigint)', '0b2be467ff5b2ef4fb0bc15793206413'),
      ('booking._require_permission(text)', '5f9f91fad265439c6b49f546e4651c32'),
      ('booking._reservation_refund_plan(bigint)', 'a22952905fc68f119427f7fd4e6025fa'),
      ('booking._setting(text,jsonb)', '70fcfa245e9e7d070dae7a6c1e90ce4d'),
      ('booking._svc_bot_args(text,text)', '8125ca0fc6e10fcfbfcd7d1dadc6be7c'),
      ('booking._svc_bot_audit(text,text,text,jsonb,jsonb)', 'f980c6ebd89f8bdaa8e2f794a283e7a4'),
      ('booking._svc_bot_note(bigint,text,text)', '3df309a1181dc26c9e61c6bb6cb28452'),
      ('booking._sync_placeholder(bigint)', '08c2adec0b15d12118ac6d0bcd67b573'),
      ('booking._vc_mask(text)', '9e612ee37728ef0971d428765ab47e1a'),
      ('booking._vc_method(text)', '18ee8feca843d9c7ea0860d88ad2b1d2'),
      ('booking._vc_source_label(text)', 'ee24b61ca2a89ce5d1b08f9d584dc8b4'),
      ('booking.gift_code_norm(text)', 'c396b46c16888c4ad97c547479442658'),
      ('booking.is_staff()', 'd5d905d00c2fe676caed875ba9f936c5'),
      ('booking.payments_paid_trg()', 'a9996283f508318d87cb6b28c67b62d2'),
      ('booking.public_apply_gift_card(uuid,text,numeric)', '408bf21b62cb7385dca39079c4f22907'),
      ('booking.public_check_gift_card(text)', 'b409c5e008c5edbf3c798a9636edf18c'),
      ('booking.public_resolve_gift_code(text)', '39ee839064451e1e3f19556d8b2d7c0b'),
      ('booking.public_submit_voucher_claim(uuid,text,text,bigint)', 'ae9e0fc42301619305a513c557199845'),
      ('booking.set_updated_at()', '77d9457aa0f7abe8c226d35e5f598ca1')) v(f, e)) x
   where m is distinct from e;
  if v_bad is not null then raise exception 'booking_385: funktio ei ole odotettu versio (%). Ei muutoksia.', v_bad; end if;
  if to_regclass('booking.partner_voucher_credits') is not null or to_regclass('booking.partner_voucher_credit_ledger') is not null
     or to_regprocedure('booking._pvc_release_payment(bigint,jsonb,text,text,text,boolean)') is not null
     or exists (select 1 from booking.settings where key like 'partner\_credit.%') then
    raise exception 'booking_385: uusi olio tai asetus on jo olemassa. Ei muutoksia.';
  end if;
  if exists (select 1 from booking.payment_methods m where m.code in ('partner_voucher_elamyslahjat', 'partner_voucher_kokemuskauppa', 'partner_voucher_offerilla') and not m.active)
     or (select count(*) from booking.payment_methods m where m.code in ('partner_voucher_elamyslahjat', 'partner_voucher_kokemuskauppa', 'partner_voucher_offerilla')) <> 3 then
    raise exception 'booking_385: kumppanimaksutavat puuttuvat tai eivät ole aktiivisia. Ei muutoksia.';
  end if;
end $pre$;

-- ============================================================
-- 1) taulut
-- ============================================================
create table booking.partner_voucher_credits (
  id bigint generated always as identity primary key,
  code text not null,
  source text not null,
  claim_id bigint references booking.voucher_claims(id) on delete set null,
  origin_order_id bigint references booking.orders(id) on delete set null,
  customer_id bigint references booking.customers(id) on delete set null,
  released_total numeric(10,2) not null default 0,
  balance numeric(10,2) not null default 0,
  valid_to date,
  status text not null default 'active',
  note text,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint partner_voucher_credits_code_key unique (code),
  constraint partner_voucher_credits_code_format check (code ~ '^[A-Z0-9]{6,24}$'),
  constraint partner_voucher_credits_source_check check (source in ('elamyslahjat', 'kokemuskauppa', 'offerilla')),
  constraint partner_voucher_credits_status_check check (status in ('active', 'used', 'cancelled')),
  constraint partner_voucher_credits_balance_check check (balance >= 0),
  constraint partner_voucher_credits_released_check check (released_total >= 0),
  constraint partner_voucher_credits_note_check check (note is null or char_length(note) <= 1000)
);
comment on table booking.partner_voucher_credits is 'booking_385: kumppanilahjakortin (Elämyslahjat/Kokemuskauppa/Offerilla) lunastettu mutta käyttämätön arvo asiakkaan saldona. Yksi rivi / koodi. Saldo muuttuu vain booking._pvc_apply-funktiolla (ledger).';
create index partner_voucher_credits_customer_idx on booking.partner_voucher_credits(customer_id);
create index partner_voucher_credits_origin_idx on booking.partner_voucher_credits(origin_order_id);
create trigger partner_voucher_credits_updated before update on booking.partner_voucher_credits for each row execute function booking.set_updated_at();

create table booking.partner_voucher_credit_ledger (
  id bigint generated always as identity primary key,
  credit_id bigint not null references booking.partner_voucher_credits(id) on delete cascade,
  delta numeric(10,2) not null,
  balance_after numeric(10,2) not null,
  reason text not null,
  order_id bigint references booking.orders(id),
  payment_id bigint references booking.payments(id),
  refund_id bigint references booking.refunds(id),
  note text,
  actor text,
  meta jsonb,
  at timestamptz not null default now(),
  constraint partner_voucher_credit_ledger_reason_check check (reason in ('release', 'redemption', 'return', 'forfeit', 'adjust', 'cancel')),
  constraint partner_voucher_credit_ledger_balance_check check (balance_after >= 0)
);
comment on table booking.partner_voucher_credit_ledger is 'booking_385: kumppanikortin saldon tapahtumat (release = käyttämätön arvo saldoksi, redemption = käyttö, return = kassan pito vanheni, forfeit = osakäyttö ei sallittu).';
create index partner_voucher_credit_ledger_credit_idx on booking.partner_voucher_credit_ledger(credit_id);
create index partner_voucher_credit_ledger_payment_idx on booking.partner_voucher_credit_ledger(payment_id);
create index partner_voucher_credit_ledger_order_idx on booking.partner_voucher_credit_ledger(order_id);
create index partner_voucher_credit_ledger_refund_idx on booking.partner_voucher_credit_ledger(refund_id);

alter table booking.partner_voucher_credits enable row level security;
alter table booking.partner_voucher_credit_ledger enable row level security;
revoke all on booking.partner_voucher_credits from public, anon, authenticated, service_role;
revoke all on booking.partner_voucher_credit_ledger from public, anon, authenticated, service_role;

create function booking._pvc_ledger_append_only_trg() returns trigger
language plpgsql set search_path = ''
as $function$
begin
  raise exception 'partner_voucher_credit_ledger on append-only';
end $function$;
create trigger partner_voucher_credit_ledger_append_only before update or delete on booking.partner_voucher_credit_ledger
  for each row execute function booking._pvc_ledger_append_only_trg();

-- ============================================================
-- 2) asetukset (Joonas päättää; oletukset ehdotuksia)
-- ============================================================
insert into booking.settings(key, value, description, is_public) values
  ('partner_credit.enabled', 'true'::jsonb, 'booking_385: kumppanilahjakortin käyttämätön arvo saldoksi ja saldon käyttö samalla koodilla (verkkokauppa, hallinta, svc). false = saldoa ei näytetä eikä käytetä (olemassa oleva saldo säilyy).', false),
  ('partner_credit.valid_months', '12'::jsonb, 'booking_385: saldon voimassaolo kuukausina vapautuspäivästä (1–60). Uusi vapautus pidentää: valid_to = max(nykyinen, vapautuspäivä + kk).', false),
  ('partner_credit.auto_release_on_cancel', 'true'::jsonb, 'booking_385: kun vahvistetun tilauksen varaus perutaan, varauksen kumppanikorttiosuus siirtyy automaattisesti saldoksi. false = vain käsin (svc_release_partner_credit / hallinta).', false),
  ('partner_credit.partial_use', 'true'::jsonb, 'booking_385: true = saldon voi käyttää osissa (jäännös jää saldoksi). false = käyttökerran jälkeen jäännös raukeaa (forfeit).', false);

-- ============================================================
-- 3) apufunktiot
-- ============================================================
create function booking._pvc_enabled() returns boolean
language sql stable security definer set search_path = ''
as $function$ select booking._gc_flag('partner_credit.enabled') $function$;

-- maksurivin saldoviite (payments.raw.partner_credit_id); null = ei saldolla maksettu
create function booking._pvc_credit_id(p_raw jsonb) returns bigint
language sql immutable set search_path = ''
as $function$
  select case when jsonb_typeof(p_raw) = 'object' and coalesce(p_raw ->> 'partner_credit_id', '') ~ '^\d{1,18}$'
              then (p_raw ->> 'partner_credit_id')::bigint end
$function$;

create function booking._pvc_valid_months() returns integer
language sql stable security definer set search_path = ''
as $function$
  select least(greatest(coalesce((case when jsonb_typeof(booking._setting('partner_credit.valid_months', '12'::jsonb)) = 'number'
                                       then (booking._setting('partner_credit.valid_months', '12'::jsonb) #>> '{}')::numeric end)::int, 12), 1), 60)
$function$;

create function booking._pvc_partial_use() returns boolean
language sql stable security definer set search_path = ''
as $function$ select coalesce((booking._setting('partner_credit.partial_use', 'true'::jsonb) #>> '{}')::boolean, true) $function$;

create function booking._pvc_eff_status(c booking.partner_voucher_credits) returns text
language sql stable security definer set search_path = ''
as $function$
  select case when c.id is null then null
              when c.status = 'cancelled' then 'cancelled'
              when c.balance <= 0 then 'used'
              when c.valid_to is not null and c.valid_to < booking._gc_today() then 'expired'
              else 'active' end
$function$;

-- saldon muutos + ledger (ainoa tapa muuttaa saldoa). p_extend: voimassaolo pidennetään (vapautus).
create function booking._pvc_apply(p_credit bigint, p_delta numeric, p_reason text, p_order bigint, p_payment bigint, p_refund bigint,
                                   p_note text, p_actor text, p_meta jsonb, p_extend boolean) returns numeric
language plpgsql security definer set search_path = ''
as $function$
declare c booking.partner_voucher_credits; v_bal numeric; v_valid date;
begin
  select * into c from booking.partner_voucher_credits where id = p_credit for update;
  if not found then perform booking._err('credit_not_found', 'Saldoa ei löydy'); end if;
  if p_delta is null or p_delta <> round(p_delta, 2) then perform booking._err('invalid_amount', 'Virheellinen summa'); end if;
  v_bal := c.balance + p_delta;
  if v_bal < 0 then perform booking._err('insufficient_balance', format('Saldo (%s €) ei riitä', c.balance)); end if;
  v_valid := c.valid_to;
  if coalesce(p_extend, false) then
    v_valid := greatest(coalesce(c.valid_to, date '1900-01-01'), (booking._gc_today() + make_interval(months => booking._pvc_valid_months()))::date);
  end if;
  update booking.partner_voucher_credits
     set balance = v_bal,
         released_total = released_total + case when p_reason = 'release' then p_delta else 0 end,
         valid_to = v_valid,
         status = case when status = 'cancelled' then 'cancelled' when v_bal = 0 then 'used' else 'active' end
   where id = c.id;
  insert into booking.partner_voucher_credit_ledger(credit_id, delta, balance_after, reason, order_id, payment_id, refund_id, note, actor, meta)
  values (c.id, p_delta, v_bal, p_reason, p_order, p_payment, p_refund, left(p_note, 1000), left(p_actor, 100), p_meta);
  return v_bal;
end $function$;

-- julkinen esitys (sama muoto kuin public_check_gift_card palauttaa omalle arvokortille). null = ei saldoa tällä koodilla.
create function booking._pvc_public_json(p_norm text) returns jsonb
language plpgsql stable security definer set search_path = ''
as $function$
declare c booking.partner_voucher_credits; v_eff text; v_why text; v_label text;
begin
  if p_norm is null or p_norm !~ '^[A-Z0-9]{6,24}$' or not booking._pvc_enabled() then return null; end if;
  select * into c from booking.partner_voucher_credits where code = p_norm and status <> 'cancelled';
  if not found then return null; end if;
  if exists (select 1 from booking.gift_cards g where g.code = p_norm) then return null; end if;   -- oma kortti aina ensin
  v_eff := booking._pvc_eff_status(c);
  v_label := booking._vc_source_label(c.source);
  v_why := case when not booking._gc_flag('gift_cards.redeem_enabled') then 'redeem_disabled'
                when v_eff = 'expired' then 'expired' when v_eff = 'used' then 'empty' end;
  return jsonb_build_object('ok', true, 'code', c.code, 'type', 'value', 'package_code', null,
    'package_name', v_label || ' – saldo', 'status', v_eff,
    'initial_amount', c.released_total, 'balance', c.balance, 'currency', 'EUR', 'valid_to', c.valid_to,
    'redeemable', v_why is null and v_eff = 'active', 'not_redeemable_reason', v_why,
    'balance_verified', true, 'restrictions', null,
    'partner_credit', true, 'credit_source', c.source, 'credit_source_label', v_label);
end $function$;

-- Kumppanimaksun käyttämätön osuus saldoksi. p_lines null = kaikki vapaat rivit. p_dry = esikatselu (ei kirjoituksia).
-- Ei virheitä ohitettaville tapauksille: palauttaa {skipped: syy}. Varsinaiset kirjoitusvirheet nostetaan (BK001).
create function booking._pvc_release_payment(p_payment_id bigint, p_lines jsonb, p_reason text, p_actor text, p_context text, p_dry boolean default false)
returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  pay booking.payments; vc booking.voucher_claims; c booking.partner_voucher_credits;
  v_cid bigint; v_code text; v_src text; v_claim bigint; v_lines jsonb; v_amt numeric := 0; v_cap numeric; l jsonb; v_cap_l numeric;
  v_valid date; v_rid bigint; v_bal numeric; v_cust bigint; v_reason text; v_free jsonb; v_base jsonb;
begin
  if coalesce(p_dry, false) then select * into pay from booking.payments where id = p_payment_id;
  else select * into pay from booking.payments where id = p_payment_id for update; end if;
  if not found then return jsonb_build_object('ok', false, 'skipped', 'payment_not_found', 'payment_id', p_payment_id); end if;
  v_base := jsonb_build_object('payment_id', pay.id, 'order_id', pay.order_id, 'method', pay.method);
  if not booking._is_partner_method(pay.method) then return v_base || jsonb_build_object('ok', false, 'skipped', 'not_partner_payment'); end if;
  if pay.status not in ('paid', 'partially_refunded') then return v_base || jsonb_build_object('ok', false, 'skipped', 'payment_not_paid'); end if;
  v_cid := booking._pvc_credit_id(pay.raw);
  if v_cid is not null then
    select * into c from booking.partner_voucher_credits where id = v_cid;
    if not found then return v_base || jsonb_build_object('ok', false, 'skipped', 'credit_not_found'); end if;
    v_code := c.code; v_src := c.source; v_claim := c.claim_id;
  else
    select * into vc from booking.voucher_claims where payment_id = pay.id and status = 'redeemed' order by id limit 1;
    if not found then return v_base || jsonb_build_object('ok', false, 'skipped', 'no_redeemed_claim'); end if;
    if vc.source not in ('elamyslahjat', 'kokemuskauppa', 'offerilla') then return v_base || jsonb_build_object('ok', false, 'skipped', 'unsupported_source', 'source', vc.source); end if;
    v_code := vc.code; v_src := vc.source; v_claim := vc.id;
    select * into c from booking.partner_voucher_credits where code = v_code;
    if found then
      v_cid := c.id;
      if c.source <> v_src then return v_base || jsonb_build_object('ok', false, 'skipped', 'source_mismatch'); end if;
    end if;
  end if;
  v_base := v_base || jsonb_build_object('claim_id', v_claim, 'code_masked', booking._vc_mask(v_code), 'source', v_src, 'source_label', booking._vc_source_label(v_src), 'credit_id', v_cid);
  if c.id is not null and c.status = 'cancelled' then return v_base || jsonb_build_object('ok', false, 'skipped', 'credit_cancelled'); end if;
  if exists (select 1 from booking.gift_cards g where g.code = v_code and g.status not in ('cancelled', 'pending_payment')) then
    return v_base || jsonb_build_object('ok', false, 'skipped', 'own_card_code');
  end if;
  if p_lines is null then
    v_free := booking._payment_free_lines(pay.id);
    v_lines := coalesce(v_free -> 'lines', '[]'::jsonb); v_amt := coalesce((v_free ->> 'amount')::numeric, 0);
  else
    if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then perform booking._err('invalid_items', 'Rivijako puuttuu'); end if;
    for l in select * from jsonb_array_elements(p_lines) loop
      if coalesce(l ->> 'payment_line_id', '') !~ '^\d{1,18}$' or coalesce(l ->> 'amount', '') !~ '^\d{1,6}(\.\d{1,2})?$' then perform booking._err('invalid_items', 'Rivijako virheellinen'); end if;
      if not exists (select 1 from booking.payment_lines pl where pl.id = (l ->> 'payment_line_id')::bigint and pl.payment_id = pay.id) then perform booking._err('invalid_items', 'Rivi ei kuulu maksuun'); end if;
      v_cap_l := booking._pl_cap((l ->> 'payment_line_id')::bigint);
      if (l ->> 'amount')::numeric <= 0 or (l ->> 'amount')::numeric > v_cap_l + 0.004 then perform booking._err('invalid_items', 'Rivin summa ylittää vapaan osuuden'); end if;
      v_amt := v_amt + (l ->> 'amount')::numeric;
    end loop;
    v_lines := p_lines;
  end if;
  v_amt := round(v_amt, 2);
  v_cap := pay.amount - pay.refunded_amount - coalesce((select sum(f.amount) from booking.refunds f where f.payment_id = pay.id and f.status in ('requested', 'processing')), 0);
  if v_amt <= 0.004 then return v_base || jsonb_build_object('ok', false, 'skipped', 'nothing_to_release', 'amount', 0); end if;
  if v_amt > v_cap + 0.004 then return v_base || jsonb_build_object('ok', false, 'skipped', 'amount_exceeds_refundable', 'amount', v_amt, 'cap', v_cap); end if;
  v_valid := greatest(coalesce(c.valid_to, date '1900-01-01'), (booking._gc_today() + make_interval(months => booking._pvc_valid_months()))::date);
  v_base := v_base || jsonb_build_object('amount', v_amt, 'lines', v_lines, 'balance_before', coalesce(c.balance, 0),
    'balance_after', coalesce(c.balance, 0) + v_amt, 'valid_to_after', v_valid, 'new_credit', c.id is null);
  if coalesce(p_dry, false) then return v_base || jsonb_build_object('ok', true, 'dry', true); end if;

  v_reason := left(coalesce(nullif(btrim(p_reason), ''), 'Kumppanikortin käyttämätön arvo saldoksi'), 500);
  insert into booking.refunds(payment_id, order_id, amount, reason, status, provider, provider_status, lines, raw, created_by, done_at, notify_customer)
  values (pay.id, pay.order_id, v_amt, v_reason, 'done', 'manual', 'partner_credit_keep', v_lines,
          jsonb_build_object('booking_385', jsonb_build_object('context', p_context, 'actor', p_actor, 'code_masked', booking._vc_mask(v_code), 'source', v_src)),
          auth.uid(), now(), false)
  returning id into v_rid;
  update booking.payment_lines pl set refunded_gross = pl.refunded_gross + (x ->> 'amount')::numeric
    from jsonb_array_elements(v_lines) x where pl.id = (x ->> 'payment_line_id')::bigint;
  update booking.payments set refunded_amount = refunded_amount + v_amt,
         status = case when refunded_amount + v_amt >= amount then 'refunded' else 'partially_refunded' end where id = pay.id;
  perform booking._sync_placeholder(pay.order_id);
  perform booking._refresh_order_payment(pay.order_id);
  perform booking._on_refund_done(v_rid);
  if v_cid is null then
    select customer_id into v_cust from booking.orders where id = pay.order_id;
    insert into booking.partner_voucher_credits(code, source, claim_id, origin_order_id, customer_id, valid_to, created_by, note)
    values (v_code, v_src, v_claim, pay.order_id, v_cust, v_valid, left(p_actor, 100), left(v_reason, 1000))
    returning id into v_cid;
  end if;
  v_bal := booking._pvc_apply(v_cid, v_amt, 'release', pay.order_id, pay.id, v_rid, v_reason, p_actor,
                              jsonb_build_object('context', p_context, 'claim_id', v_claim), true);
  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
  values (auth.uid(), coalesce(booking._jwt_role(), 'service_role'), 'partner_voucher_credits', v_cid::text, 'PARTNER_CREDIT_RELEASED', null,
          jsonb_build_object('payment_id', pay.id, 'order_id', pay.order_id, 'refund_id', v_rid, 'amount', v_amt, 'balance_after', v_bal,
                             'claim_id', v_claim, 'code_masked', booking._vc_mask(v_code), 'source', v_src, 'context', p_context, 'actor', p_actor));
  return v_base || jsonb_build_object('ok', true, 'dry', false, 'credit_id', v_cid, 'refund_id', v_rid, 'balance_after', v_bal,
    'valid_to_after', (select valid_to from booking.partner_voucher_credits where id = v_cid),
    'receipt_no', (select r.receipt_no from booking.receipts r where r.refund_id = v_rid limit 1));
end $function$;

-- Saldon käyttö tilauksen maksuksi (vastaa _gc_redeem-funktion tarkistuksia). p_public = verkkokauppa.
create function booking._pvc_redeem(p_order_id bigint, p_credit_id bigint, p_amount numeric, p_note text, p_public boolean, p_actor text)
returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  o booking.orders; c booking.partner_voucher_credits; v_eff text; v_unpaid numeric; v_ok numeric; v_amt numeric; v_id bigint;
  v_left numeric; v_use numeric; ur record; v_bal numeric; v_rest numeric; v_confirmed boolean := false; v_label text; v_forfeit numeric := 0;
begin
  if not booking._pvc_enabled() then perform booking._err('partner_credit_disabled', 'Kumppanikortin saldon käyttö ei ole käytössä'); end if;
  if not booking._gc_flag('gift_cards.redeem_enabled') then perform booking._err('redeem_disabled', 'Lahjakorttien lunastus ei ole vielä käytössä'); end if;
  select * into o from booking.orders where id = p_order_id for update;
  if not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  if booking._order_invoice_locked(o.id) then perform booking._err('order_invoiced', 'Tilaus on laskutettu: rivejä ja maksuja ei voi muuttaa. Tee korjaus hyvityslaskulla.'); end if;
  if p_public and o.status = 'expired' then perform booking._err('order_expired', 'Varaus on vanhentunut – tee uusi varaus'); end if;
  if p_public and o.status = 'pending' and o.hold_kind = 'preliminary' then perform booking._err('order_preliminary', 'Alustava varaus: maksu pyydetään vahvistuksen jälkeen'); end if;
  if p_public and o.status = 'pending' and not exists (select 1 from booking.reservations x where x.order_id = o.id and x.status = 'pending' and x.hold_expires_at > now())
     and not booking._order_mp_inflight(o.id) then
    perform booking._err('order_expired', 'Varaus on vanhentunut – tee uusi varaus');
  end if;
  if o.external_source is not null or o.status not in ('pending', 'confirmed', 'completed') or (p_public and o.status = 'completed') then
    perform booking._err('order_not_editable', 'Tilaukselle ei voi kirjata maksua');
  end if;
  if exists (select 1 from booking.order_items oi where oi.order_id = o.id and oi.kind = 'gift_card') then
    perform booking._err('gift_card_not_allowed', 'Lahjakortilla ei voi ostaa lahjakorttia');
  end if;
  select * into c from booking.partner_voucher_credits where id = p_credit_id for update;
  if not found then perform booking._err('gift_card_not_found', 'Koodia ei löydy tai se ei ole käytettävissä'); end if;
  v_eff := booking._pvc_eff_status(c);
  if v_eff = 'cancelled' then perform booking._err('gift_card_inactive', 'Saldo ei ole käytettävissä'); end if;
  if v_eff = 'expired' then perform booking._err('gift_card_expired', 'Saldon voimassaolo on päättynyt'); end if;
  if v_eff = 'used' then perform booking._err('gift_card_empty', 'Saldo on käytetty'); end if;
  v_unpaid := case when o.status = 'pending' then greatest(o.total_gross - (booking._order_balance(o.id) ->> 'net_paid')::numeric, 0) else (booking._order_balance(o.id) ->> 'unpaid')::numeric end;
  if v_unpaid <= 0 then perform booking._err('nothing_to_pay', 'Tilauksella ei ole maksettavaa'); end if;
  select coalesce(sum(u.remaining) filter (where u.remaining > 0.004), 0) into v_ok from booking._order_uncovered(o.id, false) u;
  v_amt := coalesce(p_amount, least(c.balance, v_unpaid, v_ok));
  if v_amt is null or v_amt <= 0 or v_amt <> round(v_amt, 2) then perform booking._err('invalid_amount', 'Virheellinen summa'); end if;
  if v_amt > c.balance + 0.004 then perform booking._err('insufficient_balance', format('Saldo on %s €', c.balance)); end if;
  if v_amt > v_unpaid + 0.004 then perform booking._err('amount_exceeds_unpaid', format('Summa ylittää maksamattoman osuuden (%s €)', v_unpaid)); end if;
  if v_amt > v_ok + 0.004 then perform booking._err('amount_exceeds_unpaid', 'Summa ylittää tuotteiden maksamattoman osuuden'); end if;
  update booking.payments set status = 'cancelled', note = concat_ws(' | ', note, 'korvattu kumppanikortin saldolla')
   where order_id = o.id and status = 'pending' and external_source is null
     and ((provider = 'manual' and not exists (select 1 from booking.payment_lines pl where pl.payment_id = payments.id)) or provider <> 'manual');
  v_label := booking._vc_source_label(c.source);
  insert into booking.payments(order_id, method, provider, status, amount, note, raw, created_by)
  values (o.id, booking._vc_method(c.source), 'manual', 'pending', v_amt,
          nullif(concat_ws(' | ', 'Lahjakortti – ' || v_label || ' …' || right(c.code, 4) || ' (saldo #' || c.id || ')', nullif(btrim(coalesce(p_note, '')), '')), ''),
          jsonb_build_object('partner_credit_id', c.id, 'booking_385', jsonb_build_object('actor', p_actor, 'public', coalesce(p_public, false))), auth.uid())
  returning id into v_id;
  v_left := v_amt;
  if abs(v_ok - v_amt) < 0.005 then
    insert into booking.payment_lines(payment_id, order_item_id, description, kind, quantity, amount_gross, vat_rate)
    select v_id, u.item_id, u.description, u.kind, u.quantity, u.remaining, u.vat_rate
      from booking._order_uncovered(o.id, false) u
     where u.remaining > 0.004;
  else
    for ur in select * from booking._order_uncovered(o.id, false) u where u.remaining > 0.004 loop
      exit when v_left <= 0.004;
      v_use := least(ur.remaining, v_left);
      insert into booking.payment_lines(payment_id, order_item_id, description, kind, quantity, amount_gross, vat_rate)
      values (v_id, ur.item_id, ur.description, ur.kind, case when v_use = ur.remaining then ur.quantity else 1 end, v_use, ur.vat_rate);
      v_left := v_left - v_use;
    end loop;
  end if;
  -- payments_paid_trg: kuitti heti vahvistetulle tilaukselle; kassassa (pending) kuitti tehdään vahvistuksessa (orders_confirmed_mail_trg)
  update booking.payments set status = 'paid', paid_at = now() where id = v_id;
  v_bal := booking._pvc_apply(c.id, -v_amt, 'redemption', o.id, v_id, null, coalesce(nullif(btrim(coalesce(p_note, '')), ''), 'Käyttö tilauksella ' || o.order_no), p_actor, null, false);
  if v_bal > 0 and not booking._pvc_partial_use() then
    v_forfeit := v_bal;
    v_bal := booking._pvc_apply(c.id, -v_bal, 'forfeit', o.id, v_id, null, 'Osakäyttö ei sallittu: jäännös ei käytettävissä', p_actor, null, false);
  end if;
  perform booking._sync_placeholder(o.id);
  perform booking._refresh_order_payment(o.id);
  v_rest := greatest(o.total_gross - (booking._order_balance(o.id) ->> 'net_paid')::numeric, 0);
  if o.status = 'pending' and v_rest <= 0.004 then
    update booking.reservations set status = 'confirmed', hold_expires_at = null where order_id = o.id and status = 'pending';
    update booking.orders set status = 'confirmed', confirmed_at = coalesce(confirmed_at, now()) where id = o.id and status = 'pending';
    v_confirmed := true;
  end if;
  select * into c from booking.partner_voucher_credits where id = c.id;
  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
  values (auth.uid(), coalesce(booking._jwt_role(), 'service_role'), 'partner_voucher_credits', c.id::text, 'PARTNER_CREDIT_REDEEMED', null,
          jsonb_build_object('order_id', o.id, 'order_no', o.order_no, 'payment_id', v_id, 'amount', v_amt, 'balance_after', v_bal, 'forfeit', v_forfeit,
                             'public', coalesce(p_public, false), 'actor', p_actor));
  return jsonb_build_object('ok', true, 'payment_id', v_id, 'amount', v_amt, 'order_id', o.id, 'order_no', o.order_no, 'credit_id', c.id,
    'balance', booking._order_balance(o.id), 'forfeit', v_forfeit,
    'gift_card', jsonb_build_object('code_last4', right(c.code, 4), 'balance', c.balance, 'status', booking._pvc_eff_status(c), 'valid_to', c.valid_to,
                                    'partner_credit', true, 'source', c.source, 'source_label', v_label),
    'payment_method', booking._vc_method(c.source),
    'confirmed', v_confirmed, 'remaining', v_rest, 'order_status', (select status from booking.orders where id = o.id));
end $function$;

-- Vahvistetun tilauksen varaus perutaan → varauksen kumppaniosuus saldoksi (asetus partner_credit.auto_release_on_cancel)
create function booking._pvc_reservation_cancel_trg() returns trigger
language plpgsql security definer set search_path = ''
as $function$
declare v_plan jsonb; x jsonb; v_r jsonb; v_err text; v_det text;
begin
  if not booking._pvc_enabled() or not coalesce((booking._setting('partner_credit.auto_release_on_cancel', 'true'::jsonb) #>> '{}')::boolean, true) then return null; end if;
  if not exists (select 1 from booking.orders o where o.id = new.order_id and o.status in ('confirmed', 'completed') and o.external_source is null) then return null; end if;
  if booking._order_invoice_locked(new.order_id) then return null; end if;
  v_plan := booking._reservation_refund_plan(new.id);
  for x in select e from jsonb_array_elements(coalesce(v_plan -> 'payments', '[]'::jsonb)) e
            where booking._is_partner_method(e ->> 'method') order by (e ->> 'payment_id')::bigint loop
    begin
      v_r := booking._pvc_release_payment((x ->> 'payment_id')::bigint, x -> 'lines',
               'Varauksen peruutus (varaus #' || new.id || '): kumppanikortin käyttämätön arvo saldoksi', 'system', 'reservation_cancel', false);
    exception when others then
      -- peruutusta ei estetä; siirto tehdään tarvittaessa käsin (svc_release_partner_credit)
      get stacked diagnostics v_err = message_text, v_det = pg_exception_detail;
      v_r := jsonb_build_object('ok', false, 'skipped', 'error', 'error', coalesce(nullif(v_det, ''), sqlstate), 'message', v_err);
    end;
    if not coalesce((v_r ->> 'ok')::boolean, false) and coalesce(v_r ->> 'skipped', '') not in ('nothing_to_release', 'no_redeemed_claim', 'not_partner_payment', 'payment_not_paid') then
      insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
      values (auth.uid(), coalesce(booking._jwt_role(), 'service_role'), 'reservations', new.id::text, 'PARTNER_CREDIT_RELEASE_SKIPPED', null,
              v_r || jsonb_build_object('reservation_id', new.id, 'order_id', new.order_id));
    end if;
  end loop;
  return null;
end $function$;

-- Tilaus perutaan / vanhenee ennen vahvistusta → saldolla maksettu kuititon osuus palautetaan saldoon (kuten _checkout_release_gift_cards)
create function booking._pvc_orders_cancel_trg() returns trigger
language plpgsql security definer set search_path = ''
as $function$
declare pay record; led record; v_cid bigint; n int := 0;
begin
  for pay in select p.* from booking.payments p
              where p.order_id = new.id and p.status = 'paid' and booking._pvc_credit_id(p.raw) is not null
                and not exists (select 1 from booking.receipts rc where rc.payment_id = p.id)
              order by p.id for update loop
    v_cid := booking._pvc_credit_id(pay.raw);
    update booking.payments set status = 'cancelled', note = concat_ws(' | ', note, 'tilaus ' || new.status || ': osuus palautettu kumppanikortin saldoon') where id = pay.id;
    perform booking._pvc_apply(v_cid, pay.amount, 'return', new.id, pay.id, null, 'Tilaus ' || new.status || ' ennen vahvistusta – osuus palautettu saldoon', 'system', null, false);
    for led in select delta from booking.partner_voucher_credit_ledger where payment_id = pay.id and credit_id = v_cid and reason = 'forfeit' and delta < 0 loop
      perform booking._pvc_apply(v_cid, -led.delta, 'return', new.id, pay.id, null, 'Tilaus ' || new.status || ' – raukeava jäännös palautettu', 'system', null, false);
    end loop;
    n := n + 1;
  end loop;
  if n > 0 then perform booking._refresh_order_payment(new.id); end if;
  return null;
end $function$;

create trigger reservations_pvc_release after update of status on booking.reservations
  for each row when (new.status = 'cancelled' and old.status is distinct from new.status and old.status in ('pending', 'confirmed', 'completed'))
  execute function booking._pvc_reservation_cancel_trg();
create trigger orders_pvc_return after update of status on booking.orders
  for each row when (new.status in ('cancelled', 'expired') and old.status is distinct from new.status)
  execute function booking._pvc_orders_cancel_trg();

-- ============================================================
-- 4) tilauksen kumppaniosuus saldoksi (ydin svc- ja hallintafunktioille)
-- ============================================================
create function booking._pvc_release_order(p_order_id bigint, p_claim_id bigint, p_amount numeric, p_reason text, p_actor text, p_context text, p_preview boolean,
                                            p_allow_checked_in boolean default false)
returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  o booking.orders; vc booking.voucher_claims; r record; v_pids bigint[]; v_pid bigint; v_plans jsonb := '[]'::jsonb; v_warn jsonb := '[]'::jsonb;
  v_total numeric := 0; v_r jsonb; v_lines jsonb; v_free jsonb; v_left numeric; v_use numeric; l jsonb;
begin
  if coalesce(p_preview, true) then select * into o from booking.orders where id = p_order_id;
  else select * into o from booking.orders where id = p_order_id for update; end if;
  if not found then perform booking._err('order_not_found', 'Tilausta ei löydy'); end if;
  if o.external_source is not null then perform booking._err('order_not_editable', 'Tuodun (Johku) tilauksen kumppanikorttia ei siirretä saldoksi'); end if;
  if booking._order_invoice_locked(o.id) then perform booking._err('order_invoiced', 'Tilaus on laskutettu: rivejä ja maksuja ei voi muuttaa. Tee korjaus hyvityslaskulla.'); end if;
  if p_claim_id is not null then
    select * into vc from booking.voucher_claims where id = p_claim_id and order_id = o.id;
    if not found then perform booking._err('claim_not_found', 'Lunastuspyyntöä ei löydy tältä tilaukselta'); end if;
    if vc.status <> 'redeemed' or vc.payment_id is null then perform booking._err('claim_not_redeemed', 'Lunastuspyyntö ei ole lunastettu (tila ' || vc.status || ')'); end if;
    v_pids := array[vc.payment_id];
  else
    select coalesce(array_agg(p.id order by p.id), '{}') into v_pids from booking.payments p
     where p.order_id = o.id and booking._is_partner_method(p.method) and p.status in ('paid', 'partially_refunded')
       and (booking._pvc_credit_id(p.raw) is not null
            or exists (select 1 from booking.voucher_claims c where c.payment_id = p.id and c.status = 'redeemed'));
  end if;
  if cardinality(v_pids) = 0 then
    perform booking._err('nothing_to_release', 'Tilauksella ei ole lunastettua kumppanikorttia, jonka arvon voisi siirtää saldoksi');
  end if;
  if p_amount is not null and cardinality(v_pids) > 1 then
    perform booking._err('amount_needs_claim', 'Osasummalle anna myös lunastuspyyntö (p_claim_id)');
  end if;
  -- varaukset, joita kumppaniosuus koskee: sisäänkirjattua ei siirretä, voimassa oleva perutaan ensin
  for r in select distinct res.id, res.status, res.starts_at, res.ends_at, res.checkin_at
             from booking.payment_lines pl
             join booking.order_items oi on oi.id = pl.order_item_id
             join booking.reservations res on res.order_item_id = coalesce(oi.parent_item_id, oi.id)
            where pl.payment_id = any (v_pids) and booking._pl_cap(pl.id) > 0.004
            order by res.id loop
    if r.checkin_at is not null then
      -- henkilökunta merkitsee käynnin (completed) aina checkin_at:lla; ohitus vain erikseen pyydettäessä (p_allow_checked_in)
      if not coalesce(p_allow_checked_in, false) then
        perform booking._err('reservation_used', 'Varaukselle #' || r.id || ' on merkitty käynti (sisäänkirjaus): käytettyä arvoa ei siirretä saldoksi. Jos asiakas ei oikeasti käyttänyt vuoroa, aja uudelleen p_allow_checked_in => true.');
      end if;
      v_warn := v_warn || jsonb_build_object('code', 'reservation_checked_in', 'reservation_id', r.id, 'checkin_at', r.checkin_at);
    end if;
    if r.status in ('pending', 'confirmed') and r.ends_at > now() then
      perform booking._err('reservation_active', 'Varaus #' || r.id || ' on voimassa: peru varaus ensin (svc_cancel_booking), jolloin arvo siirtyy saldoksi automaattisesti');
    end if;
    if r.status not in ('cancelled', 'expired') then
      v_warn := v_warn || jsonb_build_object('code', 'reservation_not_cancelled', 'reservation_id', r.id, 'status', r.status, 'starts_at', r.starts_at);
    end if;
  end loop;
  foreach v_pid in array v_pids loop
    v_lines := null;
    if p_amount is not null then
      if p_amount <= 0 or p_amount <> round(p_amount, 2) then perform booking._err('invalid_amount', 'Virheellinen summa'); end if;
      v_free := booking._payment_free_lines(v_pid);
      if p_amount > coalesce((v_free ->> 'amount')::numeric, 0) + 0.004 then
        perform booking._err('amount_exceeds_free', format('Siirrettävissä enintään %s €', coalesce((v_free ->> 'amount')::numeric, 0)));
      end if;
      v_lines := '[]'::jsonb; v_left := p_amount;
      for l in select * from jsonb_array_elements(coalesce(v_free -> 'lines', '[]'::jsonb)) loop
        exit when v_left <= 0.004;
        v_use := least((l ->> 'amount')::numeric, v_left);
        v_lines := v_lines || jsonb_build_object('payment_line_id', (l ->> 'payment_line_id')::bigint, 'amount', v_use);
        v_left := v_left - v_use;
      end loop;
    end if;
    v_r := booking._pvc_release_payment(v_pid, v_lines, p_reason, p_actor, p_context, coalesce(p_preview, true));
    if not coalesce((v_r ->> 'ok')::boolean, false) then
      perform booking._err(coalesce(v_r ->> 'skipped', 'error'), case v_r ->> 'skipped'
        when 'nothing_to_release' then 'Kumppanimaksussa ei ole siirrettävää (jo hyvitetty tai siirretty saldoksi)'
        when 'no_redeemed_claim' then 'Maksulla ei ole lunastettua kumppanikoodia'
        when 'unsupported_source' then 'Myyjä ei ole Elämyslahjat, Kokemuskauppa tai Offerilla'
        when 'credit_cancelled' then 'Koodin saldo on mitätöity'
        when 'own_card_code' then 'Koodi on oman lahjakortin koodi'
        when 'source_mismatch' then 'Koodilla on jo saldo eri myyjältä'
        when 'payment_not_paid' then 'Kumppanimaksu ei ole maksettu-tilassa'
        when 'amount_exceeds_refundable' then 'Summa ylittää maksun hyvitettävissä olevan osuuden'
        else 'Siirto saldoksi ei onnistu (' || coalesce(v_r ->> 'skipped', 'tuntematon') || ')' end);
    end if;
    v_plans := v_plans || jsonb_build_array(v_r);
    v_total := v_total + (v_r ->> 'amount')::numeric;
  end loop;
  return jsonb_build_object('ok', true, 'preview', coalesce(p_preview, true), 'order_id', o.id, 'order_no', o.order_no, 'customer_id', o.customer_id,
    'customer_name', (select cu.name from booking.customers cu where cu.id = o.customer_id),
    'order_status', (select status from booking.orders where id = o.id), 'payment_status', (select payment_status from booking.orders where id = o.id),
    'total', v_total, 'payments', v_plans, 'warnings', v_warn, 'valid_months', booking._pvc_valid_months(), 'partial_use', booking._pvc_partial_use(),
    'customer_notified', false);
end $function$;

-- ============================================================
-- 5) svc-funktiot (Asiakaspalvelu; vain service_role)
-- ============================================================
create function booking.svc_release_partner_credit(p_order_no bigint, p_note text, p_actor text, p_preview boolean default true,
                                                   p_idempotency_key text default null, p_claim_id bigint default null, p_amount numeric default null,
                                                   p_allow_checked_in boolean default false)
returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_actor text; v_note text; v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), ''); v_preview boolean := coalesce(p_preview, true);
  o booking.orders; v_req jsonb; v_prev jsonb; v_out jsonb; v_mail0 bigint; v_mail1 bigint; v_codes text;
begin
  v_actor := booking._svc_bot_args(p_note, p_actor);
  v_note := btrim(p_note);
  if char_length(v_note) > 500 then perform booking._err('note_too_long', 'Syy saa olla enintään 500 merkkiä'); end if;
  if char_length(v_actor) > 100 then perform booking._err('invalid_actor', 'p_actor enintään 100 merkkiä'); end if;
  if v_key is not null and (char_length(v_key) > 100 or v_key !~ '^[A-Za-z0-9_.:-]+$') then
    perform booking._err('invalid_param', 'Idempotenssiavain: enintään 100 merkkiä (A-Z, a-z, 0-9, _ . : -)');
  end if;
  if not v_preview and v_key is null then perform booking._err('key_required', 'Anna idempotenssiavain (p_idempotency_key), kun p_preview = false'); end if;
  if not booking._pvc_enabled() then perform booking._err('partner_credit_disabled', 'Kumppanikortin saldo ei ole käytössä (partner_credit.enabled)'); end if;
  select * into o from booking.orders where order_no = p_order_no;
  if not found then perform booking._err('order_not_found', 'Tilausta ei löydy'); end if;
  v_req := jsonb_build_object('claim_id', p_claim_id, 'amount', p_amount, 'allow_checked_in', coalesce(p_allow_checked_in, false));
  if v_key is not null and not v_preview then
    select * into o from booking.orders where id = o.id for update;
    v_prev := o.external_meta -> 'pvc_release_keys' -> v_key;
    if v_prev is not null then
      if v_prev -> 'req' is not distinct from v_req then
        return v_prev - 'req' || jsonb_build_object('ok', true, 'idempotent', true, 'preview', false);
      end if;
      perform booking._err('idempotency_conflict', 'Idempotenssiavain on jo käytetty eri parametreilla');
    end if;
  end if;
  if v_preview then
    return booking._pvc_release_order(o.id, p_claim_id, p_amount, v_note, v_actor, 'svc_release_partner_credit', true, coalesce(p_allow_checked_in, false)) || jsonb_build_object('idempotent', false);
  end if;
  select count(*) into v_mail0 from booking.email_outbox;
  v_out := booking._pvc_release_order(o.id, p_claim_id, p_amount, v_note, v_actor, 'svc_release_partner_credit', false, coalesce(p_allow_checked_in, false));
  select count(*) into v_mail1 from booking.email_outbox;
  if v_mail1 is distinct from v_mail0 then perform booking._err('email_guard', 'Odottamaton sähköpostijono: toiminto peruttu'); end if;
  select string_agg((x ->> 'source_label') || ' ' || (x ->> 'code_masked') || ' ' || (x ->> 'amount') || ' €', ', ') into v_codes
    from jsonb_array_elements(v_out -> 'payments') x;
  perform booking._svc_bot_note(o.id, v_actor, 'kumppanikortin käyttämätön arvo siirretty asiakkaan saldoksi (' || coalesce(v_codes, '') || '). Syy: ' || v_note);
  perform booking._svc_bot_audit('SVC_RELEASE_PARTNER_CREDIT', 'orders', o.id::text, null,
    v_out || jsonb_build_object('by', v_actor, 'note', v_note, 'idempotency_key', v_key));
  v_out := v_out || jsonb_build_object('idempotent', false);
  if v_key is not null then
    update booking.orders
       set external_meta = coalesce(external_meta, '{}'::jsonb)
             || jsonb_build_object('pvc_release_keys', coalesce(external_meta -> 'pvc_release_keys', '{}'::jsonb)
                  || jsonb_build_object(v_key, v_out || jsonb_build_object('req', v_req, 'at', now(), 'by', v_actor)))
     where id = o.id;
  end if;
  return v_out;
end $function$;

create function booking.svc_apply_partner_credit(p_order_no bigint, p_code text, p_note text, p_actor text, p_amount numeric default null,
                                                 p_preview boolean default true, p_idempotency_key text default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare
  v_actor text; v_note text; v_key text := nullif(btrim(coalesce(p_idempotency_key, '')), ''); v_preview boolean := coalesce(p_preview, true);
  o booking.orders; c booking.partner_voucher_credits; v_norm text := booking.gift_code_norm(p_code); v_req jsonb; v_prev jsonb; v_res jsonb; v_out jsonb;
begin
  v_actor := booking._svc_bot_args(p_note, p_actor);
  v_note := btrim(p_note);
  if char_length(v_note) > 500 then perform booking._err('note_too_long', 'Syy saa olla enintään 500 merkkiä'); end if;
  if char_length(v_actor) > 100 then perform booking._err('invalid_actor', 'p_actor enintään 100 merkkiä'); end if;
  if v_key is not null and (char_length(v_key) > 100 or v_key !~ '^[A-Za-z0-9_.:-]+$') then
    perform booking._err('invalid_param', 'Idempotenssiavain: enintään 100 merkkiä (A-Z, a-z, 0-9, _ . : -)');
  end if;
  if not v_preview and v_key is null then perform booking._err('key_required', 'Anna idempotenssiavain (p_idempotency_key), kun p_preview = false'); end if;
  select * into o from booking.orders where order_no = p_order_no;
  if not found then perform booking._err('order_not_found', 'Tilausta ei löydy'); end if;
  select * into c from booking.partner_voucher_credits where code = v_norm and status <> 'cancelled';
  if not found then perform booking._err('credit_not_found', 'Koodilla ei ole kumppanikortin saldoa'); end if;
  v_req := jsonb_build_object('credit_id', c.id, 'amount', p_amount);
  if v_key is not null and not v_preview then
    select * into o from booking.orders where id = o.id for update;
    v_prev := o.external_meta -> 'pvc_apply_keys' -> v_key;
    if v_prev is not null then
      if v_prev -> 'req' is not distinct from v_req then
        return v_prev - 'req' || jsonb_build_object('ok', true, 'idempotent', true, 'preview', false);
      end if;
      perform booking._err('idempotency_conflict', 'Idempotenssiavain on jo käytetty eri parametreilla');
    end if;
  end if;
  if v_preview then
    begin
      v_res := booking._pvc_redeem(o.id, c.id, p_amount, v_note, false, v_actor);
      raise exception using errcode = 'P0385', message = 'booking_385 preview';
    exception when sqlstate 'P0385' then
      null;   -- esikatselu: kaikki muutokset perutaan, tulos jää muuttujaan
    end;
    return v_res || jsonb_build_object('preview', true, 'idempotent', false, 'code_masked', booking._vc_mask(c.code), 'credit_balance_before', c.balance, 'credit_valid_to', c.valid_to);
  end if;
  v_res := booking._pvc_redeem(o.id, c.id, p_amount, v_note, false, v_actor);
  perform booking._svc_bot_note(o.id, v_actor, 'maksettu kumppanikortin saldolla ' || (v_res ->> 'amount') || ' € (' || booking._vc_source_label(c.source) || ' ' || booking._vc_mask(c.code) || '). Syy: ' || v_note);
  perform booking._svc_bot_audit('SVC_APPLY_PARTNER_CREDIT', 'orders', o.id::text, null,
    v_res || jsonb_build_object('by', v_actor, 'note', v_note, 'idempotency_key', v_key, 'code_masked', booking._vc_mask(c.code)));
  v_out := v_res || jsonb_build_object('preview', false, 'idempotent', false, 'code_masked', booking._vc_mask(c.code), 'credit_balance_before', c.balance);
  if v_key is not null then
    update booking.orders
       set external_meta = coalesce(external_meta, '{}'::jsonb)
             || jsonb_build_object('pvc_apply_keys', coalesce(external_meta -> 'pvc_apply_keys', '{}'::jsonb)
                  || jsonb_build_object(v_key, v_out || jsonb_build_object('req', v_req, 'at', now(), 'by', v_actor)))
     where id = o.id;
  end if;
  return v_out;
end $function$;

create function booking._pvc_json(c booking.partner_voucher_credits, p_reveal boolean) returns jsonb
language sql stable security definer set search_path = ''
as $function$
  select jsonb_build_object('id', c.id, 'code', case when p_reveal then c.code end, 'code_masked', booking._vc_mask(c.code),
    'source', c.source, 'source_label', booking._vc_source_label(c.source), 'payment_method', booking._vc_method(c.source),
    'status', booking._pvc_eff_status(c), 'balance', c.balance, 'released_total', c.released_total, 'valid_to', c.valid_to,
    'claim_id', c.claim_id, 'origin_order_id', c.origin_order_id, 'origin_order_no', (select o.order_no from booking.orders o where o.id = c.origin_order_id),
    'customer', (select jsonb_build_object('id', cu.id, 'name', cu.name, 'email', cu.email) from booking.customers cu where cu.id = c.customer_id),
    'created_at', c.created_at, 'updated_at', c.updated_at,
    'last_used_at', (select max(l.at) from booking.partner_voucher_credit_ledger l where l.credit_id = c.id and l.reason = 'redemption'))
$function$;

create function booking._pvc_ledger_json(p_credit bigint) returns jsonb
language sql stable security definer set search_path = ''
as $function$
  select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'at', l.at, 'reason', l.reason, 'delta', l.delta, 'balance_after', l.balance_after,
           'order_no', (select o.order_no from booking.orders o where o.id = l.order_id), 'payment_id', l.payment_id, 'refund_id', l.refund_id,
           'note', l.note, 'actor', l.actor) order by l.id), '[]'::jsonb)
    from booking.partner_voucher_credit_ledger l where l.credit_id = p_credit
$function$;

create function booking.svc_get_partner_credit(p_code text default null, p_order_no bigint default null, p_customer_id bigint default null)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $function$
declare v_norm text := nullif(booking.gift_code_norm(p_code), ''); v_oid bigint;
begin
  if v_norm is null and p_order_no is null and p_customer_id is null then perform booking._err('invalid_param', 'Anna p_code, p_order_no tai p_customer_id'); end if;
  if p_order_no is not null then select id into v_oid from booking.orders where order_no = p_order_no; end if;
  return jsonb_build_object('ok', true, 'enabled', booking._pvc_enabled(), 'valid_months', booking._pvc_valid_months(), 'partial_use', booking._pvc_partial_use(),
    'credits', coalesce((select jsonb_agg(booking._pvc_json(c, true) || jsonb_build_object('ledger', booking._pvc_ledger_json(c.id)) order by c.id)
      from booking.partner_voucher_credits c
     where (v_norm is null or c.code = v_norm)
       and (p_order_no is null or c.origin_order_id = v_oid
            or exists (select 1 from booking.partner_voucher_credit_ledger l where l.credit_id = c.id and l.order_id = v_oid))
       and (p_customer_id is null or c.customer_id = p_customer_id)), '[]'::jsonb));
end $function$;

-- ============================================================
-- 6) hallinta
-- ============================================================
create function booking.admin_list_partner_credits(p_search text default null, p_status text default null, p_limit integer default 50, p_offset integer default 0)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $function$
declare v_s text := nullif(btrim(coalesce(p_search, '')), ''); v_norm text; v_total int; v_rows jsonb;
begin
  if not booking.is_staff() then perform booking._err('forbidden', 'Ei oikeuksia'); end if;
  if p_status is not null and p_status not in ('active', 'used', 'expired', 'cancelled', 'has_balance') then perform booking._err('invalid_status', 'Tuntematon tila'); end if;
  v_norm := booking.gift_code_norm(v_s);
  with f as (
    select c.id from booking.partner_voucher_credits c
      left join booking.customers cu on cu.id = c.customer_id
      left join booking.orders o on o.id = c.origin_order_id
     where (v_s is null or c.code = v_norm or (char_length(v_norm) >= 4 and c.code like '%' || v_norm)
            or cu.name ilike '%' || v_s || '%' or cu.email ilike '%' || v_s || '%' or o.order_no::text = v_s)
       and (p_status is null or (p_status = 'has_balance' and booking._pvc_eff_status(c) = 'active') or booking._pvc_eff_status(c) = p_status)
  )
  select (select count(*) from f), coalesce((select jsonb_agg(booking._pvc_json(c, false) order by c.id desc)
            from booking.partner_voucher_credits c
           where c.id in (select f.id from f order by f.id desc limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0))), '[]'::jsonb)
    into v_total, v_rows;
  return jsonb_build_object('ok', true, 'total', v_total, 'rows', v_rows,
    'settings', jsonb_build_object('enabled', booking._pvc_enabled(), 'valid_months', booking._pvc_valid_months(), 'partial_use', booking._pvc_partial_use(),
                                   'auto_release_on_cancel', coalesce((booking._setting('partner_credit.auto_release_on_cancel', 'true'::jsonb) #>> '{}')::boolean, true)));
end $function$;

create function booking.admin_get_partner_credit(p_id bigint default null, p_code text default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare c booking.partner_voucher_credits;
begin
  if not booking.is_staff() then perform booking._err('forbidden', 'Ei oikeuksia'); end if;
  if p_id is not null then select * into c from booking.partner_voucher_credits where id = p_id;
  else select * into c from booking.partner_voucher_credits where code = booking.gift_code_norm(p_code); end if;
  if not found then perform booking._err('not_found', 'Saldoa ei löydy'); end if;
  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
  values (auth.uid(), booking._jwt_role(), 'partner_voucher_credits', c.id::text, 'REVEAL', null, jsonb_build_object('code_masked', booking._vc_mask(c.code)));
  return jsonb_build_object('ok', true, 'credit', booking._pvc_json(c, true), 'ledger', booking._pvc_ledger_json(c.id));
end $function$;

create function booking.admin_partner_credit_release(p_order_id bigint, p_claim_id bigint default null, p_note text default null,
                                                     p_preview boolean default true, p_amount numeric default null, p_allow_checked_in boolean default false)
returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  perform booking._require_permission('payments.manage');
  if not booking._pvc_enabled() then perform booking._err('partner_credit_disabled', 'Kumppanikortin saldo ei ole käytössä'); end if;
  if not coalesce(p_preview, true) and v_note is null then perform booking._err('note_required', 'Anna syy'); end if;
  if char_length(coalesce(v_note, '')) > 500 then perform booking._err('note_too_long', 'Syy saa olla enintään 500 merkkiä'); end if;
  return booking._pvc_release_order(p_order_id, p_claim_id, p_amount, coalesce(v_note, 'Hallinta: kumppanikortin käyttämätön arvo saldoksi'),
                                    'staff:' || coalesce(auth.uid()::text, 'unknown'), 'admin_partner_credit_release', coalesce(p_preview, true),
                                    coalesce(p_allow_checked_in, false));
end $function$;

create function booking.admin_partner_credit_apply(p_order_id bigint, p_code text, p_amount numeric default null, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $function$
declare c booking.partner_voucher_credits;
begin
  perform booking._require_permission('payments.manage');
  select * into c from booking.partner_voucher_credits where code = booking.gift_code_norm(p_code) and status <> 'cancelled';
  if not found then perform booking._err('credit_not_found', 'Koodilla ei ole kumppanikortin saldoa'); end if;
  return booking._pvc_redeem(p_order_id, c.id, p_amount, coalesce(nullif(btrim(coalesce(p_note, '')), ''), 'Hallinta'), false,
                             'staff:' || coalesce(auth.uid()::text, 'unknown'));
end $function$;

-- ============================================================
-- 7) muutetut olemassa olevat funktiot (pohja: tuotannon def, md5 tarkistettu esitarkistuksessa)
-- ============================================================
-- public_check_gift_card
CREATE OR REPLACE FUNCTION booking.public_check_gift_card(p_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare g booking.gift_cards; v_norm text := booking.gift_code_norm(p_code); v_eff text; v_red boolean; v_why text; v_pc jsonb;
begin
  if booking._gc_rl_blocked() then
    return jsonb_build_object('ok', false, 'code', 'rate_limited', 'message', 'Liian monta yritystä, yritä hetken kuluttua uudelleen');
  end if;
  -- booking_385: kumppanilahjakortin saldo (sama koodi) näytetään kuin oma arvokortti (partner_credit = true)
  v_pc := booking._pvc_public_json(v_norm);
  if v_pc is not null then
    perform booking._gc_log('ok');
    return v_pc;
  end if;
  if v_norm !~ '^[A-Z0-9]{12}$' then
    perform booking._gc_log('invalid');
    return jsonb_build_object('ok', false, 'code', 'invalid_code', 'message', 'Koodia ei löydy tai se ei ole käytettävissä');
  end if;
  select * into g from booking.gift_cards where code = v_norm;
  if not found or g.status in ('cancelled', 'pending_payment', 'suspended') then   -- booking_345: hyvityksessä oleva kortti ei käytettävissä
    perform booking._gc_log('invalid');
    return jsonb_build_object('ok', false, 'code', 'invalid_code', 'message', 'Koodia ei löydy tai se ei ole käytettävissä');
  end if;
  perform booking._gc_log('ok');
  v_eff := case when g.status = 'active' and g.valid_to is not null and g.valid_to < booking._gc_today() then 'expired' else g.status end;
  v_why := case when not booking._gc_flag('gift_cards.redeem_enabled') then 'redeem_disabled'
                when g.source = 'johku' and not booking._gc_flag('gift_cards.johku_cards_redeemable') then 'johku_cards_closed'
                when v_eff = 'expired' then 'expired' when v_eff = 'used' or g.balance <= 0 then 'empty'
                when v_eff = 'pending_verification' or not g.balance_verified then 'verification_pending' end;
  v_red := v_why is null and v_eff = 'active';
  return jsonb_build_object('ok', true, 'code', booking.gift_code_fmt(g.code), 'type', g.kind, 'package_code', g.package_code,
    'package_name', (select p.name from booking.gift_card_packages p where p.code = g.package_code), 'status', v_eff,
    'initial_amount', g.initial_amount, 'balance', g.balance, 'currency', g.currency, 'valid_to', g.valid_to, 'redeemable', v_red, 'not_redeemable_reason', v_why,
    'balance_verified', g.balance_verified, 'restrictions', booking._gc_rules_json(g.package_code));  -- booking_330
end $function$
;

-- public_apply_gift_card
CREATE OR REPLACE FUNCTION booking.public_apply_gift_card(p_token uuid, p_code text, p_amount numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare o booking.orders; g booking.gift_cards; v_norm text := booking.gift_code_norm(p_code); v_res jsonb; v_detail text; v_msg text; v_pc bigint;
begin
  if booking._gc_rl_blocked() then
    return jsonb_build_object('ok', false, 'code', 'rate_limited', 'message', 'Liian monta yritystä, yritä hetken kuluttua uudelleen');
  end if;
  select * into o from booking.orders where public_token = p_token;
  if not found then
    perform booking._gc_log('invalid');
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Tilausta ei löydy');
  end if;
  -- booking_385: kumppanilahjakortin saldo (sama koodi kuin kumppanin kortti) maksetaan kuin oma lahjakortti; maksutapa partner_voucher_<myyjä>
  if not exists (select 1 from booking.gift_cards x where x.code = v_norm) and booking._pvc_enabled() then
    select pc.id into v_pc from booking.partner_voucher_credits pc where pc.code = v_norm and pc.status <> 'cancelled';
    if v_pc is not null then
      begin
        v_res := booking._pvc_redeem(o.id, v_pc, p_amount, 'Verkkokauppa', true, 'customer');
      exception when sqlstate 'BK001' then
        get stacked diagnostics v_detail = pg_exception_detail, v_msg = message_text;
        perform booking._gc_log('ok');
        return jsonb_build_object('ok', false, 'code', coalesce(v_detail, 'error'), 'message', v_msg);
      end;
      perform booking._gc_log('ok');
      return jsonb_build_object('ok', true, 'amount', v_res -> 'amount', 'balance', v_res -> 'balance', 'gift_card', v_res -> 'gift_card', 'payment_id', v_res -> 'payment_id',
        'order_confirmed', v_res -> 'confirmed', 'remaining', v_res -> 'remaining', 'partner_credit', true) || booking._checkout_state_json(o.id);
    end if;
  end if;
  select * into g from booking.gift_cards where code = v_norm and v_norm ~ '^[A-Z0-9]{12}$';
  if not found or g.status in ('cancelled', 'pending_payment') then
    perform booking._gc_log('invalid');
    return jsonb_build_object('ok', false, 'code', 'invalid_code', 'message', 'Koodia ei löydy tai se ei ole käytettävissä');
  end if;
  begin
    v_res := booking._gc_redeem(o.id, g.id, p_amount, 'Verkkokauppa', true);
  exception when sqlstate 'BK001' then
    get stacked diagnostics v_detail = pg_exception_detail, v_msg = message_text;
    perform booking._gc_log('ok');
    return jsonb_build_object('ok', false, 'code', coalesce(v_detail, 'error'), 'message', v_msg);
  end;
  perform booking._gc_log('ok');
  return jsonb_build_object('ok', true, 'amount', v_res -> 'amount', 'balance', v_res -> 'balance', 'gift_card', (v_res -> 'gift_card') - 'id', 'payment_id', v_res -> 'payment_id',
    'order_confirmed', v_res -> 'confirmed', 'remaining', v_res -> 'remaining') || booking._checkout_state_json(o.id);
end $function$
;

-- public_submit_voucher_claim
CREATE OR REPLACE FUNCTION booking.public_submit_voucher_claim(p_token uuid, p_code text, p_source text, p_order_item_id bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare o booking.orders; v_norm text := booking.gift_code_norm(p_code); v_src text := lower(btrim(coalesce(p_source, ''))); c booking.voucher_claims; ex booking.voucher_claims; cu booking.customers;
        v_guess jsonb; v_unpaid numeric; v_n int; v_max int; v_res bigint; v_detail text; v_msg text;
begin
  if booking._gc_rl_blocked() then return jsonb_build_object('ok', false, 'code', 'rate_limited', 'message', 'Liian monta yritystä, yritä hetken kuluttua uudelleen'); end if;
  if not booking._gc_flag('voucher_claims.enabled') then return jsonb_build_object('ok', false, 'code', 'voucher_claims_disabled', 'message', 'Kumppanilahjakorttien lunastus verkossa ei ole vielä käytössä'); end if;
  if p_token is null or not booking._order_rl('vcsub', p_token, 30, 10) then return jsonb_build_object('ok', false, 'code', 'rate_limited', 'message', 'Liian monta yritystä, yritä hetken kuluttua uudelleen'); end if;
  begin
    select * into o from booking.orders where public_token = p_token for update;
    if not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
    if booking._order_invoice_locked(o.id) then perform booking._err('order_invoiced', 'Tilaus on laskutettu: rivejä ja maksuja ei voi muuttaa. Tee korjaus hyvityslaskulla.'); end if;
    if v_src not in ('elamyslahjat', 'kokemuskauppa', 'offerilla') then perform booking._err('invalid_source', 'Valitse lahjakortin myyjä (Kokemuskauppa, Offerilla tai Elämyslahjat)'); end if;
    if v_norm !~ '^[A-Z0-9]{6,24}$' then perform booking._err('invalid_code', 'Tarkista koodi'); end if;
    if o.external_source is not null or o.status not in ('pending', 'confirmed') then perform booking._err('order_not_editable', 'Tilaukselle ei voi kirjata maksua'); end if;
    if o.status = 'pending' and not exists (select 1 from booking.reservations r where r.order_id = o.id and r.status = 'pending' and r.hold_expires_at > now()) then perform booking._err('order_expired', 'Varaus on vanhentunut'); end if;
    if exists (select 1 from booking.order_items oi where oi.order_id = o.id and oi.kind = 'gift_card') then perform booking._err('gift_card_not_allowed', 'Lahjakortilla ei voi ostaa lahjakorttia'); end if;
    if exists (select 1 from booking.gift_cards g where g.code = v_norm and g.status not in ('cancelled', 'pending_payment')) then perform booking._err('use_own_card', 'Koodi on oma lahjakortti: käytä lahjakortin lunastusta'); end if;
    if p_order_item_id is not null and not exists (select 1 from booking.order_items oi where oi.id = p_order_item_id and oi.order_id = o.id) then perform booking._err('invalid_item', 'Tilausriviä ei löydy'); end if;
    v_unpaid := case when o.status = 'pending' then greatest(o.total_gross - (booking._order_balance(o.id) ->> 'net_paid')::numeric, 0) else (booking._order_balance(o.id) ->> 'unpaid')::numeric end;
    if v_unpaid <= 0 then perform booking._err('nothing_to_pay', 'Tilauksella ei ole maksettavaa'); end if;
    -- booking_385: koodilla on kumppanikortin saldoa → ei uutta lunastuspyyntöä; saldo käytetään lahjakorttina (public_apply_gift_card)
    if booking._pvc_enabled() and exists (select 1 from booking.partner_voucher_credits pc where pc.code = v_norm and pc.status = 'active' and pc.balance > 0
                                            and (pc.valid_to is null or pc.valid_to >= booking._gc_today())) then
      perform booking._err('partner_credit_available', 'Koodilla on käyttämätöntä saldoa: se käytetään suoraan lahjakorttina');
    end if;
    -- sama koodi jo aktiivisena tällä tilauksella -> idempotentti; muulla tilauksella tai jo lunastettu -> virhe
    select * into ex from booking.voucher_claims where code = v_norm and status in ('open', 'processing', 'redeemed') limit 1;
    if found then
      if ex.order_id = o.id and ex.status in ('open', 'processing') then
        perform booking._gc_log('ok');
        return jsonb_build_object('ok', true, 'already', true, 'claim_no', ex.id, 'status', 'open', 'source', ex.source, 'source_label', booking._vc_source_label(ex.source), 'code_masked', booking._vc_mask(ex.code), 'hold_until', null);
      end if;
      perform booking._err('code_already_claimed', 'Tämä koodi on jo käytössä toisella varauksella');
    end if;
    select count(*) into v_n from booking.voucher_claims where order_id = o.id and status in ('open', 'processing', 'problem');
    v_max := coalesce((booking._setting('voucher_claims.max_per_order', '10'::jsonb) #>> '{}')::int, 10);
    if v_n >= v_max then perform booking._err('too_many_claims', 'Liian monta lahjakoodia tilauksella'); end if;
    -- ongelmatilassa oleva pyyntö korvataan uudella koodilla/lähteellä
    update booking.voucher_claims set status = 'cancelled', resolved_at = now(), resolved_by = 'customer', notes = concat_ws(E'\n', notes, to_char(now() at time zone 'Europe/Helsinki', 'YYYY-MM-DD HH24:MI') || ' customer: korvattu uudella koodilla')
     where order_id = o.id and status = 'problem' and order_item_id is not distinct from p_order_item_id;
    v_guess := booking._vc_guess(v_norm);
    select * into cu from booking.customers where id = o.customer_id;
    select r.id into v_res from booking.reservations r where r.order_id = o.id and r.status in ('pending', 'confirmed') and r.hidden_at is null order by r.starts_at limit 1;
    insert into booking.voucher_claims(order_id, reservation_id, order_item_id, code, source, source_suggested, customer_name, customer_email, customer_phone, locale)
    values (o.id, v_res, p_order_item_id, v_norm, v_src, v_guess ->> 'source', cu.name, cu.email, cu.phone, case when o.locale in ('fi', 'en', 'sv') then o.locale else 'fi' end) returning * into c;
    perform booking._vc_keep_reserved(o.id);   -- booking_48: varaus ei vanhene pyynnön vuoksi (odottava varaus vahvistetaan, maksamaton saldo jää)
    -- booking_176: yksi varausvahvistus tilausta kohden. Lähettämätön tilausvahvistus ohitetaan; voucher_claim_received jonoon vain, jos tilauksella ei ole jo jonossa tai lähetettyä vahvistusta.
    update booking.email_outbox set status = 'skipped', last_error = 'booking_176: kumppanilahjakorttivaraus, vahvistus voucher_claim_received'
     where dedupe_key = 'order_confirmation:' || o.id and status = 'pending' and attempts = 0;
    if not exists (select 1 from booking.email_outbox e where e.order_id = o.id and e.kind = 'voucher_claim_received' and e.status in ('pending', 'sending', 'sent', 'dry_run', 'failed')) then
      perform booking._enqueue_email('voucher_claim_received', o.id, null, null, 'vcrecv:' || c.id, jsonb_build_object('claim_id', c.id));
    end if;
  exception when sqlstate 'BK001' then
    get stacked diagnostics v_detail = pg_exception_detail, v_msg = message_text;
    if v_detail in ('invalid_code', 'invalid_source', 'not_found') then perform booking._gc_log('invalid'); end if;
    return jsonb_build_object('ok', false, 'code', coalesce(v_detail, 'error'), 'message', v_msg);
  end;
  perform booking._gc_log('ok');
  return jsonb_build_object('ok', true, 'claim_no', c.id, 'status', 'open', 'source', c.source, 'source_label', booking._vc_source_label(c.source), 'code_masked', booking._vc_mask(c.code),
    'payment_method', booking._vc_method(c.source), 'payment_method_label', (select pm.label from booking.payment_methods pm where pm.code = booking._vc_method(c.source)),
    'hold_until', null, 'source_mismatch', (c.source_suggested is not null and c.source_suggested <> c.source and coalesce(v_guess ->> 'confidence', '') in ('high', 'medium')));
end $function$
;

-- payments_paid_trg
CREATE OR REPLACE FUNCTION booking.payments_paid_trg()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_info boolean;
begin
  if new.method = 'invoice' then
    return null;
  end if;
  v_info := false;
  if booking._acct_excluded(new.order_id, new.id) then
    return null;
  end if;
  perform booking._alloc_payment_lines(new.id);
  -- booking_385: kumppanikortin saldolla maksettu osuus kuten lahjakortti: kassassa (pending) kuitti vasta vahvistuksessa (orders_confirmed_mail_trg)
  if (new.method = 'gift_card' or booking._pvc_credit_id(new.raw) is not null) and exists (select 1 from booking.orders o where o.id = new.order_id and o.status = 'pending') then return null; end if;
  perform booking._on_payment_paid(new.id);
  return null;
end $function$
;

-- _expire_holds
CREATE OR REPLACE FUNCTION booking._expire_holds(p_space bigint DEFAULT NULL::bigint, p_except bigint DEFAULT NULL::bigint)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare n integer := 0; v_res_orders bigint[] := '{}'; v_orders bigint[] := '{}';
        v_maxwait int := booking._checkout_cfg_int('checkout_mobilepay_max_wait_minutes', 30, 0, 120);
        v_id bigint;
begin
  with e as (
    update booking.reservations r
       set status = 'cancelled', cancelled_at = coalesce(r.cancelled_at, now()), cancel_reason = coalesce(r.cancel_reason, 'hold_expired')
     where r.status = 'pending' and r.hold_expires_at <= now()
       and (p_space is null or r.space_id = p_space)
       and r.id is distinct from p_except
       and not (booking._order_mp_inflight(r.order_id) and r.hold_expires_at > now() - make_interval(mins => v_maxwait))
    returning r.order_id
  )
  select count(*), coalesce(array_agg(distinct order_id), '{}') into n, v_res_orders from e;
  if n > 0 then
    with o as (
      update booking.orders o set status = 'cancelled', cancelled_at = coalesce(o.cancelled_at, now())
       where o.id = any (v_res_orders) and o.status = 'pending' and o.payment_status in ('unpaid', 'pending', 'partially_paid')
         and not exists (select 1 from booking.reservations x where x.order_id = o.id and x.status in ('pending', 'confirmed'))
         and not exists (select 1 from booking.payments p where p.order_id = o.id and p.status in ('paid', 'partially_refunded', 'refunded')
                            and not ((p.method = 'gift_card' or booking._pvc_credit_id(p.raw) is not null) and not exists (select 1 from booking.receipts rc where rc.payment_id = p.id)))   -- booking_385: myös kumppanikortin saldo
      returning o.id
    )
    select coalesce(array_agg(id), '{}') into v_orders from o;
    if cardinality(v_orders) > 0 then
      update booking.payments set status = 'cancelled' where order_id = any (v_orders) and status = 'pending';
      perform booking._checkout_release_gift_cards(v_orders);
      foreach v_id in array v_orders loop
        perform booking._enqueue_unpaid_booking_email(v_id);
      end loop;
    end if;
  end if;
  -- lisäykset vahvistetussa tilauksessa: kapasiteetti ja rivi pois, tilausta ei peruta eikä viestiä lähde
  perform booking._release_unpaid_additions(null, null, 'hold_expired');
  return n;
end $function$
;

-- _cancel_unpaid_expired_orders
CREATE OR REPLACE FUNCTION booking._cancel_unpaid_expired_orders()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_id bigint; v_n int; n int := 0; v_ids bigint[] := '{}';
begin
  for v_id in
    select o.id from booking.orders o
     where o.status = 'expired'
       and o.payment_status in ('unpaid', 'pending')
       and o.external_source is null
       and o.hold_kind is not null
       and not exists (select 1 from booking.receipts rc where rc.order_id = o.id)
       and not exists (
         select 1 from booking.payments p
          where p.order_id = o.id and p.status in ('paid', 'partially_refunded', 'refunded')
            and not ((p.method = 'gift_card' or booking._pvc_credit_id(p.raw) is not null) and not exists (select 1 from booking.receipts rc where rc.payment_id = p.id)))   -- booking_385: myös kumppanikortin saldo
       and not exists (select 1 from booking.reservations r where r.order_id = o.id and r.status in ('confirmed', 'completed'))
       and not booking._order_mp_inflight(o.id)
       and not (coalesce(o.external_meta, '{}'::jsonb) ? 'booking_70')
     order by o.id
     for update of o
  loop
    update booking.reservations r
       set status = 'cancelled',
           cancelled_at = coalesce(r.cancelled_at, now()),
           cancel_reason = coalesce(r.cancel_reason, 'hold_expired'),
           external_meta = coalesce(r.external_meta, '{}'::jsonb) || jsonb_build_object('booking_70', jsonb_build_object(
             'prev_status', r.status, 'prev_cancel_reason', r.cancel_reason, 'prev_cancelled_at', r.cancelled_at))
     where r.order_id = v_id and r.status in ('expired', 'pending')
       and not (coalesce(r.external_meta, '{}'::jsonb) ? 'booking_70');
    update booking.payments p
       set status = 'cancelled',
           raw = coalesce(case when jsonb_typeof(p.raw) = 'object' then p.raw end, '{}'::jsonb)
                || jsonb_build_object('booking_70', jsonb_build_object('prev_status', p.status))
     where p.order_id = v_id and p.status = 'pending'
       and not (coalesce(case when jsonb_typeof(p.raw) = 'object' then p.raw end, '{}'::jsonb) ? 'booking_70');
    update booking.orders o
       set status = 'cancelled',
           cancelled_at = coalesce(o.cancelled_at, now()),
           external_meta = coalesce(o.external_meta, '{}'::jsonb) || jsonb_build_object('booking_70', jsonb_build_object(
             'prev_status', o.status, 'prev_cancelled_at', o.cancelled_at, 'prev_payment_status', o.payment_status, 'at', now()))
     where o.id = v_id and o.status = 'expired'
       and o.external_source is null and o.hold_kind is not null;
    get diagnostics v_n = row_count;
    if v_n = 1 then n := n + 1; v_ids := v_ids || v_id; end if;
  end loop;
  if n > 0 then perform booking._checkout_release_gift_cards(v_ids); end if;
  return n;
end $function$
;


-- ============================================================
-- 8) oikeudet ja kommentit
-- ============================================================
revoke all on function booking._pvc_enabled() from public, anon, authenticated, service_role;
revoke all on function booking._pvc_credit_id(jsonb) from public, anon, authenticated, service_role;
revoke all on function booking._pvc_valid_months() from public, anon, authenticated, service_role;
revoke all on function booking._pvc_partial_use() from public, anon, authenticated, service_role;
revoke all on function booking._pvc_eff_status(booking.partner_voucher_credits) from public, anon, authenticated, service_role;
revoke all on function booking._pvc_apply(bigint, numeric, text, bigint, bigint, bigint, text, text, jsonb, boolean) from public, anon, authenticated, service_role;
revoke all on function booking._pvc_public_json(text) from public, anon, authenticated, service_role;
revoke all on function booking._pvc_release_payment(bigint, jsonb, text, text, text, boolean) from public, anon, authenticated, service_role;
revoke all on function booking._pvc_redeem(bigint, bigint, numeric, text, boolean, text) from public, anon, authenticated, service_role;
revoke all on function booking._pvc_reservation_cancel_trg() from public, anon, authenticated, service_role;
revoke all on function booking._pvc_orders_cancel_trg() from public, anon, authenticated, service_role;
revoke all on function booking._pvc_ledger_append_only_trg() from public, anon, authenticated, service_role;
revoke all on function booking._pvc_release_order(bigint, bigint, numeric, text, text, text, boolean, boolean) from public, anon, authenticated, service_role;
revoke all on function booking._pvc_json(booking.partner_voucher_credits, boolean) from public, anon, authenticated, service_role;
revoke all on function booking._pvc_ledger_json(bigint) from public, anon, authenticated, service_role;
revoke all on function booking.svc_release_partner_credit(bigint, text, text, boolean, text, bigint, numeric, boolean) from public, anon, authenticated;
revoke all on function booking.svc_apply_partner_credit(bigint, text, text, text, numeric, boolean, text) from public, anon, authenticated;
revoke all on function booking.svc_get_partner_credit(text, bigint, bigint) from public, anon, authenticated;
grant execute on function booking.svc_release_partner_credit(bigint, text, text, boolean, text, bigint, numeric, boolean) to service_role;
grant execute on function booking.svc_apply_partner_credit(bigint, text, text, text, numeric, boolean, text) to service_role;
grant execute on function booking.svc_get_partner_credit(text, bigint, bigint) to service_role;
revoke all on function booking.admin_list_partner_credits(text, text, integer, integer) from public, anon;
revoke all on function booking.admin_get_partner_credit(bigint, text) from public, anon;
revoke all on function booking.admin_partner_credit_release(bigint, bigint, text, boolean, numeric, boolean) from public, anon;
revoke all on function booking.admin_partner_credit_apply(bigint, text, numeric, text) from public, anon;
grant execute on function booking.admin_list_partner_credits(text, text, integer, integer) to authenticated, service_role;
grant execute on function booking.admin_get_partner_credit(bigint, text) to authenticated, service_role;
grant execute on function booking.admin_partner_credit_release(bigint, bigint, text, boolean, numeric, boolean) to authenticated, service_role;
grant execute on function booking.admin_partner_credit_apply(bigint, text, numeric, text) to authenticated, service_role;

comment on function booking.svc_release_partner_credit(bigint, text, text, boolean, text, bigint, numeric, boolean) is 'booking_385: kumppanilahjakortin käyttämätön arvo asiakkaan saldoksi jälkikäteen (esim. peruttu tilaus). p_preview default true; p_idempotency_key pakollinen kun p_preview = false. Hyvitysrivi (partner_credit_keep) + hyvityskuitti, ei asiakasviestiä. Merkitty käynti (checkin_at) estää, ellei p_allow_checked_in = true.';
comment on function booking.svc_apply_partner_credit(bigint, text, text, text, numeric, boolean, text) is 'booking_385: maksaa tilauksen kumppanikortin saldolla (maksutapa partner_voucher_<myyjä>). p_preview default true (muutokset perutaan).';
comment on function booking.svc_get_partner_credit(text, bigint, bigint) is 'booking_385: kumppanikortin saldot koodilla, tilausnumerolla tai asiakkaalla (sis. tapahtumat).';
comment on function booking._pvc_release_payment(bigint, jsonb, text, text, text, boolean) is 'booking_385: kumppanimaksun vapaa osuus saldoksi (hyvitysrivi provider manual / provider_status partner_credit_keep, notify_customer false). Palauttaa {skipped: syy} ohitettaville tapauksille.';
comment on function booking._pvc_redeem(bigint, bigint, numeric, text, boolean, text) is 'booking_385: saldon käyttö tilauksen maksuksi; payments.raw.partner_credit_id viittaa saldoon.';
comment on function booking.admin_list_partner_credits(text, text, integer, integer) is 'booking_385: hallinta – kumppanikorttien saldot (koodi peitettynä).';
comment on function booking.admin_get_partner_credit(bigint, text) is 'booking_385: hallinta – yksi saldo täydellä koodilla ja tapahtumilla (REVEAL kirjataan audit_logiin).';
comment on function booking.admin_partner_credit_release(bigint, bigint, text, boolean, numeric, boolean) is 'booking_385: hallinta – tilauksen kumppaniosuus saldoksi (payments.manage). p_preview default true.';
comment on function booking.admin_partner_credit_apply(bigint, text, numeric, text) is 'booking_385: hallinta – maksa tilaus kumppanikortin saldolla (payments.manage).';
