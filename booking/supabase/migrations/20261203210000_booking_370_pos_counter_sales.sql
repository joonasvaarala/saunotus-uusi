-- booking_370: Pikakassan tiskimyynti (HALL-KASSA-01/02, UX-vaihe 3 / osa 8), 3.12.2026.
-- Kolme uutta funktiota ja yksi uusi kytkin (oletus pois). Ei muutoksia olemassa oleviin funktioihin, triggereihin, tauluihin, hintoihin tai ALV:iin.
--   * booking.admin_pos_counter_options()          vain luku: kertoo käyttöliittymälle onko "Maksettu erillisellä päätteellä" käytössä.
--   * booking.admin_pos_link_qr(order_id)          maksulinkki pelkkänä QR-koodina: ei asiakasta, ei sähköpostia, ei outbox-riviä.
--                                                  Käyttää samaa _create_link_payment-polkua kuin admin_pos_send_link; ei kutsu _enqueue_email.
--   * booking.admin_pos_mark_paid_terminal(order_id, amount, reference)   "Maksettu erillisellä päätteellä": kirjaa maksun, kuitin ja vahvistaa kassatilauksen.
--       Vain kun settings.pos_external_terminal_enabled = true (uusi kytkin, oletus false → ei toimi ennen kuin Joonas kytkee päälle).
--       Rahaa EI liikuteta: summa on jo veloitettu erillisellä laitteella. Summan pitää täsmätä tilauksen kokonaissummaan; avoin verkkomaksu estää kirjauksen.
--       Ei asiakasviestiä. Kirjaus: payments (manual, card_terminal) → payment_mark_paid (sama polku kuin muissa maksuissa) → kuitti olemassa olevalla triggerillä.
-- SumUp-maksun kovaa suojaa (sumup_pos_apply: vain rajapinnan vahvistus) ei muuteta eikä kierretä.
-- Ei kosketa sulkudataan (space_blocks, closure_*). Kytkimiä receipt_auto_send, call_button_enabled, annual_card_sale_enabled ja Procountor-asetuksia ei kosketa.
-- Rollback: rollbacks/20261203210000_booking_370_ROLLBACK.sql

insert into booking.settings(key, value, description, is_public)
values ('pos_external_terminal_enabled', 'false'::jsonb, 'Pikakassa: "Maksettu erillisellä päätteellä" -toiminto päällä. Oletus pois.', false)
on conflict (key) do nothing;

create function booking.admin_pos_counter_options() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform booking._require_pos_operator();
  return jsonb_build_object('ok', true, 'link_qr', true,
    'external_terminal_enabled', booking._flag_on('pos_external_terminal_enabled'),
    'can_mark_external', booking._flag_on('pos_external_terminal_enabled') and booking.has_permission('pos.use'));
end $$;

create function booking.admin_pos_link_qr(p_order_id bigint) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare o booking.orders; v_pay jsonb; v_pid bigint; v_link jsonb;
begin
  perform booking._require_pos_operator();
  if p_order_id is null then perform booking._err('not_found', 'Kassatilausta ei löydy'); end if;
  select * into o from booking.orders where id = p_order_id and source_channel = 'pikakassa' for update;
  if not found then perform booking._err('not_found', 'Kassatilausta ei löydy'); end if;
  if o.status is distinct from 'pending' or o.payment_status not in ('unpaid', 'pending') then
    perform booking._err('order_not_editable', 'Tilaukselle ei voi luoda maksulinkkiä');
  end if;
  v_pay := booking._create_link_payment(o.id, null, 'pikakassa');
  v_pid := (v_pay ->> 'payment_id')::bigint;
  v_link := booking._link_json(v_pid);
  return jsonb_build_object('ok', true, 'payment_id', v_pid, 'link_path', v_link ->> 'link_path', 'amount', v_link -> 'amount', 'qr_only', true, 'email_queued', false);
end $$;

