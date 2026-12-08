-- booking_391: Joulu 2026 -landing page (saunotus.fi/joulu/): listaamattomat lahjakorttipaketit.
--
-- Joonas hyväksyi joulusivun Markkinoijan chatissa 8.12.2026 klo 11.39-11.40 ("tee tuo sivu ja julkaise mutta älä näytä vielä etusivulla...").
-- Vaihtoehto A (ei koodimuutoksia): uudet paketit listed=false → eivät näy /lahjakortti/-valikoimassa, vain suoralla linkillä
--   /lahjakortti/?paketti=<koodi> (booking_330). Myynti päättyy sale_ends_at (booking_333): 24.12.2026 päättyessä (Helsinki).
--   Normaalit paketit ja hinnat eivät muutu. Lunastus: arvokortti kuten normaalipaketit (saldo = myyntihinta), ei rajauksia.
--   Tarjouspaketit: entry_2 58→52, peat_mask_2 88→79, saunarituaali_2 98→88 (henkilömäärät 1-6 kuten normaalipaketeilla, hinta suhteessa).
--   Arkivuorojen kortti: samat ehdot kuin mv_yleiset_mato (50 €, 2 hlö, ma-to, kahdessa osassa, ei 24.-30.12., Turvetorstaina erotus).
-- Vain dataa: ei funktiomuutoksia.

-- Numero 391 varattu PR:ää tehdessä; ajettu: DEV 20261208094713, PROD 20261208094759.
-- Rollback: rollbacks/20261208094759_booking_391_ROLLBACK.sql
set local lock_timeout = '5s';
set local statement_timeout = '60s';

