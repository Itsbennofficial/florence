"use strict";

const money = require("./money");
const geo = require("./geo");
const fx = require("./fx");
const cart = require("./cart");
const { config } = require("./config");

/* --- Cookies -------------------------------------------------------------- */

function parseCookies(header) {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const key = part.slice(0, i).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      out[key] = part.slice(i + 1).trim();
    }
  }
  return out;
}

const YEAR = 365 * 24 * 60 * 60;

function serializeCookie(name, value, { maxAge = YEAR, httpOnly = false } = {}) {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    `Max-Age=${maxAge}`,
    "SameSite=Lax",
  ];
  if (httpOnly) parts.push("HttpOnly");
  // Secure would make the cookie unusable over plain HTTP in local development.
  if (config.env === "production") parts.push("Secure");
  return parts.join("; ");
}

/** Queue a Set-Cookie on the response, preserving any already queued. */
function setCookie(res, name, value, opts) {
  const existing = res.getHeader("Set-Cookie");
  const cookie = serializeCookie(name, value, opts);
  res.setHeader("Set-Cookie", existing ? [].concat(existing, cookie) : [cookie]);
}

/* --- Currency ------------------------------------------------------------- */

/**
 * Presentment currency for this request, in priority order:
 *   1. an explicit choice the visitor made (cookie)
 *   2. cached geo for their network
 *   3. the region subtag of Accept-Language
 *   4. the default
 * Only currencies that currently have an FX rate are offered, so a failed
 * refresh can never leave a visitor looking at a currency we cannot price.
 */
function resolveCurrency(req, cookies) {
  const available = new Set(fx.availableCurrencies());

  const chosen = String(cookies.currency || "").toUpperCase();
  if (available.has(chosen)) return { currency: chosen, source: "chosen" };

  const country = geo.countryFor(req);
  if (country) {
    const c = money.currencyForCountry(country);
    if (available.has(c)) return { currency: c, source: "geo", country };
  }

  const langCountry = geo.countryFromAcceptLanguage(req.headers["accept-language"]);
  if (langCountry) {
    const c = money.currencyForCountry(langCountry);
    if (available.has(c)) return { currency: c, source: "language", country: langCountry };
  }

  return { currency: money.DEFAULT, source: "default" };
}

/* --- Context -------------------------------------------------------------- */

/**
 * Per-request state. Note that a cart row is NOT created here — only looked up.
 * Creating one on every page view would fill the table with empty carts from
 * crawlers; `ensureCart()` creates one at the moment something is added.
 */
function build(req, res) {
  const cookies = parseCookies(req.headers.cookie);
  const { currency, source, country } = resolveCurrency(req, cookies);

  const existing = cart.find(cookies.cart);

  return {
    cookies,
    currency,
    currencySource: source,
    country: country || null,
    cart: existing,
    cartCount: cart.count(existing?.id),

    /** Create the cart on first write, and remember it on the client. */
    ensureCart() {
      if (this.cart) return this.cart;
      const created = cart.getOrCreate(cookies.cart);
      setCookie(res, "cart", created.token, { httpOnly: true });
      this.cart = created;
      return created;
    },

    setCurrency(code) {
      const next = money.normalize(code);
      setCookie(res, "currency", next);
      this.currency = next;
      this.currencySource = "chosen";
      return next;
    },
  };
}

module.exports = { build, parseCookies, serializeCookie, setCookie, resolveCurrency };
