// Buying a gift card in the app: amount, who it is from and for, paying with Square's card form (faked here), the card number, and what happens when the card could not be finished.
// Needs a built app (npm run build) and Chromium. Run:  node e2e/app-giftsale.e2e.mjs
import { chromium } from "playwright-core";
import { startSite } from "../test-helpers.mjs";
import { startSquare } from "./square-standin.mjs";

const square = await startSquare();
square.loyalty(false);
const site = await startSite({ SQUARE_ACCESS_TOKEN: "tok", SQUARE_LOCATION_ID: "LOC", SQUARE_APPLICATION_ID: "sandbox-sq0idb-TESTAPP", SQUARE_API_BASE: square.url, GIFT_CARD_SALES: "on", GIFT_RATE_LIMIT_PER_MIN: "1000" });
const b = await chromium.launch({ executablePath: process.env.CHROMIUM || "/opt/pw-browsers/chromium" });
const fails = [], ok = (c, m) => { console.log(c ? "PASS" : "FAIL", m); if (!c) fails.push(m); };
const SHOTS = process.env.SHOTS_DIR || "/tmp";
const FAKE_SQUARE = `
window.Square = { payments: function () { return {
  card: async function () { return {
    attach: async function (sel) { document.querySelector(sel).innerHTML = '<input id="fake-card" aria-label="Fake card number" placeholder="Card number" style="width:100%;height:44px">'; },
    tokenize: async function () { var v = document.getElementById("fake-card").value; return { status: "OK", token: v || "cnon:card-nonce-ok" }; },
    destroy: function () {} }; },
  paymentRequest: function (r) { return r; },
  applePay: async function () { throw new Error("not here"); },
  googlePay: async function () { throw new Error("not here"); } }; } };`;
const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ["clipboard-read", "clipboard-write"] });
await ctx.addInitScript(() => { try { sessionStorage.setItem("maruf:opened", "1"); } catch { /* none */ } });
await ctx.route("https://sandbox.web.squarecdn.com/**", (r) => r.fulfill({ contentType: "text/javascript", body: FAKE_SQUARE }));
const p = await ctx.newPage();
p.on("pageerror", (e) => fails.push("pageerror: " + e.message));
const seen = (t) => p.getByText(t, { exact: false }).filter({ visible: true }).first().isVisible().catch(() => false);
const payBtn = () => p.getByRole("button", { name: /^Pay \$/ }).filter({ visible: true }).first();

// ── from the Contact tab ───────────────────────────────────────────────────────────────────────────────
await p.goto(site.u + "/app/contact", { waitUntil: "load" });
await p.getByRole("button", { name: "Buy a gift card", exact: true }).waitFor({ timeout: 10000 });
ok(true, "the Contact tab offers to buy a gift card");
await p.getByRole("button", { name: "Buy a gift card", exact: true }).click();
await p.getByText("Buy a gift card", { exact: true }).filter({ visible: true }).first().waitFor({ timeout: 8000 });
await p.locator("#fake-card").waitFor({ timeout: 8000 });
ok(await seen("$10.00") && await seen("$25.00") && await seen("$50.00") && await seen("$100.00") && await seen("Other"), "amounts to choose from, and Other");
ok((await payBtn().getAttribute("aria-label")) === "Pay $25.00 and buy the gift card", "$25 is chosen to begin with and the pay button shows it");
await p.getByRole("button", { name: "$50.00", exact: true }).click();
ok((await payBtn().getAttribute("aria-label")) === "Pay $50.00 and buy the gift card", "choosing $50 changes the pay button");
await p.getByRole("button", { name: "Other", exact: true }).click();
await p.getByRole("textbox", { name: "Amount in dollars" }).fill("4");
ok(await seen("The smallest gift card is $5."), "an amount that is too small is explained");
await p.getByRole("textbox", { name: "Amount in dollars" }).fill("2.50");
ok(await seen("Type whole dollars"), "cents are not allowed");
await p.getByRole("textbox", { name: "Amount in dollars" }).fill("30");
ok((await payBtn().getAttribute("aria-label")) === "Pay $30.00 and buy the gift card", "a typed $30 is accepted");
await p.screenshot({ path: `${SHOTS}/giftsale-1-form.png` });

// ── checks come before any charge ────────────────────────────────────────────────────────────────────
await payBtn().click();
await p.getByText("Please check the highlighted fields.", { exact: false }).first().waitFor({ timeout: 5000 });
ok(square.calls.filter((c) => c.url === "/v2/orders").length === 0, "a missing name stops everything: nothing was sent to Square");
await p.getByRole("textbox", { name: "Your name" }).fill("Sam Lee");
await p.getByRole("textbox", { name: "Your phone number" }).fill("7185550123");
await p.getByRole("textbox", { name: "Their email" }).fill("not-an-email");
await payBtn().click();
await p.getByText("That email address doesn't look right.", { exact: false }).first().waitFor({ timeout: 5000 });
ok(square.calls.filter((c) => c.url === "/v2/orders").length === 0, "a bad email stops everything too");
await p.getByRole("textbox", { name: "Their email" }).fill("ana@example.com");
await p.getByRole("textbox", { name: "Their name" }).fill("Ana");
await p.getByRole("textbox", { name: "A message" }).fill("Happy birthday!");

