begin;
-- t364: booking.public_site_texts_since (booking_364, 3.12.2026). Vaatii migraatiot + booking_364 + fixtures/10_test_helpers.sql. Yksi transaktio; lopuksi rollback.
-- Ajo: psql -X -A -t -d <testikanta> -f booking/supabase/tests/t364_site_texts_since.sql
set local lock_timeout = '3s';
create temp table t364_r(ok boolean, label text) on commit drop;
create function pg_temp.ck(p_ok boolean, p_label text) returns void language sql as $$ insert into t364_r values (coalesce(p_ok, false), p_label) $$;
create function pg_temp.run(p_who text, p_sql text) returns jsonb language plpgsql as $$
declare v jsonb;
begin
  case p_who when 'anon' then perform test.anon(); else perform test.service(); end case;
  begin execute p_sql into v; exception when others then v := jsonb_build_object('err', sqlstate, 'msg', sqlerrm); end;
  perform test.logout();
  return v;
end $$;
do $t$
declare v jsonb; t0 timestamptz := now() - interval '1 hour'; n int;
begin
  -- siemenrivit: julkaistu myöhemmin kuin t0, vanha (ennen t0), tyhjä, locked, hallinta, kaksi kieltä, product-timeline piilotettu ei testata (vaatii lähderivin)
  insert into booking.site_texts(key, lang, class, published_text, published_version, status, published_at) values
    ('page.t364.uusi', 'fi', 'normal', 'Uusi teksti', 3, 'published', now()),
    ('page.t364.uusi', 'en', 'normal', 'New text', 2, 'published', now()),
    ('page.t364.vanha', 'fi', 'normal', 'Vanha teksti', 1, 'published', now() - interval '2 days'),
    ('page.t364.tyhja', 'fi', 'normal', '', 1, 'published', now()),
    ('ui.t364.lukittu', 'fi', 'locked', 'Hinta 10 €', 1, 'published', now()),
    ('ui.admin.t364.hallinta', 'fi', 'normal', 'Hallinnan teksti', 1, 'published', now()),
    ('admin.t364.hallinta2', 'fi', 'normal', 'Hallinnan teksti 2', 1, 'published', now()),
    ('ui.shop.t364.kauppa', 'fi', 'protected', 'Kauppa {{var:n}}', 1, 'published', now() + interval '1 second');
  update booking.site_texts set placeholders = array['{{var:n}}'] where key = 'ui.shop.t364.kauppa';

  v := pg_temp.run('anon', format('select booking.public_site_texts_since(%L)', t0));
  perform pg_temp.ck((v ->> 'ok')::boolean and not (v ->> 'truncated')::boolean, 'A1: anon voi kutsua, ok ja ei katkaistu ' || left(v::text, 120));
  perform pg_temp.ck((select count(*) from jsonb_array_elements(v -> 'texts') x where x ->> 'key' like '%t364%') = 3, 'A2: uudet fi+en ja kaupan teksti mukana (3), ei vanhaa, tyhjää, lukittua eikä hallintaa');
  perform pg_temp.ck(not exists (select 1 from jsonb_array_elements(v -> 'texts') x where x ->> 'key' in ('page.t364.vanha', 'page.t364.tyhja', 'ui.t364.lukittu', 'ui.admin.t364.hallinta', 'admin.t364.hallinta2')), 'A3: vanha, tyhjä, locked ja hallinnan tekstit puuttuvat');
  perform pg_temp.ck(exists (select 1 from jsonb_array_elements(v -> 'texts') x where x ->> 'key' = 'ui.shop.t364.kauppa' and x -> 'placeholders' = '["{{var:n}}"]'::jsonb and (x ->> 'version')::int = 1 and x ? 'published_at'), 'A4: kentät key, lang, text, version, placeholders, published_at');
  perform pg_temp.ck((select array_agg(x ->> 'key' order by ord) from jsonb_array_elements(v -> 'texts') with ordinality as e(x, ord) where x ->> 'key' like '%t364%') = array['page.t364.uusi', 'page.t364.uusi', 'ui.shop.t364.kauppa'] , 'A5: järjestys published_at-ajan mukaan');

  -- tulevaisuus: ei rivejä
  v := pg_temp.run('anon', format('select booking.public_site_texts_since(%L)', now() + interval '1 day'));
  perform pg_temp.ck((v ->> 'ok')::boolean and jsonb_array_length(v -> 'texts') = 0, 'B1: myöhäinen p_since palauttaa tyhjän listan');
  -- etuliite ja kieli
  v := pg_temp.run('anon', format('select booking.public_site_texts_since(%L, array[''page.t364.''], ''en'')', t0));
  perform pg_temp.ck(jsonb_array_length(v -> 'texts') = 1 and v -> 'texts' -> 0 ->> 'text' = 'New text', 'C1: etuliite + kieli rajaavat');
  v := pg_temp.run('anon', format('select booking.public_site_texts_since(%L, array[''ui.shop.'',''email.''])', t0));
  perform pg_temp.ck((select count(*) from jsonb_array_elements(v -> 'texts') x where x ->> 'key' like '%t364%') = 1, 'C2: useita etuliitteitä');
  -- virheet
  v := pg_temp.run('anon', 'select booking.public_site_texts_since(null)');
  perform pg_temp.ck(v ->> 'code' = 'since_required', 'D1: p_since pakollinen (ei koko taulun hakua)');
  v := pg_temp.run('anon', format('select booking.public_site_texts_since(%L, array[''x%%''])', t0));
  perform pg_temp.ck(v ->> 'code' = 'invalid_prefix', 'D2: LIKE-merkit etuliitteessä hylätään');
  v := pg_temp.run('anon', format('select booking.public_site_texts_since(%L, null, ''sv'')', t0));
  perform pg_temp.ck(v ->> 'code' = 'invalid_lang', 'D3: tuntematon kieli hylätään');
  v := pg_temp.run('anon', format('select booking.public_site_texts_since(%L, (select array_agg(''a'' || g) from generate_series(1, 21) g))', t0));
  perform pg_temp.ck(v ->> 'code' = 'invalid_prefix', 'D4: yli 20 etuliitettä hylätään');
  -- oikeudet: service_role ja anon voivat, ei kirjoitusta
  v := pg_temp.run('service', format('select booking.public_site_texts_since(%L)', t0));
  perform pg_temp.ck((v ->> 'ok')::boolean, 'E1: service_role voi kutsua');
  perform pg_temp.ck(has_function_privilege('anon', 'booking.public_site_texts_since(timestamptz, text[], text)', 'execute') and has_function_privilege('authenticated', 'booking.public_site_texts_since(timestamptz, text[], text)', 'execute'), 'E2: anon ja authenticated voivat kutsua');
  -- katkaisu: yli 1000 riviä
  insert into booking.site_texts(key, lang, class, published_text, published_version, status, published_at)
    select 'page.t364bulk.k' || g, 'fi', 'normal', 'x' || g, 1, 'published', now() + interval '1 hour' from generate_series(1, 1001) g;
  v := pg_temp.run('anon', format('select booking.public_site_texts_since(%L, array[''page.t364bulk.''])', t0));
  perform pg_temp.ck((v ->> 'truncated')::boolean and jsonb_array_length(v -> 'texts') = 0, 'F1: yli 1000 riviä -> truncated ja tyhjä lista');
  delete from booking.site_texts where key like 'page.t364bulk.%' and key not like '%k1' and key not like '%k2';
  v := pg_temp.run('anon', format('select booking.public_site_texts_since(%L, array[''page.t364bulk.''])', t0));
  perform pg_temp.ck(not (v ->> 'truncated')::boolean and jsonb_array_length(v -> 'texts') >= 2, 'F2: rajan alla palautetaan rivit');
end $t$;
select 'RESULT ' || case when ok then 'ok' else 'NOT OK' end || ' - ' || label from t364_r;
select 'SUMMARY ' || count(*) filter (where not ok) || ' failed / ' || count(*) from t364_r;
rollback;
