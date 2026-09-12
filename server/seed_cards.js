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
const fx = require("./fx");

const CARDS_COLLECTION = "cards";

function seedCards() {
  const data = JSON.parse(
    fs.readFileSync(path.join(config.dataDir, "card_templates.json"), "utf8")
  );
  const { reference_mm: ref, sizes, layout_shapes: shapes } = data;

  // Two sources of templates. card_templates.json holds the hand-made ones and
  // the shared layout shapes; card_designs.json is written by
  // tools/make_card_art.py and carries the generated artwork. Merged here so
  // the rest of the seed treats them identically — a designed card is not a
  // different kind of thing from a hand-laid one.
  const generatedPath = path.join(config.dataDir, "card_designs.json");
  const generated = fs.existsSync(generatedPath)
    ? JSON.parse(fs.readFileSync(generatedPath, "utf8")).templates
    : [];
  const templates = [...data.templates, ...generated];

  const taxonomy = JSON.parse(
    fs.readFileSync(path.join(config.dataDir, "card_categories.json"), "utf8")
  );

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
    INSERT INTO variants (product_id, slug, label, sort_order, width_mm, height_mm, active)
    VALUES (?, ?, ?, ?, ?, ?, 1)
    ON CONFLICT(product_id, slug) DO UPDATE SET label = excluded.label,
                                                sort_order = excluded.sort_order,
                                                width_mm = excluded.width_mm,
                                                height_mm = excluded.height_mm,
                                                active = 1`);
  // A size that no longer applies to a template is switched off, not deleted:
  // an order line still points at it.
  const retireVariants = db.prepare(`
    UPDATE variants SET active = 0 WHERE product_id = ? AND slug NOT IN (
      SELECT value FROM json_each(?))`);
  const getVariant = db.prepare("SELECT id FROM variants WHERE product_id = ? AND slug = ?");
  const upPrice = db.prepare(`
    INSERT INTO prices (variant_id, currency, amount_minor, source)
    VALUES (?, ?, ?, 'manual')
    ON CONFLICT(variant_id, currency) DO UPDATE SET amount_minor = excluded.amount_minor,
                                                    updated_at = datetime('now')`);

  const upTemplate = db.prepare(`
    INSERT INTO card_templates
      (slug, title, occasion, width_mm, height_mm, product_id, sort_order, text_ink)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(slug) DO UPDATE SET title = excluded.title,
                                    text_ink = excluded.text_ink,
                                    occasion = excluded.occasion,
                                    width_mm = excluded.width_mm,
                                    height_mm = excluded.height_mm,
                                    product_id = excluded.product_id,
                                    sort_order = excluded.sort_order`);
  const getTemplate = db.prepare("SELECT id FROM card_templates WHERE slug = ?");

  const upPage = db.prepare(`
    INSERT INTO card_pages
      (template_id, slug, label, background_color, background, editable, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(template_id, slug) DO UPDATE SET label = excluded.label,
                                                 background_color = excluded.background_color,
                                                 background = excluded.background,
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

  // Zones are updated *in place*, keyed by their slot within the layout, and
  // never deleted-and-reinserted. A design references its zones by id, so
  // renumbering them on a re-seed would invalidate every saved design and make
  // an already-ordered card print blank. Only zones past the end of the new
  // list are removed, which is the one case where a slot genuinely went away.
  //
  // Layouts are likewise only added or updated: a layout is retired by taking
  // it out of the page's list, which stops it being offered without breaking a
  // card someone already bought.
  const upZone = db.prepare(`
    INSERT INTO card_zones
      (page_id, layout_id, kind, x_mm, y_mm, w_mm, h_mm, rotation, constraints,
       placeholder, required, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(layout_id, sort_order) DO UPDATE SET
      page_id = excluded.page_id,
      kind = excluded.kind,
      x_mm = excluded.x_mm, y_mm = excluded.y_mm,
      w_mm = excluded.w_mm, h_mm = excluded.h_mm,
      rotation = excluded.rotation,
      constraints = excluded.constraints,
      placeholder = excluded.placeholder,
      required = excluded.required`);
  const trimZones = db.prepare(
    "DELETE FROM card_zones WHERE layout_id = ? AND sort_order >= ?");

  /** Write one layout and its zones, keeping every existing zone's id. */
  function writeLayout(pageId, slug, label, isDefault, order, zones) {
    upLayout.run(pageId, slug, label, isDefault ? 1 : 0, order);
    const layoutId = getLayout.get(pageId, slug).id;
    zones.forEach((z, zi) => {
      upZone.run(pageId, layoutId, z.kind, z.x_mm, z.y_mm, z.w_mm, z.h_mm,
                 z.rotation || 0, JSON.stringify(z.constraints || {}),
                 z.placeholder || "", z.required ? 1 : 0, zi * 10);
    });
    trimZones.run(layoutId, zones.length * 10);
    return layoutId;
  }

  const upCategory = db.prepare(`
    INSERT INTO card_categories (slug, title, kind, blurb, sort_order, active)
    VALUES (?, ?, ?, ?, ?, 1)
    ON CONFLICT(slug) DO UPDATE SET title = excluded.title,
                                    kind = excluded.kind,
                                    blurb = excluded.blurb,
                                    sort_order = excluded.sort_order,
                                    active = 1`);
  const linkCategory = db.prepare(`
    INSERT OR IGNORE INTO card_template_categories (template_slug, category_slug)
    VALUES (?, ?)`);
  const clearTemplateCategories = db.prepare(
    "DELETE FROM card_template_categories WHERE template_slug = ?");
  const knownCategories = new Set();

  tx(() => {
    upCollection.run(CARDS_COLLECTION, "Personalised Cards",
                     "Design it yourself, preview it, then send it", 25);

    // Categories first, so a template can be linked to one in the same pass.
    let order = 0;
    for (const [kind, key] of [["occasion", "occasions"], ["format", "formats"],
                               ["trait", "traits"]]) {
      for (const c of taxonomy[key] || []) {
        upCategory.run(c.slug, c.title, kind, c.blurb || "", order += 10);
        knownCategories.add(c.slug);
      }
    }

    templates.forEach((t, ti) => {
      const productSlug = `card-${t.slug}`;
      const description =
        `Design this card yourself: choose the words, add your photos and stickers, ` +
        `then see exactly how it prints before you send it. Send it on its own or ` +
        `with flowers.`;
      upProduct.run(productSlug, t.title, t.occasion, description, CARDS_COLLECTION, ti * 10);
      const productId = getProduct.get(productSlug).id;

      // The template's own trim: the shared reference unless it says otherwise
      // (postcards are landscape). It is offered at every size of the same
      // aspect, and listed under each of those sizes' format categories.
      const w = t.w_mm || ref.w;
      const h = t.h_mm || ref.h;
      const aspect = w > h ? "landscape" : "portrait";
      const offered = sizes.filter((s) => s.aspect === aspect);
      offered.forEach((s, si) => {
        upVariant.run(productId, s.slug, s.label, si * 10, s.w_mm, s.h_mm);
        const variantId = getVariant.get(productId, s.slug).id;
        // KES has no minor unit, so the major-unit price is already minor units.
        upPrice.run(variantId, BASE, s.kes);
      });
      retireVariants.run(productId, JSON.stringify(offered.map((s) => s.slug)));

      upTemplate.run(t.slug, t.title, t.occasion, w, h, productId, ti * 10,
                     t.text_ink || "ink");
      const templateId = getTemplate.get(t.slug).id;

      // Which categories this template is listed under. Replaced wholesale:
      // membership is a fact about the template, not user data.
      clearTemplateCategories.run(t.slug);
      const formatCats = offered.map((s) => s.category).filter(Boolean);
      // Group signing needs an inside page to lay signatures on; a video
      // message needs a back to print the QR on. Any card that has them
      // can be one, so the traits are derived rather than hand-listed.
      const featureCats = [];
      if (t.pages.some((p) => p.slug === "inside-left")) featureCats.push("group-cards");
      if (t.pages.some((p) => p.slug === "back")) featureCats.push("video-cards");
      for (const c of [...(t.categories || []), ...formatCats, ...featureCats]) {
        if (knownCategories.has(c)) linkCategory.run(t.slug, c);
        else console.warn(`[seed-cards] ${t.slug}: unknown category ${c}`);
      }

      t.pages.forEach((p, pi) => {
        // `art` is the page's artwork — an SVG path under /img/card-art. The
        // column is called background for historical reasons.
        upPage.run(templateId, p.slug, p.label, p.bg || "#ffffff", p.art || "",
                   p.editable === undefined ? 1 : p.editable, pi * 10);
        const pageId = getPage.get(templateId, p.slug).id;

        // The page's own zones are its default layout. Alternates come from
        // the shared shapes it names, which carry geometry and constraints
        // only — the colours and the wording stay with the template.
        //
        // A page with no zones of its own gets no "as designed" layout: it
        // would be an empty duplicate of "blank", and offering the same thing
        // twice under two names is worse than offering it once.
        const own = p.zones || [];
        if (own.length) writeLayout(pageId, "as-designed", "As designed", true, 0, own);

        (p.layouts || []).forEach((shapeSlug, li) => {
          const shape = shapes[shapeSlug];
          if (!shape) throw new Error(`unknown layout shape ${shapeSlug}`);
          // With no arrangement of its own, the first one listed is the default.
          writeLayout(pageId, shapeSlug, shape.label, !own.length && li === 0,
                      (li + 1) * 10, shape.zones);
        });
      });
    });

    const counts = {
      templates: db.prepare("SELECT COUNT(*) c FROM card_templates").get().c,
      pages: db.prepare("SELECT COUNT(*) c FROM card_pages").get().c,
      layouts: db.prepare("SELECT COUNT(*) c FROM card_layouts").get().c,
      zones: db.prepare("SELECT COUNT(*) c FROM card_zones").get().c,
      categories: db.prepare("SELECT COUNT(*) c FROM card_categories").get().c,
      links: db.prepare("SELECT COUNT(*) c FROM card_template_categories").get().c,
    };
    console.log(`[seed-cards] ${counts.templates} templates, ${counts.pages} pages, ` +
                `${counts.layouts} layouts, ${counts.zones} zones, ` +
                `${counts.categories} categories (${counts.links} links), ` +
                `${sizes.length} sizes each`);
  });

  // Only the base price is seeded above, so a newly added card has a price in
  // KES and in nothing else — and a visitor in any other currency sees it as
  // unpriced. Deriving here is what makes seeding a card sufficient on its own,
  // rather than something that silently needs a separate FX run afterwards.
  const derived = fx.derivePrices();
  if (derived) console.log(`[seed-cards] derived ${derived} prices from FX`);
}

if (require.main === module) seedCards();
module.exports = { seedCards, CARDS_COLLECTION };
