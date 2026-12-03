// What the app remembers on the phone: favorite items and recent orders. Plain functions, so they are tested without a phone.

export const MAX_RECENT = 5;

/** Add the id to the favorites, or take it off if it is already there. Newest first. */
export function toggleFavorite(list, id) {
  return list.includes(id) ? list.filter((x) => x !== id) : [id, ...list];
}

/**
 * Remember an order the customer sent: [{ id, qty, choice? }], newest first, at most MAX_RECENT. `choice` is the size and choices they picked,
 * so ordering again brings back the same drink. An empty order is not remembered, and sending the same order again moves it to the front instead of listing it twice.
 */
export function recordOrder(history, entries) {
  const lines = entries.filter((l) => l && l.id && l.qty > 0).map((l) => ({ id: l.id, qty: l.qty, ...(l.choice && typeof l.choice === "object" ? { choice: l.choice } : {}) }));
  if (!lines.length) return history;
  const key = (o) => o.map((l) => `${l.id}:${l.qty}:${JSON.stringify(l.choice || null)}`).sort().join("|");
  return [lines, ...history.filter((h) => key(h) !== key(lines))].slice(0, MAX_RECENT);
}

/** The most recent order, as [{ id, qty }], or []. */
export const lastOrder = (history) => history[0] || [];

/** Items for an "Order again" row: the ids of the last order that are still on the menu, each once. */
export function reorderIds(history, itemsById) {
  return lastOrder(history).map((l) => l.id).filter((id, i, a) => a.indexOf(id) === i && itemsById.has(id));
}

/** Parse what was saved, forgetting anything that does not look right. */
export function readSaved(raw, fallback) {
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v : fallback; } catch { return fallback; }
}

/** Like readSaved, for something stored as an object (not a list). */
export function readObject(raw, fallback) {
  try { const v = JSON.parse(raw); return v && typeof v === "object" && !Array.isArray(v) ? v : fallback; } catch { return fallback; }
}

// ── "My usual" drinks and the list of past orders ──────────────────────────────────────────────────────────────────────────────────
export const MAX_USUALS = 12, MAX_HISTORY = 20;

const choiceOf = (c) => {
  if (!c || typeof c !== "object" || Array.isArray(c)) return {};
  const out = {};
  if (typeof c.size === "string" && c.size) out.size = c.size.slice(0, 30);
  if (c.picks && typeof c.picks === "object" && !Array.isArray(c.picks)) {
    const picks = {};
    for (const id of Object.keys(c.picks).slice(0, 16)) if (id.length <= 40 && Array.isArray(c.picks[id]) && c.picks[id].length) picks[id] = c.picks[id].filter((x) => typeof x === "string").slice(0, 12).map((x) => x.slice(0, 40));
    if (Object.keys(picks).length) out.picks = picks;
  }
  return out;
};

/** Save a drink the way the customer likes it: { id, itemId, name, choice }, newest first. Saving the same item with the same choices again only moves it to the front. */
export function addUsual(list, { itemId, name, choice }, makeId = () => Math.random().toString(36).slice(2, 10)) {
  if (typeof itemId !== "string" || !itemId) return list;
  const c = choiceOf(choice), key = (u) => `${u.itemId}|${JSON.stringify(u.choice)}`;
  const entry = { id: makeId(), itemId, name: str(name, 80) || "My usual", choice: c };
  return [entry, ...list.filter((u) => key(u) !== key(entry))].slice(0, MAX_USUALS);
}

export const removeUsual = (list, id) => list.filter((u) => u.id !== id);

/** Parse the saved usuals, forgetting anything that does not look right. */
export function readUsuals(v) {
  if (!Array.isArray(v)) return [];
  return v.filter((u) => u && typeof u.id === "string" && typeof u.itemId === "string").slice(0, MAX_USUALS).map((u) => ({ id: u.id.slice(0, 20), itemId: u.itemId.slice(0, 80), name: str(u.name, 80) || "My usual", choice: choiceOf(u.choice) }));
}

export const MAX_COMBOS = 6;

const cleanLines = (lines) => (Array.isArray(lines) ? lines : []).filter((l) => l && typeof l.id === "string" && l.id && Number(l.qty) >= 1).slice(0, 12).map((l) => ({ id: l.id.slice(0, 80), qty: Math.min(20, Math.floor(Number(l.qty))), ...(Object.keys(choiceOf(l.choice)).length ? { choice: choiceOf(l.choice) } : {}) }));