create function booking.admin_pos_mark_paid_terminal(p_order_id bigint, p_amount numeric, p_reference text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare o booking.orders; v_ref text := nullif(left(btrim(coalesce(p_reference, '')), 120), ''); v_pid bigint; v_res jsonb; rc record; v_actor text; v_line text;
begin
  perform booking._require_permission('pos.use');
  if not booking._flag_on('pos_external_terminal_enabled') then
    perform booking._err('external_terminal_disabled', 'Maksu erillisellä päätteellä ei ole käytössä');
  end if;
  if p_order_id is null then perform booking._err('not_found', 'Kassatilausta ei löydy'); end if;
  perform booking._counter_expire(p_order_id);
  select * into o from booking.orders where id = p_order_id and source_channel = 'pikakassa' for update;
  if not found then perform booking._err('not_found', 'Kassatilausta ei löydy'); end if;
  if o.status is distinct from 'pending' or o.payment_status not in ('unpaid', 'pending') then
    perform booking._err('order_not_editable', 'Tilausta ei voi merkitä maksetuksi (tila ei salli)');
  end if;
  if coalesce(o.total_gross, 0) <= 0 then perform booking._err('nothing_to_pay', '0 € tilausta ei merkitä maksetuksi'); end if;
  if p_amount is null or p_amount <> o.total_gross then
    perform booking._err('amount_mismatch', format('Summa ei täsmää tilauksen summaan (%s €)', o.total_gross));
  end if;
  if exists (select 1 from booking.payments p where p.order_id = o.id and p.status = 'pending' and p.provider <> 'manual') then
    perform booking._err('payment_in_progress', 'Tilauksella on avoin verkko- tai korttimaksu. Peruuta se ensin.');
  end if;

  insert into booking.payments(order_id, method, provider, provider_ref, status, amount, rounding, note, created_by)
  values (o.id, 'card_terminal', 'manual', 'pos-terminal:' || o.id::text, 'pending', o.total_gross, 0,
          left('Pikakassa: maksettu erillisellä päätteellä' || coalesce(' (' || v_ref || ')', ''), 500), auth.uid())
  returning id into v_pid;
  perform booking._alloc_payment_lines(v_pid);
  v_res := booking.payment_mark_paid('manual', 'pos-terminal:' || o.id::text, o.total_gross, jsonb_build_object('source', 'pos_external_terminal', 'reference', v_ref));
  perform booking._sync_placeholder(o.id);

  v_actor := coalesce(auth.uid()::text, 'sql');
  v_line := to_char(now() at time zone booking._tz(), 'YYYY-MM-DD HH24:MI') || ' ' || v_actor || ': Pikakassa, maksettu erillisellä päätteellä'
            || coalesce(' (' || v_ref || ')', '') || ' [' || to_char(o.total_gross, 'FM999999990.00') || ' €, maksu #' || v_pid || ']';
  update booking.orders set internal_note = concat_ws(E'\n', internal_note, v_line) where id = o.id returning * into o;
  select receipt_no, public_token, id into rc from booking.receipts where payment_id = v_pid and kind = 'receipt';

  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
  values (auth.uid(), coalesce(booking._jwt_role(), 'service_role'), 'orders', o.id::text, 'POS_MARK_PAID_TERMINAL',
          jsonb_build_object('order_no', o.order_no, 'status', 'pending'),
          jsonb_build_object('order_no', o.order_no, 'payment_id', v_pid, 'amount', o.total_gross, 'reference', v_ref, 'receipt_no', rc.receipt_no, 'payment_status', o.payment_status));

  return jsonb_build_object('ok', true, 'order_id', o.id, 'order_no', o.order_no, 'status', o.status, 'payment_status', o.payment_status, 'payment_id', v_pid,
                            'receipt_no', rc.receipt_no, 'receipt_token', rc.public_token, 'needs_manual_review', coalesce((v_res ->> 'needs_manual_review')::boolean, false));
end $$;

revoke all on function booking.admin_pos_counter_options() from public, anon;
revoke all on function booking.admin_pos_link_qr(bigint) from public, anon;
revoke all on function booking.admin_pos_mark_paid_terminal(bigint, numeric, text) from public, anon;
grant execute on function booking.admin_pos_counter_options() to authenticated, service_role;
grant execute on function booking.admin_pos_link_qr(bigint) to authenticated, service_role;
grant execute on function booking.admin_pos_mark_paid_terminal(bigint, numeric, text) to authenticated, service_role;

comment on function booking.admin_pos_counter_options() is 'Pikakassa: kertoo onko erillisen päätteen kirjaus käytössä (vain luku).';
comment on function booking.admin_pos_link_qr(bigint) is 'Pikakassa: maksulinkki pelkkänä QR-koodina, ei sähköpostia eikä asiakasrekisterimerkintää (booking_370).';
comment on function booking.admin_pos_mark_paid_terminal(bigint, numeric, text) is 'Pikakassa: kirjaa erillisellä päätteellä veloitetun maksun ja kuitin. Kytkin pos_external_terminal_enabled (oletus false). Ei liikuta rahaa (booking_370).';

notify pgrst, 'reload schema';
