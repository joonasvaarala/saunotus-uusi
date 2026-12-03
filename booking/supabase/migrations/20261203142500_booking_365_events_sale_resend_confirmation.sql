-- ============================================================
-- booking_365_events_sale_resend_confirmation: tapahtumamyynnin kytkin ja vahvistuksen uudelleenlähetys (UX-vaihe 3, osa 3; HALL-TAPAHTUMAT-01, HALL-TILAUS-06).
--  1) Tapahtumien ja koulutusten verkkomyynti (booking.settings 'events.sale_enabled', nyt true) tallennetaan asetuspolulla:
--     admin_save_settings sallii osion 'events_sale' ({sale_enabled boolean, confirm boolean}). Oikeus settings.edit (manager, admin).
--     Arvon vaihto (päälle tai pois) vaatii confirm = true, eikä sama arvo uudelleen tallennettaessa muuta mitään.
--     Toteutus: nykyinen admin_save_settings nimetään admin_save_settings_base_365:ksi (rungon tekstiä ei kopioida, joten muut osiot
--     toimivat tavu tavulta kuten ennen), ja uusi admin_save_settings käsittelee vain osion events_sale ja välittää loput perusfunktiolle.
--     Ei uusia asetusavaimia. admin_settings_bundle palauttaa 'events.sale_enabled' jo nyt settings-kentässä.
--  2) admin_resend_confirmation(p_order_id): henkilökunta (bookings.manage) jonottaa tilausvahvistuksen uudelleen asiakkaalle.
--     Vain vahvistettu tai suoritettu natiivitilaus, ei ulkoista eikä kumppanikoodin tilausta (niillä on oma viestinsä), ei peruttua.
--     Riviä ei lähetä tämä funktio: se lisää email_outbox-rivin (kind order_confirmation, dedupe order_confirmation:<id>:resend:<aika>),
--     jonka lähetys noudattaa samaa integration_config.resend.mode-tilaa kuin muutkin viestit (off = skipped, dry_run, live).
--     Sisältö muodostetaan lähetyshetken tilauksesta (ajantasainen). Enintään yksi uudelleenlähetys / tilaus / 2 min (resend_too_soon).
--     Audit: audit_log (table orders, action RESEND_CONFIRMATION; ei sähköpostiosoitetta). Näkyy tilauksen historiassa tekijän nimellä.
--     Ei automaattista lähetystä: vain tämä kutsu, ja se vaatii kirjautuneen henkilökunnan.
-- Rollback: rollbacks/20261203142500_booking_365_ROLLBACK.sql
-- ============================================================
set local lock_timeout = '5s';

-- 1) admin_save_settings: osio events_sale
alter function booking.admin_save_settings(text, jsonb) rename to admin_save_settings_base_365;
revoke all on function booking.admin_save_settings_base_365(text, jsonb) from public, anon, authenticated;
grant execute on function booking.admin_save_settings_base_365(text, jsonb) to service_role;
comment on function booking.admin_save_settings_base_365(text, jsonb) is 'booking_365: entinen admin_save_settings (booking_123 ja myöhemmät) sellaisenaan. Kutsutaan vain admin_save_settings-kääreestä.';