/** Save the order as a combo ("my morning coffee and croissant"): { id, name, lines: [{ id, qty, choice? }] }, newest first. It needs at least two different items. Saving under a name already used replaces that combo. */
export function addCombo(list, { name, lines }, makeId = () => Math.random().toString(36).slice(2, 10)) {
  const clean = cleanLines(lines);
  if (clean.length < 2) return list;
  const entry = { id: makeId(), name: str(String(name || "").trim(), 40).trim() || "My combo", lines: clean };
  return [entry, ...list.filter((c) => c.name.toLowerCase() !== entry.name.toLowerCase())].slice(0, MAX_COMBOS);
}
export const removeCombo = (list, id) => list.filter((c) => c.id !== id);

/** Parse the saved combos, forgetting anything that does not look right. */
export function readCombos(v) {
  if (!Array.isArray(v)) return [];
  return v.filter((c) => c && typeof c.id === "string").slice(0, MAX_COMBOS).map((c) => ({ id: c.id.slice(0, 20), name: str(c.name, 40) || "My combo", lines: cleanLines(c.lines) })).filter((c) => c.lines.length >= 2);
}

/** Keep a past order for the history screen: { at, subtotal, lines: [{ id, qty, choice? }] }, newest first. An empty order is not kept. */
export function recordHistory(history, entries, { at = Date.now(), subtotal = null } = {}) {
  const lines = entries.filter((l) => l && l.id && l.qty > 0).map((l) => ({ id: l.id, qty: l.qty, ...(l.choice && Object.keys(choiceOf(l.choice)).length ? { choice: choiceOf(l.choice) } : {}) }));
  if (!lines.length) return history;
  return [{ at, subtotal: Number.isFinite(subtotal) ? subtotal : null, lines }, ...history].slice(0, MAX_HISTORY);
}

/** Parse the saved history, forgetting anything that does not look right. */
export function readHistory(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const o of v.slice(0, MAX_HISTORY)) {
    if (!o || !Array.isArray(o.lines) || !Number.isFinite(Number(o.at))) continue;
    const lines = o.lines.filter((l) => l && typeof l.id === "string" && Number(l.qty) >= 1).slice(0, 40).map((l) => ({ id: l.id.slice(0, 80), qty: Math.min(20, Math.floor(Number(l.qty))), ...(Object.keys(choiceOf(l.choice)).length ? { choice: choiceOf(l.choice) } : {}) }));
    if (lines.length) out.push({ at: Number(o.at), subtotal: Number.isFinite(Number(o.subtotal)) && o.subtotal !== null ? Number(o.subtotal) : null, lines });
  }
  return out;
}

// ── points: earned once per order, when the café's Square says the order was picked up ─────────────────────────────────────────────
export const MAX_AWARDED = 60;

/** Parse the saved points: { balance, awarded: [order ids already counted] }. */
export function readPoints(v) {
  const balance = Number(v && v.balance), awarded = v && Array.isArray(v.awarded) ? v.awarded.filter((x) => typeof x === "string").slice(0, MAX_AWARDED).map((x) => x.slice(0, 80)) : [];
  return { balance: Number.isFinite(balance) && balance > 0 ? Math.min(Math.floor(balance), 1000000) : 0, awarded };
}

/** Count an order's points once. The same order checked again, or a number that is not a positive whole number of points, changes nothing. */
export function awardPoints(state, orderId, points) {
  const n = Math.floor(Number(points));
  if (typeof orderId !== "string" || !orderId || !(n >= 1) || state.awarded.includes(orderId)) return state;
  return { balance: Math.min(state.balance + n, 1000000), awarded: [orderId, ...state.awarded].slice(0, MAX_AWARDED) };
}

/** Take points off after a reward is used. Never below zero; a number that is not a positive whole number of points changes nothing. */
export function spendPoints(state, points) {
  const n = Math.floor(Number(points));
  if (!(n >= 1) || n > state.balance) return state;
  return { ...state, balance: state.balance - n };
}

