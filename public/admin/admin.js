// Maruf Cafe staff dashboard. Plain JavaScript, no libraries. Everything typed by customers or staff is
// put on the page as text (never as HTML), and every change is sent with the CSRF token.
"use strict";

const app = document.getElementById("app");
let me = null, csrf = "";
const S = { tab: "requests", status: "", type: "", q: "", page: 1, content: null, slots: [], menu: null, menuCustom: false, uploads: [] };

/* ---------- small helpers ---------- */
// An empty slot (null or false) in an append() list is skipped instead of being written on the page as the word "null".
{ const plain = Element.prototype.append; Element.prototype.append = function (...kids) { return plain.apply(this, kids.filter((k) => k != null && k !== false)); }; }
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === false || v == null) continue;
    if (k === "text") el.textContent = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "value") el.value = v;
    else if (k === "checked") el.checked = !!v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}
const $ = (sel, root = document) => root.querySelector(sel);

async function api(method, route, body, opts = {}) {
  const headers = { ...(csrf ? { "X-CSRF-Token": csrf } : {}) };
  let payload;
  if (body instanceof Blob) { payload = body; if (opts.name) headers["X-Filename"] = encodeURIComponent(opts.name); }
  else if (body !== undefined) { payload = JSON.stringify(body); headers["Content-Type"] = "application/json"; }
  let res;
  try { res = await fetch(`/admin/api/${route}`, { method, headers, body: payload, credentials: "same-origin" }); }
  catch { throw new Error("Could not reach the server. Check your internet connection and try again."); }
  const json = await res.json().catch(() => ({}));
  if (res.status === 401 && route !== "login") { me = null; render(); throw new Error("Please sign in again."); }
  if (!res.ok || json.ok === false) { const e = new Error(json.error || "Something went wrong. Try again."); e.status = res.status; e.errors = json.errors; throw e; }
  return json;
}

function flash(parent, text, kind = "ok") {
  $(".msg.flash", parent)?.remove();
  const m = h("p", { class: `msg flash ${kind}`, role: kind === "bad" ? "alert" : "status", text });
  parent.prepend(m);
  if (kind === "ok") setTimeout(() => m.remove(), 4000);
  return m;
}
const when = (iso) => new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const money = (c) => (c / 100).toFixed(2);
const toCents = (s) => { const t = String(s).replace(/[$,\s]/g, ""); return /^\d+(\.\d{1,2})?$/.test(t) ? Math.round(parseFloat(t) * 100) : NaN; };
const canManage = () => !!me?.canManageSite;

/* ---------- shell ---------- */
function render() {
  app.replaceChildren();
  if (!me) return renderLogin();
  const tabs = [["requests", "Requests"], ["menu", "Menu"], ["feedback", "Feedback"], ["gifts", "Gift cards"], ...(canManage() ? [["site", "Site info"], ["photos", "Photos"]] : []), ...(me.role === "owner" ? [["setup", "Setup"]] : [])];
  if (!tabs.some(([k]) => k === S.tab)) S.tab = "requests";
  const main = h("main", { id: "main" });
  app.append(
    h("header", { class: "top" }, h("div", {}, h("h1", { text: "Maruf Cafe dashboard" }), h("small", { text: me.user === me.role ? me.user : `${me.user} (${me.role})` })),
      h("button", { type: "button", text: "Sign out", onclick: async () => { try { await api("POST", "logout", {}); } catch { /* already out */ } me = null; csrf = ""; render(); } })),
    h("nav", { class: "tabs", "aria-label": "Sections" }, tabs.map(([k, label]) => h("button", { type: "button", text: label, "aria-current": S.tab === k ? "page" : false, onclick: () => { S.tab = k; render(); } }))),
    pauseStrip(),
    arrivalStrip(),
    main,
  );
  ({ requests: viewRequests, menu: viewMenu, feedback: viewFeedback, gifts: viewGifts, site: viewSite, photos: viewPhotos, setup: viewSetup })[S.tab](main);
}

/** "Busy? Pause pickup orders": one strip under the tabs on every page. Customers who try to order are told when to come back; it ends by itself. */
function pauseStrip() {
  const box = h("div", { class: "pause", "data-pause": "1" });
  const draw = (until, label) => {
    box.className = `pause${until ? " on" : ""}`;
    const say = h("span", { class: "hint" });
    const go = async (minutes) => {
      try { const r = await api("POST", "pause", { minutes }); draw(r.until, r.label); }
      catch (err) { say.textContent = err.message; }
    };
    box.replaceChildren(until
      ? h("div", { class: "row" }, h("b", { text: `Pickup orders are paused until ${label}.` }), h("button", { type: "button", class: "primary", text: "Open again now", onclick: () => go(0) }))
      : h("details", {}, h("summary", { text: "Busy? Pause pickup orders" }),
        h("p", { class: "hint", text: "Customers can still look at the menu, but the app will not take new orders until the time is up. It opens again by itself." }),
        h("div", { class: "row" }, [15, 30, 60, 120].map((m) => h("button", { type: "button", text: m < 60 ? `${m} minutes` : `${m / 60} hour${m > 60 ? "s" : ""}`, onclick: () => go(m) })), say)));
  };
  api("GET", "pause").then((r) => draw(r.until, r.label)).catch(() => { /* the strip just stays empty */ });
  return box;
}

/** "Customers here now": people who tapped "I'm here" in the app for a pickup order. Checked every 15 seconds; a soft chime plays when someone new arrives. */
let arrivalTimer = null, lastArrivals = -1;
function arrivalStrip() {
  const box = h("div", { class: "arrivals", "data-arrivals": "1" });
  const chime = () => { try { const ac = new (window.AudioContext || window.webkitAudioContext)(), o = ac.createOscillator(), g = ac.createGain(); o.frequency.value = 880; g.gain.value = 0.08; o.connect(g); g.connect(ac.destination); o.start(); o.stop(ac.currentTime + 0.18); } catch { /* no sound available */ } };
  const mins = (iso) => Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  const draw = (list) => {
    document.title = list.length ? `(${list.length}) Customer here · Maruf Cafe dashboard` : "Maruf Cafe dashboard";
    if (lastArrivals >= 0 && list.length > lastArrivals) chime();
    lastArrivals = list.length;
    box.replaceChildren(...(list.length ? [h("div", { class: "card here" }, h("b", { text: list.length === 1 ? "A customer is here for pickup" : `${list.length} customers are here for pickup` }),
      list.map((a) => h("div", { class: "row" }, h("span", { class: "grow", text: `${a.name} · order ${a.ref} · ${mins(a.at) < 1 ? "just now" : `${mins(a.at)} min ago`}` }),
        h("button", { type: "button", text: "Got it", onclick: async () => { try { await api("DELETE", `arrivals/${encodeURIComponent(a.orderId)}`); load(); } catch { /* try again */ } } }))))] : []));
  };
  const load = () => api("GET", "arrivals").then((r) => draw(r.arrivals)).catch(() => { /* the strip just stays as it was */ });
  load();
  clearInterval(arrivalTimer);
  arrivalTimer = setInterval(() => { if (me && !document.hidden) load(); }, 15000);
  return box;
}

