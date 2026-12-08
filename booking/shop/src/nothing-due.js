// Ilmainen tilaus (0 €, esim. opiskelijan vetämä saunotusrituaali): vahvistuu heti ilman verkkomaksua, mutta payment_status jää 'unpaid'
// (kassan upsell-liitos vaatii sen, jos asiakas lisää maksullisen lisäpalvelun). Silloin ei näytetä maksuosiota eikä "Maksamatta"-tilaa.
// Lisäpalvelun lisääminen kasvattaa unpaid-summaa → maksuosio ja tila palaavat itsestään.
const EPS = 0.004;

/** Maksettavaa jäljellä: unpaid, muuten total − paid, muuten null (tuntematon). */
export function amountDue(o) {
  if (!o || typeof o !== 'object') return null;
  if (o.unpaid != null && o.unpaid !== '' && Number.isFinite(+o.unpaid)) return +o.unpaid;
  const total = o.balance && o.balance.total != null && o.balance.total !== '' ? o.balance.total : o.total;
  if (total != null && total !== '' && Number.isFinite(+total) && o.paid != null && o.paid !== '' && Number.isFinite(+o.paid)) return Math.max(0, +total - +o.paid);
  return null;
}

/** Vahvistettu, maksuton (jäljellä 0 €) ja payment_status 'unpaid': maksuosio ja Maksamatta-tila piiloon. Tuntematon summa → false. */
export function nothingToPay(o) {
  if (!o || o.status !== 'confirmed' || o.payment_status !== 'unpaid') return false;
  if (o.checkout_state === 'awaiting_payment' || o.checkout_state === 'processing_payment' || o.checkout_state === 'preliminary') return false;
  const due = amountDue(o);
  return due != null && due <= EPS;
}
