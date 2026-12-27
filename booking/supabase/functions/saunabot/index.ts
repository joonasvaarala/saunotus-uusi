// saunabot – website chat + löylytesti backend for Sipoonjoen perinnesauna.
// Routes (all under /functions/v1/saunabot):
//   GET  /widget.js        the embeddable widget (one <script> tag)
//   GET  /config?lang=fi   customer-facing KB data for the scripted flows (prices, hours, policies, links)
//   POST /chat             free-text question -> answer from KB (LLM if configured, otherwise FAQ matching)
//   POST /lead             contact form / group offer / quiz result e-mail (stored in kb.leads, nothing is e-mailed)
//   POST /log              anonymous click/flow events (kb.chat_messages, role=event)
//   GET  /health           status (LLM enabled?, month cost vs cap)
import { addUsage, cleanup, enUrl, insertLead, kbSnapshot, logMessages, monthCost, publicConfig, rateHit } from "./lib.ts";
import { buildDocs, search } from "./lib.ts";
import { complete, llmConfig, systemPrompt } from "./lib.ts";
import WIDGET_JS from "./widget_bundle.ts";
import { PHONE_DISPLAY_EN, PHONE_DISPLAY_FI } from "../../../shop/src/phone.js";

const VERSION = "0.1.0";
const DEFAULT_ORIGINS = [
  "https://saunotus.fi", "https://www.saunotus.fi",
];
const ORIGINS = (Deno.env.get("ALLOWED_ORIGINS")?.split(",").map((s) => s.trim()).filter(Boolean)) ?? DEFAULT_ORIGINS;
const CAP_USD = Number(Deno.env.get("BOT_MONTHLY_CAP_USD") ?? "5");
const DAILY_LLM_MAX = Number(Deno.env.get("BOT_DAILY_LLM_MAX") ?? "300");
const SALT = Deno.env.get("BOT_HASH_SALT") ?? "";
if (!SALT) throw new Error("BOT_HASH_SALT is required");

