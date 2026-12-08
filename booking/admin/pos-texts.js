// Pikakassan tekstit (FI+EN). Tuotannossa sama sisältö tuodaan site_texts-tauluun (pending-import-12).
// Uudet muokkaus- ja QR-myyntitekstit: pending-import-16 (POS_EDIT_TEXTS).
// Maksupopupin uudet avaimet: pending-import-17 (POS_PAY_TEXTS). Sanakirja on varalla, kunnes tuonti on ajettu.
// Maksulinkin sähköposti: pending-import-18 (POS_LINK_TEXTS). Allekirjoitus Tapio on email.payment_link.sign_name.
// Asiakaskentän uusi otsikko ja vihje: pending-import-113 (POS_CUSTOMER_TEXTS). Vanhat ui.pos.email / email_help jäävät tuoduiksi.
// HALL-KASSA-01: ui.pos.cart, ui.pos.qty_less, ui.pos.qty_more (tuonti: content/site-texts.pending-import-159.json).
// public_get_site_texts peittää ui.pos.*-avaimet. Haku epäonnistuu tai rivi puuttuu → sanakirja.
import { getLang } from './talous-i18n.js';
import { getSiteTexts, clearSiteTextsCache } from './site-texts-cache.js';

// HALL-KASSA-01: ostoskori ja määräpainikkeiden nimet (pending-import-159).
export const POS_CART_TEXTS = {
  fi: { 'cart': 'Ostoskori', 'qty_less': 'Vähennä', 'qty_more': 'Lisää' },
  en: { 'cart': 'Cart', 'qty_less': 'Decrease', 'qty_more': 'Increase' },
};

export const POS_TEXTS = {
  fi: {
    'nav': 'Pikakassa',
    'title': 'Pikakassa',
    'pay': 'Maksa',
    'lines': 'Maksurivit',
    'total': 'Yhteensä',
    'empty': 'Ostoskori on tyhjä',
    'remove': 'Poista',
    'qty': 'Määrä',
    'method': 'Maksutapa',
    'method_link': 'Maksulinkki',
    'method_mobilepay': 'MobilePay',
    'method_qr': 'QR-koodi',
    'method_push': 'Pyyntö puhelimeen',
    'method_terminal': 'Korttipääte',
    'terminal_later': 'Tulossa',
    'phone': 'Puhelinnumero',
    'phone_invalid': 'Anna suomalainen matkapuhelinnumero',
    'paid': 'Maksettu',
    'waiting': 'Odotetaan maksua',
    'link_help': 'Asiakas avaa linkin tai skannaa koodin',
    'qr_help': 'Asiakas skannaa koodin omalla puhelimellaan',
    'push_help': 'Pyyntö lähtee asiakkaan MobilePay-sovellukseen',
    'no_products': 'Pikakassaan ei ole valittu tuotteita',
    'pick_method': 'Valitse maksutapa maksuriveistä',
    'gift_blocked': 'Lahjakortti myydään Talous-näkymässä',
    'age': 'Ikärajallinen',
    'devices': 'Kylmälaitteet',
    'device_name': 'Laitteen nimi',
    'device_location': 'Sijainti',
    'device_add': 'Lisää laite',
    'device_print': 'Tulosta QR',
    'print_help': 'Skannaa koodi ja maksa juoma puhelimella',
    'product_pos': 'Näytä pikakassassa',
    'product_pos_sort': 'Pikakassan järjestys',
    'product_fridge': 'Myytävissä kylmälaitteessa',
    'product_age': 'Ikärajallinen tuote',
    'fridge_warn': 'Kylmälaitteeseen vain virvoitusjuomia',
    'alcohol_warn': 'Tuotteen nimi näyttää alkoholilta, sitä ei voi myydä kylmälaitteessa',
    'next': 'Seuraava asiakas',
    'close': 'Sulje',
    'mp_off': 'MobilePay ei ole käytössä',
    'visma_off': 'Verkkomaksu ei ole käytössä',
    'badge_pos': 'Pikakassa',
    'badge_fridge': 'Kylmälaite',
    'pay_legal': 'Maksu vahvistetaan ennen luovutusta. Kuitti syntyy, kun maksu on kirjautunut.',
  },
  en: {
    'nav': 'Quick till',
    'title': 'Quick till',
    'pay': 'Pay',
    'lines': 'Payment lines',
    'total': 'Total',
    'empty': 'The cart is empty',
    'remove': 'Remove',
    'qty': 'Quantity',
    'method': 'Payment method',
    'method_link': 'Payment link',
    'method_mobilepay': 'MobilePay',
    'method_qr': 'QR code',
    'method_push': 'Request to phone',
    'method_terminal': 'Card terminal',
    'terminal_later': 'Coming later',
    'phone': 'Phone number',
    'phone_invalid': 'Enter a Finnish mobile number',
    'paid': 'Paid',
    'waiting': 'Waiting for payment',
    'link_help': 'The customer opens the link or scans the code',
    'qr_help': 'The customer scans the code with their own phone',
    'push_help': 'The request is sent to the customer MobilePay app',
    'no_products': 'No products are selected for the till',
    'pick_method': 'Choose a payment method from the lines',
    'gift_blocked': 'Gift cards are sold in the finance view',
    'age': 'Age restricted',
    'devices': 'Fridges',
    'device_name': 'Device name',
    'device_location': 'Location',
    'device_add': 'Add device',
    'device_print': 'Print QR',
    'print_help': 'Scan the code and pay for the drink on your phone',
    'product_pos': 'Show in the quick till',
    'product_pos_sort': 'Till order',
    'product_fridge': 'Sold in the fridge',
    'product_age': 'Age-restricted product',
    'fridge_warn': 'Only soft drinks belong in the fridge',
    'alcohol_warn': 'The product name looks like alcohol and cannot be sold from the fridge',
    'next': 'Next customer',
    'close': 'Close',
    'mp_off': 'MobilePay is not enabled',
    'visma_off': 'Online payment is not enabled',
    'badge_pos': 'Till',
    'badge_fridge': 'Fridge',
    'pay_legal': 'Payment is confirmed before the goods are handed over. The receipt is created when the payment is recorded.',
  },
};

