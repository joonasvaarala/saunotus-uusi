# KOO-35: verkkolasku pois julkisesta kaupasta (11.12.2026)

Joonas 11.12.2026: "Ota verkkolaskumahdollisuus pois nettikaupassa toistaiseksi eli ainoastaan pdf-lasku on mahdollista jos halutaan lasku."

- Julkinen kassa (saunavaraus ja hoitovaraus, FI + EN) tarjoaa yritykselle vain **PDF-lasku sähköpostiin** (oletus) ja **Maksa verkossa**.
  Verkkolaskuvaihtoehto ja OVT-/välittäjätunnuskentät eivät näy. Lista on `PUBLIC_INVOICE_METHODS` (`booking/shop/src/company-pay.js`).
- Lähetettävä `p_company` sisältää `invoice_method: 'pdf'` (tai `'online'`), `require_einvoice: false`, ei OVT-tietoja.
- Uusi ohjeteksti `ui.shop.company_pdf_note` (FI tuonti 225; EN-oletus koodissa, EN-rivi Kääntäjälle).
- **Ei DB-muutosta.** `booking._clean_company` hyväksyy edelleen `invoice_method = 'einvoice'` suoralla API-kutsulla (anon-RPC); asiakasta ei estetä palvelimella.
  Jos tämäkin halutaan kiinni, se vaatii migraation (`_clean_company` hylkää einvoicen).
- Hallinta ja vanhat verkkolaskut ennallaan (admin ei käytä `PUBLIC_INVOICE_METHODS`-listaa).
- Palautus: lisää `'einvoice'` listan alkuun (`['einvoice', 'pdf', 'online']`).
