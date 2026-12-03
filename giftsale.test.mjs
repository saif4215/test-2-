// Selling a gift card in the app: off unless the café switches it on and takes payment in the app; a card is only made for a payment that went through;
// a customer who paid is never told it failed; the café is told when a card could not be finished.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startSite } from "./test-helpers.mjs";
import { startSquare } from "./e2e/square-standin.mjs";

async function setup(extra = {}) {
  const sq = await startSquare();
  sq.loyalty(false);
  const t = await startSite({ SQUARE_ACCESS_TOKEN: "tok", SQUARE_LOCATION_ID: "LOC", SQUARE_APPLICATION_ID: "sandbox-sq0idb-TESTAPP", SQUARE_API_BASE: sq.url, TAX_PERCENT: "8.875", GIFT_CARD_SALES: "on", GIFT_RATE_LIMIT_PER_MIN: "1000", ...extra });
  let n = 0;
  const key = () => "gift-key-" + String(++n).padStart(8, "0") + "-abcdef";
  const buy = (body = {}) => fetch(t.u + "/api/giftcard/buy", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ amountCents: 2500, name: "Sam Lee", phone: "7185550123", idempotencyKey: key(), paymentToken: "cnon:card-nonce-ok", ...body }) }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));
  const orderCalls = () => sq.calls.filter((c) => c.method === "POST" && c.url === "/v2/orders").length;
  return { sq, t, buy, key, orderCalls };
}
const waitFor = async (f, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = f(); if (v) return v; await new Promise((r) => setTimeout(r, 25)); } return f(); };

test("gift card sales are off unless switched on and the café takes payment in the app", async () => {
  const on = await setup(), off = await setup({ GIFT_CARD_SALES: undefined }), noPay = await setup({ PAY_ONLINE: "off" });
  try {
    const cfg = await (await fetch(on.t.u + "/api/config")).json();
    assert.deepEqual(cfg.giftCardSales, { amounts: [1000, 2500, 5000, 10000], min: 500, max: 20000 });
    assert.equal((await (await fetch(off.t.u + "/api/config")).json()).giftCardSales, undefined, "not switched on");
    assert.equal((await (await fetch(noPay.t.u + "/api/config")).json()).giftCardSales, undefined, "no payment in the app");
    assert.equal((await off.buy()).status, 404);
    assert.equal((await noPay.buy()).status, 404);
    assert.equal(off.orderCalls() + noPay.orderCalls(), 0, "nothing reached Square");
    const a = await on.t.login();
    assert.equal((await a.get("status")).json.giftSales, true);
  } finally { on.t.close(); off.t.close(); noPay.t.close(); }
});

test("a gift card purchase is checked before anything is sent to Square", async () => {
  const { t, buy, orderCalls } = await setup();
  try {
    for (const amountCents of [undefined, 0, 499, 20100, 2550, 25.5, "2500", -2500]) assert.equal((await buy({ amountCents })).status, 400, `amount ${amountCents}`);
    assert.equal((await buy({ name: "  " })).status, 400);
    assert.equal((await buy({ phone: "123" })).status, 400);
    assert.equal((await buy({ recipientEmail: "not an email" })).status, 400);
    assert.equal((await buy({ recipientEmail: "a@b" })).status, 400);
    assert.equal((await buy({ idempotencyKey: "short" })).status, 400);
    for (const paymentToken of [undefined, "", "short", "has spaces!!", 5]) { const r = await buy({ paymentToken }); assert.equal(r.status, 400); assert.equal(r.json.needsPayment, true); }
    assert.equal(orderCalls(), 0, "nothing reached Square");
  } finally { t.close(); }
});

test("a paid gift card is made and activated for that order, with no tax, and the café keeps a record without the card number", async () => {
  const { sq, t, buy } = await setup();
  try {
    const r = await buy({ amountCents: 5000, recipientName: "Ana" });
    assert.equal(r.status, 200);
    assert.equal(r.json.delivered, true);
    assert.match(r.json.gan, /^\d{16}$/);
    assert.equal(r.json.amountCents, 5000);
    const order = [...sq.orders.values()][0];
    assert.equal(order.line_items.length, 1);
    assert.equal(order.line_items[0].item_type, "GIFT_CARD");
    assert.equal(order.total_money.amount, 5000, "no tax on a gift card");
    assert.equal(order.fulfillments.length, 0, "nothing to pick up");
    assert.equal(sq.payments.size, 1);
    assert.equal([...sq.payments.values()][0].payment.amount_money.amount, 5000, "charged exactly the card's value");
    assert.equal(sq.giftActivities.length, 1);
    assert.equal(sq.giftActivities[0].line_item_uid, "LINE1", "activated for the order's gift card line");
    assert.equal([...sq.giftCards.values()][0].state, "ACTIVE");
    // the card number works with the balance check
    const bal = await (await fetch(t.u + "/api/giftcard/balance", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ gan: r.json.gan }) })).json();
    assert.deepEqual([bal.state, bal.balanceCents], ["ACTIVE", 5000]);
    // the record
    const a = await t.login(), list = (await a.get("giftsales")).json;
    assert.equal(list.count, 1);
    assert.equal(list.attention, 0);
    assert.equal(list.items[0].status, "delivered");
    assert.equal(list.items[0].gan4, r.json.gan.slice(-4));
    assert.ok(!JSON.stringify(list).includes(r.json.gan), "the full card number is not kept");
    assert.equal((await fetch(t.u + "/admin/api/giftsales")).status, 401, "only signed-in staff see the list");
  } finally { t.close(); }
});