export const POS_EDIT_TEXTS = {
  fi: {
    edit: 'Muokkaa pikakassaa',
    add: 'Lisää tuote pikakassaan',
    search: 'Hae tuotetta',
    in_till: 'Pikakassassa',
    not_shop: 'Ei näy verkkokaupassa',
    up: 'Siirrä ylös',
    down: 'Siirrä alas',
    done: 'Valmis',
    empty_help: 'Lisää tuotteita pikakassaan. Mukana voivat olla myös tuotteet, jotka eivät näy verkkokaupassa.',
    qr_sale: 'Ostettavissa QR-linkillä',
    qr_sale_hint: 'Linkki ei näytä tuotetta verkkokaupan listassa. Ikärajallista tuotetta ei voi valita.',
    alcohol_qr: 'Tuotteen nimi näyttää alkoholilta, sitä ei voi myydä QR-linkillä',
    badge_qr: 'QR-linkki',
    added: 'Tuote lisätty pikakassaan',
    removed_pos: 'Tuote poistettu pikakassasta',
  },
  en: {
    edit: 'Edit the quick till',
    add: 'Add a product to the quick till',
    search: 'Search for a product',
    in_till: 'On the till',
    not_shop: 'Hidden from the shop',
    up: 'Move up',
    down: 'Move down',
    done: 'Done',
    empty_help: 'Add products to the till. Products that are hidden from the shop can be included.',
    qr_sale: 'Purchasable with a QR link',
    qr_sale_hint: 'The link does not list the product in the shop. An age-restricted product cannot be selected.',
    alcohol_qr: 'The product name looks like alcohol and cannot be sold with a QR link',
    badge_qr: 'QR link',
    added: 'Product added to the quick till',
    removed_pos: 'Product removed from the quick till',
  },
};

export const POS_LINK_TEXTS = {
  fi: {
    email: 'Asiakkaan sähköposti',
    email_help: 'Maksulinkki lähetetään tähän osoitteeseen',
    email_invalid: 'Tarkista sähköpostiosoite',
    email_required: 'Anna sähköpostiosoite',
    link_sent_to: 'Linkki lähtee osoitteeseen',
    mail_pending: 'Viesti on jonossa',
    mail_sent: 'Viesti on lähetetty',
    mail_dry_run: 'Testitila: viesti ei lähde oikeasti',
    mail_failed: 'Viestin lähetys epäonnistui',
    mail_resend: 'Lähetä uudelleen',
    mail_off: 'Sähköpostilähetys ei ole käytössä',
    vismapay_off: 'Verkkomaksu ei ole käytössä, joten maksulinkillä ei voi maksaa',
  },
  en: {
    email: 'Customer email',
    email_help: 'The payment link is sent to this address',
    email_invalid: 'Check the email address',
    email_required: 'Enter an email address',
    link_sent_to: 'The link is sent to',
    mail_pending: 'The message is queued',
    mail_sent: 'The message has been sent',
    mail_dry_run: 'Test mode: the message is not actually sent',
    mail_failed: 'Sending the message failed',
    mail_resend: 'Send again',
    mail_off: 'Email sending is turned off',
    vismapay_off: 'Online payment is off, so the payment link cannot be used',
  },
};

