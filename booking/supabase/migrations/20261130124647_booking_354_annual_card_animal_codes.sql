-- booking_354_annual_card_animal_codes
-- Joonaksen päätös 30.11.2026 (t1977u): vuosikortin koodi = Suomessa tavatun nisäkkään nimi + kaksi numeroa 00–99,
-- isot kirjaimet, ä/ö/å → a/o/a, ei välilyöntejä/väliviivoja (esim. ILVES07, SAUKKO42, METSAJANIS03).

create table if not exists booking.annual_card_code_words (
  word       text primary key check (word ~ '^[A-Z]{3,30}$'),
  name_fi    text not null,
  category   text not null,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);
alter table booking.annual_card_code_words enable row level security;
revoke all on table booking.annual_card_code_words from public, anon, authenticated;
comment on table booking.annual_card_code_words is 'booking_354: vuosikorttikoodien sanasto (Suomessa tavatut nisäkkäät). Koodi = word || 00–99.';

insert into booking.annual_card_code_words(word, name_fi, category) values
  ('SIILI', 'siili', 'hyönteissyöjät'),
  ('MAAMYYRA', 'maamyyrä', 'hyönteissyöjät'),
  ('METSAPAASTAINEN', 'metsäpäästäinen', 'päästäiset'),
  ('IDANPAASTAINEN', 'idänpäästäinen', 'päästäiset'),
  ('KORPIPAASTAINEN', 'korpipäästäinen', 'päästäiset'),
  ('VAIVAISPAASTAINEN', 'vaivaispäästäinen', 'päästäiset'),
  ('KAAPIOPAASTAINEN', 'kääpiöpäästäinen', 'päästäiset'),
  ('VESIPAASTAINEN', 'vesipäästäinen', 'päästäiset'),
  ('TUNDRAPAASTAINEN', 'tundrapäästäinen', 'päästäiset'),
  ('POHJANLEPAKKO', 'pohjanlepakko', 'lepakot'),
  ('VIIKSISIIPPA', 'viiksisiippa', 'lepakot'),
  ('ISOVIIKSISIIPPA', 'isoviiksisiippa', 'lepakot'),
  ('VESISIIPPA', 'vesisiippa', 'lepakot'),
  ('RIPSISIIPPA', 'ripsisiippa', 'lepakot'),
  ('LAMPISIIPPA', 'lampisiippa', 'lepakot'),
  ('KORVAYOKKO', 'korvayökkö', 'lepakot'),
  ('KIMOLEPAKKO', 'kimolepakko', 'lepakot'),
  ('PIKKULEPAKKO', 'pikkulepakko', 'lepakot'),
  ('KAAPIOLEPAKKO', 'kääpiölepakko', 'lepakot'),
  ('VAIVAISLEPAKKO', 'vaivaislepakko', 'lepakot'),
  ('ISOLEPAKKO', 'isolepakko', 'lepakot'),
  ('ETELANLEPAKKO', 'etelänlepakko', 'lepakot'),
  ('METSAJANIS', 'metsäjänis', 'jäniseläimet'),
  ('RUSAKKO', 'rusakko', 'jäniseläimet'),
  ('KANIINI', 'kaniini', 'jäniseläimet'),
  ('ORAVA', 'orava', 'jyrsijät'),
  ('LIITOORAVA', 'liito-orava', 'jyrsijät'),
  ('SIPERIANMAAORAVA', 'siperianmaaorava', 'jyrsijät'),
  ('MAJAVA', 'majava', 'jyrsijät'),
  ('KANADANMAJAVA', 'kanadanmajava', 'jyrsijät'),
  ('PIISAMI', 'piisami', 'jyrsijät'),
  ('KOIVUHIIRI', 'koivuhiiri', 'jyrsijät'),
  ('METSAHIIRI', 'metsähiiri', 'jyrsijät'),
  ('KELTAKAULAHIIRI', 'keltakaulahiiri', 'jyrsijät'),
  ('JUOVAHIIRI', 'juovahiiri', 'jyrsijät'),
  ('VAIVAISHIIRI', 'vaivaishiiri', 'jyrsijät'),
  ('KOTIHIIRI', 'kotihiiri', 'jyrsijät'),
  ('ROTTA', 'rotta', 'jyrsijät'),
  ('MUSTAROTTA', 'mustarotta', 'jyrsijät'),
  ('METSAMYYRA', 'metsämyyrä', 'myyrät'),
  ('PUNAMYYRA', 'punamyyrä', 'myyrät'),
  ('HARMAAKUVEMYYRA', 'harmaakuvemyyrä', 'myyrät'),
  ('VESIMYYRA', 'vesimyyrä', 'myyrät'),
  ('PELTOMYYRA', 'peltomyyrä', 'myyrät'),
  ('LAPINMYYRA', 'lapinmyyrä', 'myyrät'),
  ('KENTTAMYYRA', 'kenttämyyrä', 'myyrät'),
  ('METSASOPULI', 'metsäsopuli', 'myyrät'),
  ('TUNTURISOPULI', 'tunturisopuli', 'myyrät'),
  ('SUSI', 'susi', 'petoeläimet'),
  ('KETTU', 'kettu', 'petoeläimet'),
  ('NAALI', 'naali', 'petoeläimet'),
  ('SUPIKOIRA', 'supikoira', 'petoeläimet'),
  ('KULTASAKAALI', 'kultasakaali', 'petoeläimet'),
  ('KARHU', 'karhu', 'petoeläimet'),
  ('PESUKARHU', 'pesukarhu', 'petoeläimet'),
  ('ILVES', 'ilves', 'petoeläimet'),
  ('AHMA', 'ahma', 'petoeläimet'),
  ('SAUKKO', 'saukko', 'petoeläimet'),
  ('MAYRA', 'mäyrä', 'petoeläimet'),
  ('KARPPA', 'kärppä', 'petoeläimet'),
  ('LUMIKKO', 'lumikko', 'petoeläimet'),
  ('HILLERI', 'hilleri', 'petoeläimet'),
  ('MINKKI', 'minkki', 'petoeläimet'),
  ('VESIKKO', 'vesikko', 'petoeläimet'),
  ('NAATA', 'näätä', 'petoeläimet'),
  ('NORPPA', 'norppa', 'hylkeet'),
  ('SAIMAANNORPPA', 'saimaannorppa', 'hylkeet'),
  ('HARMAAHYLJE', 'harmaahylje', 'hylkeet'),
  ('KIRJOHYLJE', 'kirjohylje', 'hylkeet'),
  ('PARTAHYLJE', 'partahylje', 'hylkeet'),
  ('GRONLANNINHYLJE', 'grönlanninhylje', 'hylkeet'),
  ('PYORIAINEN', 'pyöriäinen', 'valaat'),
  ('HIRVI', 'hirvi', 'sorkkaeläimet'),
  ('PORO', 'poro', 'sorkkaeläimet'),
  ('METSAPEURA', 'metsäpeura', 'sorkkaeläimet'),
  ('VALKOHANTAPEURA', 'valkohäntäpeura', 'sorkkaeläimet'),
  ('METSAKAURIS', 'metsäkauris', 'sorkkaeläimet'),
  ('KUUSIPEURA', 'kuusipeura', 'sorkkaeläimet'),
  ('SAKSANHIRVI', 'saksanhirvi', 'sorkkaeläimet'),
  ('VILLISIKA', 'villisika', 'sorkkaeläimet')
