// Maruf Cafe: hosts the phone app, takes quote/event requests, runs the staff dashboard and the AI helper (and optional ordering into the café's Square).
// No packages to install. Needs Node 22.13 or newer (it uses Node's built-in SQLite).
//
//   node server.mjs
//
// Only the public/ folder (plus uploaded photos) is ever served. Settings come from environment variables (see .env.example).
import http from "node:http";
import crypto from "node:crypto";
import { readFileSync, mkdirSync, writeFileSync, unlinkSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { openDb, STATUSES, STATUS_LABELS } from "./lib/db.mjs";
import { createAuth } from "./lib/auth.mjs";
import { parseInquiry, FormError, display, FORMS } from "./lib/forms.mjs";
import { notifyOwner } from "./lib/notify.mjs";
import { normalizeMenu, publicMenu, checkoutIndex } from "./lib/menu.mjs";
import { priceChoice, ChoiceError } from "./lib/options.mjs";
import { pickupProblem } from "./lib/pickup.mjs";
import { normalizeContent, mergeContent } from "./lib/content.mjs";
import { detectImage, MAX_UPLOAD_BYTES, MAX_UPLOADS } from "./lib/uploads.mjs";
import { renderPage, robotsTxt, sitemapXml } from "./lib/render.mjs";
import { cleanMessages, ask, provider } from "./lib/assistant.mjs";
import { draftReply, digest } from "./lib/staff-assistant.mjs";
import { fetchCatalog, compareMenus } from "./lib/square-catalog.mjs";
import { basicAnswer } from "./lib/answers.mjs";
import { loadDotEnv } from "./lib/env.mjs";
import { scheduleBackups } from "./lib/backup.mjs";
import * as loyalty from "./lib/square-loyalty.mjs";
import { giftEmail, sendGiftEmail, attentionRecord } from "./lib/giftsale.mjs";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, "public");
export const SQUARE_VERSION = "2024-10-17";

const TYPES = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".avif": "image/avif", ".gif": "image/gif", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".txt": "text/plain; charset=utf-8", ".xml": "application/xml; charset=utf-8", ".mp4": "video/mp4", ".webm": "video/webm",
};

class HttpError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; this.extra = extra; }
}
class SquareError extends Error {
  constructor(status, errors) { super(errors?.[0]?.detail || "Square request failed"); this.status = status; this.errors = errors || []; }
}

/* ------------------------------------------------------------------ orders (Square) */
// A customer's order is created in the café's Square account as a PICKUP order, so it shows up where the staff already work
// (Square Point of Sale and the Square Dashboard). Nothing is charged by this server: the customer pays at the counter.

const APP_SOURCE = "Maruf Cafe app";   // marks the orders that came from the app, in Square and when checking an order's status
const REF_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";   // no I, L, O, 0 or 1: easy to read out loud over the counter

/** A short code the customer can say ("K7QF"), the same every time for the same idempotency key. */
export function orderRef(key) {
  const h = crypto.createHash("sha256").update(String(key)).digest();
  return Array.from(h.subarray(0, 4), (b) => REF_ALPHABET[b % REF_ALPHABET.length]).join("");
}

/** Square's fulfillment states, said the way the customer sees them. */
const FULFILLMENT_STATUS = { PROPOSED: "received", RESERVED: "accepted", PREPARED: "ready", COMPLETED: "done", CANCELED: "canceled", FAILED: "canceled" };
export function orderStatus(order) {
  if (!order || order.state === "CANCELED") return order ? "canceled" : "received";
  const pickup = (order.fulfillments || []).find((f) => f.type === "PICKUP");
  if (pickup && FULFILLMENT_STATUS[pickup.state]) return FULFILLMENT_STATUS[pickup.state];
  return order.state === "COMPLETED" ? "done" : "received";
}

function normalizePhone(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  throw new HttpError(400, "Enter a 10-digit US phone number so the café can reach you about your order.");
}

/** Validate the order body and return clean values. Prices always come from the live menu, never from the app. Throws HttpError(400). */
export function parseOrder(body, menu, maxCents = 30000) {
  const bad = (m) => { throw new HttpError(400, m); };
  if (!body || typeof body !== "object") bad("Invalid request.");
  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 30) bad("Your order is empty.");
  const wanted = new Map();   // one line per item and set of choices: two identical lines are added together
  for (const it of body.items) {
    if (!it || typeof it.id !== "string") bad("Invalid order item.");
    if (!Number.isInteger(it.qty) || it.qty < 1 || it.qty > 20) bad("Quantities must be between 1 and 20.");
    if (!menu.has(it.id)) bad("An item in your order can't be ordered in the app right now. Remove it and try again.");
    let priced;
    try { priced = priceChoice(menu.get(it.id), it); }
    catch (err) { if (err instanceof ChoiceError) bad(err.missing ? `${err.message} Open it in My order and pick one.` : `${err.message} Remove it from your order and add it again.`); throw err; }
    const typed = typeof it.note === "string" ? it.note.replace(/\s+/g, " ").trim().slice(0, 250) : "";
    const k = `${it.id}|${priced.sig}`;
    const cur = wanted.get(k) || { id: it.id, name: priced.name, cents: priced.cents, qty: 0, text: priced.text, note: "" };
    cur.qty += it.qty;
    if (typed && !cur.note) cur.note = typed;
    wanted.set(k, cur);
  }
  const lines = [...wanted.values()].map(({ text, note, ...l }) => ({ ...l, note: [text, note].filter(Boolean).join("; ").slice(0, 500) }));
  if (lines.some((l) => l.qty > 20)) bad("Quantities must be between 1 and 20.");
  if (lines.reduce((s, l) => s + l.cents * l.qty, 0) > maxCents) bad(`That order is over $${maxCents / 100}. For a bigger order, please use Get a large order quote.`);
  const name = typeof body.name === "string" ? body.name.replace(/\s+/g, " ").trim() : "";
  if (name.length < 1 || name.length > 60) bad("Enter a name for the pickup order.");
  const note = typeof body.note === "string" ? body.note.replace(/\s+/g, " ").trim().slice(0, 200) : "";
  if (typeof body.idempotencyKey !== "string" || !/^[A-Za-z0-9-]{16,36}$/.test(body.idempotencyKey)) bad("Invalid request.");
  const pickupAt = body.pickupAt == null || body.pickupAt === "" ? "" : body.pickupAt;   // a chosen pickup time, as a UTC time; whether the café can take it is checked where the hours are known
  if (pickupAt !== "" && (typeof pickupAt !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?Z$/.test(pickupAt))) bad("That pickup time isn't valid. Choose another.");
  // A tip the customer plans to leave. It is only a note for the cashier (the customer pays at the counter, where Square takes the tip with the payment); it never changes the order's total.
  const subtotal = lines.reduce((s, l) => s + l.cents * l.qty, 0);
  const tipCents = body.tipCents == null ? 0 : body.tipCents;
  if (!Number.isInteger(tipCents) || tipCents < 0 || tipCents > Math.min(20000, Math.max(subtotal, 500))) bad("Choose a tip amount that is not more than the order.");
  return { lines, name, note, phone: normalizePhone(body.phone), key: body.idempotencyKey, pickupAt, tipCents };
}

/** The amounts a gift card can be sold for, in cents: whole dollars from $5 to $200. */
export const GIFT_MIN_CENTS = 500, GIFT_MAX_CENTS = 20000, GIFT_AMOUNTS = [1000, 2500, 5000, 10000];

/** Validate a gift card purchase and return clean values. The amount is checked here and again against what Square says the order is. Throws HttpError(400). */
export function parseGiftSale(body) {
  const bad = (m) => { throw new HttpError(400, m); };
  if (!body || typeof body !== "object") bad("Invalid request.");
  const amountCents = body.amountCents;
  if (!Number.isInteger(amountCents) || amountCents < GIFT_MIN_CENTS || amountCents > GIFT_MAX_CENTS || amountCents % 100 !== 0) bad("Choose an amount from $5 to $200, in whole dollars.");
  const clean = (v, max) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
  const name = clean(body.name, 60);
  if (!name) bad("Enter your name.");
  const recipientName = clean(body.recipientName, 60);
  const recipientEmail = clean(body.recipientEmail, 120).toLowerCase();
  if (recipientEmail && !/^[^\s@<>"']{1,64}@[^\s@<>"']{1,100}\.[^\s@<>"']{2,}$/.test(recipientEmail)) bad("That email address doesn't look right. Check it, or leave it empty.");
  const message = clean(body.message, 200);
  if (typeof body.idempotencyKey !== "string" || !/^[A-Za-z0-9-]{16,36}$/.test(body.idempotencyKey)) bad("Invalid request.");
  const paymentToken = typeof body.paymentToken === "string" ? body.paymentToken : "";
  if (!/^[A-Za-z0-9:_-]{8,300}$/.test(paymentToken)) throw new HttpError(400, "Payment is required. Enter your card, or use Apple Pay or Google Pay.", { needsPayment: true });
  return { amountCents, name, phone: normalizePhone(body.phone), recipientName, recipientEmail, message, key: body.idempotencyKey, paymentToken };
}

