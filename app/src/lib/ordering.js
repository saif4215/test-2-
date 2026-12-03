import { useEffect, useState } from "react";
import { apiUrl } from "../config";
import { canReachServer } from "./assistant";
import { pausedMs, readTiers, readLookup, readPayments, readGiftSales } from "./order-util";

// Placing an order: the app sends it to the café's server, which puts it into the café's Square. Nothing is paid in the app.
const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const OFFLINE = "We could not reach Maruf Cafe. Check your connection and try again, or call us.";

async function request(path, init, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try { return await fetch(`${apiUrl}${path}`, { ...init, signal: controller.signal }); } finally { clearTimeout(timer); }
}

let known = { at: 0, on: false, tax: 0, minMinutes: 30, perDollar: 1, pausedUntil: 0, loyalty: null, tips: false, giftCards: false, giftSales: null, payments: null };
/** Does the café's server take orders into Square, and what tax does it add? Asked once a minute at most. */
export async function loadOrderingConfig() {
  if (!canReachServer()) return { on: false, tax: 0, minMinutes: 30, perDollar: 1, pausedUntil: 0, loyalty: null, tips: false, giftCards: false, giftSales: null, payments: null };
  if (Date.now() - known.at < 60000) return known;
  try {
    const res = await request("/api/config", { headers: { Accept: "application/json" } }, 8000);
    const json = res.ok ? await res.json() : null;
    const tax = Number(json?.taxPercent);
    const prep = Number(json?.pickup?.minMinutes);   // the café's prep time: the earliest pickup time a customer can choose
    known = { at: Date.now(), on: json?.enabled === true, tax: Number.isFinite(tax) && tax > 0 && tax <= 20 ? tax : 0, minMinutes: Number.isFinite(prep) && prep >= 5 && prep <= 240 ? prep : 30, perDollar: Number(json?.pointsPerDollar) > 0 && Number(json?.pointsPerDollar) <= 100 ? Number(json.pointsPerDollar) : 1, pausedUntil: pausedMs(json?.pausedUntil), loyalty: readTiers(json?.loyalty), tips: json?.tips === true, giftCards: json?.giftCards === true, giftSales: readGiftSales(json?.giftCardSales), payments: readPayments(json?.payments) };
  } catch { known = { at: Date.now() - 50000, on: false, tax: 0, minMinutes: 30, perDollar: 1, pausedUntil: 0, loyalty: null, tips: false, giftCards: false, giftSales: null, payments: null }; }   // try again soon
  return known;
}
export const loadOrdering = async () => (await loadOrderingConfig()).on;

/** { on, tax, minMinutes }: `on` is null while we do not know yet, then true or false; `tax` is the percentage the café adds (0 when none is set); `minMinutes` is the earliest pickup time from now. */
export function useOrderingConfig() {
  const [cfg, setCfg] = useState({ on: null, tax: 0, minMinutes: 30, perDollar: 1, pausedUntil: 0, loyalty: null, tips: false, giftCards: false, giftSales: null, payments: null });
  useEffect(() => { let live = true; loadOrderingConfig().then((c) => { if (live) setCfg({ on: c.on, tax: c.tax, minMinutes: c.minMinutes, perDollar: c.perDollar, pausedUntil: c.pausedUntil, loyalty: c.loyalty, tips: c.tips, giftCards: c.giftCards, giftSales: c.giftSales, payments: c.payments }); }); return () => { live = false; }; }, []);
  return cfg;
}

/** null while we do not know yet, then true or false. */
export const useOrdering = () => useOrderingConfig().on;

/** Send the order. Resolves { ok: true, orderId, ref, totalCents, preview } only when the café's server says it is in Square. */
export async function sendOrder(body) {
  try {
    const res = await request("/api/order", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, 20000);
    const json = await res.json().catch(() => ({}));
    if (res.ok && json.ok && json.orderId) return { ok: true, orderId: json.orderId, ref: json.ref || "", totalCents: json.totalCents ?? null, preview: !!json.preview, paid: json.paid === true };
    return fail(json.error || "We could not send your order. Please try again, or call us.", { ...(json.newKey ? { newKey: true } : {}), ...(json.payment === "failed" ? { paymentFailed: true } : {}) });   // newKey: a payment failed, so the next try is a new order
  } catch { return fail(OFFLINE, { network: true }); }
}