export const POS_CUSTOMER_TEXTS = {
  fi: {
    customer: 'Asiakas (nimi tai sähköposti)',
    customer_help: 'Hae asiakasrekisteristä tai kirjoita sähköposti. Maksulinkki lähetetään tähän osoitteeseen.',
    customer_list: 'Asiakkaat',
  },
  en: {
    customer: 'Customer (name or email)',
    customer_help: 'Search the customer register or type an email. The payment link is sent to this address.',
    customer_list: 'Customers',
  },
};

export const POS_PAY_TEXTS = {
  fi: {
    pay_title: 'Maksu',
    amount: 'Summa',
    confirm: 'Vahvista maksu',
    choose_method: 'Valitse maksutapa',
    wait: 'Odotetaan',
  },
  en: {
    pay_title: 'Payment',
    amount: 'Amount',
    confirm: 'Confirm payment',
    choose_method: 'Choose a payment method',
    wait: 'Please wait',
  },
};


export const POS_CUSTOM_TEXTS = {
  fi: {
    custom_add: 'Lisää vapaa rivi',
    custom_title: 'Vapaa rivi',
    custom_description: 'Kuvaus',
    custom_qty: 'Määrä',
    custom_price: 'Yksikköhinta (€)',
    custom_vat: 'ALV',
    custom_save: 'Lisää koriin',
    custom_cancel: 'Peruuta',
    custom_open: 'Vapaan rivin kentät',
    description_required: 'Anna kuvaus',
    description_long: 'Kuvaus on liian pitkä (enintään 200 merkkiä)',
    description_invalid: 'Kuvaus ei ole kelvollinen',
    quantity_invalid: 'Määrän pitää olla 1–20',
    price_invalid: 'Anna hinta euroina (esim. 5,50)',
    vat_invalid: 'Valitse sallittu ALV-kanta',
    vat_breakdown: 'ALV-erittely',
    custom_preset_book: 'Kirja 13,5 %',
    custom_preset_book_desc: 'Kirja',
    custom_vat_opt_book: '13,5 % (kirjat)',
    custom_vat_book_hint: 'Kirjan ALV on 13,5 %. Tarkista ALV-kanta.',
  },
  en: {
    custom_add: 'Add custom line',
    custom_title: 'Custom line',
    custom_description: 'Description',
    custom_qty: 'Quantity',
    custom_price: 'Unit price (€)',
    custom_vat: 'VAT',
    custom_save: 'Add to cart',
    custom_cancel: 'Cancel',
    custom_open: 'Custom line fields',
    description_required: 'Enter a description',
    description_long: 'Description is too long (max 200 characters)',
    description_invalid: 'Description is not valid',
    quantity_invalid: 'Quantity must be 1–20',
    price_invalid: 'Enter the price in euros (e.g. 5.50)',
    vat_invalid: 'Choose an allowed VAT rate',
    vat_breakdown: 'VAT breakdown',
    custom_preset_book: 'Book 13.5 %',
    custom_preset_book_desc: 'Book',
    custom_vat_opt_book: '13.5 % (books)',
    custom_vat_book_hint: 'The VAT rate for books is 13.5 %. Check the VAT rate.',
  },
};

