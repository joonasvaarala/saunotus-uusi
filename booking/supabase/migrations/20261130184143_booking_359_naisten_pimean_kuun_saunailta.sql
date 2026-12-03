-- booking_359_naisten_pimean_kuun_saunailta (Joonaksen hyväksymä julkaisu 30.11.2026; Bottiavustus ajaa DEV→PROD)
-- Idempotentti luonnos id 32:n (naisten-joulusauna) mallin mukaan.
-- PRODissa (sxbofnuisemspgquoxyv) tuote on jo olemassa: id 123, slug naisten-pimean-kuun-saunailta,
-- luotu hallinnassa 30.11.2026 08.28 Europe/Helsinki (ADMIN_CREATE, authenticated).
-- DEVissä (aoejjmfzulhkhxbehphs / Tapio-dev) tuotetta ei ollut 30.11.2026; tällöin tämä luo uuden rivin.
-- Ei tallenna kuvaa Storageen. Kuva: /workspace/pimea-kuu/kuva.jpg (ks. KUVA.md).
-- Ei käännä EN-markkinointitekstejä (Kääntäjä). Fakta-ajat saa merkitä EN-kenttiin.
-- Seuraava vapaa migraatio: 359. Tätä tiedostoa ei ole lisätty repoon.
-- Bottiavustus ajaisi valmiin version ensin DEViin ja sitten PRODiin, vasta erillisellä luvalla.

set local lock_timeout = '5s';
set local timezone = 'Europe/Helsinki';

do $mig$
declare
  v_slug        text := 'naisten-pimean-kuun-saunailta';
  v_name        text := 'Naisten pimeän kuun saunailta';
  v_day         date := date '2027-01-07';
  v_start       time := time '18:30';
  v_dur         integer := 150; -- 18.30–21.00
  v_cap         integer := 8;
  v_price       numeric := 69;
  v_vat         numeric := 25.5;
  -- Id 32:n tapahtumakerralla deadline_minutes = 0. Uudempi Sipoonjoen joulusauna (113) käyttää 30.
  v_deadline    integer := 0;
  -- Joonas-päätös: suljetaanko savusauna koko päivältä 7.1.2027?
  -- Torstaina päällekkäin: turvetorstai 16–19, yleinen vuoro 17–19, jälkilöylyt 19–21,
  -- sekä omat/yritysten savusaunavuorot. Id 113 sulki koko päivän 00–24; id 32 sulki ennen 16 ja jälkeen 19.
  -- Oletus luonnoksessa: EI luoda exclusive-sulkuja automaattisesti.
  v_close_savusauna boolean := false;
  v_id          bigint;
  v_space       bigint;
  v_sauna       bigint;
  v_rauni       bigint;
  v_pool_sauna  bigint;
  v_pool_rauni  bigint;
  v_rule        bigint;
  v_cnt         integer;
  v_short       text := $txt$<p>Pimeän kuun aika kutsuu pysähtymään ja päästämään irti. Naisten pimeän kuun saunaillassa laskeudutaan yhdessä savusaunan hämärään.</p>$txt$;
  v_desc        text := $txt$<p>Pimeän kuun aika kutsuu pysähtymään ja päästämään irti. Naisten pimeän kuun saunaillassa laskeudutaan yhdessä savusaunan hämärään.</p><p>Vuoden alku on hyvä hetki jättää vanha taakse. Saunassa pestään pois kulunut kuunkierto ja mennyt vuosi, ja uusi vuosi alkaa puhtaalta pöydältä.</p><p>Kun on päästänyt irti, on tilaa uudelle. Pimeän kuun saunaseremoniassa puhalletaan menneen vuoden taakat pois ja viritytään rauhassa alkavaan vuoteen. Tervetuloa.</p><p>Lippuun kuuluu savusaunan löylyjen ja paljujen lisäksi:</p><ul><li>saunottajien johdatus pimeän kuun teemaan</li><li>puhdistavaa yrttiteetä</li><li>pellavaiset laudeliinat</li><li>pimeän kuun saunaseremonia</li></ul><p><strong>Illan saunottajat</strong></p><p>Illan saunottajina ovat Saunan Naiset Laura ja Saara sekä Sanervattaren saunan Suvi.</p><p>Kuu on kutsunut Lauraa jo vuosia. Hän on pitänyt kuupäiväkirjaa sekä oman kehonsa että puutarhan töiden rytmistä, mutta vasta metsän, kasvien ja puiden kautta kuu on alkanut tuntua todella konkreettiselta. Sanonta "kuu on kalenteri" on hänen saunottajan arjessaan käynyt toteen.</p><p>Saaran kiinnostus kuuhun on syventynyt viime vuosina saunottajan työn myötä. Kuun vaikutus kasvien keruuseen, säilöntään ja viljelyyn sekä omaan kehoon on avannut hänelle uusia näkökulmia luonnon kiertokulkuun. Kuu on myös vahvistanut hänen yhteyttään omaan intuitioonsa.</p><p>Suvi on perehtynyt kuun vaikutuksiin ja symboliikkaan kansanperinteen, eri perinteiden mytologioiden ja käytännön kautta. Kuu on tuonut hänelle syvemmän yhteyden itseen ja luonnon sykleihin, ja sen merkitys elämää tasapainottavana voimana on ollut hänen polullaan suuri.</p>$txt$;