function originAllowed(origin: string | null) {
  if (!origin) return false;
  return ORIGINS.some((p) => {
    if (p === "*") return true;
    const re = new RegExp("^" + p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*") + "$");
    return re.test(origin);
  });
}
function cors(origin: string | null): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": origin && originAllowed(origin) ? origin : "null",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type, authorization, apikey, x-client-info",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}
function json(data: unknown, status: number, origin: string | null, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...cors(origin), ...extra },
  });
}
async function sha(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 24);
}
function clientIp(req: Request) {
  return (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || req.headers.get("cf-connecting-ip") || "unknown";
}
async function ipKey(req: Request) {
  const day = new Date().toISOString().slice(0, 10);
  return await sha(`${SALT}|${day}|${clientIp(req)}`);
}
// remove personal data before logging
export function redact(s: string) {
  return s
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
    .replace(/\b\d{6}[-+A]\d{3}[0-9A-Y]\b/gi, "[hetu]")
    .replace(/(\+?\d[\d\s-]{6,}\d)/g, "[phone]");
}
function clean(s: unknown, max: number) {
  return typeof s === "string" ? s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim().slice(0, max) : "";
}
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/;
const ADD_ONS = ["Saunahoito 1 h", "Saunotus 2 h", "Syväsaunotus 3 h"];

async function limited(buckets: [string, number, number][]) {
  // [bucket, windowSeconds, max]
  for (const [b, w, max] of buckets) {
    const hits = await rateHit(b, w);
    if (hits > max) return true;
  }
  return false;
}

const T = {
  fi: {
    rate: "Olet lähettänyt paljon viestejä lyhyessä ajassa. Kokeile hetken päästä uudelleen tai jätä viesti saunottajille.",
    fallback: `En valitettavasti löydä tähän varmaa vastausta. Jätä viesti saunottajille tai soita ${PHONE_DISPLAY_FI} (savusauna@saunotus.fi), niin autamme mielellämme.`,
    found: "Löysin tästä tietoa:",
    book: "Varaa",
    tooLong: "Viesti on liian pitkä – kirjoita lyhyempi kysymys.",
  },
  en: {
    rate: "You have sent many messages in a short time. Please try again in a moment or leave a message for our sauna hosts.",
    fallback: `Sorry, I couldn't find a reliable answer to that. Please leave a message for our sauna hosts or call ${PHONE_DISPLAY_EN} (savusauna@saunotus.fi) and we'll gladly help.`,
    found: "Here is what I found:",
    book: "Book",
    tooLong: "Your message is too long – please ask a shorter question.",
  },
};

// FAQ/keyword fallback (used when no LLM key, cap reached, or LLM error)
const DAYS: [RegExp, number[]][] = [
  [/maanan|monday|\bma\b/i, [1]], [/tiista|tuesday|\bti\b/i, [2]], [/keskiv|wednesday|\bke\b/i, [3]], [/torsta|thursday|\bto\b/i, [4]],
  [/perjan|friday|\bpe\b/i, [5]], [/lauant|saturday|\bla\b/i, [6]], [/sunnun|sunday|\bsu\b/i, [7]], [/viikonlop|weekend/i, [6, 7]], [/arki|weekday/i, [1, 2, 3, 4, 5]],
];
const WD_LINE = ["maanantai", "tiistai", "keskiviikko", "torstai", "perjantai", "lauantai", "sunnuntai"];
function hoursAnswer(text: string, q: string, lang: "fi" | "en") {
  const want = new Set<number>();
  for (const [re, d] of DAYS) if (re.test(q)) d.forEach((x) => want.add(x));
  let lines = text.split("\n");
  if (want.size) lines = lines.filter((l) => want.has(WD_LINE.findIndex((w) => l.startsWith(w)) + 1));
  lines = lines.map((l) => {
    const m = l.match(/^(\S+) \/ (\S+): (.*)$/);
    if (!m) return l;
    const day = lang === "fi" ? m[1][0].toUpperCase() + m[1].slice(1) : m[2];
    const body = m[3].replace(/ \(uima-asu: .*?\)(?=( – |$))/, "").replace(/(\d\d):00/g, "$1").replace(/\s*Kellonaikaa ei ilmoitettu[^.]*\./, "");
    return `- ${day}: ${body}`;
  });
  const head = lang === "fi" ? "Yleiset vuorot (paikka varataan aina etukäteen verkkokaupasta):" : "Public sessions (always book your place in advance in the web shop):";
  return `${head}\n${lines.join("\n")}\n[${lang === "fi" ? "Avaa verkkokauppa" : "Open the booking shop"}](https://sipoonjoenperinnesauna.johku.com/${lang === "fi" ? "fi_FI" : "en_US"})`;
}
function keywordAnswer(kbDocs: ReturnType<typeof buildDocs>, q: string, lang: "fi" | "en") {
  const hits = search(kbDocs, q, lang, 6);
  if (!hits.length) return null;
  const top = hits[0];
  const MIN = 3.5;
  if (top.s < MIN) return null;
  const faq = hits.find((h) => h.d.kind === "faq" && h.d.lang === lang && h.s >= MIN);
  if (top.d.kind === "hours") return { answer: hoursAnswer(top.d.text, q, lang), refs: [top.d.ref], score: top.s };
  if (top.d.kind === "product") {
    const d = top.d;
    const url = d.url ? (lang === "en" ? enUrl(d.url) : d.url) : null;
    const name = lang === "en" && d.nameEn ? d.nameEn : d.name;
    const summary = lang === "en" ? d.summaryEn : d.summary;
    return {
      answer: `**${name}**${d.price ? ` – ${lang === "en" ? d.price.replace(/hlö/g, "person").replace(/Alkaen/g, "From").replace(/lisähenkilö(t)?/g, "extra person").replace(/sis\./g, "incl.") : d.price}` : ""}${summary ? `\n${summary}` : ""}${url ? `\n[${T[lang].book}](${url})` : ""}`,
      refs: [d.ref], score: top.s,
    };
  }
  if (faq && faq.s >= top.s * 0.7) {
    const a = faq.d.text.split("\nV: ")[1] ?? faq.d.text;
    return { answer: a, refs: [faq.d.ref], score: faq.s };
  }
  if (top.d.kind === "faq" || top.d.kind === "policy") {
    const body = top.d.kind === "faq" ? (top.d.text.split("\nV: ")[1] ?? top.d.text) : top.d.text;
    return { answer: body.length > 600 ? body.slice(0, 600).replace(/\s\S*$/, "") + " …" : body, refs: [top.d.ref], score: top.s };
  }
  return null;
}

async function handleChat(req: Request, origin: string | null) {
  const t0 = Date.now();
  const body = await req.json().catch(() => ({}));
  const lang: "fi" | "en" = body.lang === "en" ? "en" : "fi";
  const msg = clean(body.message, 1000);
  const session = await sha(`${SALT}|s|${clean(body.session_id, 64) || "anon"}`);
  const host = clean(body.page_host, 100) || null;
  if (!msg) return json({ error: "empty" }, 400, origin);
  if (msg.length > 600) return json({ answer: T[lang].tooLong, answerable: false, mode: "blocked" }, 200, origin);
  const ik = await ipKey(req);
  if (await limited([[`chat:ip:${ik}`, 300, 15], [`chat:ipday:${ik}`, 86400, 80], [`chat:s:${session}`, 86400, 40]])) {
    await logMessages([{ session_hash: session, language: lang, role: "user", mode: "blocked", content: redact(msg), matched_refs: null, tokens_in: null, tokens_out: null, cost_usd: null, latency_ms: null, page_host: host }]);
    return json({ answer: T[lang].rate, answerable: false, mode: "blocked" }, 429, origin);
  }
  const kb = await kbSnapshot();
  const docs = buildDocs(kb);
  const cfg = llmConfig();
  let mode: "llm" | "faq" | "fallback" = "fallback";
  let answer = T[lang].fallback, answerable = false, refs: string[] = [];
  let tin = 0, tout = 0, cost = 0;

  let useLlm = cfg.enabled;
  if (useLlm) {
    const spent = await monthCost();
    if (spent >= CAP_USD) useLlm = false;
    else if (await limited([["llm:global", 86400, DAILY_LLM_MAX]])) useLlm = false;
  }
  if (useLlm) {
    try {
      const hits = search(docs, msg, lang, 8);
      const always = docs.filter((d) => d.ref === "business" || d.ref === "hours");
      const ctxDocs = [...always, ...hits.map((h) => h.d).filter((d) => !always.includes(d))];
      const context = ctxDocs.map((d) => `[${d.ref}] ${d.title}\n${d.text}`).join("\n\n").slice(0, 14000);
      const history = Array.isArray(body.history) ? body.history.slice(-4).map((h: any) => `${h.role === "user" ? "User" : "Assistant"}: ${clean(h.text, 300)}`).join("\n") : "";
      const user = `CONTEXT (today is ${new Date().toISOString().slice(0, 10)}):\n${context}\n\n${history ? `RECENT CONVERSATION:\n${history}\n\n` : ""}USER QUESTION:\n${msg}`;
      const r = await complete(systemPrompt(lang), user);
      tin = r.tokensIn; tout = r.tokensOut; cost = r.costUsd;
      const m = r.text.match(/\{[\s\S]*\}/);
      const parsed = m ? JSON.parse(m[0]) : { answer: r.text, answerable: true };
      answer = clean(parsed.answer, 1500) || T[lang].fallback;
      answerable = parsed.answerable !== false;
      refs = Array.isArray(parsed.refs) ? parsed.refs.slice(0, 8).map(String) : hits.map((h) => h.d.ref);
      mode = "llm";
      await addUsage(tin, tout, cost, false);
    } catch (e) {
      console.error("llm error", String(e));
      useLlm = false;
    }
  }
  if (mode !== "llm") {
    const k = keywordAnswer(docs, msg, lang);
    if (k) { answer = k.answer; refs = k.refs; answerable = true; mode = "faq"; }
    await addUsage(0, 0, 0, true);
  }
  // only allow links to known domains in the answer
  answer = answer.replace(/\]\((https?:\/\/[^)\s]+)\)/g, (all, url) =>
    /^https:\/\/(sipoonjoenperinnesauna\.johku\.com|(uusi\.|www\.)?saunotus\.(com|fi)|saunakoulutus\.fi|maps\.app\.goo\.gl)\//.test(url) ? all : "]()");
  await logMessages([
    { session_hash: session, language: lang, role: "user", mode, content: redact(msg), matched_refs: null, tokens_in: null, tokens_out: null, cost_usd: null, latency_ms: null, page_host: host },
    { session_hash: session, language: lang, role: "bot", mode, content: redact(answer), matched_refs: refs, tokens_in: tin || null, tokens_out: tout || null, cost_usd: cost || null, latency_ms: Date.now() - t0, page_host: host },
  ]);
  if (Math.random() < 0.02) cleanup().catch(() => {});
  return json({ answer, answerable, mode, refs }, 200, origin);
}

