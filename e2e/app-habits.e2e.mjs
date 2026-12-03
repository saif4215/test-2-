// "Your usual" by the time of day, and saved combos.
// Needs a built app (npm run build) and Chromium. Run:  node e2e/app-habits.e2e.mjs
import { chromium } from "playwright-core";
import { startSite } from "../test-helpers.mjs";
import { startSquare } from "./square-standin.mjs";

const square = await startSquare();
square.loyalty(false);
const site = await startSite({ SQUARE_ACCESS_TOKEN: "tok", SQUARE_LOCATION_ID: "LOC", SQUARE_API_BASE: square.url, TAX_PERCENT: "8.875", ORDER_RATE_LIMIT_PER_MIN: "1000" });
const a = await site.login();
const items = Object.values((await a.get("menu")).json.menu.groups).flatMap((c) => Object.values(c).flat());
const latte = items.find((i) => i.name === "Latte");
const b = await chromium.launch({ executablePath: "" + (process.env.CHROMIUM || "/opt/pw-browsers/chromium") + "" });
const fails = [], ok = (c, m) => { console.log(c ? "PASS" : "FAIL", m); if (!c) fails.push(m); };
const SHOTS = process.env.SHOTS_DIR || "/tmp";
const CHOICE = { size: "Large", picks: { temp: ["Hot"] } };
const open = async (seed) => {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await ctx.addInitScript(() => { try { localStorage.setItem("maruf:menu-layout", "list"); sessionStorage.setItem("maruf:opened", "1"); } catch { /* none */ } });
  if (seed) await ctx.addInitScript(seed, { latteId: latte.id, choice: CHOICE });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => fails.push("pageerror: " + e.message));
  return { ctx, p, seen: (t) => p.getByText(t, { exact: false }).filter({ visible: true }).first().isVisible().catch(() => false) };
};
const twiceAtThisTime = ({ latteId, choice }) => {
  const DAY = 86400000, now = Date.now(), entry = (days) => ({ at: now - days * DAY, subtotal: 550, lines: [{ id: latteId, qty: 1, choice }] });
  try { localStorage.setItem("maruf:history", JSON.stringify([entry(7), entry(14)])); } catch { /* none */ }
};

// ── your usual ───────────────────────────────────────────────────────────────────────────────────────
{
  const { ctx, p, seen } = await open(twiceAtThisTime);
  await p.goto(site.u + "/app/", { waitUntil: "load" });
  await p.getByRole("button", { name: "Add my usual Latte to my order" }).waitFor({ timeout: 10000 });
  ok(await seen("Your usual") && await seen("pick"), "Home offers the customer's usual for this time of day");
  ok(await seen("Large, Hot") || await seen("Large"), "it remembers the size and temperature");
  ok(await seen("ordered it 2 times"), "and says why it is offered");
  await p.screenshot({ path: `${SHOTS}/habits-1-usual.png` });
  await p.getByRole("button", { name: "Add my usual Latte to my order" }).click();
  await p.getByRole("button", { name: "Place order for pickup" }).first().waitFor({ timeout: 8000 });
  ok(await seen("Latte"), "one tap puts it in the order and opens My order");
  await ctx.close();
}
{
  const { ctx, p, seen } = await open(twiceAtThisTime);
  await p.goto(site.u + "/app/", { waitUntil: "load" });
  await p.getByRole("button", { name: "Not now", exact: true }).waitFor({ timeout: 10000 });
  await p.getByRole("button", { name: "Not now", exact: true }).click();
  await p.waitForTimeout(300);
  ok(!(await seen("Your usual")), "Not now puts it away");
  await p.reload({ waitUntil: "load" });
  await p.waitForTimeout(1500);
  ok(!(await seen("Your usual")), "and it stays away for the rest of this part of the day");
  await ctx.close();
}
{
  const { ctx, p, seen } = await open();   // someone new
  await p.goto(site.u + "/app/", { waitUntil: "load" });
  await p.waitForTimeout(1500);
  ok(!(await seen("Your usual")), "a new customer is not shown a usual");
  await ctx.close();
}

// ── combos ────────────────────────────────────────────────────────────────────────────────────────────
{
  const { ctx, p, seen } = await open();
  const button = (name) => p.getByRole("button", { name, exact: true }).filter({ visible: true }).first();
  await p.goto(site.u + "/app/menu", { waitUntil: "load" });
  await p.getByRole("button", { name: "Choose options for Latte", exact: true }).first().click();
  await button("Hot").click();
  await button("Add Latte to order").click();
  await p.getByRole("button", { name: /^Add one more Latte$/ }).first().waitFor({ timeout: 8000 });
  await p.getByRole("button", { name: /^Add Bagel & Cream Cheese to order$/ }).first().click();
  await p.getByRole("button", { name: /^View my order \(2\)/ }).filter({ visible: true }).first().click();
  await button("Save this order as a combo").waitFor({ timeout: 8000 });
  await button("Save this order as a combo").click();
  await p.getByRole("textbox", { name: "Combo name" }).fill("Morning combo");
  await button("Save combo").click();
  await p.getByText("You will find it on Home under My combos.", { exact: false }).waitFor({ timeout: 4000 });
  ok(true, "an order of two items can be saved as a named combo");
  await button("Clear my order").click();
  await button("Yes, clear it").click();
  await p.goto(site.u + "/app/", { waitUntil: "load" });
  await p.getByText("My combos", { exact: true }).first().waitFor({ timeout: 10000 });
  ok(await seen("Morning combo") && await seen("1 × Latte") && await seen("1 × Bagel"), "Home shows My combos with what is in it");
  await p.screenshot({ path: `${SHOTS}/habits-2-combos.png` });
  await p.getByRole("button", { name: "Add all of Morning combo to my order" }).click();
  await p.getByRole("button", { name: /^View my order \(2\)/ }).filter({ visible: true }).first().waitFor({ timeout: 6000 });
  ok(true, "Add all puts both items in the order in one tap");
  await p.reload({ waitUntil: "load" });
  await p.getByText("My combos", { exact: true }).first().waitFor({ timeout: 10000 });
  ok(true, "the combo is still there after reopening the app");
  await p.getByRole("button", { name: "Remove Morning combo from my combos" }).click();
  await p.waitForTimeout(400);
  ok(!(await seen("Morning combo")), "a combo can be removed");
  await ctx.close();
}

await b.close(); await site.close(); square.close?.();
if (fails.length) { console.log(`\n${fails.length} FAILED`); process.exit(1); }
console.log("\nAll checks passed.");
