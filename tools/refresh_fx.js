#!/usr/bin/env node
"use strict";

/**
 * Refresh FX rates and re-derive any price that is not manually set.
 * Run on a timer. Exits non-zero on a fetch failure so the timer reports it,
 * but the previous rates and prices are left intact either way.
 */

const fx = require("../server/fx");

(async () => {
  try {
    const { updated, skipped } = await fx.refresh();
    const n = fx.derivePrices();
    console.log(
      `[fx] ${updated.map((u) => `${u.code}=${u.rate.toFixed(6)}`).join(" ")}` +
      (skipped.length ? ` | skipped: ${skipped.join(",")}` : "") +
      ` | ${n} prices derived`
    );
  } catch (err) {
    console.error(`[fx] refresh failed, keeping existing rates: ${err.message}`);
    process.exit(1);
  }
})();
