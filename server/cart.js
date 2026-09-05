"use strict";

const crypto = require("node:crypto");
const { db, tx } = require("./db");

/**
 * Server-side cart, addressed by an opaque cookie token.
 *
 * Lines hold a variant and a quantity, never a price. Prices are resolved at
 * read time for the visitor's current currency, so switching currency reprices
 * the whole cart instead of leaving stale amounts in it. The amount actually
 * charged is snapshotted when the order is created.
 */

const MAX_QTY = 25;

/**
 * A cart stops being the visitor's cart once the order it became has been
 * paid — otherwise the header badge still shows a full basket on the thank-you
 * page. It is *not* retired at order creation: an abandoned payment has to
 * leave the customer somewhere to go back to.
 */
const findByToken = db.prepare(`
  SELECT c.id, c.token FROM carts c
  LEFT JOIN orders o ON o.id = c.order_id
  WHERE c.token = ? AND (c.order_id IS NULL OR o.status != 'paid')`);

// getOrCreate needs to see a row it just inserted regardless of the above.
const findFresh = db.prepare("SELECT id, token FROM carts WHERE token = ?");
const insertCart = db.prepare("INSERT INTO carts (token) VALUES (?)");
const touchCart = db.prepare("UPDATE carts SET updated_at = datetime('now') WHERE id = ?");

function newToken() {
  return crypto.randomBytes(24).toString("base64url");
}

/** Existing cart for this token, or a fresh one. Always returns {id, token, isNew}. */
function getOrCreate(token) {
  if (token) {
    const found = findByToken.get(token);
    if (found) return { ...found, isNew: false };
  }
  const fresh = newToken();
  insertCart.run(fresh);
  return { ...findFresh.get(fresh), isNew: true };
}

/** Cart for this token if it exists, without creating one. */
function find(token) {
  return token ? findByToken.get(token) || null : null;
}

const variantExists = db.prepare(
  `SELECT v.id FROM variants v JOIN products p ON p.id = v.product_id
   WHERE v.id = ? AND v.active = 1 AND p.active = 1`
);

/**
 * Add to the cart, or raise the quantity if the same line is already in it.
 *
 * A line is identified by variant *and* design. Adding the same bouquet twice
 * raises its quantity; adding two differently designed cards of the same size
 * makes two lines, because they are two different cards.
 */
function addItem(cartId, variantId, qty = 1, designId = null) {
  if (!variantExists.get(variantId)) return { ok: false, error: "unknown_variant" };
  const n = clampQty(qty);
  if (!n) return { ok: false, error: "bad_quantity" };

  tx(() => {
    db.prepare(`
      INSERT INTO cart_items (cart_id, variant_id, qty, design_id)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(cart_id, variant_id, COALESCE(design_id, 0))
      DO UPDATE SET qty = MIN(?, cart_items.qty + excluded.qty)`
    ).run(cartId, variantId, n, designId, MAX_QTY);
    touchCart.run(cartId);
  });
  return { ok: true };
}

/**
 * Set an exact quantity for one line. Zero removes it.
 * Addressed by line id, not variant: a variant can now appear on several lines
 * with different designs.
 */
function setQty(cartId, lineId, qty) {
  const n = Number(qty);
  if (!Number.isInteger(n) || n < 0 || n > MAX_QTY) return { ok: false, error: "bad_quantity" };
  if (!Number.isInteger(Number(lineId))) return { ok: false, error: "bad_line" };

  tx(() => {
    if (n === 0) {
      db.prepare("DELETE FROM cart_items WHERE cart_id = ? AND id = ?").run(cartId, lineId);
    } else {
      db.prepare("UPDATE cart_items SET qty = ? WHERE cart_id = ? AND id = ?")
        .run(n, cartId, lineId);
    }
    touchCart.run(cartId);
  });
  return { ok: true };
}

function removeItem(cartId, lineId) {
  return setQty(cartId, lineId, 0);
}

function clampQty(qty) {
  const n = Number(qty);
  if (!Number.isInteger(n) || n < 1) return 0;
  return Math.min(n, MAX_QTY);
}

const LINES_SQL = `
  SELECT ci.id AS line_id, ci.variant_id, ci.qty, ci.design_id,
         cd.token AS design_token, ct.slug AS card_template,
         v.label AS variant_label, v.slug AS variant_slug,
         p.slug, p.title, p.kind,
         pr.amount_minor AS unit_minor,
         (SELECT srcset FROM product_images i WHERE i.product_id = p.id
            AND i.role = 'photo' ORDER BY i.sort_order LIMIT 1) AS srcset,
         (SELECT alt FROM product_images i WHERE i.product_id = p.id
            AND i.role = 'photo' ORDER BY i.sort_order LIMIT 1) AS alt
  FROM cart_items ci
  JOIN variants v ON v.id = ci.variant_id
  JOIN products p ON p.id = v.product_id
  LEFT JOIN prices pr ON pr.variant_id = v.id AND pr.currency = ?
  LEFT JOIN card_designs cd ON cd.id = ci.design_id
  LEFT JOIN card_templates ct ON ct.id = cd.template_id
  WHERE ci.cart_id = ?
  ORDER BY ci.added_at`;

/**
 * Cart contents priced in `currency`.
 *
 * A line whose currency has no price row is returned with `unpriceable: true`
 * rather than silently dropped or counted as zero — the cart must not quietly
 * lose an item, and it must never total as though something were free.
 */
function summary(cartId, currency) {
  if (!cartId) return { lines: [], count: 0, subtotal_minor: 0, unpriceable: 0 };

  const rows = db.prepare(LINES_SQL).all(currency, cartId);
  let subtotal = 0;
  let unpriceable = 0;
  const lines = rows.map((r) => {
    const priced = r.unit_minor !== null;
    if (priced) subtotal += r.unit_minor * r.qty;
    else unpriceable++;
    return {
      ...r,
      unpriceable: !priced,
      line_minor: priced ? r.unit_minor * r.qty : null,
    };
  });

  return {
    lines,
    count: rows.reduce((n, r) => n + r.qty, 0),
    subtotal_minor: subtotal,
    unpriceable,
  };
}

/** Just the badge number, for every page's header. */
function count(cartId) {
  if (!cartId) return 0;
  const row = db.prepare("SELECT COALESCE(SUM(qty), 0) AS n FROM cart_items WHERE cart_id = ?")
    .get(cartId);
  return row.n;
}

module.exports = { getOrCreate, find, addItem, setQty, removeItem, summary, count, MAX_QTY };