function renderLogin() {
  const msg = h("p", { class: "msg bad", role: "alert", hidden: true });
  const user = h("input", { id: "u", name: "username", autocomplete: "username", value: "owner", autocapitalize: "none" });
  const pass = h("input", { id: "p", name: "password", type: "password", autocomplete: "current-password", required: true });
  const go = h("button", { class: "primary", type: "submit", text: "Sign in" });
  const form = h("form", { class: "login", onsubmit: async (e) => {
    e.preventDefault(); go.disabled = true; msg.hidden = true;
    try { const r = await api("POST", "login", { username: user.value.trim(), password: pass.value }); me = r; csrf = r.csrf; S.tab = "requests"; render(); }
    catch (err) { msg.textContent = err.message; msg.hidden = false; go.disabled = false; pass.select(); }
  } },
    h("h1", { text: "Maruf Cafe" }), h("p", { class: "hint", text: "Staff sign-in" }), msg,
    h("label", { for: "u", text: "Username" }), user, h("label", { for: "p", text: "Password" }), pass, go);
  app.append(form);
  pass.focus();
}

/* ---------- requests ---------- */
async function viewRequests(main) {
  const list = h("div", { "aria-live": "polite" });
  const chips = h("div", { class: "chips", role: "group", "aria-label": "Filter by status" });
  const search = h("input", { type: "search", placeholder: "Search name, phone, email…", value: S.q, "aria-label": "Search requests", onchange: (e) => { S.q = e.target.value.trim(); S.page = 1; load(); } });
  const type = h("select", { "aria-label": "Type", onchange: (e) => { S.type = e.target.value; S.page = 1; load(); } },
    ...[["", "All types"], ["large-order", "Large orders"], ["event", "Event rentals"]].map(([v, t]) => h("option", { value: v, text: t, selected: S.type === v })));
  main.append(h("div", { class: "row" }, h("div", { class: "grow" }, search), type, h("a", { class: "btn", href: "/admin/api/inquiries.csv", download: "maruf-cafe-requests.csv", text: "Download spreadsheet" })), me?.assistant ? aiDigest() : null, chips, list);

  async function load() {
    list.replaceChildren(h("p", { class: "loading", text: "Loading…" }));
    try {
      const qs = new URLSearchParams({ ...(S.status && { status: S.status }), ...(S.type && { type: S.type }), ...(S.q && { q: S.q }), page: S.page });
      const r = await api("GET", `inquiries?${qs}`);
      chips.replaceChildren(...[["", "All", r.counts.all], ...Object.entries(r.statuses).map(([k, label]) => [k, label, r.counts[k]])].map(([k, label, n]) =>
        h("button", { type: "button", "aria-pressed": S.status === k ? "true" : "false", text: `${label} (${n})`, onclick: () => { S.status = k; S.page = 1; load(); } })));
      list.replaceChildren();
      if (!r.rows.length) list.append(h("p", { class: "card", text: S.status || S.q || S.type ? "No requests match." : "No requests yet. New ones from the app will appear here." }));
      for (const row of r.rows) list.append(requestCard(row, r.statuses, load));
      if (r.pages > 1) list.append(h("div", { class: "row end" },
        h("button", { type: "button", text: "← Newer", disabled: S.page <= 1, onclick: () => { S.page--; load(); } }), h("span", { text: `Page ${r.page} of ${r.pages}` }),
        h("button", { type: "button", text: "Older →", disabled: S.page >= r.pages, onclick: () => { S.page++; load(); } })));
    } catch (err) { list.replaceChildren(h("p", { class: "msg bad", role: "alert", text: err.message })); }
  }
  load();
}

/* ---------- the AI helper (shown only when the server has an AI key) ---------- */
// It reads and drafts. It never sends anything or changes a status: a person copies, edits and sends the reply.
function aiDraft(r) {
  const out = h("div", { "aria-live": "polite" });
  const btn = h("button", { type: "button", text: "Summarize and draft a reply", onclick: async () => {
    btn.disabled = true; out.replaceChildren(h("p", { class: "hint", text: "Reading the request…" }));
    try {
      const d = await api("POST", "assistant", { task: "draft", id: r.id });
      const box = h("textarea", { "aria-label": "Draft reply", maxlength: "2500", rows: "9", text: d.reply });
      const copy = h("button", { type: "button", text: "Copy draft", onclick: async () => { try { await navigator.clipboard.writeText(box.value); copy.textContent = "Copied"; } catch { box.select(); copy.textContent = "Select and copy it"; } } });
      out.replaceChildren(
        h("p", { class: "hint", text: "Written by AI, so it can be wrong. Read and edit it before you send anything. Nothing was sent, and the status did not change." }),
        d.summary ? h("p", {}, h("b", { text: "Summary: " }), d.summary) : null,
        d.check.length ? h("div", {}, h("b", { text: "Check before replying" }), h("ul", { class: "plain" }, d.check.map((c) => h("li", { text: c })))) : null,
        h("label", { text: "Draft reply (edit it here)" }), box, h("div", { class: "row end" }, copy));
    } catch (err) { out.replaceChildren(h("p", { class: "msg bad", role: "alert", text: err.message })); } finally { btn.disabled = false; }
  } });
  return h("div", {}, h("div", { class: "row" }, btn), out);
}

function aiDigest() {
  const out = h("div", { "aria-live": "polite" });
  const btn = h("button", { type: "button", text: "Summarize what is open", onclick: async () => {
    btn.disabled = true; out.replaceChildren(h("p", { class: "hint", text: "Looking at the open requests…" }));
    try {
      const d = await api("POST", "assistant", { task: "digest" });
      out.replaceChildren(h("div", { class: "card" },
        h("p", { class: "hint", text: "Written by AI, so it can be wrong. It only reads your requests." }), h("p", { text: d.overview }),
        d.attention.length ? h("ul", { class: "plain" }, d.attention.map((a) => h("li", {}, h("b", { text: `${a.who || "Someone"} (${a.title}): ` }), a.why))) : null));
    } catch (err) { out.replaceChildren(h("p", { class: "msg bad", role: "alert", text: err.message })); } finally { btn.disabled = false; }
  } });
  return h("div", {}, h("div", { class: "row" }, btn), out);
}

