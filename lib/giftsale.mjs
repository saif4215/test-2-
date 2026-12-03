// Selling a gift card in the app: the email that carries a card number to the person it is for, and the alert to the café when a card could not be finished after the customer paid.
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const dollars = (cents) => "$" + (cents / 100).toFixed(2);
/** 7783 3200 0123 4567: the number in groups of four, to read out or type. */
export const groupedNumber = (gan) => String(gan || "").replace(/\s+/g, "").replace(/(.{4})/g, "$1 ").trim();

/** The email to the person the gift card is for. Only what the buyer chose to say, and the card number. */
export function giftEmail({ cafeName, buyerName, recipientName, amountCents, gan, message, address }) {
  const to = recipientName ? "Hi " + recipientName + "," : "Hi,";
  const note = message ? "\"" + message + "\"" : "";
  const where = "Show this number at " + cafeName + (address ? " (" + address + ")" : "") + " to use it.";
  const text = [to, "", buyerName + " sent you a " + cafeName + " gift card worth " + dollars(amountCents) + ".", note, "", "Card number: " + groupedNumber(gan), "", where].filter((l, i, a) => l !== "" || a[i - 1] !== "").join("\n");
  const html = "<div style=\"font:16px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1B1511\"><p>" + esc(to) + "</p><p>" + esc(buyerName) + " sent you a " + esc(cafeName) + " gift card worth <b>" + dollars(amountCents) + "</b>.</p>"
    + (note ? "<p style=\"padding:12px 16px;background:#F7ECD1;border-radius:12px\">" + esc(note) + "</p>" : "")
    + "<p style=\"margin:20px 0 4px;color:#675E55\">Card number</p><p style=\"font-size:28px;letter-spacing:2px;font-weight:800;margin:0\">" + esc(groupedNumber(gan)) + "</p><p style=\"color:#675E55\">" + esc(where) + "</p></div>";
  return { subject: (buyerName + " sent you a " + cafeName + " gift card").slice(0, 200), text, html };
}

/** Send that email through Resend. Returns true when it went out; never throws (the sale does not depend on it). */
export async function sendGiftEmail(env, to, mail) {
  if (!env.RESEND_API_KEY || !to) return false;
  try {
    const r = await fetch(env.RESEND_API_BASE || "https://api.resend.com/emails", {
      method: "POST", signal: AbortSignal.timeout(10000), headers: { Authorization: "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ from: env.NOTIFY_FROM || "Maruf Cafe <onboarding@resend.dev>", to: [to], subject: mail.subject, html: mail.html, text: mail.text }),
    });
    return r.ok;
  } catch { return false; }
}

/** The alert for the café when a customer was charged but the card could not be finished. It has what the owner needs to fix it in Square. */
export function attentionRecord({ id, at, amountCents, name, phone, orderId, why }) {
  return {
    id, type: "giftcard", receivedAt: at,
    title: "Gift card sale needs attention: " + dollars(amountCents) + " paid, card not finished",
    fields: { problem: "The customer paid " + dollars(amountCents) + " but the gift card could not be created in Square (" + why + ").", customer: name, phone, squareOrder: orderId, whatToDo: "In your Square Dashboard, find this order and create and activate the gift card by hand, or refund the payment. The customer was told to expect a call." },
  };
}