async function handleLead(req: Request, origin: string | null) {
  const b = await req.json().catch(() => ({}));
  const lang: "fi" | "en" = b.lang === "en" ? "en" : "fi";
  if (clean(b.website, 200)) return json({ ok: true }, 200, origin); // honeypot: silently drop bots
  if (typeof b.elapsed_ms === "number" && b.elapsed_ms < 2500) return json({ error: "too_fast" }, 400, origin);
  const ik = await ipKey(req);
  if (await limited([[`lead:ip:${ik}`, 3600, 6], [`lead:ipday:${ik}`, 86400, 20], ["lead:global", 86400, 300]])) {
    return json({ error: "rate_limited" }, 429, origin);
  }
  const type = ["contact", "group_offer", "quiz_result"].includes(b.lead_type) ? b.lead_type : null;
  if (!type) return json({ error: "bad_type" }, 400, origin);
  const email = clean(b.email, 254).toLowerCase();
  if (!EMAIL_RE.test(email)) return json({ error: "email" }, 400, origin);
  const row: Record<string, unknown> = {
    lead_type: type, email,
    name: clean(b.name, 120) || null,
    phone: clean(b.phone, 40) || null,
    message: clean(b.message, 2000) || null,
    marketing_consent: b.marketing_consent === true,
    privacy_notice_shown: true,
    language: lang,
    source_page: clean(b.source_page, 300) || null,
    session_hash: await sha(`${SALT}|s|${clean(b.session_id, 64) || "anon"}`),
  };
  if (type === "contact" && !row.message) return json({ error: "message" }, 400, origin);
  if (type === "group_offer") {
    const n = Number(b.people_count);
    if (!Number.isInteger(n) || n < 1 || n > 500) return json({ error: "people_count" }, 400, origin);
    row.people_count = n;
    row.preferred_date = clean(b.preferred_date, 100) || null;
    row.add_ons = Array.isArray(b.add_ons) ? b.add_ons.filter((a: unknown) => typeof a === "string" && ADD_ONS.includes(a)) : [];
  }
  if (type === "quiz_result") {
    const qa = JSON.stringify(b.quiz_answers ?? {}), qr = JSON.stringify(b.quiz_result ?? {});
    if (qa.length > 2000 || qr.length > 4000) return json({ error: "too_large" }, 400, origin);
    row.quiz_answers = b.quiz_answers ?? {};
    row.quiz_result = b.quiz_result ?? {};
  }
  const id = await insertLead(row);
  await logMessages([{ session_hash: row.session_hash, language: lang, role: "event", mode: type === "quiz_result" ? "quiz" : "scripted", content: `lead:${type}`, matched_refs: null, tokens_in: null, tokens_out: null, cost_usd: null, latency_ms: null, page_host: null }]);
  return json({ ok: true, id }, 200, origin);
}

