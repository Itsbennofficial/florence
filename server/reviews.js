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
  INSERT INTO reviews (name, location, ordered, rating, body, email)
  VALUES (?, ?, ?, ?, ?, ?)`);

function validate(values) {
  const errors = {};
  if (values.name.length < 2) errors.name = "Tell us your first name.";
  if (!(values.rating >= 1 && values.rating <= 5)) errors.rating = "Pick a star rating.";
  if (values.body.length < BODY_MIN) errors.body = "A sentence or two, please.";
  if (values.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(values.email)) {
    errors.email = "That email doesn't look right. It's optional.";
  }
  return errors;
}

function create(values) {
  const info = insert.run(values.name, values.location, values.ordered, values.rating,
                          values.body, values.email);
  return { id: Number(info.lastInsertRowid) };
}

function approved(limit = 12) {
  return db.prepare(`SELECT id, name, location, ordered, rating, body, created_at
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
};
