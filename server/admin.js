"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");

const { db, tx } = require("./db");
const money = require("./money");
const fx = require("./fx");
const shipping = require("./shipping");
const queue = require("./queue");
const geo = require("./geo");

/**
 * Staff access, and the reads and writes behind the admin screens.
 *
 * Three rules the rest of this module is built around:
 *
 *   1. Admin is *off* unless a password of real length is configured. An
 *      unconfigured admin that lets anyone in is worse than no admin, and the
 *      failure has to be loud rather than open.
 *   2. The password is never stored or compared as a string. It is verified
 *      with scrypt and a constant-time comparison, and attempts are rate
 *      limited per network prefix.
 *   3. Every change made by hand is written to admin_actions with what it was
 *      before. Orders hold money and promises, and "who marked this fulfilled"
 *      should not depend on anyone remembering.
 */

const SESSION_TTL_HOURS = 12;
const MIN_PASSWORD = 12;
const MAX_ATTEMPTS = 8;
const ATTEMPT_WINDOW_MIN = 15;

/* --- Configuration -------------------------------------------------------- */

function readConfig(env = process.env) {
  const password = String(env.ADMIN_PASSWORD || "");

  // Length is the only property worth insisting on, but it does rule out the
  // placeholders that would otherwise pass a truthiness check.
  const longEnough = password.length >= MIN_PASSWORD;
  const placeholder = /^(change_?me|password|secret|admin|test)$/i.test(password.trim());

  return {
    configured: longEnough && !placeholder,
    reason: !password
      ? "ADMIN_PASSWORD is not set"
      : placeholder
        ? "ADMIN_PASSWORD is a placeholder"
        : !longEnough
          ? `ADMIN_PASSWORD must be at least ${MIN_PASSWORD} characters`
          : null,
  };
}

/* --- Sign in -------------------------------------------------------------- */

function hashToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

/**
 * Compare a submitted password with the configured one.
 *
 * Both sides go through scrypt with the same salt so the comparison is over
 * fixed-length digests — a direct string compare would return early on the
 * first wrong character and leak the prefix. scrypt also makes each guess
 * expensive, which is what makes the rate limit meaningful rather than merely
 * annoying.
 */
function passwordMatches(submitted, env = process.env) {
  const expected = String(env.ADMIN_PASSWORD || "");
  if (!expected) return false;
  const salt = crypto.createHash("sha256").update(expected).digest();
  const a = crypto.scryptSync(String(submitted), salt, 32);
  const b = crypto.scryptSync(expected, salt, 32);
  return crypto.timingSafeEqual(a, b);
}

function attemptsFor(prefix) {
  return db.prepare(`
    SELECT COUNT(*) AS n FROM admin_attempts
    WHERE prefix = ? AND at > datetime('now', ?)`
  ).get(prefix, `-${ATTEMPT_WINDOW_MIN} minutes`).n;
}

function recordAttempt(prefix) {
  db.prepare("INSERT INTO admin_attempts (prefix, at) VALUES (?, datetime('now'))").run(prefix);
}

function clearAttempts(prefix) {
  db.prepare("DELETE FROM admin_attempts WHERE prefix = ?").run(prefix);
}

/**
 * Try to sign in. Returns `{ ok, token }` or `{ ok: false, error }`.
 *
 * The lockout is per network prefix, and it deliberately does not distinguish
 * "too many attempts" from "wrong password" in a way that reveals whether the
 * last guess was right.
 */
function signIn(password, req, env = process.env) {
  const cfg = readConfig(env);
  if (!cfg.configured) return { ok: false, error: "unconfigured", reason: cfg.reason };

  const prefix = geo.prefixOf(geo.clientIp(req)) || "unknown";
  if (attemptsFor(prefix) >= MAX_ATTEMPTS) {
    return { ok: false, error: "locked", minutes: ATTEMPT_WINDOW_MIN };
  }

  if (!passwordMatches(password, env)) {
    recordAttempt(prefix);
    return { ok: false, error: "wrong" };
  }

  clearAttempts(prefix);
  const token = crypto.randomBytes(32).toString("base64url");
  db.prepare(`
    INSERT INTO admin_sessions (token_hash, expires_at)
    VALUES (?, datetime('now', ?))`
  ).run(hashToken(token), `+${SESSION_TTL_HOURS} hours`);
  logAction("signin", "admin", "");
  return { ok: true, token, hours: SESSION_TTL_HOURS };
}