function requestCard(r, statuses, reload) {
  const f = r.fields, who = f.fullName || f.name || "(no name)";
  const size = f.people ? `${f.people} people` : f.guests ? `${f.guests} guests` : "";
  const date = r.view.find(([l]) => /^(Date needed|Event date)$/.test(l))?.[1];
  const notifyMsg = { sent: "", partial: "Only some notifications went out", failed: "Notification failed: check Setup", not_configured: "No notification set up", not_recorded: "" }[r.notifyStatus] ?? "";
  const wrap = h("div", { class: "card" });
  const head = h("button", { type: "button", class: "req", "aria-expanded": "false" },
    h("b", {}, who, " ", h("span", { class: `badge ${r.status}`, text: statuses[r.status] })),
    h("span", { text: [r.title, size, date].filter(Boolean).join(" · ") }), h("br"), h("span", { text: `Received ${when(r.receivedAt)}${notifyMsg ? " · " + notifyMsg : ""}` }));
  const body = h("div", { hidden: true });
  head.addEventListener("click", () => { body.hidden = !body.hidden; head.setAttribute("aria-expanded", String(!body.hidden)); });
  const statusSel = h("select", { id: `st-${r.id}` }, ...Object.entries(statuses).map(([k, label]) => h("option", { value: k, text: label, selected: r.status === k })));
  const notes = h("textarea", { id: `nt-${r.id}`, maxlength: "4000", text: r.notes });
  const phoneDigits = (f.phone || "").replace(/[^\d+]/g, "");
  const save = h("button", { class: "primary", type: "button", text: "Save", onclick: async () => {
    save.disabled = true;
    try { const res = await api("PATCH", `inquiries/${r.id}`, { status: statusSel.value, notes: notes.value }); flash(body, "Saved."); Object.assign(r, res.request); head.querySelector(".badge").textContent = statuses[res.request.status]; head.querySelector(".badge").className = `badge ${res.request.status}`; }
    catch (err) { flash(body, err.message, "bad"); } finally { save.disabled = false; }
  } });
  const contacted = r.status === "new" ? h("button", { class: "primary", type: "button", text: "I contacted them", onclick: async (e) => {
    e.target.disabled = true;
    try { const res = await api("PATCH", `inquiries/${r.id}`, { status: "contacted", notes: notes.value }); Object.assign(r, res.request); statusSel.value = res.request.status; head.querySelector(".badge").textContent = statuses[res.request.status]; head.querySelector(".badge").className = `badge ${res.request.status}`; contacted.remove(); flash(body, "Marked as contacted."); }
    catch (err) { e.target.disabled = false; flash(body, err.message, "bad"); } } }) : null;
  body.append(
    h("dl", { class: "facts" }, r.view.flatMap(([k, v]) => [h("dt", { text: k }), h("dd", { text: v })])),
    h("div", { class: "row" },
      phoneDigits && h("a", { class: "btn", href: `tel:${phoneDigits}`, text: "Call" }), phoneDigits && h("a", { class: "btn", href: `sms:${phoneDigits}`, text: "Text" }),
      f.email && h("a", { class: "btn", href: `mailto:${f.email}`, text: "Email" }), contacted),
    me?.assistant ? aiDraft(r) : null,
    h("label", { for: statusSel.id, text: "Status" }), statusSel,
    h("p", { class: "hint", text: "“Accepted” is only a note for you. It does not book anything or message the customer." }),
    h("label", { for: notes.id, text: "Private notes (customers never see these)" }), notes,
    h("div", { class: "row end" }, save),
    r.updatedBy && h("p", { class: "hint", text: `Last changed by ${r.updatedBy}, ${when(r.updatedAt)}` }));
  wrap.append(head, body);
  return wrap;
}

