-- booking_423_security_hardening
-- Tietoturva-analyysi 27.12.2026: SEC-01, SEC-05, SEC-09, SEC-11 (tietokantaosuudet).
-- Idempotentti. Ei datamuutoksia, ei cronia, ei vaultia, ei DROP-lauseita.
-- Ajo: ensin DEV (aoejjmfzulhkhxbehphs), tarkistus, sitten tuotanto (sxbofnuisemspgquoxyv).

begin;

-- ============================================================
-- SEC-01: sisäiset WhatsApp-/vuorotarjousfunktiot pois anon- ja authenticated-rooleilta
-- Kutsujat ovat vain SECURITY DEFINER -funktiot public.whatsapp_inbound_act ja
-- public.shift_offer_open_for_token (omistaja postgres, EXECUTE vain service_role).
-- shift-offer-engine käyttää service_role-avainta.
-- ============================================================
revoke all on function public._whatsapp_freeform(uuid, uuid) from public, anon, authenticated;
revoke all on function public._whatsapp_closed_offer_reply(uuid, uuid) from public, anon, authenticated;
revoke all on function public.shift_offer_recipient_state(uuid, uuid) from public, anon, authenticated;
grant execute on function public._whatsapp_freeform(uuid, uuid) to service_role;
grant execute on function public._whatsapp_closed_offer_reply(uuid, uuid) to service_role;
grant execute on function public.shift_offer_recipient_state(uuid, uuid) to service_role;

-- public.ops_health() jätetään tarkoituksella ennalleen:
-- ulkoinen valvonta (Varmistaja, Hetzner: uptime.sh ja sync_watch.sh) kutsuu sitä
-- julkisella anon-avaimella, ja funktio palauttaa vain ei-arkaluonteisia terveystietoja.
-- anon-oikeuden poisto rikkoisi valvonnan. Suojaus vaatisi valvonnan siirron omaan avaimeen.

-- ============================================================
-- SEC-05: kb-skeeman lukupolitiikat
-- ============================================================
alter policy "kb read active policies" on kb.policies
  using (status = 'active' and coalesce(internal, false) = false);

alter policy "backlog_categories_read" on kb.backlog_categories using ((select booking.is_staff()));
alter policy "backlog_notes_read"      on kb.backlog_notes      using ((select booking.is_staff()));
alter policy "backlog_owners_read"     on kb.backlog_owners     using ((select booking.is_staff()));
alter policy "backlog_tasks_read"      on kb.backlog_tasks      using ((select booking.is_staff()));
alter policy "feature_backlog_read"    on kb.feature_backlog    using ((select booking.is_staff()));
alter policy "kb read review items"    on kb.review_items       using ((select booking.is_staff()));

-- ============================================================
-- SEC-09: kiinteä search_path ja security_invoker
-- ============================================================
alter function public.set_updated_at() set search_path = '';
alter view booking.v_closure_wanted_blocks set (security_invoker = true);

-- ============================================================
-- SEC-11: vain selvästi sisäiset apufunktiot pois authenticated-roolilta
-- booking._text_has(text) jätetään ennalleen: RLS-politiikat booking.site_texts ja
-- booking.site_text_versions kutsuvat sitä authenticated-roolilla.
-- ============================================================
revoke all on function booking._privacy_acct_due(date, date) from public, anon, authenticated;
revoke all on function booking._privacy_invoice_snapshot(jsonb) from public, anon, authenticated;
revoke all on function booking._privacy_keep(jsonb, text[]) from public, anon, authenticated;
revoke all on function booking._text_bot_role() from public, anon, authenticated;
revoke all on function booking._text_is_service() from public, anon, authenticated;
grant execute on function booking._privacy_acct_due(date, date) to service_role;
grant execute on function booking._privacy_invoice_snapshot(jsonb) to service_role;
grant execute on function booking._privacy_keep(jsonb, text[]) to service_role;
grant execute on function booking._text_bot_role() to service_role;
grant execute on function booking._text_is_service() to service_role;

commit;

-- Tarkistukset:
-- select p.oid::regprocedure, has_function_privilege('anon', p.oid, 'EXECUTE') anon_x,
--        has_function_privilege('authenticated', p.oid, 'EXECUTE') auth_x,
--        has_function_privilege('service_role', p.oid, 'EXECUTE') svc_x
--   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--  where (n.nspname, p.proname) in (('public','_whatsapp_freeform'),('public','_whatsapp_closed_offer_reply'),
--        ('public','shift_offer_recipient_state'),('public','ops_health'),('booking','_privacy_acct_due'),
--        ('booking','_privacy_invoice_snapshot'),('booking','_privacy_keep'),('booking','_text_bot_role'),
--        ('booking','_text_is_service'),('booking','_text_has'));
-- select tablename, policyname, roles, qual from pg_policies where schemaname = 'kb'
--  and tablename in ('policies','backlog_categories','backlog_notes','backlog_owners','backlog_tasks','feature_backlog','review_items');
-- select proconfig from pg_proc where oid = 'public.set_updated_at()'::regprocedure;
-- select reloptions from pg_class where oid = 'booking.v_closure_wanted_blocks'::regclass;