/** True if this cookie is a live admin session. Extends it on use. */
function isSignedIn(token, env = process.env) {
  if (!token || !readConfig(env).configured) return false;
  const row = db.prepare(`
    SELECT id FROM admin_sessions WHERE token_hash = ? AND expires_at > datetime('now')`
  ).get(hashToken(token));
  if (!row) return false;
  db.prepare(`
    UPDATE admin_sessions SET last_used_at = datetime('now'), expires_at = datetime('now', ?)
    WHERE id = ?`).run(`+${SESSION_TTL_HOURS} hours`, row.id);
  return true;
}

function signOut(token) {
  if (!token) return false;
  return db.prepare("DELETE FROM admin_sessions WHERE token_hash = ?")
    .run(hashToken(token)).changes > 0;
}

/* --- Audit ---------------------------------------------------------------- */

function logAction(action, subject, detail) {
  db.prepare("INSERT INTO admin_actions (action, subject, detail) VALUES (?, ?, ?)")
    .run(action, String(subject).slice(0, 120), String(detail).slice(0, 1000));
}

function recentActions(limit = 40) {
  return db.prepare("SELECT * FROM admin_actions ORDER BY id DESC LIMIT ?").all(limit);
}

/* --- Dashboard ------------------------------------------------------------ */

function dashboard() {
  const one = (sql, ...args) => db.prepare(sql).get(...args);

  return {
    orders: {
      total: one("SELECT COUNT(*) AS n FROM orders").n,
      pending: one("SELECT COUNT(*) AS n FROM orders WHERE status = 'pending'").n,
      paid: one("SELECT COUNT(*) AS n FROM orders WHERE status = 'paid'").n,
      fulfilled: one("SELECT COUNT(*) AS n FROM orders WHERE status = 'fulfilled'").n,
      // Revenue is summed per settlement currency, never across them: adding
      // KES to USD would produce a number that means nothing.
      revenue: db.prepare(`
        SELECT settle_currency AS currency, SUM(settle_total_minor) AS total, COUNT(*) AS n
        FROM orders WHERE payment_state = 'paid'
        GROUP BY settle_currency ORDER BY total DESC`).all(),
    },
    queue: queue.stats(),
    print: {
      rendered: one("SELECT COUNT(*) AS n FROM print_files").n,
      awaiting: one(`
        SELECT COUNT(*) AS n FROM order_items oi
        JOIN orders o ON o.id = oi.order_id
        WHERE oi.group_kind = 'post' AND oi.design_id IS NOT NULL
          AND o.payment_state = 'paid'
          AND NOT EXISTS (SELECT 1 FROM print_files pf WHERE pf.order_item_id = oi.id)`).n,
    },
    catalog: {
      products: one("SELECT COUNT(*) AS n FROM products WHERE active = 1").n,
      variants: one("SELECT COUNT(*) AS n FROM variants WHERE active = 1").n,
      manualPrices: one("SELECT COUNT(*) AS n FROM prices WHERE source = 'manual'").n,
    },
    accounts: {
      total: one("SELECT COUNT(*) AS n FROM accounts").n,
      reminders: one("SELECT COUNT(*) AS n FROM reminders").n,
    },
    enquiries: {
      total: one("SELECT COUNT(*) AS n FROM enquiries").n,
      unanswered: one("SELECT COUNT(*) AS n FROM enquiries WHERE status = 'new'").n,
      won: one("SELECT COUNT(*) AS n FROM enquiries WHERE status = 'won'").n,
    },
    fx: fx.rates(),
  };
}

/* --- Orders --------------------------------------------------------------- */

const ORDER_STATUSES = ["pending", "paid", "fulfilled", "cancelled", "failed"];

function orderList({ status = null, q: search = null, limit = 60 } = {}) {
  const where = [];
  const args = [];
  if (status && ORDER_STATUSES.includes(status)) {
    where.push("status = ?");
    args.push(status);
  }
  if (search) {
    where.push("(public_id LIKE ? OR customer_email LIKE ? OR customer_name LIKE ?)");
    const like = `%${search}%`;
    args.push(like, like, like);
  }
  args.push(limit);

  return db.prepare(`
    SELECT o.*, (SELECT COUNT(*) FROM order_items i WHERE i.order_id = o.id) AS item_count
    FROM orders o
    ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY o.created_at DESC LIMIT ?`).all(...args);
}

