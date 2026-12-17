// Tilausvahvistuksen uudelleenlähetys (booking_365, UX-vaihe 3 / osa 3): puhdas logiikka, ei DOM- eikä verkkoriippuvuuksia.
// Palvelin (admin_resend_confirmation) päättää kaiken; tämä vain piilottaa toiminnon, jota palvelin ei sallisi, ja muuttaa vastauksen tekstiavaimeksi.
// Mitään ei lähetetä tästä: toiminto lisää vain sähköpostijonon rivin, ja vain kun henkilökunta painaa vahvistuspainiketta.
export const RESENDABLE_STATUSES = ['confirmed', 'completed'];
const PARTNER_CLAIM = ['open', 'processing', 'problem', 'redeemed'];
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** Näytetäänkö "Lähetä vahvistus uudelleen" tilauksen ⋯-valikossa. Vaatii bookings.manage:n, vahvistetun tilauksen ja kelvollisen osoitteen.
 *  KOO-43 (booking_409): myös Johku-tuodut tilaukset (is_native = false), koska palvelin sallii ne nyt. */
export function canResendConfirmation(m, can = () => false) {
  if (!m || typeof can !== 'function' || !can('bookings.manage')) return false;
  if (!RESENDABLE_STATUSES.includes(m.status)) return false;
  if ((m.voucher_claims || []).some((v) => PARTNER_CLAIM.includes(v?.status))) return false;
  return EMAIL_RE.test(String(m.customer?.email || '').trim());
}

/** Palvelimen vastaus → tekstiavain (ui.admin.order_view.resend_conf.*). */
export function resendResultKey(res) {
  if (!res || res.ok === false) return 'not_queued';
  if (res.email_queued === true) return 'queued';
  if (res.reason === 'no_email') return 'no_email';
  if (res.status === 'skipped' || res.mode === 'off') return 'skipped';
  return 'not_queued';
}

/** Virhekoodi/-viesti → tekstiavain tai null (jolloin näytetään palvelimen viesti). */
export function resendErrorKey(e) {
  const msg = String(e?.message || '');
  if (e?.code === 'resend_too_soon' || /Vahvistus lähetettiin juuri/.test(msg)) return 'too_soon';
  return null;
}

/** integration_config.resend.mode → bannerin tekstiavain. */
export function resendModeKey(mode) {
  return ['live', 'dry_run', 'off'].includes(mode) ? `mode_${mode}` : 'mode_unknown';
}