do $m391$
declare v_ids bigint[]; v_n int; v_exp jsonb;
begin
  if (select count(*) from booking.gift_card_packages where code in ('xmas26_entry_2','xmas26_peat_mask_2','xmas26_saunarituaali_2','xmas26_arkivuoro_2')) <> 0 then
    raise exception 'booking_391: joulupaketit ovat jo olemassa. Ei muutoksia.';
  end if;
  select count(*) into v_n from booking.gift_card_packages
   where (code = 'entry_2' and price = 58.00 and persons = 2 and kb_product_id is null)
      or (code = 'peat_mask_2' and price = 88.00 and persons = 2 and kb_product_id = 42)
      or (code = 'saunarituaali_2' and price = 98.00 and persons = 2 and kb_product_id is null)
      or (code = 'mv_yleiset_mato' and price = 50.00 and persons = 2 and kb_product_id is null);
  if v_n <> 4 then raise exception 'booking_391: pohjapakettien hinnat/henkilömäärät eivät täsmää (%/4). Ei muutoksia.', v_n; end if;
  select array_agg(id order by id) into v_ids from kb.products where slug in ('yleinensauna', 'miestensauna-2', 'naistensauna', 'hiljainen-sauna', 'turvetorstai');
  if coalesce(array_length(v_ids, 1), 0) <> 5 then raise exception 'booking_391: yleisten vuorojen tuotteita ei löydy 5 kpl. Ei muutoksia.'; end if;
  if exists (select 1 from kb.products where slug in ('yleinensauna', 'miestensauna-2', 'naistensauna', 'hiljainen-sauna') and price is distinct from 29.00) then
    raise exception 'booking_391: yleisen vuoron henkilöhinta ei ole 29 €. Ei muutoksia.';
  end if;
  -- ehtojen täytyy olla samat kuin mv_yleiset_mato-kortilla
  if not exists (select 1 from booking.gift_card_packages where code = 'mv_yleiset_mato' and redeem_product_ids = v_ids and redeem_weekdays = array[1,2,3,4]::smallint[]
                    and redeem_covers_base and redeem_cover_max = 29.00 and redeem_unit_value = 25.00 and redeem_excluded_ranges = '[{"from":"12-24","to":"12-30"}]'::jsonb) then
    raise exception 'booking_391: mv_yleiset_mato-ehdot eivät vastaa odotettua. Ei muutoksia.';
  end if;

  insert into booking.gift_card_packages(code, name, name_en, description, description_en, kind, is_open, price, min_amount, max_amount,
      persons, min_persons, max_persons, vat_rate, vat_treatment, kb_product_id, items, valid_months, active, sort_order,
      listed, redeem_product_ids, redeem_weekdays, redeem_covers_base, redeem_cover_max, redeem_unit_value, redeem_note, redeem_note_en, redeem_excluded_ranges, sale_ends_at)
  values
  ('xmas26_entry_2', 'Savusaunavuoro – joulutarjous', null, 'Yleinen savusaunavuoro. Joulutarjous, ostettavissa 24.12.2026 asti.', null,
    'product', false, 52.00, null, null, 2, 1, 6, 25.50, 'at_sale', null,
    '[{"label":"Yleinen vuoro","label_en":"General session","price_type":"per_person","unit_price":26,"kb_product_id":1}]'::jsonb,
    6, true, 21, false, null, null, false, null, null, null, null, null, '2026-12-25 00:00:00 Europe/Helsinki'::timestamptz),
  ('xmas26_peat_mask_2', 'Savusaunaelämys turvenaamiolla ja jalkakylvyllä – joulutarjous', null,
    'Yleinen savusaunavuoro sekä omatoiminen turvenaamio ja jalkakylpy. Joulutarjous, ostettavissa 24.12.2026 asti.', null,
    'product', false, 79.00, null, null, 2, 1, 6, 25.50, 'at_sale', 42,
    '[{"label":"Yleinen vuoro","label_en":"General session","price_type":"per_person","unit_price":24.5,"kb_product_id":1},{"label":"Turvenaamio ja jalkakylpy","label_en":"Peat mask and foot bath","addon_code":"turvenaamio_jalkakylpy","price_type":"per_person","unit_price":15}]'::jsonb,
    6, true, 31, false, null, null, false, null, null, null, null, null, '2026-12-25 00:00:00 Europe/Helsinki'::timestamptz),
  ('xmas26_saunarituaali_2', 'Saunotusrituaali ja yleinen vuoro – joulutarjous', null,
    'Saunarituaali ja yleinen savusaunavuoro yhdessä. Joulutarjous, ostettavissa 24.12.2026 asti.', null,
    'product', false, 88.00, null, null, 2, 1, 6, 25.50, 'at_sale', null,
    '[{"label":"Saunarituaali ja savusaunavuoro","label_en":"Sauna ritual and smoke sauna session","price_type":"per_person","unit_price":44,"kb_product_id":7}]'::jsonb,
    6, true, 36, false, null, null, false, null, null, null, null, null, '2026-12-25 00:00:00 Europe/Helsinki'::timestamptz),
  ('xmas26_arkivuoro_2', 'Arkivuorojen lahjakortti kahdelle', null, 'Kaksi pääsyä yleiselle savusaunavuorolle maanantaista torstaihin.', null,
    'product', false, 50.00, null, null, 2, null, null, 25.50, 'at_sale', null,
    jsonb_build_array(jsonb_build_object('label', '2 × pääsy yleiselle vuorolle ma–to', 'label_en', '2 × entry to a public sauna session, Mon–Thu')),
    6, true, 62, false, v_ids, array[1,2,3,4]::smallint[], true, 29.00, 25.00,
    'Voimassa 6 kk, ma–to. 2 henkeä, voi käyttää kahdessa osassa. Ei voimassa 24.–30.12. Turvetorstaina maksetaan erotus.',
    (select redeem_note_en from booking.gift_card_packages where code = 'mv_yleiset_mato'),
    '[{"from":"12-24","to":"12-30"}]'::jsonb, '2026-12-25 00:00:00 Europe/Helsinki'::timestamptz);

  -- sivutekstit (site_texts): samat rekisteröinnit kuin booking_332; englanti merkitään Kääntäjälle (redeem_note_en kopioitu valmiista käännöksestä)
  perform booking._texts_reg('booking.gift_card_packages', 'code', 'giftpkg', 'name', 'name', $$'fi'$$, $$'normal'$$, $$s.code like 'xmas26\_%'$$, 200);
  perform booking._texts_reg('booking.gift_card_packages', 'code', 'giftpkg', 'name', 'name_en', $$'en'$$, $$'normal'$$, $$s.code like 'xmas26\_%'$$, 200);
  perform booking._texts_reg('booking.gift_card_packages', 'code', 'giftpkg', 'description', 'description', $$'fi'$$, $$'normal'$$, $$s.code like 'xmas26\_%'$$, 2000);
  perform booking._texts_reg('booking.gift_card_packages', 'code', 'giftpkg', 'description', 'description_en', $$'en'$$, $$'normal'$$, $$s.code like 'xmas26\_%'$$, 2000);
  perform booking._texts_reg('booking.gift_card_packages', 'code', 'giftpkg', 'redeem_note', 'redeem_note', $$'fi'$$, $$'normal'$$, $$s.code = 'xmas26_arkivuoro_2'$$, 300);
  perform booking._texts_reg('booking.gift_card_packages', 'code', 'giftpkg', 'redeem_note', 'redeem_note_en', $$'en'$$, $$'normal'$$, $$s.code = 'xmas26_arkivuoro_2'$$, 300);
  update booking.site_texts set needs_translation = true
   where source_table = 'booking.gift_card_packages' and source_pk like 'xmas26\_%' and lang = 'en' and source_column in ('name_en', 'description_en');

  insert into booking.audit_log(actor, actor_role, table_name, row_pk, action, old_data, new_data)
  select null, 'bot', 'booking.gift_card_packages', p.code, 'GIFT_PACKAGE_CREATE', null,
         to_jsonb(p) || jsonb_build_object('by', 'Bottiavustus', 'reason', 'Joonas 8.12.2026 klo 11.39-11.40 (Markkinoijan chat): joulusivun tarjouspaketit ja arkivuorokortti, vain suora linkki', 'migration', 'booking_391')
    from booking.gift_card_packages p where p.code like 'xmas26\_%';
end
$m391$;

notify pgrst, 'reload schema';
