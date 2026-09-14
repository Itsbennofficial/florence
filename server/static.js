"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { config } = require("./config");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".mp4": "video/mp4",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

// Fingerprinted or immutable asset types get a long cache; everything else is
// revalidated. Getting this wrong is how "users can't see the update" starts.
const IMMUTABLE = new Set([".woff2", ".webp", ".jpg", ".jpeg", ".png", ".mp4"]);

/** Serve a file from public/. Returns true if it handled the request. */
function serveStatic(req, res, pathname) {
  // Resolve inside publicDir and reject anything that escapes it.
  const rel = decodeURIComponent(pathname).replace(/^\/+/, "");
  const full = path.resolve(config.publicDir, rel);
  if (full !== config.publicDir && !full.startsWith(config.publicDir + path.sep)) return false;

  let stat;
  try {
    stat = fs.statSync(full);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;

  const ext = path.extname(full).toLowerCase();
  const etag = `W/"${stat.size}-${stat.mtimeMs.toString(36)}"`;

  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, { ETag: etag });
    res.end();
    return true;
  }

  res.writeHead(200, {
    "Content-Type": MIME[ext] || "application/octet-stream",
    "Content-Length": stat.size,
    ETag: etag,
    // A ?v= stamped URL changes whenever the file does, so it can be kept
    // for a year; a bare URL must be revalidated on every load.
    "Cache-Control": IMMUTABLE.has(ext) || /[?&]v=/.test(req.url || "")
      ? "public, max-age=31536000, immutable"
      : "public, max-age=0, must-revalidate",
  });
  fs.createReadStream(full).pipe(res);
  return true;
}

module.exports = { serveStatic, MIME };
