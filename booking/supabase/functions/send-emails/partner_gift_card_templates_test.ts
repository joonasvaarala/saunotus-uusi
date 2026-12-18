import { assertEquals, assertMatch, assertStringIncludes } from "jsr:@std/assert@1";
import { render } from "./templates.ts";

const ORDER_URL = "https://saunotus.fi/tilaus/?t=3f2b8c1e-7a4d-4e9b-9c55-1d2e3f4a5b6c";

Deno.test("partner_gift_card_codes: tekstilista, määrä, arvo, voimassaolo, verkkolaskuhuomautus, ei PDF-linkkejä", () => {
  const m = render("partner_gift_card_codes", {
    to_name: "Antti Aarvala",
    order: { order_no: 15420, order_url: ORDER_URL, total: 460.06, status: "completed", items: [], reservations: [] },
    partner_gift_cards: {
      partner_name: "Kiitoskauppa Oy",
      quantity: 20,
      unit_price_cents: 2900,
      discount_percent: 20.68,
      total_cents: 46006,
      expires_at: "2027-06-18",
      delivery_email: "antti.aarvala@kiitoskauppa.fi",
      reference: "PO-2026-99",
      codes: ["ABCD1234EFGH", "JKLM5678NPQR", "STUV9012WXYZ"],
    },
  }, "fi");

  const text = m.text.replaceAll("\u00a0", " ");
  const html = m.html.replaceAll("\u00a0", " ");

  assertStringIncludes(m.subject, "15420");
  assertStringIncludes(m.subject, "20 kpl");
  assertStringIncludes(text, "Hei Antti,");
  assertStringIncludes(text, "Määrä: 20 kpl");
  assertStringIncludes(text, "Arvo: 29 € / lahjakortti");
  assertStringIncludes(text, "Viimeinen voimassaolopäivä: 18.6.2027");
  assertStringIncludes(text, "Tilausnumero: #15420");
  assertStringIncludes(text, "Viite: PO-2026-99");
  assertStringIncludes(text, "ABCD1234EFGH\nJKLM5678NPQR\nSTUV9012WXYZ");
  assertStringIncludes(text, "Verkkolasku toimitetaan automaattisesti erikseen.");
  assertStringIncludes(text, ORDER_URL);
  assertEquals(text.includes("gift-card-pdf"), false);
  assertEquals(html.includes("gift-card-pdf"), false);
  assertStringIncludes(html, "ABCD1234EFGH<br>JKLM5678NPQR<br>STUV9012WXYZ");
  assertStringIncludes(html, "Verkkolasku toimitetaan automaattisesti erikseen.");
  assertEquals(/undefined|\bnull\b|NaN/.test(m.subject + text + html), false);
});

Deno.test("partner_gift_card_order_staff_fyi: henkilökunnan tiedoksi-ilmoitus ilman koodilistaa", () => {
  const m = render("partner_gift_card_order_staff_fyi", {
    to_name: "Sipoonjoen Perinnesauna",
    order: { order_no: 15420, order_url: ORDER_URL, total: 460.06, status: "completed", items: [], reservations: [] },
    partner_gift_cards: {
      partner_name: "Kiitoskauppa Oy",
      quantity: 20,
      unit_price_cents: 2900,
      discount_percent: 20.68,
      total_cents: 46006,
      expires_at: "2027-06-18",
      delivery_email: "koodit@kiitoskauppa.fi",
      reference: "PO-2026-99",
      auto_send_einvoice: true,
    },
  }, "fi");

  const text = m.text.replaceAll("\u00a0", " ");
  const html = m.html.replaceAll("\u00a0", " ");

  assertMatch(m.subject, /15420/);
  assertStringIncludes(m.subject, "Kiitoskauppa Oy");
  assertStringIncludes(m.subject, "20 kpl");
  assertStringIncludes(text, "Kumppani: Kiitoskauppa Oy");
  assertStringIncludes(text, "Tilausnumero: #15420");
  assertStringIncludes(text, "Määrä: 20 kpl × 29 €");
  assertStringIncludes(text, "Yhteensä: 460,06 €");
  assertStringIncludes(text, "Toimitussähköposti: koodit@kiitoskauppa.fi");
  assertStringIncludes(text, "Viite: PO-2026-99");
  assertStringIncludes(text, "Verkkolasku lähtee automaattisesti.");
  assertStringIncludes(text, ORDER_URL);
  assertStringIncludes(html, "Kiitoskauppa Oy");
  assertStringIncludes(html, "460,06 €");
  assertEquals(/undefined|\bnull\b|NaN/.test(m.subject + text + html), false);
});