begin
  if not booking._vat_active(v_vat) then
    raise exception 'ALV 25,5 %% ei ole aktiivinen vat_rates-taulussa';
  end if;
  if extract(isodow from v_day)::integer <> 4 then
    raise exception '% ei ole torstai', v_day;
  end if;
  if v_desc not like '%viritytään%' or v_desc like '%viritydytään%' or v_desc like '%viritetään%' then
    raise exception 'Kuvauksen pitää sisältää täsmälleen sana viritytään';
  end if;

  select id into v_space from booking.resources where code = 'ei_resurssia';
  select id into v_sauna from booking.resources where code = 'savusauna';
  select id into v_rauni from booking.resources where code = 'rauni';
  if v_space is null or v_sauna is null or v_rauni is null then
    raise exception 'Resurssit ei_resurssia / savusauna / rauni puuttuvat';
  end if;

  select count(*), min(id) into v_cnt, v_id from kb.products where slug = v_slug;
  if v_cnt > 1 then
    raise exception 'Slugilla % on useita tuotteita', v_slug;
  end if;

  if v_id is null then
    insert into kb.products (
      business_id, slug, name, name_en, category, description, description_en,
      short_description, short_description_en,
      language, price, price_type, price_text, currency, vat_rate, price_includes_vat,
      duration_minutes, duration_text, duration_text_en,
      capacity_min, capacity_max, location_id, includes_smoke_sauna,
      active, confidence, needs_review
    ) values (
      (select business_id from kb.products where slug = 'naisten-joulusauna'), -- id 32:n yritys
      v_slug, v_name, v_name, -- name_en tilapäisesti suomeksi, Kääntäjä korvaa
      'event', v_desc, null, v_short, null,
      'fi', v_price, 'per_person', '69,00 € / hlö', 'EUR', v_vat, true,
      v_dur, 'to 7.1.2027 klo 18.30–21', 'Thu 7.1.2027 18.30–21',
      1, v_cap, 2, true,
      true, 'high', false
    ) returning id into v_id;

    insert into booking.product_config (
      product_id, sale_kind, bookable, shop_visible, sort_order,
      min_persons, max_persons, lifecycle, resource_class,
      duration_minutes, therapists_needed, audience, cancellation_tier
    ) values (
      v_id, 'other', true, true, 233,
      1, v_cap, 'current', 'resourced',
      v_dur, 1, 'consumer', 'private_event'
    );
  else
    update kb.products set
      name = v_name,
      category = 'event',
      description = v_desc,
      short_description = v_short,
      -- EN-markkinointitekstejä ei ylikirjoiteta, jos Kääntäjä on jo täyttänyt ne
      name_en = case when name_en is null or name_en = '' or name_en = name or name_en = v_name then v_name else name_en end,
      language = 'fi',
      price = v_price,
      price_type = 'per_person',
      price_text = '69,00 € / hlö',
      currency = 'EUR',
      vat_rate = v_vat,
      price_includes_vat = true,
      duration_minutes = v_dur,
      duration_text = 'to 7.1.2027 klo 18.30–21',
      duration_text_en = coalesce(nullif(duration_text_en, ''), 'Thu 7.1.2027 18.30–21'),
      capacity_min = 1,
      capacity_max = v_cap,
      location_id = coalesce(location_id, 2),
      includes_smoke_sauna = true,
      active = true,
      needs_review = false,
      updated_at = now()
    where id = v_id;

    update booking.product_config set
      sale_kind = 'other',
      bookable = true,
      shop_visible = true,
      min_persons = 1,
      max_persons = v_cap,
      lifecycle = 'current',
      resource_class = 'resourced',
      duration_minutes = v_dur,
      audience = 'consumer',
      cancellation_tier = 'private_event',
      updated_at = now()
    where product_id = v_id;
  end if;

  -- Kapasiteettipoolit kuten booking_15 / id 32 (event_32 ja event_32_rauni)
  select id into v_pool_sauna from booking.resources where code = 'event_' || v_id::text;
  if v_pool_sauna is null then
    insert into booking.resources(code, name, kind, parent_id, capacity, active, sort_order, notes)
    values (
      'event_' || v_id::text,
      v_name || ' kb ' || v_id::text || ': savusaunapaikat',
      'capacity_pool', v_sauna, v_cap, true, 152,
      'max 8 hlö; sama tapahtuma varaa myös Raunin (pooli event_' || v_id::text || '_rauni).'
    ) returning id into v_pool_sauna;
  else
    update booking.resources
       set capacity = v_cap, parent_id = v_sauna, active = true,
           name = v_name || ' kb ' || v_id::text || ': savusaunapaikat'
     where id = v_pool_sauna;
  end if;

  select id into v_pool_rauni from booking.resources where code = 'event_' || v_id::text || '_rauni';
  if v_pool_rauni is null then
    insert into booking.resources(code, name, kind, parent_id, capacity, active, sort_order, notes)
    values (
      'event_' || v_id::text || '_rauni',
      v_name || ' kb ' || v_id::text || ': Raunin paikat',
      'capacity_pool', v_rauni, v_cap, true, 153,
      'max 8 hlö.'
    ) returning id into v_pool_rauni;
  else
    update booking.resources
       set capacity = v_cap, parent_id = v_rauni, active = true,
           name = v_name || ' kb ' || v_id::text || ': Raunin paikat'
     where id = v_pool_rauni;
  end if;

  update booking.product_config
     set therapist_session_pool_id = v_pool_sauna
   where product_id = v_id;

  if not exists (
    select 1 from booking.product_space_rules
     where product_id = v_id and space_id = v_sauna and active
  ) then
    insert into booking.product_space_rules (
      product_id, leg_no, priority, role, space_id, mode, pool_id,
      min_persons, max_persons, selection, offset_min, active
    ) values (
      v_id, 1, 1, 'space', v_sauna, 'shared', v_pool_sauna,
      1, v_cap, 'auto', 0, true
    );
  end if;

  if not exists (
    select 1 from booking.product_space_rules
     where product_id = v_id and space_id = v_rauni and active
  ) then
    insert into booking.product_space_rules (
      product_id, leg_no, priority, role, space_id, mode, pool_id,
      min_persons, max_persons, selection, offset_min, active
    ) values (
      v_id, 2, 1, 'space', v_rauni, 'shared', v_pool_rauni,
      1, v_cap, 'auto', 0, true
    );
  end if;

  insert into booking.product_sales_channels (product_id, channel_code)
  values (v_id, 'shop'), (v_id, 'admin')
  on conflict (product_id, channel_code) do nothing;

  -- Tapahtumakerta (booking_158): kind=event, mode=shared, tila ei_resurssia, yksi päivä
  select id into v_rule
    from booking.schedule_rules
   where product_id = v_id and kind = 'event'
     and valid_from = v_day and valid_to = v_day and start_time = v_start
   order by id
   limit 1;

  if v_rule is null then
    insert into booking.schedule_rules (
      product_id, label, label_en, mode, space_id, weekdays, start_time, duration_minutes,
      valid_from, valid_to, min_persons, max_persons, price_mode, deadline_minutes,
      active, sort_order, kind, notes
    ) values (
      v_id,
      to_char(v_day, 'FMDD.FMMM.YYYY') || ' klo 18.30',
      to_char(v_day, 'FMDD.FMMM.YYYY') || ' at 18:30',
      'shared', v_space, array[4::smallint], v_start, v_dur,
      v_day, v_day, 1, v_cap, 'per_person', v_deadline,
      true, 100, 'event',
      'booking_359 luonnos: Naisten pimeän kuun saunailta 7.1.2027 klo 18.30–21 Europe/Helsinki'
    ) returning id into v_rule;
  else
    update booking.schedule_rules set
      label = to_char(v_day, 'FMDD.FMMM.YYYY') || ' klo 18.30',
      label_en = coalesce(nullif(label_en, ''), to_char(v_day, 'FMDD.FMMM.YYYY') || ' at 18:30'),
      mode = 'shared',
      space_id = v_space,
      weekdays = array[4::smallint],
      duration_minutes = v_dur,
      min_persons = 1,
      max_persons = v_cap,
      price_mode = 'per_person',
      deadline_minutes = v_deadline,
      active = true,
      kind = 'event',
      updated_at = now()
    where id = v_rule;
  end if;

  perform booking._event_rule_pool_sync(v_rule);
  perform booking._event_sync_blocks(v_rule);

  if v_close_savusauna then
    -- Koko päivän exclusive-sulku savusaunalle (id 113:n malli). Vaatii Joonaksen päätöksen.
    if not exists (
      select 1 from booking.event_resource_blocks
       where rule_id = v_rule and resource_id = v_sauna and mode = 'exclusive'
         and start_day = 0 and start_clock = time '00:00' and end_day = 1 and end_clock = time '00:00'
    ) then
      insert into booking.event_resource_blocks (
        rule_id, resource_id, mode, start_day, start_clock, end_day, end_clock, sort_order, note
      ) values (
        v_rule, v_sauna, 'exclusive', 0, time '00:00', 1, time '00:00', 10,
        '7.1.2027 savusauna: vain Naisten pimeän kuun saunailta (luonnos booking_359; Joonas-päätös)'
      );
    end if;
    perform booking._event_sync_blocks(v_rule);
  end if;

  -- Legacy-etusivun varapolku (kb.event_dates). Julkinen listaus tulee booking.public_eventsista.
  -- confidence on PRODissa, ei kaikissa paikallisissa snapshotissa.
  if not exists (select 1 from kb.event_dates where product_id = v_id and starts_on = v_day) then
    insert into kb.event_dates (product_id, starts_on, time_text, time_text_en, active)
    values (v_id, v_day, 'klo 18.30–21', '18.30–21', true);
  else
    update kb.event_dates
       set time_text    = 'klo 18.30–21',
           time_text_en = '18.30–21',
           active       = true
     where product_id = v_id
       and starts_on  = v_day;
  end if;
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'kb' and table_name = 'event_dates' and column_name = 'confidence'
  ) then
    execute $c$
      update kb.event_dates
         set confidence = 'high'
       where product_id = $1 and starts_on = $2
    $c$ using v_id, v_day;
  end if;

  perform booking._texts_register_sources();

  raise notice 'booking_359 luonnos valmis: product_id=%, slug=%, rule_id=%, close_savusauna=%',
    v_id, v_slug, v_rule, v_close_savusauna;
end
$mig$;
