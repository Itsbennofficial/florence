"use strict";

const { db } = require("./db");

/**
 * Read helpers. Each returns plain objects shaped for the templates, with the
 * price range already resolved for the requested currency.
 */

const LIST_SQL = `
  SELECT p.id, p.slug, p.title, p.tag, p.badge, p.collection, p.kind,
         MIN(pr.amount_minor) AS from_minor,
         MAX(pr.amount_minor) AS to_minor,
         -- Cheapest printed size, for card tiles: the eCard is cheaper and
         -- is not printed.
         MIN(CASE WHEN v.slug <> 'ecard' THEN pr.amount_minor END) AS print_from_minor,
         (SELECT srcset FROM product_images i WHERE i.product_id = p.id
            AND i.role = 'photo' ORDER BY i.sort_order LIMIT 1) AS srcset,
         (SELECT alt FROM product_images i WHERE i.product_id = p.id
            AND i.role = 'photo' ORDER BY i.sort_order LIMIT 1) AS alt
  FROM products p
  JOIN variants v ON v.product_id = p.id AND v.active = 1
  JOIN prices pr ON pr.variant_id = v.id AND pr.currency = ?
  WHERE p.active = 1`;

function productsByCollection(collection, currency, limit = 24) {
  return db.prepare(`${LIST_SQL} AND p.collection = ?
                     GROUP BY p.id ORDER BY p.sort_order LIMIT ?`)
    .all(currency, collection, limit);
}