function orderDetail(publicId) {
  const order = db.prepare("SELECT * FROM orders WHERE public_id = ?")
    .get(String(publicId).toUpperCase());
  if (!order) return null;

  let fulfilment = {};
  try {
    fulfilment = JSON.parse(order.fulfilment) || {};
  } catch {
    fulfilment = {};
  }

  const items = db.prepare(`
    SELECT oi.*, pf.token AS print_token, pf.bytes AS print_bytes, pf.filename AS print_filename
    FROM order_items oi
    LEFT JOIN print_files pf ON pf.order_item_id = oi.id
    WHERE oi.order_id = ? ORDER BY oi.id`).all(order.id);

  return {
    ...order,
    fulfilment,
    items,
    payments: db.prepare("SELECT * FROM payments WHERE order_id = ? ORDER BY id").all(order.id),
    events: db.prepare(
      "SELECT * FROM payment_events WHERE order_id = ? ORDER BY id DESC LIMIT 30"
    ).all(order.id),
    jobs: db.prepare(`
      SELECT * FROM jobs
      WHERE dedupe_key IN (
        SELECT 'print:' || id FROM order_items WHERE order_id = ?
        UNION SELECT 'ecard:' || id FROM order_items WHERE order_id = ?
        UNION SELECT 'ecard-mail:' || id FROM order_items WHERE order_id = ?
      ) OR dedupe_key = 'order-confirmation:' || ?
      ORDER BY id DESC`).all(order.id, order.id, order.id, order.id),
  };
}

/**
 * Change an order's status by hand.
 *
 * `paid` is not offered: only a settled payment may set that, and letting the
 * admin do it would put an unpaid order into fulfilment with no charge behind
 * it. Everything else is a legitimate manual decision.
 */
function setOrderStatus(publicId, status) {
  if (status === "paid") return { ok: false, error: "payment_only" };
  if (!ORDER_STATUSES.includes(status)) return { ok: false, error: "unknown_status" };

  const order = db.prepare("SELECT id, public_id, status FROM orders WHERE public_id = ?")
    .get(String(publicId).toUpperCase());
  if (!order) return { ok: false, error: "not_found" };

  db.prepare(`
    UPDATE orders SET status = ?, updated_at = datetime('now'),
                      fulfilled_at = CASE WHEN ? = 'fulfilled' THEN datetime('now') ELSE fulfilled_at END
    WHERE id = ?`).run(status, status, order.id);

  logAction("order_status", order.public_id, `${order.status} -> ${status}`);
  return { ok: true, from: order.status, to: status };
}

function setOrderNotes(publicId, notes) {
  const order = db.prepare("SELECT id, public_id FROM orders WHERE public_id = ?")
    .get(String(publicId).toUpperCase());
  if (!order) return { ok: false, error: "not_found" };
  db.prepare("UPDATE orders SET admin_notes = ?, updated_at = datetime('now') WHERE id = ?")
    .run(String(notes || "").slice(0, 4000), order.id);
  logAction("order_notes", order.public_id, "");
  return { ok: true };
}

/* --- Print queue ---------------------------------------------------------- */

/**
 * Every card that needs printing, rendered or not.
 *
 * Driven from paid orders rather than from print_files, so a card whose render
 * failed still appears — with nothing to download, which is exactly the signal
 * the printer needs.
 */
function printQueue({ includeDone = false, limit = 100 } = {}) {
  return db.prepare(`
    SELECT oi.id AS item_id, oi.title, oi.variant_label, oi.qty, oi.design_id,
           o.public_id, o.status, o.created_at, o.fulfilment,
           pf.token AS print_token, pf.filename, pf.bytes, pf.created_at AS rendered_at,
           j.status AS job_status, j.attempts, j.last_error, j.id AS job_id
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    LEFT JOIN print_files pf ON pf.order_item_id = oi.id
    LEFT JOIN jobs j ON j.dedupe_key = 'print:' || oi.id
    WHERE oi.group_kind = 'post' AND oi.design_id IS NOT NULL
      AND o.payment_state = 'paid'
      ${includeDone ? "" : "AND o.status != 'fulfilled'"}
    ORDER BY o.created_at DESC, oi.id
    LIMIT ?`).all(limit).map((r) => {
      // The postal address lives in the order's fulfilment blob. Pulled apart
      // here rather than in the template: the printer needs a destination, not
      // a JSON column.
      let post = {};
      try {
        post = (JSON.parse(r.fulfilment) || {}).post || {};
      } catch {
        post = {};
      }
      const { fulfilment, ...rest } = r;
      return {
        ...rest,
        // A row can name a file that is no longer on disk — a restore that
        // missed data/print, or a wiped directory. Offering a link that 404s
        // is worse than saying so, so the check is here and the queue shows a
        // re-render instead.
        missing: Boolean(r.print_token) && !fileExists(r.print_token),
        post_to: post.recipient_name || "",
        post_where: [post.city, post.country].filter(Boolean).join(", "),
        post_band: post.option ? post.option.label : "",
      };
    });
}

