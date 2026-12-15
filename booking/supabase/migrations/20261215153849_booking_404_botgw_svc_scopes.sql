-- booking_404_botgw_svc_scopes (BOT-63): scopet svc.read ja svc.call sallituiksi ja Oton botin avaimelle (avain ei muutu).
-- Joonas 15.12.2026 klo 17.31 (t2110u). DEVissä bot_clients-rivejä ei ole -> päivitys 0 riviä.
alter table botgw.bot_clients drop constraint if exists bot_clients_scopes_known;
alter table botgw.bot_clients add constraint bot_clients_scopes_known check (scopes <@ array[
  'me', 'shifts.read', 'offers.respond', 'inbox.read', 'backlog.read', 'backlog.write', 'shifts.read_all', 'shifts.manage',
  'staff.read', 'staff.manage', 'unavailability.manage', 'proposals.write', 'newsletter.draft', 'sessions.close', 'sessions.read',
  'svc.read', 'svc.call']::text[]);

update botgw.bot_clients
   set scopes = (select array_agg(distinct s order by s) from unnest(scopes || array['svc.read', 'svc.call']) s),
       note = coalesce(note || ' | ', '') || 'booking_404 15.12.2026: svc.read+svc.call (Joonas t2110u)'
 where name = 'otto-grok-bot' and not ('svc.call' = any (scopes));
