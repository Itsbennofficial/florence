"use strict";

const { execFileSync } = require("node:child_process");

/**
 * QR codes for links a customer puts on a card: a playlist, a video, a
 * wedding site. qrencode draws them (the same binary the video cards use);
 * the result is recoloured and cached by url and colour, since the same code
 * is drawn on every save, preview and print.
 */

const QRENCODE = process.env.QRENCODE_BIN || "/usr/bin/qrencode";
const cache = new Map();
const CACHE_MAX = 500;

function svg(url, color = "#111111") {
  const key = `${color}|${url}`;
  const hit = cache.get(key);
  if (hit) return hit;
  let out;
  try {
    out = execFileSync(QRENCODE, ["-t", "SVG", "-m", "0", "-s", "4", "-l", "M", "-o", "-", url],
      { timeout: 10_000 }).toString("utf8");
  } catch {
    return null;
  }
  // qrencode emits an XML prologue, fixed pixel sizes and black modules. The
  // renderer sizes the code in mm and the customer picks the ink.
  out = out.replace(/^<\?xml[^>]*>\s*/, "").replace(/^<!DOCTYPE[^>]*>\s*/, "")
    .replace(/ width="[^"]*"/, "").replace(/ height="[^"]*"/, "")
    .replace(/ preserveAspectRatio="none"/, "").replace(/^<!--[^>]*-->\s*/, "")
    .replace(/fill="#000000"/g, `fill="${color}"`).replace(/fill="#ffffff"/g, 'fill="none"');
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, out);
  return out;
}

function dataUri(url, color) {
  const s = svg(url, color);
  return s ? "data:image/svg+xml;base64," + Buffer.from(s, "utf8").toString("base64") : null;
}

module.exports = { svg, dataUri };
