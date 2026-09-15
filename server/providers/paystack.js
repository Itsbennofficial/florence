"use strict";

const crypto = require("node:crypto");
const money = require("../money");

/**
 * Paystack.
 *
 * The client will supply real keys later, so this module has to be honest
 * about not having them. It is *not* configured merely because the environment
 * variables are set: `CHANGE_ME` is a truthy string and would sail through a
 * naive check, then fail at the provider with a 401 that looks like an outage.
 * So the key format is asserted and until a well-formed key is present the
 * sandbox provider runs instead and says so on the page.
 */

const API = "https://api.paystack.co";
const TIMEOUT_MS = 15_000;

/* --- Amounts --------------------------------------------------------------
   Paystack takes the amount in the currency's *subunit* and its subunit is
   not always ours. We model KES with 0 decimals because Kenyan prices are
   quoted in whole shillings — but Paystack expects KES in cents. Getting this
   wrong charges a hundredth of the order, so the exponent is explicit rather
   than inferred from money.js.
   ------------------------------------------------------------------------- */

const SUBUNIT_EXPONENT = { KES: 2, USD: 2, NGN: 2, GHS: 2, ZAR: 2 };

function toSubunit(amountMinor, currency) {
  const code = money.normalize(currency);
  const exp = SUBUNIT_EXPONENT[code];
  if (exp === undefined) throw new Error(`paystack cannot settle ${code}`);
  const ourDecimals = money.CURRENCIES[code].decimals;
  return Math.round(amountMinor * 10 ** (exp - ourDecimals));
}

/** Inverse of toSubunit, for checking what the webhook says was charged. */
function fromSubunit(subunit, currency) {
  const code = money.normalize(currency);
  const exp = SUBUNIT_EXPONENT[code];
  if (exp === undefined) return null;
  const ourDecimals = money.CURRENCIES[code].decimals;
  return Math.round(subunit / 10 ** (exp - ourDecimals));
}

/* --- Configuration -------------------------------------------------------- */

// Paystack keys are sk_test_/sk_live_ and pk_test_/pk_live_ followed by a long
// hex-ish body. Matching the shape is what separates a real key from a
// placeholder someone left in the unit file.
const SECRET_RE = /^sk_(test|live)_[A-Za-z0-9]{20,}$/;
const PUBLIC_RE = /^pk_(test|live)_[A-Za-z0-9]{20,}$/;

function readConfig(env = process.env) {
  const secret = String(env.PAYSTACK_SECRET_KEY || "").trim();
  const publicKey = String(env.PAYSTACK_PUBLIC_KEY || "").trim();

  const secretOk = SECRET_RE.test(secret);
  const publicOk = PUBLIC_RE.test(publicKey);
  const mode = secretOk ? (secret.startsWith("sk_live_") ? "live" : "test") : null;

  // A live secret paired with a test public key (or the reverse) is a
  // misconfiguration that would half-work: refuse it rather than take money
  // against the wrong account.
  const mismatched =
    secretOk && publicOk && secret.slice(0, 8).replace("sk", "") !== publicKey.slice(0, 8).replace("pk", "");

  return {
    secret, publicKey, mode,
    configured: secretOk && publicOk && !mismatched,
    reason: !secret && !publicKey
      ? "no keys set"
      : !secretOk
        ? "PAYSTACK_SECRET_KEY is not a Paystack secret key"
        : !publicOk
          ? "PAYSTACK_PUBLIC_KEY is not a Paystack public key"
          : mismatched
            ? "secret and public keys are from different modes"
            : null,
  };
}

/* --- API ------------------------------------------------------------------ */

async function call(cfg, method, path, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${API}${path}`, {
      method,
      signal: ctrl.signal,
      headers: {
        Authorization: `Bearer ${cfg.secret}`,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`paystack returned non-JSON (HTTP ${res.status})`);
    }
    if (!res.ok || json.status === false) {
      throw new Error(`paystack ${method} ${path}: ${json.message || `HTTP ${res.status}`}`);
    }
    return json.data;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Start a transaction. Returns where to send the customer and the reference
 * we will recognise the payment by.
 */
async function initialize({ order, email, callbackUrl, env = process.env }) {
  const cfg = readConfig(env);
  if (!cfg.configured) throw new Error(`paystack not configured: ${cfg.reason}`);

  const data = await call(cfg, "POST", "/transaction/initialize", {
    email,
    amount: toSubunit(order.settle_total_minor, order.settle_currency),
    currency: order.settle_currency,
    reference: `${order.public_id}-${crypto.randomBytes(6).toString("hex")}`,
    callback_url: callbackUrl,
    metadata: {
      order_public_id: order.public_id,
      presented: `${order.currency} ${order.total_minor}`,
    },
  });

  return {
    provider: "paystack", reference: data.reference, redirectUrl: data.authorization_url,
    // For the on-site popup: the inline script resumes this exact transaction.
    accessCode: data.access_code, publicKey: cfg.publicKey,
  };
}

/** Ask Paystack what actually happened. Used to reconcile a missed webhook. */
async function verify(reference, env = process.env) {
  const cfg = readConfig(env);
  if (!cfg.configured) throw new Error(`paystack not configured: ${cfg.reason}`);
  const data = await call(cfg, "GET", `/transaction/verify/${encodeURIComponent(reference)}`);
  return normalizeEvent(data);
}

/**
 * Verify a webhook signature.
 *
 * Paystack signs the *raw* body with the secret key over HMAC-SHA512, so the
 * comparison has to happen on the bytes we received, before any JSON parse.
 * Compared in constant time — a fast string compare leaks how much of a forged
 * signature was right.
 */
function verifySignature(rawBody, signature, env = process.env) {
  const cfg = readConfig(env);
  if (!cfg.configured) return false;
  const expected = crypto.createHmac("sha512", cfg.secret).update(rawBody).digest("hex");
  const given = String(signature || "");
  if (given.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(given));
}

/** Reduce a Paystack transaction object to the fields we act on. */
function normalizeEvent(data) {
  return {
    reference: String(data?.reference || ""),
    status: String(data?.status || ""),
    paid: data?.status === "success",
    currency: String(data?.currency || ""),
    amount_minor: fromSubunit(Number(data?.amount || 0), data?.currency),
    authorization: data?.authorization ? JSON.stringify(data.authorization).slice(0, 2000) : "",
  };
}

module.exports = {
  name: "paystack",
  readConfig, initialize, verify, verifySignature, normalizeEvent,
  toSubunit, fromSubunit,
};
