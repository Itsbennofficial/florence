"use strict";

const crypto = require("node:crypto");

const { db, tx } = require("./db");

/**
 * Customer accounts.
 *
 * There is no password anywhere in this module, and no column to put one in.
 * Signing in means proving you can read the address — which is exactly what a
 * password reset proves, with one fewer secret in the database and nothing for
 * this site to leak. It also keeps a promise the rest of the build makes: no
 * credential is ever handled here.
 *
 * Both kinds of token are stored as a SHA-256 digest. A copy of this file is
 * then a list of hashes rather than a set of working sessions.
 */

const LOGIN_TTL_MINUTES = 20;
const SESSION_TTL_DAYS = 90;

function hash(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function newToken() {
  return crypto.randomBytes(32).toString("base64url");
}

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase().slice(0, 320);
}

/* --- Accounts ------------------------------------------------------------- */

const findByEmail = db.prepare("SELECT * FROM accounts WHERE email = ?");
const findById = db.prepare("SELECT * FROM accounts WHERE id = ?");

function ensureAccount(email, name = "") {
  const addr = normalizeEmail(email);
  const existing = findByEmail.get(addr);
  if (existing) {
    if (name && !existing.name) {
      db.prepare("UPDATE accounts SET name = ? WHERE id = ?").run(name.slice(0, 120), existing.id);
      return findById.get(existing.id);
    }
    return existing;
  }
  db.prepare("INSERT INTO accounts (email, name) VALUES (?, ?)").run(addr, String(name).slice(0, 120));
  return findByEmail.get(addr);
}

/* --- Sign-in -------------------------------------------------------------- */

/**
 * Issue a sign-in link.
 *
 * Any earlier unused token for the address is invalidated, so a forwarded old
 * email cannot be used after a new one is requested. Returns the plaintext
 * token — the only moment it exists — for the caller to put in the link.
 */
function startSignIn(email) {
  const addr = normalizeEmail(email);
  const token = newToken();
  tx(() => {
    db.prepare("UPDATE login_tokens SET used_at = datetime('now') WHERE email = ? AND used_at IS NULL")
      .run(addr);
    db.prepare(`
      INSERT INTO login_tokens (token_hash, email, expires_at)
      VALUES (?, ?, datetime('now', ?))`
    ).run(hash(token), addr, `+${LOGIN_TTL_MINUTES} minutes`);
  });
  return { token, email: addr, minutes: LOGIN_TTL_MINUTES };
}

/**
 * Redeem a sign-in link and open a session.
 *
 * The token is marked used inside the same transaction that creates the
 * session, so a link that is opened twice — by a mail scanner following it
 * first, say — cannot produce two sessions.
 */
function completeSignIn(token) {
  const row = db.prepare(`
    SELECT * FROM login_tokens
    WHERE token_hash = ? AND used_at IS NULL AND expires_at > datetime('now')`
  ).get(hash(token));
  if (!row) return null;

  return tx(() => {
    const marked = db.prepare(
      "UPDATE login_tokens SET used_at = datetime('now') WHERE id = ? AND used_at IS NULL"
    ).run(row.id);
    if (!marked.changes) return null;

    const account = ensureAccount(row.email);
    claimGuestOrders(account);

    const sessionToken = newToken();
    db.prepare(`
      INSERT INTO sessions (token_hash, account_id, expires_at)
      VALUES (?, ?, datetime('now', ?))`
    ).run(hash(sessionToken), account.id, `+${SESSION_TTL_DAYS} days`);

    db.prepare("UPDATE accounts SET last_seen_at = datetime('now') WHERE id = ?").run(account.id);
    return { account, token: sessionToken, days: SESSION_TTL_DAYS };
  });
}

/**
 * Attach past guest orders to a newly proven address.
 *
 * Safe because the account only exists once someone has proved they read that
 * inbox, and the order was placed with that same address. Without this, an
 * account's order history would start empty for every customer who had bought
 * something before making one.
 */
function claimGuestOrders(account) {
  return db.prepare(`
    UPDATE orders SET account_id = ?
    WHERE account_id IS NULL AND lower(customer_email) = ?`
  ).run(account.id, account.email).changes;
}

/** The account for a session cookie, or null. Also extends the session's life. */
function sessionAccount(token) {
  if (!token) return null;
  const row = db.prepare(`
    SELECT s.id, s.account_id FROM sessions s
    WHERE s.token_hash = ? AND s.expires_at > datetime('now')`
  ).get(hash(token));
  if (!row) return null;

  db.prepare(`
    UPDATE sessions SET last_used_at = datetime('now'), expires_at = datetime('now', ?)
    WHERE id = ?`
  ).run(`+${SESSION_TTL_DAYS} days`, row.id);

  return findById.get(row.account_id) || null;
}

function signOut(token) {
  if (!token) return false;
  return db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hash(token)).changes > 0;
}

/* --- Order history -------------------------------------------------------- */

function ordersFor(accountId, limit = 50) {
  return db.prepare(`
    SELECT id, public_id, token, status, payment_state, currency, total_minor, created_at
    FROM orders WHERE account_id = ? ORDER BY created_at DESC LIMIT ?`
  ).all(accountId, limit);
}

/**
 * Designs this account has ordered, newest first, so a card can be sent again
 * without rebuilding it. Only submitted designs: a draft still belongs to the
 * editor and its cookie.
 */
