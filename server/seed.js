"use strict";

/**
 * Load data/catalog.seed.json into the database. Idempotent: re-running
 * refreshes titles, prices and images without disturbing anything else.
 */

const fs = require("node:fs");
const path = require("node:path");
const { db, tx } = require("./db");
const { config } = require("./config");
const { BASE } = require("./money");

const COLLECTION_META = {
  seasonal:          { title: "Seasonal",         subtitle: "This season's arrangements",      order: 10, kind: "physical" },
  "gallery-edit":    { title: "Gallery Edit",     subtitle: "Signature bouquets",              order: 20, kind: "physical" },
  "girlfriends-day": { title: "Girlfriends Day",  subtitle: "Packages made for the occasion",  order: 30, kind: "physical" },
  cakes:             { title: "Cakes",            subtitle: "Bento boxes and celebration cakes", order: 40, kind: "physical" },
  "date-night-stays":{ title: "Date Night Stays", subtitle: "Styled stays, booked by the night", order: 50, kind: "stay" },
};

function seed() {
  const seedPath = path.join(config.dataDir, "catalog.seed.json");
  const data = JSON.parse(fs.readFileSync(seedPath, "utf8"));
  const overrides = JSON.parse(
    fs.readFileSync(path.join(config.dataDir, "image_overrides.json"), "utf8")
  );
  const descriptions = JSON.parse(
    fs.readFileSync(path.join(config.dataDir, "descriptions.json"), "utf8")
  );

  const upCollection = db.prepare(`
    INSERT INTO collections (slug, title, subtitle, sort_order)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(slug) DO UPDATE SET title = excluded.title,
                                    subtitle = excluded.subtitle,
                                    sort_order = excluded.sort_order`);
  const upProduct = db.prepare(`
    INSERT INTO products (slug, title, tag, description, collection, kind, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(slug) DO UPDATE SET title = excluded.title,
                                    tag = excluded.tag,
                                    description = excluded.description,
                                    collection = excluded.collection,
                                    kind = excluded.kind,
                                    sort_order = excluded.sort_order`);
  const getProduct = db.prepare("SELECT id FROM products WHERE slug = ?");
  const upVariant = db.prepare(`
    INSERT INTO variants (product_id, slug, label, sort_order)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(product_id, slug) DO UPDATE SET label = excluded.label,
                                                sort_order = excluded.sort_order`);
  const getVariant = db.prepare("SELECT id FROM variants WHERE product_id = ? AND slug = ?");
  // Only seed the base price; never overwrite a price an admin set by hand.
  const upPrice = db.prepare(`
    INSERT INTO prices (variant_id, currency, amount_minor, source)
    VALUES (?, ?, ?, 'manual')
    ON CONFLICT(variant_id, currency) DO UPDATE SET amount_minor = excluded.amount_minor,
                                                    updated_at = datetime('now')
    WHERE prices.source != 'manual' OR prices.currency = ?`);
  const clearImages = db.prepare("DELETE FROM product_images WHERE product_id = ?");
  const getWorkImage = db.prepare(
    "SELECT srcset, width, height FROM work_images WHERE category = ? AND srcset LIKE ? LIMIT 1");
  const insImage = db.prepare(`
    INSERT INTO product_images (product_id, srcset, width, height, alt, sort_order, role)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);

  tx(() => {
    for (const [slug, meta] of Object.entries(COLLECTION_META)) {
      upCollection.run(slug, meta.title, meta.subtitle, meta.order);
    }

    let n = 0;
    for (const p of data.products) {
      const meta = COLLECTION_META[p.collection];
      if (!meta) throw new Error(`unknown collection "${p.collection}" for ${p.slug}`);

      upProduct.run(p.slug, p.title, p.tag, descriptions[p.slug] || "",
                    p.collection, meta.kind, n * 10);
      const productId = getProduct.get(p.slug).id;

      p.variants.forEach((v, i) => {
        upVariant.run(productId, v.id, v.label, i * 10);
        const variantId = getVariant.get(productId, v.id).id;
        // KES has 0 decimals, so the major-unit price is already minor units.
        upPrice.run(variantId, BASE, v.kes, BASE);
      });

      clearImages.run(productId);
      // A named primary image wins over the gallery's own file order.
      const override = overrides[p.slug] || {};
      const infoIndexes = new Set(override.info || []);
      // Tag roles against the *imported* index before any reordering, so an
      // `info` index in the override always means the same file.
      const images = p.images.map((img, i) => ({
        ...img,
        role: infoIndexes.has(i) ? "info" : "photo",
      }));
      if (Number.isInteger(override.first) && images[override.first]) {
        images.unshift(images.splice(override.first, 1)[0]);
      }
      // Photographs borrowed from the client's event work, for a product whose
      // only imported asset is a price list. They go first: a photo is the
      // picture of the product; the price list is information beside it.
      const borrowed = (override.borrow || []).map((b) => {
        const row = getWorkImage.get(b.work, `%/${b.file}-600.webp%`);
        if (!row) {
          console.warn(`[seed] ${p.slug}: no work image ${b.work}/${b.file} to borrow (seed work first)`);
          return null;
        }
        return { widths: JSON.parse(row.srcset), natural: { w: row.width, h: row.height },
                 role: "photo", alt: b.alt };
      }).filter(Boolean);
      images.unshift(...borrowed);
      images.forEach((img, i) => {
        insImage.run(
          productId,
          JSON.stringify(img.widths),
          img.natural.w,
          img.natural.h,
          img.alt || `${p.title} — ${p.tag}`,
          i * 10,
          img.role
        );
      });
      n++;
    }

    db.prepare("DELETE FROM media").run();
    const insMedia = db.prepare(`
      INSERT INTO media (kind, srcset, poster, title, width, height, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?)`);
    data.gallery.forEach((g, i) => {
      insMedia.run("gallery", JSON.stringify(g.widths), "", "", g.natural.w, g.natural.h, i * 10);
    });
    data.videos.forEach((v, i) => {
      insMedia.run("video", JSON.stringify([{ w: 0, src: v.src }]), v.poster, v.title, 0, 0, i * 10);
    });

    console.log(
      `[seed] ${data.products.length} products, ` +
      `${data.gallery.length} gallery images, ${data.videos.length} videos`
    );
  });
}

if (require.main === module) seed();
module.exports = { seed };
