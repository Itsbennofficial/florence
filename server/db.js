"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { config } = require("./config");

/**
 * SQLite via node:sqlite — no external dependency, but with real transactions.
 * Deliberately not a JSON file store: this database holds money, uploads and
 * print jobs, and must be safe to read while the service is running.
 */

fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });

const db = new DatabaseSync(config.dbPath);

db.exec("PRAGMA journal_mode = WAL");
db.exec("PRAGMA foreign_keys = ON");
db.exec("PRAGMA busy_timeout = 5000");

const MIGRATIONS = [
  {
    name: "001-catalog",
    up: `
      CREATE TABLE collections (
        slug        TEXT PRIMARY KEY,
        title       TEXT NOT NULL,
        subtitle    TEXT NOT NULL DEFAULT '',
        sort_order  INTEGER NOT NULL DEFAULT 0,
        active      INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE products (
        id          INTEGER PRIMARY KEY,
        slug        TEXT NOT NULL UNIQUE,
        title       TEXT NOT NULL,
        tag         TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        collection  TEXT NOT NULL REFERENCES collections(slug),
        kind        TEXT NOT NULL DEFAULT 'physical',
        badge       TEXT NOT NULL DEFAULT '',
        sort_order  INTEGER NOT NULL DEFAULT 0,
        active      INTEGER NOT NULL DEFAULT 1
      );
      CREATE INDEX idx_products_collection ON products(collection, sort_order);

      CREATE TABLE variants (
        id          INTEGER PRIMARY KEY,
        product_id  INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        slug        TEXT NOT NULL,
        label       TEXT NOT NULL,
        sort_order  INTEGER NOT NULL DEFAULT 0,
        active      INTEGER NOT NULL DEFAULT 1,
        UNIQUE (product_id, slug)
      );

      -- One row per variant per currency, in integer minor units. Prices are
      -- set deliberately rather than converted at render time.
      CREATE TABLE prices (
        variant_id   INTEGER NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
        currency     TEXT NOT NULL,
        amount_minor INTEGER NOT NULL,
        source       TEXT NOT NULL DEFAULT 'fx',   -- 'fx' (derived) | 'manual'
        updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (variant_id, currency)
      );

      CREATE TABLE product_images (
        id          INTEGER PRIMARY KEY,
        product_id  INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        srcset      TEXT NOT NULL,   -- JSON: [{w, src}]
        width       INTEGER NOT NULL,
        height      INTEGER NOT NULL,
        alt         TEXT NOT NULL DEFAULT '',
        sort_order  INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX idx_images_product ON product_images(product_id, sort_order);

      CREATE TABLE media (
        id          INTEGER PRIMARY KEY,
        kind        TEXT NOT NULL,   -- 'gallery' | 'video'
        srcset      TEXT NOT NULL,
        poster      TEXT NOT NULL DEFAULT '',
        title       TEXT NOT NULL DEFAULT '',
        width       INTEGER NOT NULL DEFAULT 0,
        height      INTEGER NOT NULL DEFAULT 0,
        sort_order  INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX idx_media_kind ON media(kind, sort_order);
    `,
  },
];

function migrate() {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  const applied = new Set(
    db.prepare("SELECT name FROM schema_migrations").all().map((r) => r.name)
  );
  for (const m of MIGRATIONS) {
    if (applied.has(m.name)) continue;
    db.exec("BEGIN");
    try {
      db.exec(m.up);
      db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(m.name);
      db.exec("COMMIT");
      console.log(`[db] applied ${m.name}`);
    } catch (err) {
      db.exec("ROLLBACK");
      throw new Error(`migration ${m.name} failed: ${err.message}`);
    }
  }
}

/** Run fn inside a transaction, rolling back on any throw. */
function tx(fn) {
  db.exec("BEGIN");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

migrate();

module.exports = { db, tx };