function designsFor(accountId, limit = 30) {
  return db.prepare(`
    SELECT DISTINCT cd.id, cd.token, ct.slug AS template_slug, ct.title AS template_title,
           oi.title, cd.updated_at
    FROM card_designs cd
    JOIN order_items oi ON oi.design_id = cd.id
    JOIN orders o ON o.id = oi.order_id
    JOIN card_templates ct ON ct.id = cd.template_id
    WHERE o.account_id = ? AND cd.status = 'submitted'
    ORDER BY cd.updated_at DESC LIMIT ?`
  ).all(accountId, limit);
}

/* --- Addresses ------------------------------------------------------------ */

function addressesFor(accountId, kind = null) {
  return (kind
    ? db.prepare("SELECT * FROM addresses WHERE account_id = ? AND kind = ? ORDER BY id")
      .all(accountId, kind)
    : db.prepare("SELECT * FROM addresses WHERE account_id = ? ORDER BY kind, id").all(accountId)
  ).map((a) => ({ ...a, data: safeJson(a.data) }));
}

function safeJson(raw) {
  try {
    return JSON.parse(raw) || {};
  } catch {
    return {};
  }
}

function saveAddress(accountId, { kind, label, data }) {
  if (kind !== "delivery" && kind !== "post") return null;
  const info = db.prepare(
    "INSERT INTO addresses (account_id, kind, label, data) VALUES (?, ?, ?, ?)"
  ).run(accountId, kind, String(label || "").slice(0, 60), JSON.stringify(data || {}));
  return Number(info.lastInsertRowid);
}

function deleteAddress(accountId, id) {
  return db.prepare("DELETE FROM addresses WHERE id = ? AND account_id = ?")
    .run(id, accountId).changes > 0;
}

/* --- Reminders ------------------------------------------------------------ */

function remindersFor(accountId) {
  return db.prepare(
    "SELECT * FROM reminders WHERE account_id = ? ORDER BY month, day"
  ).all(accountId);
}

function saveReminder(accountId, { name, occasion, month, day, leadDays }) {
  const m = Number(month);
  const d = Number(day);
  if (!Number.isInteger(m) || m < 1 || m > 12) return { ok: false, error: "month" };
  if (!Number.isInteger(d) || d < 1 || d > 31) return { ok: false, error: "day" };
  // Reject the 31st of a 30-day month rather than silently sliding it: the
  // customer meant a real date, and a reminder that fires on the wrong day is
  // worse than being told to pick again.
  if (d > daysInMonth(m)) return { ok: false, error: "day" };
  if (!String(name || "").trim()) return { ok: false, error: "name" };

  const lead = Number(leadDays);
  const info = db.prepare(`
    INSERT INTO reminders (account_id, name, occasion, month, day, lead_days)
    VALUES (?, ?, ?, ?, ?, ?)`
  ).run(accountId, String(name).trim().slice(0, 80),
        String(occasion || "Birthday").slice(0, 40), m, d,
        [0, 1, 3, 7, 14, 30].includes(lead) ? lead : 7);
  return { ok: true, id: Number(info.lastInsertRowid) };
}

/** February is given 29 days: a reminder for the 29th is legitimate. */
function daysInMonth(month) {
  return [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

function deleteReminder(accountId, id) {
  return db.prepare("DELETE FROM reminders WHERE id = ? AND account_id = ?")
    .run(id, accountId).changes > 0;
}

/**
 * Reminders that are due today, with the account's address.
 *
 * "Due" means the occasion is exactly `lead_days` away. Computed in JavaScript
 * rather than SQL because the comparison crosses a year boundary — a reminder
 * on 2 January with 7 days' notice is due on 26 December — and because
 * February 29 has to fall back to the 28th in a common year.
 */
function dueReminders(today = new Date()) {
  const rows = db.prepare(`
    SELECT r.*, a.email, a.name AS account_name
    FROM reminders r JOIN accounts a ON a.id = r.account_id`).all();

  const out = [];
  for (const r of rows) {
    const year = today.getUTCFullYear();
    for (const y of [year, year + 1]) {
      const day = r.month === 2 && r.day === 29 && !isLeap(y) ? 28 : r.day;
      const occasion = Date.UTC(y, r.month - 1, day);
      const days = Math.round((occasion - startOfDay(today)) / 86_400_000);
      if (days !== r.lead_days) continue;
      if (r.last_sent_year === y) continue;
      out.push({ ...r, days, year: y, date: new Date(occasion).toISOString().slice(0, 10) });
      break;
    }
  }
  return out;
}

function markReminderSent(id, year) {
  db.prepare("UPDATE reminders SET last_sent_year = ? WHERE id = ?").run(year, id);
}

function isLeap(y) {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

function startOfDay(d) {
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/* --- Housekeeping --------------------------------------------------------- */

/** Drop expired sessions and spent sign-in links. Called by the daily sweep. */
function purgeExpired() {
  const s = db.prepare("DELETE FROM sessions WHERE expires_at <= datetime('now')").run().changes;
  const l = db.prepare(
    "DELETE FROM login_tokens WHERE expires_at <= datetime('now', '-1 day')"
  ).run().changes;
  return { sessions: s, loginTokens: l };
}

module.exports = {
  normalizeEmail, ensureAccount,
  startSignIn, completeSignIn, sessionAccount, signOut, claimGuestOrders,
  ordersFor, designsFor,
  addressesFor, saveAddress, deleteAddress,
  remindersFor, saveReminder, deleteReminder, dueReminders, markReminderSent, daysInMonth,
  purgeExpired,
  LOGIN_TTL_MINUTES, SESSION_TTL_DAYS,
};
