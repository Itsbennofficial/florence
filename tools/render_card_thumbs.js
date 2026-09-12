"use strict";

/**
 * Render every card template's front to a product image.
 *
 * Card products had no product_images rows at all, so every card was a grey
 * box in the collections grid, the related-products rail, the cart and all
 * through checkout. Rather than draw a separate thumbnail, this renders the
 * card itself through the same renderer the editor and the print file use —
 * so the tile *is* the card, and stays correct automatically when artwork or
 * layouts change.
 *
 * The greeting is filled with the template's own placeholder text, so a tile
 * reads as a finished card rather than an empty one.
 *
 *   node tools/render_card_thumbs.js            # every template
 *   node tools/render_card_thumbs.js wedding-arch birthday-balloons
 */

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const { db, tx } = require("../server/db");
const { config } = require("../server/config");
const q = require("../server/queries");
const model = require("../server/card/model");
const raster = require("../server/card/raster");

const OUT = path.join(config.publicDir, "img", "products");
const WIDTHS = [600, 1000, 1600];
const MAGICK = process.env.MAGICK_BIN || "/usr/bin/magick";

/** A document with every default text zone showing its placeholder. */
function sampleDoc(template) {
  const doc = model.emptyDoc(template);
  for (const page of template.pages) {
    if (!page.editable) continue;
    doc.pages[page.slug] = page.zones
      .filter((z) => z.kind === "text" && z.placeholder)
      .map((z) => ({
        zone: z.id,
        kind: "text",
        text: z.placeholder,
        font: (z.constraints.fonts || ["oswald"])[0],
        size_pt: z.constraints.size_pt || 22,
        color: template.text_ink || "ink",
        align: z.constraints.align || "center",
      }));
  }
  return model.normalizeDoc(doc, template).doc;
}

async function renderOne(slug) {
  const template = q.cardTemplate(slug);
  if (!template || !template.product_slug) return null;
  const productId = db.prepare("SELECT id FROM products WHERE slug = ?").get(template.product_slug)?.id;
  if (!productId) return null;

  const png = await raster.toPng(template, sampleDoc(template), {
    uploads: [],
    target: { width_mm: template.width_mm, height_mm: template.height_mm },
    pages: ["front"],
    dpr: 4,          // 105mm at 96dpi is 397px; ×4 gives a 1600-wide source
    gap_mm: 0,
  });

  const dir = path.join(OUT, template.product_slug);
  fs.mkdirSync(dir, { recursive: true });
  const src = path.join(dir, "front.png");
  fs.writeFileSync(src, png);

  const srcset = [];
  for (const w of WIDTHS) {
    const out = path.join(dir, `01-${w}.webp`);
    execFileSync(MAGICK, [src, "-strip", "-resize", `${w}x${w}>`, "-quality", "84", out]);
    srcset.push({ w, src: `/img/products/${template.product_slug}/01-${w}.webp` });
  }
  const dims = execFileSync(MAGICK, [src, "-format", "%w %h", "info:"]).toString().trim().split(/\s+/);
  fs.unlinkSync(src);

  tx(() => {
    // One image per card product, replaced in place. Cards have exactly one
    // rendered face; anything else here is stale.
    db.prepare("DELETE FROM product_images WHERE product_id = ?").run(productId);
    db.prepare(`
      INSERT INTO product_images (product_id, srcset, width, height, alt, sort_order, role)
      VALUES (?, ?, ?, ?, ?, 0, 'photo')`
    ).run(productId, JSON.stringify(srcset), Number(dims[0]), Number(dims[1]),
          `${template.title} — a personalised card`);
  });

  return { slug, product: template.product_slug, width: Number(dims[0]) };
}

async function main() {
  const wanted = process.argv.slice(2);
  const slugs = wanted.length
    ? wanted
    : db.prepare("SELECT slug FROM card_templates WHERE active = 1 ORDER BY sort_order").all()
      .map((r) => r.slug);

  let n = 0;
  for (const slug of slugs) {
    const r = await renderOne(slug);
    if (r) { n++; process.stdout.write(`  ${r.product.padEnd(28)} ${r.width}px\n`); }
    else process.stdout.write(`  ${slug.padEnd(28)} skipped (no product)\n`);
  }
  console.log(`[thumbs] ${n} card thumbnails rendered`);
}

main().catch((err) => { console.error(err); process.exit(1); });
