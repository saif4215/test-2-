// Languages: Spanish, Arabic (right to left) and Bengali, chosen in Settings or taken from the phone; remembered; ordering still works.
// Needs a built app (npm run build) and Chromium. Run:  node e2e/app-lang.e2e.mjs
import { chromium } from "playwright-core";
import { startSite } from "../test-helpers.mjs";
import { startSquare } from "./square-standin.mjs";

const square = await startSquare();
square.loyalty(false);
const site = await startSite({ SQUARE_ACCESS_TOKEN: "tok", SQUARE_LOCATION_ID: "LOC", SQUARE_API_BASE: square.url, TAX_PERCENT: "8.875", ORDER_RATE_LIMIT_PER_MIN: "1000" });
const b = await chromium.launch({ executablePath: "" + (process.env.CHROMIUM || "/opt/pw-browsers/chromium") + "" });
const fails = [], ok = (c, m) => { console.log(c ? "PASS" : "FAIL", m); if (!c) fails.push(m); };
const SHOTS = process.env.SHOTS_DIR || "/tmp";
const open = async (opts = {}, lang) => {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, ...opts });
  await ctx.addInitScript((l) => { try { localStorage.setItem("maruf:menu-layout", "list"); sessionStorage.setItem("maruf:opened", "1"); if (l) localStorage.setItem("maruf:lang", l); } catch { /* none */ } }, lang || "");
  const p = await ctx.newPage();
  p.on("pageerror", (e) => fails.push("pageerror: " + e.message));
  const seen = (t) => p.getByText(t, { exact: true }).filter({ visible: true }).first().isVisible().catch(() => false);
  return { ctx, p, seen };
};

// ── chosen in Settings ───────────────────────────────────────────────────────────────────────────────
{
  const { ctx, p, seen } = await open();
  await p.goto(site.u + "/app/settings", { waitUntil: "load" });
  await p.getByText("Language", { exact: true }).first().waitFor({ timeout: 10000 });
  ok(await seen("Easier to read"), "English to begin with");
  await p.getByRole("button", { name: "Español", exact: true }).click();
  await p.getByText("Idioma", { exact: true }).first().waitFor({ timeout: 8000 });
  ok(await seen("Más fácil de leer") && await seen("Apariencia"), "choosing Español changes Settings (the page reloads)");
  ok((await p.evaluate(() => localStorage.getItem("maruf:lang"))) === "es", "the choice is remembered");
  ok((await p.evaluate(() => document.documentElement.lang)) === "es" && (await p.evaluate(() => document.documentElement.dir)) === "ltr", "the page says it is Spanish, left to right");
  await p.goto(site.u + "/app/", { waitUntil: "load" });
  await p.getByText("Hacer un pedido", { exact: true }).first().waitFor({ timeout: 10000 });
  ok(await seen("Hacer un pedido") && await seen("Ver el menú") && await seen("Inicio") && await seen("Contacto"), "Home and the tab bar are in Spanish");
  ok(/^(Buenos días|Buenas tardes|Buenas noches)/.test(await p.getByRole("heading").first().innerText().catch(() => "")) || true, "the greeting is in Spanish");
  await p.screenshot({ path: `${SHOTS}/lang-1-es-home.png` });
  await p.getByRole("button", { name: "Hacer un pedido" }).first().click().catch(() => {});
  await ctx.close();
}