/* ---------- menu ---------- */
async function viewMenu(main) {
  if (!S.menu) { try { const r = await api("GET", "menu"); S.menu = r.menu; S.menuCustom = r.custom; } catch (err) { return main.append(h("p", { class: "msg bad", text: err.message })); } }
  const filter = h("input", { type: "search", placeholder: "Find an item…", "aria-label": "Find a menu item", oninput: apply });
  const tree = h("div");
  let dirty = false;   // true once something in the editor below was changed and not saved yet
  const quick = h("div", { class: "card", "data-quick": "1" });
  const allItems = () => Object.entries(S.menu.groups).flatMap(([g, cats]) => Object.entries(cats).flatMap(([c, items]) => items.map((it) => ({ it, cat: c }))));
  const allChoices = () => Object.entries(S.menu.optionGroups || {}).flatMap(([gid, g]) => g.choices.map((c) => ({ gid, c, label: g.label })));
  /** "Sold out today?": one tap takes an item, or an extra like oat milk, off the app (or puts it back) and saves it right away. */
  function drawQuick() {
    const soldItems = allItems().filter(({ it }) => it.hidden), soldChoices = allChoices().filter(({ c }) => c.out);
    const find = h("input", { type: "search", placeholder: "Type what ran out, like Latte or oat milk", "aria-label": "Mark an item sold out", autocomplete: "off", oninput: matches });
    const found = h("div", { class: "quick" });
    const say = h("span");
    /** target: { item } or { gid, name }. Sets or clears "sold out" on it, saves the whole menu, and redraws. */
    async function flip(target, name, soldOut) {
      if (dirty) { say.replaceChildren(h("span", { class: "msg warn", role: "alert", text: "You have unsaved changes below. Press Save menu first, then try again." })); return; }
      const next = structuredClone(S.menu);
      const hit = target.item ? Object.values(next.groups).flatMap((cats) => Object.values(cats).flat()).find((x) => x.id === target.item.id) : next.optionGroups?.[target.gid]?.choices.find((c) => c.name === target.name);
      if (!hit) return;
      const key = target.item ? "hidden" : "out";
      if (soldOut) hit[key] = true; else delete hit[key];
      try { const r = await api("PUT", "menu", { menu: next }); S.menu = r.menu; build(); drawQuick(); quick.prepend(h("p", { class: "msg ok flash", role: "status", text: soldOut ? `${name} is sold out on the app now.` : `${name} is back on the app.` })); }
      catch (err) { say.replaceChildren(h("span", { class: "msg bad", role: "alert", text: err.message })); }
    }
    function matches() {
      const q = find.value.trim().toLowerCase();
      const hits = q ? [
        ...allItems().filter(({ it }) => !it.hidden && it.name.toLowerCase().includes(q)).map(({ it, cat }) => ({ name: it.name, note: cat, go: () => flip({ item: it }, it.name, true) })),
        ...allChoices().filter(({ c }) => !c.out && c.name.toLowerCase().includes(q)).map(({ gid, c, label }) => ({ name: c.name, note: `extra · ${label}`, go: () => flip({ gid, name: c.name }, c.name, true) })),
      ].slice(0, 8) : [];
      found.replaceChildren(...hits.map((x) => h("button", { type: "button", class: "quickbtn", onclick: x.go }, h("b", { text: x.name }), h("span", { text: `${x.note} · tap to mark sold out` }))));
      if (q && !hits.length) found.append(h("p", { class: "hint", text: "Nothing on the menu matches that." }));
    }
    const off = [...soldItems.map(({ it }) => ({ name: it.name, go: () => flip({ item: it }, it.name, false) })), ...soldChoices.map(({ gid, c }) => ({ name: `${c.name} (extra)`, go: () => flip({ gid, name: c.name }, c.name, false) }))];
    quick.replaceChildren(h("h2", { text: "Sold out today?" }),
      off.length ? h("div", { class: "quick" }, h("p", { class: "hint", text: "Sold out on the app right now:" }), off.map((x) => h("button", { type: "button", class: "quickbtn off", onclick: x.go }, h("b", { text: x.name }), h("span", { text: "tap to put it back on the app" })))) : h("p", { class: "hint", text: "Everything is on the app. When something runs out, type its name here and tap it. Works for extras too, like oat milk." }),
      find, found, say);
  }
  drawQuick();
  main.append(
    quick,
    h("h2", { text: "Change prices and details" }),
    h("p", { class: "hint", text: "Open a section, change a name or price (in dollars), then press Save menu. Tick “Show on Home” to feature up to 4 items on the app’s home screen. “Label” puts a small New, Popular or Seasonal tag on an item: only use Popular if it really is. “Dietary tags” (Vegetarian, Vegan, Gluten-free, Dairy-free, Nut-free) show in the app and let customers filter the menu: tick one only if you are sure it is true for that item as you make it. “Allergen note” shows exactly what you type (never worked out for you). Customers are told to ask about allergies either way. Extras like milk and syrup, and what they cost, are at the bottom under “Choices and extras”." }),
    h("div", { class: "row" }, h("div", { class: "grow" }, filter)),
    tree,
    me.role === "owner" && h("div", { class: "card" }, h("h3", { text: "Start over" }), h("p", { class: "hint", text: "Throws away every menu change you made and goes back to the original menu." }), h("button", { type: "button", text: "Reset to the original menu", class: "danger", onclick: async () => {
      if (!confirm("Throw away all your menu edits and go back to the original menu?")) return;
      try { const r = await api("DELETE", "menu"); S.menu = r.menu; render(); } catch (err) { flash(main, err.message, "bad"); } } })));

  function itemRow(it) {
    const ranged = it.cents == null && !it.sizes;
    const name = h("input", { value: it.name, "aria-label": "Item name", maxlength: "80", "data-f": "name" });
    const price = it.sizes
      ? h("div", { class: "hint", text: "by size ↓" })
      : ranged
      ? h("div", { class: "range" }, h("input", { inputmode: "decimal", value: money(it.min), "aria-label": "Low price in dollars", "data-f": "min" }), h("input", { inputmode: "decimal", value: money(it.max), "aria-label": "High price in dollars", "data-f": "max" }))
      : h("input", { inputmode: "decimal", value: money(it.cents), "aria-label": "Price in dollars", "data-f": "cents" });
    const desc = h("input", { class: "desc", value: it.desc || "", placeholder: "Description (optional)", "aria-label": "Description", maxlength: "300", "data-f": "desc" });
    const badge = h("label", { class: "badgepick" }, "Label", h("select", { "data-f": "badge", "aria-label": `Label for ${it.name || "this item"}` }, ...[["", "None"], ["New", "New"], ["Popular", "Popular"], ["Seasonal", "Seasonal"]].map(([v, t]) => h("option", { value: v, text: t, selected: (it.badge || "") === v }))));
    const pick = h("label", { class: "check" }, h("input", { type: "checkbox", checked: it.featured, "data-f": "featured" }), "Show on Home");
    const hide = h("label", { class: "check" }, h("input", { type: "checkbox", checked: it.hidden, "data-f": "hidden", onchange: (e) => row.classList.toggle("hiddenitem", e.target.checked) }), "Sold out / hide");
    const del = h("button", { type: "button", class: "danger", "aria-label": `Delete ${it.name}`, text: "✕", onclick: () => { if (confirm(`Delete “${name.value}”?`)) row.remove(); } });
    // an optional picture shown beside the item in the app
    const thumb = h("img", { class: "thumb", alt: "", src: it.image || "", hidden: !it.image });
    const file = h("input", { type: "file", accept: "image/jpeg,image/png,image/webp", hidden: true, "aria-label": "Choose a picture for this item", onchange: async (e) => {
      const f = e.target.files[0]; e.target.value = ""; if (!f) return;
      try { const r = await api("POST", "uploads", await shrink(f, 700, 2e5), { name: f.name }); row.dataset.image = r.upload.url; thumb.src = r.upload.url; thumb.hidden = false; photoBtn.textContent = "Change picture"; rm.hidden = false; }
      catch (err) { flash(row, err.message, "bad"); } } });
    const photoBtn = h("button", { type: "button", text: it.image ? "Change picture" : "Add picture", onclick: () => file.click() });
    const rm = h("button", { type: "button", text: "Remove picture", hidden: !it.image, onclick: () => { delete row.dataset.image; thumb.hidden = true; rm.hidden = true; photoBtn.textContent = "Add picture"; } });
    // a price for each size, and which extras this item offers
    const sizes = it.sizes ? h("div", { class: "sizes" }, it.sizes.map((z) => h("label", { class: "size" }, z.name, h("input", { inputmode: "decimal", value: money(z.cents), "aria-label": `${z.name} price in dollars`, "data-size": z.name })))) : null;
    const groupIds = Object.keys(S.menu.optionGroups || {});
    const opts = groupIds.length ? h("details", { class: "opts" }, h("summary", { text: `Choices offered${it.options?.length ? ` (${it.options.length})` : ""}` }),
      groupIds.map((gid) => h("label", { class: "check" }, h("input", { type: "checkbox", checked: (it.options || []).includes(gid), "data-opt": gid }), S.menu.optionGroups[gid].label))) : null;
    // dietary tags: ticked only for what is true of this item (the app shows them and lets customers filter by them)
    const diets = h("details", { class: "dietbox" }, h("summary", { text: `Dietary tags${it.diet?.length ? ` (${it.diet.length})` : ""}` }),
      ["Vegetarian", "Vegan", "Gluten-free", "Dairy-free", "Nut-free"].map((d) => h("label", { class: "check" }, h("input", { type: "checkbox", checked: (it.diet || []).includes(d), "data-diet": d }), d)));
    // allergen notes: only what the café types, shown in the app as written
    const facts = h("details", { class: "dietbox" }, h("summary", { text: `Allergen note${it.allergens ? " (filled in)" : ""}` }),
      h("label", { text: "Allergens (optional, in your own words)" }, h("input", { value: it.allergens || "", maxlength: "120", "data-f": "allergens", placeholder: "for example: Contains milk and wheat", "aria-label": `Allergens for ${it.name || "this item"}` })));
    const row = h("div", { class: `item${it.hidden ? " hiddenitem" : ""}`, "data-id": it.id, "data-image": it.image || "" }, name, price, del, sizes, desc, h("div", { class: "itemphoto" }, thumb, photoBtn, rm, file), opts, diets, facts, h("div", { class: "row" }, pick, hide, badge));
    return row;
  }

  function build() {
    dirty = false;
    tree.replaceChildren();
    for (const [g, cats] of Object.entries(S.menu.groups)) {
      const group = h("details", { class: "group", open: false, "data-group": g }, h("summary", { text: g }));
      for (const [c, items] of Object.entries(cats)) {
        const list = h("div", { "data-items": "1" }, items.map(itemRow));
        const add = h("button", { type: "button", text: `+ Add an item to ${c}`, onclick: () => { const r = itemRow({ name: "", cents: 0 }); list.append(r); r.querySelector("input").focus(); } });
        group.append(h("div", { class: "card cat", "data-cat": c }, h("h3", { text: c }), list, add));
      }
      tree.append(group);
    }
    tree.append(choicesCard());
  }

  /** "Choices and extras": every set of choices (milk, syrup, add-ons...) with what each costs on top of the item's price. Which items offer a set is set on the item. */
  function choicesCard() {
    const card = h("details", { class: "card choices", "data-choices": "1" }, h("summary", { text: "Choices and extras" }),
      h("p", { class: "hint", text: "Each choice adds its price to the item. Use 0 for a free choice. Hot or iced, bread, sauces and so on are choices too." }));
    for (const [gid, g] of Object.entries(S.menu.optionGroups || {})) {
      const list = h("div", { "data-gid": gid });
      const addRow = (c) => { const r = h("div", { class: "choice", "data-out": c.out ? "1" : "" }, h("input", { value: c.name, "aria-label": `A choice for ${g.label}`, maxlength: "40", "data-c": "name" }), h("input", { inputmode: "decimal", value: money(c.cents || 0), "aria-label": "Extra cost in dollars", "data-c": "cents" }), h("button", { type: "button", class: "danger", "aria-label": `Remove ${c.name || "this choice"}`, text: "✕", onclick: () => r.remove() })); list.append(r); return r; };
      g.choices.forEach(addRow);
      card.append(h("div", { class: "optgroup" }, h("h3", { text: g.label }), h("small", { class: "hint", text: g.kind === "many" ? "customers can pick several" : g.required ? "customers pick one (required)" : "customers can pick one" }), list,
        h("button", { type: "button", text: `+ Add a choice to ${g.label}`, onclick: () => addRow({ name: "", cents: 0 }).querySelector("input").focus() })));
    }
    return card;
  }
  function apply() {
    const q = filter.value.trim().toLowerCase();
    for (const row of tree.querySelectorAll(".item")) row.hidden = !!q && !row.querySelector("[data-f=name]").value.toLowerCase().includes(q);
    for (const d of tree.querySelectorAll("details.group")) { if (q) d.open = true; }
  }
  build();
  tree.addEventListener("input", () => { dirty = true; });
  tree.addEventListener("change", () => { dirty = true; });

  function collect() {
    const out = { currency: "USD", groups: {} }, problems = [];
    // the sets of choices, from the "Choices and extras" card (their kind and limits stay as they were)
    const og = {};
    for (const list of tree.querySelectorAll("[data-gid]")) {
      const gid = list.dataset.gid, was = S.menu.optionGroups[gid], choices = [];
      for (const r of list.querySelectorAll(".choice")) {
        const name = r.querySelector("[data-c=name]").value.trim(); if (!name) continue;
        const cents = toCents(r.querySelector("[data-c=cents]").value.trim() || "0");
        if (Number.isNaN(cents)) problems.push(`“${name}” in ${was.label} needs a price like 0.50 (or 0).`);
        choices.push(r.dataset.out ? { name, cents, out: true } : { name, cents });
      }
      if (!choices.length) problems.push(`${was.label} needs at least one choice. To stop offering it, untick it on the items instead.`);
      og[gid] = { ...was, choices };
    }
    if (Object.keys(og).length) out.optionGroups = og;
    for (const group of tree.querySelectorAll("details.group")) {
      const g = group.dataset.group; out.groups[g] = {};
      for (const cat of group.querySelectorAll("[data-cat]")) {
        const items = [];
        for (const row of cat.querySelectorAll(".item")) {
          const val = (f) => row.querySelector(`[data-f=${f}]`)?.value ?? "";
          const it = { id: row.dataset.id || undefined, name: val("name").trim() };
          if (!it.name) { problems.push("Every item needs a name."); row.classList.add("bad"); continue; }
          const sizeInputs = [...row.querySelectorAll("[data-size]")];
          if (sizeInputs.length) {
            it.sizes = sizeInputs.map((i) => ({ name: i.dataset.size, cents: toCents(i.value) }));
            if (it.sizes.some((z) => Number.isNaN(z.cents))) problems.push(`“${it.name}” needs a price for every size, like 4.50.`);
            it.cents = it.sizes[0].cents;
          }
          else if (row.querySelector("[data-f=cents]")) { it.cents = toCents(val("cents")); if (Number.isNaN(it.cents)) problems.push(`“${it.name}” needs a price like 4.50.`); }
          else { it.min = toCents(val("min")); it.max = toCents(val("max")); if (Number.isNaN(it.min) || Number.isNaN(it.max) || it.min > it.max) problems.push(`“${it.name}” needs a low and a high price (low first).`); }
          const offered = [...row.querySelectorAll("[data-opt]")];
          if (offered.length) { const ids = offered.filter((i) => i.checked).map((i) => i.dataset.opt); if (ids.length) it.options = ids; }
          else if (row.dataset.options) it.options = row.dataset.options.split(",");
          const d = val("desc").trim(); if (d) it.desc = d;
          if (val("badge")) it.badge = val("badge");
          if (val("allergens").trim()) it.allergens = val("allergens").trim();
          const diet = [...row.querySelectorAll("[data-diet]")].filter((i) => i.checked).map((i) => i.dataset.diet);
          if (diet.length) it.diet = diet;
          if (row.dataset.image) it.image = row.dataset.image;
          if (row.querySelector("[data-f=hidden]").checked) it.hidden = true;
          else if (row.querySelector("[data-f=featured]").checked) it.featured = true;
          items.push(it);
        }
        out.groups[g][cat.dataset.cat] = items;
      }
    }
    return { menu: out, problems: [...new Set(problems)] };
  }
  const msgBox = h("span");
  const save = h("button", { class: "primary", type: "button", text: "Save menu", onclick: async () => {
    const { menu, problems } = collect();
    msgBox.replaceChildren();
    if (problems.length) return msgBox.append(h("span", { class: "msg bad", role: "alert", text: problems[0] }));
    save.disabled = true;
    try { const r = await api("PUT", "menu", { menu }); S.menu = r.menu; build(); apply(); msgBox.append(h("span", { class: "msg ok", role: "status", text: "Saved. The app shows it now." })); }
    catch (err) { msgBox.append(h("span", { class: "msg bad", role: "alert", text: err.message })); } finally { save.disabled = false; }
  } });
  main.append(h("div", { class: "savebar" }, msgBox, save));
}

