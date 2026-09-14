"use strict";

const { db } = require("./db");

/**
 * Customer reviews, written on the site and shown only once approved.
 *
 * The form is public, so this is a spam target; nothing goes live until an
 * admin sets it to approved. Ratings are whole stars, 1 to 5.
 */

const STATUSES = ["pending", "approved", "hidden"];
const NAME_MAX = 60;
const LOCATION_MAX = 60;
const ORDERED_MAX = 80;
const BODY_MAX = 800;
const BODY_MIN = 12;

const insert = db.prepare(`
  INSERT INTO reviews (name, location, ordered, rating, body, email, order_id)
  VALUES (?, ?, ?, ?, ?, ?, ?)`);

const PAID = "status IN ('paid', 'fulfilled')";

/**
 * The paid order a review is written against, or null.
 *
 * A signed-in account may review any paid order it placed (the newest, or the
 * one whose number it quotes). Anyone else must quote an order number together
 * with the email the order was placed under. No order, no review: that is what
 * makes every review on the page a customer's.
 */
function orderFor({ accountId = null, email = "", orderRef = "" }) {
  const ref = String(orderRef || "").trim().toUpperCase();
  const addr = String(email || "").trim().toLowerCase();
  if (accountId) {
    const own = ref
      ? db.prepare(`SELECT id, public_id FROM orders WHERE account_id = ? AND public_id = ? AND ${PAID}`).get(accountId, ref)
      : db.prepare(`SELECT id, public_id FROM orders WHERE account_id = ? AND ${PAID}
                    AND id NOT IN (SELECT order_id FROM reviews WHERE order_id IS NOT NULL)
                    ORDER BY created_at DESC LIMIT 1`).get(accountId);
    if (own) return own;
  }
  if (ref && addr) {
    return db.prepare(`SELECT id, public_id FROM orders
                       WHERE public_id = ? AND lower(customer_email) = ? AND ${PAID}`).get(ref, addr) || null;
  }
  return null;
}

/** What was on the order, for the "ordered" line when the customer leaves it blank. */
function orderedLine(orderId) {
  const rows = db.prepare("SELECT title FROM order_items WHERE order_id = ? ORDER BY id LIMIT 3").all(orderId);
  return rows.map((r) => r.title).join(", ").slice(0, ORDERED_MAX);
}

function alreadyReviewed(orderId) {
  return Boolean(db.prepare("SELECT id FROM reviews WHERE order_id = ?").get(orderId));
}

function validate(values, { signedIn = false } = {}) {
  const errors = {};
  if (values.name.length < 2) errors.name = "Tell us your first name.";
  if (!(values.rating >= 1 && values.rating <= 5)) errors.rating = "Pick a star rating.";
  if (values.body.length < BODY_MIN) errors.body = "A sentence or two, please.";
  if (!signedIn) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(values.email)) {
      errors.email = "The email you ordered with.";
    }
    if (!/^FLR-[A-Z0-9]{6}$/.test(String(values.order || "").toUpperCase())) {
      errors.order = "Your order number looks like FLR-ABC123. It's in your confirmation email.";
    }
  }
  return errors;
}

function create(values, orderId) {
  const info = insert.run(values.name, values.location,
                          values.ordered || orderedLine(orderId), values.rating,
                          values.body, values.email, orderId);
  return { id: Number(info.lastInsertRowid) };
}

function approved(limit = 12) {
  return db.prepare(`SELECT id, name, location, ordered, rating, body, created_at,
                            order_id IS NOT NULL AS verified
                     FROM reviews WHERE status = 'approved'
                     ORDER BY created_at DESC LIMIT ?`).all(limit);
}

function summary() {
  return db.prepare(`SELECT COUNT(*) AS n, ROUND(AVG(rating), 1) AS avg
                     FROM reviews WHERE status = 'approved'`).get();
}

function list({ status = null, limit = 200 } = {}) {
  return status
    ? db.prepare("SELECT * FROM reviews WHERE status = ? ORDER BY created_at DESC LIMIT ?")
      .all(status, limit)
    : db.prepare("SELECT * FROM reviews ORDER BY created_at DESC LIMIT ?").all(limit);
}

function setStatus(id, status) {
  if (!STATUSES.includes(status)) return { ok: false, error: "unknown_status" };
  const changed = db.prepare("UPDATE reviews SET status = ? WHERE id = ?").run(status, id).changes;
  return { ok: changed > 0 };
}

function counts() {
  return db.prepare("SELECT status, COUNT(*) AS n FROM reviews GROUP BY status ORDER BY status").all();
}

module.exports = {
  STATUSES, NAME_MAX, LOCATION_MAX, ORDERED_MAX, BODY_MAX,
  validate, create, approved, summary, list, setStatus, counts,
  orderFor, alreadyReviewed,
};
