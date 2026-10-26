"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const { db } = require("./db");
const { config } = require("./config");
const queue = require("./queue");
const orders = require("./orders");
const designs = require("./card/designs");
const video = require("./card/video");
const raster = require("./card/raster");
const q = require("./queries");
const cardModel = require("./card/model");
const accounts = require("./accounts");
const email = require("./providers/email");
const mail = require("../templates/mail");

/**
 * What the queue actually does.
 *
 * Three kinds of work, all of them things that must not happen while a
 * customer waits: sending mail, rendering a print PDF through Chrome, and
 * delivering an eCard on the morning the sender chose.
 *
 * Every handler here is written to be safe to run twice. The queue's dedupe
 * key already prevents a second enqueue, but a job that fails after its side
 * effect and is retried would otherwise duplicate it — so the print handler
 * checks for an existing file and the eCard handler checks its own marker.
 */

const PRINT_DIR = path.join(config.dataDir, "print");

function siteOrigin() {
  return process.env.SITE_ORIGIN || `http://localhost:${config.port}`;
}

function orderUrl(order) {
  return `${siteOrigin()}/order/${order.public_id}/${order.token}`;
}

/* --- email ---------------------------------------------------------------- */

/**
 * Payload: { to, subject, text, html, attachments: [{filename, type, b64, cid, inline}] }
 *
 * Attachments travel base64-encoded inside the payload rather than as a path,
 * so a job is self-contained: re-running one that was queued days ago cannot
 * depend on a temp file that has since been swept.
 */
queue.register("email", async (payload) => {
  const attachments = (payload.attachments || []).map((a) => ({
    filename: a.filename,
    type: a.type,
    cid: a.cid,
    inline: a.inline,
    content: Buffer.from(a.b64, "base64"),
  }));

  const result = await email.send({
    to: payload.to,
    subject: payload.subject,
    text: payload.text,
    html: payload.html,
    attachments,
    replyTo: payload.replyTo || null,
    headers: payload.headers || {},
    // Scoped to this site: the local copy and the live site share one Resend
    // account and both count orders and subscribers from 1, so a bare
    // "newsletter-welcome:1:1" from one blocked the other's for 24 hours.
    idempotencyKey: payload.idempotencyKey ? `${siteOrigin()}|${payload.idempotencyKey}` : null,
  });
  return { transport: result.transport, file: result.file || null, id: result.id || null };
});

/** Queue a message. `key` makes it idempotent; without one it will send again. */
function sendMail({ to, subject, text, html, attachments = [], replyTo = null, headers = {},
                   key = null, runAfter = null }) {
  return queue.enqueue("email", {
    to, subject, text, html, replyTo, headers,
    // The queue's own dedupe key, reused as the provider's, so a retry after
    // a timeout cannot deliver twice. Unkeyed mail gets one per message.
    idempotencyKey: key || crypto.randomBytes(12).toString("hex"),
    attachments: attachments.map((a) => ({
      filename: a.filename,
      type: a.type,
      cid: a.cid,
      inline: a.inline,
      b64: a.content.toString("base64"),
    })),
  }, { key, runAfter });
}

/* --- print ---------------------------------------------------------------- */

/**
 * Payload: { orderItemId }
 *
 * Renders the customer's own design document to a print PDF and keeps the
 * bytes. Kept rather than regenerated on demand, so the printer receives
 * exactly what was approved even after a font or stylesheet change — a
 * re-render months later is a different file and nobody would notice.
 */