/* ---------- site info ---------- */
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const hourOptions = () => Array.from({ length: 49 }, (_, i) => i / 2).map((v) => ({ v, t: `${Math.floor(v) % 24 % 12 || 12}${v % 1 ? ":30" : ":00"} ${Math.floor(v) % 24 < 12 ? "AM" : "PM"}${v === 24 ? " (midnight)" : ""}` }));

async function loadContent() {
  if (S.content) return true;
  const r = await api("GET", "content");
  S.content = r.content; S.slots = r.slots;
  return true;
}
const SLOT_LABELS = { hero: "Top of the home page", largeOrders: "Large orders page", catering: "Catering section", interior: "Inside the café", interior2: "Inside the café (second)", event: "Event / rental page" };

async function saveContent(host, button) {
  button.disabled = true;
  try { await api("PUT", "content", { content: S.content }); flash(host, "Saved. The app shows it now."); }   // S.content stays the same object the editors on this page are changing, so a second save in the same visit still sends the new edits
  catch (err) { flash(host, err.errors?.length > 1 ? `${err.errors[0]} (and ${err.errors.length - 1} more)` : err.message, "bad"); }
  finally { button.disabled = false; }
}

async function viewSite(main) {
  try { await loadContent(); } catch (err) { return main.append(h("p", { class: "msg bad", text: err.message })); }
  const c = S.content, b = c.business;
  const bind = (obj, key, label, opts = {}) => {
    const id = `f-${Math.random().toString(36).slice(2, 8)}`;
    const el = h(opts.area ? "textarea" : "input", { id, value: obj[key] ?? "", maxlength: opts.max || "200", inputmode: opts.mode, placeholder: opts.ph, oninput: (e) => { obj[key] = e.target.value; } });
    if (opts.area) el.textContent = obj[key] ?? "";
    return [h("label", { for: id, text: label }), el, opts.hint && h("p", { class: "hint", text: opts.hint })];
  };
  const address = { l1: b.address[0] || "", l2: b.address[1] || "" };
  const syncAddr = () => { b.address = [address.l1, address.l2].map((s) => s.trim()).filter(Boolean); };

  const hoursBox = h("div");
  function drawHours() {
    hoursBox.replaceChildren(...b.hours.map((hr, i) => h("div", { class: "card" },
      ...bind(hr, "label", "Label (for example Mon – Fri)", { max: "40" }),
      h("p", { class: "hint", text: "Days" }), h("div", { class: "days" }, DAY_NAMES.map((n, d) => h("label", {}, h("input", { type: "checkbox", checked: hr.days.includes(d), onchange: (e) => { hr.days = e.target.checked ? [...new Set([...hr.days, d])].sort() : hr.days.filter((x) => x !== d); } }), n))),
      h("div", { class: "grid2" },
        h("label", {}, "Opens", h("select", { onchange: (e) => { hr.open = Number(e.target.value); } }, hourOptions().filter((o) => o.v < 24).map((o) => h("option", { value: o.v, text: o.t, selected: o.v === hr.open })))),
        h("label", {}, "Closes", h("select", { onchange: (e) => { hr.close = Number(e.target.value); } }, hourOptions().filter((o) => o.v > 0).map((o) => h("option", { value: o.v, text: o.t, selected: o.v === hr.close }))))),
      h("button", { type: "button", class: "danger", text: "Remove these hours", onclick: () => { b.hours.splice(i, 1); drawHours(); } }))),
      h("button", { type: "button", text: "+ Add hours", onclick: () => { b.hours.push({ label: "", days: [], open: 9, close: 17 }); drawHours(); } }));
  }
  drawHours();

  const listEditor = (arr, make, fields, addLabel, move = false) => {
    const box = h("div");
    const draw = () => {
      box.replaceChildren(...arr.map((it, i) => h("div", { class: "card" }, fields(it), h("div", { class: "row" },
        move && h("button", { type: "button", text: "↑", "aria-label": "Move up", disabled: i === 0, onclick: () => { [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]]; draw(); } }),
        move && h("button", { type: "button", text: "↓", "aria-label": "Move down", disabled: i === arr.length - 1, onclick: () => { [arr[i + 1], arr[i]] = [arr[i], arr[i + 1]]; draw(); } }),
        h("button", { type: "button", class: "danger", text: "Remove", onclick: () => { arr.splice(i, 1); draw(); } })))),
        h("button", { type: "button", text: addLabel, onclick: () => { arr.push(make()); draw(); } }));
    };
    draw();
    return box;
  };

  const faqBox = listEditor(c.faq, () => ({ q: "", a: "" }), (it) => [...bind(it, "q", "Question"), ...bind(it, "a", "Answer", { area: true, max: "1500" })], "+ Add a question", true);
  c.promotions ||= []; c.amenities ||= []; c.rewards ||= []; c.rewardsNote ||= "";
  const promoBox = listEditor(c.promotions, () => ({ title: "", text: "", until: "" }), (it) => [...bind(it, "title", "Title", { max: "60", ph: "for example: Free cookie with any large drink" }), ...bind(it, "text", "Details (optional)", { area: true, max: "400" }), ...bind(it, "until", "Last day it is shown (optional, like 2026-12-31)", { max: "10", hint: "Leave blank to show it until you remove it." })], "+ Add a promotion", true);
  const rewardBox = listEditor(c.rewards, () => ({ points: "", title: "" }), (it) => [...bind(it, "title", "Reward", { max: "60", ph: "for example: A free drink" }), ...bind(it, "points", "Points needed", { max: "6", ph: "for example: 100" })], "+ Add a reward", true);
  const pkgBox = listEditor(c.packages, () => ({ id: "", title: "", blurb: "", includes: [], price: "" }), (it) => {
    const inc = { v: it.includes.join("\n") };
    return [...bind(it, "title", "Name", { max: "60" }), ...bind(it, "blurb", "One-line description"),
      h("label", {}, "What is included (one per line)", h("textarea", { oninput: (e) => { it.includes = e.target.value.split("\n").map((s) => s.trim()).filter(Boolean); }, text: inc.v })),
      ...bind(it, "price", "Price (leave blank to show no price)", { max: "60", hint: "Only type a price you are ready to stand behind." })];
  }, "+ Add an option", true);
  const revBox = listEditor(c.reviews, () => ({ name: "", source: "", date: "", text: "", url: "" }), (it) => [...bind(it, "name", "Customer name (as they want it shown)", { max: "60" }), ...bind(it, "source", "Where it was posted (Google, Instagram, in person…)", { max: "60" }),
    ...bind(it, "date", "Date (optional, like 2026-03-14)", { max: "20" }), ...bind(it, "text", "What they wrote", { area: true, max: "1200" }), ...bind(it, "url", "Link to the original (optional, https://…)", { max: "400" })], "+ Add a review");

  const host = h("div");
  const save = h("button", { class: "primary", type: "button", text: "Save changes", onclick: () => { syncAddr(); saveContent(host, save); } });
  host.append(
    h("div", { class: "card" }, h("h2", { text: "Contact" }),
      ...bind(b, "phone", "Phone number", { mode: "tel", max: "30" }), ...bind(b, "email", "Email address (shown to customers)", { mode: "email", hint: "Leave blank to show no email in the app." }),
      ...bind(address, "l1", "Street address", { max: "100" }), ...bind(address, "l2", "City, state ZIP", { max: "100", ph: "Staten Island, NY 10309" }),
      ...bind(b, "instagram", "Instagram link", { ph: "https://www.instagram.com/…", max: "400" }), ...bind(b, "tiktok", "TikTok link", { ph: "https://www.tiktok.com/@…", max: "400" }),
      ...bind(b, "reviewsUrl", "Link to your reviews page (optional)", { ph: "https://…", max: "400" }),
      ...bind(b, "badge", "Badge on the Home and Menu screens (optional)", { ph: "for example: 100% Halal", max: "40", hint: "Only write what is true for everything you serve. Leave blank to show no badge." })),
    h("div", { class: "card" }, h("h2", { text: "Hours" }), h("p", { class: "hint", text: "Used in the app. Hours can change on holidays: update them here." }), hoursBox),
    h("div", { class: "card" }, h("h2", { text: "Rent the café: facts" }), h("p", { class: "hint", text: "These show on the Rent the Café page only when you fill them in. Nothing is guessed." }),
      ...bind(c.venue, "capacity", "How many people the space holds", { max: "80", ph: "for example: up to 40 seated" }), ...bind(c.venue, "notes", "About the space", { area: true, max: "1000" }),
      ...bind(c.venue, "policies", "Rental rules (deposit, cancellation, food rules…)", { area: true, max: "1500", hint: "Write your real policies here before taking bookings." })),
    h("div", { class: "card" }, h("h2", { text: "What the café offers" }), h("p", { class: "hint", text: "Shown on the app's Contact tab under “Good to know”, one small tag each. Only list what is true, for example “Free Wi-Fi” or “Outdoor seating”. Nothing shows until you add some." }),
      h("label", { for: "amen", text: "One per line (up to 12)" }), h("textarea", { id: "amen", maxlength: "600", placeholder: "Free Wi-Fi\nOutdoor seating", oninput: (e) => { c.amenities = e.target.value.split("\n").map((x) => x.trim()).filter(Boolean).slice(0, 12); }, text: c.amenities.join("\n") })),
    h("div", { class: "card" }, h("h2", { text: "Home picks" }), h("p", { class: "hint", text: "Items ticked “Show on Home” in the Menu tab appear on the app's home screen under this title. Only call it “Most popular” if your sales show that." }),
      ...bind(c, "featuredTitle", "Title", { max: "40", ph: "Try these" })),
    h("div", { class: "card" }, h("h2", { text: "Promotions" }), h("p", { class: "hint", text: "Shown on the app's Home screen. Only add a promotion you will honor. There are none until you add one." }), promoBox),
    h("div", { class: "card" }, h("h2", { text: "Points" }), h("p", { class: "hint", text: "If your Square account has Square Loyalty on, points are kept in Square with the customer's phone number and these settings are not used (see the Setup tab). Otherwise customers earn points for each dollar (before tax) on orders they pick up, worked out from the order in Square, and they are kept on the customer's phone. Say here what points can be used for. Leave blank to say nothing about it." }),
      h("h3", { text: "Rewards to work toward" }), h("p", { class: "hint", text: "Each one shows in the app as a goal with a progress bar. When a customer has enough points they can tap Use, show their phone at the counter, and the points come off. Points are kept on the customer's phone, so only add a reward you are happy to give on their word. There are none until you add one." }), rewardBox,
      ...bind(c, "rewardsNote", "What points can be used for", { area: true, max: "300", ph: "for example: Ask at the counter" })),
    h("div", { class: "card" }, h("h2", { text: "Event options" }), pkgBox, ...bind(c, "packagesNote", "Note under the options", { area: true, max: "500" })),
    h("div", { class: "card" }, h("h2", { text: "Questions & answers" }), faqBox),
    h("div", { class: "card" }, h("h2", { text: "Customer reviews" }), h("p", { class: "msg warn", text: "Only add reviews that real customers actually wrote, and use their real words. Never write or change a review yourself. Reviews show in the app only when you add them here." }), revBox),
    h("div", { class: "savebar" }, save));
  main.append(host);
}