async function handleLog(req: Request, origin: string | null) {
  const b = await req.json().catch(() => ({}));
  const ik = await ipKey(req);
  if (await limited([[`log:ip:${ik}`, 3600, 120]])) return json({ ok: true }, 200, origin);
  const session = await sha(`${SALT}|s|${clean(b.session_id, 64) || "anon"}`);
  const lang = b.lang === "en" ? "en" : "fi";
  const evs = Array.isArray(b.events) ? b.events.slice(0, 20) : [];
  const rows = evs.map((e: unknown) => ({
    session_hash: session, language: lang, role: "event", mode: String(e).startsWith("quiz") ? "quiz" : "scripted",
    content: clean(String(e), 80).replace(/[^a-zA-Z0-9_:.\-]/g, ""), matched_refs: null, tokens_in: null, tokens_out: null, cost_usd: null, latency_ms: null,
    page_host: clean(b.page_host, 100) || null,
  }));
  await logMessages(rows);
  return json({ ok: true }, 200, origin);
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin");
  const url = new URL(req.url);
  const route = url.pathname.replace(/\/+$/, "").split("/").pop() ?? "";
  try {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
    if (req.method === "GET") {
      if (route === "widget.js") {
        return new Response(WIDGET_JS, {
          headers: { "content-type": "application/javascript; charset=utf-8", "cache-control": "public, max-age=300", "access-control-allow-origin": "*" },
        });
      }
      if (route === "config") {
        const lang = url.searchParams.get("lang") === "en" ? "en" : "fi";
        const kb = await kbSnapshot();
        return new Response(JSON.stringify(publicConfig(kb, lang)), {
          headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=300", "access-control-allow-origin": "*" },
        });
      }
      if (route === "health") {
        const c = llmConfig();
        return json({ ok: true, version: VERSION, llm: { enabled: c.enabled, provider: c.provider, model: c.enabled ? c.model : null }, month_cost_usd: await monthCost(), cap_usd: CAP_USD }, 200, origin);
      }
      return json({ name: "saunabot", version: VERSION, routes: ["/widget.js", "/config", "/chat", "/lead", "/log", "/health"] }, 200, origin);
    }
    if (req.method === "POST") {
      if (!originAllowed(origin)) return json({ error: "origin_not_allowed" }, 403, origin);
      const len = Number(req.headers.get("content-length") ?? "0");
      if (len > 20000) return json({ error: "too_large" }, 413, origin);
      if (route === "chat") return await handleChat(req, origin);
      if (route === "lead") return await handleLead(req, origin);
      if (route === "log") return await handleLog(req, origin);
    }
    return json({ error: "not_found" }, 404, origin);
  } catch (e) {
    console.error(e);
    return json({ error: "server_error" }, 500, origin);
  }
});