queue.register("print", async ({ orderItemId }) => {
  const existing = db.prepare("SELECT * FROM print_files WHERE order_item_id = ?").get(orderItemId);
  if (existing) return { skipped: "already rendered", token: existing.token };

  const item = db.prepare("SELECT * FROM order_items WHERE id = ?").get(orderItemId);
  if (!item) throw new Error(`order item ${orderItemId} is gone`);
  if (!item.design_id) throw new Error(`order item ${orderItemId} has no design`);

  const design = db.prepare("SELECT * FROM card_designs WHERE id = ?").get(item.design_id);
  if (!design) throw new Error(`design ${item.design_id} is gone`);

  const doc = JSON.parse(design.doc);
  // Resolved with the design's own layout choices or its items would be
  // checked against a different set of zone ids than they were saved with.
  const template = q.cardTemplate(doc.template, cardModel.layoutChoices(doc));
  if (!template) throw new Error(`card template ${doc.template} is gone`);

  assertRenderable(doc, template, orderItemId);

  // The ordered trim, from the variant that was paid for. Without it the PDF
  // is the template's own size — every Large and Giant card would print as a
  // Standard one. A variant with no trim (an old order line, an eCard) falls
  // back to the template's size, which is what it always got.
  const variant = item.variant_id
    ? db.prepare("SELECT width_mm, height_mm FROM variants WHERE id = ?").get(item.variant_id)
    : null;
  const target = variant && variant.width_mm && variant.height_mm
    ? { width_mm: variant.width_mm, height_mm: variant.height_mm }
    : null;

  const clip = video.forDesign(design.id);
  // A clip still transcoding is not a reason to hold the print: the QR was
  // minted at upload and points at a page that will play it when it is done.
  const pdf = await raster.toPdf(template, doc, {
    uploads: designs.uploadsForDoc(doc),
    target,
    video: video.renderInfo(clip),
  });

  fs.mkdirSync(PRINT_DIR, { recursive: true });
  const token = crypto.randomBytes(16).toString("hex");
  const filename = `${item.product_slug}-${orderItemId}.pdf`;
  fs.writeFileSync(path.join(PRINT_DIR, `${token}.pdf`), pdf);

  db.prepare(`
    INSERT INTO print_files (order_item_id, design_id, token, filename, bytes, width_mm, height_mm)
    VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(orderItemId, item.design_id, token, filename, pdf.length,
        target ? target.width_mm : template.width_mm,
        target ? target.height_mm : template.height_mm);

  return { token, bytes: pdf.length };
});

function printPath(token) {
  // Tokens are hex from crypto.randomBytes, but this path is built from a
  // database value and joined onto a directory, so it is checked anyway.
  if (!/^[a-f0-9]{32}$/.test(String(token))) throw new Error("bad print token");
  return path.join(PRINT_DIR, `${token}.pdf`);
}

function printFileFor(orderItemId) {
  return db.prepare("SELECT * FROM print_files WHERE order_item_id = ?").get(orderItemId) || null;
}

/* --- video ---------------------------------------------------------------- */

// Transcoding a minute of phone video takes tens of seconds; it happens here
// rather than in the upload request. Two attempts only: a file ffmpeg cannot
// read the first time will not read the second and the customer is told.
queue.register("video", async ({ videoId }) => video.transcode(videoId));

/* --- ecard ---------------------------------------------------------------- */

/**
 * Payload: { orderItemId }
 *
 * Renders the design to a PNG and hands it to the mail queue. Split in two on
 * purpose: rendering and sending fail for entirely different reasons and a
 * bounced SMTP connection should not re-run Chrome.
 */
queue.register("ecard", async ({ orderItemId }) => {
  const item = db.prepare("SELECT * FROM order_items WHERE id = ?").get(orderItemId);
  if (!item) throw new Error(`order item ${orderItemId} is gone`);

  const order = orders.load(item.order_id);
  if (!order) throw new Error(`order for item ${orderItemId} is gone`);
  if (order.status !== "paid") return { skipped: `order is ${order.status}` };

  const block = order.fulfilment.email || {};
  if (!block.recipient_email) throw new Error("no recipient email on the order");

  const design = item.design_id
    ? db.prepare("SELECT * FROM card_designs WHERE id = ?").get(item.design_id)
    : null;
  if (!design) throw new Error(`eCard item ${orderItemId} has no design`);

  const doc = JSON.parse(design.doc);
  // Resolved with the design's own layout choices or its items would be
  // checked against a different set of zone ids than they were saved with.
  const template = q.cardTemplate(doc.template, cardModel.layoutChoices(doc));
  if (!template) throw new Error(`card template ${doc.template} is gone`);

  assertRenderable(doc, template, orderItemId);

  // Only the front is sent: an eCard is one image in an inbox and the inside
  // pages of a folded card have no meaning without the fold.
  const png = await raster.toPng(template, doc, {
    uploads: designs.uploadsForDoc(doc),
    target: { width_mm: template.width_mm, height_mm: template.height_mm },
    pages: ["front"],
    dpr: 2,
  });

  const cid = `card-${orderItemId}@florence`;
  const body = mail.ecard({
    senderName: order.customer_name,
    recipientName: block.recipient_name || "you",
    message: block.message || "",
    cid,
    orderPublicId: order.public_id,
  });

  sendMail({
    to: block.recipient_email,
    subject: body.subject,
    text: body.text,
    html: body.html,
    replyTo: { name: order.customer_name, email: order.customer_email },
    attachments: [{
      filename: "card.png", type: "image/png", content: png, cid, inline: true,
    }],
    key: `ecard-mail:${orderItemId}`,
  });

  return { queued: true, bytes: png.length };
});

/* --- daily ---------------------------------------------------------------- */

/**
 * The once-a-day sweep: send the occasion reminders that are due, then clear
 * out expired sessions and spent sign-in links.
 *
 * It reschedules itself for tomorrow as its last act and the dedupe key is
 * the date — so a restart, a second boot or a manual run cannot produce two
 * sweeps for the same day and a day the service was down is simply skipped
 * rather than firing a week of reminders at once when it comes back.
 */
queue.register("daily", async () => {
  const due = accounts.dueReminders();
  let sent = 0;

  for (const r of due) {
    const body = mail.reminder({
      name: r.name,
      occasion: r.occasion,
      date: r.date,
      days: r.days,
      url: `${siteOrigin()}/collections`,
    });
    const queued = sendMail({
      to: r.email,
      subject: body.subject,
      text: body.text,
      html: body.html,
      key: `reminder:${r.id}:${r.year}`,
    });
    // Marked only once the mail is actually on the queue, so a failure here
    // leaves the reminder to be picked up by tomorrow's sweep rather than
    // silently consumed.
    if (queued.enqueued) {
      accounts.markReminderSent(r.id, r.year);
      sent++;
    }
  }

  const purged = accounts.purgeExpired();
  scheduleDaily();
  return { due: due.length, sent, ...purged };
});

/** Queue tomorrow's sweep for 06:00 EAT (03:00 UTC). */
function scheduleDaily(from = new Date()) {
  const next = new Date(from.getTime() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return queue.enqueue("daily", {}, { key: `daily:${next}`, runAfter: `${next} 03:00:00` });
}

/**
 * Make sure a sweep is pending. Called at boot: if the service was down when
 * one was due, today's is queued immediately and its own completion schedules
 * tomorrow's.
 */
function ensureDailyScheduled() {
  const today = new Date().toISOString().slice(0, 10);
  queue.enqueue("daily", {}, { key: `daily:${today}`, runAfter: `${today} 03:00:00` });
  scheduleDaily();
}

/**
 * Refuse to render a design whose zones no longer exist.
 *
 * The renderer draws a zone only when an item matches one, so an orphaned item
 * vanishes silently — and the customer receives a blank card. Failing here
 * puts the job in the admin's queue with its reason, where a person can see
 * it, which is the whole point of the queue holding failures as rows.
 */
function assertRenderable(doc, template, orderItemId) {
  const missing = cardModel.unresolvedZones(doc, template);
  if (!missing.length) return;
  throw new Error(
    `order item ${orderItemId}: the design refers to ${missing.length} ` +
    `zone(s) this template no longer has (${missing.map((m) => `${m.page}#${m.zone}`).join(", ")}). ` +
    `Rendering it would produce a blank card.`
  );
}

/* --- Scheduling off the back of an order ---------------------------------- */

/**
 * Everything that happens when an order is paid.
 *
 * Called from the settlement path, which a gateway may replay, so every job
 * here carries a dedupe key. Called for its side effects only — it must never
 * throw into the webhook, because a failed enqueue is not a reason to make
 * Paystack think we did not receive the event.
 */
function onOrderPaid(order) {
  try {
    const body = mail.orderConfirmation({ order, orderUrl: orderUrl(order) });
    sendMail({
      to: order.customer_email,
      subject: body.subject,
      text: body.text,
      html: body.html,
      key: `order-confirmation:${order.id}`,
    });

    for (const item of order.items) {
      if (item.group_kind === "post" && item.design_id) {
        queue.enqueue("print", { orderItemId: item.id }, { key: `print:${item.id}` });
      }
      if (item.group_kind === "email" && item.design_id) {
        queue.enqueue("ecard", { orderItemId: item.id }, {
          key: `ecard:${item.id}`,
          runAfter: sendDateFor(order),
        });
      }
    }
  } catch (err) {
    console.error(`[jobs] scheduling for order ${order.public_id} failed: ${err.stack || err.message}`);
  }
}

/**
 * When the eCard should go out.
 *
 * The customer picks a date and we send at 07:00 East Africa Time — 04:00
 * UTC, which is what the queue compares against. A date already past (or
 * today, after 07:00) sends on the next drain rather than waiting a year.
 */
function sendDateFor(order) {
  const date = order.fulfilment.email?.date;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ""))) return null;
  const at = `${date} 04:00:00`;
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  return at > now ? at : null;
}

module.exports = { sendMail, onOrderPaid, ensureDailyScheduled, scheduleDaily, printPath, printFileFor, orderUrl, siteOrigin, PRINT_DIR };
