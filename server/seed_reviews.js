"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { db, tx } = require("./db");
const { config } = require("./config");

/**
 * Publish the reviews in data/reviews.seed.json as approved. Idempotent on
 * name + body, so re-running after a deploy adds only what is new and never
 * duplicates or touches reviews customers wrote on the site.
 */
function seedReviews() {
  const { reviews } = JSON.parse(fs.readFileSync(path.join(config.dataDir, "reviews.seed.json"), "utf8"));
  const exists = db.prepare("SELECT id FROM reviews WHERE name = ? AND body = ?");
  const insert = db.prepare(`INSERT INTO reviews (name, location, ordered, rating, body, email, status)
                             VALUES (?, ?, ?, ?, ?, '', 'approved')`);
  let added = 0;
  tx(() => {
    for (const r of reviews) {
      if (exists.get(r.name, r.body)) continue;
      insert.run(r.name, r.location || "", r.ordered || "", r.rating, r.body);
      added++;
    }
  });
  console.log(`[seed-reviews] ${added} added, ${reviews.length} in file`);
}

if (require.main === module) seedReviews();
module.exports = { seedReviews };
