"use strict";

const { db } = require("./db");
const { config } = require("./config");

/**
 * Visitor country, used only to pick a default presentment currency.
 *
 * The hard rule: `countryFor` is synchronous and never performs a network
 * request. It answers from cache or returns null, and schedules a background
 * lookup so the *next* visitor from that network is resolved. A page must not
 * render slower — or fail — because a geo API is having a bad day.
 *
 * Addresses are cached by /24 (or /48 for IPv6) rather than in full, which
 * keeps the table small and avoids storing a complete visitor IP.
 */

const LOOKUP_URL = (ip) => `https://api.country.is/${encodeURIComponent(ip)}`;
const FETCH_TIMEOUT_MS = 4000;

const readCache = db.prepare("SELECT country FROM geo_cache WHERE prefix = ?");
const writeCache = db.prepare(`
  INSERT INTO geo_cache (prefix, country, looked_up_at)
  VALUES (?, ?, datetime('now'))
  ON CONFLICT(prefix) DO UPDATE SET country = excluded.country,
                                    looked_up_at = excluded.looked_up_at`);

// In-flight and recently-failed prefixes, so a burst of traffic from one
// unresolved network triggers one lookup rather than one per request.
const inFlight = new Set();
const failedUntil = new Map();
const FAIL_BACKOFF_MS = 10 * 60 * 1000;

function isPrivate(ip) {
  if (!ip) return true;
  if (ip === "::1" || ip.startsWith("127.")) return true;
  if (ip.startsWith("10.") || ip.startsWith("192.168.")) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true;
  if (ip.startsWith("169.254.")) return true;             // link-local
  if (/^(f[cd])/i.test(ip)) return true;                  // fc00::/7 unique local
  if (ip.startsWith("fe80:")) return true;                // link-local v6
  return false;
}

/** The client address, trusting the proxy header only when configured to. */
function clientIp(req) {
  if (config.trustProxy) {
    const fwd = req.headers["x-forwarded-for"];
    if (fwd) {
      // Left-most entry is the original client; the rest are proxies.
      const first = String(fwd).split(",")[0].trim();
      if (first) return first;
    }
  }
  return req.socket?.remoteAddress?.replace(/^::ffff:/, "") || null;
}

/** Group an address into the prefix we cache and log against. */
function prefixOf(ip) {
  if (!ip) return null;
  if (ip.includes(":")) return ip.split(":").slice(0, 3).join(":") + "::/48";
  const parts = ip.split(".");
  return parts.length === 4 ? `${parts[0]}.${parts[1]}.${parts[2]}.0/24` : null;
}

async function lookup(ip, prefix) {
  if (inFlight.has(prefix)) return;
  const until = failedUntil.get(prefix);
  if (until && until > Date.now()) return;

  inFlight.add(prefix);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(LOOKUP_URL(ip), { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = await res.json();
    const country = String(body.country || "").toUpperCase();
    if (!/^[A-Z]{2}$/.test(country)) throw new Error(`bad country ${JSON.stringify(body.country)}`);
    writeCache.run(prefix, country);
    failedUntil.delete(prefix);
  } catch (err) {
    // Back off so a broken endpoint costs one attempt per prefix per window.
    failedUntil.set(prefix, Date.now() + FAIL_BACKOFF_MS);
    if (config.env !== "production") {
      console.warn(`[geo] lookup failed for ${prefix}: ${err.message}`);
    }
  } finally {
    clearTimeout(timer);
    inFlight.delete(prefix);
  }
}

/**
 * Cached country for this request, or null. Never blocks. A miss kicks off a
 * background lookup for next time.
 */
function countryFor(req) {
  const ip = clientIp(req);
  if (isPrivate(ip)) return null;
  const prefix = prefixOf(ip);
  if (!prefix) return null;

  const hit = readCache.get(prefix);
  if (hit) return hit.country;

  void lookup(ip, prefix);
  return null;
}

/**
 * Region subtag from Accept-Language, e.g. "en-GB,en;q=0.9" -> "GB".
 * The fallback when geo is unknown: weaker than an IP, but free and instant.
 */
function countryFromAcceptLanguage(header) {
  for (const part of String(header || "").split(",")) {
    const tag = part.split(";")[0].trim();
    const m = /^[A-Za-z]{2,3}-([A-Za-z]{2})$/.exec(tag);
    if (m) return m[1].toUpperCase();
  }
  return null;
}

module.exports = { countryFor, countryFromAcceptLanguage, clientIp, prefixOf, isPrivate };