// Kortti puhelimella (CheckoutX / Surfboard demo, booking_286): pending-import-141 (POS_CHECKOUTX_TEXTS). Näkyy vain testitilassa.
export const POS_CHECKOUTX_TEXTS = {
  fi: {
    method_checkoutx: 'Kortti puhelimella (CheckoutX)',
    cx_test_note: 'Testiympäristö: CheckoutX-maksut mitätöidään, eikä rahaa veloiteta.',
    cx_simulated: 'Simuloitu maksu: CheckoutX-sovellusta ei avata, eikä rahaa liiku. Maksu hyväksytään muutaman sekunnin kuluttua.',
    cx_phone: 'Tämä puhelin',
    cx_pick: 'Valitse puhelin',
    cx_no_terminal: 'Tätä puhelinta ei ole liitetty CheckoutX:ään.',
    cx_register: 'Liitä tämä puhelin CheckoutX:ään',
    cx_register_label: 'Puhelimen nimi',
    cx_register_wait: 'Vahvista liitos CheckoutX-sovelluksessa ja palaa sitten tähän näkymään.',
    cx_register_done: 'Puhelin on liitetty CheckoutX:ään.',
    cx_register_expired: 'Liitoskoodi vanheni. Yritä uudelleen.',
    cx_register_admin: 'Pyydä ylläpitäjää liittämään tämä puhelin CheckoutX:ään.',
    cx_open: 'Avaa CheckoutX',
    cx_configure: 'Valmistele CheckoutX',
    cx_waiting_help: 'Asiakas koskettaa korttia tai puhelinta tämän puhelimen takaosaan. Palaa sitten tähän näkymään.',
    cx_failed: 'Korttimaksu ei onnistunut.',
    cx_cancelled: 'Korttimaksu peruttiin.',
    cx_retry: 'Yritä uudelleen',
    cx_cancel: 'Peru maksu',
    cx_already_paid: 'Asiakas ehti maksaa, joten maksua ei peruttu.',
    cx_off: 'Kortti puhelimella ei ole käytössä.',
    cx_not_configured: 'CheckoutX-tunnukset puuttuvat. Maksua ei aloitettu.',
    cx_not_connected: 'Puhelimen CheckoutX ei ole yhteydessä. Valmistele CheckoutX ja yritä uudelleen.',
    cx_unavailable: 'CheckoutX ei vastaa juuri nyt. Yritä hetken kuluttua uudelleen.',
    cx_provider_error: 'CheckoutX ei hyväksynyt maksua. Yritä uudelleen.',
    cx_in_progress: 'Tilauksella on jo avoin maksu toisella maksutavalla.',
    cx_forbidden: 'Sinulla ei ole oikeutta tähän toimintoon.',
  },
  en: {
    method_checkoutx: 'Card on phone (CheckoutX)',
    cx_test_note: 'Test environment: CheckoutX payments are voided and no money is charged.',
    cx_simulated: 'Simulated payment: the CheckoutX app is not opened and no money moves. The payment is approved after a few seconds.',
    cx_phone: 'This phone',
    cx_pick: 'Choose phone',
    cx_no_terminal: 'This phone is not linked to CheckoutX.',
    cx_register: 'Link this phone to CheckoutX',
    cx_register_label: 'Phone name',
    cx_register_wait: 'Confirm the link in the CheckoutX app, then come back to this view.',
    cx_register_done: 'The phone is linked to CheckoutX.',
    cx_register_expired: 'The link code expired. Please try again.',
    cx_register_admin: 'Ask an administrator to link this phone to CheckoutX.',
    cx_open: 'Open CheckoutX',
    cx_configure: 'Prepare CheckoutX',
    cx_waiting_help: 'The customer taps their card or phone on the back of this phone. Then come back to this view.',
    cx_failed: 'The card payment did not go through.',
    cx_cancelled: 'The card payment was cancelled.',
    cx_retry: 'Try again',
    cx_cancel: 'Cancel payment',
    cx_already_paid: 'The customer had already paid, so the payment was not cancelled.',
    cx_off: 'Card on phone is not in use.',
    cx_not_configured: 'CheckoutX credentials are missing. The payment was not started.',
    cx_not_connected: 'CheckoutX on this phone is not connected. Prepare CheckoutX and try again.',
    cx_unavailable: 'CheckoutX is not responding right now. Please try again shortly.',
    cx_provider_error: 'CheckoutX did not accept the payment. Please try again.',
    cx_in_progress: 'The order already has an open payment with another method.',
    cx_forbidden: 'You do not have permission for this action.',
  },
};

// t1818u: lähetetty maksulinkki jää voimaan, kassa vapautuu uuteen myyntiin; peruminen vain Peru-napilla (pending-import-179).
export const POS_LINK_HOLD_TEXTS = {
  fi: {
    link_new_sale: 'Uusi myynti',
    link_valid_help: 'Linkki ei vanhene. Asiakas voi maksaa sen myöhemmin, kunnes tilaus perutaan. Voit aloittaa uuden myynnin.',
    link_released: 'Maksulinkki jäi voimaan (tilaus {{var:order_no}}). Kassa on vapaa uuteen myyntiin.',
    link_locked: 'Maksulinkki on lähetetty, joten rivejä ei voi muuttaa. Lisää tuote tai valitse Uusi myynti aloittaaksesi uuden myynnin.',
    link_cancel: 'Peru linkkitilaus',
    link_cancel_confirm: 'Perutaanko tilaus? Maksulinkki lakkaa toimimasta, eikä asiakas voi enää maksaa sillä.',
    link_cancel_yes: 'Kyllä, peru tilaus',
    link_cancel_no: 'Älä peru',
    link_cancelled: 'Tilaus {{var:order_no}} peruttiin ja maksulinkki suljettiin.',
  },
  en: {
    link_new_sale: 'New sale',
    link_valid_help: 'The link does not expire. The customer can pay it later until the order is cancelled. You can start a new sale.',
    link_released: 'The payment link stays valid (order {{var:order_no}}). The till is free for a new sale.',
    link_locked: 'The payment link has been sent, so the lines cannot be changed. Add a product or choose New sale to start a new sale.',
    link_cancel: 'Cancel link order',
    link_cancel_confirm: 'Cancel the order? The payment link will stop working and the customer can no longer pay with it.',
    link_cancel_yes: 'Yes, cancel the order',
    link_cancel_no: 'Do not cancel',
    link_cancelled: 'Order {{var:order_no}} was cancelled and the payment link was closed.',
  },
};

