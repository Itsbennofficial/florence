"use strict";

const fs = require("node:fs");
const path = require("node:path");

const { config } = require("./config");
const money = require("./money");
const fx = require("./fx");
const shipping = require("./shipping");

/**
 * Turning a cart into something payable.
 *
 * Two jobs live here and nothing else does them: `quote()` prices a basket
 * including shipping, and `validate()` checks what the customer typed. Both are
 * pure — they read the database but write nothing — so the checkout page, the
 * form POST and the order writer all price the basket the same way instead of
 * each doing their own arithmetic.
 */

const site = JSON.parse(fs.readFileSync(path.join(config.dataDir, "site.json"), "utf8"));

/* --- Dates ---------------------------------------------------------------- */

const EAT_OFFSET_MIN = 3 * 60; // East Africa Time, no DST.

/** Today's date in Nairobi, as YYYY-MM-DD. */
function todayInNairobi(now = new Date()) {
  const shifted = new Date(now.getTime() + EAT_OFFSET_MIN * 60_000);
  return shifted.toISOString().slice(0, 10);
}

function addDays(isoDate, n) {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * The earliest date we will promise.
 *
 * Orders placed before the cut-off go out the next day; after it, the day
 * after. The cut-off itself comes from site.json so the countdown, the prose
 * and this calculation cannot drift apart.
 */
function earliestDate(groupKind, now = new Date()) {
  const today = todayInNairobi(now);
  if (groupKind === "email") return today; // an eCard can go today.

  const nairobiHour = new Date(now.getTime() + EAT_OFFSET_MIN * 60_000).getUTCHours();
  const missedCutoff = nairobiHour >= Number(site.delivery.cutoff_hour);
  const lead = groupKind === "post" ? 2 : 1;
  return addDays(today, lead + (missedCutoff ? 1 : 0));
}

/** Furthest ahead a customer may schedule. Keeps a typo out of the year 3000. */
function latestDate(now = new Date()) {
  return addDays(todayInNairobi(now), 365);
}

function isIsoDate(v) {
  return (
    typeof v === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(v) &&
    !Number.isNaN(Date.parse(`${v}T00:00:00Z`))
  );
}

/* --- Quote ---------------------------------------------------------------- */

/**
 * Price a basket for payment.
 *
 * `choices` carries whatever the customer has picked so far — a delivery zone,
 * a destination country — so the same function serves the empty first render
 * and the fully filled form. A group whose fee is not yet decidable reports
 * `fee: null`, and the quote is `payable: false` until every charged group has
 * a fee. Nothing is ever treated as free because it is unknown.
 */
function quote(summary, currency, choices = {}) {
  const problems = [];
  if (!summary.lines.length) problems.push("empty");
  if (summary.unpriceable) problems.push("unpriceable");

  const groups = shipping.groupLines(summary.lines).map((g) => {
    const priced = { ...g, fee: null, choice: null };

    if (g.kind === "delivery") {
      priced.zones = shipping.zones(currency);
      const code = choices.zone || null;
      const z = code ? priced.zones.find((x) => x.code === code) : null;
      if (code && !z) problems.push("bad_zone");
      priced.choice = z || null;
      priced.fee = z ? z.fee : null;
    } else if (g.kind === "post") {
      priced.bands = shipping.bands(currency);
      const band = choices.postCountry
        ? shipping.bandForCountry(choices.postCountry, currency)
        : null;
      priced.choice = band;
      priced.fee = band ? band.fee : null;
    } else {
      priced.fee = 0; // email and booking are not shipped.
    }

    priced.subtotal_minor = g.lines.reduce((n, l) => n + (l.line_minor || 0), 0);
    priced.earliest = earliestDate(g.kind);
    if (g.charged && priced.choice && priced.fee === null) problems.push("no_rate");
    return priced;
  });

  const shippingMinor = groups.reduce((n, g) => n + (g.fee || 0), 0);
  const decided = groups.every((g) => !g.charged || g.fee !== null);
  const total = summary.subtotal_minor + shippingMinor;

  return {
    currency,
    groups,
    subtotal_minor: summary.subtotal_minor,
    shipping_minor: shippingMinor,
    total_minor: total,
    shippingDecided: decided,
    payable: decided && problems.length === 0,
    problems,
    settlement: settlementQuote(total, currency),
  };
}

/**
 * What the card is actually debited.
 *
 * Paystack settles KES and USD but not GBP, EUR or AUD, so a visitor browsing
 * in pounds is charged in dollars. The conversion goes through the base
 * currency because that is the only pair the rate table holds, and the rate
 * used is returned so the order can record what it was at the time.
 */
function settlementQuote(totalMinor, currency) {
  const from = money.normalize(currency);
  const to = money.settlementFor(from);
  if (to === from) {
    return { currency: to, amount_minor: totalMinor, rate: 1, converted: false };
  }

  const r = fx.rates();
  const fromRate = from === money.BASE ? 1 : r[from]?.rate;
  const toRate = to === money.BASE ? 1 : r[to]?.rate;
  if (!fromRate || !toRate) {
    return { currency: to, amount_minor: null, rate: null, converted: true };
  }

  const fromDp = money.CURRENCIES[from].decimals;
  const toDp = money.CURRENCIES[to].decimals;
  const inBase = totalMinor / 10 ** fromDp / fromRate;
  const amount = Math.round(inBase * toRate * 10 ** toDp);

  return { currency: to, amount_minor: amount, rate: toRate / fromRate, converted: true };
}

/* --- Validation ----------------------------------------------------------- */

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
// Strip control characters but keep newlines: an address or a card message is
// legitimately multi-line. Same class the card model uses on design text.
const CONTROL = /[^\P{C}\n]/gu;

function clean(v, max = 200) {
  return String(v ?? "").replace(CONTROL, " ").trim().slice(0, max);
}

/**
 * Check the checkout form.
 *
 * Returns `{ ok, values, errors }`. `values` is always populated, even when
 * invalid, so the form can be re-rendered with what the customer typed rather
 * than blanking it — losing a filled address to one bad field is how a basket
 * gets abandoned.
 */
function validate(form, quoteResult) {
  const errors = {};
  const get = (k, max) => clean(form.get(k), max);

  const customer = {
    name: get("customer_name"),
    email: get("customer_email", 320),
    phone: get("customer_phone", 40),
  };
  if (customer.name.length < 2) errors.customer_name = "Tell us your name.";
  if (!EMAIL.test(customer.email)) {
    errors.customer_email = "We need a working email for your receipt.";
  }
  if (customer.phone.replace(/\D/g, "").length < 9) {
    errors.customer_phone = "A phone number we can reach you on.";
  }

  const fulfilment = {};
  for (const g of quoteResult.groups) {
    const p = `${g.kind}_`;
    const block = {};

    if (g.kind === "delivery") {
      block.recipient_name = get(`${p}recipient_name`);
      block.recipient_phone = get(`${p}recipient_phone`, 40);
      block.zone = get(`${p}zone`, 32);
      block.address = get(`${p}address`, 300);
      block.area = get(`${p}area`, 120);
      block.landmark = get(`${p}landmark`, 200);
      block.date = get(`${p}date`, 10);
      block.instructions = get(`${p}instructions`, 500);
      block.card_message = get(`${p}card_message`, 500);
      block.save = form.get(`${p}save`) === "1";

      if (block.recipient_name.length < 2) errors[`${p}recipient_name`] = "Who is receiving this?";
      if (block.recipient_phone.replace(/\D/g, "").length < 9) {
        errors[`${p}recipient_phone`] = "The courier needs a number to call.";
      }
      if (!g.zones.some((z) => z.code === block.zone)) errors[`${p}zone`] = "Pick a delivery area.";
      if (block.address.length < 4) errors[`${p}address`] = "Street, building or estate.";
      checkDate(errors, `${p}date`, block.date, g.earliest);
    }

    if (g.kind === "post") {
      block.recipient_name = get(`${p}recipient_name`);
      block.line1 = get(`${p}line1`, 200);
      block.line2 = get(`${p}line2`, 200);
      block.city = get(`${p}city`, 120);
      block.postcode = get(`${p}postcode`, 40);
      block.country = get(`${p}country`, 2).toUpperCase();
      block.save = form.get(`${p}save`) === "1";

      if (block.recipient_name.length < 2) errors[`${p}recipient_name`] = "Who is the card for?";
      if (block.line1.length < 3) errors[`${p}line1`] = "First line of the address.";
      if (block.city.length < 2) errors[`${p}city`] = "Town or city.";
      if (!/^[A-Z]{2}$/.test(block.country)) errors[`${p}country`] = "Choose a destination.";
    }

    if (g.kind === "email") {
      block.recipient_name = get(`${p}recipient_name`);
      block.recipient_email = get(`${p}recipient_email`, 320);
      block.date = get(`${p}date`, 10);
      block.message = get(`${p}message`, 500);

      if (block.recipient_name.length < 2) errors[`${p}recipient_name`] = "Who is it for?";
      if (!EMAIL.test(block.recipient_email)) {
        errors[`${p}recipient_email`] = "Where should we send it?";
      }
      checkDate(errors, `${p}date`, block.date, g.earliest);
    }

    if (g.kind === "booking") {
      block.date = get(`${p}date`, 10);
      block.nights = get(`${p}nights`, 3);
      block.guests = get(`${p}guests`, 3);
      block.notes = get(`${p}notes`, 500);

      checkDate(errors, `${p}date`, block.date, g.earliest);
      const nights = Number(block.nights);
      if (!Number.isInteger(nights) || nights < 1 || nights > 30) {
        errors[`${p}nights`] = "How many nights?";
      }
    }

    fulfilment[g.kind] = block;
  }

  return {
    ok: Object.keys(errors).length === 0,
    values: { customer, fulfilment },
    errors,
  };
}

function checkDate(errors, field, value, earliest) {
  if (!isIsoDate(value)) {
    errors[field] = "Pick a date.";
    return;
  }
  if (value < earliest) errors[field] = `The earliest we can manage is ${earliest}.`;
  else if (value > latestDate()) errors[field] = "That is too far ahead.";
}

module.exports = {
  quote, settlementQuote, validate,
  earliestDate, latestDate, todayInNairobi, isIsoDate,
};
