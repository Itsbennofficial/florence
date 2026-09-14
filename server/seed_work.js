"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { db, tx } = require("./db");
const { config } = require("./config");

/**
 * Seed Florence's event work: the categories and their photographs.
 *
 * Two files feed this. `work.json` is the image manifest the importer writes
 * and is regenerated whenever the photographs change; `work.content.json` is
 * the writing, kept by hand. Splitting them means re-importing photographs
 * never overwrites the copy, and editing the copy never needs the source
 * images to be present.
 *
 * Idempotent. Images are keyed by category and position, so re-running
 * updates them in place rather than renumbering — the same discipline the card
 * zones needed, and for a related reason: a featured image is referenced by
 * position and a renumbering would silently move it.
 */

function readJson(name) {
  return JSON.parse(fs.readFileSync(path.join(config.dataDir, name), "utf8"));
}

/**
 * Alt text for a photograph in a category.
 *
 * Generic per category rather than invented per image: a wrong specific
 * description is worse for a screen reader than an honest general one, and
 * nobody has described these 125 photographs individually. The few that are
 * featured get their own line from the content file where one is given.
 */
const ALT = {
  weddings: "A Florence wedding: ceremony flowers, reception tables and the cake",
  "wedding-cakes": "A tiered wedding cake dressed in fresh roses",
  celebrations: "A birthday setup: balloon numbers, a greenery wall and flowers",
  "airport-welcomes": "A welcome bouquet handed over at the airport",
  "am-beats": "Guests at the AM Beats activation wearing Florence wrist corsages",
  sandwich: "Guests at Sandwich wearing Florence wrist corsages",
  "the-alternative": "Guests at The Alternative wearing Florence flower crowns",
  graduations: "A graduation bouquet and flowers for the day",
  corporate: "A Florence gift hamper made for a company",
};

function seedWork() {
  const images = readJson("work.json");
  const content = readJson("work.content.json");

  const upCategory = db.prepare(`
    INSERT INTO work_categories
      (slug, title, kind, kicker, lede, body, client, made, parent, sort_order,
       enquiry_heading, gallery_heading, section, active)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    ON CONFLICT(slug) DO UPDATE SET title = excluded.title,
                                    kind = excluded.kind,
                                    kicker = excluded.kicker,
                                    lede = excluded.lede,
                                    body = excluded.body,
                                    client = excluded.client,
                                    made = excluded.made,
                                    parent = excluded.parent,
                                    sort_order = excluded.sort_order,
                                    enquiry_heading = excluded.enquiry_heading,
                                    gallery_heading = excluded.gallery_heading,
                                    section = excluded.section,
                                    active = 1`);

  // Keyed by category and position so a re-import updates in place. A featured
  // image is named by its position, so renumbering would quietly move it.
  const upImage = db.prepare(`
    INSERT INTO work_images
      (category, sort_order, srcset, width, height, shape, alt, caption, featured)
    VALUES (?, ?, ?, ?, ?, ?, ?, '', ?)
    ON CONFLICT(category, sort_order) DO UPDATE SET srcset = excluded.srcset,
                                                    width = excluded.width,
                                                    height = excluded.height,
                                                    shape = excluded.shape,
                                                    alt = excluded.alt,
                                                    featured = excluded.featured`);
  const trimImages = db.prepare(
    "DELETE FROM work_images WHERE category = ? AND sort_order >= ?");

  let total = 0;
  tx(() => {
    // A category dropped from the content file goes dark rather than away:
    // enquiries still reference it by slug, and a stale page is better as a
    // 404 than a foreign-key error.
    const keep = content.categories.map((c) => c.slug);
    db.prepare(`UPDATE work_categories SET active = 0
                WHERE slug NOT IN (${keep.map(() => "?").join(",")})`).run(...keep);

    for (const c of content.categories) {
      upCategory.run(
        c.slug, c.title, c.kind || "service", c.kicker || "", c.lede || "",
        c.body || "", c.client || "", JSON.stringify(c.made || []),
        c.parent || null, c.sort_order || 0, c.enquiry_heading || "",
        c.gallery_heading || "", c.section === "work" ? "work" : "occasions"
      );

      const list = images[c.slug] || [];
      // Featured order is meaningful: the first is the page's hero, and the
      // rest lead the gallery. Everything else follows in import order.
      const featured = (c.featured || []).filter((n) => n >= 1 && n <= list.length);
      const rank = new Map(featured.map((n, i) => [n, i + 1]));

      const ordered = list
        .map((img, i) => ({ img, n: i + 1 }))
        .sort((a, b) => {
          const ra = rank.get(a.n) || Infinity;
          const rb = rank.get(b.n) || Infinity;
          return ra === rb ? a.n - b.n : ra - rb;
        });

      ordered.forEach(({ img, n }, i) => {
        upImage.run(c.slug, i, JSON.stringify(img.srcset), img.width, img.height,
                    img.shape, ALT[c.slug] || c.title, rank.has(n) ? 1 : 0);
      });
      trimImages.run(c.slug, ordered.length);
      total += ordered.length;

      if (featured.length !== (c.featured || []).length) {
        console.warn(`[seed-work] ${c.slug}: some featured numbers are out of range`);
      }
    }
  });

  const counts = db.prepare(`
    SELECT wc.slug, wc.kind, COUNT(wi.id) AS n
    FROM work_categories wc LEFT JOIN work_images wi ON wi.category = wc.slug
    GROUP BY wc.slug ORDER BY wc.sort_order`).all();

  console.log(`[seed-work] ${counts.length} categories, ${total} images`);
  for (const c of counts) console.log(`  ${c.slug.padEnd(18)} ${c.kind.padEnd(8)} ${c.n}`);
  return { categories: counts.length, images: total };
}

module.exports = { seedWork };

if (require.main === module) seedWork();