/** Named products in the order given, for a curated rail. Unknown slugs are skipped. */
function productsBySlugs(slugs, currency) {
  if (!slugs.length) return [];
  const rows = db.prepare(`${LIST_SQL} AND p.slug IN (${slugs.map(() => "?").join(",")})
                           GROUP BY p.id`).all(currency, ...slugs);
  const bySlug = new Map(rows.map((r) => [r.slug, r]));
  return slugs.map((slug) => bySlug.get(slug)).filter(Boolean);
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

/**
 * A single product with its variants, prices and images. Returns null if the
 * product is missing or inactive.
 */
function productBySlug(slug, currency) {
  const product = db.prepare(`
    SELECT p.id, p.slug, p.title, p.tag, p.description, p.kind, p.badge,
           p.collection, c.title AS collection_title
    FROM products p JOIN collections c ON c.slug = p.collection
    WHERE p.slug = ? AND p.active = 1`).get(slug);
  if (!product) return null;

  product.variants = db.prepare(`
    SELECT v.id, v.slug, v.label, pr.amount_minor
    FROM variants v
    LEFT JOIN prices pr ON pr.variant_id = v.id AND pr.currency = ?
    WHERE v.product_id = ? AND v.active = 1
    ORDER BY v.sort_order`).all(currency, product.id);

  product.images = db.prepare(`
    SELECT srcset, width, height, alt FROM product_images
    WHERE product_id = ? ORDER BY sort_order`).all(product.id);

  const priced = product.variants.filter((v) => v.amount_minor !== null);
  product.from_minor = priced.length ? Math.min(...priced.map((v) => v.amount_minor)) : null;
  product.to_minor = priced.length ? Math.max(...priced.map((v) => v.amount_minor)) : null;

  return product;
}

/** Look a variant up by product slug and variant slug, for add-to-cart. */
function variantId(productSlug, variantSlug) {
  const row = db.prepare(`
    SELECT v.id FROM variants v JOIN products p ON p.id = v.product_id
    WHERE p.slug = ? AND v.slug = ? AND v.active = 1 AND p.active = 1`)
    .get(productSlug, variantSlug);
  return row ? row.id : null;
}

/** Collections with a cover image and a product count, for the index page. */
function collectionsWithCovers(currency) {
  return db.prepare(`
    SELECT c.slug, c.title, c.subtitle,
           COUNT(DISTINCT p.id) AS product_count,
           (SELECT i.srcset FROM product_images i
              JOIN products p2 ON p2.id = i.product_id
             WHERE p2.collection = c.slug AND p2.active = 1 AND i.role = 'photo'
             ORDER BY p2.sort_order, i.sort_order LIMIT 1) AS srcset,
           MIN(pr.amount_minor) AS from_minor
    FROM collections c
    LEFT JOIN products p ON p.collection = c.slug AND p.active = 1
    LEFT JOIN variants v ON v.product_id = p.id AND v.active = 1
    LEFT JOIN prices pr ON pr.variant_id = v.id AND pr.currency = ?
    WHERE c.active = 1
    GROUP BY c.slug
    HAVING product_count > 0
    ORDER BY c.sort_order`).all(currency);
}

function collectionBySlug(slug) {
  return db.prepare(`SELECT slug, title, subtitle FROM collections
                     WHERE slug = ? AND active = 1`).get(slug) || null;
}

/* --- Cards ---------------------------------------------------------------- */

/**
 * A card template with its pages and each page's zones — the layout the editor
 * renders and the validator checks a design against.
 */
/**
 * A card template, resolved for one set of layout choices.
 *
 * `choices` maps a page slug to a layout slug. Each page comes back with every
 * layout it offers (each carrying its own zones) *and* a flat `zones` array for
 * the chosen one — so the renderer, the validator and the rasteriser all keep
 * reading `page.zones` and need no knowledge of layouts, while the editor has
 * everything it needs to switch between them without another round trip.
 *
 * An unknown or retired layout slug falls back to the default rather than
 * erroring: a design saved against a layout that has since been withdrawn
 * should still open.
 */
function cardTemplate(slug, choices = {}) {
  const t = db.prepare(`
    SELECT ct.id, ct.slug, ct.title, ct.occasion, ct.width_mm, ct.height_mm,
           ct.bleed_mm, ct.safe_mm, ct.text_ink, ct.product_id, p.slug AS product_slug
    FROM card_templates ct
    LEFT JOIN products p ON p.id = ct.product_id
    WHERE ct.slug = ? AND ct.active = 1`).get(slug);
  if (!t) return null;

  t.pages = db.prepare(`
    SELECT id, slug, label, background, background_color, editable
    FROM card_pages WHERE template_id = ? ORDER BY sort_order`).all(t.id);

  const layoutsFor = db.prepare(`
    SELECT id, slug, label, is_default FROM card_layouts
    WHERE page_id = ? ORDER BY sort_order, id`);
  const zonesFor = db.prepare(`
    SELECT id, kind, x_mm, y_mm, w_mm, h_mm, rotation, constraints, placeholder, required
    FROM card_zones WHERE layout_id = ? ORDER BY sort_order, id`);

  for (const page of t.pages) {
    page.editable = !!page.editable;
    page.layouts = layoutsFor.all(page.id).map((l) => ({
      slug: l.slug,
      label: l.label,
      is_default: !!l.is_default,
      zones: zonesFor.all(l.id).map(hydrateZone),
    }));

    const wanted = choices[page.slug];
    const chosen = page.layouts.find((l) => l.slug === wanted)
      || page.layouts.find((l) => l.is_default)
      || page.layouts[0]
      || { slug: "as-designed", label: "As designed", zones: [] };

    page.layout = chosen.slug;
    page.layout_label = chosen.label;
    page.zones = chosen.zones;
  }
  return t;
}

function hydrateZone(z) {
  return { ...z, required: !!z.required, constraints: JSON.parse(z.constraints || "{}") };
}

/** The layout slugs a template actually offers, as { pageSlug: [slug, ...] }. */
function cardLayoutSlugs(templateSlug) {
  const rows = db.prepare(`
    SELECT cp.slug AS page, cl.slug AS layout, cl.is_default
    FROM card_layouts cl
    JOIN card_pages cp ON cp.id = cl.page_id
    JOIN card_templates ct ON ct.id = cp.template_id
    WHERE ct.slug = ? ORDER BY cp.sort_order, cl.sort_order`).all(templateSlug);
  const out = {};
  for (const r of rows) {
    out[r.page] = out[r.page] || { all: [], default: null };
    out[r.page].all.push(r.layout);
    if (r.is_default) out[r.page].default = r.layout;
  }
  return out;
}

/** Every card template, with its cheapest price, for the /cards index. */
function cardTemplates(currency, { category = null, limit = 200 } = {}) {
  const rows = db.prepare(`
    SELECT ct.slug, ct.title, ct.occasion, ct.width_mm, ct.height_mm, ct.text_ink,
           p.slug AS product_slug,
           MIN(pr.amount_minor) AS from_minor,
           -- The cheapest *printed* size. The eCard is the cheapest variant and
           -- is not printed, so "printed from" must skip it.
           MIN(CASE WHEN v.slug <> 'ecard' THEN pr.amount_minor END) AS print_from_minor,
           (SELECT srcset FROM product_images i WHERE i.product_id = p.id
              AND i.role = 'photo' ORDER BY i.sort_order LIMIT 1) AS srcset,
           (SELECT alt FROM product_images i WHERE i.product_id = p.id
              AND i.role = 'photo' ORDER BY i.sort_order LIMIT 1) AS alt,
           -- Photo slots in the *default* layout only. Counting across every
           -- alternate layout summed the same page several times over and
           -- advertised "12 photo spots" on an A6 card.
           (SELECT COUNT(*) FROM card_zones z
              JOIN card_layouts cl ON cl.id = z.layout_id
              JOIN card_pages cp ON cp.id = cl.page_id
             WHERE cp.template_id = ct.id AND cl.is_default = 1
               AND z.kind = 'photo') AS photo_zones
    FROM card_templates ct
    LEFT JOIN products p ON p.id = ct.product_id
    LEFT JOIN variants v ON v.product_id = p.id AND v.active = 1
    LEFT JOIN prices pr ON pr.variant_id = v.id AND pr.currency = ?
    ${category ? `JOIN card_template_categories tc
       ON tc.template_slug = ct.slug AND tc.category_slug = ?` : ""}
    WHERE ct.active = 1
    GROUP BY ct.id
    ORDER BY ct.sort_order
    LIMIT ?`).all(...(category ? [currency, category, limit] : [currency, limit]));
  return rows;
}

/** The card taxonomy, grouped by kind, each with how many live templates it holds. */
function cardCategories() {
  const rows = db.prepare(`
    SELECT c.*, (SELECT COUNT(*) FROM card_template_categories tc
                  JOIN card_templates ct ON ct.slug = tc.template_slug AND ct.active = 1
                 WHERE tc.category_slug = c.slug) AS count
    FROM card_categories c WHERE c.active = 1 ORDER BY c.sort_order`).all();
  const out = { occasion: [], format: [], trait: [] };
  for (const r of rows) (out[r.kind] || (out[r.kind] = [])).push(r);
  return out;
}

/** Every template→category link, for grouping the hub in memory. */
function cardTemplateCategoryLinks() {
  return db.prepare(`
    SELECT tc.template_slug, tc.category_slug
    FROM card_template_categories tc
    JOIN card_templates ct ON ct.slug = tc.template_slug AND ct.active = 1
    ORDER BY ct.sort_order`).all();
}

function cardCategory(slug) {
  return db.prepare("SELECT * FROM card_categories WHERE slug = ? AND active = 1").get(slug) || null;
}

/** The template a card product sells, if any. */
function cardTemplateForProduct(productSlug) {
  const row = db.prepare(`
    SELECT ct.slug FROM card_templates ct
    JOIN products p ON p.id = ct.product_id
    WHERE p.slug = ? AND ct.active = 1`).get(productSlug);
  return row ? cardTemplate(row.slug) : null;
}

/* --- Event work ----------------------------------------------------------- */

// A parent with no photographs of its own (events, which is only the sum of
// its cases) leads with its first child's featured picture rather than a grey
// box: own images first, then the children's, featured first in each.
const HERO_SQL = `
  SELECT i.srcset, i.width, i.height, i.shape, i.alt FROM work_images i
  LEFT JOIN work_categories c ON c.slug = i.category
  WHERE i.category = ? OR c.parent = ?
  ORDER BY (i.category = ?) DESC, i.featured DESC, c.sort_order, i.sort_order LIMIT 1`;

function hydrateImage(row) {
  return row ? { ...row, srcset: row.srcset } : null;
}

/**
 * Work categories of a kind, each with the image that leads it.
 *
 * A case study borrows nothing from its parent: it has its own photographs, so
 * the hero query is the same either way.
 */
/** The URL a work category is served at: its section picks the prefix. */
function workHref(c) {
  return `${c.section === "work" ? "/work-with-us" : "/occasions"}/${c.slug}`;
}

function workCategories(kind = null, section = null) {
  const where = ["active = 1"];
  const args = [];
  if (kind) { where.push("kind = ?"); args.push(kind); }
  if (section) { where.push("section = ?"); args.push(section); }
  const rows = db.prepare(
    `SELECT * FROM work_categories WHERE ${where.join(" AND ")} ORDER BY sort_order`).all(...args);

  const hero = db.prepare(HERO_SQL);
  const count = db.prepare("SELECT COUNT(*) AS n FROM work_images WHERE category = ?");

  return rows.map((c) => ({
    ...c,
    href: workHref(c),
    made: safeList(c.made),
    hero: hydrateImage(hero.get(c.slug, c.slug, c.slug)),
    image_count: count.get(c.slug).n,
  }));
}

/** One category, with every photograph and — for a service — its case studies. */
function workCategory(slug) {
  const c = db.prepare("SELECT * FROM work_categories WHERE slug = ? AND active = 1").get(slug);
  if (!c) return null;

  const images = db.prepare(
    "SELECT * FROM work_images WHERE category = ? ORDER BY sort_order").all(slug);

  const children = db.prepare(
    "SELECT * FROM work_categories WHERE parent = ? AND active = 1 ORDER BY sort_order").all(slug);

  const hero = db.prepare(HERO_SQL);
  const count = db.prepare("SELECT COUNT(*) AS n FROM work_images WHERE category = ?");

  return {
    ...c,
    href: workHref(c),
    made: safeList(c.made),
    images,
    // A service page shows its own photographs; the events page has none of
    // its own and shows its cases' instead, which is why this is not empty for
    // a parent with no images.
    children: children.map((k) => ({
      ...k,
      href: workHref(k),
      made: safeList(k.made),
      hero: hydrateImage(hero.get(k.slug, k.slug, k.slug)),
      image_count: count.get(k.slug).n,
    })),
    parent_category: c.parent
      ? withHref(db.prepare("SELECT slug, title, section FROM work_categories WHERE slug = ?").get(c.parent))
      : null,
  };
}

function withHref(c) {
  return c ? { ...c, href: workHref(c) } : null;
}

function safeList(raw) {
  try {
    const v = JSON.parse(raw || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

module.exports = {
  productsBySlugs, workHref,
  productsByCollection, allProducts, collections, media, videosByFile,
  productBySlug, variantId, collectionsWithCovers, collectionBySlug,
  cardTemplate, cardLayoutSlugs, cardTemplates, cardTemplateForProduct,
  cardCategories, cardCategory, cardTemplateCategoryLinks,
  workCategories, workCategory,
};
