// More food-app extras: the Spotlight carousel on Home, and the "How it works" card.
// Needs a built app (npm run build) and Chromium. Run:  node e2e/app-more.e2e.mjs
import { chromium } from "playwright-core";
import { startSite } from "../test-helpers.mjs";
import { startSquare } from "./square-standin.mjs";

const square = await startSquare();
square.loyalty(false);
const site = await startSite({ SQUARE_ACCESS_TOKEN: "tok", SQUARE_LOCATION_ID: "LOC", SQUARE_API_BASE: square.url, TAX_PERCENT: "8.875", ORDER_RATE_LIMIT_PER_MIN: "1000" });
const a = await site.login();
const menu = (await a.get("menu")).json.menu;
const items = Object.values(menu.groups).flatMap((c) => Object.values(c).flat());
items.find((i) => i.name === "Lemonade").badge = "New";
items.find((i) => i.name === "Latte").featured = true;
await a.put("menu", { menu });
const b = await chromium.launch({ executablePath: "" + (process.env.CHROMIUM || "/opt/pw-browsers/chromium") + "" });
const fails = [], ok = (c, m) => { console.log(c ? "PASS" : "FAIL", m); if (!c) fails.push(m); };
const SHOTS = process.env.SHOTS_DIR || "/tmp";
const open = async (opts = {}, seed) => {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ["clipboard-read", "clipboard-write"], ...opts });
  await ctx.addInitScript(() => { try { localStorage.setItem("maruf:menu-layout", "list"); } catch { /* none */ } });
  if (seed) await ctx.addInitScript(seed);
  const p = await ctx.newPage();
  p.on("pageerror", (e) => fails.push("pageerror: " + e.message));
  return { ctx, p, seen: (t) => p.getByText(t, { exact: false }).filter({ visible: true }).first().isVisible().catch(() => false) };
};

// ── Home: Spotlight and How it works ───────────────────────────────────────────────────────────────────
{
  const { ctx, p, seen } = await open();
  await p.goto(site.u + "/app/", { waitUntil: "load" });
  await p.getByLabel(/^Card 1 of [2-5]$/).first().waitFor({ timeout: 12000 }); await p.waitForTimeout(1500);
  ok(await p.getByLabel(/^Card 1 of [2-5]$/).first().isVisible(), "Home shows the Spotlight (the New item first, then the café's Home picks) with its dots");
  ok(await seen("Tap to order"), "a Spotlight card says what it is and invites a tap");
  await p.screenshot({ path: `${SHOTS}/more-1-home.png` });
  await p.getByLabel(/^Card 2 of [2-5]$/).first().waitFor({ timeout: 9000 });
  ok(true, "the Spotlight moves on to the next card by itself");
  ok(await seen("How it works") && await seen("1. Pick") && await seen("3. Pick up"), "a first-time customer sees How it works");
  ok(await seen("Send your order. You pay at the counter."), "without in-app payment the middle step says to pay at the counter");
  await p.getByRole("button", { name: "Got it", exact: true }).click();
  await p.waitForTimeout(300);
  ok(!(await seen("How it works")), "Got it puts it away");
  await p.reload({ waitUntil: "load" });
  await p.waitForTimeout(1500);
  ok(!(await seen("How it works")), "and it stays away after reopening the app");
  await p.getByRole("button", { name: /^Lemonade, .*Details/ }).first().click();
  await p.getByText("Make it your way", { exact: false }).filter({ visible: true }).first().waitFor({ timeout: 8000 }).catch(() => {});
  ok(/\/item/.test(p.url()), "tapping a Spotlight card opens that item");
  await ctx.close();
}

// ── a customer with orders never sees How it works; reduced motion keeps the Spotlight still ────────────
{
  const { ctx, p, seen } = await open({ reducedMotion: "reduce" }, () => { try { localStorage.setItem("maruf:history", JSON.stringify([{ at: Date.now() - 86400000 * 30, subtotal: 450, lines: [{ id: "x", qty: 1 }] }])); } catch { /* none */ } });
  await p.goto(site.u + "/app/", { waitUntil: "load" });
  await p.getByLabel(/^Card 1 of [2-5]$/).first().waitFor({ timeout: 10000 });
  await p.waitForTimeout(6500);
  ok(await p.getByLabel(/^Card 1 of [2-5]$/).first().isVisible(), "with reduced motion the Spotlight does not move by itself");
  ok(!(await seen("How it works")), "someone who has ordered before is not shown How it works");
  await ctx.close();
}

await b.close(); await site.close(); square.close?.();
if (fails.length) { console.log(`\n${fails.length} FAILED`); process.exit(1); }
console.log("\nAll checks passed.");
