"use strict";

/**
 * Site search. One query across the four kinds of thing a visitor might be
 * looking for — products, card designs, event work and the information pages
 * — ranked simply: a title match beats a body match, and a phrase beats a
 * scattering of its words. Plain SQL LIKE on a few hundred rows; there is no
 * corpus here that needs an index.
 */

const fs = require("node:fs");
const path = require("node:path");
const { db } = require("./db");
const { config } = require("./config");

const pages = JSON.parse(fs.readFileSync(path.join(config.dataDir, "pages.json"), "utf8"));

const PRODUCTS = `
  SELECT p.slug, p.title, p.tag, p.description, p.kind, p.collection,
         MIN(pr.amount_minor) AS from_minor,
         MIN(CASE WHEN v.slug <> 'ecard' THEN pr.amount_minor END) AS print_from_minor,
         (SELECT srcset FROM product_images i WHERE i.product_id = p.id
            AND i.role = 'photo' ORDER BY i.sort_order LIMIT 1) AS srcset,
         (SELECT alt FROM product_images i WHERE i.product_id = p.id
            AND i.role = 'photo' ORDER BY i.sort_order LIMIT 1) AS alt,
         c.title AS collection_title
  FROM products p
  JOIN collections c ON c.slug = p.collection
  JOIN variants v ON v.product_id = p.id AND v.active = 1
  JOIN prices pr ON pr.variant_id = v.id AND pr.currency = ?
  WHERE p.active = 1
  GROUP BY p.id`;

const CARD_CATEGORIES = `
  SELECT c.slug, c.title, c.kind, c.blurb,
         (SELECT COUNT(*) FROM card_template_categories tc
           JOIN card_templates ct ON ct.slug = tc.template_slug AND ct.active = 1
          WHERE tc.category_slug = c.slug) AS count
  FROM card_categories c WHERE c.active = 1`;

const WORK = `
  SELECT w.slug, w.title, w.kind, w.kicker, w.lede, w.client,
         (SELECT srcset FROM work_images i WHERE i.category = w.slug
          ORDER BY i.featured DESC, i.sort_order LIMIT 1) AS srcset
  FROM work_categories w WHERE w.active = 1`;

function terms(q) {
  return String(q || "").toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .split(/\s+/).filter((t) => t.length > 1).slice(0, 8);
}

/** 0 for no match; higher is better. */
function score(words, phrase, { title = "", body = "" }) {
  const t = title.toLowerCase(), b = body.toLowerCase();
  if (!words.length) return 0;
  let s = 0;
  if (phrase && t.includes(phrase)) s += 100;
  else if (phrase && b.includes(phrase)) s += 40;
  let titleHits = 0, bodyHits = 0;
  for (const w of words) {
    // A trailing s is dropped so "cakes" finds "cake" and "cake" finds "cakes".
    const stem = w.replace(/s$/, "");
    if (t.includes(stem)) { s += 20; titleHits++; }
    else if (b.includes(stem)) { s += 5; bodyHits++; }
  }
  const hits = titleHits + bodyHits;
  if (!hits) return 0;
  // Every word matched is worth much more than some of them; a body-only
  // hit on one word out of several is noise and is dropped.
  if (hits === words.length) s += 30;
  else if (!titleHits) return 0;
  return s;
}

function blocksText(page) {
  return (page.blocks || []).map((bl) => Object.values(bl).flat().filter((v) => typeof v === "string").join(" ")).join(" ");
}

function search(q, currency, { limit = 40 } = {}) {
  const words = terms(q);
  const phrase = words.join(" ");
  if (!words.length) return { query: String(q || "").trim(), words, groups: [], total: 0 };

  const results = [];
  for (const p of db.prepare(PRODUCTS).all(currency)) {
    const s = score(words, phrase, {
      title: `${p.title} ${p.tag} ${p.collection_title}`, body: p.description || "",
    });
    if (s) results.push({ kind: p.kind === "card" ? "card" : "product", score: s, item: p });
  }
  for (const c of db.prepare(CARD_CATEGORIES).all()) {
    if (!c.count) continue;
    const s = score(words, phrase, { title: `${c.title} cards`, body: c.blurb || "" });
    if (s) results.push({ kind: "card-category", score: s + 10, item: c });
  }
  for (const w of db.prepare(WORK).all()) {
    const s = score(words, phrase, {
      title: `${w.title} ${w.kicker} ${w.client}`, body: w.lede || "",
    });
    if (s) results.push({ kind: "work", score: s, item: w });
  }
  for (const [slug, page] of Object.entries(pages)) {
    if (slug.startsWith("_")) continue;
    const s = score(words, phrase, {
      title: `${page.title} ${page.subtitle || ""}`, body: blocksText(page),
    });
    if (s) results.push({ kind: "page", score: s, item: { slug, ...page } });
  }

  results.sort((a, b) => b.score - a.score);
  const top = results.slice(0, limit);
  const order = ["card-category", "product", "card", "work", "page"];
  const groups = order
    .map((kind) => ({ kind, items: top.filter((r) => r.kind === kind).map((r) => r.item) }))
    .filter((g) => g.items.length);
  return { query: String(q || "").trim(), words, groups, total: top.length };
}

module.exports = { search, terms };