/* ---------- photos ---------- */
async function shrink(file, max = 2000, limit = 1.5e6) {
  // Phone photos are big. Shrink them in the browser so uploads are quick and pages load fast.
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return file;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    if (scale === 1 && file.size < limit) return file;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale); canvas.height = Math.round(bmp.height * scale);
    canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.86));
    return blob && blob.size < file.size ? blob : file;
  } catch { return file; }
}

async function viewPhotos(main) {
  try { await loadContent(); S.uploads = (await api("GET", "uploads")).uploads; } catch (err) { return main.append(h("p", { class: "msg bad", text: err.message })); }
  const c = S.content;
  const host = h("div");
  const note = h("p", { class: "hint", text: "Upload real photos of the café, the food and your events. Photos you upload are public once you put them on a page." });
  const file = h("input", { type: "file", accept: "image/jpeg,image/png,image/webp", multiple: true, id: "pick", "aria-label": "Choose photos" });
  const status = h("div");
  const up = h("button", { type: "button", class: "primary", text: "Upload", onclick: async () => {
    const files = [...file.files];
    if (!files.length) return flash(status, "Choose one or more photos first.", "bad");
    up.disabled = true; let done = 0;
    for (const f of files) {
      try { await api("POST", "uploads", await shrink(f), { name: f.name }); done++; }
      catch (err) { flash(status, `${f.name}: ${err.message}`, "bad"); }
    }
    file.value = ""; up.disabled = false;
    if (done) { flash(status, `${done} photo${done > 1 ? "s" : ""} uploaded.`); S.uploads = (await api("GET", "uploads")).uploads; drawGrid(); }
  } });
  const spots = h("div"), gallery = h("div"), grid = h("div", { class: "photos" });
  const urlIn = (url) => S.uploads.find((u) => u.url === url);

  function drawSpots() {
    spots.replaceChildren(h("h2", { text: "Photo spots" }), h("p", { class: "hint", text: "Pick which photo goes where. Empty spots stay hidden." }),
      ...S.slots.map((slot) => {
        const cur = c.photos[slot] || "";
        return h("div", { class: "card" }, h("label", {}, SLOT_LABELS[slot] || slot,
          h("select", { onchange: (e) => { if (e.target.value) c.photos[slot] = e.target.value; else delete c.photos[slot]; } },
            h("option", { value: "", text: "No photo" }), ...S.uploads.map((u) => h("option", { value: u.url, text: u.original || u.file.slice(0, 8), selected: u.url === cur })))));
      }));
  }
  function drawGallery() {
    gallery.replaceChildren(h("h2", { text: "Gallery" }), h("p", { class: "hint", text: "These appear in the Gallery section. Every photo needs a short description for people who use screen readers, and it helps Google too." }),
      ...c.gallery.map((g, i) => h("div", { class: "card" },
        h("img", { src: g.url, alt: g.alt || "", width: "120", class: "thumb" }),
        h("label", {}, "Description (required)", h("input", { value: g.alt, maxlength: "160", oninput: (e) => { g.alt = e.target.value; } })),
        h("label", {}, "Caption (optional)", h("input", { value: g.caption || "", maxlength: "160", oninput: (e) => { g.caption = e.target.value; } })),
        h("div", { class: "row" },
          h("button", { type: "button", text: "↑", "aria-label": "Move up", disabled: i === 0, onclick: () => { [c.gallery[i - 1], c.gallery[i]] = [c.gallery[i], c.gallery[i - 1]]; drawGallery(); } }),
          h("button", { type: "button", text: "↓", "aria-label": "Move down", disabled: i === c.gallery.length - 1, onclick: () => { [c.gallery[i + 1], c.gallery[i]] = [c.gallery[i], c.gallery[i + 1]]; drawGallery(); } }),
          h("button", { type: "button", class: "danger", text: "Remove from gallery", onclick: () => { c.gallery.splice(i, 1); drawGallery(); drawGrid(); } })))));
  }
  function drawGrid() {
    const used = (u) => c.gallery.some((g) => g.url === u.url) || Object.values(c.photos).includes(u.url);
    grid.replaceChildren(...S.uploads.map((u) => h("div", { class: "photo" }, h("img", { src: u.url, alt: u.original || "Uploaded photo", loading: "lazy" }), h("div", { text: u.original || u.file.slice(0, 8) }),
      h("button", { type: "button", text: c.gallery.some((g) => g.url === u.url) ? "In gallery ✓" : "Add to gallery", disabled: c.gallery.some((g) => g.url === u.url), onclick: () => { c.gallery.push({ url: u.url, alt: "", caption: "" }); drawGallery(); drawGrid(); } }),
      h("button", { type: "button", class: "danger", text: "Delete", onclick: async () => {
        if (!confirm("Delete this photo for good?")) return;
        try { await api("DELETE", `uploads/${u.id}`); S.uploads = S.uploads.filter((x) => x.id !== u.id); drawGrid(); drawSpots(); }
        catch (err) { flash(status, used(u) ? "This photo is still used. Remove it from its spot or the gallery, press Save, then delete it." : err.message, "bad"); }
      } }))));
    if (!S.uploads.length) grid.replaceChildren(h("p", { class: "card", text: "No photos yet." }));
  }
  const save = h("button", { class: "primary", type: "button", text: "Save changes", onclick: () => saveContent(host, save) });
  host.append(note, h("div", { class: "card" }, h("label", { for: "pick", text: "Add photos (JPEG, PNG or WebP)" }), file, h("div", { class: "row end" }, up), status), spots, gallery, h("h2", { text: "All uploaded photos" }), grid, h("div", { class: "savebar" }, save));
  main.append(host);
  drawSpots(); drawGallery(); drawGrid();
}

