# Englanninkielisen sivuston tarkistus (SIVU-EN-01), UX-vaihe 3 / osa 16

Tehty 4.12.2026 (Helsingin aika). Ei migraatiota, ei uutta tekstituontia, ei hinta-, ALV- tai URL-muutoksia. Kaikki luku tehtiin vain luvulla (PROD SELECT, julkinen sivusto, paikallinen build).

## Mitä tarkistettiin
1. PRODin build-sivut: 13 FI/EN-sivuparia (rakenne: otsikot, kuvat, linkit, merkkimäärä, html lang, hreflang, og:locale, otsikko) ja kaikki 60 EN-HTML-sivua suomenkielisten merkkijonojen varalta.
2. Julkinen EN-kauppa selaimella (`/en/book/`, 18 tuotesivua, `/en/order/`, `/en/pay/`, `/en/gift-card/`, `/en/drinks/`, `/en/annual-pass/`, `/en/companies/`): näkyvä teksti ja alt/title/aria-label.
3. Kaupan 21 FI/EN-sanakirjaa (i18n, order, gift, hold, options, pay, quiet, reduce, slot-start, training, waitlist ym.): avainjoukot ja suomenkieliset merkit EN-puolella.
4. Tietokanta (PROD, vain luku): `svc_texts_stale_en`, FI/EN-parit `site_texts`, tuotteiden `*_en`-kentät, `admin_texts_drift`-vastaava SELECT.

## Korjattu koodissa (tämä PR)
| Löydös | Korjaus |
| --- | --- |
| EN-etusivun ja EN-kaupan tapahtuma- ja tuotekuvien alt oli suomeksi ("Saunottajien yhteisöpäivä", "Savusaunan jälkilöylyt", "Saunahoito opiskelijatyönä", "Perinnesaunotusilta", "Sipoonjoen joulusauna"). Syy: `product_config.image_alt` on vain suomeksi ja tyhjä alt jätti sen käyttöön. | `src/render.mjs` (esirenderöity tapahtumakortti): alt = sivun kielen nimi. `booking/shop/src/quiet-week.js` (elävä päivitys), `booking/shop/src/shop.js` (kauppakortit ja hero), `booking/shop/src/product-cards-live.js` (EN-sivulla ei käytetä FI-alt:ia). |
| EN-ehdoista puuttui "Annual pass terms" (FI-ehdoissa 8 kohtaa, EN:ssä 7). | `content/pages/terms.json`: EN-lista sama kuin FI (kohta 9 lisätty). EN-teksti ('Annual pass terms') oli jo PRODin `kb.policies`-taulussa, mutta ei repon kb-snapshotissa: lisätty snapshotiin `content/kb/kb.json` (vain kohta 9, PRODin tekstillä sellaisenaan). |
| `/en/black-week/`-ohjaussivu oli `lang="fi"` ja suomenkielinen otsikko. | `src/seo-enhance.mjs` `redirectHtml`: `/en/`-kohde saa englannin ensin (html lang, title, description, h1), suomi toisena. FI-kohde ennallaan. |
| 404-sivu oli kaksikielinen mutta aina `lang="fi"`, suomenkielinen title ja suomi ensin myös `/en/`-poluilla. | `src/render.mjs` `notFound`: `/en/`-polulla pieni skripti vaihtaa englannin ensimmäiseksi, asettaa html lang ja title. Molemmat järjestykset ovat valmiina HTML:ssä, yksi h1 kummassakin. |

Testit: `tests/en-tarkistus-376.test.mjs` (6 testiä), CI-askel lisätty.

## Ei korjattu koodissa: päätettävää tai käännettävää
### Kääntäjälle (EN-tekstit tulevat Kääntäjältä, ei koodista)
- **Vanhentuneet EN-tekstit** (`svc_texts_stale_en`, 4 kpl):
  - `shift_offer.whatsapp.welcome` (FI julkaistu 25.10., EN 24.10.)
  - `ui.admin.dayact.err_unsupported` (FI korjattu 3.12. klo 20.34, EN klo 20.32; sisältö lienee kunnossa, tarkista)
  - `giftpkg.mv_yleiset_mato.name` ja `.description` (Musta viikko -paketti; FI 24.11., EN 21.11.; kampanja päättyi 30.11.)
- **Tuotteet, joilla ei ole FI- eikä EN-kuvausta**: 82 Virvoitusjuoma, 115–119 (Retreat 1–3, Full Training ×2), 120 Saunottajakoulutus 2027, 122 Vuosi saunassa -kirja. EN-nimi on olemassa. Kuvaus tulee ensin suomeksi (Joonas) ja sitten EN (Kääntäjä).
- **EN-nimi sama kuin FI-nimi**: tuote 122 "Vuosi saunassa -kirja" (kirjan nimen EN-muoto päätettävä). Tuotteet 114–119 ovat englanninkielisiä myös suomessa (tarkoituksella).
- **Artikkelien tagit EN-sivuilla suomeksi** (27 tagisivua, esim. perinne, savusauna sipoo, jälkilöylyt, saunottaja). Tagit ja niiden URL-osoitteet ovat artikkelirivin yhteinen suomenkielinen kenttä; EN-nimiä ei ole tietokannassa.
- 51 lukittua `product.*.price_text` -riviä ilman EN-riviä: ei näy sivulla (hinta lasketaan), ei toimenpidettä.
- 93 FI/EN-identtistä riviä: lähes kaikki ovat oikein (nimi Tapio, yksiköt, maksutavat, `{{var:…}}`-pohjat, brändinimi).

### Tarkistettu ja kunnossa
- 13/13 sivuparia: otsikkorakenne, kuvat, linkit ja merkkimäärä vastaavat (ehdot korjattu yllä), hreflang fi/en/x-default sisältösivuilla, og:locale en_US.
- Kaupan 21 sanakirjaa: avainjoukot FI = EN, ei suomenkielisiä merkkejä EN-puolella (ei-käännettävät sanat kuten löyly, Rauni, Elämyslahjat poislukien).
- `admin_texts_drift`-vastaava: 1290 lähdesidottua riviä, 0 poikkeamaa.
- EN-tilaussivu, maksusivu, lahjakortti, vuosikortti, yrityssivu: ei suomenkielistä näkyvää tekstiä (kuva-alt-korjausten jälkeen).

## Liiketoimintakysymykset
1. Käännetäänkö artikkelien tagit englanniksi? Se vaatisi `tags_en`-kentän (migraatio) ja EN-tagien URL-osoitteet (nyt suomenkielisiä; URL-muutos vaatii luvan ja uudelleenohjaukset).
2. EN-404-sivun yläpalkki ja alatunniste ovat suomenkieliset (sivu on yksi staattinen tiedosto). Tehdäänkö erillinen EN-versio palvelimen asetuksella (`/en/` → `404-en.html`)? Vaatii palvelinasetuksen, jota en muuta.
3. Kirjan "Vuosi saunassa" EN-nimi ja kuvaukset tuotteille 82, 115–120, 122.
4. Musta viikko -lahjakorttipaketti `mv_yleiset_mato`: onko se vielä käytössä (tekstit ovat vanhentuneet, kampanja päättyi 30.11.)?
