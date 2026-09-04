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
  {
    name: "002-fx-and-carts",
    up: `
      -- Latest known rate from the base currency to each other currency.
      -- Refreshed on a timer; a request never blocks on a rate fetch, and a
      -- stale row is always preferred over no row at all.
      CREATE TABLE fx_rates (
        currency    TEXT PRIMARY KEY,
        rate        REAL NOT NULL,
        fetched_at  TEXT NOT NULL,
        source      TEXT NOT NULL DEFAULT ''
      );

      -- Server-side cart, addressed by an opaque cookie token. Lines store the
      -- variant and quantity only, never a price: switching currency must
      -- re-price the cart, and the amount charged is snapshotted at order time.
      CREATE TABLE carts (
        id          INTEGER PRIMARY KEY,
        token       TEXT NOT NULL UNIQUE,
        created_at  TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE cart_items (
        id          INTEGER PRIMARY KEY,
        cart_id     INTEGER NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
        variant_id  INTEGER NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
        qty         INTEGER NOT NULL CHECK (qty > 0),
        added_at    TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (cart_id, variant_id)
      );
      CREATE INDEX idx_cart_items_cart ON cart_items(cart_id);

      -- Country -> ISO country code, cached so a page render never waits on a
      -- third-party geo lookup. Keyed by /24 to keep the table small and to
      -- avoid storing a full visitor IP.
      CREATE TABLE geo_cache (
        prefix      TEXT PRIMARY KEY,
        country     TEXT NOT NULL,
        looked_up_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `,
  },
  {
    name: "003-image-role",
    up: `
      -- 'photo' is a photograph of the product. 'info' is an information
      -- graphic — a price list or a menu card. An 'info' image must never be
      -- used as a shop card or collection cover: those are shown alongside a
      -- converted price, and a graphic with KSH figures printed on it
      -- contradicts the price next to it for every non-KES visitor.
      ALTER TABLE product_images ADD COLUMN role TEXT NOT NULL DEFAULT 'photo';
    `,
  },
  {
    name: "004-cards",
    up: `
      -- A card product: a physical size (or an eCard) that a template is laid
      -- out for. Priced through the same variants/prices tables as everything
      -- else, so multi-currency and the cart need no special cases.
      CREATE TABLE card_templates (
        id           INTEGER PRIMARY KEY,
        slug         TEXT NOT NULL UNIQUE,
        title        TEXT NOT NULL,
        occasion     TEXT NOT NULL DEFAULT '',
        -- Trim size in millimetres. Everything downstream, including the print
        -- render, is expressed in mm; pixels only ever appear at the moment
        -- something is rasterised at a chosen DPI.
        width_mm     REAL NOT NULL,
        height_mm    REAL NOT NULL,
        bleed_mm     REAL NOT NULL DEFAULT 3,
        safe_mm      REAL NOT NULL DEFAULT 5,
        product_id   INTEGER REFERENCES products(id) ON DELETE SET NULL,
        sort_order   INTEGER NOT NULL DEFAULT 0,
        active       INTEGER NOT NULL DEFAULT 1
      );

      -- The pages of a card, in the order the editor's filmstrip shows them.
      CREATE TABLE card_pages (
        id           INTEGER PRIMARY KEY,
        template_id  INTEGER NOT NULL REFERENCES card_templates(id) ON DELETE CASCADE,
        slug         TEXT NOT NULL,          -- front | inside-left | inside-right | back
        label        TEXT NOT NULL,
        background   TEXT NOT NULL DEFAULT '',  -- JSON srcset, or '' for plain
        background_color TEXT NOT NULL DEFAULT '#ffffff',
        editable     INTEGER NOT NULL DEFAULT 1,
        sort_order   INTEGER NOT NULL DEFAULT 0,
        UNIQUE (template_id, slug)
      );

      -- A placeholder the customer fills: text, a photo, or a sticker. Position
      -- is in mm from the page's top-left, so a zone means the same thing on
      -- screen and on paper.
      CREATE TABLE card_zones (
        id           INTEGER PRIMARY KEY,
        page_id      INTEGER NOT NULL REFERENCES card_pages(id) ON DELETE CASCADE,
        kind         TEXT NOT NULL,          -- text | photo | sticker
        x_mm         REAL NOT NULL,
        y_mm         REAL NOT NULL,
        w_mm         REAL NOT NULL,
        h_mm         REAL NOT NULL,
        rotation     REAL NOT NULL DEFAULT 0,
        -- Per-kind constraints as JSON: max_chars, fonts, align, size_pt for
        -- text; min_px and fit for photo.
        constraints  TEXT NOT NULL DEFAULT '{}',
        placeholder  TEXT NOT NULL DEFAULT '',
        required     INTEGER NOT NULL DEFAULT 0,
        sort_order   INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX idx_card_zones_page ON card_zones(page_id, sort_order);

      -- A customer's design. doc is the whole design as JSON — never canvas
      -- pixels — so undo/redo is a stack of these, re-rendering is
      -- deterministic, and the print file can be regenerated at any resolution
      -- long after the order.
      CREATE TABLE card_designs (
        id           INTEGER PRIMARY KEY,
        token        TEXT NOT NULL UNIQUE,
        template_id  INTEGER NOT NULL REFERENCES card_templates(id),
        doc          TEXT NOT NULL,
        status       TEXT NOT NULL DEFAULT 'draft',  -- draft | submitted
        created_at   TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX idx_card_designs_status ON card_designs(status, updated_at);

      -- Customer photo uploads. Stored outside the docroot and served through
      -- a token route, never by guessable path.
      CREATE TABLE card_uploads (
        id           INTEGER PRIMARY KEY,
        token        TEXT NOT NULL UNIQUE,
        design_id    INTEGER REFERENCES card_designs(id) ON DELETE CASCADE,
        filename     TEXT NOT NULL,
        mime         TEXT NOT NULL,
        bytes        INTEGER NOT NULL,
        width        INTEGER NOT NULL,
        height       INTEGER NOT NULL,
        created_at   TEXT NOT NULL DEFAULT (datetime('now'))
      );

      -- Cart lines can carry a design. Nullable: most lines are not cards.
      ALTER TABLE cart_items ADD COLUMN design_id INTEGER REFERENCES card_designs(id);
    `,
  },
  {
    name: "005-cart-design-lines",
    up: `
      -- cart_items carried UNIQUE(cart_id, variant_id), which is right for an
      -- ordinary product (adding it again should raise the quantity) but wrong
      -- for a personalised card: two cards of the same design and size are two
      -- different cards, and must be two lines.
      --
      -- SQLite cannot drop a table constraint, so the table is rebuilt. The
      -- replacement is a unique index over COALESCE(design_id, 0): lines
      -- without a design still collapse by variant, while each design gets its
      -- own line. A plain UNIQUE over a nullable column would not do this,
      -- because SQLite treats every NULL as distinct.
      CREATE TABLE cart_items_new (
        id          INTEGER PRIMARY KEY,
        cart_id     INTEGER NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
        variant_id  INTEGER NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
        qty         INTEGER NOT NULL CHECK (qty > 0),
        added_at    TEXT NOT NULL DEFAULT (datetime('now')),
        design_id   INTEGER REFERENCES card_designs(id)
      );

      INSERT INTO cart_items_new (id, cart_id, variant_id, qty, added_at, design_id)
        SELECT id, cart_id, variant_id, qty, added_at, design_id FROM cart_items;

      DROP TABLE cart_items;
      ALTER TABLE cart_items_new RENAME TO cart_items;

      CREATE UNIQUE INDEX idx_cart_items_line
        ON cart_items(cart_id, variant_id, COALESCE(design_id, 0));
      CREATE INDEX idx_cart_items_cart ON cart_items(cart_id);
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
