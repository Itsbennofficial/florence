"use strict";

/**
 * Seed the card templates, their pages and zones, and the products/variants
 * that price them. Idempotent: re-running refreshes layouts in place.
 *
 * Card sizes are ordinary product variants, so multi-currency pricing, the
 * cart and (later) checkout need no card-specific cases.
 */

const fs = require("node:fs");
const path = require("node:path");
const { db, tx } = require("./db");
const { config } = require("./config");
const { BASE } = require("./money");

const CARDS_COLLECTION = "cards";

function seedCards() {
  const data = JSON.parse(
    fs.readFileSync(path.join(config.dataDir, "card_templates.json"), "utf8")
  );
  const { reference_mm: ref, sizes, templates, layout_shapes: shapes } = data;

  const upCollection = db.prepare(`
    INSERT INTO collections (slug, title, subtitle, sort_order)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(slug) DO UPDATE SET title = excluded.title,
                                    subtitle = excluded.subtitle,
                                    sort_order = excluded.sort_order`);

  const upProduct = db.prepare(`
    INSERT INTO products (slug, title, tag, description, collection, kind, sort_order)
    VALUES (?, ?, ?, ?, ?, 'card', ?)
    ON CONFLICT(slug) DO UPDATE SET title = excluded.title,
                                    tag = excluded.tag,
                                    description = excluded.description,
                                    collection = excluded.collection,
                                    kind = 'card',
                                    sort_order = excluded.sort_order`);
  const getProduct = db.prepare("SELECT id FROM products WHERE slug = ?");

  const upVariant = db.prepare(`
    INSERT INTO variants (product_id, slug, label, sort_order)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(product_id, slug) DO UPDATE SET label = excluded.label,
                                                sort_order = excluded.sort_order`);
  const getVariant = db.prepare("SELECT id FROM variants WHERE product_id = ? AND slug = ?");
  const upPrice = db.prepare(`
    INSERT INTO prices (variant_id, currency, amount_minor, source)
    VALUES (?, ?, ?, 'manual')
    ON CONFLICT(variant_id, currency) DO UPDATE SET amount_minor = excluded.amount_minor,
                                                    updated_at = datetime('now')`);

  const upTemplate = db.prepare(`
    INSERT INTO card_templates (slug, title, occasion, width_mm, height_mm, product_id, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(slug) DO UPDATE SET title = excluded.title,
                                    occasion = excluded.occasion,
                                    width_mm = excluded.width_mm,
                                    height_mm = excluded.height_mm,
                                    product_id = excluded.product_id,
                                    sort_order = excluded.sort_order`);
  const getTemplate = db.prepare("SELECT id FROM card_templates WHERE slug = ?");

  const upPage = db.prepare(`
    INSERT INTO card_pages (template_id, slug, label, background_color, editable, sort_order)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(template_id, slug) DO UPDATE SET label = excluded.label,
                                                 background_color = excluded.background_color,
                                                 editable = excluded.editable,
                                                 sort_order = excluded.sort_order`);
  const getPage = db.prepare("SELECT id FROM card_pages WHERE template_id = ? AND slug = ?");

  const upLayout = db.prepare(`
    INSERT INTO card_layouts (page_id, slug, label, is_default, sort_order)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(page_id, slug) DO UPDATE SET label = excluded.label,
                                             is_default = excluded.is_default,
                                             sort_order = excluded.sort_order`);
  const getLayout = db.prepare("SELECT id FROM card_layouts WHERE page_id = ? AND slug = ?");

  // Zones are replaced wholesale per layout: they are layout, not user data,
  // and a stale zone left behind would be an invisible slot on a live card.
  // Deleting a layout the JSON no longer lists would orphan any design that
  // chose it, so layouts are only ever added or updated in place — a layout is
  // retired by removing it from the page's list, which stops it being offered
  // without invalidating a card someone already bought.
  const clearZones = db.prepare("DELETE FROM card_zones WHERE layout_id = ?");
  const insZone = db.prepare(`
    INSERT INTO card_zones
      (page_id, layout_id, kind, x_mm, y_mm, w_mm, h_mm, rotation, constraints,
       placeholder, required, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);

  /** Write one layout and its zones. */
  function writeLayout(pageId, slug, label, isDefault, order, zones) {
    upLayout.run(pageId, slug, label, isDefault ? 1 : 0, order);
    const layoutId = getLayout.get(pageId, slug).id;
    clearZones.run(layoutId);
    zones.forEach((z, zi) => {
      insZone.run(pageId, layoutId, z.kind, z.x_mm, z.y_mm, z.w_mm, z.h_mm,
                  z.rotation || 0, JSON.stringify(z.constraints || {}),
                  z.placeholder || "", z.required ? 1 : 0, zi * 10);
    });
    return layoutId;
  }

  tx(() => {
    upCollection.run(CARDS_COLLECTION, "Personalised Cards",
                     "Design it yourself, preview it, then send it", 25);

    templates.forEach((t, ti) => {
      const productSlug = `card-${t.slug}`;
      const description =
        `Design this card yourself: choose the words, add your photos and stickers, ` +
        `then see exactly how it prints before you send it. Send it on its own or ` +
        `with flowers.`;
      upProduct.run(productSlug, t.title, t.occasion, description, CARDS_COLLECTION, ti * 10);
      const productId = getProduct.get(productSlug).id;

      sizes.forEach((s, si) => {
        upVariant.run(productId, s.slug, s.label, si * 10);
        const variantId = getVariant.get(productId, s.slug).id;
        // KES has no minor unit, so the major-unit price is already minor units.
        upPrice.run(variantId, BASE, s.kes);
      });

      upTemplate.run(t.slug, t.title, t.occasion, ref.w, ref.h, productId, ti * 10);
      const templateId = getTemplate.get(t.slug).id;

      t.pages.forEach((p, pi) => {
        upPage.run(templateId, p.slug, p.label, p.bg || "#ffffff",
                   p.editable === undefined ? 1 : p.editable, pi * 10);
        const pageId = getPage.get(templateId, p.slug).id;

        // The page's own zones are its default layout. Alternates come from
        // the shared shapes it names, which carry geometry and constraints
        // only — the colours and the wording stay with the template.
        writeLayout(pageId, "as-designed", "As designed", true, 0, p.zones || []);
        (p.layouts || []).forEach((shapeSlug, li) => {
          const shape = shapes[shapeSlug];
          if (!shape) throw new Error(`unknown layout shape ${shapeSlug}`);
          writeLayout(pageId, shapeSlug, shape.label, false, (li + 1) * 10, shape.zones);
        });
      });
    });

    const counts = {
      templates: db.prepare("SELECT COUNT(*) c FROM card_templates").get().c,
      pages: db.prepare("SELECT COUNT(*) c FROM card_pages").get().c,
      layouts: db.prepare("SELECT COUNT(*) c FROM card_layouts").get().c,
      zones: db.prepare("SELECT COUNT(*) c FROM card_zones").get().c,
    };
    console.log(`[seed-cards] ${counts.templates} templates, ${counts.pages} pages, ` +
                `${counts.layouts} layouts, ${counts.zones} zones, ` +
                `${sizes.length} sizes each`);
  });
}

if (require.main === module) seedCards();
module.exports = { seedCards, CARDS_COLLECTION };
