"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { config } = require("./config");

/**
 * SQLite via node:sqlite — no external dependency, but with real transactions.
 * Deliberately not a JSON file store: this database holds money, uploads and
 * print jobs and must be safe to read while the service is running.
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
      -- Refreshed on a timer; a request never blocks on a rate fetch and a
      -- stale row is always preferred over no row at all.
      CREATE TABLE fx_rates (
        currency    TEXT PRIMARY KEY,
        rate        REAL NOT NULL,
        fetched_at  TEXT NOT NULL,
        source      TEXT NOT NULL DEFAULT ''
      );

      -- Server-side cart, addressed by an opaque cookie token. Lines store the
      -- variant and quantity only, never a price: switching currency must
      -- re-price the cart and the amount charged is snapshotted at order time.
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
      -- converted price and a graphic with KSH figures printed on it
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
        background   TEXT NOT NULL DEFAULT '',  -- JSON srcset or '' for plain
        background_color TEXT NOT NULL DEFAULT '#ffffff',
        editable     INTEGER NOT NULL DEFAULT 1,
        sort_order   INTEGER NOT NULL DEFAULT 0,
        UNIQUE (template_id, slug)
      );

      -- A placeholder the customer fills: text, a photo or a sticker. Position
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
      -- deterministic and the print file can be regenerated at any resolution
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
      -- different cards and must be two lines.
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
  {
    name: "006-orders",
    up: `
      -- How a line actually reaches its recipient. A basket can mix all four,
      -- so shipping is resolved per group rather than once per order: a bouquet
      -- is couriered inside Nairobi, a printed card is posted (possibly abroad),
      -- an eCard is emailed and a stay is booked rather than delivered.
      --
      -- Fees are held in the base currency and derived into the others by the
      -- same FX + rounding path as product prices, so a delivery fee never
      -- reads as a converted number next to deliberate product pricing.
      CREATE TABLE delivery_zones (
        code        TEXT PRIMARY KEY,
        label       TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        fee_minor   INTEGER NOT NULL,          -- base currency
        sort_order  INTEGER NOT NULL DEFAULT 0,
        active      INTEGER NOT NULL DEFAULT 1
      );

      -- Postage for printed cards. 'countries' is a JSON array of ISO-3166
      -- alpha-2 codes or the string "*" for the catch-all band. Exactly one
      -- band must be the catch-all or a destination we have not listed would
      -- have no postage at all.
      CREATE TABLE postage_bands (
        code        TEXT PRIMARY KEY,
        label       TEXT NOT NULL,
        countries   TEXT NOT NULL DEFAULT '[]',
        fee_minor   INTEGER NOT NULL,          -- base currency, per order not per card
        days_label  TEXT NOT NULL DEFAULT '',
        sort_order  INTEGER NOT NULL DEFAULT 0,
        active      INTEGER NOT NULL DEFAULT 1
      );

      -- Per-currency shipping amounts, seeded from FX and overridable by hand,
      -- exactly like prices. Keyed by kind so zones and bands share one table
      -- without their codes colliding.
      CREATE TABLE shipping_rates (
        kind         TEXT NOT NULL,            -- 'zone' | 'band'
        code         TEXT NOT NULL,
        currency     TEXT NOT NULL,
        amount_minor INTEGER NOT NULL,
        source       TEXT NOT NULL DEFAULT 'fx',
        updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (kind, code, currency)
      );

      -- An order is a snapshot. Nothing here is looked up through a join at
      -- read time: titles, prices and fees are copied in, because a product can
      -- be renamed or repriced and the order must still say what was bought and
      -- what was charged.
      CREATE TABLE orders (
        id            INTEGER PRIMARY KEY,
        public_id     TEXT NOT NULL UNIQUE,    -- FLR-XXXXXX, quoted to the customer
        token         TEXT NOT NULL,           -- secret half of the tracking link
        status        TEXT NOT NULL DEFAULT 'pending',
                      -- pending | paid | failed | cancelled | fulfilled
        payment_state TEXT NOT NULL DEFAULT 'unpaid',
                      -- unpaid | authorizing | paid | failed | refunded

        -- What the customer saw and what we actually charge. These differ
        -- whenever the presentment currency cannot be settled: the customer
        -- browses in GBP and the card is debited in USD.
        currency          TEXT NOT NULL,
        subtotal_minor    INTEGER NOT NULL,
        shipping_minor    INTEGER NOT NULL DEFAULT 0,
        total_minor       INTEGER NOT NULL,
        settle_currency   TEXT NOT NULL,
        settle_total_minor INTEGER NOT NULL,
        settle_rate       REAL NOT NULL DEFAULT 1,

        customer_name  TEXT NOT NULL,
        customer_email TEXT NOT NULL,
        customer_phone TEXT NOT NULL DEFAULT '',

        -- Free-form per fulfilment group: the zone and address for a delivery,
        -- the postal address for a posted card, the recipient email and send
        -- date for an eCard. JSON so a new group kind does not need a column.
        fulfilment    TEXT NOT NULL DEFAULT '{}',
        notes         TEXT NOT NULL DEFAULT '',

        created_at    TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at    TEXT NOT NULL DEFAULT (datetime('now')),
        paid_at       TEXT
      );
      CREATE INDEX idx_orders_created ON orders(created_at DESC);
      CREATE INDEX idx_orders_status ON orders(status, created_at DESC);

      CREATE TABLE order_items (
        id            INTEGER PRIMARY KEY,
        order_id      INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        variant_id    INTEGER REFERENCES variants(id) ON DELETE SET NULL,
        design_id     INTEGER REFERENCES card_designs(id) ON DELETE SET NULL,
        -- Snapshot of the product at the moment of ordering.
        product_slug  TEXT NOT NULL,
        title         TEXT NOT NULL,
        variant_label TEXT NOT NULL,
        kind          TEXT NOT NULL,
        group_kind    TEXT NOT NULL,           -- delivery | post | email | booking
        qty           INTEGER NOT NULL CHECK (qty > 0),
        unit_minor    INTEGER NOT NULL,
        line_minor    INTEGER NOT NULL,
        image         TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX idx_order_items_order ON order_items(order_id);

      -- Every message exchanged with the payment provider, in order. The
      -- webhook is the source of truth for payment state; this table is how a
      -- disputed charge is reconstructed afterwards.
      CREATE TABLE payment_events (
        id          INTEGER PRIMARY KEY,
        order_id    INTEGER REFERENCES orders(id) ON DELETE SET NULL,
        provider    TEXT NOT NULL,
        reference   TEXT NOT NULL DEFAULT '',
        event       TEXT NOT NULL,
        status      TEXT NOT NULL DEFAULT '',
        amount_minor INTEGER,
        currency    TEXT NOT NULL DEFAULT '',
        payload     TEXT NOT NULL DEFAULT '',
        created_at  TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX idx_payment_events_order ON payment_events(order_id, id);
      CREATE INDEX idx_payment_events_ref ON payment_events(reference);

      -- The provider's reference for an order. Unique so a replayed webhook
      -- cannot create a second payment against the same charge.
      CREATE TABLE payments (
        id            INTEGER PRIMARY KEY,
        order_id      INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        provider      TEXT NOT NULL,
        reference     TEXT NOT NULL UNIQUE,
        status        TEXT NOT NULL DEFAULT 'pending',
        amount_minor  INTEGER NOT NULL,
        currency      TEXT NOT NULL,
        authorization TEXT NOT NULL DEFAULT '',
        created_at    TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX idx_payments_order ON payments(order_id);

      -- A cart is emptied by pointing it at the order it became, rather than
      -- by deleting its rows: an abandoned payment can then be resumed and a
      -- double submit finds the order instead of building a second one.
      ALTER TABLE carts ADD COLUMN order_id INTEGER REFERENCES orders(id);
    `,
  },
  {
    name: "007-jobs",
    up: `
      -- Work that must not happen on the request path: sending mail, rendering
      -- a print PDF, delivering an eCard on its send date. One table for all
      -- of it, because they share every property that matters — they retry,
      -- they back off, they must not run twice and a failure has to be
      -- visible afterwards rather than lost to a log line.
      CREATE TABLE jobs (
        id           INTEGER PRIMARY KEY,
        kind         TEXT NOT NULL,          -- email | print | ecard
        -- A caller-chosen identity for the work. Enqueuing "confirm:42" twice
        -- is one job, so a replayed webhook cannot send a second receipt.
        dedupe_key   TEXT UNIQUE,
        payload      TEXT NOT NULL DEFAULT '{}',
        status       TEXT NOT NULL DEFAULT 'queued',  -- queued | running | done | failed
        attempts     INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 8,
        run_after    TEXT NOT NULL DEFAULT (datetime('now')),
        last_error   TEXT NOT NULL DEFAULT '',
        result       TEXT NOT NULL DEFAULT '',
        created_at   TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
        done_at      TEXT
      );
      CREATE INDEX idx_jobs_ready ON jobs(status, run_after);
      CREATE INDEX idx_jobs_kind ON jobs(kind, status, created_at DESC);

      -- A rendered print file. Kept rather than regenerated on demand so the
      -- printer downloads the exact bytes that were approved and so a
      -- re-render after a font or CSS change cannot silently differ.
      CREATE TABLE print_files (
        id            INTEGER PRIMARY KEY,
        order_item_id INTEGER NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
        design_id     INTEGER REFERENCES card_designs(id) ON DELETE SET NULL,
        token         TEXT NOT NULL UNIQUE,
        filename      TEXT NOT NULL,
        bytes         INTEGER NOT NULL,
        width_mm      REAL NOT NULL,
        height_mm     REAL NOT NULL,
        created_at    TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE (order_item_id)
      );
    `,
  },
  {
    name: "008-accounts",
    up: `
      -- Accounts hold no password and there is nothing here to store one in.
      -- Signing in is a link sent to the address, which is the same proof a
      -- password reset would give and one fewer secret to leak. It also means
      -- this site never handles a credential.
      CREATE TABLE accounts (
        id           INTEGER PRIMARY KEY,
        email        TEXT NOT NULL UNIQUE,
        name         TEXT NOT NULL DEFAULT '',
        created_at   TEXT NOT NULL DEFAULT (datetime('now')),
        last_seen_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      -- Both token tables store a SHA-256 of the token, never the token. A
      -- copy of this database is then not a set of working sessions.
      CREATE TABLE sessions (
        id           INTEGER PRIMARY KEY,
        token_hash   TEXT NOT NULL UNIQUE,
        account_id   INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        created_at   TEXT NOT NULL DEFAULT (datetime('now')),
        last_used_at TEXT NOT NULL DEFAULT (datetime('now')),
        expires_at   TEXT NOT NULL
      );
      CREATE INDEX idx_sessions_account ON sessions(account_id);

      CREATE TABLE login_tokens (
        id           INTEGER PRIMARY KEY,
        token_hash   TEXT NOT NULL UNIQUE,
        email        TEXT NOT NULL,
        created_at   TEXT NOT NULL DEFAULT (datetime('now')),
        expires_at   TEXT NOT NULL,
        used_at      TEXT
      );
      CREATE INDEX idx_login_tokens_email ON login_tokens(email, created_at);

      -- A saved address is per fulfilment kind, because a courier delivery and
      -- a posted card need different fields entirely. Stored as JSON for the
      -- same reason the order's fulfilment block is.
      CREATE TABLE addresses (
        id           INTEGER PRIMARY KEY,
        account_id   INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        kind         TEXT NOT NULL,          -- delivery | post
        label        TEXT NOT NULL DEFAULT '',
        data         TEXT NOT NULL DEFAULT '{}',
        created_at   TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX idx_addresses_account ON addresses(account_id, kind);

      -- Occasions recur, so the date is stored as a month and a day rather
      -- than a full date: a birthday is the 14th of March every year, not the
      -- 14th of March 2026. last_sent_year is what stops a second reminder
      -- going out in the same year however often the sweep runs.
      CREATE TABLE reminders (
        id             INTEGER PRIMARY KEY,
        account_id     INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        name           TEXT NOT NULL,
        occasion       TEXT NOT NULL DEFAULT 'Birthday',
        month          INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
        day            INTEGER NOT NULL CHECK (day BETWEEN 1 AND 31),
        lead_days      INTEGER NOT NULL DEFAULT 7,
        last_sent_year INTEGER,
        created_at     TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX idx_reminders_date ON reminders(month, day);

      -- Orders placed before an account existed are claimed on first sign-in
      -- by matching the address they were placed with.
      ALTER TABLE orders ADD COLUMN account_id INTEGER REFERENCES accounts(id);
      CREATE INDEX idx_orders_account ON orders(account_id, created_at DESC);
    `,
  },
  {
    name: "009-admin",
    up: `
      -- Admin sessions are their own table, not a flag on a customer session.
      -- A customer account and staff access are different things and one
      -- should never be reachable by escalating the other.
      CREATE TABLE admin_sessions (
        id           INTEGER PRIMARY KEY,
        token_hash   TEXT NOT NULL UNIQUE,
        label        TEXT NOT NULL DEFAULT '',
        created_at   TEXT NOT NULL DEFAULT (datetime('now')),
        last_used_at TEXT NOT NULL DEFAULT (datetime('now')),
        expires_at   TEXT NOT NULL
      );

      -- Failed sign-in attempts, so the admin form can be rate limited. Keyed
      -- by network prefix rather than full IP, the same choice geo_cache makes.
      CREATE TABLE admin_attempts (
        id         INTEGER PRIMARY KEY,
        prefix     TEXT NOT NULL,
        at         TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX idx_admin_attempts ON admin_attempts(prefix, at);

      -- Every state change made by hand, with what it was before. Orders hold
      -- money and promises; "who marked this fulfilled and when" needs an
      -- answer that does not depend on anyone remembering.
      CREATE TABLE admin_actions (
        id         INTEGER PRIMARY KEY,
        action     TEXT NOT NULL,
        subject    TEXT NOT NULL DEFAULT '',
        detail     TEXT NOT NULL DEFAULT '',
        at         TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX idx_admin_actions ON admin_actions(at DESC);

      ALTER TABLE orders ADD COLUMN admin_notes TEXT NOT NULL DEFAULT '';
      -- Set when the whole order has gone out. Per-order rather than per-item:
      -- a basket is dispatched in one round of work even when it splits into
      -- several parcels.
      ALTER TABLE orders ADD COLUMN fulfilled_at TEXT;
    `,
  },
  {
    name: "010-card-layouts",
    up: `
      -- A layout is one arrangement of a page's zones. A page has several, the
      -- customer picks one and the design records which — so "Layouts" is a
      -- choice between zone sets rather than a transform applied to a single
      -- set. That matters because a design's items reference zones by id: two
      -- layouts are two different sets of ids and switching is therefore an
      -- explicit, checkable operation rather than a silent re-flow.
      CREATE TABLE card_layouts (
        id          INTEGER PRIMARY KEY,
        page_id     INTEGER NOT NULL REFERENCES card_pages(id) ON DELETE CASCADE,
        slug        TEXT NOT NULL,
        label       TEXT NOT NULL,
        is_default  INTEGER NOT NULL DEFAULT 0,
        sort_order  INTEGER NOT NULL DEFAULT 0,
        UNIQUE (page_id, slug)
      );
      CREATE INDEX idx_card_layouts_page ON card_layouts(page_id, sort_order);

      -- Zones now belong to a layout rather than straight to a page. Existing
      -- rows are moved to a default layout per page below, so no design that
      -- has already been ordered changes shape.
      ALTER TABLE card_zones ADD COLUMN layout_id INTEGER REFERENCES card_layouts(id) ON DELETE CASCADE;

      INSERT INTO card_layouts (page_id, slug, label, is_default, sort_order)
        SELECT id, 'as-designed', 'As designed', 1, 0 FROM card_pages;

      UPDATE card_zones SET layout_id = (
        SELECT l.id FROM card_layouts l
        WHERE l.page_id = card_zones.page_id AND l.slug = 'as-designed'
      );

      CREATE INDEX idx_card_zones_layout ON card_zones(layout_id, sort_order);
    `,
  },
  {
    name: "011-stable-zone-ids",
    up: `
      -- A design references its zones by id, so a zone id is not an internal
      -- detail: it is part of every saved and every *ordered* card. The seed
      -- used to delete a layout's zones and re-insert them, which handed out
      -- new ids every run — quietly invalidating every design that had been
      -- saved against the old ones. A card ordered before a re-seed would then
      -- print blank, because the renderer draws a zone only when an item
      -- matches it and none did any more.
      --
      -- This index gives a zone a stable natural key, so the seed can update
      -- in place instead of renumbering.
      CREATE UNIQUE INDEX idx_card_zones_slot ON card_zones(layout_id, sort_order);
    `,
  },
  {
    name: "012-work",
    up: `
      -- Florence's event work: weddings, wedding cakes, birthdays, airport
      -- welcomes and the floral accessories made for named events.
      --
      -- Deliberately not products. None of this has a price on a shelf — a
      -- wedding is quoted and a brand activation is scoped — so modelling it
      -- as variants and prices would force a number where the business does
      -- not have one and put an "Add to cart" on a thing you cannot buy that
      -- way. It is a body of work with an enquiry attached.
      CREATE TABLE work_categories (
        slug        TEXT PRIMARY KEY,
        title       TEXT NOT NULL,
        -- 'service' has its own page and an enquiry form. 'case' is a named
        -- job shown as proof and is what the home page's case carousel and
        -- the events page draw on.
        kind        TEXT NOT NULL DEFAULT 'service',
        kicker      TEXT NOT NULL DEFAULT '',
        lede        TEXT NOT NULL DEFAULT '',
        body        TEXT NOT NULL DEFAULT '',
        client      TEXT NOT NULL DEFAULT '',
        -- What we actually made, as a JSON array of short lines.
        made        TEXT NOT NULL DEFAULT '[]',
        parent      TEXT REFERENCES work_categories(slug),
        sort_order  INTEGER NOT NULL DEFAULT 0,
        active      INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE work_images (
        id          INTEGER PRIMARY KEY,
        category    TEXT NOT NULL REFERENCES work_categories(slug) ON DELETE CASCADE,
        srcset      TEXT NOT NULL,          -- JSON: [{w, src}]
        width       INTEGER NOT NULL,
        height      INTEGER NOT NULL,
        shape       TEXT NOT NULL DEFAULT 'portrait',
        alt         TEXT NOT NULL DEFAULT '',
        caption     TEXT NOT NULL DEFAULT '',
        -- A featured image leads its category: the page hero, the tile in a
        -- carousel, the picture on the hub.
        featured    INTEGER NOT NULL DEFAULT 0,
        sort_order  INTEGER NOT NULL DEFAULT 0
      );
      -- Position within a category is the natural key: the seed updates in
      -- place rather than renumbering, because a featured image is named by
      -- its position and renumbering would quietly move it.
      CREATE UNIQUE INDEX idx_work_images ON work_images(category, sort_order);

      -- An enquiry about a service. Kept rather than only emailed: an email
      -- that bounces or is filed wrongly is an enquiry lost and this is the
      -- top of the funnel for the most valuable work the business does.
      CREATE TABLE enquiries (
        id          INTEGER PRIMARY KEY,
        reference   TEXT NOT NULL UNIQUE,
        category    TEXT NOT NULL DEFAULT '',
        name        TEXT NOT NULL,
        email       TEXT NOT NULL,
        phone       TEXT NOT NULL DEFAULT '',
        event_date  TEXT NOT NULL DEFAULT '',
        venue       TEXT NOT NULL DEFAULT '',
        guests      TEXT NOT NULL DEFAULT '',
        budget      TEXT NOT NULL DEFAULT '',
        message     TEXT NOT NULL DEFAULT '',
        status      TEXT NOT NULL DEFAULT 'new',   -- new | answered | won | lost
        created_at  TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX idx_enquiries_new ON enquiries(status, created_at DESC);
    `,
  },
  {
    name: "013-enquiry-heading",
    up: `
      -- The line above the enquiry form, written rather than derived. It used
      -- to be made by singularising the category title, which turned "Events
      -- and brand activations" into "...brand activation".
      ALTER TABLE work_categories ADD COLUMN enquiry_heading TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    name: "014-gallery-heading",
    up: `
      -- The heading over a category's photographs, written rather than
      -- assembled. "<Title> we've done" works for weddings and reads badly for
      -- everything else — "Airport welcomes we've done" being the one that
      -- made the point.
      ALTER TABLE work_categories ADD COLUMN gallery_heading TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    name: "015-card-categories",
    up: `
      -- The card shop's taxonomy. Until now the only grouping was a free-text
      -- \`occasion\` on the template and the single \`cards\` collection — fine
      -- for five designs, useless for forty. A category is an occasion
      -- (Birthday, Sympathy), a format (Large, Postcard) or a trait (Funny,
      -- Photo upload, Most popular); a template can sit in several.
      CREATE TABLE card_categories (
        slug        TEXT PRIMARY KEY,
        title       TEXT NOT NULL,
        kind        TEXT NOT NULL DEFAULT 'occasion',   -- occasion | format | trait
        blurb       TEXT NOT NULL DEFAULT '',
        sort_order  INTEGER NOT NULL DEFAULT 0,
        active      INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE card_template_categories (
        template_slug TEXT NOT NULL REFERENCES card_templates(slug) ON DELETE CASCADE,
        category_slug TEXT NOT NULL REFERENCES card_categories(slug) ON DELETE CASCADE,
        PRIMARY KEY (template_slug, category_slug)
      );
      CREATE INDEX idx_ctc_category ON card_template_categories(category_slug);

      -- Text colour a design's greeting defaults to: white on a dark paper.
      ALTER TABLE card_templates ADD COLUMN text_ink TEXT NOT NULL DEFAULT 'ink';
    `,
  },
  {
    name: "016-variant-trim",
    up: `
      -- The ordered trim. Card sizes were variants in name only: nothing
      -- recorded what size "Large card (A5)" was, so the print job rendered
      -- every card at the template's own 105x148 whatever was paid for. NULL
      -- for anything that is not printed (flowers, cakes).
      ALTER TABLE variants ADD COLUMN width_mm REAL;
      ALTER TABLE variants ADD COLUMN height_mm REAL;
    `,
  },
  {
    name: "017-group-cards",
    up: `
      -- Group cards: one card, signed by many people from wherever they are.
      -- The owner opens signing, which mints a second opaque token for a
      -- public page anyone with the link can sign on. It is deliberately not
      -- the design token: that one edits the card, this one only adds a name.
      ALTER TABLE card_designs ADD COLUMN share_token TEXT;
      ALTER TABLE card_designs ADD COLUMN signing_open INTEGER NOT NULL DEFAULT 0;
      CREATE UNIQUE INDEX idx_card_designs_share ON card_designs(share_token)
        WHERE share_token IS NOT NULL;

      CREATE TABLE card_signatures (
        id         INTEGER PRIMARY KEY,
        design_id  INTEGER NOT NULL REFERENCES card_designs(id) ON DELETE CASCADE,
        name       TEXT NOT NULL,
        message    TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX idx_card_signatures_design ON card_signatures(design_id, id);
    `,
  },
  {
    name: "018-video-cards",
    up: `
      -- Video message cards: a clip the customer uploads, transcoded in the
      -- background, played from a public page that a QR code printed on the
      -- back of the card points at. Files live in data/video, outside the
      -- docroot and are served by token like customer photos.
      CREATE TABLE card_videos (
        id          INTEGER PRIMARY KEY,
        token       TEXT NOT NULL UNIQUE,
        design_id   INTEGER NOT NULL REFERENCES card_designs(id) ON DELETE CASCADE,
        filename    TEXT NOT NULL,                 -- as uploaded, for the owner's benefit
        status      TEXT NOT NULL DEFAULT 'processing',   -- processing | ready | failed
        error       TEXT NOT NULL DEFAULT '',
        duration_s  REAL,
        width       INTEGER,
        height      INTEGER,
        bytes       INTEGER,
        qr_svg      TEXT NOT NULL DEFAULT '',
        views       INTEGER NOT NULL DEFAULT 0,
        created_at  TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX idx_card_videos_design ON card_videos(design_id, id);
    `,
  },
  {
    name: "019-work-sections-reviews",
    up: `
      -- The event work now lives under two menus: Occasions (weddings,
      -- birthdays, graduations, airport pickups) for people and Work With Us
      -- (partnerships, corporate) for brands. The section decides the URL a
      -- category is served at; the slug stays unique across both.
      ALTER TABLE work_categories ADD COLUMN section TEXT NOT NULL DEFAULT 'occasions';

      -- Customer reviews, written on the site. Nothing shows until someone
      -- approves it in admin: a review form on a public page is a spam target
      -- and one invented five-star review does more harm than none.
      CREATE TABLE reviews (
        id          INTEGER PRIMARY KEY,
        name        TEXT NOT NULL,
        location    TEXT NOT NULL DEFAULT '',
        ordered     TEXT NOT NULL DEFAULT '',   -- what they bought, in their words
        rating      INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
        body        TEXT NOT NULL,
        email       TEXT NOT NULL DEFAULT '',   -- never shown; for follow-up only
        status      TEXT NOT NULL DEFAULT 'pending',   -- pending | approved | hidden
        created_at  TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX idx_reviews_status ON reviews(status, created_at DESC);
    `,
  },
  {
    name: "020-reviews-need-an-order",
    up: `
      -- A review is written against a paid order: by the signed-in account
      -- that placed it, or by quoting the order number with the email it was
      -- placed under. One review per order.
      ALTER TABLE reviews ADD COLUMN order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL;
      CREATE UNIQUE INDEX idx_reviews_order ON reviews(order_id) WHERE order_id IS NOT NULL;
    `,
  },
  {
    name: "021-newsletter",
    up: `
      -- The Florence list. One row per address, kept after an unsubscribe so a
      -- second sign-up is a resubscribe rather than a duplicate and so the
      -- count of people who ever joined stays honest. The token is what the
      -- unsubscribe link carries; the address never appears in a URL.
      CREATE TABLE newsletter_subscribers (
        id               INTEGER PRIMARY KEY,
        email            TEXT NOT NULL UNIQUE COLLATE NOCASE,
        token            TEXT NOT NULL UNIQUE,
        status           TEXT NOT NULL DEFAULT 'subscribed',   -- subscribed | unsubscribed
        source           TEXT NOT NULL DEFAULT '',             -- which form: home | footer | page
        signups          INTEGER NOT NULL DEFAULT 1,
        created_at       TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at       TEXT NOT NULL DEFAULT (datetime('now')),
        unsubscribed_at  TEXT
      );
      CREATE INDEX idx_newsletter_status ON newsletter_subscribers(status, created_at DESC);

      -- Sign-up attempts by network prefix. The form sends an email to
      -- whatever address it is given, so without a limit it is a free way to
      -- mail strangers from Florence's domain.
      CREATE TABLE newsletter_attempts (
        id      INTEGER PRIMARY KEY,
        prefix  TEXT NOT NULL,
        at      TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX idx_newsletter_attempts ON newsletter_attempts(prefix, at);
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