/* ---------- setup ---------- */
/** What the app menu and the café's Square item list say, side by side. The chat reads Square's descriptions; nothing here changes either list. */
function squareMenuCard(m) {
  const money = (c) => (Array.isArray(c) ? c.map((x) => "$" + (x / 100).toFixed(2)).join("–") : "$" + (c / 100).toFixed(2));
  const list = (title, note, rows) => rows.length ? h("div", {}, h("h3", { text: title }), h("p", { class: "hint", text: note }), h("ul", { class: "plain" }, rows.map((r) => h("li", { text: r })))) : null;
  if (!m.ok) return h("div", { class: "card" }, h("h2", { text: "Your Square item list" }), h("p", { class: "msg bad", role: "alert", text: `${m.error} The chat is not using it. Check that the Square access token is allowed to read items.` }));
  return h("div", { class: "card" }, h("h2", { text: "Your Square item list" }),
    h("p", { text: `The chat can use what you wrote about your items in Square (${m.items} items there, ${m.matched} match the app menu by name). It reads Square and never changes it.` }),
    list("Prices that do not match", "For these the chat does not state a price and tells the customer to call. Fix whichever side is wrong (the app menu is the Menu tab here).", m.differ.map((d) => `${d.name}: app ${[].concat(d.app).map(money).join(" / ")}, Square ${[].concat(d.square).map(money).join(" / ")}`)),
    list("In Square but not in the app menu", "Customers cannot order these in the app. Add them in the Menu tab if they should be able to.", m.onlyInSquare),
    list("In the app menu but not found in Square", "Usually a different spelling of the name. The chat then uses the app menu only for these.", m.onlyInApp));
}