const PRINT_DIR = require("node:path").join(require("./config").config.dataDir, "print");

function fileExists(token) {
  if (!/^[a-f0-9]{32}$/.test(String(token))) return false;
  try {
    return fs.statSync(require("node:path").join(PRINT_DIR, `${token}.pdf`)).size > 0;
  } catch {
    return false;
  }
}

/**
 * Throw away a rendered print file so it can be made again.
 *
 * Used when the file has gone missing, and when a design has to be reprinted.
 * The print_files row and the job are both cleared, because the handler
 * short-circuits on an existing row and the queue's dedupe key would refuse a
 * second enqueue.
 */
function resetPrint(orderItemId) {
  const row = db.prepare("SELECT * FROM print_files WHERE order_item_id = ?").get(orderItemId);
  tx(() => {
    if (row) {
      db.prepare("DELETE FROM print_files WHERE order_item_id = ?").run(orderItemId);
      try {
        fs.unlinkSync(require("node:path").join(PRINT_DIR, `${row.token}.pdf`));
      } catch {
        // Already gone, which is the case this exists to recover from.
      }
    }
    db.prepare("DELETE FROM jobs WHERE dedupe_key = ?").run(`print:${orderItemId}`);
  });
  logAction("print_reset", `item ${orderItemId}`, row ? row.token : "no file");
  return { ok: true, had: Boolean(row) };
}

function printFileByToken(token) {
  return db.prepare("SELECT * FROM print_files WHERE token = ?").get(token) || null;
}

/* --- Catalogue and prices ------------------------------------------------- */

function priceRows(collection = null) {
  const rows = db.prepare(`
    SELECT p.slug AS product_slug, p.title, p.collection, p.kind, p.active,
           v.id AS variant_id, v.slug AS variant_slug, v.label
    FROM products p JOIN variants v ON v.product_id = p.id
    ${collection ? "WHERE p.collection = ?" : ""}
    ORDER BY p.collection, p.sort_order, p.title, v.sort_order`
  ).all(...(collection ? [collection] : []));

  const prices = db.prepare("SELECT variant_id, currency, amount_minor, source FROM prices").all();
  const byVariant = new Map();
  for (const pr of prices) {
    if (!byVariant.has(pr.variant_id)) byVariant.set(pr.variant_id, {});
    byVariant.get(pr.variant_id)[pr.currency] = pr;
  }

  return rows.map((r) => ({ ...r, prices: byVariant.get(r.variant_id) || {} }));
}

/**
 * Set a price by hand.
 *
 * Marked `source = 'manual'`, which is what stops the next FX refresh
 * overwriting it. Clearing the field hands the variant back to FX rather than
 * setting it to zero — an empty box means "you decide", not "free".
 */
function setPrice(variantId, currency, majorValue) {
  const code = money.normalize(currency);
  const variant = db.prepare("SELECT id FROM variants WHERE id = ?").get(variantId);
  if (!variant) return { ok: false, error: "unknown_variant" };

  const raw = String(majorValue ?? "").trim();
  if (raw === "") {
    db.prepare("DELETE FROM prices WHERE variant_id = ? AND currency = ?").run(variantId, code);
    fx.derivePrices();
    logAction("price_clear", `variant ${variantId}`, code);
    return { ok: true, cleared: true };
  }

  const major = Number(raw);
  if (!Number.isFinite(major) || major < 0) return { ok: false, error: "bad_amount" };
  const minor = Math.round(major * 10 ** money.CURRENCIES[code].decimals);

  db.prepare(`
    INSERT INTO prices (variant_id, currency, amount_minor, source)
    VALUES (?, ?, ?, 'manual')
    ON CONFLICT(variant_id, currency) DO UPDATE SET amount_minor = excluded.amount_minor,
                                                    source = 'manual',
                                                    updated_at = datetime('now')`
  ).run(variantId, code, minor);

  logAction("price_set", `variant ${variantId}`, `${code} ${minor}`);
  return { ok: true, minor };
}

/* --- Shipping ------------------------------------------------------------- */

