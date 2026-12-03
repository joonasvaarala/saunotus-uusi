-- booking_354 ROLLBACK: vuosikorttikoodit takaisin vanhaan 10 merkin satunnaismuotoon (määrittelyt = DEV ennen 354:ää, dev_annual_functions_before.sql 30.11.2026).
-- Jo myönnetyt eläinkoodit (esim. ILVES07) pysyvät voimassa; vain uusien koodien muoto palautuu. Ei aja kantaan itsestään.

CREATE OR REPLACE FUNCTION booking._annual_card_code_trg()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if new.code is null or btrim(new.code) = '' then new.code := booking._generate_annual_card_code(); else new.code := booking._norm_code(new.code); end if;
  if new.code !~ '^[A-Z0-9-]{3,40}$' then perform booking._err('invalid_code', 'Koodissa saa olla 3–40 merkkiä: kirjaimia A–Z, numeroita ja väliviivoja'); end if;
  perform pg_advisory_xact_lock(hashtextextended('booking:code:' || new.code, 0));
  if exists (select 1 from booking.discount_codes d where d.code = new.code)
     or exists (select 1 from booking.annual_cards a where a.code = new.code and a.id is distinct from new.id) then
    perform booking._err('code_exists', 'Koodi on jo käytössä');
  end if;
  return new;
end $function$
;

CREATE OR REPLACE FUNCTION booking._generate_annual_card_code()
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   -- 31 merkkiä: ei 0/O, 1/I/L
  n constant int := 31; len constant int := 10; c text; b bytea; v int;
begin
  perform pg_advisory_xact_lock(hashtextextended('booking:generate:annual', 0));
  for i in 1..1000 loop
    c := '';
    while char_length(c) < len loop
      b := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');   -- 16 tavua, tavut 6 ja 8 sisältävät versio-/varianttibitit
      for k in 0..15 loop
        continue when k in (6, 8);
        v := get_byte(b, k);
        continue when v >= 248;                                       -- 248 = 8 × 31: tasajakauma
        c := c || substr(alphabet, 1 + v % n, 1);
        exit when char_length(c) = len;
      end loop;
    end loop;
    if not exists (select 1 from booking.annual_cards where code = c) and not exists (select 1 from booking.discount_codes where code = c) then
      return c;
    end if;
  end loop;
  perform booking._err('code_exhausted', 'Vapaata vuosikorttikoodia ei löytynyt');
  return null;
end $function$
;

drop function if exists booking._annual_code_taken(text);
drop table if exists booking.annual_card_code_words;