// ── a declined card ───────────────────────────────────────────────────────────────────────────────────
await p.locator("#fake-card").fill("cnon:card-nonce-declined");
await payBtn().click();
await p.getByText("Your card was declined", { exact: false }).first().waitFor({ timeout: 10000 });
ok(square.giftCards.size === 0 && square.payments.size === 0, "a declined card: no card made, nothing charged");
ok([...square.orders.values()].every((o) => o.state === "CANCELED"), "the unpaid order was canceled at Square");

// ── paying ────────────────────────────────────────────────────────────────────────────────────────────
await p.locator("#fake-card").fill("");
await payBtn().click();
await p.getByText("Your gift card is ready", { exact: true }).first().waitFor({ timeout: 10000 });
const gan = [...square.giftCards.values()][0].gan;
ok(await seen(gan.replace(/(.{4})/g, "$1 ").trim()), "the card number is shown, in groups of four");
ok(await seen("$30.00"), "with its value");
ok([...square.orders.values()].pop().line_items[0].item_type === "GIFT_CARD" && [...square.orders.values()].pop().total_money.amount === 3000, "Square got a $30 gift card order with no tax");
ok([...square.payments.values()][0].payment.amount_money.amount === 3000, "charged exactly $30");
ok(await seen("We emailed the card to ana@example.com."), "the person it is for was emailed");
const mail = site.hooks.find((h) => h.url === "/email" && h.body.to && h.body.to[0] === "ana@example.com");
ok(!!mail && mail.body.text.includes("Happy birthday!") && mail.body.text.includes(gan.replace(/(.{4})/g, "$1 ").trim()), "the email has the buyer's message and the card number");
await p.screenshot({ path: `${SHOTS}/giftsale-2-ready.png` });
await p.getByRole("button", { name: "Copy the number", exact: true }).click();
ok((await p.evaluate(() => navigator.clipboard.readText())) === gan.replace(/(.{4})/g, "$1 ").trim(), "Copy puts the number on the clipboard");
await p.getByRole("button", { name: "Done", exact: true }).click();

// the new card's balance can be checked on the Contact tab
await p.goto(site.u + "/app/contact", { waitUntil: "load" });
await p.getByRole("textbox", { name: "Card number" }).fill(gan);
await p.getByRole("button", { name: "Check balance", exact: true }).click();
await p.getByText("$30.00", { exact: true }).first().waitFor({ timeout: 8000 });
ok(true, "the Contact tab's balance check shows $30.00 on the new card");

// ── paid, but the card could not be finished ─────────────────────────────────────────────────────────
square.failGiftCard("create");
await p.goto(site.u + "/app/giftcard", { waitUntil: "load" });
await p.locator("#fake-card").waitFor({ timeout: 8000 });
await payBtn().click();
await p.getByText("You paid. We're finishing your card", { exact: false }).first().waitFor({ timeout: 10000 });
ok(await seen("you will not be charged again"), "the customer is told they paid and will not be charged again, never that it failed");
ok(!(await seen("Your gift card is ready")), "and no card number is shown");
const alert = site.hooks.find((h) => h.url === "/hook" && /needs attention/.test(h.body.text || ""));
ok(!!alert, "the café was alerted");
await p.screenshot({ path: `${SHOTS}/giftsale-3-paid-not-finished.png` });
square.failGiftCard(null);

// ── the café sees every sale on the dashboard, and the one that needs attention stands out ───────────
const staff = await ctx.newPage();
await staff.goto(site.u + "/admin/", { waitUntil: "load" });
await staff.getByLabel("Password").fill("owner-pass-12345");
await staff.getByRole("button", { name: "Sign in" }).click();
await staff.getByRole("button", { name: "Gift cards", exact: true }).click();
await staff.getByText("2 gift cards sold in the app", { exact: true }).waitFor({ timeout: 8000 });
ok(await staff.getByText("1 card needs your attention.", { exact: false }).isVisible(), "the Gift cards tab counts the sale that needs attention");
ok(await staff.getByText("Needs attention", { exact: true }).isVisible() && await staff.getByText("Delivered", { exact: true }).isVisible(), "each sale says whether it was delivered");
ok(await staff.getByText("card ends " + gan.slice(-4), { exact: false }).isVisible() && !(await staff.content()).includes(gan), "only the last 4 digits of a card are shown");
await staff.screenshot({ path: `${SHOTS}/giftsale-4-dashboard.png` });
await ctx.close();
// ── not switched on: the screen says so (the Contact tab keeps the café's own gift card link, if it has one) ───────────────────────────────────────────────
const off = await startSite({ SQUARE_ACCESS_TOKEN: "tok", SQUARE_LOCATION_ID: "LOC", SQUARE_APPLICATION_ID: "sandbox-sq0idb-TESTAPP", SQUARE_API_BASE: square.url });
const ctx2 = await b.newContext({ viewport: { width: 390, height: 844 } });
await ctx2.addInitScript(() => { try { sessionStorage.setItem("maruf:opened", "1"); } catch { /* none */ } });
const q = await ctx2.newPage();
await q.goto(off.u + "/app/contact", { waitUntil: "load" });
await q.getByText("Gift card balance", { exact: true }).first().waitFor({ timeout: 10000 });
await q.goto(off.u + "/app/giftcard", { waitUntil: "load" });
await q.getByText("Gift cards can't be bought in the app right now.", { exact: false }).first().waitFor({ timeout: 10000 });
ok(true, "opening the screen anyway says gift cards cannot be bought");
await b.close(); await site.close(); off.close(); square.close?.();
if (fails.length) { console.log(`\n${fails.length} FAILED`); process.exit(1); }
console.log("\nAll checks passed.");