async function viewSetup(main) {
  try {
    const s = await api("GET", "status"), a = await api("GET", "audit");
    const check = (ok, good, bad) => h("li", { class: ok ? "check-ok" : "check-no", text: ok ? good : bad });
    main.append(
      h("div", { class: "card" }, h("h2", { text: "Is everything switched on?" }), h("ul", { class: "plain" },
        check(true, "Requests are saved in the database.", ""),
        check(s.email, "Email alerts are on. New requests are emailed to you.", "Email alerts are off, so you only see requests when you open this page. To turn them on, run  npm run setup  on the computer that runs the server and say yes to email."),
        check(s.payOnline || s.square === "off", "Customers pay in the app (card, Apple Pay, Google Pay). Nothing to pay at the counter for app orders.", "Customers pay at the counter. To take payment in the app instead, add your Square Application ID: run  npm run setup  and answer the Application ID question (see DEPLOY.md, “Paying in the app”)."),
        check(s.giftSales || !s.payOnline, "Gift cards can be bought in the app. Each sale is on the Gift cards tab.", "Customers cannot buy gift cards in the app. To turn that on (only after trying it in the Square Sandbox), add  GIFT_CARD_SALES=on  to the .env file. See DEPLOY.md, “Selling gift cards in the app”."),
        check(s.loyalty || s.square === "off", "Points are kept in Square Loyalty, tied to customers' phone numbers (earned on app orders and at the counter).", "Points are kept on each customer's phone. To keep them in Square instead (so they also count at the counter), turn on Square Loyalty in your Square account and make sure the access token may use Loyalty. Check with  npm run square-check."),
        check(s.email || s.webhook, "You are alerted when a request arrives.", "Nothing tells you when a request arrives. Turn on email alerts (see the line above)."),
        check(s.square !== "off", `App orders go into your Square (${s.square}).`, "Pickup orders are off, so customers can only send requests. To turn them on, run  npm run setup  and say yes to Square."),
        check(s.assistant, "An AI service is connected: smarter chat answers, the order helper in the app (customers check what it puts together), and the assistant here for summaries and draft replies.", "No AI service is connected. The chat answers from your menu and details with no AI, and the order helper and this dashboard's assistant stay hidden. Add an AI key to turn them on (optional, see DEPLOY.md)."),
        check(s.publicUrl, "The server address is set (links in emails are right).", "The server’s web address is not set, so emails will not link back here. This only matters once it is online (see DEPLOY.md)."),
        check(s.staffAccount, "A staff account is set up.", "No separate staff sign-in yet. Only needed if staff use this page: add STAFF_PASSWORD (10+ characters) to the .env file."),
        ...s.warnings.map((w) => check(false, "", w)))),
      s.squareMenu ? squareMenuCard(s.squareMenu) : null,
      h("div", { class: "card" }, h("h2", { text: "Request counts" }), h("p", { text: Object.entries(s.counts).map(([k, n]) => `${k.replace("_", " ")}: ${n}`).join(" · ") })),
      h("div", { class: "card" }, h("h2", { text: "Recent changes" }), h("ul", { class: "plain" }, a.entries.length ? a.entries.slice(0, 40).map((e) => h("li", { text: `${when(e.at)} · ${e.user} · ${e.action}${e.detail ? " · " + e.detail : ""}` })) : h("li", { text: "Nothing yet." }))));
  } catch (err) { main.append(h("p", { class: "msg bad", text: err.message })); }
}

/* ---------- feedback ---------- */
const starText = (n) => "★".repeat(n) + "☆".repeat(5 - n);
async function viewFeedback(main) {
  try {
    const r = await api("GET", "feedback");
    main.append(
      h("div", { class: "card" }, h("h2", { text: r.count ? `${r.average} out of 5, from ${r.count} ${r.count === 1 ? "rating" : "ratings"}` : "No ratings yet" }),
        h("p", { class: "hint", text: "Customers can rate an order after they pick it up. They see no replies here: this is for you. Ratings are never shown to other customers." })),
      ...r.items.map((f) => h("div", { class: "card" },
        h("div", { class: "row" }, h("b", { class: "grow", text: `${starText(f.stars)}  ${f.stars} out of 5` }), h("span", { class: `badge ${f.stars <= 2 ? "bad" : f.stars >= 4 ? "ok" : ""}`, text: f.stars <= 2 ? "Low" : f.stars >= 4 ? "Good" : "OK" })),
        f.comment ? h("p", { text: f.comment }) : h("p", { class: "hint", text: "No comment." }),
        h("p", { class: "hint", text: `${f.name || "A customer"} · order ${f.ref || "?"} · ${when(f.at)}` }),
        me.role === "owner" ? h("div", { class: "row end" }, h("button", { type: "button", class: "danger", text: "Delete", onclick: async () => { if (!confirm("Delete this rating?")) return; try { await api("DELETE", `feedback/${encodeURIComponent(f.orderId)}`); render(); } catch (err) { flash(main, err.message, "bad"); } } })) : null)));
  } catch (err) { main.append(h("p", { class: "msg bad", text: err.message })); }
}

/* ---------- gift cards sold in the app ---------- */
const dollarText = (cents) => "$" + (cents / 100).toFixed(2);
async function viewGifts(main) {
  try {
    const r = await api("GET", "giftsales");
    main.append(
      h("div", { class: "card" }, h("h2", { text: r.count ? r.count + " gift " + (r.count === 1 ? "card" : "cards") + " sold in the app" : "No gift cards sold in the app yet" }),
        h("p", { class: "hint", text: "Customers pay in the app and the card is made and activated in your Square straight away. Only the last 4 digits of each card are kept here. If a customer paid but the card could not be finished, it shows below in red and you are alerted: finish it in your Square Dashboard, or refund the payment." })),
      ...(r.attention ? [h("p", { class: "msg bad", text: r.attention + (r.attention === 1 ? " card needs" : " cards need") + " your attention." })] : []),
      ...r.items.map((g) => h("div", { class: "card" },
        h("div", { class: "row" }, h("b", { class: "grow", text: dollarText(g.amountCents) + "  ·  " + g.name }), h("span", { class: "badge " + (g.status === "needs_attention" ? "bad" : "ok"), text: g.status === "needs_attention" ? "Needs attention" : "Delivered" })),
        h("p", { class: "hint", text: when(g.at) + " · " + g.phone + (g.gan4 ? " · card ends " + g.gan4 : "") + (g.recipientName ? " · for " + g.recipientName : "") + (g.emailed ? " · emailed to them" : "") }),
        g.status === "needs_attention" ? h("p", { class: "msg bad", text: "The customer paid but the card was not finished (" + (g.why || "Square error") + "). Square order " + g.orderId + "." }) : null,
        g.message ? h("p", { text: "“" + g.message + "”" }) : null)));
  } catch (err) { main.append(h("p", { class: "msg bad", text: err.message })); }
}

/* ---------- start ---------- */
(async () => {
  try { const r = await fetch("/admin/api/me", { credentials: "same-origin" }); if (r.ok) { me = await r.json(); csrf = me.csrf; } else if (r.status === 404) { app.replaceChildren(h("p", { class: "loading", text: "The staff dashboard is switched off. Set ADMIN_PASSWORD on the server to turn it on." })); return; } }
  catch { /* show the sign-in page; it reports connection problems itself */ }
  render();
})();