create function booking.admin_save_settings(p_section text, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_old boolean; v_new boolean;
begin
  if p_section is distinct from 'events_sale' then
    return booking.admin_save_settings_base_365(p_section, p);
  end if;
  perform booking._require_permission('settings.edit');
  perform booking._settings_ui_only(p, array['sale_enabled', 'confirm']);
  v_new := booking._settings_ui_bool(p -> 'sale_enabled', 'Tapahtumien ja koulutusten verkkomyynti on joko päällä tai pois');
  if p ? 'confirm' and jsonb_typeof(p -> 'confirm') <> 'boolean' then
    perform booking._err('invalid_value', 'Vahvistus on joko tosi tai epätosi');
  end if;
  select (s.value #>> '{}')::boolean into v_old from booking.settings s where s.key = 'events.sale_enabled' for update;
  if not found then perform booking._err('unknown_setting', 'Tuntematon asetus'); end if;
  if v_new is distinct from v_old then
    if coalesce((p ->> 'confirm')::boolean, false) is not true then
      perform booking._err('confirm_required', 'Vahvista verkkomyynnin muutos');
    end if;
    perform booking._settings_ui_put('events.sale_enabled', to_jsonb(v_new));
    insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, new_data)
    values (auth.uid(), booking._jwt_role(), 'settings', p_section, 'SETTINGS_SECTION', p);
  end if;
  return jsonb_build_object('ok', true, 'section', p_section, 'changed', v_new is distinct from v_old);
end $$;
comment on function booking.admin_save_settings(text, jsonb) is 'Asetussivu: yksi kortti kerrallaan. Ei kirjoita maksun, Procountorin, kalenterin tai sähköpostin live-tilaa eikä vastaanottajarajausta. Tekninen osio vain roolille admin. booking_365: osio events_sale (tapahtumien ja koulutusten verkkomyynti, vaatii confirm = true muutoksessa); muut osiot admin_save_settings_base_365:ssä.';
revoke all on function booking.admin_save_settings(text, jsonb) from public, anon;
grant execute on function booking.admin_save_settings(text, jsonb) to authenticated, service_role;

-- 2) admin_resend_confirmation
create function booking.admin_resend_confirmation(p_order_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  o booking.orders; v_email text; v_last timestamptz; v_dedupe text; v_id bigint; v_status text; v_mode text;
begin
  perform booking._require_permission('bookings.manage');
  select * into o from booking.orders where id = p_order_id for update;
  if not found then perform booking._err('not_found', 'Tilausta ei löydy'); end if;
  if o.external_source is not null then perform booking._err('external_order', 'Ulkoisen tilauksen vahvistusta ei lähetetä täältä'); end if;
  if o.status not in ('confirmed', 'completed') then perform booking._err('order_not_confirmed', 'Vahvistuksen voi lähettää vain vahvistetulle tilaukselle'); end if;
  if booking._vc_partner_order(o.id) then perform booking._err('partner_order', 'Kumppanikoodin tilaukselle lähtee oma vastaanottoviesti'); end if;
  select c.email into v_email from booking.customers c where c.id = o.customer_id;
  if v_email is null or not booking._valid_email(v_email) then
    return jsonb_build_object('ok', true, 'email_queued', false, 'reason', 'no_email');
  end if;
  select max(e.created_at) into v_last from booking.email_outbox e
   where e.order_id = o.id and e.kind = 'order_confirmation' and e.dedupe_key like 'order_confirmation:%:resend:%';
  if v_last is not null and v_last > now() - interval '2 minutes' then
    perform booking._err('resend_too_soon', 'Vahvistus lähetettiin juuri. Odota pari minuuttia.');
  end if;
  v_dedupe := 'order_confirmation:' || o.id || ':resend:' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISSUS');
  perform booking._enqueue_email('order_confirmation', o.id, null, null, v_dedupe);
  select e.id, e.status into v_id, v_status from booking.email_outbox e where e.dedupe_key = v_dedupe;
  if v_id is null then
    return jsonb_build_object('ok', true, 'email_queued', false, 'reason', 'not_queued');
  end if;
  select ic.mode into v_mode from booking.integration_config ic where ic.key = 'resend';
  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, new_data)
  values (auth.uid(), booking._jwt_role(), 'orders', o.id::text, 'RESEND_CONFIRMATION',
          jsonb_build_object('outbox_id', v_id, 'kind', 'order_confirmation', 'status', v_status));
  return jsonb_build_object('ok', true, 'email_queued', v_status in ('pending', 'sending', 'sent'), 'status', v_status, 'mode', coalesce(v_mode, 'off'), 'outbox_id', v_id);
end $$;
comment on function booking.admin_resend_confirmation(bigint) is 'booking_365: henkilökunta jonottaa tilausvahvistuksen uudelleen (email_outbox, order_confirmation). Lähetys noudattaa integration_config.resend.mode. Audit RESEND_CONFIRMATION.';
revoke all on function booking.admin_resend_confirmation(bigint) from public, anon;
grant execute on function booking.admin_resend_confirmation(bigint) to authenticated, service_role;