/** Where the order stands in the café: received, accepted, ready, done or canceled. */
export async function checkOrder(id) {
  try {
    const res = await request(`/api/order/${encodeURIComponent(id)}`, { headers: { Accept: "application/json" } }, 10000);
    const json = await res.json().catch(() => ({}));
    return res.ok && json.ok ? { ok: true, status: json.status, points: Number.isFinite(Number(json.points)) ? Math.max(0, Math.floor(Number(json.points))) : 0 } : fail(json.error || "");
  } catch { return fail(OFFLINE, { network: true }); }
}

/** Ask Square (through the café's server) how many points this phone number has. Resolves { ok: true, member, balance, tiers } or { ok: false, error }. */
export async function lookupPoints(phone) {
  try {
    const res = await request("/api/loyalty/lookup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ phone }) }, 10000);
    const json = await res.json().catch(() => ({}));
    const got = res.ok && json.ok ? readLookup(json) : null;
    return got ? { ok: true, ...got } : fail(json.error || "We can't check your points right now.");
  } catch { return fail(OFFLINE, { network: true }); }
}

/** Tell the café the customer has arrived for this order. Resolves { ok: true } or { ok: false, error }. */
export async function sendImHere(id) {
  try {
    const res = await request(`/api/order/${encodeURIComponent(id)}/here`, { method: "POST", headers: { Accept: "application/json" } }, 10000);
    const json = await res.json().catch(() => ({}));
    return res.ok && json.ok ? { ok: true } : fail(json.error || "We couldn't tell the café. Please tell them at the counter.");
  } catch { return fail(OFFLINE, { network: true }); }
}

/** Ask Square (through the café's server) what is left on a gift card. Resolves { ok: true, state, balanceCents } or { ok: false, error }. Only the balance comes back. */
export async function checkGiftCard(gan) {
  try {
    const res = await request("/api/giftcard/balance", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ gan }) }, 10000);
    const json = await res.json().catch(() => ({}));
    const cents = Number(json.balanceCents);
    return res.ok && json.ok && Number.isFinite(cents) ? { ok: true, state: String(json.state || ""), balanceCents: Math.max(0, Math.floor(cents)) } : fail(json.error || "We can't check gift cards right now.");
  } catch { return fail(OFFLINE, { network: true }); }
}

/** Rate a picked-up order: 1 to 5 stars and an optional comment. Resolves { ok: true } or { ok: false, error }. */
export async function sendFeedback(id, stars, comment) {
  try {
    const res = await request(`/api/order/${encodeURIComponent(id)}/feedback`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ stars, ...(comment ? { comment } : {}) }) }, 10000);
    const json = await res.json().catch(() => ({}));
    return res.ok && json.ok ? { ok: true } : fail(json.error || "We couldn't send your rating. Please try again.");
  } catch { return fail(OFFLINE, { network: true }); }
}

/** Buy a gift card. The server charges the payment and makes the card. Resolves { ok: true, delivered, gan?, emailed? } (delivered: false means the customer paid and the café will finish the card), or { ok: false, error, newKey?, paymentFailed? }. */
export async function sendGiftSale(body) {
  try {
    const res = await request("/api/giftcard/buy", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, 30000);
    const json = await res.json().catch(() => ({}));
    if (res.ok && json.ok && json.paid === true) return { ok: true, delivered: json.delivered === true, gan: typeof json.gan === "string" ? json.gan : "", emailed: json.emailed === true, amountCents: Number(json.amountCents) || 0 };
    return fail(json.error || "We could not complete your gift card. Please try again, or call us.", { ...(json.newKey ? { newKey: true } : {}), ...(json.payment === "failed" ? { paymentFailed: true } : {}) });
  } catch { return fail(OFFLINE, { network: true }); }
}
