"use strict";

const { db } = require("./db");

/**
 * Read helpers. Each returns plain objects shaped for the templates, with the
 * price range already resolved for the requested currency.
 */

const LIST_SQL = `
  SELECT p.id, p.slug, p.title, p.tag, p.badge, p.collection,
         MIN(pr.amount_minor) AS from_minor,
         MAX(pr.amount_minor) AS to_minor,
         (SELECT srcset FROM product_images i WHERE i.product_id = p.id
          ORDER BY i.sort_order LIMIT 1) AS srcset,
         (SELECT alt FROM product_images i WHERE i.product_id = p.id
          ORDER BY i.sort_order LIMIT 1) AS alt
  FROM products p
  JOIN variants v ON v.product_id = p.id AND v.active = 1
  JOIN prices pr ON pr.variant_id = v.id AND pr.currency = ?
  WHERE p.active = 1`;

function productsByCollection(collection, currency, limit = 24) {
  return db.prepare(`${LIST_SQL} AND p.collection = ?
                     GROUP BY p.id ORDER BY p.sort_order LIMIT ?`)
    .all(currency, collection, limit);
}

function allProducts(currency, limit = 60) {
  return db.prepare(`${LIST_SQL} GROUP BY p.id ORDER BY p.sort_order LIMIT ?`)
    .all(currency, limit);
}

function collections() {
  return db.prepare(`SELECT slug, title, subtitle FROM collections
                     WHERE active = 1 ORDER BY sort_order`).all();
}

function media(kind, limit = 40) {
  return db.prepare(`SELECT srcset, poster, title, width, height FROM media
                     WHERE kind = ? ORDER BY sort_order LIMIT ?`).all(kind, limit);
}

/**
 * Video clips keyed by filename, so a template can name the clip it wants
 * rather than depending on the order rows happen to come back in.
 */
function videosByFile(limit = 20) {
  const out = new Map();
  for (const row of media("video", limit)) {
    const src = JSON.parse(row.srcset)[0].src;
    out.set(src.split("/").pop(), { ...row, src });
  }
  return out;
}

module.exports = { productsByCollection, allProducts, collections, media, videosByFile };
