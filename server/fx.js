"use strict";

const { db, tx } = require("./db");
const money = require("./money");

/**
 * FX rates, base -> presentment currency.
 *
 * Two rules make this safe to depend on:
 *   1. A page render never performs a network fetch. It reads the table.
 *   2. A failed refresh leaves the previous rate in place. A stale rate is
 *      always better than no rate, because no rate means no price to show.
 */

const RATES_URL = "https://open.er-api.com/v6/latest/KES";
const FETCH_TIMEOUT_MS = 8000;

const readAll = db.prepare("SELECT currency, rate, fetched_at FROM fx_rates");
const upsert = db.prepare(`
  INSERT INTO fx_rates (currency, rate, fetched_at, source)
  VALUES (?, ?, datetime('now'), ?)
  ON CONFLICT(currency) DO UPDATE SET rate = excluded.rate,
                                      fetched_at = excluded.fetched_at,
                                      source = excluded.source`);

/** Current rate table as { CUR: {rate, fetched_at} }. Base is always 1. */
function rates() {
  const out = { [money.BASE]: { rate: 1, fetched_at: null } };
  for (const row of readAll.all()) {
    out[row.currency] = { rate: row.rate, fetched_at: row.fetched_at };
  }
  return out;
}

async function fetchRates() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(RATES_URL, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    if (body.result !== "success" || !body.rates) {
      throw new Error(`unexpected payload: ${JSON.stringify(body).slice(0, 120)}`);
    }
    return body.rates;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Refresh every non-base currency. Returns what changed. Throws only if the
 * fetch itself failed — a currency missing from the response is skipped and
 * keeps whatever rate it already had.
 */
async function refresh() {
  const fetched = await fetchRates();
  const updated = [];
  const skipped = [];

  tx(() => {
    for (const code of money.SUPPORTED) {
      if (code === money.BASE) continue;
      const rate = Number(fetched[code]);
      if (!Number.isFinite(rate) || rate <= 0) {
        skipped.push(code);
        continue;
      }
      upsert.run(code, rate, "open.er-api.com");
      updated.push({ code, rate });
    }
  });

  return { updated, skipped };
}

/**
 * Fill in prices for every currency that has no manually set row, using the
 * current rates and the rounding rules in money.js. Manual prices are never
 * touched. Returns the number of rows written.
 */
function derivePrices() {
  const r = rates();
  const basePrices = db.prepare(
    `SELECT variant_id, amount_minor FROM prices WHERE currency = ?`
  ).all(money.BASE);

  const existing = db.prepare(
    `SELECT variant_id, currency, source FROM prices WHERE currency != ?`
  ).all(money.BASE);
  const manual = new Set(
    existing.filter((e) => e.source === "manual").map((e) => `${e.variant_id}:${e.currency}`)
  );

  const write = db.prepare(`
    INSERT INTO prices (variant_id, currency, amount_minor, source)
    VALUES (?, ?, ?, 'fx')
    ON CONFLICT(variant_id, currency) DO UPDATE SET amount_minor = excluded.amount_minor,
                                                    updated_at = datetime('now')
    WHERE prices.source = 'fx'`);

  let n = 0;
  tx(() => {
    for (const code of money.SUPPORTED) {
      if (code === money.BASE) continue;
      const rate = r[code]?.rate;
      if (!rate) continue;
      for (const bp of basePrices) {
        if (manual.has(`${bp.variant_id}:${code}`)) continue;
        const amount = money.convertAndRound(bp.amount_minor, code, rate);
        if (amount === null) continue;
        write.run(bp.variant_id, code, amount);
        n++;
      }
    }
  });
  return n;
}

/** Currencies that currently have a usable rate, so the switcher can hide the rest. */
function availableCurrencies() {
  const r = rates();
  return money.SUPPORTED.filter((c) => c === money.BASE || r[c]?.rate > 0);
}

module.exports = { rates, refresh, derivePrices, availableCurrencies };
