// booking_403/404 (BOT-63): Oton botin yleinen svc-reitti. Migraatiot (md5 = PROD), edge-muoto ja turvarajat.
// Joonas 15.12.2026 klo 17.31 (Bottiavustus t2110u): kaikki kuten Joonas, paitsi toimintojen ja kriittisten järjestelmien poisto ja muokkaus.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const root = new URL("../supabase/", import.meta.url);
const md5 = (b) => createHash("md5").update(b).digest("hex");
const m403Raw = readFileSync(new URL("migrations/20261215153848_booking_403_botgw_svc_generic.sql", root));
const m404Raw = readFileSync(new URL("migrations/20261215153849_booking_404_botgw_svc_scopes.sql", root));
const m403 = m403Raw.toString("utf8");
const m404 = m404Raw.toString("utf8");
const core = readFileSync(new URL("functions/bot-gateway/core.ts", root), "utf8");
const index = readFileSync(new URL("functions/bot-gateway/index.ts", root), "utf8");

test("tiedostot = PRODin migraatiot (md5)", () => {
  assert.equal(md5(m403Raw), "379a912b3e7a9eaff5ed318675a15d3a");
  assert.equal(md5(m404Raw), "f0eb6d4231dc243e67519d6f237caf7f");
});

test("403: estolista kattaa tunnukset, roolit, avaimet, salaisuudet, ajastukset, rakenteen ja asetukset", () => {
  for (const p of ["permission", "role", "grant", "auth", "user", "bot\\_", "key", "secret", "vault", "token", "password", "cron", "migration", "schema", "function", "setting", "config"]) {
    assert.ok(m403.includes(`'svc\\_%${p}%'`), p);
  }
  for (const n of ["svc\\_call\\_button\\_%", "svc\\_find\\_auth\\_user", "svc\\_staff\\_upsert", "svc\\_staff\\_set\\_active"]) assert.ok(m403.includes(n), n);
});

test("403: ei raakaa SQL:ää; actor pakotetaan; muutos vaatii request_id:n ja kirjataan; vain service_role", () => {
  assert.match(m403, /p\.proname ~ '\^svc_\[a-z0-9_\]\+\$'/);
  assert.match(m403, /execute v_sql into v_res using v_norm/);
  assert.match(m403, /jsonb_build_object\('p_actor', v_actor\)/);
  assert.match(m403, /v_actor := 'bot:' \|\| c\.name/);
  assert.match(m403, /missing_arg:request_id/);
  assert.match(m403, /botgw\._audit\(c, 'svc:'/);
  assert.match(m403, /revoke all on function botgw\.svc_call\(text, text, jsonb\) from public, anon, authenticated/);
  assert.match(m403, /grant execute on function botgw\.svc_call\(text, text, jsonb\) to service_role/);
  assert.match(m403, /botgw\._client\(p_key_hash, 'svc\.read'\)/);
  assert.match(m403, /botgw\._client\(p_key_hash, 'svc\.call'\)/);
  assert.doesNotMatch(m403, /insert into botgw\.bot_clients|update botgw\.bot_clients|alter role|create role/i);
});

test("404: vain scopet svc.read ja svc.call, vain otto-grok-botille; ei rooli-/oikeusscopeja", () => {
  assert.match(m404, /'svc\.read', 'svc\.call'\]::text\[\]\)/);
  assert.match(m404, /where name = 'otto-grok-bot'/);
  assert.doesNotMatch(m404, /key_hash|active\s*=|staff\.manage'\s*\]|alter role|grant /i);
  assert.doesNotMatch(m404, /array\['[^']*(admin|owner|role|permission)/i);
});

test("edge: svc-toiminnot, 422 vain svc_error/svc_rejected, auth ja BOTGW_DISABLED ennallaan", () => {
  assert.match(core, /const SVC_FN_RE = \/\^svc_\[a-z0-9_\]\{1,60\}\$\//);
  assert.match(core, /export const SVC_422 = \["svc_error", "svc_rejected"\];/);
  assert.match(core, /svc_list: \{ write: false, fields: \{ q: f\(str\(60\)\) \} \}/);
  assert.match(core, /svc_describe: \{ write: false, fields: \{ fn: f\(str\(63, SVC_FN_RE\), REQ\) \} \}/);
  assert.match(core, /svc: \{ write: true, fields: \{ fn: f\(str\(63, SVC_FN_RE\), REQ\), params: f\(\{ t: "object", maxBytes: 15_000 \}\) \} \}/);
  // ei poisto- eikä SQL-toimintoja
  assert.doesNotMatch(core, /^  (svc_delete|svc_sql|svc_exec|svc_grant|sql|svc_drop): /m);
  // BOTGW_DISABLED-kytkin ja avaintarkistus ydinkoodissa ennallaan
  assert.match(core, /deps\.disabled\(\)/);
  assert.match(index, /BOTGW_DISABLED/);
});