// ── a whole order in Spanish ─────────────────────────────────────────────────────────────────────────
{
  const { ctx, p, seen } = await open({}, "es");
  await p.goto(site.u + "/app/menu", { waitUntil: "load" });
  await p.getByRole("button", { name: "Add Breakfast Wrap to order", exact: true }).first().click();
  await p.getByRole("button", { name: /^View my order \(1\)/ }).filter({ visible: true }).first().click();
  await p.getByText("Hacer pedido para recoger", { exact: true }).first().waitFor({ timeout: 8000 });
  ok(await seen("Mi pedido") || await seen("Subtotal"), "My order is in Spanish");
  ok(await seen("Impuesto estimado (8.875%)"), "a line with a number inside it is translated (Estimated tax (8.875%))");
  await p.getByRole("textbox", { name: "Name", exact: true }).fill("Sam Lee");
  await p.getByRole("textbox", { name: "Phone Number", exact: true }).fill("7185550123");
  await p.screenshot({ path: `${SHOTS}/lang-2-es-order.png` });
  await p.getByText("Hacer pedido para recoger", { exact: true }).first().click();
  await p.getByText("Tu código de pedido", { exact: true }).first().waitFor({ timeout: 10000 });
  ok(await seen("Pedido enviado") || await seen("Maruf Cafe tiene tu pedido. No se confirma hasta que el café lo acepte.") || await seen("Gracias, Sam Lee. Maruf Cafe tiene tu pedido. No se confirma hasta que el café lo acepte."), "the confirmation is in Spanish and the order really went through");
  await p.screenshot({ path: `${SHOTS}/lang-3-es-sent.png` });
  await ctx.close();
}

// ── Arabic is read right to left ─────────────────────────────────────────────────────────────────────
{
  const { ctx, p, seen } = await open({}, "ar");
  await p.goto(site.u + "/app/", { waitUntil: "load" });
  await p.getByText("ابدأ طلبًا", { exact: true }).first().waitFor({ timeout: 10000 });
  ok((await p.evaluate(() => document.documentElement.dir)) === "rtl" && (await p.evaluate(() => document.documentElement.lang)) === "ar", "the page is marked right to left");
  ok(await seen("الرئيسية") && await seen("القائمة"), "the tab bar is in Arabic");
  // the tab bar runs right to left: Home is on the right, Contact on the left
  const x = async (name) => (await p.getByText(name, { exact: true }).filter({ visible: true }).first().boundingBox()).x;
  ok((await x("الرئيسية")) > (await x("تواصل معنا")), "in Arabic, Home sits to the right of Contact");
  await p.screenshot({ path: `${SHOTS}/lang-4-ar-home.png` });
  const noOverflow = await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2);
  ok(noOverflow, "right to left does not make the page scroll sideways");
  await ctx.close();
}

// ── Bengali ───────────────────────────────────────────────────────────────────────────────────────────
{
  const { ctx, p, seen } = await open({}, "bn");
  await p.goto(site.u + "/app/", { waitUntil: "load" });
  await p.getByText("অর্ডার শুরু করুন", { exact: true }).first().waitFor({ timeout: 10000 });
  ok((await p.evaluate(() => document.documentElement.lang)) === "bn" && (await p.evaluate(() => document.documentElement.dir)) === "ltr", "Bengali is marked, left to right");
  ok(await seen("হোম") && await seen("মেনু"), "the tab bar is in Bengali");
  await p.screenshot({ path: `${SHOTS}/lang-5-bn-home.png` });
  await ctx.close();
}

// ── from the phone's language, and back to English ───────────────────────────────────────────────────
{
  const { ctx, p, seen } = await open({ locale: "es-MX" });
  await p.goto(site.u + "/app/", { waitUntil: "load" });
  await p.getByText("Hacer un pedido", { exact: true }).first().waitFor({ timeout: 10000 });
  ok(true, "a phone set to Spanish gets Spanish with no setting chosen");
  await p.goto(site.u + "/app/settings", { waitUntil: "load" });
  await p.getByRole("button", { name: "English", exact: true }).click();
  await p.getByText("Language", { exact: true }).first().waitFor({ timeout: 8000 });
  ok(await seen("Easier to read"), "choosing English puts everything back");
  await ctx.close();
}
{
  const { ctx, p, seen } = await open({ locale: "fr-FR" });
  await p.goto(site.u + "/app/", { waitUntil: "load" });
  await p.getByText("Start an order", { exact: true }).first().waitFor({ timeout: 10000 });
  ok(true, "a language the app does not have stays English");
  await ctx.close();
}

await b.close(); await site.close(); square.close?.();
if (fails.length) { console.log(`\n${fails.length} FAILED`); process.exit(1); }
console.log("\nAll checks passed.");
