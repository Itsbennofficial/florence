"use strict";

const { config } = require("../server/config");
const { format } = require("../server/money");

/**
 * Email bodies.
 *
 * Nothing here shares the site's stylesheets and that is deliberate. Mail
 * clients strip <style> blocks, ignore custom fonts and several still lay out
 * with tables — so these are built with inline styles and a table skeleton,
 * and every message has a real plain-text alternative rather than a
 * "view this in a browser" stub. The look follows the site's rules as far as
 * email allows: square corners, hairline rules, no colour but the photographs.
 */

const FONT = "Helvetica, Arial, sans-serif";
const INK = "#111111";
const MUTED = "#666666";
const LINE = "#dddddd";

function esc(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function shell({ preheader, heading, body }) {
  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${esc(heading)}</title></head>
<body style="margin:0;padding:0;background:#f5f5f5;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f5f5;">
<tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"
       style="max-width:560px;background:#ffffff;font-family:${FONT};color:${INK};">
  <tr><td style="background:${INK};padding:20px 24px;text-align:center;">
    <span style="color:#ffffff;font-size:20px;letter-spacing:0.08em;text-transform:uppercase;">
      ${esc(config.brand.name)}
    </span>
  </td></tr>
  <tr><td style="padding:32px 24px;">
    <h1 style="margin:0 0 20px;font-size:24px;line-height:1.2;letter-spacing:0.02em;
               text-transform:uppercase;font-weight:600;">${esc(heading)}</h1>
    ${body}
  </td></tr>
  <tr><td style="padding:20px 24px;border-top:1px solid ${LINE};font-size:13px;color:${MUTED};">
    ${esc(config.brand.legalName)} &middot; Nairobi, Kenya<br>
    Questions? Reply to this email or write to
    <a href="mailto:${esc(config.brand.email)}" style="color:${INK};">${esc(config.brand.email)}</a>.
  </td></tr>
</table>
</td></tr></table>
</body></html>`;
}

function rule() {
  return `<hr style="border:0;border-top:1px solid ${LINE};margin:24px 0;">`;
}

function pairs(rows) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"
                 style="font-size:14px;line-height:1.5;">
    ${rows.filter(([, v]) => v !== null && v !== undefined && v !== "").map(([k, v]) => `
      <tr>
        <td style="padding:2px 12px 2px 0;color:${MUTED};white-space:nowrap;vertical-align:top;">${esc(k)}</td>
        <td style="padding:2px 0;vertical-align:top;">${esc(v).replace(/\n/g, "<br>")}</td>
      </tr>`).join("")}
  </table>`;
}

/* --- Order confirmation --------------------------------------------------- */

const GROUP_HEADINGS = {
  delivery: "Courier delivery",
  post: "In the post",
  email: "eCard by email",
  booking: "Your booking",
};

function orderConfirmation({ order, orderUrl }) {
  const c = order.currency;

  const items = order.items.map((i) => `
    <tr>
      <td style="padding:8px 0;border-bottom:1px solid ${LINE};font-size:14px;">
        <strong style="font-weight:600;">${esc(i.title)}</strong><br>
        <span style="color:${MUTED};">${esc(i.variant_label)} &times; ${i.qty}</span>
      </td>
      <td style="padding:8px 0;border-bottom:1px solid ${LINE};font-size:14px;
                 text-align:right;white-space:nowrap;vertical-align:top;">
        ${esc(format(i.line_minor, c))}
      </td>
    </tr>`).join("");

  const groups = Object.entries(order.fulfilment).map(([kind, f]) => `
    <h2 style="margin:24px 0 8px;font-size:15px;letter-spacing:0.05em;text-transform:uppercase;">
      ${esc(GROUP_HEADINGS[kind] || f.label || kind)}
    </h2>
    ${pairs([
      ["Option", f.option ? f.option.label : ""],
      ["For", f.recipient_name],
      ["Phone", f.recipient_phone],
      ["Email", f.recipient_email],
      ["Address", [f.address, f.area, f.landmark].filter(Boolean).join(", ")
        || [f.line1, f.line2, f.city, f.postcode, f.country].filter(Boolean).join(", ")],
      ["Date", f.date],
      ["Nights", f.nights],
      ["Card message", f.card_message],
    ])}`).join("");

  const settle = order.settle_currency !== c
    ? `<p style="margin:8px 0 0;font-size:13px;color:${MUTED};">
         Charged in ${esc(order.settle_currency)}:
         ${esc(format(order.settle_total_minor, order.settle_currency))}.
       </p>`
    : "";

  const html = shell({
    preheader: `Order ${order.public_id} is confirmed.`,
    heading: "Thank you",
    body: `
      <p style="margin:0 0 20px;font-size:15px;line-height:1.6;">
        We have your order and payment. Here's everything on it — keep this email,
        the link below is how you check on it later.
      </p>
      ${pairs([["Order number", order.public_id], ["Placed", String(order.created_at).slice(0, 16)]])}
      ${rule()}
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${items}</table>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"
             style="margin-top:12px;font-size:14px;">
        <tr><td style="color:${MUTED};padding:2px 0;">Subtotal</td>
            <td style="text-align:right;padding:2px 0;">${esc(format(order.subtotal_minor, c))}</td></tr>
        <tr><td style="color:${MUTED};padding:2px 0;">Shipping</td>
            <td style="text-align:right;padding:2px 0;">${esc(format(order.shipping_minor, c))}</td></tr>
        <tr><td style="padding:10px 0 0;font-size:18px;font-weight:600;">Total</td>
            <td style="padding:10px 0 0;font-size:18px;font-weight:600;text-align:right;">
              ${esc(format(order.total_minor, c))}</td></tr>
      </table>
      ${settle}
      ${groups}
      ${rule()}
      <a href="${esc(orderUrl)}"
         style="display:inline-block;background:${INK};color:#ffffff;text-decoration:none;
                padding:14px 24px;font-size:14px;letter-spacing:0.06em;text-transform:uppercase;">
        View your order
      </a>`,
  });

  const lines = [
    `Thank you — order ${order.public_id} is confirmed.`,
    "",
    ...order.items.map((i) => `  ${i.title} — ${i.variant_label} x${i.qty}  ${format(i.line_minor, c)}`),
    "",
    `  Subtotal  ${format(order.subtotal_minor, c)}`,
    `  Shipping  ${format(order.shipping_minor, c)}`,
    `  Total     ${format(order.total_minor, c)}`,
  ];
  if (order.settle_currency !== c) {
    lines.push(`  Charged in ${order.settle_currency}: ${format(order.settle_total_minor, order.settle_currency)}`);
  }
  for (const [kind, f] of Object.entries(order.fulfilment)) {
    lines.push("", (GROUP_HEADINGS[kind] || kind).toUpperCase());
    for (const [k, v] of [
      ["Option", f.option ? f.option.label : ""],
      ["For", f.recipient_name],
      ["Phone", f.recipient_phone],
      ["Email", f.recipient_email],
      ["Address", [f.address, f.area, f.landmark].filter(Boolean).join(", ")
        || [f.line1, f.line2, f.city, f.postcode, f.country].filter(Boolean).join(", ")],
      ["Date", f.date],
      ["Card message", f.card_message],
    ]) {
      if (v) lines.push(`  ${k}: ${String(v).replace(/\n/g, " / ")}`);
    }
  }
  lines.push("", `View your order: ${orderUrl}`, "", `${config.brand.legalName}, Nairobi, Kenya`);

  return { subject: `Your Florence order ${order.public_id}`, html, text: lines.join("\n") };
}

/* --- eCard ---------------------------------------------------------------- */

/**
 * The eCard itself. The card image is attached *and* referenced by Content-ID,
 * so it shows inline where the client allows it and is still openable where
 * images are blocked — which is the default in most inboxes.
 */
function ecard({ senderName, recipientName, message, cid, orderPublicId }) {
  const html = shell({
    preheader: `${senderName} sent you a card.`,
    heading: `A card for ${recipientName}`,
    body: `
      <p style="margin:0 0 20px;font-size:15px;line-height:1.6;">
        ${esc(senderName)} sent you this.
      </p>
      <img src="cid:${esc(cid)}" alt="Your card" width="480"
           style="display:block;width:100%;max-width:480px;height:auto;border:1px solid ${LINE};">
      ${message ? `<p style="margin:20px 0 0;font-size:15px;line-height:1.6;">
          ${esc(message).replace(/\n/g, "<br>")}
        </p>` : ""}
      <p style="margin:24px 0 0;font-size:13px;color:${MUTED};">
        The card is attached as an image, so you can save or print it.
      </p>`,
  });

  const text = [
    `${senderName} sent you a card.`,
    "",
    message || "",
    "",
    "The card is attached to this email as an image.",
    "",
    `Sent with ${config.brand.name} — ${orderPublicId}`,
  ].join("\n");

  return { subject: `${senderName} sent you a card`, html, text };
}

/* --- Sign-in -------------------------------------------------------------- */

function signIn({ url, minutes }) {
  const html = shell({
    preheader: "Your Florence sign-in link.",
    heading: "Sign in",
    body: `
      <p style="margin:0 0 20px;font-size:15px;line-height:1.6;">
        Use the button below to sign in. It works once and expires in
        ${minutes} minutes.
      </p>
      <a href="${esc(url)}"
         style="display:inline-block;background:${INK};color:#ffffff;text-decoration:none;
                padding:14px 24px;font-size:14px;letter-spacing:0.06em;text-transform:uppercase;">
        Sign in
      </a>
      <p style="margin:24px 0 0;font-size:13px;color:${MUTED};">
        If you didn't ask for this, ignore it — nothing happens until the link is used.
      </p>`,
  });

  const text = [
    "Sign in to Florence:",
    "",
    url,
    "",
    `This link works once and expires in ${minutes} minutes.`,
    "If you didn't ask for it, ignore this email.",
  ].join("\n");

  return { subject: "Your Florence sign-in link", html, text };
}

/* --- Occasion reminder ---------------------------------------------------- */

function reminder({ name, occasion, date, days, url }) {
  const when = days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
  const html = shell({
    preheader: `${occasion} for ${name} is ${when}.`,
    heading: "A date coming up",
    body: `
      <p style="margin:0 0 20px;font-size:15px;line-height:1.6;">
        ${esc(occasion)} for <strong>${esc(name)}</strong> is ${when} (${esc(date)}).
        Plenty of time to send something.
      </p>
      <a href="${esc(url)}"
         style="display:inline-block;background:${INK};color:#ffffff;text-decoration:none;
                padding:14px 24px;font-size:14px;letter-spacing:0.06em;text-transform:uppercase;">
        Find something
      </a>
      <p style="margin:24px 0 0;font-size:13px;color:${MUTED};">
        You set this reminder in your Florence account. You can change or remove it there.
      </p>`,
  });

  const text = [
    `${occasion} for ${name} is ${when} (${date}).`,
    "",
    url,
    "",
    "You set this reminder in your Florence account.",
  ].join("\n");

  return { subject: `${occasion} for ${name} is ${when}`, html, text };
}

/* --- Newsletter welcome --------------------------------------------------- */

function newsletterWelcome({ shopUrl, unsubscribeUrl }) {
  const html = shell({
    preheader: "You're on the Florence list.",
    heading: "Welcome to the list",
    body: `
      <p style="margin:0 0 16px;font-size:15px;line-height:1.6;">
        Thank you for joining. You'll be the first to hear about new drops,
        seasonal editions and offers, straight from our Nairobi studio.
      </p>
      <p style="margin:0 0 20px;font-size:15px;line-height:1.6;">
        Same-day delivery across Nairobi when you order before 5pm.
      </p>
      <a href="${esc(shopUrl)}"
         style="display:inline-block;background:${INK};color:#ffffff;text-decoration:none;
                padding:14px 24px;font-size:14px;letter-spacing:0.06em;text-transform:uppercase;">
        Shop Florence
      </a>
      <p style="margin:24px 0 0;font-size:13px;color:${MUTED};">
        You're getting this because this address was signed up at 7lorence.com.
        Not you, or changed your mind?
        <a href="${esc(unsubscribeUrl)}" style="color:${MUTED};">Unsubscribe</a>.
      </p>`,
  });

  const text = [
    "Welcome to the Florence list.",
    "",
    "Thank you for joining. You'll be the first to hear about new drops,",
    "seasonal editions and offers, straight from our Nairobi studio.",
    "",
    "Same-day delivery across Nairobi when you order before 5pm.",
    "",
    `Shop: ${shopUrl}`,
    "",
    "You're getting this because this address was signed up at 7lorence.com.",
    `Unsubscribe: ${unsubscribeUrl}`,
  ].join("\n");

  return { subject: "Welcome to the Florence list", html, text };
}

module.exports = { orderConfirmation, ecard, signIn, reminder, newsletterWelcome };
