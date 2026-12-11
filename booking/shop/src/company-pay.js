// booking_187: sama lasku-/verkkomaksurajaus kuin booking._order_pays_by_invoice.
export const paysByInvoice = (booking) =>
  booking?.customer_kind === 'company' && booking?.invoice_method !== 'online';

export const formPaysOnline = (customer) =>
  customer.kind !== 'company' || customer.invoiceMethod() === 'online';

// KOO-35 (11.12.2026): julkinen kauppa tarjoaa yrityksille toistaiseksi vain PDF-laskun (oletus) ja verkkomaksun.
// Verkkolasku ('einvoice') on pois julkisilta lomakkeilta; palvelin (booking._clean_company) hyväksyy sen edelleen suoralla API-kutsulla,
// hallinta ei käytä tätä listaa. Verkkolasku palaa takaisin lisäämällä 'einvoice' listan alkuun.
export const PUBLIC_INVOICE_METHODS = Object.freeze(['pdf', 'online']);
