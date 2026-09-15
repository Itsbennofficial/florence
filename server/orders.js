"use strict";

const crypto = require("node:crypto");

const { db, tx } = require("./db");
const money = require("./money");
const shipping = require("./shipping");
const designs = require("./card/designs");

/**
 * Orders.
 *
 * An order is a *snapshot*, not a view over the catalogue. Titles, prices and
 * fees are copied into it at the moment it is placed, because a product can be
 * renamed, repriced or retired and the order must still say what was bought and
 * what was charged. Nothing in here joins back to `products` to render.
 */

/* --- Identifiers ---------------------------------------------------------- */

// Unambiguous alphabet: no O/0, no I/1. These get read aloud on the phone.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function publicId() {
  const n = crypto.randomBytes(6);
  let out = "";
  for (const b of n) out += ALPHABET[b % ALPHABET.length];
  return `FLR-${out}`;
}

/**
 * The tracking link is public_id + token. The id alone is guessable enough to
 * quote in an email; the token is what makes the link private.
 */
function newToken() {
  return crypto.randomBytes(16).toString("hex");
}

/* --- Creation ------------------------------------------------------------- */

const insertOrder = db.prepare(`
  INSERT INTO orders (
    public_id, token, status, payment_state,
    currency, subtotal_minor, shipping_minor, total_minor,
    settle_currency, settle_total_minor, settle_rate,
    customer_name, customer_email, customer_phone,
    fulfilment, notes, account_id
  ) VALUES (?, ?, 'pending', 'unpaid', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

const insertItem = db.prepare(`
  INSERT INTO order_items (
    order_id, variant_id, design_id, product_slug, title, variant_label,
    kind, group_kind, qty, unit_minor, line_minor, image
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

/**
 * Turn a priced cart into an order.
 *
 * The quote is recomputed by the caller immediately before this runs and passed
 * in, so the amounts written are the amounts that were on screen. Everything
 * below happens in one transaction: an order with items but no total or a cart
 * emptied against an order that was never written, are both worse than a failed
 * checkout.
 */
function createFromCart({ cart, summary, quote, values, notes = "", accountId = null }) {
  if (!quote.payable) throw new Error("cart is not payable");
  if (quote.settlement.amount_minor === null) {
    throw new Error(`no rate to settle ${quote.currency} in ${quote.settlement.currency}`);
  }

  const id = publicId();
  const token = newToken();

  return tx(() => {
    const res = insertOrder.run(
      id, token,
      quote.currency, quote.subtotal_minor, quote.shipping_minor, quote.total_minor,
      quote.settlement.currency, quote.settlement.amount_minor, quote.settlement.rate,
      values.customer.name, values.customer.email, values.customer.phone,
      JSON.stringify(buildFulfilment(quote, values)),
      String(notes || "").slice(0, 1000),
      accountId
    );
    const orderId = Number(res.lastInsertRowid);

    for (const line of summary.lines) {
      insertItem.run(
        orderId, line.variant_id, line.design_id,
        line.slug, line.title, line.variant_label,
        line.kind, shipping.groupFor(line),
        line.qty, line.unit_minor, line.line_minor,
        firstImage(line.srcset)
      );
      // A design that is now on an order must stop being an editable draft:
      // the customer has approved it and it is about to be printed.
      if (line.design_id) designs.markSubmitted({ id: line.design_id });
    }

    // The cart is linked to the order rather than emptied, so an abandoned
    // payment still leaves the customer a basket to go back to. cart.find()
    // stops returning it once that order is paid.
    db.prepare("UPDATE carts SET order_id = ?, updated_at = datetime('now') WHERE id = ?")
      .run(orderId, cart.id);

    return { id: orderId, public_id: id, token };
  });
}

/**
 * The per-group fulfilment record, with the fee and the chosen option folded
 * in. Written as JSON because a new group kind should not need a migration —
 * and because none of it is ever queried across orders.
 */
function buildFulfilment(quote, values) {
  const out = {};
  for (const g of quote.groups) {
    out[g.kind] = {
      label: g.label,
      fee_minor: g.fee || 0,
      option: g.choice
        ? { code: g.choice.code, label: g.choice.label, days: g.choice.days_label || "" }
        : null,
      ...values.fulfilment[g.kind],
    };
  }
  return out;
}

function firstImage(srcset) {
  try {
    const list = JSON.parse(srcset || "[]");
    return Array.isArray(list) && list.length ? String(list[list.length - 1].src || "") : "";
  } catch {
    return "";
  }
}

/* --- Reading -------------------------------------------------------------- */

const byPublicId = db.prepare("SELECT * FROM orders WHERE public_id = ?");
const byId = db.prepare("SELECT * FROM orders WHERE id = ?");
const itemsFor = db.prepare("SELECT * FROM order_items WHERE order_id = ? ORDER BY id");

function hydrate(row) {
  if (!row) return null;
  let fulfilment = {};
  try {
    fulfilment = JSON.parse(row.fulfilment) || {};
  } catch {
    fulfilment = {};
  }
  return { ...row, fulfilment, items: itemsFor.all(row.id) };
}

function load(id) {
  return hydrate(byId.get(id));
}

/**
 * Look up an order for a customer. Both halves of the link must match and the
 * token is compared in constant time so a wrong token cannot be narrowed down
 * by timing.
 */
function loadPublic(publicIdValue, token) {
  const row = byPublicId.get(String(publicIdValue || "").toUpperCase());
  if (!row) return null;
  const a = Buffer.from(row.token);
  const b = Buffer.from(String(token || ""));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return hydrate(row);
}

/** The order a cart was turned into, if it was. */
function forCart(cartId) {
  if (!cartId) return null;
  const row = db.prepare("SELECT order_id FROM carts WHERE id = ?").get(cartId);
  return row?.order_id ? load(row.order_id) : null;
}

/* --- Payments ------------------------------------------------------------- */

const insertPayment = db.prepare(`
  INSERT INTO payments (order_id, provider, reference, status, amount_minor, currency, authorization)
  VALUES (?, ?, ?, 'pending', ?, ?, ?)
  ON CONFLICT(reference) DO NOTHING`);

const paymentByRef = db.prepare("SELECT * FROM payments WHERE reference = ?");

function recordAttempt(order, { provider, reference, accessCode = "", redirectUrl = "" }) {
  // What the on-site payment page needs to open the popup again on a reload,
  // and the hosted page as a fallback if the popup cannot open.
  const auth = accessCode ? JSON.stringify({ access_code: accessCode, url: redirectUrl }) : "";
  insertPayment.run(order.id, provider, reference, order.settle_total_minor, order.settle_currency, auth);
  db.prepare(
    "UPDATE orders SET payment_state = 'authorizing', updated_at = datetime('now') WHERE id = ? AND payment_state = 'unpaid'"
  ).run(order.id);
  return paymentByRef.get(reference);
}

function logEvent({ orderId = null, provider, reference = "", event, status = "", amount = null, currency = "", payload = "" }) {
  db.prepare(`
    INSERT INTO payment_events (order_id, provider, reference, event, status, amount_minor, currency, payload)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(orderId, provider, reference, event, status, amount, currency, String(payload).slice(0, 8000));
}

/**
 * Settle a payment against its order.
 *
 * This is the only path that marks an order paid and it is deliberately
 * strict:
 *
 *   - the reference must name a payment we started, so an event for an unknown
 *     charge cannot invent an order;
 *   - the amount and currency must match what we asked for, so a charge for a
 *     different sum cannot mark a full order paid;
 *   - it is idempotent, because gateways retry webhooks and a replay must not
 *     produce a second paid transition.
 */
function settle({ reference, paid, status, amount_minor, currency, authorization = "" }) {
  const payment = paymentByRef.get(reference);
  if (!payment) return { ok: false, reason: "unknown_reference" };

  const order = load(payment.order_id);
  if (!order) return { ok: false, reason: "unknown_order" };

  if (order.payment_state === "paid" && paid) {
    return { ok: true, order, payment, already: true };
  }

  if (paid) {
    const wantCurrency = money.normalize(payment.currency);
    if (money.normalize(currency) !== wantCurrency) {
      return { ok: false, reason: "currency_mismatch", order };
    }
    if (Number(amount_minor) !== Number(payment.amount_minor)) {
      return { ok: false, reason: "amount_mismatch", order };
    }
  }

  tx(() => {
    db.prepare(
      "UPDATE payments SET status = ?, authorization = ?, updated_at = datetime('now') WHERE id = ?"
    ).run(paid ? "success" : status || "failed", authorization, payment.id);

    if (paid) {
      db.prepare(`
        UPDATE orders SET status = 'paid', payment_state = 'paid',
                          paid_at = datetime('now'), updated_at = datetime('now')
        WHERE id = ?`).run(order.id);
    } else {
      db.prepare(`
        UPDATE orders SET payment_state = 'failed', updated_at = datetime('now')
        WHERE id = ? AND payment_state != 'paid'`).run(order.id);
    }
  });

  return { ok: true, order: load(order.id), payment: paymentByRef.get(reference), already: false };
}

module.exports = {
  createFromCart, load, loadPublic, forCart,
  recordAttempt, logEvent, settle, paymentByRef,
  publicId,
};
