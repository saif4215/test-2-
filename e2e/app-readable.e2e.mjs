// Easier to read: bigger text and high contrast, chosen in Settings, apply to the whole app and are remembered.
// Needs a built app (npm run build) and Chromium. Run:  node e2e/app-readable.e2e.mjs
import { chromium } from "playwright-core";
import { startSite } from "../test-helpers.mjs";

const site = await startSite({});
const b = await chromium.launch({ executablePath: "" + (process.env.CHROMIUM || "/opt/pw-browsers/chromium") + "" });
const fails = [], ok = (c, m) => { console.log(c ? "PASS" : "FAIL", m); if (!c) fails.push(m); };
const SHOTS = process.env.SHOTS_DIR || "/tmp";
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: "light" });
await ctx.addInitScript(() => { try { sessionStorage.setItem("maruf:opened", "1"); } catch { /* none */ } });
const p = await ctx.newPage();
p.on("pageerror", (e) => fails.push("pageerror: " + e.message));
const size = (text) => p.getByText(text, { exact: true }).filter({ visible: true }).first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
const color = (text) => p.getByText(text, { exact: true }).filter({ visible: true }).first().evaluate((el) => getComputedStyle(el).color);

await p.goto(site.u + "/app/settings", { waitUntil: "load" });
await p.getByText("Easier to read", { exact: true }).first().waitFor({ timeout: 10000 });
const normal = await size("Easier to read");
const normalInk = await color("Easier to read");
ok(normal > 10, `normal heading size is ${normal}px`);

await p.getByRole("button", { name: "Extra large", exact: true }).click();
await p.waitForTimeout(500);
const big = await size("Easier to read");
ok(Math.abs(big / normal - 1.3) < 0.05, `Extra large makes the words 1.3 times bigger (${normal} -> ${big})`);
ok((await p.evaluate(() => localStorage.getItem("maruf:text-scale"))) === "xlarge", "the choice is remembered on the phone");
await p.screenshot({ path: `${SHOTS}/readable-1-xlarge.png` });

await p.getByRole("button", { name: "Large", exact: true }).click();
await p.waitForTimeout(400);
ok(Math.abs((await size("Easier to read")) / normal - 1.15) < 0.05, "Large is 1.15 times");
await p.getByRole("button", { name: "Normal", exact: true }).first().click();
await p.waitForTimeout(400);
ok(Math.abs((await size("Easier to read")) - normal) < 0.2, "Normal puts it back");

await p.getByRole("button", { name: "High contrast", exact: true }).click();
await p.waitForTimeout(500);
const inkHigh = await color("Easier to read");
ok(inkHigh === "rgb(0, 0, 0)" && inkHigh !== normalInk, `High contrast makes the main text pure black (${normalInk} -> ${inkHigh})`);
await p.screenshot({ path: `${SHOTS}/readable-2-high.png` });

// remembered after the app is closed and opened again, and on the other screens
await p.getByRole("button", { name: "Extra large", exact: true }).click();
await p.goto(site.u + "/app/", { waitUntil: "load" });
await p.getByText("Browse the menu", { exact: true }).first().waitFor({ timeout: 10000 });
await p.waitForTimeout(700);
const home = await size("Browse the menu");
ok(home > 26 * 1.2, `Home draws its headings bigger too (${home}px, normally 26)`);
await p.screenshot({ path: `${SHOTS}/readable-3-home.png` });
const noOverflow = await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2);
ok(noOverflow, "the page does not scroll sideways at the biggest text size");

// dark + high contrast: white text on a dark ground
const dark = await b.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });
await dark.addInitScript(() => { try { sessionStorage.setItem("maruf:opened", "1"); localStorage.setItem("maruf:contrast", "high"); } catch { /* none */ } });
const d = await dark.newPage();
await d.goto(site.u + "/app/settings", { waitUntil: "load" });
await d.getByText("Easier to read", { exact: true }).first().waitFor({ timeout: 10000 });
await d.waitForTimeout(500);
const dInk = await d.getByText("Easier to read", { exact: true }).filter({ visible: true }).first().evaluate((el) => getComputedStyle(el).color);
ok(dInk === "rgb(255, 255, 255)", `dark with high contrast draws white text (${dInk})`);

await b.close(); await site.close();
if (fails.length) { console.log(`\n${fails.length} FAILED`); process.exit(1); }
console.log("\nAll checks passed.");