/** Where the customer stands on the café's rewards (smallest first): the goal they are working toward, how far along, and the ones they can already use. */
export function rewardProgress(rewards, balance) {
  const list = (Array.isArray(rewards) ? rewards : []).filter((r) => r && r.title && r.points >= 1).sort((a, b) => a.points - b.points);
  const have = Math.max(0, Math.floor(Number(balance) || 0));
  const ready = list.filter((r) => r.points <= have);
  const next = list.find((r) => r.points > have) || null;
  return { ready, next, have, left: next ? next.points - have : 0, pct: next ? Math.min(1, have / next.points) : 1 };
}

/** The promotions to show today: those with no end date or an end date that is today or later (New York, the café's day). */
export function activePromotions(list, now = new Date()) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  return (Array.isArray(list) ? list : []).filter((p) => p && typeof p.title === "string" && p.title && (!p.until || p.until >= today));
}

// ── "My order" kept on the phone, so closing the app does not lose it ─────────────────────────────────────────────────────────────
export const MAX_QTY = 20;   // the café's server takes at most 20 of one item in an order

const str = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");

/** Keep only a size and choices of the right shape, so a damaged (or older) saved order can never crash a screen. The menu decides later which ones still exist. */
export function readCustom(c) {
  if (!c || typeof c !== "object" || Array.isArray(c)) return null;
  const picks = {};
  if (c.picks && typeof c.picks === "object" && !Array.isArray(c.picks)) {
    for (const id of Object.keys(c.picks).slice(0, 16)) if (id.length <= 40 && Array.isArray(c.picks[id])) picks[id] = c.picks[id].filter((x) => typeof x === "string").slice(0, 12).map((x) => x.slice(0, 40));
  }
  return { size: str(c.size, 30), picks };
}

/** What was saved of the order: { lines: id -> qty, notes: id -> text, custom: id -> size and choices }. Anything that does not look right is dropped. */
export function readCart(v) {
  const out = { lines: {}, notes: {}, custom: {} };
  if (!v || typeof v !== "object" || !v.lines || typeof v.lines !== "object" || Array.isArray(v.lines)) return out;
  for (const id of Object.keys(v.lines).slice(0, 40)) {
    const q = Math.floor(Number(v.lines[id]));
    if (!(q >= 1) || id.length > 80) continue;
    out.lines[id] = Math.min(MAX_QTY, q);
    const note = str(v.notes?.[id], 100);
    if (note.trim()) out.notes[id] = note;
    const custom = readCustom(v.custom?.[id]);
    if (custom) out.custom[id] = custom;
  }
  return out;
}

/** What to save: only the items that are in the order. */
export function cartToSave({ lines, notes, custom }) {
  const keep = (map) => Object.fromEntries(Object.entries(map).filter(([id]) => id in lines));
  return { lines, notes: keep(notes), custom: keep(custom) };
}

// ── the order that was just placed, so Home can show where it stands ──────────────────────────────────────────────────────────────
export const ACTIVE_HOURS = 12;

/** The order placed most recently, if it is still worth showing (placed in the last 12 hours). */
export function readActive(v, now = Date.now()) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const at = Number(v.at);
  if (typeof v.id !== "string" || !/^[A-Za-z0-9_-]{4,80}$/.test(v.id)) return null;
  if (!Number.isFinite(at) || at > now + 3600000 || now - at > ACTIVE_HOURS * 3600000) return null;
  return { id: v.id, ref: str(v.ref, 8), name: str(v.name, 60), total: Number.isFinite(Number(v.total)) && v.total !== "" && v.total !== null ? Number(v.total) : null, at, preview: v.preview === true, ...(v.paid === true ? { paid: true } : {}) };
}

// ── recent searches on the Menu ─────────────────────────────────────────────────────────────────────────────────────────────────
export const MAX_SEARCHES = 5;

/** Parse the saved recent searches: up to 5 short, different words or phrases, newest first. */
export function readSearches(v) {
  const out = [];
  for (const x of Array.isArray(v) ? v : []) {
    const t = typeof x === "string" ? x.trim().replace(/\s+/g, " ").slice(0, 60) : "";
    if (t.length >= 2 && !out.some((o) => o.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  return out.slice(0, MAX_SEARCHES);
}

/** Remember a search (newest first, no repeats, nothing shorter than two letters). */
export function addSearch(list, q) {
  const t = typeof q === "string" ? q.trim().replace(/\s+/g, " ").slice(0, 60) : "";
  return t.length < 2 ? readSearches(list) : readSearches([t, ...readSearches(list)]);
}
