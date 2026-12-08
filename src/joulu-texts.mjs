// Joulun kuluttajasivun /joulu/ tekstit (Joonas 12.26, 8.12.2026): jokainen näkyvä teksti on hallinnassa muokattava sivuteksti (avain page.joulu.* / seo.joulu.*).
// Oletukset = nykyiset tekstit; tuonti 220 (content/site-texts.pending-import-220.json) vie ne kantaan (vain uudet avaimet, vain FI: sivu on suomenkielinen).
// Hinnat eivät ole teksteissä: ne tulevat koodista (JOULU_BUY) ja lisätään {{var:…}}-paikkamerkkeihin, joten hintoja ei voi muuttaa tekstieditorista.
import { tx, getSiteTexts, txTag } from './site-texts.mjs';
import { classForContent, maxLenFor } from './content-texts.mjs';

export const JOULU_TEXTS = {
  'seo.joulu.title': 'Joululahjaksi savusaunan lämpöä | Sipoonjoen Perinnesauna',
  'seo.joulu.description': 'Anna joululahjaksi savusaunan lämpöä: avoin lahjakortti 29–500 €, valmiit paketit kahdelle ja joulusauna 19.–23.12. Sähköinen kortti sähköpostiin maksun jälkeen.',
  'seo.joulu.og_alt': 'Lyhty ja kuusenhavuja lumisella pöydällä',
  'page.joulu.hero.eyebrow': 'Joululahja · Sipoonjoen perinnesauna',
  'page.joulu.hero.title': 'Anna lahjaksi savusaunan lämpöä',
  'page.joulu.hero.text': 'Kaikkea hyvää ei voi kääriä paperiin. Valitse avoin lahjakortti tai valmis paketti kahdelle – sähköinen kortti tulee sähköpostiin maksun jälkeen, omalla tervehdykselläsi.',
  'page.joulu.hero.cta_gift': 'Osta lahjakortti',
  'page.joulu.hero.cta_sauna': 'Varaa joulusauna',
  'page.joulu.hero.alt': 'Lyhty ja kuusenhavuja lumisella pöydällä saunan puuseinää vasten',
  'page.joulu.deadline.strong': 'Ehdit jouluaattoon asti.',
  'page.joulu.deadline.text': 'Sähköinen lahjakortti sähköpostiin maksun jälkeen – tulosta se tai lähetä suoraan saajalle.',
  'page.joulu.deadline.note': 'Tai tule itse: joulusauna 19.–23.12.',
  'page.joulu.gifts.kicker': 'Joululahjat',
  'page.joulu.gifts.title': 'Lahjakortit, jotka lämmittävät',
  'page.joulu.gifts.lead': 'Kaikki lahjakortit ovat voimassa 6 kuukautta. Oman lahjakorttimme voimassaoloa jatketaan maksutta pyydettäessä.',
  'page.joulu.open.ribbon': 'Suosituin joululahja',
  'page.joulu.open.alt': 'Sähköinen avoin lahjakortti, jossa on tervehdys ”Hyvää joulua! Nauti lämpimistä löylyistä.”',
  'page.joulu.open.kicker': 'Avoin lahjakortti',
  'page.joulu.open.title': 'Sinä valitset summan, saaja hetken',
  'page.joulu.open.text': 'Avoin lahjakortti käy kaikkiin Sipoonjoen perinnesaunan palveluihin: löylyihin, rituaaliin ja saunahoitoihin. Sopii, kun et tiedä, mitä saaja toivoo.',
  'page.joulu.open.choose': 'valitse arvo itse',
  'page.joulu.open.tick1': 'Sähköpostiin maksun jälkeen',
  'page.joulu.open.tick2': 'Oma tervehdys korttiin',
  'page.joulu.open.tick3': 'Toimituksen voi ajastaa esimerkiksi jouluaatoksi',
  'page.joulu.open.cta': 'Osta avoin lahjakortti',
  'page.joulu.pairs.kicker': 'Paketit kahdelle',
  'page.joulu.pairs.title': 'Valmis lahja kahdelle – ilman arvailua',
  'page.joulu.pairs.lead': 'Kolme valmista lahjaa kahdelle. Lahjakortti kertoo saajalle heti, mitä lahja sisältää.',
  'page.joulu.pairs.valid': 'Joulutarjoukset voimassa 24.12. asti',
  'page.joulu.arki.badge': 'Vain täällä',
  'page.joulu.arki.alt': 'Lahjakortti: arkivuorojen lahjakortti kahdelle',
  'page.joulu.arki.kicker': 'Kahdelle · arkisin',
  'page.joulu.arki.title': 'Arkivuorojen lahjakortti kahdelle',
  'page.joulu.arki.text': 'Kaksi pääsyä savusaunan yleiselle vuorolle arkipäivinä. Saatavilla vain tältä joulusivulta.',
  'page.joulu.arki.cond1': 'Voimassa ma–to yleisillä vuoroilla',
  'page.joulu.arki.cond2': 'Voi käyttää kahdessa osassa',
  'page.joulu.arki.cond3': 'Ei voimassa 24.–30.12.',
  'page.joulu.arki.cond4': 'Voimassa 6 kk ostopäivästä',
  'page.joulu.arki.cta': 'Osta arkivuorojen lahjakortti',
  'page.joulu.entry.alt': 'Lahjakortti: savusaunavuoro kahdelle',
  'page.joulu.entry.kicker': 'Kahdelle',
  'page.joulu.entry.title': 'Savusaunavuoro',
  'page.joulu.entry.text': 'Käy kaikille yleisille vuoroille myös viikonloppuisin.',
  'page.joulu.entry.cta': 'Osta lahjakortti',
  'page.joulu.peat.badge': 'Joulutarjous',
  'page.joulu.peat.alt': 'Lahjakortti: savusaunaelämys turvenaamiolla ja jalkakylvyllä',
  'page.joulu.peat.kicker': 'Kahdelle',
  'page.joulu.peat.title': 'Savusaunaelämys turvenaamiolla ja jalkakylvyllä',
  'page.joulu.peat.includes': 'Sisältää yleisen savusaunavuoron sekä turvenaamion ja jalkakylvyn kahdelle.',
  'page.joulu.peat.cta': 'Osta lahjakortti',
  'page.joulu.price.normal': 'Normaalihinta',
  'page.joulu.price.per2': '/ 2 hlö',
  'page.joulu.more.label': 'Lisää vaihtoehtoja kahdelle:',
  'page.joulu.more.treatment': 'Savusaunaelämys ja saunahoito {{var:price}}',
  'page.joulu.more.saunotus': 'Savusaunaelämys ja saunotus {{var:price}}',
  'page.joulu.sauna.eyebrow': 'Sipoonjoen joulusauna',
  'page.joulu.sauna.title': 'Joulu alkaa savusaunasta',
  'page.joulu.sauna.text': 'Jouluna on aika pysähtyä, käydä läpi menneen vuoden tapahtumia ja valmistautua uuteen alkuun. Tule saunottajan ohjaamaan joulusaunaseremoniaan, jossa pääosassa ovat oljet, havut ja olut.',
  'page.joulu.sauna.alt': 'Saunoja hengittää kuusenhavujen tuoksua savusaunassa',
  'page.joulu.sauna.fact_when': 'Ajat',
  'page.joulu.sauna.fact_when_value': 'la 19.12.–ke 23.12.2026\nklo 14, 16 ja 18',
  'page.joulu.sauna.fact_price': 'Hinta',
  'page.joulu.sauna.fact_price_unit': '/ hlö',
  'page.joulu.sauna.fact_duration': 'Kesto',
  'page.joulu.sauna.fact_duration_value': '2 h',
  'page.joulu.sauna.fact_age': 'Ikäraja',
  'page.joulu.sauna.fact_age_value': '15 vuotta',
  'page.joulu.sauna.tick1': 'Alkumalja (havuteetä)',
  'page.joulu.sauna.tick2': 'Ohjattu joulusaunaseremonia (n. 30 min)',
  'page.joulu.sauna.tick3': 'Vapaata saunomista savusaunan pehmeissä löylyissä (n. 1 h)',
  'page.joulu.sauna.tick4': 'Alkoholiton olut',
  'page.joulu.sauna.cta': 'Varaa joulusauna',
  'page.joulu.steps.kicker': 'Viime hetken lahja',
  'page.joulu.steps.title': 'Vielä ehdit antaa lämpöä',
  'page.joulu.steps.s1_title': 'Valitse lahjakortti',
  'page.joulu.steps.s1_text': 'Avoin kortti {{var:min}}–{{var:max}} tai valmis paketti kahdelle.',
  'page.joulu.steps.s2_title': 'Lisää tervehdys',
  'page.joulu.steps.s2_text': 'Kirjoita omat sanasi korttiin, esimerkiksi ”Hyvää joulua!”.',
  'page.joulu.steps.s3_title': 'Toimitus sähköpostiin',
  'page.joulu.steps.s3_text': 'Kortti tulee sähköpostiin maksun jälkeen. Voit lähettää sen itsellesi tai suoraan saajalle ja ajastaa toimituksen.',
  'page.joulu.faq.kicker': 'Usein kysyttyä',
  'page.joulu.faq.title': 'Lyhyesti lahjakortista',
  'page.joulu.faq.q1': 'Kuinka kauan lahjakortti on voimassa?',
  'page.joulu.faq.a1': 'Lahjakortit ovat voimassa 6 kuukautta ostopäivästä. Jos korttia ei ehditä käyttää, oman lahjakorttimme voimassaoloa jatketaan maksutta pyydettäessä.',
  'page.joulu.faq.q2': 'Miten lahjakortti toimitetaan?',
  'page.joulu.faq.a2': 'Lahjakortti on sähköinen. Se tulee sähköpostiin maksun jälkeen, joko sinulle tai suoraan saajalle. Voit tulostaa sen tai välittää sen eteenpäin.',
  'page.joulu.faq.q3': 'Voinko ajastaa toimituksen jouluaatoksi?',
  'page.joulu.faq.a3': 'Kyllä. Toimituksen voi ajastaa haluamallesi päivälle ja kellonajalle, esimerkiksi jouluaatoksi.',
  'page.joulu.faq.q4': 'Miten maksan?',
  'page.joulu.faq.a4': 'Maksu tehdään verkossa Montonion kautta.',
  'page.joulu.faq.q5': 'Miten saaja käyttää lahjakortin?',
  'page.joulu.faq.a5': 'Saaja varaa ajan osoitteessa saunotus.fi, valitsee maksuvaiheessa ”Maksa lahjakortilla” ja syöttää kortin koodin.',
  'page.joulu.faq.q6': 'Mikä on joulusaunan ikäraja?',
  'page.joulu.faq.a6': 'Sipoonjoen joulusaunan ikäraja on 15 vuotta.',
  'page.joulu.band.eyebrow': 'Hyvää joulua',
  'page.joulu.band.title': 'Anna lahjaksi aikaa, lämpöä ja hyvää oloa',
  'page.joulu.band.cta_gift': 'Osta lahjakortti',
  'page.joulu.band.cta_sauna': 'Varaa joulusauna',
};

