# Tuotantokannan kuorman kevennys (booking_396, 9.12.2026)

Tausta: tuotantokanta hidastui 9.12.2026 klo 15.00–15.12 (Suomen aikaa), 303 aikakatkaisua. Joonas pyysi selvityksen ja toteutuksen.

## Kanta (Bottiavustus, jo ajettu DEV + PROD)

- `booking/supabase/migrations/20261209134259_booking_396_perf_load_reduction.sql` (DEV 20261209134222, PROD 20261209134259): pending-tilausten osittainen indeksi,
  `ops_health()`-välimuisti (`booking.ops_cron_last_run`, `booking.ops_cron_scan_state`), `expire_holds()`: arkistointi ja rate limit -siivous joka 5. minuutti, ANALYZE.
- `booking/supabase/manual/booking_396b_cron_schedule_PROD_ONLY.sql`: vain tuotanto (DEV:ssä ei cron-ajoja), samaan tapaan kuin muut `manual/`-kansion cron-tiedostot.
  Ei migraatioketjussa, joten paikallinen ketju ja testit eivät aja sitä.

## Sivusto (tämä PR)

Hoitojen saatavuushaku (`public_treatment_availability`, `booking/shop/src/treatments.js`):

- Haut tasataan tänään-päivästä alkaviin 7 päivän lohkoihin (sama jako kuin etusivun viikko-ohjelmassa). Puuttuvat vierekkäiset lohkot haetaan kahden lohkon (14 pv) kutsuina.
- Päivänäkymä hakee valitun päivän lohkon (ennen liukuva 14 pv ikkuna, joka haki jokaisella päivän vaihdolla jokaiselle hoidolle uudestaan).
- Valmiit vastaukset säilyvät `sessionStorage`ssa saman 3 min TTL:n ajan: etusivu, päivänäkymä, tuotesivu ja maksusivu jakavat samat haut sivulatausten yli.
  Varaus (`createBooking`, `changeBooking`) tyhjentää välimuistin kuten ennen.
- Tulos ei muutu: rivit rajataan aina pyydettyyn väliin, ja palvelin laskee jokaisen päivän itsenäisesti.

## Repon ulkopuolella

- Valvonta (Hetzner, `~/valvonta`, Varmistaja): `uptime.sh` (5 min) ja `sync_watch.sh` (15 min) kutsuvat molemmat `rpc/ops_health`;
  vartin tasalla kutsuja tulee kaksi samalla sekunnilla. Ehdotus: `uptime.sh`-kohde `supabase-rest-db` → `rpc/public_settings` (kevyt), ja
  `sync_watch.sh` ajetaan `*/10`. Tällöin `ops_health` kerran 10 minuutissa, ei tuplakutsuja.
- Varauskalenterin vienti (`booking_calendar_export`, pg_cron, jobid 48) → `booking/supabase/manual/booking_397_calendar_export_15m.sql`
  (vain tuotanto, */5 → */15). Bottiavustus ajoi vain tuotantoon 9.12.2026 klo 18.30 (Suomen aikaa); DEViin ei ajettu. Ei migraatioketjussa.
  Lähdetiedoston otsikossa lukee vielä "EI AJETTU MIHINKÄÄN" (luonnosvaihe); tiedosto on repossa tavu-identtisenä ajetun kanssa (md5 b1e201ac…).
