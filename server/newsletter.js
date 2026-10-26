"use strict";

const crypto = require("node:crypto");
const { db, tx } = require("./db");

/**
 * The Florence list: sign-ups from the home page band and the footer.
 *
 * Single opt-in, with a welcome email that carries an unsubscribe link. The
 * row survives an unsubscribe (see migration 021) so the admin can tell
 * "joined and left" from "never joined".
 */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// Per network prefix, per hour. Generous for a household behind one router,
// tight enough that the form is useless for mailing strangers.
const ATTEMPT_LIMIT = 8;
const ATTEMPT_WINDOW_MIN = 60;

const SOURCES = new Set(["home", "footer", "page"]);

function normalise(email) {
  return String(email || "").trim().slice(0, 320);
}

function valid(email) {
  return EMAIL_RE.test(email);
}

function limited(prefix) {
  const n = db.prepare(`
    SELECT COUNT(*) AS n FROM newsletter_attempts
    WHERE prefix = ? AND at > datetime('now', ?)`
  ).get(prefix, `-${ATTEMPT_WINDOW_MIN} minutes`).n;
  return n >= ATTEMPT_LIMIT;
}

function recordAttempt(prefix) {
  db.prepare("INSERT INTO newsletter_attempts (prefix) VALUES (?)").run(prefix);
  // Keep the table to a day's worth; nothing reads further back.
  db.prepare("DELETE FROM newsletter_attempts WHERE at < datetime('now', '-1 day')").run();
}

/**
 * Add an address. Returns `{ outcome, subscriber }` where outcome is
 * `new` (first time), `back` (had unsubscribed, now rejoined) or `already`
 * (still subscribed — no second welcome is sent for this one).
 */
function subscribe(email, source = "") {
  const src = SOURCES.has(source) ? source : "";
  return tx(() => {
    const row = db.prepare(
      "SELECT * FROM newsletter_subscribers WHERE email = ?").get(email);
    if (!row) {
      const token = crypto.randomBytes(18).toString("base64url");
      const info = db.prepare(`
        INSERT INTO newsletter_subscribers (email, token, source) VALUES (?, ?, ?)`
      ).run(email, token, src);
      return { outcome: "new", subscriber: byId(Number(info.lastInsertRowid)) };
    }
    if (row.status === "subscribed") return { outcome: "already", subscriber: row };
    db.prepare(`
      UPDATE newsletter_subscribers
      SET status = 'subscribed', signups = signups + 1, unsubscribed_at = NULL,
          updated_at = datetime('now')
      WHERE id = ?`).run(row.id);
    return { outcome: "back", subscriber: byId(row.id) };
  });
}

function byId(id) {
  return db.prepare("SELECT * FROM newsletter_subscribers WHERE id = ?").get(id);
}

function byToken(token) {
  return db.prepare("SELECT * FROM newsletter_subscribers WHERE token = ?").get(String(token));
}

function unsubscribe(token) {
  const changed = db.prepare(`
    UPDATE newsletter_subscribers
    SET status = 'unsubscribed', unsubscribed_at = datetime('now'), updated_at = datetime('now')
    WHERE token = ? AND status = 'subscribed'`).run(String(token)).changes;
  return changed > 0;
}

function list({ status = null, limit = 500 } = {}) {
  return status
    ? db.prepare(`SELECT * FROM newsletter_subscribers WHERE status = ?
                  ORDER BY created_at DESC LIMIT ?`).all(status, limit)
    : db.prepare(`SELECT * FROM newsletter_subscribers
                  ORDER BY created_at DESC LIMIT ?`).all(limit);
}

function counts() {
  const rows = db.prepare(`
    SELECT status, COUNT(*) AS n FROM newsletter_subscribers GROUP BY status`).all();
  const by = Object.fromEntries(rows.map((r) => [r.status, r.n]));
  return {
    subscribed: by.subscribed || 0,
    unsubscribed: by.unsubscribed || 0,
    total: (by.subscribed || 0) + (by.unsubscribed || 0),
  };
}

module.exports = {
  normalise, valid, limited, recordAttempt, subscribe, byToken, unsubscribe,
  list, counts, SOURCES,
};
