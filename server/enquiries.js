"use strict";

const crypto = require("node:crypto");
const { db } = require("./db");

/**
 * Enquiries about the event work.
 *
 * Kept as rows as well as emailed. The email is how the team hears about one
 * today, but an email that bounces or lands in the wrong folder is an enquiry
 * lost — and these are the largest jobs the business takes. The row is the
 * record; the email is the notification.
 */

// Same unambiguous alphabet the order ids use: these get read down a phone.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function reference() {
  const bytes = crypto.randomBytes(5);
  let out = "";
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return `ENQ-${out}`;
}

const insert = db.prepare(`
  INSERT INTO enquiries
    (reference, category, name, email, phone, event_date, venue, guests, budget, message)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?)`);

function create({ category, name, email, phone = "", event_date = "", venue = "",
                  guests = "", message = "" }) {
  const ref = reference();
  const info = insert.run(ref, category, name, email, phone, event_date, venue, guests, message);
  return { id: Number(info.lastInsertRowid), reference: ref };
}

function list({ status = null, limit = 100 } = {}) {
  return status
    ? db.prepare(
      "SELECT * FROM enquiries WHERE status = ? ORDER BY created_at DESC LIMIT ?"
    ).all(status, limit)
    : db.prepare("SELECT * FROM enquiries ORDER BY created_at DESC LIMIT ?").all(limit);
}

const STATUSES = ["new", "answered", "won", "lost"];

function setStatus(id, status) {
  if (!STATUSES.includes(status)) return { ok: false, error: "unknown_status" };
  const changed = db.prepare("UPDATE enquiries SET status = ? WHERE id = ?")
    .run(status, id).changes;
  return { ok: changed > 0 };
}

function counts() {
  return db.prepare(
    "SELECT status, COUNT(*) AS n FROM enquiries GROUP BY status ORDER BY status").all();
}

module.exports = { create, list, setStatus, counts, STATUSES };