const quiet = { warn() {} };

/**
 * Teksti avaimella. Palauttaa HTML-suojatun (esc) tekstin; {{var:x}} korvataan vars[x]:llä (hinnat koodista).
 * Kun avain on kannassa, tx() merkitsee sen mallitason merkintäkierroksella (data-tx), jolloin hallinnan muokkaus päivittyy sivulle.
 * Paikkamerkillinen teksti: merkintä tehdään kunkin tekstiosan ympärille samalla avaimella, joten hinta pysyy koodissa eikä muutu editorista.
 */
export function jt(key, esc, vars = null, opts = {}) {
  const fallback = JOULU_TEXTS[key];
  if (fallback == null) throw new Error(`joulusivun teksti puuttuu: ${key}`);
  const fill = (s) => s.replace(/\{\{var:(\w+)\}\}/g, (_, n) => {
    if (!vars || vars[n] == null) throw new Error(`joulusivu: paikkamerkki ${n} puuttuu (${key})`);
    return String(vars[n]);
  });
  // Ilman paikkamerkkejä tx() hoitaa merkinnän itse.
  if (!/\{\{var:/.test(fallback)) {
    const t = tx(key, 'fi', { fallback, log: quiet });
    if (!opts.lines) return esc(t);
    // Rivinvaihdot → <br>: merkintä (jos tx merkitsi) puretaan ja tehdään uudelleen rivi kerrallaan samalla avaimella.
    const marked = /^\uE000(\d+)\uE001([^\uE000\uE001\uE002]*)\uE002$/.exec(t);
    const body = marked ? marked[2] : t;
    return body.split('\n').map((l) => esc(marked && l ? txTag.fn(key, 'fi', l) : l)).join('<br>');
  }
  // Paikkamerkillinen: tx() ei merkitse tekstiä, jossa on paikkamerkkejä → hae teksti ja merkitse tekstiosat itse merkintäkierroksella.
  // Kannan teksti luetaan suoraan indeksistä (paikkamerkkejä ei täytetä); puuttuu → repon oletus.
  const state = getSiteTexts();
  const row = state?.idx?.get(key)?.fi;
  const plain = row && String(row.text).trim() ? String(row.text) : fallback;
  const src = plain;
  const inDb = !!(state && state.idx && state.idx.get(key)?.fi);
  const mark = (t) => (txTag.fn && inDb && t ? txTag.fn(key, 'fi', t) : t);
  return src.split(/(\{\{var:\w+\}\})/).map((p) => (/^\{\{var:/.test(p) ? esc(fill(p)) : mark(esc(p)))).join('');
}

/** Tuonti 220: rivit (vain FI). */
export function jouluImportRows() {
  return Object.entries(JOULU_TEXTS).map(([key, text]) => ({
    key, lang: 'fi', text,
    class: classForContent(key, text),
    kind: 'plain',
    max_len: maxLenFor(text),
    placeholders: [...new Set(text.match(/\{\{var:\w+\}\}/g) || [])],
    reason: 'Joulun kuluttajasivu /joulu/ (Joonas 8.12.2026): kaikki näkyvät tekstit muokattaviksi hallinnassa; vain FI, sivu on suomenkielinen',
  }));
}