const PREFIX = 'ui.pos.';
let db = new Map();
let loaded = false;

export async function loadPosTexts(rpcFn) {
  if (loaded) return true;
  if (typeof rpcFn !== 'function') return false;
  try {
    const t = await getSiteTexts(rpcFn);
    if (!t || t.ok !== true || !Array.isArray(t.texts)) return false;
    const next = new Map();
    for (const r of t.texts) {
      if (!r || typeof r.key !== 'string' || !r.key.startsWith(PREFIX)) continue;
      if (r.lang !== 'fi' && r.lang !== 'en') continue;
      if (typeof r.text !== 'string' || !r.text.trim()) continue;
      next.set(`${r.key}|${r.lang}`, r.text);
    }
    db = next;
    loaded = true;
    return true;
  } catch {
    return false;
  }
}

export function clearPosTextCache() {
  clearSiteTextsCache();
  db = new Map();
  loaded = false;
}

// Korttipääte (SumUp Solo, Cloud API, booking_295): pending-import-150 (POS_SUMUP_TEXTS). Näkyy vain, kun sumup-tila on test tai live.
export const POS_SUMUP_TEXTS = {
  fi: {
    method_sumup: 'Korttipääte (SumUp Solo)',
    su_test_note: 'Testitila: SumUpin sandbox-tili, rahaa ei veloiteta.',
    su_simulated: 'Simuloitu maksu: lukijaa ei käytetä, eikä rahaa liiku. Maksu hyväksytään muutaman sekunnin kuluttua.',
    su_reader: 'Lukija',
    su_pick: 'Valitse lukija',
    su_no_reader: 'Lukijaa ei ole valittu tai paritettu.',
    su_pair_title: 'Pariuta uusi lukija',
    su_pair_code: 'Parituskoodi (lukijan näytöllä)',
    su_pair_name: 'Lukijan nimi',
    su_pair: 'Pariuta lukija',
    su_pair_done: 'Lukija on paritettu.',
    su_pair_invalid: 'Anna lukijan näytöllä näkyvä parituskoodi (6–12 merkkiä).',
    su_pair_admin: 'Pyydä ylläpitäjää paritamaan lukija.',
    su_default: 'Oletukseksi',
    su_default_set: 'Oletuslukija päivitetty.',
    su_remove: 'Poista lukija',
    su_removed: 'Lukija poistettu käytöstä.',
    su_default_badge: 'oletus',
    su_waiting_help: 'Lukija näyttää summan. Asiakas koskettaa korttia tai puhelinta lukijaan. Tila päivittyy itsestään.',
    su_failed: 'Korttimaksu ei onnistunut.',
    su_cancelled: 'Korttimaksu peruttiin.',
    su_retry: 'Yritä uudelleen',
    su_cancel: 'Peru maksu',
    su_already_paid: 'Asiakas ehti maksaa, joten maksua ei peruttu.',
    su_off: 'Korttipääte ei ole käytössä.',
    su_not_configured: 'SumUp-tunnukset puuttuvat. Maksua ei aloitettu.',
    su_reader_offline: 'Lukija ei ole yhteydessä. Tarkista lukijan verkkoyhteys ja yritä uudelleen.',
    su_unavailable: 'SumUp ei vastaa juuri nyt. Yritä hetken kuluttua uudelleen.',
    su_provider_error: 'SumUp ei hyväksynyt pyyntöä. Yritä uudelleen.',
    su_in_progress: 'Tilauksella on jo avoin maksu toisella maksutavalla.',
    su_forbidden: 'Sinulla ei ole oikeutta tähän toimintoon.',
  },
  en: {
    method_sumup: 'Card terminal (SumUp Solo)',
    su_test_note: 'Test mode: SumUp sandbox account, no money is charged.',
    su_simulated: 'Simulated payment: the reader is not used and no money moves. The payment is approved after a few seconds.',
    su_reader: 'Reader',
    su_pick: 'Choose reader',
    su_no_reader: 'No reader is selected or paired.',
    su_pair_title: 'Pair a new reader',
    su_pair_code: 'Pairing code (shown on the reader)',
    su_pair_name: 'Reader name',
    su_pair: 'Pair reader',
    su_pair_done: 'The reader has been paired.',
    su_pair_invalid: 'Enter the pairing code shown on the reader (6–12 characters).',
    su_pair_admin: 'Ask an administrator to pair the reader.',
    su_default: 'Make default',
    su_default_set: 'Default reader updated.',
    su_remove: 'Remove reader',
    su_removed: 'The reader has been removed.',
    su_default_badge: 'default',
    su_waiting_help: 'The reader shows the amount. The customer taps their card or phone on the reader. The status updates by itself.',
    su_failed: 'The card payment did not go through.',
    su_cancelled: 'The card payment was cancelled.',
    su_retry: 'Try again',
    su_cancel: 'Cancel payment',
    su_already_paid: 'The customer had already paid, so the payment was not cancelled.',
    su_off: 'The card terminal is not in use.',
    su_not_configured: 'SumUp credentials are missing. The payment was not started.',
    su_reader_offline: 'The reader is not connected. Check its network connection and try again.',
    su_unavailable: 'SumUp is not responding right now. Please try again shortly.',
    su_provider_error: 'SumUp did not accept the request. Please try again.',
    su_in_progress: 'The order already has an open payment with another method.',
    su_forbidden: 'You do not have permission for this action.',
  },
};