test("trying again with the same request never makes a second card or a second charge", async () => {
  const { sq, t, buy, key } = await setup();
  try {
    const k = key();
    const one = await buy({ idempotencyKey: k }), two = await buy({ idempotencyKey: k });
    assert.equal(one.json.gan, two.json.gan);
    assert.equal(sq.giftCards.size, 1);
    assert.equal(sq.giftActivities.length, 1);
    assert.equal(sq.payments.size, 1);
    assert.equal([...sq.orders.values()].length, 1);
    const a = await t.login();
    assert.equal((await a.get("giftsales")).json.count, 1, "one sale on record");
  } finally { t.close(); }
});

test("a declined card makes no gift card, cancels the order and says why in plain words", async () => {
  const { sq, t, buy } = await setup();
  try {
    const r = await buy({ paymentToken: "cnon:card-nonce-declined" });
    assert.equal(r.status, 402);
    assert.match(r.json.error, /declined/i);
    assert.equal(r.json.newKey, true);
    assert.equal([...sq.orders.values()][0].state, "CANCELED");
    assert.equal(sq.giftCards.size, 0);
    const a = await t.login();
    assert.equal((await a.get("giftsales")).json.count, 0);
    // a no-answer from Square: nothing is canceled or made; trying again is safe
    const net = await buy({ paymentToken: "cnon:card-nonce-network" });
    assert.equal(net.status, 502);
    assert.equal(sq.giftCards.size, 0);
  } finally { t.close(); }
});

test("when the customer paid but the card could not be finished, they are told it is paid, the café is alerted, and trying again finishes it", async () => {
  const { sq, t, buy, key } = await setup();
  try {
    sq.failGiftCard("create");
    const k = key();
    const r = await buy({ idempotencyKey: k });
    assert.equal(r.status, 200, "the customer is never told it failed: they were charged");
    assert.deepEqual([r.json.paid, r.json.delivered], [true, false]);
    assert.equal(r.json.gan, undefined);
    const alert = await waitFor(() => t.hooks.find((h) => h.url === "/hook" && /needs attention/.test(h.body.text)));
    assert.ok(alert, "the café was told");
    assert.match(alert.body.text, /Sam Lee/);
    assert.match(alert.body.text, /\$25\.00/);
    assert.doesNotMatch(JSON.stringify(t.hooks.map((h) => h.body)), /cnon:card-nonce-ok/, "never the payment token");
    const mail = await waitFor(() => t.hooks.find((h) => h.url === "/email"));
    assert.match(mail.body.subject, /needs attention/i);
    const a = await t.login();
    let list = (await a.get("giftsales")).json;
    assert.deepEqual([list.count, list.attention], [1, 1]);
    assert.equal(list.items[0].status, "needs_attention");
    // Square is back: the same request finishes the card, with no second charge
    sq.failGiftCard(null);
    const again = await buy({ idempotencyKey: k });
    assert.equal(again.json.delivered, true);
    assert.match(again.json.gan, /^\d{16}$/);
    assert.equal(sq.payments.size, 1);
    assert.equal(sq.giftCards.size, 1);
    list = (await a.get("giftsales")).json;
    assert.deepEqual([list.count, list.attention], [1, 0], "the same sale, now finished");
    // activation failing after the card was made is handled the same way
    sq.failGiftCard("activate");
    const act = await buy();
    assert.deepEqual([act.status, act.json.delivered], [200, false]);
  } finally { t.close(); }
});

test("the person the card is for gets an email with the number, and what the buyer typed is escaped", async () => {
  const { t, buy } = await setup();
  try {
    const r = await buy({ recipientName: "Ana", recipientEmail: "Ana@Example.com", message: "Happy day <b>friend</b>!" });
    assert.equal(r.json.emailed, true);
    const mail = await waitFor(() => t.hooks.find((h) => h.url === "/email" && h.body.to[0] === "ana@example.com"));
    assert.ok(mail, "an email to the recipient");
    assert.match(mail.body.subject, /Sam Lee sent you a Maruf Cafe gift card/);
    assert.ok(mail.body.text.includes(r.json.gan.replace(/(.{4})/g, "$1 ").trim()), "the card number, in groups of four");
    assert.match(mail.body.text, /\$25\.00/);
    assert.ok(!mail.body.html.includes("<b>friend</b>"), "the buyer's words cannot add markup");
    assert.match(mail.body.html, /&lt;b&gt;friend&lt;\/b&gt;/);
    assert.ok(!/Authorization/i.test(JSON.stringify(mail.body)));
    const none = await buy();
    assert.equal(none.json.emailed, false, "no email address: nothing sent");
  } finally { t.close(); }
});

test("gift card purchases are rate limited", async () => {
  const { t, buy } = await setup({ GIFT_RATE_LIMIT_PER_MIN: undefined });
  try {
    const codes = [];
    for (let i = 0; i < 8; i++) codes.push((await buy({ amountCents: 100 })).status);   // too small to ever reach Square
    assert.equal(codes.filter((c) => c === 400).length, 6);
    assert.deepEqual(codes.slice(6), [429, 429]);
  } finally { t.close(); }
});
