"use strict";

/**
 * Seed the Christmas Edit: one collection and its products, from
 * data/christmas.json (written by tools/import_christmas.py).
 *
 * Idempotent and safe on the live database: it only touches the "christmas"
 * collection and the slugs listed in the JSON. A price an admin has changed
 * by hand in another currency is left alone, the same rule seed.js follows.
 *
 * After the season, set `active` to false in the JSON (or run with
 * --retire) and re-run: the products disappear from the shop without losing
 * their order history.
 */

const fs = require("node:fs");
const path = require("node:path");
const { db, tx } = require("./db");
const { config } = require("./config");
const { BASE } = require("./money");
const fx = require("./fx");

const COLLECTION = {
  slug: "christmas",
  title: "The Christmas Edit",
  subtitle: "Straight from Santa's workshop",
  order: 5,
};

function seedChristmas({ retire = false } = {}) {
  const data = JSON.parse(fs.readFileSync(path.join(config.dataDir, "christmas.json"), "utf8"));

  const upCollection = db.prepare(`
    INSERT INTO collections (slug, title, subtitle, sort_order)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(slug) DO UPDATE SET title = excluded.title,
                                    subtitle = excluded.subtitle,
                                    sort_order = excluded.sort_order`);
  const upProduct = db.prepare(`
    INSERT INTO products (slug, title, tag, description, collection, kind, sort_order, active)
    VALUES (?, ?, ?, ?, ?, 'physical', ?, ?)
    ON CONFLICT(slug) DO UPDATE SET title = excluded.title,
                                    tag = excluded.tag,
                                    description = excluded.description,
                                    collection = excluded.collection,
                                    sort_order = excluded.sort_order,
                                    active = excluded.active`);
  const getProduct = db.prepare("SELECT id FROM products WHERE slug = ?");
  const upVariant = db.prepare(`
    INSERT INTO variants (product_id, slug, label, sort_order)
    VALUES (?, ?, ?, 0)
    ON CONFLICT(product_id, slug) DO UPDATE SET label = excluded.label`);
  const getVariant = db.prepare("SELECT id FROM variants WHERE product_id = ? AND slug = ?");
  const upPrice = db.prepare(`
    INSERT INTO prices (variant_id, currency, amount_minor, source)
    VALUES (?, ?, ?, 'manual')
    ON CONFLICT(variant_id, currency) DO UPDATE SET amount_minor = excluded.amount_minor,
                                                    updated_at = datetime('now')
    WHERE prices.source != 'manual' OR prices.currency = ?`);
  const clearImages = db.prepare("DELETE FROM product_images WHERE product_id = ?");
  const insImage = db.prepare(`
    INSERT INTO product_images (product_id, srcset, width, height, alt, sort_order, role)
    VALUES (?, ?, ?, ?, ?, ?, 'photo')`);

  tx(() => {
    upCollection.run(COLLECTION.slug, COLLECTION.title, COLLECTION.subtitle, COLLECTION.order);
    data.products.forEach((p, n) => {
      const active = retire || p.active === false ? 0 : 1;
      upProduct.run(p.slug, p.title, p.tag, p.description, COLLECTION.slug, n * 10, active);
      const productId = getProduct.get(p.slug).id;
      upVariant.run(productId, "standard", p.variant);
      const variantId = getVariant.get(productId, "standard").id;
      // KES has 0 decimals, so the shilling price is already minor units.
      upPrice.run(variantId, BASE, p.kes, BASE);
      clearImages.run(productId);
      p.images.forEach((img, i) => {
        insImage.run(productId, JSON.stringify(img.widths), img.natural.w, img.natural.h,
                     img.alt, i * 10);
      });
    });
  });
  // USD/GBP/EUR/AUD prices follow from the stored rates (no network call).
  fx.derivePrices();
  console.log(`[seed] christmas: ${data.products.length} products ${retire ? "retired" : "live"}`);
}

if (require.main === module) seedChristmas({ retire: process.argv.includes("--retire") });
module.exports = { seedChristmas };
