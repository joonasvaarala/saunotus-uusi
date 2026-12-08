-- booking_394_student_ritual_1112
-- Joonas (t2067u + t2068u, 8.12.2026): uusi tapahtumatuote "Saunotusrituaali opiskelijan vetämänä",
-- pe 11.12.2026 Raunissa klo 14.00 ja 15.00 (kesto 30 min, max 6 hlö/kerta). Rituaali vedetään englanniksi.
-- Malli: tapahtumatuotteet (kb 33 Kekri, kb 123) + svc_create_event_product / svc_add_event_occurrence / svc_set_event_published.
-- Hinta 20 €/hlö (sama kuin Saunotusrituaali kb 8 ja Saunahoito opiskelijatyönä kb 24).
-- Rauni on koulutusviikon kalenterisulussa (30.11.–13.12.): kerrat closure_exempt = true kuten opiskelijahoidot (booking_291, Joonas t1706u).
-- Kuva: sama rituaalikuva kuin kb 8 (products/8-g18g30qj.jpg), ei uutta tiedostoa.
do $m$
declare
  v_pid bigint;
  v_pool bigint;
  v_name constant text := 'Saunotusrituaali opiskelijan vetämänä';
  v_note constant text := 'booking_394: Joonas t2067u/t2068u 8.12.2026 – opiskelijan vetämä saunotusrituaali pe 11.12. Raunissa';
  r1 jsonb; r2 jsonb;
begin
  if exists (select 1 from kb.products p where lower(btrim(p.name)) = lower(v_name) or p.slug = 'saunotusrituaali-opiskelijan-vetamana') then
    raise exception 'booking_394: tuote on jo olemassa';
  end if;
  if not exists (select 1 from booking.resources where id = 12 and code = 'rauni') then
    raise exception 'booking_394: Rauni-resurssia (id 12) ei löydy';
  end if;

  v_pid := (booking.svc_create_event_product(
    p_name => v_name,
    p_price => 20,
    p_max_persons => 6,
    p_note => v_note,
    p_short_description => '<p>Rituaali vedetään englanniksi. Noin 30 minuutin saunotusrituaali hoitosauna Raunissa saunottajakoulutuksemme opiskelijan vetämänä, enintään kuusi henkeä.</p>',
    p_description => '<p>Lyhyt saunotusrituaali hoitosauna Raunissa, jonka vetää <a href="https://saunakoulutus.fi">Terve Löyly -saunottajakoulutuksemme</a> opiskelija. <strong>Rituaali vedetään englanniksi.</strong></p><p>Sisältää:</p><ul><li>Löylyntervehdyksen</li><li>Kevyttä lämmittelyvihdontaa</li><li>Vuodenkierron mukaisen minihoidon</li></ul><p>Rituaali kestää noin 30 minuuttia ja siihen mahtuu enintään kuusi henkeä. Saunotusrituaaliin voit tulla uimapuvussa tai alasti.</p>',
    p_slug => 'saunotusrituaali-opiskelijan-vetamana',
    p_vat_rate => 25.5,
    p_min_persons => 1,
    p_duration_minutes => 30,
    p_duration_text => '30 min',
    p_location_id => 3,
    p_includes_smoke_sauna => false,
    p_required_skill => null,
    p_published => false,
    p_actor => 'Bottiavustus'
  ) ->> 'product_id')::bigint;

  -- Englanninkieliset tekstit (precedent: kb 123 / 113 kirjoitettu suoraan; Kääntäjä voi tarkistaa normaalisti)
  update kb.products set
    name_en = 'Sauna Ritual Led by a Student',
    short_description_en = '<p>The ritual is led in English. A sauna ritual of about 30 minutes in the treatment sauna Rauni, led by a student of our sauna practitioner training, for up to six people.</p>',
    description_en = '<p>A short guided sauna ritual in the treatment sauna Rauni, led by a student of our <a href="https://saunakoulutus.fi">Terve Löyly sauna practitioner training</a>. <strong>The ritual is led in English.</strong></p><p>Includes:</p><ul><li>A löyly greeting (löylyntervehdys)</li><li>Light warm-up birch whisking (vihdonta)</li><li>A mini treatment following the cycle of the year</li></ul><p>The ritual lasts about 30 minutes and has room for up to six people. You can come to the ritual in swimwear or naked.</p>',
    duration_text_en = '30 min'
  where id = v_pid;

  -- Rauni: oma jaettu kapasiteettipooli (kuten kb 33 Kekri / kb 123); jaettu tila ei vie Raunia exclusive-hoidoilta muulloin
  insert into booking.resources(code, name, kind, parent_id, capacity, active, sort_order, notes)
  values ('event_' || v_pid::text || '_rauni',
          left(v_name || ' kb ' || v_pid::text || ': Raunin paikat', 200),
          'capacity_pool', 12, 6, true, 153, 'max 6 hlö; booking_394.')
  returning id into v_pool;

  insert into booking.product_space_rules(product_id, leg_no, priority, role, space_id, mode, pool_id, min_persons, max_persons, selection, offset_min, active)
  values (v_pid, 1, 1, 'space', 12, 'shared', v_pool, 1, 6, 'auto', 0, true);

  update booking.product_config
     set image_path = 'products/8-g18g30qj.jpg',
         image_alt = 'Saunotusrituaali: löylyntervehdys havuvihdalla',
         therapist_session_pool_id = v_pool
   where product_id = v_pid;

  r1 := booking.svc_add_event_occurrence(
    p_product_id => v_pid, p_starts_at => timestamptz '2026-12-11 14:00:00+02', p_ends_at => timestamptz '2026-12-11 14:30:00+02',
    p_note => v_note, p_max_persons => 6, p_min_persons => 1, p_deadline_minutes => 30,
    p_label => 'pe 11.12. klo 14.00', p_label_en => 'Fri 11 Dec at 14:00', p_actor => 'Bottiavustus');
  r2 := booking.svc_add_event_occurrence(
    p_product_id => v_pid, p_starts_at => timestamptz '2026-12-11 15:00:00+02', p_ends_at => timestamptz '2026-12-11 15:30:00+02',
    p_note => v_note, p_max_persons => 6, p_min_persons => 1, p_deadline_minutes => 30,
    p_label => 'pe 11.12. klo 15.00', p_label_en => 'Fri 11 Dec at 15:00', p_actor => 'Bottiavustus');

  -- Rauni on koulutuksen kalenterisulussa 11.12.: opiskelijan vetämä rituaali kuuluu koulutukseen (kuten opiskelijahoidot)
  update booking.schedule_rules
     set closure_exempt = true,
         notes = left(notes || ' | closure_exempt: opiskelijan vetämä rituaali koulutuksen aikana, ohittaa Rauni-kalenterisulun (kuten booking_291)', 500)
   where id in ((r1 ->> 'rule_id')::bigint, (r2 ->> 'rule_id')::bigint);

  perform booking._texts_register_sources();

  perform booking.svc_set_event_published(
    p_product_id => v_pid, p_published => true, p_note => v_note, p_actor => 'Bottiavustus');

  -- @VERIFY@
end
$m$;