// t1865u: SumUp-lukijat Asetuksiin, Pikakassa käyttää oletuslukijaa: pending-import-182 (POS_SUMUP_SETTINGS_TEXTS).
export const POS_SUMUP_SETTINGS_TEXTS = {
  "fi": {
    "su_settings_title": "SumUp-korttipääte",
    "su_settings_lead": "Pikakassan korttimaksu käyttää aina oletuslukijaa. Täällä valitset oletuslukijan, poistat lukijan tai paritat uuden.",
    "su_no_default": "Oletuslukijaa ei ole valittu. Valitse se kohdassa Asetukset › Maksut ja laskutus › SumUp-korttipääte.",
    "su_open_settings": "Avaa SumUp-asetukset",
    "su_no_readers": "Lukijoita ei ole vielä paritettu.",
    "su_load_failed": "SumUp-lukijoiden tietoja ei saatu ladattua. Päivitä sivu ja yritä uudelleen."
  },
  "en": {
    "su_settings_title": "SumUp card terminal",
    "su_settings_lead": "Card payments in the quick till always use the default reader. Here you choose the default reader, remove a reader or pair a new one.",
    "su_no_default": "No default reader is selected. Choose one in Settings › Payments and invoicing › SumUp card terminal.",
    "su_open_settings": "Open SumUp settings",
    "su_no_readers": "No readers have been paired yet.",
    "su_load_failed": "Could not load the SumUp readers. Refresh the page and try again."
  }
};

// booking_358: kuitti sähköpostilla SumUp-korttimaksussa ja maksettu-näkymässä (pending-import-200).
export const POS_RECEIPT_TEXTS = {
  fi: {
    receipt_email: 'Kuitti sähköpostiin (vapaaehtoinen)',
    receipt_email_help: 'Hae asiakasrekisteristä tai kirjoita osoite. Tyhjä kenttä = kuittia ei lähetetä.',
    receipt_send: 'Lähetä kuitti sähköpostiin',
    receipt_sent_to: 'Kuitti lähtee osoitteeseen',
    receipt_queued: 'Kuitti on jonossa lähetettäväksi',
  },
  en: {
    receipt_email: 'Receipt by email (optional)',
    receipt_email_help: 'Search the customer register or type an address. Leave empty to skip the email receipt.',
    receipt_send: 'Send receipt by email',
    receipt_sent_to: 'The receipt is sent to',
    receipt_queued: 'The receipt has been queued for sending',
  },
};

