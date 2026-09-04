"use strict";

/**
 * Currency presentation and settlement.
 *
 * Prices are stored per currency in integer minor units, so nothing is ever
 * converted at render time. FX is used only to *seed* a price that an admin has
 * not set by hand.
 *
 * Presentment vs settlement: Paystack settles NGN, GHS, ZAR, KES and USD only.
 * A visitor may therefore browse in GBP and be charged in USD — the checkout
 * must always show the exact settlement amount and currency before payment.
 */

const CURRENCIES = {
  KES: { code: "KES", symbol: "Ksh", decimals: 0, position: "before", space: true,  settles: true  },
  USD: { code: "USD", symbol: "$",   decimals: 2, position: "before", space: false, settles: true  },
  GBP: { code: "GBP", symbol: "£",   decimals: 2, position: "before", space: false, settles: false },
  EUR: { code: "EUR", symbol: "€",   decimals: 2, position: "before", space: false, settles: false },
  AUD: { code: "AUD", symbol: "A$",  decimals: 2, position: "before", space: false, settles: false },
};

const BASE = "KES";
const DEFAULT = "KES";
const SUPPORTED = Object.keys(CURRENCIES);

/** Currency a non-settling presentment currency is actually charged in. */
const SETTLEMENT_FALLBACK = "USD";

function isSupported(code) {
  return Object.prototype.hasOwnProperty.call(CURRENCIES, String(code || "").toUpperCase());
}

function normalize(code) {
  const up = String(code || "").toUpperCase();
  return isSupported(up) ? up : DEFAULT;
}

/** The currency this presentment currency will actually be charged in. */
function settlementFor(code) {
  const c = CURRENCIES[normalize(code)];
  return c.settles ? c.code : SETTLEMENT_FALLBACK;
}

/**
 * Format integer minor units for display.
 * KES has 0 decimals, so 4500 minor units is Ksh 4,500 — not Ksh 45.00.
 */
function format(amountMinor, code) {
  const c = CURRENCIES[normalize(code)];
  const value = amountMinor / 10 ** c.decimals;
  const num = value.toLocaleString("en", {
    minimumFractionDigits: c.decimals,
    maximumFractionDigits: c.decimals,
  });
  const gap = c.space ? " " : "";
  return c.position === "before" ? `${c.symbol}${gap}${num}` : `${num}${gap}${c.symbol}`;
}

/**
 * Convert a base-currency amount into `code`, then round to a price that looks
 * deliberate rather than converted: KES to the nearest 50, decimal currencies
 * up to the nearest .99. Seeding only — an admin override always wins.
 */
function convertAndRound(baseMinor, code, rate) {
  const c = CURRENCIES[normalize(code)];
  if (c.code === BASE) return baseMinor;
  if (!Number.isFinite(rate) || rate <= 0) return null;

  const baseMajor = baseMinor / 10 ** CURRENCIES[BASE].decimals;
  const targetMajor = baseMajor * rate;

  if (c.decimals === 0) {
    return Math.max(50, Math.round(targetMajor / 50) * 50);
  }
  // Round up to the next whole unit, then drop a cent: 71.43 -> 71.99
  const whole = Math.max(1, Math.ceil(targetMajor));
  return whole * 10 ** c.decimals - 1;
}

/** country ISO-3166 alpha-2 -> presentment currency. */
const COUNTRY_CURRENCY = {
  KE: "KES",
  GB: "GBP",
  AU: "AUD",
  US: "USD",
  // Euro area
  AT: "EUR", BE: "EUR", CY: "EUR", DE: "EUR", EE: "EUR", ES: "EUR", FI: "EUR",
  FR: "EUR", GR: "EUR", HR: "EUR", IE: "EUR", IT: "EUR", LT: "EUR", LU: "EUR",
  LV: "EUR", MT: "EUR", NL: "EUR", PT: "EUR", SI: "EUR", SK: "EUR",
};

function currencyForCountry(country) {
  return COUNTRY_CURRENCY[String(country || "").toUpperCase()] || DEFAULT;
}

module.exports = {
  CURRENCIES, SUPPORTED, BASE, DEFAULT,
  isSupported, normalize, settlementFor, format, convertAndRound, currencyForCountry,
};
