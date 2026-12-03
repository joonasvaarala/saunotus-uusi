// Tapahtumien ja koulutusten verkkomyynnin kytkimen puhdas logiikka (booking_365). Ei DOM- eikä verkkoriippuvuuksia.

/** Seuraava tila ja tekstiavaimet kytkimen painikkeelle ja vahvistukselle. Puhdas funktio (testattavissa). */
export function salePlan(on) {
  const turnOn = on !== true;
  return {
    next: turnOn,
    button: turnOn ? 'events_sale_open' : 'events_sale_close',
    confirm: turnOn ? 'events_sale_confirm_on' : 'events_sale_confirm_off',
    yes: turnOn ? 'events_sale_yes_open' : 'events_sale_yes_close',
    saved: turnOn ? 'events_sale_saved_on' : 'events_sale_saved_off',
  };
}

/** Palvelinkutsun parametrit; hylkää virheellisen arvon ennen kutsua. Sama sääntö kuin settings-logic.js validateSection('events_sale'),
 *  mutta ilman sen riippuvuuksia, jotta tapahtumat-näkymä ei vedä koko asetuslogiikkaa mukaan. */
export function saleRequest(next) {
  if (typeof next !== 'boolean') throw Object.assign(new Error('Verkkomyynti on joko päällä tai pois.'), { code: 'invalid_value' });
  return { p_section: 'events_sale', p: { sale_enabled: next, confirm: true } };
}