// booking_370 (HALL-KASSA-02): maksulinkki QR-koodina ja erillisellä päätteellä veloitetun maksun kirjaus (pending-import-211).
export const POS_COUNTER_TEXTS = {
  fi: {
    method_link_qr: 'Maksulinkki QR-koodina',
    method_external: 'Maksettu erillisellä päätteellä',
    link_qr_help: 'Näytä koodi asiakkaalle. Asiakas skannaa sen puhelimellaan ja maksaa. Sähköpostia ei lähetetä.',
    link_qr_locked: 'Maksulinkki on luotu, joten rivejä ei voi muuttaa. Lisää tuote tai valitse Uusi myynti aloittaaksesi uuden myynnin.',
    link_qr_no_email: 'Maksulinkki ei lähde sähköpostiin.',
    ext_help: 'Veloita summa erillisellä korttipäätteellä. Kirjaa maksu tähän vasta, kun pääte on hyväksynyt maksun. Tämä toiminto ei veloita korttia eikä lähetä asiakkaalle viestiä.',
    ext_reference: 'Viite (vapaaehtoinen)',
    ext_reference_help: 'Esimerkiksi päätteen kuitin numero. Tallentuu tilauksen sisäiseen merkintään.',
    ext_button: 'Maksettu päätteellä',
    ext_confirm_title: 'Vahvista maksu',
    ext_confirm_body: 'Kirjaat, että koko summa on jo veloitettu erillisellä päätteellä. Järjestelmä ei veloita korttia eikä lähetä asiakkaalle viestiä.',
    ext_confirm_amount: 'Summa',
    ext_confirm_yes: 'Kyllä, maksu on hyväksytty',
    ext_confirm_no: 'Takaisin',
    ext_done: 'Maksu kirjattu: erillinen pääte',
    ext_failed: 'Maksua ei kirjattu. Tilaus peruttiin.',
    ext_err_external_terminal_disabled: 'Maksun kirjaus erillisellä päätteellä ei ole käytössä.',
    ext_err_amount_mismatch: 'Summa ei täsmää tilauksen summaan. Päivitä kassa ja yritä uudelleen.',
    ext_err_payment_in_progress: 'Tilauksella on avoin maksu. Peruuta se ensin.',
    ext_err_order_not_editable: 'Tilausta ei voi merkitä maksetuksi.',
    ext_err_forbidden: 'Ei oikeutta tähän toimintoon.',
    ext_err_nothing_to_pay: 'Tilauksessa ei ole maksettavaa.',
    ext_err_not_found: 'Kassatilausta ei löydy.',
  },
};