function shippingRows() {
  const rates = db.prepare("SELECT kind, code, currency, amount_minor, source FROM shipping_rates").all();
  const byCode = new Map();
  for (const r of rates) {
    const key = `${r.kind}:${r.code}`;
    if (!byCode.has(key)) byCode.set(key, {});
    byCode.get(key)[r.currency] = r;
  }
  const zones = shipping.zones(money.BASE).map((z) => ({
    kind: "zone", code: z.code, label: z.label, rates: byCode.get(`zone:${z.code}`) || {},
  }));
  const bands = shipping.bands(money.BASE).map((b) => ({
    kind: "band", code: b.code, label: b.label, rates: byCode.get(`band:${b.code}`) || {},
  }));
  return [...zones, ...bands];
}

function setShippingRate(kind, code, currency, majorValue) {
  if (kind !== "zone" && kind !== "band") return { ok: false, error: "bad_kind" };
  const cur = money.normalize(currency);
  const raw = String(majorValue ?? "").trim();

  if (raw === "") {
    db.prepare("DELETE FROM shipping_rates WHERE kind = ? AND code = ? AND currency = ?")
      .run(kind, code, cur);
    shipping.deriveRates();
    logAction("shipping_clear", `${kind} ${code}`, cur);
    return { ok: true, cleared: true };
  }

  const major = Number(raw);
  if (!Number.isFinite(major) || major < 0) return { ok: false, error: "bad_amount" };
  const minor = Math.round(major * 10 ** money.CURRENCIES[cur].decimals);

  db.prepare(`
    INSERT INTO shipping_rates (kind, code, currency, amount_minor, source)
    VALUES (?, ?, ?, ?, 'manual')
    ON CONFLICT(kind, code, currency) DO UPDATE SET amount_minor = excluded.amount_minor,
                                                    source = 'manual',
                                                    updated_at = datetime('now')`
  ).run(kind, code, cur, minor);

  logAction("shipping_set", `${kind} ${code}`, `${cur} ${minor}`);
  return { ok: true, minor };
}

/* --- Card templates ------------------------------------------------------- */

/**
 * Layouts per template page. Zone counts by kind, because "3 zones" says much
 * less about an arrangement than "1 text, 1 photo, 1 sticker".
 */
function cardLayoutRows() {
  return db.prepare(`
    SELECT ct.slug AS template, ct.title, cp.slug AS page, cp.label AS page_label,
           cl.slug AS layout, cl.label, cl.is_default,
           (SELECT COUNT(*) FROM card_zones z WHERE z.layout_id = cl.id) AS zones,
           (SELECT COUNT(*) FROM card_zones z WHERE z.layout_id = cl.id AND z.kind = 'text') AS texts,
           (SELECT COUNT(*) FROM card_zones z WHERE z.layout_id = cl.id AND z.kind = 'photo') AS photos,
           (SELECT COUNT(*) FROM card_zones z WHERE z.layout_id = cl.id AND z.kind = 'sticker') AS stickers,
           (SELECT COUNT(*) FROM card_designs cd
              WHERE cd.template_id = ct.id
                AND json_extract(cd.doc, '$.layouts.' || cp.slug) = cl.slug) AS chosen_by
    FROM card_layouts cl
    JOIN card_pages cp ON cp.id = cl.page_id
    JOIN card_templates ct ON ct.id = cp.template_id
    ORDER BY ct.sort_order, cp.sort_order, cl.sort_order`).all();
}

function cardTemplateRows() {
  return db.prepare(`
    SELECT ct.*, p.slug AS product_slug,
           (SELECT COUNT(*) FROM card_pages cp WHERE cp.template_id = ct.id) AS pages,
           (SELECT COUNT(*) FROM card_zones cz
              JOIN card_pages cp ON cp.id = cz.page_id
              WHERE cp.template_id = ct.id) AS zones,
           (SELECT COUNT(*) FROM card_designs cd WHERE cd.template_id = ct.id) AS designs
    FROM card_templates ct
    LEFT JOIN products p ON p.id = ct.product_id
    ORDER BY ct.sort_order, ct.slug`).all();
}

module.exports = {
  readConfig, signIn, isSignedIn, signOut, logAction, recentActions,
  dashboard,
  orderList, orderDetail, setOrderStatus, setOrderNotes, ORDER_STATUSES,
  printQueue, printFileByToken, resetPrint,
  priceRows, setPrice,
  shippingRows, setShippingRate,
  cardTemplateRows, cardLayoutRows,
  SESSION_TTL_HOURS, MIN_PASSWORD,
};