on conflict (word) do update set name_fi = excluded.name_fi, category = excluded.category;

-- onko koodi jo käytössä missään koodinsyötössä (case-insensitive)
create or replace function booking._annual_code_taken(p_code text)
 returns boolean
 language sql
 stable security definer
 set search_path to ''
as $function$
  select exists (select 1 from booking.annual_cards a where upper(a.code) = upper(p_code))
      or exists (select 1 from booking.discount_codes d where upper(d.code) = upper(p_code))
      or exists (select 1 from booking.gift_cards g where upper(g.code) = upper(p_code))
      or exists (select 1 from booking.voucher_claims v where upper(v.code) = upper(p_code))
$function$;
revoke all on function booking._annual_code_taken(text) from public, anon, authenticated;

create or replace function booking._generate_annual_card_code()
 returns text
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare c text; w text; n int; b bytea;
begin
  perform pg_advisory_xact_lock(hashtextextended('booking:generate:annual', 0));
  if not exists (select 1 from booking.annual_card_code_words where active) then
    perform booking._err('code_words_missing', 'Vuosikorttikoodien sanasto on tyhjä');
  end if;
  -- 1) satunnainen sana + satunnainen numero 00–99; törmäyksessä arvotaan uudelleen
  for i in 1..40 loop
    select word into w from booking.annual_card_code_words where active order by random() limit 1;
    b := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
    n := ((get_byte(b, 0) << 8) | get_byte(b, 1)) % 100;   -- 65536 = 655*100 + 36: harha merkityksetön
    c := w || lpad(n::text, 2, '0');
    if not booking._annual_code_taken(c) then return c; end if;
  end loop;
  -- 2) varapolku: arvotaan vapaa yhdistelmä kaikista (sanat, joiden numerot ovat loppuneet, ohittuvat automaattisesti)
  select x.code into c
    from (select w2.word || lpad(g.n::text, 2, '0') as code
            from booking.annual_card_code_words w2 cross join generate_series(0, 99) as g(n)
           where w2.active) x
   where not booking._annual_code_taken(x.code)
   order by random() limit 1;
  if c is null then perform booking._err('code_exhausted', 'Vapaata vuosikorttikoodia ei löytynyt'); end if;
  return c;
end $function$;
revoke all on function booking._generate_annual_card_code() from public, anon, authenticated;

-- käsin annettu koodi: törmäystarkistus myös lahjakortteihin ja kumppanikoodeihin (case-insensitive)
create or replace function booking._annual_card_code_trg()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
begin
  if new.code is null or btrim(new.code) = '' then new.code := booking._generate_annual_card_code(); else new.code := booking._norm_code(new.code); end if;
  if new.code !~ '^[A-Z0-9-]{3,40}$' then perform booking._err('invalid_code', 'Koodissa saa olla 3–40 merkkiä: kirjaimia A–Z, numeroita ja väliviivoja'); end if;
  perform pg_advisory_xact_lock(hashtextextended('booking:code:' || new.code, 0));
  if exists (select 1 from booking.discount_codes d where upper(d.code) = new.code)
     or exists (select 1 from booking.gift_cards g where upper(g.code) = new.code)
     or exists (select 1 from booking.annual_cards a where upper(a.code) = new.code and a.id is distinct from new.id) then
    perform booking._err('code_exists', 'Koodi on jo käytössä');
  end if;
  return new;
end $function$;
