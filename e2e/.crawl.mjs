import { chromium } from "playwright-core";
import { writeFileSync } from "node:fs";
import { startSite } from "../test-helpers.mjs";
import { startSquare } from "./square-standin.mjs";
const square = await startSquare();
const site = await startSite({ SQUARE_ACCESS_TOKEN: "tok", SQUARE_LOCATION_ID: "LOC", SQUARE_API_BASE: square.url, TAX_PERCENT: "8.875", ORDER_RATE_LIMIT_PER_MIN: "1000" });
const a = await site.login(), content = (await a.get("content")).json.content;
content.rewards = [{ points: 100, title: "A free drink" }, { points: 50, title: "A free cookie" }];
content.promotions = [{ title: "Promo title", text: "Promo text", until: "" }];
content.amenities = ["Free Wi-Fi"];
await a.put("content", { content });
const menu = (await a.get("menu")).json.menu;
const items = Object.values(menu.groups).flatMap((c) => Object.values(c).flat());
items.find((i) => i.name === "Lemonade").badge = "New"; items.find((i) => i.name === "Espresso").diet = ["Vegan"];
await a.put("menu", { menu });
const latte = items.find((i) => i.name === "Latte");
const b = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium" });
const found = new Map();
const grab = async (p, label) => {
  await p.waitForTimeout(900);
  const texts = await p.evaluate(() => { const out = []; const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { const t = n.nodeValue.replace(/\s+/g, " ").trim(); if (t) out.push(t); } return out; });
  const ph = await p.evaluate(() => [...document.querySelectorAll("input,textarea")].map((e) => e.placeholder).filter(Boolean));
  for (const t of [...texts, ...ph]) if (!found.has(t)) found.set(t, label);
};
const mk = async (seed) => { const ctx = await b.newContext({ viewport: { width: 390, height: 900 }, isMobile: true, hasTouch: true }); await ctx.addInitScript((l) => { window.__LANG = l; }, process.env.CRAWL_LANG || ""); await ctx.addInitScript(() => { try { localStorage.setItem("maruf:menu-layout", "list"); if (window.__LANG) localStorage.setItem("maruf:lang", window.__LANG); sessionStorage.setItem("maruf:opened", "1"); } catch {} }); if (seed) await ctx.addInitScript(seed, { latteId: latte.id }); const p = await ctx.newPage(); return { ctx, p }; };
// new customer
{ const { ctx, p } = await mk();
  for (const [path, label] of [["/app/", "home"], ["/app/menu", "menu"], ["/app/contact", "contact"], ["/app/settings", "settings"], ["/app/history", "history"], ["/app/order", "order-empty"], ["/app/groups", "groups"], ["/app/assistant", "assistant"]]) { await p.goto(site.u + path, { waitUntil: "load" }); await grab(p, label); }
  await p.goto(site.u + "/app/menu", { waitUntil: "load" }); await p.getByRole("button", { name: "Choose options for Latte" }).first().click(); await grab(p, "item");
  await p.getByText(process.env.CRAWL_LANG === "es" ? "Caliente" : "Hot", { exact: true }).filter({ visible: true }).first().click();
  await p.getByRole("button", { name: "Add Latte to order" }).filter({ visible: true }).first().click();
  await p.getByRole("button", { name: /^View my order/ }).filter({ visible: true }).first().click(); await grab(p, "order");
  await p.getByRole("button", { name: "Place order for pickup" }).first().click(); await grab(p, "order-errors");
  await p.getByRole("textbox", { name: "Name", exact: true }).fill("Sam"); await p.getByRole("textbox", { name: "Phone Number", exact: true }).fill("7185550123");
  await p.getByRole("button", { name: "Save this order as a combo" }).first().click().catch(() => {}); await grab(p, "order-combo");
  await p.getByRole("button", { name: "Place order for pickup" }).first().click();
  await p.getByText(/Order code|código de pedido/i).first().waitFor({ timeout: 10000 }); await grab(p, "sent-received");
  square.set("RESERVED"); await p.waitForTimeout(16000); await grab(p, "sent-accepted");
  square.set("PREPARED"); await p.waitForTimeout(16000); await grab(p, "sent-ready");
  square.set("COMPLETED"); await p.waitForTimeout(16000); await grab(p, "sent-done");
  await p.goto(site.u + "/app/", { waitUntil: "load" }); await grab(p, "home-after");
  await ctx.close(); }
// seeded customer
{ const { ctx, p } = await mk(({ latteId }) => { const DAY = 86400000, now = Date.now(), e = (d) => ({ at: now - d * DAY, subtotal: 550, lines: [{ id: latteId, qty: 1, choice: { size: "Large", picks: { temp: ["Hot"] } } }, { id: "x-gone", qty: 1 }] });
  try { localStorage.setItem("maruf:history", JSON.stringify([e(0.1), e(7), e(14)])); localStorage.setItem("maruf:points", JSON.stringify({ balance: 60, awarded: [] })); localStorage.setItem("maruf:contact", JSON.stringify({ name: "Sam Lee", phone: "7185550123" })); localStorage.setItem("maruf:usuals", JSON.stringify([{ id: "u1", itemId: latteId, name: "Latte", choice: { size: "Large", picks: { temp: ["Hot"] } } }])); localStorage.setItem("maruf:favorites", JSON.stringify([latteId])); localStorage.setItem("maruf:combos", JSON.stringify([{ id: "c1", name: "Combo", lines: [{ id: latteId, qty: 1 }, { id: "gone", qty: 1 }, { id: latteId + "z", qty: 1 }] }])); } catch {} });
  for (const [path, label] of [["/app/", "home-seeded"], ["/app/history", "history-seeded"], ["/app/menu", "menu-seeded"], ["/app/settings", "settings-seeded"], ["/app/contact", "contact-seeded"]]) { await p.goto(site.u + path, { waitUntil: "load" }); await grab(p, label); }
  await ctx.close(); }
writeFileSync(process.argv[2], JSON.stringify([...found].map(([t, l]) => ({ t, l })), null, 0));
console.log("strings:", found.size);
await b.close(); await site.close();