export function createServer(env = process.env) {
  const production = env.SQUARE_ENV === "production";
  const taxPercent = (() => { const n = Number(env.TAX_PERCENT); return Number.isFinite(n) && n > 0 && n <= 20 ? n : 0; })();
  const cfg = {
    token: env.SQUARE_ACCESS_TOKEN || "", locationId: env.SQUARE_LOCATION_ID || "",
    environment: production ? "production" : "sandbox", taxPercent,
  };
  const enabled = !!(cfg.token && cfg.locationId);
  // Paying in the app (Square Web Payments SDK in the browser makes a one-time token; this server charges it). On when SQUARE_APPLICATION_ID is set, unless PAY_ONLINE=off. When it is on, an order cannot be placed without paying.
  const payOnline = !!(env.SQUARE_ACCESS_TOKEN && env.SQUARE_LOCATION_ID && env.SQUARE_APPLICATION_ID) && env.PAY_ONLINE !== "off";
  const tipsOn = env.TIPS !== "off";   // the app offers a planned tip at checkout; the cashier adds it when the customer pays
  const pickupMinMinutes = (() => { const n = Number(env.PICKUP_MIN_MINUTES); return Number.isFinite(n) && n >= 5 && n <= 240 ? Math.round(n) : 30; })();   // the café's prep time: the earliest pickup time a customer can choose
  const pointsPerDollar = (() => { const n = Number(env.POINTS_PER_DOLLAR); return Number.isFinite(n) && n > 0 && n <= 100 ? n : 1; })();   // points a customer earns for each dollar on an order they pick up
  const maxOrderCents = (() => { const n = Number(env.ORDER_MAX_DOLLARS); return Number.isFinite(n) && n >= 10 && n <= 2000 ? Math.round(n * 100) : 30000; })();
  const apiBase = env.SQUARE_API_BASE || (production ? "https://connect.squareup.com" : "https://connect.squareupsandbox.com");
  const dataDir = env.DATA_DIR || path.join(ROOT, "data");
  const uploadDir = path.join(dataDir, "uploads");
  const allowOrigin = env.ALLOWED_ORIGIN || "*";   // the phone app is not served from this origin
  // Behind a host's proxy (Render sets RENDER) every visitor reaches us from the proxy's address, so rate limits and
  // sign-in lockouts need the visitor's real address, which the proxy appends to X-Forwarded-For.
  const trustProxy = env.TRUST_PROXY === "1" || (!!env.RENDER && env.TRUST_PROXY !== "0");
  const clientIp = (req) => (trustProxy && String(req.headers["x-forwarded-for"] || "").split(",").pop().trim()) || req.socket.remoteAddress;
  const publicUrl = /^https?:\/\/[^\s/]+/i.test(env.PUBLIC_URL || "") ? env.PUBLIC_URL.replace(/\/+$/, "") : "";

  // Storage. If the disk cannot be written the site still works (menu and pages come from the files) but the
  // server says so, and a request is only accepted if an email or webhook notification actually went out.
  let db = null, storageError = "";
  try { db = openDb(dataDir); mkdirSync(uploadDir, { recursive: true }); db.importJsonl(path.join(dataDir, "inquiries.jsonl")); }
  catch (err) { storageError = err.message; db = null; console.error("Could not open the database:", err.message); }

  const auth = createAuth(env);
  for (const w of auth.warnings) console.error(w);
  const defaultMenu = JSON.parse(readFileSync(path.join(PUBLIC, "menu.json"), "utf8"));
  const defaultContent = normalizeContent(JSON.parse(readFileSync(path.join(PUBLIC, "content.default.json"), "utf8"))).content;
  const getMenu = () => (db && db.kvGet("menu")?.value) || defaultMenu;
  const getContent = () => mergeContent(defaultContent, db && db.kvGet("content")?.value);
  /** "Busy? Pause pickup orders": when the pause ends (a Date), or null when orders are open. The staff set it from the dashboard; it ends by itself. */
  const pausedUntil = () => { const u = db && db.kvGet("pause")?.value?.until; const d = u ? new Date(u) : null; return d && d.getTime() > Date.now() ? d : null; };
  const clockNY = (d) => d.toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
  const manages = (role) => role === "owner" || (role === "staff" && env.STAFF_CAN_EDIT_SITE === "1");

  async function square(method, route, body) {
    let res;
    try {
      res = await fetch(apiBase + route, {
        method,
        headers: { Authorization: `Bearer ${cfg.token}`, "Square-Version": SQUARE_VERSION, "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      const e = new Error("Could not reach Square.");
      e.unreachable = true;
      throw e;
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new SquareError(res.status, json.errors);
    return json;
  }

  /* ---- the café's item list in Square (read only), for the chat. Kept for 5 minutes; if Square cannot be reached the chat just goes on without it. ---- */
  let sqCache = { at: 0, retryAt: 0, items: null, error: "" };
  async function squareInfo() {
    if (!enabled) return null;
    const now = Date.now();
    if ((!sqCache.items || now - sqCache.at > 300000) && now >= sqCache.retryAt) {
      try { sqCache = { at: now, retryAt: 0, items: await fetchCatalog(apiBase, cfg.token, SQUARE_VERSION, cfg.locationId), error: "" }; }
      catch (err) { console.error("Square item list:", err.message); sqCache = { ...sqCache, retryAt: now + 60000, error: err.message }; }
    }
    if (!sqCache.items) return null;
    const { byName, report } = compareMenus(sqCache.items, publicMenu(getMenu()));
    return { items: sqCache.items, byName, report };
  }

  /** Put the customer's order into the café's Square as an unpaid pickup order. Retrying with the same key never orders twice. */
  /** The customer ticked "earn points": make sure they have a Loyalty account (their phone number), and remember to count this order's points once it is completed. Never fails the order. */
  async function enrolLoyalty(orderId, phone) {
    try {
      const prog = await loyaltyProgram();
      if (!prog || !db) return;
      const account = await loyalty.joinAccount(square, prog.id, phone);
      if (account?.id) savePendingLoyalty([...pendingLoyalty().filter((e) => e.orderId !== orderId), { orderId, accountId: account.id, at: new Date().toISOString() }]);
    } catch (err) { console.error("Loyalty sign-up failed:", err instanceof SquareError ? `${err.status} ${err.errors[0]?.code || ""}` : err.message); }
  }

  /** What to tell the customer when Square would not take the payment. Never Square's own wording or codes. */
  function paymentMessage(err) {
    const codes = (err instanceof SquareError ? err.errors : []).map((e) => e.code).join(" ");
    if (/INSUFFICIENT_FUNDS/.test(codes)) return "That card doesn't have enough funds. Please try another card.";
    if (/CVV|VERIFICATION|ADDRESS_VERIFICATION/.test(codes)) return "The card's security code or postal code didn't match. Please check it and try again.";
    if (/EXPIRATION|EXPIRED/.test(codes)) return "That card has expired. Please try another card.";
    if (/CARD_DECLINED|GENERIC_DECLINE|CARD_NOT_SUPPORTED|TRANSACTION_LIMIT|PAN_FAILURE|INVALID_CARD/.test(codes)) return "Your card was declined. Please try another card or Apple Pay.";
    return "We couldn't take that payment. Please try again or use another card.";
  }
  /** Cancel an order that was not paid, so it never reaches the kitchen. Best effort: the customer is told the payment failed either way. */
  async function cancelUnpaid(order) {
    try { await square("PUT", `/v2/orders/${encodeURIComponent(order.id)}`, { order: { location_id: cfg.locationId, version: order.version, state: "CANCELED" } }); }
    catch (err) { console.error("Could not cancel the unpaid order:", err instanceof SquareError ? `${err.status} ${err.errors[0]?.code || ""}` : err.message); }
  }
  const alreadyPaid = (o) => !!o && (o.net_amount_due_money?.amount === 0 || (Array.isArray(o.tenders) && o.tenders.length > 0));

  async function placeOrder(body) {
    const { lines, name, note: customerNote, phone, key, pickupAt, tipCents } = parseOrder(body, checkoutIndex(getMenu()), maxOrderCents);
    const token = typeof body.paymentToken === "string" ? body.paymentToken : "";
    if (payOnline && !/^[A-Za-z0-9:_-]{8,300}$/.test(token)) throw new HttpError(400, "Payment is required. Enter your card, or use Apple Pay or Google Pay.", { needsPayment: true });
    const tip = !payOnline && tipCents > 0 && tipsOn ? `Tip planned: $${(tipCents / 100).toFixed(2)}. Add it when the customer pays.` : "";
    const note = [customerNote, tip].filter(Boolean).join(" | ").slice(0, 500);
    if (pickupAt) { const problem = pickupProblem(pickupAt, getContent().business.hours, new Date(), { minMinutes: pickupMinMinutes }); if (problem) throw new HttpError(400, problem); }
    const ref = orderRef(key);
    const order = {
      location_id: cfg.locationId, reference_id: ref, source: { name: APP_SOURCE },
      line_items: lines.map((l) => ({ name: l.name, quantity: String(l.qty), base_price_money: { amount: l.cents, currency: "USD" }, ...(l.note ? { note: l.note } : {}) })),
      fulfillments: [{
        type: "PICKUP", state: "PROPOSED",
        pickup_details: { recipient: { display_name: name, phone_number: phone }, schedule_type: pickupAt ? "SCHEDULED" : "ASAP", ...(pickupAt ? { pickup_at: pickupAt } : {}), ...(note ? { note } : {}) },
      }],
    };
    if (cfg.taxPercent > 0) order.taxes = [{ uid: "sales-tax", name: "Sales tax", percentage: String(cfg.taxPercent), scope: "ORDER" }];
    try {
      const created = (await square("POST", "/v2/orders", { idempotency_key: key, order })).order;
      const subtotal = lines.reduce((s, l) => s + l.cents * l.qty, 0);
      if (payOnline) {
        const total = created.total_money?.amount;   // what Square worked out, tax included: the customer is charged this, never a number from the app
        if (!Number.isInteger(total) || total < 1) { await cancelUnpaid(created); throw new HttpError(502, "We couldn't work out the total for your order. Please try again, or call us.", { retry: true, newKey: true }); }
        const tipCharge = tipsOn ? tipCents : 0;
        try {
          await square("POST", "/v2/payments", {
            idempotency_key: `pay-${key}`.slice(0, 45), source_id: token, autocomplete: true, location_id: cfg.locationId, order_id: created.id, reference_id: ref,
            amount_money: { amount: total, currency: "USD" }, ...(tipCharge > 0 ? { tip_money: { amount: tipCharge, currency: "USD" } } : {}),
          });
        } catch (err) {
          if (err instanceof SquareError && err.errors.some((e) => e.code === "IDEMPOTENCY_KEY_REUSED")) {   // the same order was paid on an earlier try: if it really is paid, that is a success
            let again = null;
            try { again = (await square("GET", `/v2/orders/${encodeURIComponent(created.id)}`)).order; } catch { /* unknown */ }
            if (!alreadyPaid(again)) throw new HttpError(402, "We couldn't take that payment. Please try again.", { payment: "failed", newKey: true });
          } else if (err instanceof SquareError) {
            console.error("Square payment refused:", `${err.status} ${err.errors.map((e) => e.code).join(",")}`);   // codes only: never the token, card or customer
            await cancelUnpaid(created);
            throw new HttpError(402, paymentMessage(err), { payment: "failed", newKey: true });
          } else {
            console.error("Square payment: no answer:", err.message);   // the charge may or may not have gone through: do not cancel; trying again with the same order will not charge twice
            throw new HttpError(502, "We couldn't confirm your payment. Please check with the café before paying again, or try again: you will not be charged twice.", { retry: true });
          }
        }
        if (body.loyalty === true) await enrolLoyalty(created.id, phone);
        return { ok: true, orderId: created.id, ref, totalCents: total + tipCharge, paid: true, ...(tipCharge > 0 ? { tipCents: tipCharge } : {}) };
      }
      if (body.loyalty === true) await enrolLoyalty(created.id, phone);
      return { ok: true, orderId: created.id, ref, totalCents: created.total_money?.amount ?? subtotal };
    } catch (err) {
      if (err instanceof HttpError) throw err;
      console.error("Square order failed:", err instanceof SquareError ? `${err.status} ${err.errors[0]?.code || ""}` : err.message);   // never the customer's details
      if (err instanceof SquareError) throw new HttpError(502, "We couldn't send your order to the café. Please try again, or call us.", { retry: true });
      throw new HttpError(502, "We couldn't reach the café's order system. Please try again, or call us. Trying again will not order twice.", { retry: true });
    }
  }

  /* ---- gift cards sold in the app: Square order with a gift card line, the customer's payment, then the card is created and activated for that order ---- */
  // Off unless the café switches it on (GIFT_CARD_SALES=on) AND takes payment in the app: a gift card is only ever sold for a payment that went through.
  const giftSalesOn = payOnline && env.GIFT_CARD_SALES === "on";
  const giftSales = () => (db && db.kvGet("giftSales")?.value) || [];
  const saveGiftSale = (entry) => { if (db) db.kvSet("giftSales", [entry, ...giftSales().filter((e) => e.orderId !== entry.orderId)].slice(0, 200), "customer"); };
  const squareWhy = (err) => (err instanceof SquareError ? `${err.status} ${err.errors[0]?.code || ""}`.trim() : err.message);

  async function sellGiftCard(body) {
    const g = parseGiftSale(body);
    const ref = "GC" + orderRef(g.key);
    let created;
    try {
      created = (await square("POST", "/v2/orders", { idempotency_key: g.key, order: { location_id: cfg.locationId, reference_id: ref, source: { name: APP_SOURCE }, line_items: [{ item_type: "GIFT_CARD", name: "Maruf Cafe gift card", quantity: "1", base_price_money: { amount: g.amountCents, currency: "USD" } }] } })).order;
    } catch (err) {
      console.error("Gift card order failed:", squareWhy(err));
      throw new HttpError(502, "We couldn't start your gift card. Please try again, or call us.", { retry: true });
    }
    if (created.total_money?.amount !== g.amountCents) { await cancelUnpaid(created); throw new HttpError(502, "We couldn't work out the total for your gift card. Please try again, or call us.", { retry: true, newKey: true }); }   // a gift card has no tax: if Square says otherwise, nothing is charged
    try {
      await square("POST", "/v2/payments", { idempotency_key: `pay-${g.key}`.slice(0, 45), source_id: g.paymentToken, autocomplete: true, location_id: cfg.locationId, order_id: created.id, reference_id: ref, amount_money: { amount: g.amountCents, currency: "USD" } });
    } catch (err) {
      if (err instanceof SquareError && err.errors.some((e) => e.code === "IDEMPOTENCY_KEY_REUSED")) {   // paid on an earlier try: if it really is paid, carry on to the card
        let again = null;
        try { again = (await square("GET", `/v2/orders/${encodeURIComponent(created.id)}`)).order; } catch { /* unknown */ }
        if (!alreadyPaid(again)) throw new HttpError(402, "We couldn't take that payment. Please try again.", { payment: "failed", newKey: true });
      } else if (err instanceof SquareError) {
        console.error("Gift card payment refused:", squareWhy(err));
        await cancelUnpaid(created);
        throw new HttpError(402, paymentMessage(err), { payment: "failed", newKey: true });
      } else {
        console.error("Gift card payment: no answer:", err.message);   // it may or may not have been charged: trying again with the same key never charges twice
        throw new HttpError(502, "We couldn't confirm your payment. Please check with the café before paying again, or try again: you will not be charged twice.", { retry: true });
      }
    }
    // Paid. From here the customer must never be told it failed: the card is finished, or the café is told to finish it.
    const at = new Date().toISOString();
    const entry = { at, amountCents: g.amountCents, name: g.name, phone: g.phone, recipientName: g.recipientName, recipientEmail: g.recipientEmail, message: g.message, orderId: created.id, status: "delivered", emailed: false };
    let card;
    try {
      card = (await square("POST", "/v2/gift-cards", { idempotency_key: `gc-${g.key}`.slice(0, 45), location_id: cfg.locationId, gift_card: { type: "DIGITAL" } })).gift_card;
      const uid = created.line_items?.[0]?.uid;
      await square("POST", "/v2/gift-cards/activities", { idempotency_key: `ga-${g.key}`.slice(0, 45), gift_card_activity: { type: "ACTIVATE", location_id: cfg.locationId, gift_card_id: card.id, activate_activity_details: { order_id: created.id, ...(uid ? { line_item_uid: uid } : {}) } } });
      if (!card.gan) throw new Error("Square gave no card number.");
    } catch (err) {
      const why = squareWhy(err);
      console.error("Gift card paid but not finished:", why);
      saveGiftSale({ ...entry, status: "needs_attention", why, ...(card?.id ? { cardId: card.id } : {}) });
      notifyOwner(env, attentionRecord({ id: `giftcard-${created.id}`.slice(0, 60), at, amountCents: g.amountCents, name: g.name, phone: g.phone, orderId: created.id, why }), { problem: "Problem", customer: "Customer", phone: "Phone", squareOrder: "Square order", whatToDo: "What to do" }).catch(() => {});
      return { ok: true, paid: true, delivered: false, amountCents: g.amountCents, orderId: created.id };
    }
    const business = getContent().business;
    if (g.recipientEmail) entry.emailed = await sendGiftEmail(env, g.recipientEmail, giftEmail({ cafeName: business.name || "Maruf Cafe", buyerName: g.name, recipientName: g.recipientName, amountCents: g.amountCents, gan: card.gan, message: g.message, address: (business.address || []).join(", ") }));
    saveGiftSale({ ...entry, cardId: card.id, gan4: String(card.gan).slice(-4) });
    return { ok: true, paid: true, delivered: true, amountCents: g.amountCents, orderId: created.id, gan: card.gan, emailed: entry.emailed };
  }

  /** Where an order stands in the café, for the customer's confirmation screen. Only orders the app placed can be looked up. */
  /* ---- Square Loyalty: points kept in the café's Square, tied to the customer's phone number ---- */
  let loyaltyCache = { at: 0, program: null };
  /** The café's active Loyalty program in Square, or null (not switched on, no Loyalty add-on, or LOYALTY=off). Remembered for 10 minutes (2 when there is none). */
  async function loyaltyProgram() {
    if (!enabled || env.LOYALTY === "off") return null;
    const age = Date.now() - loyaltyCache.at;
    if (loyaltyCache.at && age < (loyaltyCache.program ? 600000 : 120000)) return loyaltyCache.program;
    try { loyaltyCache = { at: Date.now(), program: await loyalty.program(square) }; }
    catch { loyaltyCache = { at: Date.now() - 60000, program: loyaltyCache.program }; }   // Square could not be reached: keep what we knew, ask again soon
    return loyaltyCache.program;
  }
  const pendingLoyalty = () => (db && db.kvGet("loyaltyPending")?.value) || [];
  const savePendingLoyalty = (list) => { if (db) db.kvSet("loyaltyPending", list.slice(-500), "system"); };
  /** Count the points for one order that was placed with "earn points" ticked, once it is completed in Square. Returns true when it is finished with (counted, canceled or too old). */
  async function settleLoyalty(entry) {
    if (Date.now() - Date.parse(entry.at) > 3 * 86400000) return true;
    let order;
    try { order = (await square("GET", `/v2/orders/${encodeURIComponent(entry.orderId)}`)).order; }
    catch (err) { return err instanceof SquareError && err.status === 404; }
    if (!order || order.state === "CANCELED") return true;
    if (orderStatus(order) !== "done") return false;   // picked up (or paid in full); if it is not paid yet Square says so and this is tried again
    try { return (await loyalty.accumulate(square, entry.accountId, entry.orderId, cfg.locationId)).done; } catch { return false; }
  }
  let sweeping = false;
  async function loyaltySweep() {
    if (sweeping || !db || !(await loyaltyProgram())) return;
    sweeping = true;
    try {
      const list = pendingLoyalty();
      if (!list.length) return;
      const keep = [];
      for (const e of list) if (!(await settleLoyalty(e))) keep.push(e);
      if (keep.length !== list.length) savePendingLoyalty(keep);
    } finally { sweeping = false; }
  }

  /* ---- "I'm here": a customer who has come for their pickup order tells the café. The dashboard shows who is waiting (and a chat message goes out if a webhook is set). ---- */
  const arrivals = () => ((db && db.kvGet("arrivals")?.value) || []).filter((a) => Date.now() - Date.parse(a.at) < 3 * 3600000);
  async function imHere(id) {
    let order;
    try { order = (await square("GET", `/v2/orders/${encodeURIComponent(id)}`)).order; }
    catch (err) {
      if (err instanceof SquareError && (err.status === 404 || err.status === 400)) throw new HttpError(404, "We can't find that order.");
      throw new HttpError(502, "We can't reach the café right now. Please try again, or call us.");
    }
    if (!order || order.location_id !== cfg.locationId || order.source?.name !== APP_SOURCE) throw new HttpError(404, "We can't find that order.");
    const status = orderStatus(order);
    if (status === "done" || status === "canceled") throw new HttpError(409, status === "done" ? "That order has already been picked up." : "That order was canceled.");
    const list = arrivals();
    const ref = order.reference_id || "";
    if (!list.some((a) => a.orderId === id)) {
      const pickup = (order.fulfillments || []).find((f) => f.type === "PICKUP");
      const name = String(pickup?.pickup_details?.recipient?.display_name || "A customer").slice(0, 60);
      list.push({ orderId: id, ref, name, at: new Date().toISOString() });
      if (db) db.kvSet("arrivals", list.slice(-50), "customer");
      if (env.INQUIRY_WEBHOOK_URL) {
        const text = `${name} is here for pickup order ${ref}.`;
        fetch(env.INQUIRY_WEBHOOK_URL, { method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(10000), body: JSON.stringify({ text, content: text, type: "arrival", ref }) }).catch(() => {});
      }
    }
    return { ok: true, ref };
  }

  /* ---- Feedback: a customer rates an order after pickup (1 to 5 stars and an optional comment). Kept on the server; the dashboard lists it. ---- */
  const feedbackList = () => (db && db.kvGet("feedback")?.value) || [];
  async function rateOrder(id, body) {
    const stars = body && body.stars;
    if (!Number.isInteger(stars) || stars < 1 || stars > 5) throw new HttpError(400, "Choose 1 to 5 stars.");
    const comment = typeof (body && body.comment) === "string" ? body.comment.replace(/\s+/g, " ").trim().slice(0, 500) : "";
    let order;
    try { order = (await square("GET", `/v2/orders/${encodeURIComponent(id)}`)).order; }
    catch (err) {
      if (err instanceof SquareError && (err.status === 404 || err.status === 400)) throw new HttpError(404, "We can't find that order.");
      throw new HttpError(502, "We can't reach the café right now. Please try again in a bit.");
    }
    if (!order || order.location_id !== cfg.locationId || order.source?.name !== APP_SOURCE) throw new HttpError(404, "We can't find that order.");
    if (orderStatus(order) !== "done") throw new HttpError(409, "You can rate an order once it has been picked up.");
    const pickup = (order.fulfillments || []).find((f) => f.type === "PICKUP");
    const name = String(pickup?.pickup_details?.recipient?.display_name || "").slice(0, 60);
    const entry = { orderId: id, ref: order.reference_id || "", name, stars, comment, at: new Date().toISOString() };
    if (db) db.kvSet("feedback", [entry, ...feedbackList().filter((f) => f.orderId !== id)].slice(0, 500), "customer");   // one rating per order: rating again replaces it
    return { ok: true };
  }

  async function orderProgress(id) {
    let order;
    try { order = (await square("GET", `/v2/orders/${encodeURIComponent(id)}`)).order; }
    catch (err) {
      if (err instanceof SquareError && (err.status === 404 || err.status === 400)) throw new HttpError(404, "We can't find that order.");
      throw new HttpError(502, "We can't check on your order right now.");
    }
    if (!order || order.location_id !== cfg.locationId || order.source?.name !== APP_SOURCE) throw new HttpError(404, "We can't find that order.");
    const status = orderStatus(order), total = order.total_money?.amount ?? null;
    if (status === "done") loyaltySweep().catch(() => {});   // points in Square: counted now rather than at the next regular check
    // Points come from Square's own order: what was really rung up, before tax, once the order is picked up. Counter changes to the order count.
    const subtotal = total == null ? null : Math.max(0, total - (order.total_tax_money?.amount ?? 0) - (order.total_tip_money?.amount ?? 0));
    const points = status === "done" && subtotal != null && !(await loyaltyProgram()) ? Math.floor((subtotal / 100) * pointsPerDollar) : 0;   // with Square Loyalty on, Square holds the points (not the phone)
    return { ok: true, status, ref: order.reference_id || "", totalCents: total, ...(status === "done" ? { subtotalCents: subtotal, points } : {}) };
  }

  /* ---- quote / event requests: store first, then notify. A request counts as received only once it is stored or sent. ---- */
  async function inquiry(body) {
    if (typeof body?.website === "string" && body.website.trim()) return { ok: true, id: "ok" };   // honeypot: bots fill this in
    let parsed;
    try { parsed = parseInquiry(body); }
    catch (err) { if (err instanceof FormError) throw new HttpError(400, err.message, { fields: err.fields }); throw err; }
    const rec = { id: crypto.randomUUID(), type: parsed.type, title: parsed.title, receivedAt: new Date().toISOString(), fields: parsed.clean };
    let stored = false;
    try { if (db) { db.insertInquiry(rec); stored = true; } } catch (err) { console.error("Could not store request:", err.message); }
    const sent = await notifyOwner(env, rec, parsed.labels);
    if (stored) { try { db.setNotify(rec.id, sent); } catch { /* the request itself is already saved */ } }
    if (!stored && sent !== "sent" && sent !== "partial") throw new HttpError(500, "We could not save your request. Please call us so we do not miss it.");
    return { ok: true, id: rec.id };
  }

  /* ---- the app's chat. With an AI key it asks the AI (capped per visitor and per day so it cannot run up a bill).
     Without one it still answers from the café's own details, so it works from day one and costs nothing. ---- */
  const assistantOn = !!provider(env);
  const assistantPerMin = Number(env.ASSISTANT_RATE_LIMIT_PER_MIN) || 6, assistantPerDay = Number(env.ASSISTANT_DAILY_LIMIT) || 300;
  let assistantDay = "", assistantCount = 0;
  const staffPerDay = Number(env.STAFF_AI_DAILY_LIMIT) || 100;
  let staffDay = "", staffCount = 0;
  async function assistant(body) {
    const clean = cleanMessages(body?.messages);
    if (clean.error) throw new HttpError(400, clean.error);
    const sq = await squareInfo();
    if (!assistantOn) return { ok: true, mode: "basic", ...basicAnswer(getContent(), publicMenu(getMenu()), clean.messages, new Date(), { ordering: enabled, square: sq?.byName }) };
    const day = new Date().toISOString().slice(0, 10);
    if (day !== assistantDay) { assistantDay = day; assistantCount = 0; }
    if (assistantCount >= assistantPerDay) throw new HttpError(429, "The assistant has reached its limit for today. Please call us or send a request.");
    assistantCount++;
    try { return { ok: true, mode: "ai", ...(await ask(env, getContent(), publicMenu(getMenu()), clean.messages, sq)) }; }
    catch (err) { throw new HttpError(502, err.message); }
  }

  /* ---- rate limits, responses, bodies ---- */
  const rateMax = Number(env.RATE_LIMIT_PER_MIN) || 10;
  const inquiryMax = Number(env.INQUIRY_RATE_LIMIT_PER_MIN) || 5;
  const orderMax = Number(env.ORDER_RATE_LIMIT_PER_MIN) || 5;
  const giftMax = Number(env.GIFT_RATE_LIMIT_PER_MIN) || 6;   // gift card purchases per connection per minute
  const hits = new Map();
  function limited(bucket, ip, max) {
    const k = `${bucket}:${ip}`, now = Date.now(), recent = (hits.get(k) || []).filter((t) => now - t < 60000);
    recent.push(now); hits.set(k, recent);
    if (hits.size > 5000) hits.clear();
    return recent.length > max;
  }

  function send(res, status, body, { type = "application/json; charset=utf-8", cache = "no-store", cors = false, headers = {} } = {}) {
    res.writeHead(status, {
      "Content-Type": type, "Cache-Control": cache, "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin", "X-Frame-Options": "DENY",
      ...(cors ? { "Access-Control-Allow-Origin": allowOrigin } : {}), ...headers,
    });
    res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  }

  async function readRaw(req, max) {
    let size = 0; const chunks = [];
    // Past the limit we stop keeping data but read on, so the sender can finish and receive the 413 answer.
    for await (const c of req) { size += c.length; if (size <= max) chunks.push(c); else if (size > max * 4) { req.destroy(); break; } }
    if (size > max) throw new HttpError(413, "That is too large.");
    return Buffer.concat(chunks);
  }
  async function readBody(req, max = 20000) {
    try { return JSON.parse((await readRaw(req, max)).toString("utf8")); } catch (err) { if (err instanceof HttpError) throw err; throw new HttpError(400, "Invalid request."); }
  }

  const baseFor = (req) => {
    if (publicUrl) return publicUrl;
    const host = String(req.headers.host || "");
    if (!/^[a-z0-9.-]+(:\d+)?$/i.test(host) || /^(localhost|127\.|\[)/i.test(host)) return "";
    return `${req.headers["x-forwarded-proto"] === "https" ? "https" : "http"}://${host}`;
  };
  const isHttps = (req) => publicUrl.startsWith("https:") || req.headers["x-forwarded-proto"] === "https";
  const PAGES = ["/app/", "/privacy", "/support"];
  // The old website is gone: its addresses send people to the matching place in the app, so old links and emails still work.
  const MOVED = { "/": "/app/", "/index.html": "/app/", "/large-orders": "/app/groups", "/rent-the-cafe": "/app/groups?show=rent" };

  async function squareMenuStatus() {
    if (!enabled) return null;
    const info = await squareInfo();
    return info ? { ok: true, ...info.report } : { ok: false, error: "Could not read your item list from Square." };
  }

  /* ---- staff dashboard API ---- */
  /** A request as the dashboard shows it: the stored values plus readable label/value pairs. */
  const withView = (r) => ({ ...r, view: Object.entries(r.fields).map(([k, v]) => [FORMS[r.type]?.fields[k]?.[0] || k, display(k, v)]) });
  const csvCell = (v) => { let s = String(v ?? ""); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

  async function adminApi(req, res, url, ip) {
    const route = url.pathname.slice("/admin/api/".length), method = req.method;
    const out = (status, body, extra) => send(res, status, body, extra);
    const secure = isHttps(req);
    if (!auth.enabled) throw new HttpError(404, "The staff dashboard is switched off. Set ADMIN_PASSWORD to turn it on.");

    if (route === "login") {
      if (method !== "POST") throw new HttpError(405, "Method not allowed.");
      const origin = req.headers.origin;
      if (origin) { let ok = false; try { ok = new URL(origin).host === req.headers.host; } catch { /* bad origin */ } if (!ok) throw new HttpError(403, "Not allowed."); }
      const b = await readBody(req, 2000);
      const r = auth.login(typeof b.username === "string" ? b.username : "", typeof b.password === "string" ? b.password : "", ip);
      if (!r.ok) throw new HttpError(r.status, r.error);
      db?.audit(r.user, "login");
      return out(200, { ok: true, user: r.user, role: r.role, csrf: r.csrf, canManageSite: manages(r.role), canEditMenu: true, assistant: assistantOn }, { headers: { "Set-Cookie": auth.cookie(r.token, secure, r.maxAge) } });
    }
    const session = auth.session(req);
    if (!session) throw new HttpError(401, "Please sign in.");
    const who = session.user, role = session.role, canManage = manages(role);
    if (route === "me") return out(200, { ok: true, user: who, role, csrf: session.csrf, canManageSite: canManage, canEditMenu: true, assistant: assistantOn });
    if (method !== "GET" && method !== "HEAD" && !auth.csrfOk(req, session)) throw new HttpError(403, "Your sign-in expired. Reload the page and try again.");
    if (route === "logout") {
      if (method !== "POST") throw new HttpError(405, "Method not allowed.");
      auth.logout(session.token);
      return out(200, { ok: true }, { headers: { "Set-Cookie": auth.clearCookie(secure) } });
    }
    const ownerOnly = () => { if (role !== "owner") throw new HttpError(403, "Only the owner account can see this."); };
    const needOwner = () => { if (!canManage) throw new HttpError(403, "Your account cannot change this. Ask the owner."); };
    if (!db) throw new HttpError(503, `The database is not available (${storageError}).`);

    /* requests (owner and staff) */
    if (route === "inquiries" && method === "GET") {
      const status = url.searchParams.get("status") || "", type = url.searchParams.get("type") || "", q = (url.searchParams.get("q") || "").slice(0, 100);
      const page = Math.max(1, Number(url.searchParams.get("page")) || 1), limit = 20;
      if (status && !STATUSES.includes(status)) throw new HttpError(400, "Unknown status.");
      if (type && type !== "large-order" && type !== "event") throw new HttpError(400, "Unknown type.");
      const { total, rows } = db.listInquiries({ status, type, q, limit, offset: (page - 1) * limit });
      return out(200, { ok: true, total, page, pages: Math.max(1, Math.ceil(total / limit)), rows: rows.map(withView), counts: db.counts(), statuses: STATUS_LABELS });
    }
    if (route === "inquiries.csv" && method === "GET") {
      const { rows } = db.listInquiries({ limit: 100000 });
      const keys = [...new Set(rows.flatMap((r) => Object.keys(r.fields)))];
      const lines = [["Received (NY time)", "Type", "Status", "Notes", ...keys].map(csvCell).join(",")];
      for (const r of rows) lines.push([new Date(r.receivedAt).toLocaleString("en-US", { timeZone: "America/New_York" }), r.title, STATUS_LABELS[r.status], r.notes, ...keys.map((k) => (r.fields[k] ? display(k, r.fields[k]) : ""))].map(csvCell).join(","));
      db.audit(who, "export");
      return out(200, lines.join("\r\n"), { type: "text/csv; charset=utf-8", headers: { "Content-Disposition": 'attachment; filename="maruf-cafe-requests.csv"' } });
    }
    let m = /^inquiries\/([0-9a-f-]{36})$/.exec(route);
    if (m && method === "GET") { const r = db.getInquiry(m[1]); if (!r) throw new HttpError(404, "Request not found."); return out(200, { ok: true, request: withView(r) }); }
    if (m && method === "PATCH") {
      const b = await readBody(req, 10000), patch = {};
      if (b.status !== undefined) { if (!STATUSES.includes(b.status)) throw new HttpError(400, "Unknown status."); patch.status = b.status; }
      if (b.notes !== undefined) { if (typeof b.notes !== "string" || b.notes.length > 4000) throw new HttpError(400, "Notes must be text up to 4000 characters."); patch.notes = b.notes; }
      const r = db.updateInquiry(m[1], patch, who);
      if (!r) throw new HttpError(404, "Request not found.");
      db.audit(who, "request.update", `${m[1].slice(0, 8)} ${patch.status ? `status=${patch.status}` : ""}${patch.notes !== undefined ? " notes" : ""}`.trim());
      return out(200, { ok: true, request: withView(r), counts: db.counts() });
    }

    /* the staff helper: summarize a request and draft a reply, or an overview of what is open. It only reads, and a person sends or changes anything. */
    if (route === "assistant" && method === "POST") {
      if (!assistantOn) throw new HttpError(503, "The AI helper is not switched on. Add an AI key on the server (see DEPLOY.md).");
      if (limited("staff-ai", who, 12)) throw new HttpError(429, "Too many requests to the assistant. Wait a minute and try again.");
      const day = new Date().toISOString().slice(0, 10);
      if (day !== staffDay) { staffDay = day; staffCount = 0; }
      if (staffCount >= staffPerDay) throw new HttpError(429, "The assistant has reached its limit for today.");
      const b = await readBody(req, 2000);
      try {
        if (b.task === "draft") {
          const r = typeof b.id === "string" && /^[0-9a-f-]{36}$/.test(b.id) ? db.getInquiry(b.id) : null;
          if (!r) throw new HttpError(404, "Request not found.");
          staffCount++;
          const result = await draftReply(env, getContent(), publicMenu(getMenu()), r);
          db.audit(who, "ai.draft", r.id.slice(0, 8));
          return out(200, { ok: true, ...result });
        }
        if (b.task === "digest") {
          staffCount++;
          const result = await digest(env, getContent(), publicMenu(getMenu()), db.listInquiries({ limit: 200 }).rows);
          db.audit(who, "ai.digest");
          return out(200, { ok: true, ...result });
        }
      } catch (err) { if (err instanceof HttpError) throw err; throw new HttpError(502, err.message); }
      throw new HttpError(400, "Unknown task.");
    }

    /* menu, content, photos (owner, or staff when STAFF_CAN_EDIT_SITE=1) */
    // Staff can edit the menu and prices (anyone signed in can). Site info, photos and resetting the menu stay with the owner.
    if (route === "feedback" && method === "GET") {
      const items = feedbackList();
      const avg = items.length ? Math.round((items.reduce((sum, f) => sum + f.stars, 0) / items.length) * 10) / 10 : null;
      return out(200, { ok: true, count: items.length, average: avg, items: items.slice(0, 100) });
    }
    { const del = /^feedback\/([A-Za-z0-9_-]{8,64})$/.exec(route);
      if (del && method === "DELETE") { ownerOnly(); if (db) db.kvSet("feedback", feedbackList().filter((f) => f.orderId !== del[1]), who); db.audit(who, "feedback.delete"); return out(200, { ok: true }); } }
    if (route === "giftsales" && method === "GET") {
      const items = giftSales();
      return out(200, { ok: true, count: items.length, attention: items.filter((e) => e.status === "needs_attention").length, items: items.slice(0, 100) });
    }
    if (route === "arrivals" && method === "GET") return out(200, { ok: true, arrivals: arrivals().map(({ orderId, ref, name, at }) => ({ orderId, ref, name, at })) });
    { const gone = /^arrivals\/([A-Za-z0-9_-]{8,64})$/.exec(route);
      if (gone && method === "DELETE") { if (db) db.kvSet("arrivals", arrivals().filter((a) => a.orderId !== gone[1]), who); return out(200, { ok: true }); } }
    if (route === "pause" && method === "GET") { const d = pausedUntil(); return out(200, { ok: true, until: d ? d.toISOString() : null, label: d ? clockNY(d) : "" }); }
    if (route === "pause" && method === "POST") {
      const minutes = Number((await readBody(req, 1000)).minutes);
      if (!Number.isInteger(minutes) || minutes < 0 || minutes > 240) throw new HttpError(400, "Choose how long to pause: 15, 30, 60 or 120 minutes, or 0 to open again.");
      if (minutes === 0) { db.kvDel("pause"); db.audit(who, "orders.resume"); return out(200, { ok: true, until: null, label: "" }); }
      const until = new Date(Date.now() + minutes * 60000);
      db.kvSet("pause", { until: until.toISOString() }, who); db.audit(who, "orders.pause", `${minutes} min`);
      return out(200, { ok: true, until: until.toISOString(), label: clockNY(until) });
    }
    if (route === "menu" && method === "GET") { return out(200, { ok: true, menu: getMenu(), custom: !!db.kvGet("menu") }); }
    if (route === "menu" && method === "PUT") {
      const { menu, errors } = normalizeMenu((await readBody(req, 600000)).menu);
      if (errors.length) throw new HttpError(400, errors[0], { errors });
      db.kvSet("menu", menu, who); db.audit(who, "menu.save");
      return out(200, { ok: true, menu });
    }
    if (route === "menu" && method === "DELETE") { ownerOnly(); db.kvDel("menu"); db.audit(who, "menu.reset"); return out(200, { ok: true, menu: defaultMenu }); }
    if (route === "content" && method === "GET") { needOwner(); return out(200, { ok: true, content: getContent(), custom: !!db.kvGet("content"), slots: ["hero", "largeOrders", "catering", "interior", "interior2", "event"] }); }
    if (route === "content" && method === "PUT") {
      needOwner();
      const given = (await readBody(req, 300000)).content;
      if (!given || typeof given !== "object") throw new HttpError(400, "No content was sent.");
      const { content, errors } = normalizeContent(given);
      if (errors.length) throw new HttpError(400, errors[0], { errors });
      db.kvSet("content", content, who); db.audit(who, "content.save");
      return out(200, { ok: true, content: getContent() });
    }
    if (route === "uploads" && method === "GET") { needOwner(); return out(200, { ok: true, uploads: db.listUploads() }); }
    if (route === "uploads" && method === "POST") {
      needOwner();
      if (db.countUploads() >= MAX_UPLOADS) throw new HttpError(400, "You have reached the photo limit. Delete a photo you do not use first.");
      const buf = await readRaw(req, MAX_UPLOAD_BYTES);
      const kind = detectImage(buf);
      if (!kind) throw new HttpError(400, "That file is not a JPEG, PNG or WebP picture.");
      const id = crypto.randomUUID(), file = `${id}.${kind.ext}`;
      let original = ""; try { original = decodeURIComponent(String(req.headers["x-filename"] || "")).replace(/[^\w .()-]/g, "").slice(0, 80); } catch { /* ignore a bad name */ }
      writeFileSync(path.join(uploadDir, file), buf);
      db.addUpload({ id, file, mime: kind.mime, size: buf.length, original, user: who });
      db.audit(who, "upload", file);
      return out(200, { ok: true, upload: { id, file, url: `/uploads/${file}`, mime: kind.mime, size: buf.length, original } });
    }
    m = /^uploads\/([0-9a-f-]{36})$/.exec(route);
    if (m && method === "DELETE") {
      needOwner();
      const up = db.getUpload(m[1]);
      if (!up) throw new HttpError(404, "Photo not found.");
      const c = getContent(), url2 = `/uploads/${up.file}`;
      if (c.gallery.some((g) => g.url === url2) || Object.values(c.photos).includes(url2)) throw new HttpError(409, "This photo is still used on the site. Remove it from the gallery or photo spot first.");
      db.delUpload(up.id);
      try { unlinkSync(path.join(uploadDir, up.file)); } catch { /* already gone */ }
      db.audit(who, "upload.delete", up.file);
      return out(200, { ok: true });
    }

    /* health of the setup (owner only) */
    if (route === "audit" && method === "GET") { ownerOnly(); return out(200, { ok: true, entries: db.listAudit(100) }); }
    if (route === "status" && method === "GET") {
      ownerOnly();
      return out(200, {
        ok: true, assistant: assistantOn,
        email: !!(env.RESEND_API_KEY && env.NOTIFY_EMAIL), webhook: !!env.INQUIRY_WEBHOOK_URL, storage: true,
        square: enabled ? cfg.environment : "off", loyalty: !!(await loyaltyProgram()), payOnline, giftSales: giftSalesOn, squareMenu: await squareMenuStatus(), publicUrl: !!publicUrl, staffAccount: !!env.STAFF_PASSWORD && env.STAFF_PASSWORD.length >= 10,
        staffCanEditSite: env.STAFF_CAN_EDIT_SITE === "1", warnings: auth.warnings, counts: db.counts(),
      });
    }
    throw new HttpError(404, "Not found.");
  }

  /** Map a URL path to a file inside public/, or null. Dotfiles and anything outside public/ are never served. */
  async function resolveStatic(pathname) {
    let rel;
    try { rel = decodeURIComponent(pathname); } catch { return null; }
    if (rel.includes("\0") || rel.split("/").some((seg) => seg.startsWith("."))) return null;
    let file = path.join(PUBLIC, rel);
    if (file !== PUBLIC && !file.startsWith(PUBLIC + path.sep)) return null;
    try {
      if ((await stat(file)).isDirectory()) { if (!pathname.endsWith("/")) return { redirect: pathname + "/" }; file = path.join(file, "index.html"); }
      if (!(await stat(file)).isFile()) return null;
    } catch { return null; }
    const type = TYPES[path.extname(file).toLowerCase()];
    return type ? { file, type } : null;
  }

  const ADMIN_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

  const server = http.createServer(async (req, res) => {
    let cors = false;
    try {
      const url = new URL(req.url, "http://localhost");
      const ip = clientIp(req);
      const p = url.pathname;
      cors = p === "/api/inquiry" || p === "/api/config" || p === "/api/giftcard/balance" || p === "/api/giftcard/buy" || p === "/api/loyalty/lookup" || p === "/api/order" || p.startsWith("/api/order/") || p === "/api/assistant" || p === "/menu.json" || p === "/content.json" || p.startsWith("/uploads/");
      if (cors && req.method === "OPTIONS") {
        res.writeHead(204, { "Access-Control-Allow-Origin": allowOrigin, "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Max-Age": "86400" });
        return res.end();
      }
      if (p === "/api/config" && req.method === "GET") {
        const prog = enabled ? await loyaltyProgram() : null;
        return send(res, 200, enabled ? { enabled, environment: cfg.environment, taxPercent: cfg.taxPercent, maxOrderCents, pickup: { minMinutes: pickupMinMinutes, step: 15 }, pointsPerDollar, tips: tipsOn, ...(payOnline ? { payments: { applicationId: env.SQUARE_APPLICATION_ID, locationId: cfg.locationId, environment: cfg.environment } } : {}), giftCards: env.GIFT_CARDS !== "off", ...(giftSalesOn ? { giftCardSales: { amounts: GIFT_AMOUNTS, min: GIFT_MIN_CENTS, max: GIFT_MAX_CENTS } } : {}), ...(prog ? { loyalty: { tiers: loyalty.tiersOf(prog) } } : {}), ...(pausedUntil() ? { pausedUntil: pausedUntil().toISOString() } : {}) } : { enabled: false }, { cors: true });
      }
      if (p === "/.well-known/apple-developer-merchantid-domain-association") {   // Apple Pay on the web: the file Square gives you, kept in the data folder
        const file = path.join(dataDir, "apple-pay-domain-association");
        try { return send(res, 200, await readFile(file), { type: "text/plain; charset=utf-8", cache: "no-cache" }); } catch { throw new HttpError(404, "Not found."); }
      }
      if (p === "/api/giftcard/balance") {
        if (req.method !== "POST") throw new HttpError(405, "Method not allowed.");
        if (!enabled || env.GIFT_CARDS === "off") throw new HttpError(404, "Gift card balances are not switched on.");
        if (limited("giftcard", ip, 8)) throw new HttpError(429, "Too many tries. Wait a minute and try again.");   // a tight limit: nobody can guess card numbers
        const gan = String((await readBody(req, 1000)).gan || "").replace(/[\s-]/g, "");
        if (!/^[A-Za-z0-9]{8,24}$/.test(gan)) throw new HttpError(400, "Enter the card number from the back of your gift card (8 to 24 letters and numbers).");
        try {
          const card = (await square("POST", "/v2/gift-cards/from-gan", { gan })).gift_card;
          const state = String(card?.state || "");
          return send(res, 200, { ok: true, state, balanceCents: state === "ACTIVE" ? Math.max(0, Math.floor(Number(card?.balance_money?.amount) || 0)) : 0 }, { cors: true });   // only the balance: never the card number back
        } catch (err) {
          if (err instanceof SquareError && (err.status === 404 || err.status === 400)) throw new HttpError(404, "We couldn't find that gift card. Check the number and try again.");
          throw new HttpError(502, "We can't check gift cards right now. Please try again in a bit.");
        }
      }
      if (p === "/api/giftcard/buy") {
        if (req.method !== "POST") throw new HttpError(405, "Method not allowed.");
        if (!giftSalesOn) throw new HttpError(404, "Gift cards can't be bought in the app right now.");
        if (limited("giftbuy", ip, giftMax)) throw new HttpError(429, "Too many tries. Wait a minute and try again.");
        return send(res, 200, await sellGiftCard(await readBody(req, 4000)), { cors: true });
      }
      if (p === "/api/loyalty/lookup") {
        if (req.method !== "POST") throw new HttpError(405, "Method not allowed.");
        const prog = await loyaltyProgram();
        if (!prog) throw new HttpError(404, "Points are not switched on.");
        if (limited("loyalty", ip, 20)) throw new HttpError(429, "Too many checks. Wait a minute and try again.");
        const phone = normalizePhone((await readBody(req, 1000)).phone);
        let account;
        try { account = await loyalty.findAccount(square, phone); }
        catch { throw new HttpError(502, "We can't check your points right now. Please try again in a bit."); }
        return send(res, 200, { ok: true, member: !!account, ...loyalty.balanceOf(account), tiers: loyalty.tiersOf(prog) }, { cors: true });
      }
      if (p === "/api/order") {
        if (req.method !== "POST") throw new HttpError(405, "Method not allowed.");
        if (!enabled) throw new HttpError(503, "Ordering from the app isn't switched on yet. Please call us.");
        const hold = pausedUntil();
        if (hold) throw new HttpError(503, `We're pausing pickup orders for a little while. Please try again after ${clockNY(hold)}, or call us at ${getContent().business.phone}.`, { pausedUntil: hold.toISOString() });
        if (limited("order", ip, orderMax)) throw new HttpError(429, "Too many orders from this connection. Wait a minute, or call us.");
        return send(res, 200, await placeOrder(await readBody(req, 12000)), { cors: true });
      }
      const rate = /^\/api\/order\/([A-Za-z0-9_-]{8,64})\/feedback$/.exec(p);
      if (rate) {
        if (req.method !== "POST") throw new HttpError(405, "Method not allowed.");
        if (!enabled) throw new HttpError(503, "Ordering from the app isn't switched on yet.");
        if (limited("order-feedback", ip, 10)) throw new HttpError(429, "Too many tries. Wait a minute and try again.");
        return send(res, 200, await rateOrder(rate[1], await readBody(req, 4000)), { cors: true });
      }
      const here = /^\/api\/order\/([A-Za-z0-9_-]{8,64})\/here$/.exec(p);
      if (here) {
        if (req.method !== "POST") throw new HttpError(405, "Method not allowed.");
        if (!enabled) throw new HttpError(503, "Ordering from the app isn't switched on yet.");
        if (limited("order-here", ip, 10)) throw new HttpError(429, "Too many taps. Wait a minute and try again.");
        return send(res, 200, await imHere(here[1]), { cors: true });
      }
      const om = /^\/api\/order\/([A-Za-z0-9_-]{8,64})$/.exec(p);
      if (om) {
        if (req.method !== "GET") throw new HttpError(405, "Method not allowed.");
        if (!enabled) throw new HttpError(503, "Ordering from the app isn't switched on yet.");
        if (limited("order-status", ip, 60)) throw new HttpError(429, "Too many checks. Wait a minute and try again.");
        return send(res, 200, await orderProgress(om[1]), { cors: true });
      }
      if (p === "/api/inquiry") {
        if (req.method !== "POST") throw new HttpError(405, "Method not allowed.");
        if (limited("inquiry", ip, inquiryMax)) throw new HttpError(429, "Too many requests. Please wait a minute or call us.");
        return send(res, 200, await inquiry(await readBody(req)), { cors: true });
      }
      if (p === "/api/assistant") {
        if (req.method === "GET") return send(res, 200, { enabled: true, mode: assistantOn ? "ai" : "basic" }, { cors: true });
        if (req.method !== "POST") throw new HttpError(405, "Method not allowed.");
        if (limited("assistant", ip, assistantPerMin)) throw new HttpError(429, "Too many questions. Wait a minute and try again.");
        return send(res, 200, await assistant(await readBody(req, 12000)), { cors: true });
      }
      if (p.startsWith("/admin/api/")) return await adminApi(req, res, url, ip);
      if (p === "/admin/requests") { res.writeHead(301, { Location: "/admin/" }); return res.end(); }

      if (req.method === "GET" || req.method === "HEAD") {
        const head = req.method === "HEAD";
        if (p === "/menu.json") return send(res, 200, head ? "" : publicMenu(getMenu()), { cors: true, cache: "no-cache" });
        if (p === "/content.json") {
          const { business, venue, faq, packages, packagesNote, featuredTitle, amenities, promotions, rewards, rewardsNote, gallery, reviews, photos } = getContent();
          return send(res, 200, head ? "" : { business, venue, faq, packages, packagesNote, featuredTitle, amenities, promotions, rewards, rewardsNote, gallery, reviews, photos }, { cors: true, cache: "no-cache" });
        }
        if (p === "/robots.txt") return send(res, 200, robotsTxt(baseFor(req)), { type: "text/plain; charset=utf-8", cache: "no-cache" });
        if (p === "/sitemap.xml") { const base = baseFor(req); if (!base) throw new HttpError(404, "Not found."); return send(res, 200, sitemapXml(base, PAGES), { type: "application/xml; charset=utf-8", cache: "no-cache" }); }
        if (MOVED[p]) { res.writeHead(302, { Location: MOVED[p], "Cache-Control": "no-cache" }); return res.end(); }
        let um = /^\/uploads\/([A-Za-z0-9._-]+)$/.exec(p);
        if (um) {
          const rec = db?.getUploadByFile(um[1]);
          if (!rec) throw new HttpError(404, "Not found.");
          let data;
          try { data = await readFile(path.join(uploadDir, rec.file)); } catch { throw new HttpError(404, "Not found."); }
          return send(res, 200, head ? "" : data, { type: rec.mime, cache: "public, max-age=31536000, immutable", cors: true });
        }

        let hit = await resolveStatic(p);
        // The phone app's own screens (/app/groups, /app/menu ...) all load the app's single page.
        if (!hit && /^\/app\//.test(p) && !path.extname(p)) hit = await resolveStatic("/app/index.html");
        // Plain addresses for simple pages: /privacy serves privacy.html, /large-orders serves large-orders.html.
        if (!hit && !path.extname(p) && p !== "/") hit = await resolveStatic(`${p.replace(/\/$/, "")}.html`);
        if (hit?.redirect) { res.writeHead(301, { Location: hit.redirect }); return res.end(); }
        if (hit) {
          const admin = p.startsWith("/admin/");
          let body = await readFile(hit.file);
          if (hit.type.startsWith("text/html") && !admin && !p.startsWith("/app/")) {
            const name = path.basename(hit.file, ".html");
            body = renderPage(body.toString("utf8"), getContent(), { base: baseFor(req), path: name === "index" ? "/" : `/${name}` });
          }
          const cache = /^\/(vendor|fonts)\//.test(p) ? "public, max-age=604800" : "no-cache";
          const headers = admin ? { "Content-Security-Policy": ADMIN_CSP, "X-Robots-Tag": "noindex, nofollow" } : {};
          return send(res, 200, head ? "" : body, { type: hit.type, cache: admin ? "no-store" : cache, headers });
        }
      }
      throw new HttpError(404, "Not found.");
    } catch (err) {
      if (err instanceof HttpError) return send(res, err.status, { ok: false, error: err.message, ...err.extra }, { cors });
      console.error("Unhandled error:", err.message);   // never log request bodies or tokens
      return send(res, 500, { ok: false, error: "Something went wrong." }, { cors });
    }
  });
  // Points in Square: every two minutes, count the points for finished orders (also done when the app checks on an order). Tests call server.loyaltySweep() themselves.
  server.loyaltySweep = loyaltySweep;
  if (enabled && env.LOYALTY !== "off") setInterval(() => { loyaltySweep().catch(() => {}); }, 120000).unref();
  return server;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  loadDotEnv(ROOT);   // settings saved by `npm run setup` (a host's own settings still win)
  const port = Number(process.env.PORT) || 8080;
  createServer().listen(port, () => {
    const e = process.env, on = !!(e.SQUARE_ACCESS_TOKEN && e.SQUARE_LOCATION_ID);
    const notify = [e.INQUIRY_WEBHOOK_URL && "webhook", e.RESEND_API_KEY && e.NOTIFY_EMAIL && "email"].filter(Boolean);
    console.log(`Maruf Cafe on http://localhost:${port}`);
    console.log(`  Orders into Square: ${on ? (e.SQUARE_ENV === "production" ? "LIVE" : "sandbox") : "off (set SQUARE_ACCESS_TOKEN and SQUARE_LOCATION_ID)"}`);
    console.log(`  Requests: saved in ${path.join(e.DATA_DIR || path.join(ROOT, "data"), "maruf.db")}${notify.length ? ` + ${notify.join(" + ")} notification` : " (no notification set: see RESEND_API_KEY / INQUIRY_WEBHOOK_URL)"}`);
    if (e.BACKUPS !== "off") { scheduleBackups(e.DATA_DIR || path.join(ROOT, "data")); console.log("  Backups: a copy of your data is saved every day in the data folder, in backups/ (the newest 7 are kept)"); }
    console.log(`  Staff dashboard: ${e.ADMIN_PASSWORD && e.ADMIN_PASSWORD.length >= 10 ? "on at /admin/" : "off (set ADMIN_PASSWORD, at least 10 characters)"}`);
  });
}
