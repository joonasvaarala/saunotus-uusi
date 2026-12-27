# booking_429: DEV ja tuotanto erosivat

Alkuperäinen tiedosto `booking_429_financial_cron_secrets_cutover.sql` (md5 `49e0cfe67d46264f257ba646530c39fe`) epäonnistui sekä DEVissä että tuotannossa ja peruuntui kokonaan, koska postgres-roolilla ei ole UPDATE-oikeutta tauluun `cron.job` (42501). Sitä ei tallenneta repoon ajettuna migraationa.

Tuotantoon ajettu versio on repossa nimellä `booking/supabase/migrations/20261227001656_booking_429_financial_cron_secrets_cutover.sql`.

- PROD `schema_migrations.version` = `20261227001656`, nimi `booking_429_financial_cron_secrets_cutover`, md5 `78efe602d88f1a4c0b783b3dc80bdcb2`.
- Versio käyttää `cron.alter_job`-funktiota suoran `UPDATE cron.job` -lauseen sijaan. Vault-salaisuudet luodaan vain, jos niitä ei vielä ole. Arvoja ei ole tiedostossa.

DEViin ajettu versio on tässä kansiossa, ei `migrations/`-kansiossa, koska se ei ole tuotannon migraatio eikä sitä pidä ajaa uudelleen tuotantoon.

- Tiedosto: `booking_429_financial_cron_secrets_cutover_dev_structure_only.sql`
- DEV `schema_migrations.version` = `20261227001610`, nimi `booking_429_financial_cron_secrets_cutover`, md5 `df1f21b435542f6a7a00e5e80f94ff2c`.
- DEV-versiosta puuttuvat Vault-salaisuuksien luonti ja pg_cron-komentojen päivitys. DEVissä ei ole näitä cron-ajoja, eikä DEViin luotu erillisiä Vault-salaisuuksia. Mukana on vain funktioiden `booking.procountor_daily_dispatch` ja `booking.monthly_report_dispatch` rakenneosa.

Rollback, joka käyttää `cron.alter_job`-funktiota: `booking/supabase/rollbacks/20261227001656_booking_429_ROLLBACK.sql`, md5 `8e662d29fff29349aa92429eaa0c31ba`.
