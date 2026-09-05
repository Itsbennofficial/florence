"use strict";

const { db, tx } = require("./db");
const money = require("./money");
const fx = require("./fx");

/**
 * How a basket reaches its recipients, and what that costs.
 *
 * A Florence basket is not one shipment. A bouquet is couriered inside
 * Nairobi, a printed card goes into the post (possibly to another continent),
 * an eCard is emailed, and a date-night stay is booked rather than delivered.
 * So the cart is split into *fulfilment groups*, each of which asks the
 * customer for what it actually needs and carries its own fee. Charging one
 * flat delivery fee across a mixed basket would be wrong in both directions.
 */

/* --- Grouping ------------------------------------------------------------- */

const GROUPS = {
  delivery: {
    kind: "delivery",
    label: "Courier delivery",
    note: "Fresh flowers and cakes are hand-delivered around Nairobi.",
    charged: true,
  },
  post: {
    kind: "post",
    label: "Posted card",
    note: "Printed, enveloped and posted. One postage fee however many cards.",
    charged: true,
  },
  email: {
    kind: "email",
    label: "eCard by email",
    note: "Delivered to an inbox on the date you choose. No postage.",
    charged: false,
  },
  booking: {
    kind: "booking",
    label: "Booking",
    note: "We confirm your dates by phone before anything is charged again.",
    charged: false,
  },
};

const GROUP_ORDER = ["delivery", "post", "email", "booking"];

/**
 * Which group a cart line belongs to.
 *
 * The decision needs the variant as well as the product: all three card sizes
 * are the same product, but an eCard is emailed and the other two are posted.
 * Fresh flowers cannot practically be couriered abroad, so `physical` is always
 * a Kenyan delivery — that constraint is the reason cards, not flowers, justify
 * the non-KES currencies.
 */
function groupFor(line) {
  if (line.kind === "card") {
    return line.variant_slug === "ecard" ? "email" : "post";
  }
  if (line.kind === "stay") return "booking";
  return "delivery";
}

/** Split priced cart lines into ordered fulfilment groups. */
function groupLines(lines) {
  const buckets = new Map();
  for (const line of lines) {
    const kind = groupFor(line);
    if (!buckets.has(kind)) buckets.set(kind, []);
    buckets.get(kind).push(line);
  }
  return GROUP_ORDER.filter((k) => buckets.has(k)).map((k) => ({
    ...GROUPS[k],
    lines: buckets.get(k),
  }));
}

/* --- Rates ---------------------------------------------------------------- */

const zonesStmt = db.prepare(
  "SELECT code, label, description, fee_minor, sort_order FROM delivery_zones WHERE active = 1 ORDER BY sort_order, code"
);
const bandsStmt = db.prepare(
  "SELECT code, label, countries, fee_minor, days_label, sort_order FROM postage_bands WHERE active = 1 ORDER BY sort_order, code"
);
const rateStmt = db.prepare(
  "SELECT amount_minor FROM shipping_rates WHERE kind = ? AND code = ? AND currency = ?"
);

/**
 * A shipping fee in the visitor's currency.
 *
 * Returns null rather than 0 when no rate exists. A missing fee is not a free
 * delivery, and the checkout refuses to price a group it cannot cost — the same
 * rule the cart already applies to an unpriceable product line.
 */
function feeFor(kind, code, currency) {
  const row = rateStmt.get(kind, code, money.normalize(currency));
  return row ? row.amount_minor : null;
}

function zones(currency) {
  return zonesStmt.all().map((z) => ({ ...z, fee: feeFor("zone", z.code, currency) }));
}

function bands(currency) {
  return bandsStmt.all().map((b) => ({
    ...b,
    countries: parseCountries(b.countries),
    fee: feeFor("band", b.code, currency),
  }));
}

function parseCountries(raw) {
  if (raw === "*") return "*";
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function zone(code) {
  return zonesStmt.all().find((z) => z.code === code) || null;
}

/**
 * The postage band a destination falls into.
 *
 * Explicit country lists win; the catch-all band ("*") is the fallback so an
 * unlisted destination still gets a price instead of falling through to free
 * postage. If the seed ever loses its catch-all this returns null and the
 * checkout says so rather than quietly shipping for nothing.
 */
function bandForCountry(country, currency) {
  const code = String(country || "").toUpperCase();
  const all = bands(currency);
  const named = all.find((b) => Array.isArray(b.countries) && b.countries.includes(code));
  return named || all.find((b) => b.countries === "*") || null;
}

/* --- Deriving per-currency rates ------------------------------------------ */

/**
 * Fill in shipping amounts for every currency that has no manual override,
 * from the base-currency fee and the current FX rates. Same contract as
 * fx.derivePrices: 'manual' rows are never touched.
 */
function deriveRates() {
  const r = fx.rates();
  const base = [
    ...zonesStmt.all().map((z) => ({ kind: "zone", code: z.code, fee: z.fee_minor })),
    ...bandsStmt.all().map((b) => ({ kind: "band", code: b.code, fee: b.fee_minor })),
  ];

  const manual = new Set(
    db.prepare("SELECT kind, code, currency FROM shipping_rates WHERE source = 'manual'")
      .all()
      .map((m) => `${m.kind}:${m.code}:${m.currency}`)
  );

  const write = db.prepare(`
    INSERT INTO shipping_rates (kind, code, currency, amount_minor, source)
    VALUES (?, ?, ?, ?, 'fx')
    ON CONFLICT(kind, code, currency) DO UPDATE SET amount_minor = excluded.amount_minor,
                                                    updated_at = datetime('now')
    WHERE shipping_rates.source = 'fx'`);

  let n = 0;
  tx(() => {
    for (const row of base) {
      for (const code of money.SUPPORTED) {
        if (manual.has(`${row.kind}:${row.code}:${code}`)) continue;
        const amount =
          code === money.BASE
            ? row.fee
            : money.convertAndRound(row.fee, code, r[code]?.rate);
        if (amount === null || amount === undefined) continue;
        write.run(row.kind, row.code, code, amount);
        n++;
      }
    }
  });
  return n;
}

/* --- Destinations --------------------------------------------------------- */

// Codes ICU names but ISO-3166-1 does not assign to a country. Offering
// "European Union" as a postal destination would be a dead end.
const NOT_COUNTRIES = new Set(["EU", "EZ", "UN", "QO", "XA", "XB", "ZZ"]);

/**
 * Every destination we will post to, named and already matched to its band.
 * Built from ICU rather than a hand-typed list, so the select cannot drift out
 * of date, and matched here rather than in the template so the price the
 * customer is shown is the price the server will charge.
 */
const DESTINATIONS = (() => {
  const names = new Intl.DisplayNames(["en"], { type: "region", fallback: "code" });
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
  const out = [];
  for (const a of letters) {
    for (const b of letters) {
      const code = a + b;
      if (NOT_COUNTRIES.has(code)) continue;
      const name = names.of(code);
      if (name && name !== code) out.push({ code, name });
    }
  }
  return out.sort((x, y) => x.name.localeCompare(y.name, "en"));
})();

function destinations() {
  return DESTINATIONS;
}

module.exports = {
  GROUPS, GROUP_ORDER,
  groupFor, groupLines,
  zones, zone, bands, bandForCountry, feeFor, deriveRates, destinations,
};
