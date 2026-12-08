# Koulutussivut /koulutus/ (FI) ja /training/ (EN)

Joonaksen tehtävä 8.12.2026. Oma kokonaisuutensa, piilossa hakukoneilta kunnes Joonas hyväksyy ja domainit (saunakoulutus.fi, saunahealer.com) ohjataan.

- Koodi: `src/training-pages.mjs` (sivut, CSS, faktat), `src/training-texts.mjs` (kaikki näkyvät tekstit, avaimet `page.koulutus.*`, `seo.koulutus.*`, `page.training.*`, `seo.training.*`).
- Tekstit muokattavissa hallinnassa (tuonti 223, `content/site-texts.pending-import-223.json`).
- Faktat (hinnat, päivät, slugit) `TRAINING_FACTS`-objektissa, lähteet: saunakoulutus.fi, saunahealer.com ja kaupan tuotteet (public_product_by_slug). Menneet alkupäivät suodatetaan buildissa pois, joten päivät päivittyvät vain julkaisun yhteydessä.
- Ilmoittautuminen: nykyiset kaupan tuotesivut (`/varaa/#/tuote/<slug>`, EN `/en/book/#/tuote/<slug>`). Ei uutta ilmoittautumista.
- Piilotus: `noindex,nofollow` joka sivulla, robots.txt `Disallow: /koulutus/` ja `/training/`, ei sitemapissa, ei linkkejä muilta sivuilta, hreflang vain näiden kahden välillä. Testi `booking/tests/koulutus-sivut.test.mjs` (CI).
- Kuvat: vain omien sivustojen kuvia, `npm run images:koulutus` (avif/webp, lähde `/workspace/koulutus-src/assets`).

Kun sivut julkaistaan oikeasti: poista noindex ja robots-rivit, lisää sitemapiin, päivitä testi.