// booking_392 / HALL-KASSA-02: myynnin haku, valintapaneeli ja palvelimen hinnoittelun virheet (pending-import-221, vain FI; EN on koodin varasanakirjassa, Kääntäjä).
export const POS_SALE_TEXTS = {
  fi: {
    sale_search: "Hae tuote tai kirjoita oma rivi",
    sale_placeholder: "Tuotteen nimi, koodi tai oma rivi",
    sale_results: "Hakutulokset",
    sale_clear: "Tyhjennä haku",
    sale_none: "Ei osumia tuotteista",
    sale_custom: "Lisää oma rivi:",
    sale_help: "Nuolet valitsevat, Enter lisää, Esc sulkee.",
    sale_variable: "Hinta sovitaan erikseen",
    sale_variable_help: "Tuotteen hinta sovitaan erikseen. Lisää vapaa rivi ja anna hinta ja ALV.",
    sale_variable_go: "Lisää vapaa rivi",
    sale_title: "Myyntirivi",
    sale_unbooked_help: "Tuote lisätään koriin maksettavaksi. Varausta ei luoda.",
    sale_variant: "Hintavaihtoehto",
    sale_variant_pick: "Valitse hintavaihtoehto",
    sale_persons: "Henkilömäärä",
    sale_hours: "Tunnit",
    sale_hours_invalid: "Anna tunnit väliltä 0,01–24, enintään kaksi desimaalia.",
    sale_variant_required: "Valitse hintavaihtoehto.",
    sale_preview: "Hinta (esikatselu)",
    sale_preview_note: "Palvelin laskee lopullisen hinnan, kun maksu luodaan.",
    sale_breakdown: "Palvelimen laskema hinnoittelu",
    sale_mismatch: "Palvelimen laskema summa poikkeaa kassan esikatselusta. Tarkista rivit ennen maksua.",
    sale_day_opt: "Päivä (vapaaehtoinen)",
    sale_note: "Muistiinpano kuittia varten (vapaaehtoinen)",
    sale_note_ph: "Esim. hoito 12.11. klo 14",
    sale_add: "Lisää koriin",
    sale_add_unbooked: "Lisää koriin (ei varausta)",
    sale_cancel: "Peruuta",
    sale_err_len: "Kuittiteksti on liian pitkä (enintään 200 merkkiä). Lyhennä muistiinpanoa.",
    sale_err_lt: "Muistiinpano ei saa sisältää kulmasulkumerkkiä.",
    sale_err_variant_required: "Valitse hintavaihtoehto (tuotteella on useita hintoja).",
    sale_err_invalid_variant: "Hintavaihtoehto ei kuulu tuotteelle, se ei ole käytössä tai henkilömäärä ei sovi siihen. Poista rivi ja lisää se uudelleen.",
    sale_err_not_counter_product: "Tuotetta ei voi myydä pikakassassa. Muuttuvan hinnan tuotteelle käytä vapaata riviä.",
    sale_err_price_locked: "Hintaa ei voi antaa kassalla, palvelin laskee sen.",
    unbooked: "ilman varausta",
  },
  en: {
    sale_search: "Search for a product or type a custom line",
    sale_placeholder: "Product name, code or custom line",
    sale_results: "Search results",
    sale_clear: "Clear search",
    sale_none: "No matching products",
    sale_custom: "Add custom line:",
    sale_help: "Arrow keys choose, Enter adds, Esc closes.",
    sale_variable: "Price agreed separately",
    sale_variable_help: "The price of this product is agreed separately. Add a custom line and enter the price and VAT.",
    sale_variable_go: "Add custom line",
    sale_title: "Sale line",
    sale_unbooked_help: "The product is added to the cart for payment. No booking is created.",
    sale_variant: "Price option",
    sale_variant_pick: "Choose a price option",
    sale_persons: "Number of people",
    sale_hours: "Hours",
    sale_hours_invalid: "Enter hours between 0.01 and 24, at most two decimals.",
    sale_variant_required: "Choose a price option.",
    sale_preview: "Price (preview)",
    sale_preview_note: "The server calculates the final price when the payment is created.",
    sale_breakdown: "Price calculated by the server",
    sale_mismatch: "The total calculated by the server differs from the till preview. Check the lines before payment.",
    sale_day_opt: "Date (optional)",
    sale_note: "Note for the receipt (optional)",
    sale_note_ph: "E.g. treatment 12 Nov at 2 pm",
    sale_add: "Add to cart",
    sale_add_unbooked: "Add to cart (no booking)",
    sale_cancel: "Cancel",
    sale_err_len: "The receipt text is too long (max 200 characters). Shorten the note.",
    sale_err_lt: "The note must not contain an angle bracket.",
    sale_err_variant_required: "Choose a price option (the product has several prices).",
    sale_err_invalid_variant: "The price option does not belong to the product, is not in use, or does not fit the number of people. Remove the line and add it again.",
    sale_err_not_counter_product: "The product cannot be sold at the till. Use a custom line for a variable-price product.",
    sale_err_price_locked: "The price cannot be given at the till; the server calculates it.",
    unbooked: "without booking",
  },
};

export function posText(key, lang = getLang()) {
  const live = db.get(`${PREFIX}${key}|${lang}`);
  if (live) return live;
  return POS_TEXTS[lang]?.[key] || POS_EDIT_TEXTS[lang]?.[key] || POS_PAY_TEXTS[lang]?.[key] || POS_LINK_TEXTS[lang]?.[key] || POS_CUSTOMER_TEXTS[lang]?.[key] || POS_CUSTOM_TEXTS[lang]?.[key] || POS_CHECKOUTX_TEXTS[lang]?.[key] || POS_CART_TEXTS[lang]?.[key] || POS_LINK_HOLD_TEXTS[lang]?.[key] || POS_SUMUP_TEXTS[lang]?.[key] || POS_SUMUP_SETTINGS_TEXTS[lang]?.[key] || POS_RECEIPT_TEXTS[lang]?.[key] || POS_SALE_TEXTS[lang]?.[key]
    || POS_COUNTER_TEXTS[lang]?.[key] || POS_TEXTS.fi[key] || POS_EDIT_TEXTS.fi[key] || POS_PAY_TEXTS.fi[key] || POS_LINK_TEXTS.fi[key] || POS_CUSTOMER_TEXTS.fi[key] || POS_CUSTOM_TEXTS.fi[key] || POS_COUNTER_TEXTS.fi[key] || POS_CHECKOUTX_TEXTS.fi[key] || POS_CART_TEXTS.fi[key] || POS_LINK_HOLD_TEXTS.fi[key] || POS_SUMUP_TEXTS.fi[key] || POS_SUMUP_SETTINGS_TEXTS.fi[key] || POS_RECEIPT_TEXTS.fi[key] || POS_SALE_TEXTS.fi[key] || key;
}
