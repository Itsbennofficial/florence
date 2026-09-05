"use strict";

const crypto = require("node:crypto");

/**
 * The stand-in used until the client supplies Paystack keys.
 *
 * It exists so the whole order path — initialise, redirect, webhook, paid —
 * can be exercised end to end now rather than being written blind and tested
 * for the first time on the day real keys arrive. It never contacts anyone and
 * never takes money.
 *
 * It is deliberately loud about being fake: `mode: "sandbox"` travels with
 * every call so the payment page and the admin can label it. A sandbox that
 * looks like a real payment is worse than no payment page at all.
 */

function readConfig() {
  return { configured: true, mode: "sandbox", reason: null, publicKey: "", secret: "" };
}

async function initialize({ order, callbackUrl }) {
  const reference = `SBX-${order.public_id}-${crypto.randomBytes(4).toString("hex")}`;
  const url = new URL(callbackUrl, "http://localhost");
  url.searchParams.set("reference", reference);
  return {
    provider: "sandbox",
    reference,
    // Not the callback itself: the customer goes to a page that makes them
    // choose an outcome, exactly as a real gateway would make them act.
    redirectUrl: `/checkout/sandbox?reference=${encodeURIComponent(reference)}`,
  };
}

/**
 * The sandbox has no remote state to verify against, so it reports what the
 * caller already recorded. Real reconciliation is Paystack's job.
 */
async function verify() {
  throw new Error("sandbox payments cannot be verified remotely");
}

function verifySignature() {
  return false; // The sandbox has no webhook and must never accept one.
}

module.exports = { name: "sandbox", readConfig, initialize, verify, verifySignature };
