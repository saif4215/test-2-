import fs from "node:fs";
import { chromium } from "playwright-core";
import { startSite } from "../test-helpers.mjs";

const OUT = process.env.SHOTS_DIR || "/tmp";
const site = await startSite({ PUBLIC_URL: "" });
const b = await chromium.launch({ executablePath: process.env.CHROMIUM || "/opt/pw-browsers/chromium" });
const fails = [], ok = (c, m) => { console.log(c ? "PASS" : "FAIL", m); if (!c) fails.push(m); };
const mk = async (w = 390, h = 844, mobile = true) => {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, isMobile: mobile, hasTouch: mobile });
  const p = await ctx.newPage();
  p.on("pageerror", (e) => fails.push("pageerror: " + e.message));
  p.on("console", (m) => { if (m.type() === "error" && !/fonts\.g|ERR_|Failed to load resource/.test(m.text())) fails.push("console: " + m.text()); });
  return { ctx, p };
};
const noOverflow = (p) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

const a0 = await site.login();
const { goodOrder, goodEvent } = await import("../test-helpers.mjs");
await site.post({ type: "large-order", fields: { ...goodOrder(), fulfillment: "delivery", deliveryAddress: "12 Example St, Staten Island", dietary: "One guest has a nut allergy" } });
await site.post({ type: "event", fields: goodEvent() });
/* ---------- admin dashboard in the browser ---------- */
{
  const { ctx, p } = await mk(390, 844);
  await p.goto(site.u + "/admin/", { waitUntil: "load" });
  await p.getByLabel("Password").fill("wrong-password-1");
  await p.getByRole("button", { name: "Sign in" }).click();
  await p.locator(".msg.bad").waitFor();
  ok(/Wrong username or password/.test(await p.locator(".msg.bad").textContent()), "wrong password is refused with a clear message");
  await p.getByLabel("Password").fill("owner-pass-12345");
  await p.getByRole("button", { name: "Sign in" }).click();
  await p.getByRole("button", { name: /Large orders|Event rentals|Sam Lee|Ana/ }).first().waitFor();
  ok(await noOverflow(p), "dashboard fits a phone screen");
  await p.screenshot({ path: `${OUT}/up-admin-m.png` });
  const wrap = p.locator(".card", { has: p.locator(".req", { hasText: "Sam Lee" }) });
  await wrap.locator(".req").click();
  ok(await p.getByText("12 Example St, Staten Island").isVisible(), "request details show every answer");
  ok(await p.locator('a[href="tel:9295550101"]').isVisible() || (await p.locator('a[href^="tel:"]').count()) > 0, "Call button for the customer");
  await wrap.locator("select").selectOption("quote_sent");
  await wrap.locator("textarea").fill("Quoted $600 by phone");
  await wrap.getByRole("button", { name: "Save", exact: true }).click();
  await wrap.getByText("Saved.").waitFor();
  const a = await site.login();
  const r = (await a.get("inquiries?q=Sam")).json.rows[0];
  ok(r.status === "quote_sent" && r.notes === "Quoted $600 by phone", "status and notes saved from the browser");

  for (const tab of ["Requests", "Menu", "Feedback", "Site info", "Photos", "Setup"]) {
    await p.getByRole("button", { name: tab, exact: true }).click(); await p.waitForTimeout(500);
    ok(!(await p.locator("body").innerText()).split("\n").some((l) => /^(null|undefined|false)$/.test(l.trim())), `the ${tab} tab shows no stray "null" text`);
  }
  await p.getByRole("button", { name: "Requests", exact: true }).click(); await p.waitForTimeout(500);
  // one tap: "I contacted them" on a new request
  await p.locator(".req", { hasText: /New/ }).first().click();
  await p.getByRole("button", { name: "I contacted them" }).first().click();
  await p.getByText("Marked as contacted.").waitFor();
  ok((await a.get("inquiries?status=contacted")).json.rows.length >= 1, "one tap marks a new request as contacted");

  // menu
  await p.getByRole("button", { name: "Menu", exact: true }).click();
  await p.getByLabel("Find a menu item").fill("Latte");
  const price = p.locator('.item:not([hidden]) [data-size=Small]').first();   // a drink with sizes: one price box per size
  await price.waitFor();
  await price.fill("5.25");
  await p.getByRole("button", { name: "Save menu" }).click();
  await p.getByText(/Saved\. The app shows it now/).waitFor();
  const pub = await (await fetch(site.u + "/menu.json")).json();
  ok(Object.values(pub.groups).some((c) => Object.values(c).flat().some((i) => /latte/i.test(i.name) && i.cents === 525)), "menu price edit is live on /menu.json");
  await price.fill("abc");
  await p.getByRole("button", { name: "Save menu" }).click();
  ok(/needs a price/.test(await p.locator(".savebar .msg").textContent()), "a bad price is explained, nothing saved");
  await price.fill("5.25");
  // choices and extras: change what oat milk costs, and take milk off the first Latte
  await p.locator("details.choices > summary").click();
  await p.locator("[data-gid=milk] .choice").first().locator("[data-c=cents]").fill("1.25");
  await p.locator(".item:not([hidden]) details.opts > summary").first().click();
  await p.locator(".item:not([hidden]) [data-opt=milk]").first().uncheck();
  await p.getByRole("button", { name: "Save menu" }).click();
  await p.getByText(/Saved\. The app shows it now/).waitFor();
  const pub2 = await (await fetch(site.u + "/menu.json")).json();
  const latte2 = pub2.groups.Drinks.Coffee.find((i) => i.id === "drinks-coffee-latte");
  ok(pub2.optionGroups.milk.choices[0].cents === 125 && pub2.optionGroups.milk.choices[0].name === "Oat milk", "a choice's price edit is live");
  ok(latte2.sizes.length === 2 && latte2.sizes[0].cents === 525 && latte2.sizes[1].cents === 550 && !latte2.options.includes("milk") && latte2.options.includes("syrup"), "sizes are kept, and an extra can be turned off for one item");
  ok(pub2.groups.Food.Breakfast.find((i) => i.id === "food-breakfast-egg-and-cheese").options.includes("bread"), "other items keep their choices when the menu is saved");

  // sold out today: one tap, saved at once, and put back with one tap
  await p.getByLabel("Mark an item sold out").fill("Latte");
  await p.locator("[data-quick] .quickbtn").first().click();
  await p.getByText(/is sold out on the app now/).waitFor();
  const soldPub = await (await fetch(site.u + "/menu.json")).json();
  ok(!Object.values(soldPub.groups).some((c) => Object.values(c).flat().some((i) => i.id === "drinks-coffee-latte")), "a sold-out item is off the public menu");
  await p.locator("[data-quick] .quickbtn.off").first().click();
  await p.getByText(/is back on the app/).waitFor();
  const backPub = await (await fetch(site.u + "/menu.json")).json();
  ok(Object.values(backPub.groups).some((c) => Object.values(c).flat().some((i) => i.id === "drinks-coffee-latte")), "put back on the app with one tap");
  ok(backPub.groups.Drinks.Coffee.find((i) => i.id === "drinks-coffee-latte").sizes.length === 2, "sold out and back keeps the item's sizes");
  await p.getByLabel("Find a menu item").fill("Latte");
  await p.locator('.item:not([hidden]) [data-size=Small]').first().fill("5.30");
  await p.getByLabel("Mark an item sold out").fill("Cappuccino");
  await p.locator("[data-quick] .quickbtn").first().click();
  ok(/unsaved changes/.test(await p.locator("[data-quick]").textContent()), "a sold-out tap with unsaved edits asks to save first instead of losing them");
  await p.locator('.item:not([hidden]) [data-size=Small]').first().fill("5.25");

  // an extra (oat milk) sold out in one tap, and back
  await p.getByRole("button", { name: "Save menu" }).click();   // the step above left an edit unsaved on purpose
  await p.getByText(/Saved\. The app shows it now/).waitFor();
  await p.getByLabel("Mark an item sold out").fill("oat milk");
  await p.locator("[data-quick] .quickbtn", { hasText: "extra" }).first().click();
  await p.getByText(/Oat milk is sold out on the app now/).waitFor();
  const oatPub = await (await fetch(site.u + "/menu.json")).json();
  ok(oatPub.optionGroups.milk.choices.find((c) => c.name === "Oat milk").out === true, "oat milk is marked sold out for the app");
  await p.locator("details.choices > summary").click();
  await p.getByRole("button", { name: "Save menu" }).click();
  await p.getByText(/Saved\. The app shows it now/).waitFor();
  ok((await (await fetch(site.u + "/menu.json")).json()).optionGroups.milk.choices.find((c) => c.name === "Oat milk").out === true, "saving the menu keeps an extra sold out");
  await p.locator("[data-quick] .quickbtn.off", { hasText: "Oat milk" }).click();
  await p.getByText(/Oat milk is back on the app/).waitFor();
  ok(!("out" in (await (await fetch(site.u + "/menu.json")).json()).optionGroups.milk.choices.find((c) => c.name === "Oat milk")), "oat milk is back");

  // a small label on an item, saved from the Menu tab
  await p.getByLabel("Find a menu item").fill("Latte");
  await p.locator(".item:not([hidden]) [data-f=badge]").first().selectOption("Popular");
  await p.getByRole("button", { name: "Save menu" }).click();
  await p.getByText(/Saved\. The app shows it now/).waitFor();
  const lab = await (await fetch(site.u + "/menu.json")).json();
  ok(lab.groups.Drinks.Coffee.find((i) => i.id === "drinks-coffee-latte").badge === "Popular", "a label chosen in the dashboard reaches the app's menu");

  // dietary tags ticked in the dashboard reach the app's menu, in a fixed order
  await p.getByLabel("Find a menu item").fill("Latte");
  await p.locator(".item:not([hidden]) details.dietbox > summary").first().click();
  await p.locator(".item:not([hidden]) [data-diet=Vegetarian]").first().check();
  await p.locator(".item:not([hidden]) [data-diet=Gluten-free]").first().check();
  await p.getByRole("button", { name: "Save menu" }).click();
  await p.getByText(/Saved\. The app shows it now/).waitFor();
  const dt = await (await fetch(site.u + "/menu.json")).json();
  ok(dt.groups.Drinks.Coffee.find((i) => i.id === "drinks-coffee-latte").diet?.join() === "Vegetarian,Gluten-free", "dietary tags ticked in the dashboard reach the app's menu");
  ok(!dt.groups.Drinks.Coffee.find((i) => i.id === "drinks-coffee-drip").diet, "other items stay untagged");

  // busy? pause pickup orders from any tab, and open again
  await p.locator("[data-pause] summary").click();
  await p.getByRole("button", { name: "30 minutes" }).click();
  await p.getByText(/Pickup orders are paused until/).waitFor();
  ok(!!(await a.get("pause")).json.until, "pausing from the dashboard is saved on the server");
  await p.getByRole("button", { name: "Setup", exact: true }).click();
  await p.getByText(/Pickup orders are paused until/).waitFor();
  ok(true, "the pause strip shows on every tab");
  await p.getByRole("button", { name: "Open again now" }).click();
  await p.locator("[data-pause] summary").waitFor();
  ok(!(await a.get("pause")).json.until, "open again with one tap");
  await p.getByRole("button", { name: "Menu", exact: true }).click();

  // site info + review + photo
  await p.getByRole("button", { name: "Site info" }).click();
  await p.getByRole("button", { name: "+ Add a review" }).click();
  await p.getByLabel("Customer name (as they want it shown)").fill("Jordan P.");
  await p.getByLabel("What they wrote").fill("Great trays for our office party.");
  await p.getByLabel("Where it was posted (Google, Instagram, in person…)").fill("Google");
  await p.getByRole("button", { name: "Save changes" }).click();
  await p.getByText(/Saved\. The app shows it now/).first().waitFor();
  const live = await (await fetch(site.u + "/content.json")).json();
  ok(live.reviews.length === 1 && live.reviews[0].name === "Jordan P.", "a real review entered in the dashboard is served to the app");

  // promotions: none to start with; one added in the dashboard is served to the app
  ok((await (await fetch(site.u + "/content.json")).json()).promotions.length === 0, "there are no promotions until the owner adds one");
  await p.waitForTimeout(800);   // the page redraws after the last save
  const promo = p.locator(".card", { has: p.getByRole("heading", { name: "Promotions" }) });
  await promo.getByRole("button", { name: "+ Add a promotion" }).click();
  await promo.getByLabel("Title").fill("Free cookie with any large drink");
  await p.getByRole("button", { name: "Save changes" }).click();
  let promos = [];
  for (let i = 0; i < 20 && !promos.length; i++) { await p.waitForTimeout(250); promos = (await (await fetch(site.u + "/content.json")).json()).promotions; }
  ok(promos.length === 1 && promos[0].title === "Free cookie with any large drink", "a promotion entered in the dashboard is served to the app");

  await p.getByRole("button", { name: "Photos" }).click();
  const png = "/tmp/claude-0/test-photo.png";
  fs.writeFileSync(png, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
  await p.setInputFiles("#pick", png);
  await p.getByRole("button", { name: "Upload", exact: true }).click();
  await p.getByText("1 photo uploaded.").waitFor();
  await p.getByRole("button", { name: "Add to gallery" }).click();
  await p.getByRole("button", { name: "Save changes" }).click();
  const fl = p.locator(".msg.flash", { hasText: /description/i }).first();
  await fl.waitFor();
  ok(/description/i.test(await fl.textContent()), "gallery photo without a description is refused with a plain message");
  await p.getByLabel("Description (required)").fill("The front counter at Maruf Cafe");
  await p.getByRole("button", { name: "Save changes" }).click();
  await p.getByText(/Saved\. The app shows it now/).first().waitFor();
  const live2 = await (await fetch(site.u + "/content.json")).json();
  ok(live2.gallery.length === 1 && live2.gallery[0].alt === "The front counter at Maruf Cafe", "gallery photo is served with its description");

  await p.getByRole("button", { name: "Setup" }).click();
  await p.getByText("Is everything switched on?").waitFor();
  ok(/Email alerts are on/.test(await p.locator(".check-ok").allTextContents().then((t) => t.join(" "))), "setup page shows email alerts are on");
  await p.screenshot({ path: `${OUT}/up-admin-setup-m.png` });
  await ctx.close();

  // staff
  const s = await mk(390, 844);
  await s.p.goto(site.u + "/admin/", { waitUntil: "load" });
  await s.p.getByLabel("Username").fill("staff"); await s.p.getByLabel("Password").fill("staff-pass-12345");
  await s.p.getByRole("button", { name: "Sign in" }).click();
  await s.p.getByRole("button", { name: /Sam Lee/ }).first().waitFor();
  const tabs = await s.p.$$eval(".tabs button", (b) => b.map((x) => x.textContent));
  ok(tabs.join() === "Requests,Menu,Feedback,Gift cards", "staff see Requests, Menu, Feedback and Gift cards only: " + tabs.join());
  await s.ctx.close();
}

await b.close(); site.close();
console.log(fails.length ? `\n${fails.length} PROBLEM(S):\n` + fails.join("\n") : "\nALL CHECKS PASSED");
process.exit(fails.length ? 1 : 0);
